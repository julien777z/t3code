import type { UiModDrawInput, UiModDrawResult } from "@t3tools/contracts/uiMod";
import * as Effect from "effect/Effect";

import type * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import { uiModFailure } from "../uiMods.ts";
import * as ModHost from "./ModHost.ts";
import { isToolItem, toolDetailOf } from "./ModThreads.ts";

const MAX_TEXT = 20_000;
type Row = UiModDrawInput["rows"][number];

/** What a mod is told about a row, or null for one that is not finished: only those are drawn. */
const describeRow = Effect.fnUntraced(function* (
  threadId: UiModDrawInput["threadId"],
  row: Row,
): Effect.fn.Return<
  ModHost.ModEvent | null,
  Orchestrator.OrchestratorV2Error,
  ThreadManagementService.ThreadManagementService
> {
  const threads = yield* ThreadManagementService.ThreadManagementService;
  switch (row.place) {
    case "header": {
      const shell = yield* threads.getThreadShell(threadId);
      return shell && { title: shell.title, branch: shell.branch };
    }
    case "menu": {
      const { messageId, itemId, selection } = row;
      const clicked: ModHost.ModEvent | null =
        messageId !== undefined
          ? yield* describeRow(threadId, { place: "message", messageId })
          : itemId !== undefined
            ? yield* describeRow(threadId, { place: "tool", itemId })
            : null;
      return { ...clicked, ...(selection === undefined ? {} : { selection }) };
    }
    case "message": {
      const message = (yield* threads.getMessagesById(threadId, [row.messageId])).get(
        row.messageId,
      );
      if (message === undefined || message.streaming) return null;
      return {
        message: message.id,
        from: message.role === "user" ? message.createdBy : "assistant",
        text: message.text.slice(0, MAX_TEXT),
      };
    }
    case "tool": {
      const { item } = yield* threads.getTurnItem({ threadId, itemId: row.itemId });
      if (item === null || !isToolItem(item)) return null;
      if (item.status !== "completed" && item.status !== "failed") return null;
      return {
        item: item.id,
        kind: item.type,
        title: item.title,
        status: item.status,
        ...toolDetailOf(item),
        ...(item.type === "command_execution" ? { output: item.output?.slice(0, MAX_TEXT) } : {}),
      };
    }
  }
});

/** Draws the rows a client shows, through the mods that draw at those places. */
export const drawModRows = Effect.fn("drawModRows")(
  function* ({ threadId, rows }: UiModDrawInput) {
    const host = yield* ModHost.ModHost;
    if (!host.hears("ui.render")) return { drawings: rows.map(() => null) };
    const drawings = yield* Effect.forEach(
      rows,
      Effect.fnUntraced(function* (row) {
        // A row that cannot be read stays as it is, and the others are still drawn.
        const told = yield* describeRow(threadId, row).pipe(
          Effect.tapError((cause) => Effect.logDebug("A row could not be read for mods.", cause)),
          Effect.orElseSucceed(() => null),
        );
        if (told === null) return null;
        return yield* Effect.promise(() =>
          host.draw({ ...told, place: row.place, thread: threadId }),
        );
      }),
      { concurrency: 8 },
    );
    return { drawings } satisfies UiModDrawResult;
  },
  Effect.mapError((cause) => uiModFailure("all", "The rows could not be drawn.", cause)),
);
