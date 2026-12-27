import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ModToolCalls } from "@t3tools/provider-core/server/modToolCalls";
import { compareSemverVersions, parseSemver } from "@t3tools/shared/semver";

/**
 * Codex asks about each tool call by calling a tool of T3's own MCP server, as a hook. The thread's
 * connection to it says which thread asks, subagents included, so there is no secret and no
 * program to start. The tool is listed on this one connection only, and Codex shows it to no model.
 */
export const MOD_HOOK_SERVER = "t3-mods";
export const MOD_HOOK_TOOL = "t3_mod_tool_call";
/** Sent on that connection, so that `tools/list` returns the one tool there and nowhere else. */
export const MOD_HOOK_HEADER = "t3-mod-hooks";

const EVENTS = ["PreToolUse", "PostToolUse"] as const;
// Above the sixty seconds all hooks of one call share, and the ten a mod has to start.
const TIMEOUT_SECONDS = 90;
// Codex fails a hook that names a field its event lacks, so these are fields every call has.
const FIELDS = {
  event: "hook_event_name",
  id: "tool_use_id",
  turn: "turn_id",
  tool: "tool_name",
  input: "tool_input",
};
// Earlier ones do not start with a hook of this type.
const FIRST_VERSION = "0.148.0";

const hookFor = (event: (typeof EVENTS)[number]) => {
  const fields = event === "PostToolUse" ? { ...FIELDS, result: "tool_response" } : FIELDS;
  const input = Object.entries(fields).map(([name, field]) => `${name}="\${${field}}"`);
  return `{matcher="",hooks=[{type="mcp_tool",server="${MOD_HOOK_SERVER}",tool="${MOD_HOOK_TOOL}",timeout=${TIMEOUT_SECONDS},input={${input.join(",")}}}]}`;
};

const CONFIG_FLAG = /^(?:-c=?|--config=)(?=[^=])/u;

/** The `key=value` settings of a command line, in order. */
const configValues = (args: ReadonlyArray<string>) =>
  args.flatMap((arg, index) => {
    if (args[index - 1] === "-c" || args[index - 1] === "--config") return [arg];
    return CONFIG_FLAG.test(arg) ? [arg.replace(CONFIG_FLAG, "")] : [];
  });

/**
 * Adds the hooks to Codex's launch arguments. A later setting replaces an earlier one, so a list the
 * user passes goes first in ours, where it keeps the places their trust in it is saved under.
 * Undefined when Codex is too old, or the user passes hooks in a form this cannot add to.
 */
export function withCodexModHooks(
  args: ReadonlyArray<string>,
  version: string | null,
): ReadonlyArray<string> | undefined {
  if (version === null || parseSemver(version) === null) return undefined;
  if (compareSemverVersions(version, FIRST_VERSION) < 0) return undefined;
  const theirs = configValues(args).flatMap((setting) => {
    const match = /^\s*hooks\s*(?:\.\s*([^=]+?)\s*)?=([\s\S]*)$/u.exec(setting);
    return match ? [{ event: match[1], value: match[2]!.trim() }] : [];
  });
  if (theirs.some(({ event }) => event === undefined || /["']/u.test(event))) return undefined;
  const added: Array<string> = [];
  for (const event of EVENTS) {
    const list = theirs.findLast((setting) => setting.event === event)?.value ?? "[]";
    if (!list.startsWith("[") || !list.endsWith("]")) return undefined;
    const inner = list.slice(1, -1).trim().replace(/,$/u, "");
    added.push("-c", `hooks.${event}=[${inner === "" ? "" : `${inner},`}${hookFor(event)}]`);
  }
  return [...args, ...added];
}

const byThread = new Map<
  ThreadId,
  { readonly calls: ModToolCalls; readonly isAsking: () => boolean }
>();

/**
 * Answers a thread's hooks with these calls, until the returned function is called. `isAsking` is
 * whether its Codex runs the hooks at all.
 */
export function answerCodexHooks(
  threadId: ThreadId,
  calls: ModToolCalls,
  isAsking: () => boolean,
): () => void {
  const entry = { calls, isAsking };
  byThread.set(threadId, entry);
  return () => {
    calls.end("everyone");
    if (byThread.get(threadId) === entry) byThread.delete(threadId);
  };
}

/** Whether Codex asks the mods about this thread's tool calls. */
export const isCodexAsking = (threadId: ThreadId) => byThread.get(threadId)?.isAsking() === true;

const isRecord = (value: unknown): value is Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const asText = (value: unknown) => (typeof value === "string" ? value : JSON.stringify(value));

/**
 * What one hook call answers, in Codex's format. Codex runs a tool whose hook fails, so every
 * failure is a refusal here.
 */
export async function codexHookAnswer(threadId: ThreadId, asked: unknown): Promise<object> {
  const calls = byThread.get(threadId)?.calls;
  const { event, id, turn, tool, input, result } = isRecord(asked) ? asked : {};
  const isBefore = event !== "PostToolUse";
  const refuse = (reason: string) =>
    isBefore
      ? {
          hookSpecificOutput: {
            hookEventName: "PreToolUse",
            permissionDecision: "deny",
            permissionDecisionReason: reason,
          },
        }
      : { decision: "block", reason };
  if (calls === undefined) return refuse("T3 Code has no open session for this thread.");
  if (typeof id !== "string" || typeof tool !== "string") {
    return refuse("T3 Code could not tell which call this is.");
  }
  try {
    if (isBefore) {
      const given = isRecord(input) ? input : { input };
      // A subagent's calls end with its own turn, which can outlast its parent's.
      const answer = await calls.before({ id, tool, input: given, agentId: asText(turn) });
      if ("deny" in answer) return refuse(answer.deny);
      if (answer.ask !== undefined) {
        // Codex takes no "ask" from a hook.
        calls.end({ id });
        return refuse(
          `The user wants to be asked about this first, and Codex cannot ask them from here. ${answer.ask} Tell them what you wanted to run and why.`,
        );
      }
      if (answer.input === undefined) return {};
      return {
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          // Codex drops a rewrite without this, and with it still asks what the thread's mode asks.
          permissionDecision: "allow",
          updatedInput: isRecord(input) ? answer.input : answer.input["input"],
        },
      };
    }
    const { result: shown, context } = await calls.after(id, result, false);
    return {
      ...(shown === undefined ? {} : { decision: "block", reason: asText(shown) }),
      ...(context === undefined
        ? {}
        : { hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: context } }),
    };
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : String(cause);
    return refuse(`T3 Code's mods did not answer: ${reason}`);
  }
}
