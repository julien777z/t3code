import { CommandId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2Run,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { PROVIDER_DISPLAY_NAMES } from "@t3tools/contracts/model";
import type { UiModId } from "@t3tools/contracts/uiMod";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import { forkParked } from "../serverActivation.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import { uiModFailure } from "../uiMods.ts";
import { isCodexAsking } from "./codexModHook.ts";
import * as ModHost from "./ModHost.ts";

const ENDED: ReadonlySet<OrchestrationV2Run["status"]> = new Set([
  "completed",
  "failed",
  "cancelled",
  "interrupted",
]);
const MAX_MESSAGES = 200;
const MAX_TEXT = 100_000;
const MAX_LINE = 4_000;
/** A mod that answers each turn with a message would keep an agent working for ever. */
const MAX_SENDS = 20;
const SENDS_WINDOW_MS = 10 * 60_000;

const MAX_REMEMBERED = 5_000;

/** Whether something is new. It forgets the oldest, which no longer change. */
function makeOnce() {
  const seen = new Set<string>();
  return (id: string) => {
    if (seen.has(id)) return false;
    seen.add(id);
    if (seen.size > MAX_REMEMBERED) seen.delete(seen.values().next().value!);
    return true;
  };
}

const TOOL_ITEMS: ReadonlySet<OrchestrationV2TurnItem["type"]> = new Set([
  "command_execution",
  "file_change",
  "file_search",
  "web_search",
  "dynamic_tool",
]);
export const isToolItem = (item: OrchestrationV2TurnItem) => TOOL_ITEMS.has(item.type);
/** What a finished tool did, as far as every provider tells it. */
export const toolDetailOf = (item: OrchestrationV2TurnItem) => {
  switch (item.type) {
    case "command_execution":
      return { command: item.input, exitCode: item.exitCode };
    case "file_change":
      return { file: item.fileName };
    case "dynamic_tool":
      return { tool: item.toolName };
    default:
      return {};
  }
};

/**
 * What mods hear of committed events. A finished turn or message is stored again later, for its
 * checkpoint or by a mod itself, so each is told once, and only if it ended after `since`.
 */
export function makeModEvents(since: DateTime.Utc) {
  const once = makeOnce();
  /** What mods last heard of each thread. */
  const threads = new Map<string, string>();
  const isNews = (completedAt: DateTime.Utc | null) =>
    completedAt !== null && DateTime.isGreaterThanOrEqualTo(completedAt, since);
  return (
    event: OrchestrationV2DomainEvent,
  ): { readonly event: string; readonly e: ModHost.ModEvent } | undefined => {
    if (event.type === "run.updated") {
      const { status, id, threadId, startedAt, completedAt } = event.payload;
      const e = { thread: threadId, turn: id };
      if (status === "running") {
        return once(`start:${id}`) ? { event: "turn.start", e } : undefined;
      }
      // One cancelled in the queue never was a turn.
      return ENDED.has(status) && startedAt !== null && isNews(completedAt) && once(`end:${id}`)
        ? { event: "turn.end", e: { ...e, status } }
        : undefined;
    }
    if ("archivedAt" in event.payload) {
      const { id, projectId, title, branch, archivedAt, settledAt, deletedAt } = event.payload;
      const e = {
        thread: id,
        project: projectId,
        title,
        branch,
        archived: archivedAt !== null,
        settled: settledAt !== null,
        deleted: deletedAt !== null,
      };
      // Threads are stored again for much that a mod cannot see here.
      const now = JSON.stringify(e);
      if (threads.get(id) === now) return undefined;
      threads.set(id, now);
      if (threads.size > MAX_REMEMBERED) threads.delete(threads.keys().next().value!);
      return { event: "thread.changed", e };
    }
    if (event.type === "subagent.updated") {
      const { id, threadId, runId, title, prompt, status, startedAt } = event.payload;
      const isNew = startedAt !== null && DateTime.isGreaterThanOrEqualTo(startedAt, since);
      return status === "running" && isNew && once(`spawn:${id}`)
        ? { event: "agent.spawn", e: { thread: threadId, turn: runId, agent: id, title, prompt } }
        : undefined;
    }
    if (event.type !== "turn-item.updated") return undefined;
    const item = event.payload;
    if (isToolItem(item)) {
      const { id, threadId, runId, title, status, completedAt } = item;
      if (status !== "completed" && status !== "failed") return undefined;
      if (!isNews(completedAt) || !once(`tool:${id}`)) return undefined;
      return {
        event: "tool.done",
        e: { thread: threadId, turn: runId, kind: item.type, title, status, ...toolDetailOf(item) },
      };
    }
    if (item.status !== "completed") return undefined;
    if (item.type !== "user_message" && item.type !== "assistant_message") return undefined;
    if (item.type === "assistant_message" && item.streaming) return undefined;
    if (!isNews(item.completedAt) || !once(`message:${item.id}`)) return undefined;
    return {
      event: "message",
      e: {
        thread: item.threadId,
        turn: item.runId,
        from: item.type === "user_message" ? item.createdBy : "assistant",
        text: item.text,
      },
    };
  };
}

/** Counts what each mod sends each thread. False once it may send no more for now. */
export function makeSendLimit() {
  const sends = new Map<string, ReadonlyArray<number>>();
  return (mod: UiModId, thread: string, now: number) => {
    const key = `${mod}\n${thread}`;
    const recent = (sends.get(key) ?? []).filter((at) => at > now - SENDS_WINDOW_MS);
    if (recent.length >= MAX_SENDS) return false;
    sends.set(key, [...recent, now]);
    return true;
  };
}

/** Providers whose adapter passes every tool call through the mods. Codex does from 0.148 on. */
const CHECKED_DRIVERS: ReadonlySet<string> = new Set(["claudeAgent", "githubCopilot", "pi"]);
const checksToolCalls = (driver: string, threadId: ThreadId) =>
  CHECKED_DRIVERS.has(driver) || (driver === "codex" && isCodexAsking(threadId));

const make = Effect.gen(function* () {
  const adapters = yield* ProviderAdapterRegistry.ProviderAdapterRegistryV2;
  const host = yield* ModHost.ModHost;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const engine = yield* Orchestrator.OrchestratorV2;
  const random = yield* SecureRandom.SecureRandom;
  const maySend = makeSendLimit();
  const mayAppend = makeSendLimit();
  const idAllocator = yield* IdAllocator.IdAllocatorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const eventSink = yield* EventSink.EventSinkV2;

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

  /** Adds a line of T3 Code's own to a thread. */
  const writeNotice = Effect.fnUntraced(function* (
    run: Pick<OrchestrationV2Run, "id" | "threadId" | "rootNodeId">,
    signal: string,
    message: string,
  ) {
    const now = yield* DateTime.now;
    yield* eventSink.write({
      events: [
        {
          type: "turn-item.updated",
          id: yield* idAllocator.allocate.event({ threadId: run.threadId }),
          threadId: run.threadId,
          runId: run.id,
          occurredAt: now,
          payload: {
            id: idAllocator.derive.runSignalTurnItem({ runId: run.id, signal }),
            type: "system_notice",
            message,
            level: "info",
            threadId: run.threadId,
            runId: run.id,
            nodeId: run.rootNodeId,
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            // The write places it after the run's other items.
            ordinal: 0,
            status: "completed",
            title: null,
            startedAt: now,
            completedAt: now,
            updatedAt: now,
          },
        },
      ],
    });
  });
  /** For a line nobody waits for: a failure is logged, as nobody can act on it. */
  const addNotice = (...line: Parameters<typeof writeNotice>) =>
    writeNotice(...line).pipe(Effect.ignoreCause({ log: true }));

  const saidUnchecked = makeOnce();
  /** A mod that checks tool calls must not seem to work where the provider lets nobody check. */
  const sayUnchecked = Effect.fnUntraced(
    function* (run: OrchestrationV2Run) {
      if (!host.hears("tool.call")) return;
      const { driver } = yield* adapters.get(run.providerInstanceId);
      if (checksToolCalls(driver, run.threadId) || !saidUnchecked(run.threadId)) return;
      const name = PROVIDER_DISPLAY_NAMES[driver] ?? driver;
      yield* addNotice(
        run,
        "mods-unchecked",
        `Your mods cannot check this agent's tool calls: ${name} does not ask T3 Code about them here.`,
      );
    },
    Effect.ignoreCause({ log: true }),
  );

  host.provide({
    "session.info": ({ id: mod }, [options], event) =>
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
      { id: mod }: ModHost.ModCaller,
      args: ReadonlyArray<unknown>,
      event: ModHost.ModEvent | undefined,
    ) {
      const [options] = args;

      const { thread: named, limit } = (options ?? {}) as { thread?: unknown; limit?: unknown };
      const thread = yield* threadOf(mod, named, event);
      const { runs } = yield* threads.getThreadRecords(thread.id, ["runs"]);
      const count = typeof limit === "number" ? Math.min(limit, MAX_MESSAGES) : 50;
      // The newest only: a mod may ask after every turn, however long the thread is.
      const items = yield* projections.getTurnItemTail(thread.id, {
        // Imported messages belong to no run.
        runIds: [null, ...runs.flatMap((run) => (run.status === "rolled_back" ? [] : [run.id]))],
        types: ["user_message", "assistant_message"],
        limit: Math.max(1, Math.floor(count)),
      });
      return items
        .toSorted((left, right) => left.ordinal - right.ordinal)
        .flatMap((item) =>
          item.type === "user_message"
            ? [{ from: item.createdBy, text: item.text }]
            : item.type === "assistant_message"
              ? [{ from: "assistant", text: item.text }]
              : [],
        );
    }),
    "prompt.send": Effect.fn("ModThreads.prompt_send")(function* (
      { id: mod, name }: ModHost.ModCaller,
      args: ReadonlyArray<unknown>,
      event: ModHost.ModEvent | undefined,
    ) {
      const [text, options] = args;

      if (typeof text !== "string" || text.trim() === "" || text.length > MAX_TEXT) {
        return yield* uiModFailure(mod, "Pass the message as text.");
      }
      const { thread: named, queue } = (options ?? {}) as { thread?: unknown; queue?: unknown };
      const thread = yield* threadOf(mod, named, event);
      const sentAt = yield* Clock.currentTimeMillis;
      if (!maySend(mod, thread.id, sentAt)) {
        return yield* uiModFailure(
          mod,
          `A mod may send a thread ${MAX_SENDS} messages in ten minutes.`,
        );
      }
      const id = yield* random.uuidV4();
      // Under the thread's own modes, and marked as not from the user.
      const { run } = yield* threads.sendToThread({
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
      // The message only says that no user typed it.
      yield* addNotice(run, `mod-sent:${id}`, `The mod ${name} sent a message to this thread.`);
    }),
    "session.append": Effect.fn("ModThreads.session_append")(function* (
      { id: mod, name }: ModHost.ModCaller,
      args: ReadonlyArray<unknown>,
      event: ModHost.ModEvent | undefined,
    ) {
      const [text, options] = args;

      if (typeof text !== "string" || text.trim() === "" || text.length > MAX_LINE) {
        return yield* uiModFailure(mod, `Pass the line as text of up to ${MAX_LINE} characters.`);
      }
      const thread = yield* threadOf(
        mod,
        (options as { thread?: unknown } | undefined)?.thread,
        event,
      );
      if (!mayAppend(mod, thread.id, yield* Clock.currentTimeMillis)) {
        return yield* uiModFailure(mod, `A mod may add ${MAX_SENDS} lines in ten minutes.`);
      }
      const { runs } = yield* threads.getThreadRecords(thread.id, ["runs"]);
      // A queued message has no place in the thread yet.
      const latest = runs
        .filter(({ startedAt }) => startedAt !== null)
        .toSorted((left, right) => right.ordinal - left.ordinal)[0];
      if (latest === undefined) {
        return yield* uiModFailure(mod, "The thread has no messages yet.");
      }
      yield* writeNotice(latest, `mod-line:${yield* random.uuidV4()}`, `${name}: ${text}`);
    }),
    "turn.abort": Effect.fn("ModThreads.turn_abort")(function* (
      { id: mod }: ModHost.ModCaller,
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

  const modEventOf = makeModEvents(yield* DateTime.now);
  yield* engine.streamReactorEvents("withTurnItems").pipe(
    Stream.runForEach((event) => {
      const heard = modEventOf(event);
      if (heard === undefined) return Effect.void;
      const said =
        heard.event === "turn.start" && event.type === "run.updated"
          ? sayUnchecked(event.payload)
          : Effect.void;
      if (!host.listens(heard.event, heard.e)) return said;
      // Not waited for: a slow mod must not hold up the next event.
      return Effect.promise(() => host.dispatch({ ...heard, core: async () => ({}) })).pipe(
        Effect.ignoreCause({ log: true }),
        Effect.forkScoped,
        Effect.andThen(said),
      );
    }),
    Effect.ignoreCause({ log: true }),
    forkParked,
  );
});

/** Lets mods hear what happens in threads, and act in them. */
export const layer = Layer.effectDiscard(make);
