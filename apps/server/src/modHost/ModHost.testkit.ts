import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";

import type * as ModHost from "./ModHost.ts";

/** A host with no mods, for a test to give the parts it is about. */
export const idleModHost: ModHost.ModHost["Service"] = {
  listens: () => false,
  hears: () => false,
  checksTools: () => false,
  hearsTyping: () => false,
  commands: () => [],
  commandOwner: () => undefined,
  tools: () => [],
  draws: () => [],
  draw: async () => null,
  signals: Stream.empty,
  statuses: () => new Map(),
  call: () => Effect.die("unused"),
  streamState: () => Stream.empty,
  problemOf: () => undefined,
  provide: () => {},
  statusChanges: Stream.empty,
  dispatch: async ({ e, core }) => ({ answer: await core(e, []), by: [] }),
};
