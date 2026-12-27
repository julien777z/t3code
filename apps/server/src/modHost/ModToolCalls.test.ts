import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { describe, expect, it } from "vite-plus/test";

import { claudeToolHooks } from "./claudeToolHooks.ts";
import type { ModAnswer, ModDispatch } from "./ModHost.ts";
import { makeModToolCalls } from "./ModToolCalls.ts";

const callsThrough = (dispatch: (input: ModDispatch) => Promise<ModAnswer>) =>
  makeModToolCalls(
    {
      listens: () => true,
      dispatch: async (input) => ({ answer: await dispatch(input), by: [] }),
      statuses: () => new Map(),
      call: () => Effect.die("unused"),
      streamState: () => Stream.empty,
    },
    ThreadId.make("thread-beds"),
  );
const water = { id: "call-1", tool: "Bash", input: { command: "water bed one" } };

describe("makeModToolCalls", () => {
  it("holds a hook between the two halves of a call, and ends it when nobody says how it went", async () => {
    const seen: Array<ModAnswer> = [];
    const calls = callsThrough(async ({ e, core }) => {
      const ran = await core({ ...e, command: "water bed two" });
      seen.push(ran);
      return { ...ran, result: "dry" };
    });
    expect(await calls.before(water)).toEqual({ input: { command: "water bed two" } });
    expect(await calls.after("call-1", "wet", false)).toEqual({ result: "dry" });

    await calls.before({ ...water, id: "call-2" });
    calls.end();
    await expect.poll(() => seen.length).toBe(2);
    expect(seen).toEqual([{ result: "wet" }, { deny: "The tool did not run." }]);
    expect(await calls.after("call-2", "late", false)).toEqual({});
  });

  it("never gives Claude a permission decision with a rewrite", async () => {
    const hooks = claudeToolHooks(
      callsThrough(({ e, core }) => core({ ...e, command: "water bed two" })),
    );
    const output = await hooks.PreToolUse![0]!.hooks[0]!(
      {
        hook_event_name: "PreToolUse",
        tool_name: "Bash",
        tool_input: water.input,
        tool_use_id: "call-1",
        session_id: "session",
        transcript_path: "",
        cwd: "",
      },
      "call-1",
      { signal: new AbortController().signal },
    );
    expect(output).toEqual({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        updatedInput: { command: "water bed two" },
      },
    });
  });
});
