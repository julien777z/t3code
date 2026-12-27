import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { UI_MOD_GUIDE } from "@t3tools/shared/uiMods";
import * as Effect from "effect/Effect";

import * as UiAudit from "../../../uiAudit/UiAudit.ts";
import * as UiMods from "../../../uiMods.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { UiAuditToolkit, UiModsToolkit } from "./tools.ts";

const refused = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });

const partsOf = ({ file }: UiMods.StoredUiMod) =>
  (["panel", "strip", "css", "background"] as const).filter((part) => file[part] !== undefined);

export const layer = McpToolAccess.toLayer(UiModsToolkit, {
  t3_mods_read: McpToolAccess.reads(({ id }) =>
    Effect.gen(function* () {
      const mods = yield* (yield* UiMods.UiModService).list;
      const found = mods.find((mod) => mod.id === id);
      if (id !== undefined && found === undefined) {
        return yield* refused(`There is no mod named "${id}".`);
      }
      return {
        mods: mods.map((mod) => ({
          id: mod.id,
          name: mod.file.name,
          enabled: mod.file.enabled,
          parts: partsOf(mod),
        })),
        ...(found === undefined ? {} : { mod: found.file }),
        guide: UI_MOD_GUIDE,
      };
    }),
  ),
  t3_mod_set: McpToolAccess.writesEnvironment(({ id, backgroundImage, ...file }, check) =>
    Effect.gen(function* () {
      const mods = yield* UiMods.UiModService;
      yield* check;
      yield* mods
        .set({ id, file, imagePath: backgroundImage })
        .pipe(Effect.mapError(({ message }) => refused(message)));
      return {
        id,
        enabled: file.enabled,
        next: file.enabled
          ? "On in every connected client. Check it with t3_ui_audit."
          : "Saved as a draft. Check it with t3_ui_audit and `mods`, then set it with enabled: true.",
      };
    }),
  ),
  t3_mod_delete: McpToolAccess.writesEnvironment(({ id }, check) =>
    Effect.gen(function* () {
      const mods = yield* UiMods.UiModService;
      yield* check;
      yield* mods.delete(id).pipe(Effect.mapError(({ message }) => refused(message)));
      return { id };
    }),
  ),
});

const AUDIT_NOTE =
  "Pictured with a read-only sign-in, so sending, terminals and previews look disabled. It shows the server's theme, not one a device chose for itself, and only the web app, not the phone apps.";

export const layerAudit = McpToolAccess.toLayer(UiAuditToolkit, {
  t3_ui_audit: McpToolAccess.writesEnvironment((input) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const view = input.view ?? (scope.thread === undefined ? "home" : "thread");
      if (view === "thread" && scope.thread === undefined) {
        return yield* refused("There is no calling thread. Use the home or settings view.");
      }
      const width = input.width ?? 1280;
      const height = input.height ?? 800;
      const { png, findings, consoleMessages } = yield* (yield* UiAudit.UiAudit)
        .run({
          view,
          threadId: scope.thread?.threadId,
          mods: input.mods,
          panel: input.panel,
          appearance: input.appearance ?? "dark",
          width,
          height,
        })
        .pipe(
          Effect.mapError(
            ({ message }) => new OrchestratorMcpFailure({ code: "orchestration_error", message }),
          ),
        );
      return {
        findings,
        consoleMessages,
        note: AUDIT_NOTE,
        screenshot: { mimeType: "image/png" as const, data: png, width, height },
      };
    }),
  ),
});
