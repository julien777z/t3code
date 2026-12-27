import { defineRule } from "@oxlint/plugins";

const WRITES_MODULE = /(?:^|\/)(?:LayoutCommandApprovalWrites|UiModApprovalWrites)(?:\.ts)?$/u;

const message =
  "Only the client RPCs a person's session calls (ws.ts) record an approval of a worktree layout command or of a mod. Nothing an agent can reach may import LayoutCommandApprovalWrites or UiModApprovalWrites: read approvals through LayoutCommandApprovals or UiModService instead.";

const importsWrites = (source: unknown) =>
  typeof source === "object" &&
  source !== null &&
  "value" in source &&
  typeof source.value === "string" &&
  WRITES_MODULE.test(source.value);

export default defineRule({
  meta: {
    type: "problem",
    docs: {
      description:
        "Keep the modules that record a person's approvals out of everything but the client RPCs.",
    },
  },
  create(context) {
    return {
      ImportDeclaration(node) {
        if (importsWrites(node.source)) context.report({ node, message });
      },
      ExportNamedDeclaration(node) {
        if (importsWrites(node.source)) context.report({ node, message });
      },
      ExportAllDeclaration(node) {
        if (importsWrites(node.source)) context.report({ node, message });
      },
      ImportExpression(node) {
        if (importsWrites(node.source)) context.report({ node, message });
      },
    };
  },
});
