import { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ModToolCalls } from "@t3tools/provider-core/server/modToolCalls";
import { parse } from "smol-toml";
import { describe, expect, it } from "vite-plus/test";

import { answerCodexHooks, codexHookAnswer, withCodexModHooks } from "./codexModHook.ts";

const THREAD = ThreadId.make("thread-beds");

/** What Codex reads from the last setting of a hook event. */
const hooksIn = (args: ReadonlyArray<string> | undefined, event: string) => {
  const setting = args?.findLast((arg) => arg.startsWith(`hooks.${event}=`));
  const { hooks } = parse(setting ?? "") as {
    readonly hooks?: Record<string, ReadonlyArray<{ hooks: ReadonlyArray<unknown> }>>;
  };
  return hooks?.[event]?.flatMap((group) => group.hooks);
};

describe("withCodexModHooks", () => {
  it.each([
    ["-c", 'hooks.PreToolUse=[{matcher="Bash",hooks=[{type="command",command="water"}]}]'],
    ["--config", 'hooks.PreToolUse = [ {hooks=[{type="command",command="water"}]}, ]'],
    ['-chooks.PreToolUse=[{hooks=[{type="command",command="water"}]}]'],
    ['--config=hooks.PreToolUse=[{hooks=[{type="command",command="water"}]}]'],
  ])("keeps the user's own hooks, and first: %s %s", (...own) => {
    const args = withCodexModHooks(["app-server", ...own], "0.166.0");
    expect(hooksIn(args, "PreToolUse")).toEqual([
      { type: "command", command: "water" },
      expect.objectContaining({ type: "mcp_tool", server: "t3-mods" }),
    ]);
    expect(hooksIn(args, "PostToolUse")).toHaveLength(1);
  });

  it.each([
    { name: "an older Codex", args: [], version: "0.147.0" },
    { name: "an unknown version", args: [], version: null },
    {
      name: "hooks passed as one table",
      args: ["-c", "hooks={PreToolUse=[]}"],
      version: "0.166.0",
    },
  ])("adds none for $name", ({ args, version }) => {
    expect(withCodexModHooks(["app-server", ...args], version)).toBeUndefined();
  });
});

describe("codexHookAnswer", () => {
  const answerWith = async (calls: Partial<ModToolCalls>, asked: object) => {
    const stop = answerCodexHooks(
      THREAD,
      {
        before: async () => ({}),
        after: async () => ({}),
        holds: () => true,
        end: () => {},
        ...calls,
      },
      () => true,
    );
    try {
      return await codexHookAnswer(THREAD, asked);
    } finally {
      stop();
    }
  };
  const before = { event: "PreToolUse", id: "call-1", turn: "turn-1", tool: "Bash" };
  const after = { ...before, event: "PostToolUse", result: "wet" };
  const denied = (permissionDecisionReason: unknown) => ({
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason,
    },
  });

  it("refuses, or runs the call with other input", async () => {
    const asked = { ...before, input: { command: "water bed one" } };
    expect(await answerWith({}, asked)).toEqual({});
    expect(await answerWith({ before: async () => ({ deny: "No weeds." }) }, asked)).toEqual(
      denied("No weeds."),
    );
    const input = { command: "water bed two" };
    expect(await answerWith({ before: async () => ({ input }) }, asked)).toEqual({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "allow",
        updatedInput: input,
      },
    });
  });

  it("replaces a result, or adds to it", async () => {
    expect(await answerWith({ after: async () => ({ result: "dry" }) }, after)).toEqual({
      decision: "block",
      reason: "dry",
    });
    expect(await answerWith({ after: async () => ({ context: "Done." }) }, after)).toEqual({
      hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: "Done." },
    });
  });

  it("refuses when nobody can say what the mods would", async () => {
    const fails = async () => {
      throw new Error("gone");
    };
    expect(await answerWith({ before: fails }, before)).toEqual(
      denied(expect.stringContaining("gone")),
    );
    expect(await answerWith({ after: fails }, after)).toMatchObject({ decision: "block" });
    expect(await answerWith({}, {})).toEqual(denied(expect.any(String)));
    expect(await codexHookAnswer(THREAD, before)).toEqual(denied(expect.any(String)));
  });
});
