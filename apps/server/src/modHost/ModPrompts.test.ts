import { assert, it } from "@effect/vitest";
import { MessageId, RunId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ConversationMessage } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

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
const delivery = { runId: RunId.make("run-beds"), nodeId: null, saysRefusal: true };

it.effect("asks mods once per message and sends the same again after that", () => {
  let asked = 0;
  const layerHost = Layer.succeed(ModHost.ModHost, {
    listens: () => true,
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
