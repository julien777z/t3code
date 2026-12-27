import { assert, it } from "@effect/vitest";
import { MessageId, RunId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestrationV2ConversationMessage } from "@t3tools/contracts/orchestrationV2";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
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
    dispatch: async ({ e, core }) => {
      asked += 1;
      return { answer: await core({ ...e, text: "Water bed two" }), by: ["Swapper"] };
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

    const command = yield* prompts.apply({ ...message, text: "/compact" }, delivery);
    assert.strictEqual(command.message.text, "/compact");
    assert.strictEqual(asked, 1);
    // What another provider is given later.
    const refused = { ...stored, modOutcome: { by: ["Swapper"], refused: "no" } };
    assert.deepEqual(
      itemsAsSent([stored, refused]).map(({ text }) => text),
      ["Water bed two"],
    );
  }).pipe(Effect.provide(Layer.merge(layerHost, makePersistenceLayers().layerAll)));
});
