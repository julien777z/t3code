import { CommandId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";
import type { UiModId } from "@t3tools/contracts/uiMod";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import { uiModFailure } from "../uiMods.ts";
import * as ModHost from "./ModHost.ts";

const ENDED: ReadonlySet<OrchestrationV2Run["status"]> = new Set([
  "completed",
  "failed",
  "cancelled",
  "interrupted",
]);
const MAX_MESSAGES = 200;
const MAX_TEXT = 100_000;
/** A mod that answers each turn with a message would keep an agent working for ever. */
const MAX_SENDS = 20;
const SENDS_WINDOW_MS = 10 * 60_000;

/** What a mod hears of a committed event. Nothing it returns changes what happened. */
export function modEventOf(
  event: OrchestrationV2DomainEvent,
): { readonly event: string; readonly e: ModHost.ModEvent } | undefined {
  if (event.type === "run.updated") {
    const { status, id, threadId } = event.payload;
    if (status === "running") return { event: "turn.start", e: { thread: threadId, turn: id } };
    return ENDED.has(status)
      ? { event: "turn.end", e: { thread: threadId, turn: id, status } }
      : undefined;
  }
  if (event.type !== "turn-item.updated" || event.payload.status !== "completed") return undefined;
  const item = event.payload;
  if (item.type !== "user_message" && item.type !== "assistant_message") return undefined;
  if (item.type === "assistant_message" && item.streaming) return undefined;
  return {
    event: "message",
    e: {
      thread: item.threadId,
      turn: item.runId,
      from: item.type === "user_message" ? item.createdBy : "assistant",
      text: item.text,
    },
  };
}

const make = Effect.gen(function* () {
  const host = yield* ModHost.ModHost;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const engine = yield* Orchestrator.OrchestratorV2;
  const random = yield* SecureRandom.SecureRandom;
  const sends = new Map<string, Array<number>>();

  /** The thread a call names, or the one its hook runs for. */
  const threadOf = Effect.fn("ModThreads.threadOf")(function* (
    mod: UiModId,
    named: unknown,
    event: ModHost.ModEvent | undefined,
  ) {
    const id = typeof named === "string" ? named : event?.thread;
    const shell = typeof id === "string" ? yield* threads.getThreadShell(ThreadId.make(id)) : null;
    return shell ?? (yield* uiModFailure(mod, "Name a thread: { thread: id }."));
  });

  host.provide({
    "session.info": (mod, [options], event) =>
      Effect.map(
        threadOf(mod, (options as { thread?: unknown } | undefined)?.thread, event),
        (thread) => ({
          thread: thread.id,
          project: thread.projectId,
          title: thread.title,
          branch: thread.branch,
        }),
      ),
    "session.messages": Effect.fn("ModThreads.session_messages")(function* (
      mod: UiModId,
      args: ReadonlyArray<unknown>,
      event: ModHost.ModEvent | undefined,
    ) {
      const [options] = args;

      const { thread: named, limit } = (options ?? {}) as { thread?: unknown; limit?: unknown };
      const thread = yield* threadOf(mod, named, event);
      const { messages } = yield* threads.getThreadRecords(thread.id, ["messages"]);
      const count = typeof limit === "number" ? Math.min(limit, MAX_MESSAGES) : 50;
      return messages
        .filter((message) => message.role !== "system" && !message.streaming)
        .slice(-Math.max(1, count))
        .map(({ role, text, createdBy }) => ({
          from: role === "assistant" ? role : createdBy,
          text,
        }));
    }),
    "prompt.send": Effect.fn("ModThreads.prompt_send")(function* (
      mod: UiModId,
      args: ReadonlyArray<unknown>,
      event: ModHost.ModEvent | undefined,
    ) {
      const [text, options] = args;

      if (typeof text !== "string" || text.trim() === "" || text.length > MAX_TEXT) {
        return yield* uiModFailure(mod, "Pass the message as text.");
      }
      const { thread: named, queue } = (options ?? {}) as { thread?: unknown; queue?: unknown };
      const thread = yield* threadOf(mod, named, event);
      const now = yield* Effect.clockWith((clock) => clock.currentTimeMillis);
      const key = `${mod}\n${thread.id}`;
      const recent = (sends.get(key) ?? []).filter((at) => at > now - SENDS_WINDOW_MS);
      if (recent.length >= MAX_SENDS) {
        return yield* uiModFailure(
          mod,
          `A mod may send a thread ${MAX_SENDS} messages in ten minutes.`,
        );
      }
      sends.set(key, [...recent, now]);
      const id = yield* random.uuidV4();
      // Under the thread's own modes, and marked as not from the user.
      yield* threads.sendToThread({
        projectId: thread.projectId,
        threadId: thread.id,
        commandId: CommandId.make(`mod:${mod}:${id}`),
        messageId: MessageId.make(`message:mod:${id}`),
        text,
        attachments: [],
        mode: queue === true ? "queue" : "auto",
        createdBy: "agent",
        creationSource: "mcp",
      });
    }),
    "turn.abort": Effect.fn("ModThreads.turn_abort")(function* (
      mod: UiModId,
      args: ReadonlyArray<unknown>,
      event: ModHost.ModEvent | undefined,
    ) {
      const [options] = args;

      const thread = yield* threadOf(
        mod,
        (options as { thread?: unknown } | undefined)?.thread,
        event,
      );
      const id = yield* random.uuidV4();
      yield* threads.interruptThread({
        projectId: thread.projectId,
        threadId: thread.id,
        commandId: CommandId.make(`mod:${mod}:${id}`),
        reason: `Stopped by the mod "${mod}".`,
      });
    }),
  });

  // From now on: what happened before the server started is not news.
  yield* engine.streamReactorEvents("withTurnItems").pipe(
    Stream.runForEach((event) => {
      const heard = modEventOf(event);
      if (heard === undefined || !host.listens(heard.event, heard.e)) return Effect.void;
      // Not waited for: a slow mod must not hold up the next event.
      return Effect.promise(() => host.dispatch({ ...heard, core: async () => ({}) })).pipe(
        Effect.ignoreCause({ log: true }),
        Effect.forkScoped,
        Effect.asVoid,
      );
    }),
    Effect.ignoreCause({ log: true }),
    Effect.forkScoped,
  );
});

/** Lets mods hear what happens in threads, and act in them. */
export const layer = Layer.effectDiscard(make);
