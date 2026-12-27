import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import { UiModFile, UiModId } from "@t3tools/contracts/uiMod";
import * as Schema from "effect/Schema";
import * as Tool from "effect/ai/Tool";
import * as Toolkit from "effect/ai/Toolkit";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as UiAudit from "../../../uiAudit/UiAudit.ts";
import * as UiMods from "../../../uiMods.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    UiMods.UiModService,
  ],
};

const ModsReadTool = Tool.make("t3_mods_read", {
  ...shared,
  description:
    "Read T3 Code's mods (panels, strips above the message box, CSS tweaks, backgrounds) and the guide to write them. Call before `t3_mod_set`.",
  parameters: Schema.Struct({
    id: Schema.optionalKey(UiModId.annotate({ description: "Also return this mod's file." })),
  }),
  success: Schema.Struct({
    mods: Schema.Array(
      Schema.Struct({
        id: UiModId,
        name: Schema.String,
        enabled: Schema.Boolean,
        parts: Schema.Array(Schema.String),
      }),
    ),
    mod: Schema.optionalKey(UiModFile),
    guide: Schema.String,
  }),
})
  .annotate(Tool.Title, "Read mods")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const { version: _version, ...modFields } = UiModFile.fields;

const ModSetTool = Tool.make("t3_mod_set", {
  ...shared,
  description:
    "Add a panel, strip, CSS tweak or background to T3 Code itself, only when the user asks. Creates mod `id` or replaces it whole. With `enabled: false` nobody sees it, so check a draft with `t3_ui_audit` first. Live full-access or default caller thread only.",
  parameters: Schema.Struct({
    id: UiModId,
    ...modFields,
    backgroundImage: Schema.optionalKey(
      Schema.String.annotate({
        description: "Absolute path of the image for `background`. Omit to keep the current one.",
      }),
    ),
  }),
  success: Schema.Struct({ id: UiModId, enabled: Schema.Boolean, next: Schema.String }),
})
  .annotate(Tool.Title, "Set a mod")
  .annotate(Tool.Destructive, true);

const ModDeleteTool = Tool.make("t3_mod_delete", {
  ...shared,
  description: "Delete a T3 Code mod, only when the user asks. To hide one, set `enabled: false`.",
  parameters: Schema.Struct({ id: UiModId }),
  success: Schema.Struct({ id: UiModId }),
})
  .annotate(Tool.Title, "Delete a mod")
  .annotate(Tool.Destructive, true);

export const UiAuditTool = Tool.make("t3_ui_audit", {
  ...shared,
  dependencies: [...shared.dependencies, UiAudit.UiAudit],
  description:
    "See T3 Code itself with a mod or theme applied: returns a picture of the web app and what is wrong in it, such as unreadable text, hidden controls, CSS that matches nothing and page errors. `mods` adds drafts for this picture only and reports only what they change. Live full-access or default caller thread only.",
  parameters: Schema.Struct({
    view: Schema.optionalKey(
      Schema.Literals(["thread", "home", "settings"]).annotate({
        description: "Default `thread`, the calling thread.",
      }),
    ),
    mods: Schema.optionalKey(Schema.Array(UiModId)),
    panel: Schema.optionalKey(UiModId.annotate({ description: "Open this mod's panel." })),
    appearance: Schema.optionalKey(Schema.Literals(["light", "dark"])),
    width: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 360, maximum: 1920 }))),
    height: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 480, maximum: 1200 }))),
  }),
  success: Schema.Struct({
    findings: Schema.Array(Schema.String),
    consoleMessages: Schema.Array(Schema.String),
    note: Schema.String,
    screenshot: Schema.Struct({
      mimeType: Schema.Literal("image/png"),
      data: Schema.String,
      width: Schema.Int,
      height: Schema.Int,
    }),
  }),
})
  .annotate(Tool.Title, "Audit the interface")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

export const UiModsToolkit = Toolkit.make(ModsReadTool, ModSetTool, ModDeleteTool);
export const UiAuditToolkit = Toolkit.make(UiAuditTool);
