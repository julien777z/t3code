import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { describe, expect, it } from "vite-plus/test";

import { claudeToolHooks } from "./claudeToolHooks.ts";
import type { ModAnswer, ModDispatch } from "./ModHost.ts";
import { makeModToolCalls } from "./ModToolCalls.ts";

const callsThrough = (
  dispatch: (input: ModDispatch) => Promise<ModAnswer>,
  onChanged: (change: { readonly notice: string }) => void = () => {},
) =>
  makeModToolCalls(
    {
      listens: () => true,
      hears: () => true,
      commands: () => [],
      tools: () => [],
      commandOwner: () => undefined,
      draws: () => [],
      hearsTyping: () => false,
      draw: async () => null,
      signals: Stream.empty,
      dispatch: async (input) => ({ answer: await dispatch(input), by: [] }),
      statuses: () => new Map(),
      call: () => Effect.die("unused"),
      streamState: () => Stream.empty,
      problemOf: () => undefined,
      provide: () => {},
      statusChanges: Stream.empty,
    },
    ThreadId.make("thread-beds"),
    onChanged,
  );
const water = { id: "call-1", tool: "Bash", input: { command: "water bed one" } };

describe("makeModToolCalls", () => {
  it("holds a hook between the two halves of a call, and ends it when nobody says how it went", async () => {
    const seen: Array<ModAnswer> = [];
    const calls = callsThrough(async ({ event, e, core }) => {
      if (event !== "tool.call") return {};
      const ran = await core({ ...e, command: "water bed two" }, ["Gardener"]);
      seen.push(ran);
      return { ...ran, result: "dry" };
    });
    expect(await calls.before(water)).toEqual({ input: { command: "water bed two" } });
    expect(await calls.after("call-1", "wet", false)).toEqual({ result: "dry" });

    await calls.before({ ...water, id: "call-2" });
    calls.end({ agentId: undefined });
    await expect.poll(() => seen.length).toBe(2);
    expect(seen).toEqual([{ result: "wet" }, { deny: "The tool did not run." }]);
    expect(await calls.after("call-2", "late", false)).toEqual({});
  });

  it("lets go of an older call whose id a model uses again", async () => {
    let isHeard = true;
    const calls = makeModToolCalls(
      {
        listens: () => isHeard,
        hears: () => true,
        commands: () => [],
        tools: () => [],
        commandOwner: () => undefined,
        draws: () => [],
        hearsTyping: () => false,
        draw: async () => null,
        signals: Stream.empty,
        dispatch: async ({ e, core }) => ({
          answer: { ...(await core(e, [])), result: "held" },
          by: [],
        }),
        statuses: () => new Map(),
        call: () => Effect.die("unused"),
        streamState: () => Stream.empty,
        problemOf: () => undefined,
        provide: () => {},
        statusChanges: Stream.empty,
      },
      ThreadId.make("thread-beds"),
      () => {},
    );
    await calls.before(water);
    isHeard = false;
    expect(await calls.before(water)).toEqual({});
    expect(calls.holds(water.id)).toBe(false);
    expect(await calls.after(water.id, "wet", false)).toEqual({});
  });

  it("asks the user about the call as it will run, or refuses it", async () => {
    const checked: Array<unknown> = [];
    const calls = callsThrough(async ({ event, e, core }) => {
      if (event === "tool.call") return core({ ...e, command: "water bed two" }, ["Gardener"]);
      checked.push(e["command"]);
      return e["tool_use_id"] === "call-2" ? { deny: "Never." } : { ask: "Is it dry?" };
    });
    expect(await calls.before(water)).toEqual({
      input: { command: "water bed two" },
      ask: ": Is it dry?",
    });
    expect(calls.holds("call-1")).toBe(true);
    expect(await calls.before({ ...water, id: "call-2" })).toEqual({ deny: "Never." });
    expect(calls.holds("call-2")).toBe(false);
    expect(checked).toEqual(["water bed two", "water bed two"]);
  });

  it("leaves a tool's own fields of the same names alone, and tells the user of a change", async () => {
    const notices: Array<string> = [];
    const input = { thread: "garden", tool: "hose", bed: "one" };
    const unchanged = callsThrough(({ e, core }) => core(e, []));
    expect(await unchanged.before({ id: "call-1", tool: "mcp__water", input })).toEqual({});
    const changed = callsThrough(
      ({ e, core }) => core({ ...e, bed: "two" }, ["Gardener"]),
      ({ notice }) => notices.push(notice),
    );
    expect(await changed.before({ id: "call-2", tool: "mcp__water", input })).toEqual({
      input: { ...input, bed: "two" },
    });
    expect(notices).toEqual([expect.stringContaining("Gardener changed this mcp__water call")]);
  });

  it("keeps a background subagent's call open when the thread's own turn ends", async () => {
    const calls = callsThrough(async ({ e, core }) => ({
      ...(await core(e, [])),
      result: "hidden",
    }));
    await calls.before({ ...water, agentId: "gardener" });
    calls.end({ agentId: undefined });
    expect(await calls.after("call-1", "secret", false)).toEqual({ result: "hidden" });
  });

  it("never gives Claude a permission decision with a rewrite", async () => {
    const hooks = claudeToolHooks(
      callsThrough(({ e, core }) => core({ ...e, command: "water bed two" }, ["Gardener"])),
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
