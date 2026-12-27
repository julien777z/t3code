import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import type { UiModError, UiModVersion } from "@t3tools/contracts/uiMod";
import { UI_MOD_GUIDE } from "@t3tools/shared/uiMods";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Struct from "effect/Struct";

import * as ModHost from "../../../modHost/ModHost.ts";
import * as UiAudit from "../../../uiAudit/UiAudit.ts";
import * as UiMods from "../../../uiMods.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { UiAuditToolkit, UiModsToolkit } from "./tools.ts";

const refused = (message: string) =>
  new OrchestratorMcpFailure({ code: "invalid_request", message });
const refusal = ({ message }: UiModError) => refused(message);

const draftOf = ({ background, ...rest }: UiModVersion) => ({
  ...rest,
  ...(background === undefined ? {} : { background: Struct.omit(background, ["image"]) }),
});

const partsOf = (version: UiModVersion | null | undefined) =>
  (["panel", "strip", "css", "background"] as const).filter(
    (part) => version?.[part] !== undefined,
  );

const WAITING =
  "The user has to approve this in T3 Code: in this thread, or in Settings > Mods. Tell them it is waiting. Do not say it is on.";

export const layer = McpToolAccess.toLayer(UiModsToolkit, {
  t3_mods_read: McpToolAccess.reads(({ id }) =>
    Effect.gen(function* () {
      const mods = yield* (yield* UiMods.UiModService).list.pipe(Effect.mapError(refusal));
      const found = mods.find((mod) => mod.id === id);
      const host = yield* Effect.serviceOption(ModHost.ModHost);
      if (id !== undefined && found === undefined) {
        return yield* refused(`There is no mod named "${id}".`);
      }
      const newest = UiMods.newestVersion(found);
      return {
        mods: mods.map(({ approved, pending, ...mod }) => {
          const version = pending?.version ?? approved;
          const problem = Option.getOrUndefined(host)?.problemOf(mod.id)?.detail;
          return {
            id: mod.id,
            name: version?.name ?? mod.id,
            shown: mod.enabled,
            ...(pending === null ? {} : { waiting: pending.kind }),
            ...(problem === undefined ? {} : { problem }),
            parts: partsOf(version),
          };
        }),
        ...(newest ? { mod: draftOf(newest), revision: UiMods.versionRevision(newest) } : {}),
        guide: UI_MOD_GUIDE,
      };
    }),
  ),
  t3_mod_set: McpToolAccess.writesEnvironment(
    ({ id, backgroundImage, revision: replaces = null, ...draft }, check) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const mods = yield* UiMods.UiModService;
        yield* check;
        const { waits, revision } = yield* mods
          .propose({
            id,
            draft,
            imagePath: backgroundImage,
            threadId: scope.thread?.threadId,
            replaces,
          })
          .pipe(Effect.mapError(refusal));
        return {
          id,
          revision,
          waitsForApproval: waits,
          next: waits ? WAITING : "This is what the user already approved, so nothing changed.",
        };
      }),
  ),
  t3_mod_change: McpToolAccess.writesEnvironment(({ id, change }, check) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const mods = yield* UiMods.UiModService;
      yield* check;
      const { waits } = yield* mods
        .proposeChange({ id, kind: change, threadId: scope.thread?.threadId })
        .pipe(Effect.mapError(refusal));
      return { id, waitsForApproval: waits, next: waits ? WAITING : "Done." };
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
      const { png, ...result } = yield* (yield* UiAudit.UiAudit)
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
        ...result,
        note: AUDIT_NOTE,
        screenshot: { mimeType: "image/png" as const, data: png, width, height },
      };
    }),
  ),
});
