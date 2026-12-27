import { CommandId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2DomainEvent,
  OrchestrationV2Run,
} from "@t3tools/contracts/orchestrationV2";
import type { UiModId } from "@t3tools/contracts/uiMod";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import { forkParked } from "../serverActivation.ts";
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

/**
 * What mods hear of committed events. A finished turn or message is stored again later, for its
 * checkpoint or by a mod itself, so each is told once, and only if it ended after `since`.
 */
export function makeModEvents(since: DateTime.Utc) {
  const once = makeOnce();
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
    if (event.type !== "turn-item.updated" || event.payload.status !== "completed") {
      return undefined;
    }
    const item = event.payload;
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

const make = Effect.gen(function* () {
  const host = yield* ModHost.ModHost;
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const engine = yield* Orchestrator.OrchestratorV2;
  const random = yield* SecureRandom.SecureRandom;
  const maySend = makeSendLimit();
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
      const now = yield* DateTime.now;
      yield* eventSink
        .write({
          events: [
            {
              type: "turn-item.updated",
              id: yield* idAllocator.allocate.event({ threadId: thread.id }),
              threadId: thread.id,
              runId: run.id,
              occurredAt: now,
              payload: {
                id: idAllocator.derive.runSignalTurnItem({
                  runId: run.id,
                  signal: `mod-sent:${id}`,
                }),
                type: "system_notice",
                message: `The mod ${name} sent a message to this thread.`,
                level: "info",
                threadId: thread.id,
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
        })
        .pipe(
          // The message is sent. A mod that heard of a failure would send it again.
          Effect.ignoreCause({ log: true }),
        );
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
      if (heard === undefined || !host.listens(heard.event, heard.e)) return Effect.void;
      // Not waited for: a slow mod must not hold up the next event.
      return Effect.promise(() => host.dispatch({ ...heard, core: async () => ({}) })).pipe(
        Effect.ignoreCause({ log: true }),
        Effect.forkScoped,
        Effect.asVoid,
      );
    }),
    Effect.ignoreCause({ log: true }),
    forkParked,
  );
});

/** Lets mods hear what happens in threads, and act in them. */
export const layer = Layer.effectDiscard(make);
