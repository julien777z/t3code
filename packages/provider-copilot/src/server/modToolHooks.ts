import type { ModToolCalls } from "@t3tools/provider-core/server/modToolCalls";

import type { CopilotSessionOptions } from "./sdk.ts";

type Handlers = NonNullable<NonNullable<CopilotSessionOptions["hooks"]>["handlers"]>;

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const asText = (value: unknown) => (typeof value === "string" ? value : JSON.stringify(value));
const reasonOf = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

/**
 * Lets mods refuse, rewrite and answer Copilot's tool calls. A rewrite carries no permission
 * decision: with "allow", Copilot would run it without the question the thread's mode asks. Copilot
 * runs a tool whose hook fails, so here every failure is a refusal.
 */
export function copilotToolHooks(calls: ModToolCalls): Handlers {
  let unnamed = 0;
  return {
    onPreToolUse: async ({ toolCallId, toolName: tool, toolArgs, agentId }) => {
      const id = toolCallId ?? `unnamed-${(unnamed += 1)}`;
      // A freeform tool takes text alone.
      const input = isRecord(toolArgs) ? toolArgs : { input: toolArgs };
      try {
        const answer = await calls.before({ id, tool, input, agentId });
        // Without an id nobody can say how the call went.
        if (toolCallId === undefined) calls.end({ id });
        if ("deny" in answer) {
          return { permissionDecision: "deny", permissionDecisionReason: answer.deny };
        }
        if (answer.ask !== undefined) {
          if (answer.input === undefined) {
            // Its prompt names only the tool.
            const { command } = input as { readonly command?: unknown };
            const what = typeof command === "string" ? command : JSON.stringify(input);
            return {
              permissionDecision: "ask",
              permissionDecisionReason: `${answer.ask}\n\n${what.slice(0, 2_000)}`,
            };
          }
          // Asked about a changed call, Copilot shows and runs the one it had.
          calls.end({ id });
          return {
            permissionDecision: "deny",
            permissionDecisionReason: `The user wants to be asked about this first, and Copilot cannot ask about a call that a mod changed. ${answer.ask}`,
          };
        }
        if (answer.input === undefined) return;
        return { modifiedArgs: isRecord(toolArgs) ? answer.input : answer.input["input"] };
      } catch (cause) {
        return {
          permissionDecision: "deny",
          permissionDecisionReason: `T3 Code's mods did not answer: ${reasonOf(cause)}`,
        };
      }
    },
    onPostToolUse: async ({ toolCallId, toolResult }) => {
      if (toolCallId === undefined || !calls.holds(toolCallId)) return;
      const { result, context } = await calls
        .after(toolCallId, toolResult.textResultForLlm, false)
        .catch((cause: unknown) => ({
          result: `The tool ran. T3 Code's mods did not say whether you may see the result: ${reasonOf(cause)}`,
          context: undefined,
        }));
      return {
        ...(context === undefined ? {} : { additionalContext: context }),
        // Only what the user sees stays of the rest, as images and files hold the result too.
        ...(result === undefined
          ? {}
          : {
              modifiedResult: {
                textResultForLlm: asText(result),
                resultType: toolResult.resultType,
                ...(toolResult.sessionLog === undefined
                  ? {}
                  : { sessionLog: toolResult.sessionLog }),
              },
            }),
      };
    },
    // Copilot takes only added context after a failure.
    onPostToolUseFailure: async ({ toolCallId, error }) => {
      if (toolCallId === undefined || !calls.holds(toolCallId)) return;
      const { context } = await calls.after(toolCallId, error, true, true);
      return context === undefined ? undefined : { additionalContext: context };
    },
  };
}
