import type { OrchestrationV2TurnItem } from "@t3tools/contracts/orchestrationV2";
import type { UiModDrawInput, UiModDrawResult } from "@t3tools/contracts/uiMod";
import * as Effect from "effect/Effect";

import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import { uiModFailure } from "../uiMods.ts";
import * as ModHost from "./ModHost.ts";
import { isToolItem, toolDetailOf } from "./ModThreads.ts";

const MAX_TEXT = 20_000;

/** What a mod is told about a row. Only what is finished is drawn, so it is told once. */
function rowOf(place: "tool" | "message", item: OrchestrationV2TurnItem) {
  const { status } = item;
  if (status !== "completed" && status !== "failed") return undefined;
  if (place === "message") {
    if (item.type !== "user_message" && item.type !== "assistant_message") return undefined;
    return {
      from: item.type === "user_message" ? item.createdBy : "assistant",
      text: item.text.slice(0, MAX_TEXT),
    };
  }
  if (!isToolItem(item)) return undefined;
  return {
    kind: item.type,
    title: item.title,
    status,
    ...toolDetailOf(item),
    ...(item.type === "command_execution" ? { output: item.output?.slice(0, MAX_TEXT) } : {}),
  };
}

/** Draws the rows a client shows, through the mods that draw at those places. */
export const drawModRows = Effect.fn("drawModRows")(
  function* ({ threadId, rows }: UiModDrawInput) {
    const host = yield* ModHost.ModHost;
    const threads = yield* ThreadManagementService.ThreadManagementService;
    if (!host.hears("ui.render")) return { drawings: rows.map(() => null) };
    const drawings = yield* Effect.forEach(
      rows,
      Effect.fnUntraced(function* ({ place, itemId }) {
        if (place === "header") {
          const shell = yield* threads.getThreadShell(threadId);
          if (shell === null) return null;
          const { title, branch } = shell;
          return yield* Effect.promise(() => host.draw({ place, thread: threadId, title, branch }));
        }
        if (itemId === undefined) return null;
        const { item } = yield* threads.getTurnItem({ threadId, itemId });
        const row = item && rowOf(place, item);
        if (!row) return null;
        return yield* Effect.promise(() =>
          host.draw({ ...row, place, thread: threadId, item: itemId }),
        );
      }),
      { concurrency: 8 },
    );
    return { drawings } satisfies UiModDrawResult;
  },
  Effect.mapError((cause) => uiModFailure("all", "The rows could not be drawn.", cause)),
);
