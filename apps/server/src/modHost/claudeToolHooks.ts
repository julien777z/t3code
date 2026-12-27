import type { HookCallbackMatcher, HookEvent } from "@anthropic-ai/claude-agent-sdk";

import type { ModToolCalls } from "@t3tools/provider-core/server/modToolCalls";

// Above the sixty seconds all hooks of one call share, and the ten a mod has to start.
const TIMEOUT_SECONDS = 90;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** Puts text where this tool's result holds it. Claude drops a result of another shape. */
function withText(result: unknown, text: string): unknown {
  if (typeof result === "string") return text;
  if (Array.isArray(result)) return [{ type: "text", text }];
  if (!isRecord(result)) return undefined;
  if (typeof result.stdout === "string") return { ...result, stdout: text, stderr: "" };
  if (isRecord(result.file) && typeof result.file.content === "string") {
    return { ...result, file: { ...result.file, content: text } };
  }
  return Array.isArray(result.content)
    ? { ...result, content: [{ type: "text", text }] }
    : undefined;
}

/**
 * Lets mods refuse, rewrite and answer Claude's tool calls. A rewrite carries no permission
 * decision: with one, Claude would run it without the question the thread's mode asks.
 */
export function claudeToolHooks(
  calls: ModToolCalls,
): Partial<Record<HookEvent, Array<HookCallbackMatcher>>> {
  return {
    PreToolUse: [
      {
        timeout: TIMEOUT_SECONDS,
        hooks: [
          async (input, _id, { signal }) => {
            if (input.hook_event_name !== "PreToolUse" || !isRecord(input.tool_input)) return {};
            const { hook_event_name: hookEventName, tool_name: tool, tool_use_id: id } = input;
            const before = await calls.before(
              { id, tool, input: input.tool_input, agentId: input.agent_id },
              signal,
            );
            if ("deny" in before) {
              return {
                hookSpecificOutput: {
                  hookEventName,
                  permissionDecision: "deny",
                  permissionDecisionReason: before.deny,
                },
              };
            }
            if (before.input === undefined && before.ask === undefined) return {};
            return {
              hookSpecificOutput: {
                hookEventName,
                ...(before.input === undefined ? {} : { updatedInput: { ...before.input } }),
                ...(before.ask === undefined
                  ? {}
                  : { permissionDecision: "ask", permissionDecisionReason: before.ask }),
              },
            };
          },
        ],
      },
    ],
    SubagentStop: [
      {
        hooks: [
          async (input) => {
            if (input.hook_event_name === "SubagentStop") calls.end({ agentId: input.agent_id });
            return {};
          },
        ],
      },
    ],
    PostToolUse: [
      {
        timeout: TIMEOUT_SECONDS,
        hooks: [
          async (input) => {
            if (input.hook_event_name !== "PostToolUse") return {};
            const { hook_event_name: hookEventName, tool_response: response } = input;
            const { result, context } = await calls.after(input.tool_use_id, response, false);
            const output =
              typeof result === "string" ? (withText(response, result) ?? result) : result;
            return output === undefined && context === undefined
              ? {}
              : {
                  hookSpecificOutput: {
                    hookEventName,
                    ...(output === undefined ? {} : { updatedToolOutput: output }),
                    ...(context === undefined ? {} : { additionalContext: context }),
                  },
                };
          },
        ],
      },
    ],
    PostToolUseFailure: [
      {
        timeout: TIMEOUT_SECONDS,
        hooks: [
          async (input) => {
            if (input.hook_event_name !== "PostToolUseFailure") return {};
            const { hook_event_name: hookEventName, error, tool_use_id: id } = input;
            const { context } = await calls.after(id, error, true, true);
            return context === undefined
              ? {}
              : { hookSpecificOutput: { hookEventName, additionalContext: context } };
          },
        ],
      },
    ],
  };
}
