import { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import {
  UiModChangeKind,
  UiModDraft,
  uiModDraftFields,
  UiModId,
  UiModRevision,
} from "@t3tools/contracts/uiMod";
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

const Proposed = Schema.Struct({
  id: UiModId,
  /** Whether a person still has to approve it. */
  waitsForApproval: Schema.Boolean,
  next: Schema.String,
});

const ModsReadTool = Tool.make("t3_mods_read", {
  ...shared,
  description:
    "Read T3 Code's mods (panels, strips above the message box, CSS tweaks, backgrounds), what waits for the user's approval, and the guide to write them. Call before `t3_mod_set`.",
  parameters: Schema.Struct({
    id: Schema.optionalKey(
      UiModId.annotate({ description: "Also return this mod's newest content." }),
    ),
  }),
  success: Schema.Struct({
    mods: Schema.Array(
      Schema.Struct({
        id: UiModId,
        name: Schema.String,
        shown: Schema.Boolean,
        waiting: Schema.optionalKey(UiModChangeKind),
        /** Why its code does not run. */
        problem: Schema.optionalKey(Schema.String),
        parts: Schema.Array(Schema.String),
      }),
    ),
    mod: Schema.optionalKey(UiModDraft),
    /** What `mod` is, for `t3_mod_set` to replace. */
    revision: Schema.optionalKey(UiModRevision),
    guide: Schema.String,
  }),
})
  .annotate(Tool.Title, "Read mods")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const ModSetTool = Tool.make("t3_mod_set", {
  ...shared,
  description:
    "Propose a panel, strip, CSS tweak or background for T3 Code itself, only when the user asks. Creates mod `id` or replaces its content whole. The user approves each edit in T3 Code; until then clients keep the last approved version. Check the draft with `t3_ui_audit` before you ask them. Live full-access or default caller thread only.",
  parameters: Schema.Struct({
    id: UiModId,
    revision: Schema.optionalKey(
      UiModRevision.annotate({
        description:
          "To change an existing mod: its `revision` from `t3_mods_read` or your last `t3_mod_set`.",
      }),
    ),
    ...uiModDraftFields,
    backgroundImage: Schema.optionalKey(
      Schema.String.annotate({
        description: "Absolute path of the image for `background`. Omit to keep the current one.",
      }),
    ),
  }),
  success: Schema.Struct({ ...Proposed.fields, revision: UiModRevision }),
})
  .annotate(Tool.Title, "Propose a mod")
  .annotate(Tool.Destructive, false);

const ModChangeTool = Tool.make("t3_mod_change", {
  ...shared,
  description:
    "Propose turning a T3 Code mod on or off, or deleting it, only when the user asks. The user approves it in T3 Code.",
  parameters: Schema.Struct({
    id: UiModId,
    change: Schema.Literals(["on", "off", "delete"]),
  }),
  success: Proposed,
})
  .annotate(Tool.Title, "Propose a mod change")
  .annotate(Tool.Destructive, false);

export const UiAuditTool = Tool.make("t3_ui_audit", {
  ...shared,
  dependencies: [...shared.dependencies, UiAudit.UiAudit],
  description:
    "See T3 Code itself with a mod or theme applied: returns a picture of the web app and what is wrong in it, such as unreadable text, hidden controls, CSS that matches nothing and page errors. `mods` shows those mods' newest edits, approved or not, in this picture only, and reports only what they change. Live full-access or default caller thread only.",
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
    revisions: Schema.Record(UiModId, UiModRevision),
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
  .annotate(Tool.Destructive, false);

export const UiModsToolkit = Toolkit.make(ModsReadTool, ModSetTool, ModChangeTool);
export const UiAuditToolkit = Toolkit.make(UiAuditTool);
