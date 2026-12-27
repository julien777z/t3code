import { assert, it } from "@effect/vitest";
import { MessageId, ProjectId, RunId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2AppThread,
  OrchestrationV2ConversationMessage,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as Struct from "effect/Struct";

import * as EventSink from "../orchestration-v2/EventSink.ts";
import { isUnreadSteer } from "../orchestration-v2/NotificationMailbox.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import { restartSteerPrompt } from "../orchestration-v2/restartSteerPrompt.ts";
import { makePersistenceLayers } from "../../testkit/PersistenceLayers.ts";
import * as ModHost from "./ModHost.ts";
import { itemsAsSent } from "./modOutcome.ts";
import { makeModPrompts } from "./ModPrompts.ts";

const at = DateTime.makeUnsafe("2030-01-01T00:00:00.000Z");
const message: OrchestrationV2ConversationMessage = {
  id: MessageId.make("message-beds"),
  threadId: ThreadId.make("thread-beds"),
  runId: null,
  nodeId: null,
  role: "user",
  text: "Water bed one",
  attachments: [],
  streaming: false,
  createdBy: "user",
  creationSource: "web",
  createdAt: at,
  updatedAt: at,
};
const modelSelection = { instanceId: ProviderInstanceId.make("claudeAgent"), model: "haiku" };
const thread: OrchestrationV2AppThread = {
  createdBy: "user",
  creationSource: "web",
  id: message.threadId,
  projectId: ProjectId.make("project-beds"),
  title: "Beds",
  providerInstanceId: modelSelection.instanceId,
  modelSelection,
  runtimeMode: "full-access",
  interactionMode: "default",
  branch: null,
  worktreePath: null,
  branchPullRequest: null,
  activeOrderKey: null,
  activeProviderThreadId: null,
  lineage: {
    parentThreadId: null,
    relationshipToParent: null,
    rootThreadId: message.threadId,
  },
  forkedFrom: null,
  createdAt: at,
  updatedAt: at,
  archivedAt: null,
  settledOverride: null,
  settledAt: null,
  lastVisitedAt: null,
  deletedAt: null,
};
const delivery = { runId: RunId.make("run-beds"), nodeId: null, saysRefusal: true };

it.effect("asks mods once per message and sends the same again after that", () => {
  let asked = 0;
  const layerHost = Layer.succeed(ModHost.ModHost, {
    listens: () => true,
    hears: () => true,
    commands: () => [],
    tools: () => [],
    commandOwner: () => undefined,
    draws: () => [],
    hearsTyping: () => false,
    draw: async () => null,
    signals: Stream.empty,
    statuses: () => new Map(),
    call: () => Effect.die("unused"),
    streamState: () => Stream.empty,
    problemOf: () => undefined,
    provide: () => {},
    statusChanges: Stream.empty,
    dispatch: async ({ e, core }) => {
      asked += 1;
      return { answer: await core({ ...e, text: "Water bed two" }, []), by: ["Swapper"] };
    },
  });
  return Effect.gen(function* () {
    const prompts = yield* makeModPrompts;
    const first = yield* prompts.apply(message, delivery);
    assert.strictEqual(first.message.text, "Water bed two");

    // As after a restart: the message comes from the database.
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const stored = (yield* projections.getMessagesById(message.threadId, [message.id])).get(
      message.id,
    )!;
    assert.strictEqual(stored.text, "Water bed one");
    const again = yield* prompts.apply(stored, delivery);
    assert.strictEqual(again.message.text, "Water bed two");
    assert.strictEqual(asked, 1);

    // What another provider is given later.
    const refused = { ...stored, modOutcome: { by: ["Swapper"], refused: "no" } };
    assert.deepEqual(
      itemsAsSent([stored, refused]).map(({ text }) => text),
      ["Water bed two"],
    );
  }).pipe(Effect.provide(Layer.merge(layerHost, makePersistenceLayers().layerAll)));
});

it.effect("lets a mod refuse a command but not change it", () => {
  const layerHost = Layer.succeed(ModHost.ModHost, {
    listens: () => true,
    hears: () => true,
    commands: () => [],
    tools: () => [],
    commandOwner: () => undefined,
    draws: () => [],
    hearsTyping: () => false,
    draw: async () => null,
    signals: Stream.empty,
    statuses: () => new Map(),
    call: () => Effect.die("unused"),
    streamState: () => Stream.empty,
    problemOf: () => undefined,
    provide: () => {},
    statusChanges: Stream.empty,
    dispatch: async ({ e, core }) => ({
      answer: String(e.text).includes("secret")
        ? { deny: "Not that." }
        : await core({ ...e, text: "changed", context: "more" }, []),
      by: ["Guard"],
    }),
  });
  return Effect.gen(function* () {
    const prompts = yield* makeModPrompts;
    const send = (text: string) =>
      prompts.apply({ ...message, id: MessageId.make(text), text }, delivery);
    assert.strictEqual((yield* send("/compact")).message.text, "/compact");
    assert.strictEqual((yield* send("/review the secret plan")).refused, "Not that.");
  }).pipe(Effect.provide(Layer.merge(layerHost, makePersistenceLayers().layerAll)));
});

it.effect("runs a mod's command, which answers itself or says what to send", () => {
  const layerHost = Layer.succeed(ModHost.ModHost, {
    listens: () => true,
    hears: () => true,
    commands: () => [{ mod: "beds", name: "water" }],
    tools: () => [],
    commandOwner: (name) => (name === "water" ? { id: "beds", name: "Beds" } : undefined),
    draws: () => [],
    hearsTyping: () => false,
    draw: async () => null,
    signals: Stream.empty,
    statuses: () => new Map(),
    call: () => Effect.die("unused"),
    streamState: () => Stream.empty,
    problemOf: () => undefined,
    provide: () => {},
    statusChanges: Stream.empty,
    dispatch: async ({ event, e }) =>
      event === "command.run"
        ? {
            answer: {
              value:
                e["args"] === "all"
                  ? { prompt: "Water every bed" }
                  : { text: `Watered ${String(e["args"])}` },
            },
            by: ["Beds"],
          }
        : // A mod that answers messages itself, without passing them on.
          { answer: { text: "Something else" }, by: ["Swapper"] },
  });
  return Effect.gen(function* () {
    const prompts = yield* makeModPrompts;
    const send = (text: string) =>
      prompts.apply({ ...message, id: MessageId.make(text), text }, delivery);
    const answered = yield* send("/water bed one");
    assert.strictEqual(answered.answered, "Beds: Watered bed one");
    // No provider ever hears of it.
    assert.deepEqual(itemsAsSent([answered.message]), []);
    assert.strictEqual((yield* send("/water all")).message.text, "Water every bed");
    assert.strictEqual((yield* send("/watering")).answered, undefined);
  }).pipe(Effect.provide(Layer.merge(layerHost, makePersistenceLayers().layerAll)));
});

it.effect("restarts a turn with its steers as they were sent, without refused ones", () => {
  const run = delivery.runId;
  const steer = (id: string, text: string, modOutcome: typeof message.modOutcome) => ({
    ...message,
    id: TurnItemId.make(id),
    messageId: MessageId.make(id),
    runId: run,
    type: "user_message",
    inputIntent: "steer",
    providerThreadId: "provider-thread-beds",
    ordinal: 1,
    modOutcome,
  });
  const attempt = {
    runId: run,
    attemptOrdinal: 2,
    reason: "steering_restart",
    providerInstanceId: "claude",
    providerThreadId: "provider-thread-beds",
  };
  type Input = Parameters<typeof restartSteerPrompt>[0];
  return Effect.gen(function* () {
    const store = yield* ProjectionStore.ProjectionStoreV2;
    const { promptText } = yield* restartSteerPrompt({
      attempt,
      attempts: [{ ...attempt, attemptOrdinal: 1 }],
      providerMessage: { ...message, text: "Go on" },
      manualResume: false,
      session: { supportsRestartSteerReceipts: () => true },
    } as unknown as Input).pipe(
      Effect.provideService(
        ProjectionStore.ProjectionStoreV2,
        ProjectionStore.ProjectionStoreV2.of({
          ...store,
          getThreadRecords: (() =>
            Effect.succeed({
              turnItems: [
                steer("changed", "Use ORIGINAL", { by: ["Swapper"], text: "Use SENT" }),
                steer("refused", "Use REFUSED", { by: ["Guard"], refused: "no" }),
              ],
            })) as unknown as typeof store.getThreadRecords,
        }),
      ),
    );
    assert.include(promptText, "SENT");
    assert.include(promptText, "Go on");
    for (const kept of ["ORIGINAL", "REFUSED"]) assert.notInclude(promptText, kept);
  }).pipe(Effect.provide(makePersistenceLayers().layerAll));
});

it.effect("settles a refused steer, so it does not come back as a turn of its own", () => {
  const layerHost = Layer.succeed(ModHost.ModHost, {
    listens: () => true,
    hears: () => true,
    commands: () => [],
    tools: () => [],
    commandOwner: () => undefined,
    draws: () => [],
    hearsTyping: () => false,
    draw: async () => null,
    signals: Stream.empty,
    statuses: () => new Map(),
    call: () => Effect.die("unused"),
    streamState: () => Stream.empty,
    problemOf: () => undefined,
    provide: () => {},
    statusChanges: Stream.empty,
    dispatch: async () => ({ answer: { deny: "Not now." }, by: ["Guard"] }),
  });
  return Effect.gen(function* () {
    const eventSink = yield* EventSink.EventSinkV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const idAllocator = yield* IdAllocator.IdAllocatorV2;
    const { threadId } = message;
    const itemId = idAllocator.derive.userTurnItem({ messageId: message.id });
    const steer: OrchestrationV2TurnItem = {
      ...Struct.omit(message, ["role", "streaming", "createdAt", "id"]),
      id: itemId,
      type: "user_message",
      messageId: message.id,
      inputIntent: "steer",
      runId: delivery.runId,
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 1,
      status: "pending",
      title: null,
      startedAt: at,
      completedAt: null,
    };
    const base = { threadId, occurredAt: at };
    yield* eventSink.write({
      events: [
        {
          ...base,
          id: yield* idAllocator.allocate.event({ threadId }),
          type: "thread.created",
          payload: thread,
        },
        {
          ...base,
          id: yield* idAllocator.allocate.event({ threadId }),
          type: "turn-item.updated",
          runId: delivery.runId,
          payload: steer,
        },
      ],
    });
    const before = yield* projections.getTurnItem({ threadId, itemId });
    assert.isTrue(before !== null && isUnreadSteer(before));

    const { refused } = yield* (yield* makeModPrompts).apply(message, delivery);
    assert.strictEqual(refused, "Not now.");
    const after = yield* projections.getTurnItem({ threadId, itemId });
    assert.isFalse(after !== null && isUnreadSteer(after));
  }).pipe(Effect.provide(Layer.merge(layerHost, makePersistenceLayers().layerAll)));
});
