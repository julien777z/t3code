import type { NodeId, RunId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ConversationMessage } from "@t3tools/contracts/orchestrationV2";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import { isSlashCommandMessage } from "../orchestration-v2/ContextHandoffDelivery.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ModHost from "./ModHost.ts";
import { messageAsSent } from "./modOutcome.ts";

type Message = OrchestrationV2ConversationMessage;
type Outcome = NonNullable<Message["modOutcome"]>;

const COMMAND_LIMIT_MS = 10 * 60_000;
const MAX_ANSWER_CHARS = 20_000;

/** The run a message goes into, for the line in the thread that says what a mod did. */
interface Delivery {
  readonly runId: RunId;
  readonly nodeId: NodeId | null;
  /** A run that cannot start says so itself. A steer has only this line. */
  readonly saysRefusal: boolean;
}

function noticeOf({ by, text, context, refused, answered }: Outcome, saysRefusal: boolean) {
  const names = by.join(", ");
  // A run that a command answers says so itself.
  if (answered !== undefined) return saysRefusal ? answered : undefined;
  if (refused !== undefined) {
    return saysRefusal ? `${names} refused this message: ${refused}` : undefined;
  }
  const parts = [
    ...(text === undefined ? [] : [`Sent instead: ${text}`]),
    ...(context === undefined ? [] : [`Added: ${context}`]),
  ];
  return parts.length === 0
    ? undefined
    : [`${names} changed what the agent got.`, ...parts].join("\n\n");
}

/** T3 Code's own messages, such as a delegate's result, are not prompts anyone wrote. */
const isPrompt = (message: Message) =>
  message.role === "user" &&
  message.delegatedCompletion === undefined &&
  message.idleCompaction === undefined &&
  message.notification === undefined &&
  message.workflowScript !== true;

const eventOf = (message: Message) => ({
  text: message.text,
  thread: message.threadId,
  from: message.createdBy,
});

/** The command a message starts with, and what follows it. */
const readCommand = (text: string) => {
  const match = /^\s*\/([^\s/]+)(?:\s+([\s\S]*))?$/u.exec(text);
  return match ? { name: match[1]!, args: (match[2] ?? "").trim() } : undefined;
};

/**
 * Runs `prompt.submit` once for each message, right before a provider gets it. The outcome is
 * stored on the message first, so a retry, a restart or a handoff sends the same again and the
 * hooks never run twice for one message.
 */
export const makeModPrompts = Effect.gen(function* () {
  const host = Option.getOrUndefined(yield* Effect.serviceOption(ModHost.ModHost));
  const eventSink = yield* EventSink.EventSinkV2;
  const idAllocator = yield* IdAllocator.IdAllocatorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;

  /** The mod whose command this message runs. */
  const commandOf = (message: Message) => {
    const command = readCommand(message.text);
    const added = host?.commands().find(({ name }) => name === command?.name);
    return command && added ? { ...command, mod: added.mod } : undefined;
  };

  /** Whether a mod may still change, answer or refuse this message. */
  const isWaiting = (message: Message) =>
    host !== undefined &&
    isPrompt(message) &&
    message.modOutcome === undefined &&
    (commandOf(message) !== undefined || host.listens("prompt.submit", eventOf(message)));

  /** Runs a mod's own command. It answers in the thread, or says what to send the agent. */
  const runCommand = async (
    modHost: ModHost.ModHost["Service"],
    message: Message,
    { mod, name, args }: NonNullable<ReturnType<typeof commandOf>>,
    signal: AbortSignal,
  ): Promise<ModHost.ModAnswer> => {
    const { answer, by } = await modHost.dispatch({
      event: "command.run",
      e: { command: name, args, thread: message.threadId, from: message.createdBy },
      core: async () => ({ deny: `The mod does not answer /${name}.` }),
      signal,
      only: mod,
      limitMs: COMMAND_LIMIT_MS,
    });
    const value =
      typeof answer.value === "object" && answer.value !== null
        ? (answer.value as ModHost.ModAnswer)
        : { text: answer.value };
    const names = { by };
    const refused = answer.deny ?? value.deny;
    if (refused !== undefined) return { ...names, deny: refused };
    if (typeof value["prompt"] === "string") return { ...names, prompt: value["prompt"] };
    const text = typeof value["text"] === "string" ? value["text"] : "Done.";
    return { ...names, answered: `${by.join(", ")}: ${text}`.slice(0, MAX_ANSWER_CHARS) };
  };

  const decide = Effect.fn("ModPrompts.decide")(function* (
    message: Message,
    { runId, nodeId, saysRefusal }: Delivery,
  ) {
    if (host === undefined || !isWaiting(message)) return message.modOutcome;
    const command = commandOf(message);
    const { answer, by: changedBy } = yield* Effect.promise((signal) =>
      host.dispatch({
        event: "prompt.submit",
        e: eventOf(message),
        core: async ({ text, context }) =>
          command === undefined ? { text, context } : runCommand(host, message, command, signal),
        signal,
      }),
    );
    const { deny, text, context, answered, prompt } = answer;
    const by = command !== undefined && Array.isArray(answer.by) ? answer.by : changedBy;
    const modOutcome: Outcome = {
      by,
      ...(deny !== undefined
        ? { refused: deny }
        : command !== undefined
          ? typeof prompt === "string"
            ? { text: prompt }
            : { answered: String(answered) }
          : // Providers run a command only as it was typed, so a mod may refuse one but not change it.
            isSlashCommandMessage(message)
            ? {}
            : {
                ...(typeof text === "string" && text !== message.text ? { text } : {}),
                ...(typeof context === "string" && context !== "" ? { context } : {}),
              }),
    };
    const now = yield* DateTime.now;
    const { threadId } = message;
    const notice = noticeOf(modOutcome, saysRefusal);
    // The thread's row keeps it too: history for another provider is made from rows.
    const { turnItems } = yield* projections
      .getThreadRecords(threadId, ["turnItems"], {
        turnItemTypes: ["user_message"],
        // An unsent message that is resumed keeps its row in the run it was written for.
        turnItemRunIds: message.runId === null ? [runId] : [runId, message.runId],
      })
      .pipe(
        Effect.catchTags({
          ProjectionStoreThreadNotFoundError: () => Effect.succeed({ turnItems: [] }),
        }),
      );
    const row = turnItems.find(
      (item) => item.type === "user_message" && item.messageId === message.id,
    );
    yield* eventSink.write({
      events: [
        {
          type: "message.updated",
          id: yield* idAllocator.allocate.event({ threadId }),
          threadId,
          ...(message.runId === null ? {} : { runId: message.runId }),
          occurredAt: now,
          payload: { ...message, modOutcome },
        },
        ...(row?.type !== "user_message"
          ? []
          : [
              {
                type: "turn-item.updated" as const,
                id: yield* idAllocator.allocate.event({ threadId }),
                threadId,
                ...(row.runId === null ? {} : { runId: row.runId }),
                occurredAt: now,
                payload: {
                  ...row,
                  modOutcome,
                  // A pending steer counts as unread, and would come back as a turn of its own.
                  ...(saysRefusal && messageAsSent({ ...message, modOutcome }) === null
                    ? { status: "completed" as const, completedAt: now, updatedAt: now }
                    : {}),
                },
              },
            ]),
        ...(notice === undefined
          ? []
          : [
              {
                type: "turn-item.updated" as const,
                id: yield* idAllocator.allocate.event({ threadId }),
                threadId,
                runId,
                occurredAt: now,
                payload: {
                  id: idAllocator.derive.runSignalTurnItem({ runId, signal: `mod:${message.id}` }),
                  type: "system_notice" as const,
                  message: notice,
                  level: "info" as const,
                  threadId,
                  runId,
                  nodeId,
                  providerThreadId: null,
                  providerTurnId: null,
                  nativeItemRef: null,
                  parentItemId: null,
                  // The write places it after the run's other items.
                  ordinal: 0,
                  status: "completed" as const,
                  title: null,
                  startedAt: now,
                  completedAt: now,
                  updatedAt: now,
                },
              },
            ]),
      ],
    });
    return modOutcome;
  });

  return {
    /** Whether any mod has a say in messages, so callers can skip the reads. */
    mayDecide: () =>
      host !== undefined && (host.hears("prompt.submit") || host.commands().length > 0),
    isWaiting,
    /** The message as the provider gets it, or why a mod refused it, or a command's answer. */
    apply: Effect.fn("ModPrompts.apply")(function* (message: Message, delivery: Delivery) {
      const outcome = yield* decide(message, delivery);
      if (outcome === undefined) return { message, refused: undefined, answered: undefined };
      const decided = { ...message, modOutcome: outcome };
      return {
        message: messageAsSent(decided) ?? decided,
        refused: outcome.refused,
        answered: outcome.answered,
      };
    }),
  };
});
