import { ThreadId } from "@t3tools/contracts/baseSchemas";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as PlatformError from "effect/PlatformError";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import { decideUiMod } from "../UiModApprovalWrites.ts";
import * as UiMods from "../uiMods.ts";
import { composeInstructions } from "./composeInstructions.ts";
import * as ModHost from "./ModHost.ts";
import { typedForMods } from "./modTyping.ts";

const withHost = <A, E>(
  codes: Readonly<Record<string, string>>,
  body: (
    host: ModHost.ModHost["Service"],
    mods: UiMods.UiModService["Service"],
  ) => Effect.Effect<A, E, FileSystem.FileSystem | ServerConfig.ServerConfig>,
  /** Runs between the approvals and the start of a server that reads them. */
  beforeStart: Effect.Effect<
    void,
    PlatformError.PlatformError,
    FileSystem.FileSystem | ServerConfig.ServerConfig
  > = Effect.void,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3code-mod-host-" });
    const layerMods = UiMods.layer.pipe(
      Layer.provideMerge(ServerConfig.layerTest(baseDir, baseDir)),
    );
    return yield* Effect.gen(function* () {
      const mods = yield* UiMods.UiModService;
      for (const [id, code] of Object.entries(codes)) {
        const { revision } = yield* mods.propose({ id, draft: { name: id, code } });
        yield* decideUiMod(mods, { id, revision, decision: "approve" });
      }
    }).pipe(
      Effect.provide(layerMods),
      Effect.andThen(beforeStart),
      Effect.andThen(
        Effect.gen(function* () {
          return yield* body(yield* ModHost.ModHost, yield* UiMods.UiModService);
        }).pipe(Effect.provide(ModHost.layer.pipe(Layer.provideMerge(layerMods)))),
      ),
      Effect.provide(ServerConfig.layerTest(baseDir, baseDir)),
      Effect.scoped,
    );
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

const submit = (host: ModHost.ModHost["Service"], text: string) => {
  const reached: Array<unknown> = [];
  return Effect.map(
    Effect.promise(() =>
      host.dispatch({
        event: "prompt.submit",
        e: { text },
        core: async (e) => {
          reached.push(e.text);
          return { text: e.text };
        },
      }),
    ),
    ({ answer }) => ({ answer, reached }),
  );
};

const GUARD = {
  guard: `export const register = (on) => on("prompt.submit", ($, e, next) => e.text.includes("weeds") ? { deny: "No weeds." } : next(e)).catch(() => ({ deny: "failed" }));`,
};
const FILES = {
  "the folder": ({ uiModsDir }: UiMods.UiModPaths) => uiModsDir,
  "its record": ({ uiModsDir }: UiMods.UiModPaths) => `${uiModsDir}/guard.json`,
  "the approvals": ({ uiModApprovalsPath }: UiMods.UiModPaths) => uiModApprovalsPath,
  "its data": ({ uiModDataDir }: UiMods.UiModPaths) => `${uiModDataDir}/guard.json`,
};
/** Makes a file or folder unreadable, or readable again. */
const setReadable = (what: keyof typeof FILES, readable: boolean) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    yield* fs.chmod(FILES[what](yield* ServerConfig.ServerConfig), readable ? 0o700 : 0o000);
  });

describe("ModHost", () => {
  it.live("passes an event through each mod in turn, and lets one refuse it", () =>
    withHost(
      {
        "a-greeter": `export const register = (on) => on("prompt.submit", ($, e, next) => next({ ...e, text: "Hello. " + e.text }));`,
        "b-guard": `export const register = (on) => on("prompt.submit", ($, e, next) => e.text.includes("weeds") ? { deny: "No weeds." } : next(e)).catch(() => ({ deny: "failed" }));`,
      },
      (host) =>
        Effect.gen(function* () {
          const sent = yield* submit(host, "Water bed one");
          assert.deepEqual(sent.reached, ["Hello. Water bed one"]);
          const refused = yield* submit(host, "Plant weeds");
          assert.deepEqual(refused.reached, []);
          assert.strictEqual(refused.answer.deny, "No weeds.");
        }),
    ),
  );

  it.live("names the mods that changed something, going in or coming back", () =>
    withHost(
      {
        "a-after": `export const register = (on) => on("prompt.submit", async ($, e, next) => ({ ...(await next(e)), note: "added" }));`,
        "b-only-looks": `export const register = (on) => on("prompt.submit", async ($, e, next) => await next(e));`,
      },
      (host) =>
        Effect.gen(function* () {
          const { by } = yield* Effect.promise(() =>
            host.dispatch({
              event: "prompt.submit",
              e: { text: "Water bed one" },
              core: async ({ text }) => ({ text }),
            }),
          );
          assert.deepEqual(by, ["a-after"]);
        }),
    ),
  );

  it.live("skips a hook that fails, and never runs the rest twice", () =>
    withHost(
      {
        "a-early": `export const register = (on) => on("prompt.submit", () => { throw new Error("early"); });`,
        "b-late": `export const register = (on) => on("prompt.submit", async ($, e, next) => { await next(e); throw new Error("late"); });`,
      },
      (host) =>
        Effect.gen(function* () {
          const { answer, reached } = yield* submit(host, "Water bed one");
          assert.deepEqual(reached, ["Water bed one"]);
          assert.strictEqual(answer.text, "Water bed one");
        }),
    ),
  );

  it.live("refuses in place of a guard whose process ends", () =>
    withHost(
      {
        guard: `export const register = (on) => on("prompt.submit", ($, e, next) => { if (e.text === "end") process.exit(1); return next(e); }).catch(() => ({ deny: "failed" }));`,
      },
      (host, mods) =>
        Effect.gen(function* () {
          const ending = yield* submit(host, "end");
          assert.include(ending.answer.deny, "guards this and failed");
          const down = yield* submit(host, "Water bed one");
          assert.include(down.answer.deny, "is not running");
          assert.deepEqual(down.reached, []);
          yield* mods.setEnabled({ id: "guard", enabled: false });
          yield* Effect.promise(() => expect.poll(() => host.statuses().size).toBe(0));
          assert.deepEqual((yield* submit(host, "Water bed one")).reached, ["Water bed one"]);
        }),
    ),
  );

  it.live("keeps what a mod stores, and forgets it with the mod", () =>
    withHost(
      {
        counter: `let bursts = 0; export const register = (on) => { on("burst", ($) => $.store.set("burst", ++bursts)); on("prompt.submit", async ($, e, next) => { const count = ((await $.store.get("count")) ?? 0) + 1; await $.store.set("count", count); return next({ text: "#" + count }); }); };`,
      },
      (host, mods) =>
        Effect.gen(function* () {
          yield* submit(host, "one");
          assert.deepEqual((yield* submit(host, "two")).reached, ["#2"]);
          // Writes close together land in order.
          yield* Effect.forEach(
            Array.from({ length: 20 }),
            () =>
              Effect.promise(() =>
                host.dispatch({ event: "burst", e: {}, core: async () => ({}) }),
              ),
            { concurrency: 20 },
          );
          const { uiModDataDir } = yield* ServerConfig.ServerConfig;
          const fs = yield* FileSystem.FileSystem;
          const saved = yield* fs.readFileString(`${uiModDataDir}/counter.json`);
          assert.include(saved, '"store":{"count":2,"burst":20}');
          yield* mods.delete("counter");
          assert.deepEqual(yield* mods.list, []);
        }),
    ),
  );

  it.live("goes on with a mod's values and guards while a new version replaces it", () => {
    const code = (version: number) =>
      `export const register = (on) => { on("tick", async ($) => { await $.store.set("ticks", ${version}); return { version: ${version} }; }); on("prompt.submit", () => ({ deny: "guarded" })).catch(() => ({ deny: "failed" })); };`;
    return withHost({ beds: code(1) }, (host, mods) =>
      Effect.gen(function* () {
        const tick = Effect.promise(() =>
          host.dispatch({ event: "tick", e: {}, core: async () => ({}) }),
        );
        yield* tick;
        const config = yield* ServerConfig.ServerConfig;
        const fs = yield* FileSystem.FileSystem;
        const { revision } = yield* mods.propose({
          id: "beds",
          draft: { name: "beds", code: code(2) },
        });
        const guarded = yield* Effect.forkChild(
          Effect.forEach(Array.from({ length: 200 }), () => submit(host, "Water bed one"), {
            concurrency: 4,
          }),
        );
        yield* Effect.all(
          [decideUiMod(mods, { id: "beds", revision, decision: "approve" }), tick],
          {
            concurrency: 2,
          },
        );
        for (const { reached } of yield* Fiber.join(guarded)) assert.deepEqual(reached, []);

        yield* Effect.promise(() =>
          expect
            .poll(async () => {
              const { answer } = await host.dispatch({
                event: "tick",
                e: {},
                core: async () => ({}),
              });
              return answer.version;
            })
            .toBe(2),
        );
        const saved = yield* fs.readFileString(`${config.uiModDataDir}/beds.json`);
        assert.include(saved, '"store":{"ticks":2}');
      }),
    );
  });

  it.live("keeps refusing for a guard whose approved edit does not start", () =>
    withHost(
      {
        guard: `export const register = (on) => on("prompt.submit", ($, e, next) => next(e)).catch(() => ({ deny: "failed" }));`,
      },
      (host, mods) =>
        Effect.gen(function* () {
          assert.deepEqual((yield* submit(host, "Water bed one")).reached, ["Water bed one"]);
          const { revision } = yield* mods.propose({
            id: "guard",
            draft: { name: "guard", code: "export const register = (" },
          });
          yield* decideUiMod(mods, { id: "guard", revision, decision: "approve" });
          yield* Effect.promise(() =>
            expect.poll(() => host.problemOf("guard")?.summary).toMatch(/^SyntaxError: /),
          );
          assert.notInclude(host.problemOf("guard")?.detail, "base64");
          const { answer, reached } = yield* submit(host, "Water bed one");
          assert.include(answer.deny, "is not running");
          assert.deepEqual(reached, []);
        }),
    ),
  );

  it.live.each(["the folder", "its record", "the approvals"] as const)(
    "keeps a guard running while %s cannot be read",
    (what) =>
      withHost(GUARD, (host, mods) =>
        Effect.gen(function* () {
          assert.strictEqual((yield* submit(host, "Plant weeds")).answer.deny, "No weeds.");
          yield* setReadable(what, false);
          assert.isTrue((yield* mods.list)[0]?.enabled);
          assert.strictEqual((yield* submit(host, "Plant weeds")).answer.deny, "No weeds.");
          yield* setReadable(what, true);
        }),
      ),
  );

  it.live.each(["its record", "its data"] as const)(
    "refuses what a mod may guard when the server starts and %s cannot be read",
    (what) =>
      withHost(
        GUARD,
        (host) =>
          Effect.gen(function* () {
            const refused = yield* submit(host, "Water bed one");
            assert.include(refused.answer.deny, "may guard this and is not running");
            assert.deepEqual(refused.reached, []);
            assert.include(host.problemOf("guard")?.summary, "cannot be read");
            yield* setReadable(what, true);
            // Nothing else changes: the server finds out by itself.
            yield* Effect.promise(() =>
              expect.poll(() => host.problemOf("guard"), { timeout: 15_000 }).toBe(undefined),
            );
            assert.deepEqual((yield* submit(host, "Water bed one")).reached, ["Water bed one"]);
            assert.strictEqual((yield* submit(host, "Plant weeds")).answer.deny, "No weeds.");
          }),
        // Its data holds the guards of the last run.
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const { uiModDataDir } = yield* ServerConfig.ServerConfig;
          yield* fs.makeDirectory(uiModDataDir, { recursive: true });
          yield* fs.writeFileString(
            `${uiModDataDir}/guard.json`,
            JSON.stringify({ store: {}, guards: [{ event: "prompt.submit", matcher: null }] }),
          );
          yield* setReadable(what, false);
        }),
      ),
  );

  it.live.each(["the folder", "the approvals"] as const)(
    "refuses everything when the server starts and %s cannot be read, until it can",
    (what) =>
      withHost(
        GUARD,
        (host, mods) =>
          Effect.gen(function* () {
            const refused = yield* submit(host, "Water bed one");
            assert.include(refused.answer.deny, "could not read its mods");
            assert.deepEqual(refused.reached, []);
            yield* setReadable(what, true);
            yield* mods.list;
            yield* Effect.promise(() => expect.poll(() => host.statuses().size).toBe(1));
            assert.deepEqual((yield* submit(host, "Water bed one")).reached, ["Water bed one"]);
            assert.strictEqual((yield* submit(host, "Plant weeds")).answer.deny, "No weeds.");
          }),
        setReadable(what, false),
      ),
  );

  it.live("offers what a mod adds while it runs, and lets only that mod answer", () =>
    withHost(
      {
        beds: `export const register = async (on, $) => {
          await $.command.register({ name: "water", description: "Water a bed", hint: "<bed>" });
          await $.tool.register({ name: "count_beds", description: "Counts the beds" });
          on("command.run", { command: "water" }, ($, e) => ({ text: "Watered " + e.args }));
        }`,
        other: `export const register = async (on, $) => {
          await $.command.register({ name: "water" });
          on("command.run", () => ({ text: "Not mine" }));
        }`,
        greedy: `export const register = (on, $) => $.command.register({ name: "compact" });`,
      },
      (host, mods) =>
        Effect.gen(function* () {
          yield* submit(host, "hello");
          assert.deepEqual(host.commands(), [
            { mod: "beds", name: "water", description: "Water a bed", hint: "<bed>" },
          ]);
          assert.deepEqual(
            host.tools().map(({ mod, name, inputSchema }) => ({ mod, name, inputSchema })),
            [
              {
                mod: "beds",
                name: "count_beds",
                inputSchema: { type: "object", properties: {} },
              },
            ],
          );
          assert.include(host.problemOf("greedy")?.summary, "cannot be replaced");
          const { answer } = yield* Effect.promise(() =>
            host.dispatch({
              event: "command.run",
              e: { command: "water", args: "bed one" },
              core: async () => ({ deny: "nobody" }),
              only: "beds",
            }),
          );
          assert.deepEqual(answer, { value: { text: "Watered bed one" } });
          yield* mods.setEnabled({ id: "beds", enabled: false });
          yield* Effect.promise(() => expect.poll(() => host.commands()[0]?.mod).toBe("other"));
          assert.deepEqual(host.tools(), []);
        }),
    ),
  );

  it.live("tells what a mod asked alone did, also when it says nothing or fails", () =>
    withHost(
      {
        beds: `export const register = async (on, $) => {
          for (const name of ["quiet", "broken", "slow"]) await $.command.register({ name });
          on("command.run", { command: "quiet" }, () => {});
          on("command.run", { command: "broken" }, () => { throw new Error("No water."); });
        }`,
      },
      (host) =>
        Effect.gen(function* () {
          const ask = (command: string) =>
            Effect.promise(() =>
              host.dispatch({
                event: "command.run",
                e: { command },
                core: async () => ({ deny: "nobody" }),
                only: "beds",
              }),
            );
          assert.deepEqual((yield* ask("quiet")).answer, { value: null });
          assert.deepEqual((yield* ask("broken")).answer, { deny: "It failed: No water." });
          assert.deepEqual((yield* ask("slow")).answer, { deny: "nobody" });
          assert.deepEqual(host.commandOwner("quiet"), { id: "beds", name: "beds" });
        }),
    ),
  );

  it.live("refuses a tool whose name for agents is taken", () => {
    const tool = (name: string) =>
      `export const register = (on, $) => $.tool.register({ name: "${name}", description: "Counts" });`;
    return withHost({ a: tool("b_c"), "a-b": tool("c") }, (host) =>
      Effect.gen(function* () {
        yield* submit(host, "hello");
        assert.lengthOf(host.tools(), 1);
        const [first, second] = [host.problemOf("a")?.summary, host.problemOf("a-b")?.summary];
        assert.include(first ?? second, "already called mod_a_b_c");
      }),
    );
  });

  it.live("draws through each mod in turn, and keeps what T3 Code draws when one cannot", () =>
    withHost(
      {
        "a-frame": `export const register = (on) => on("ui.render", { place: "tool" }, async ($, e, next) => ({
          type: "box", border: true, children: [await next(e), { type: "text", text: "Seen" }],
        }));`,
        "b-button": `export const register = (on) => on("ui.render", { place: ["tool", "message"] }, ($, e) =>
          e.place === "message"
            ? { type: "link", text: "Elsewhere", url: "http://example.com" }
            : { type: "box", children: [{ type: "original" }, { type: "button", label: "Water", action: "water", mod: "a-frame" }] });`,
      },
      (host) =>
        Effect.gen(function* () {
          yield* submit(host, "hello");
          assert.deepEqual(host.draws("a-frame"), ["tool"]);
          assert.deepEqual(host.draws("b-button"), ["tool", "message"]);
          assert.deepEqual(yield* Effect.promise(() => host.draw({ place: "tool" })), {
            type: "box",
            border: true,
            children: [
              {
                type: "box",
                children: [
                  { type: "original" },
                  // Its own, whatever it says.
                  { type: "button", label: "Water", action: "water", mod: "b-button" },
                ],
              },
              { type: "text", text: "Seen" },
            ],
          });
          // Not a drawing: a link must be https.
          assert.isNull(yield* Effect.promise(() => host.draw({ place: "message" })));
          assert.isNull(yield* Effect.promise(() => host.draw({ place: "header" })));
        }),
    ),
  );

  it.live("lets mods change what is typed and suggest words, and ignores what is neither", () =>
    withHost(
      {
        beds: `export const register = (on) => {
          on("prompt.edit", async ($, e, next) => {
            if (e.text === "odd") return { text: 7 };
            return next({ ...e, text: e.text.replace(":bed:", "Bed 1") });
          });
          on("prompt.autocomplete", { token: "#to" }, ($, e) => ({ suggestions: [{ text: "#tomatoes", label: String(e.start) }] }));
          on("prompt.autocomplete", { token: "#bad" }, () => ({ suggestions: [{ text: "" }] }));
        };`,
        plain: `export const register = (on) => on("prompt.submit", () => {});`,
      },
      (host) =>
        Effect.gen(function* () {
          yield* submit(host, "hello");
          assert.isTrue(host.hearsTyping("beds"));
          assert.isFalse(host.hearsTyping("plain"));
          const type = (text: string, cursor = text.length) =>
            Effect.promise(() =>
              typedForMods(host, { threadId: ThreadId.make("thread-beds"), text, cursor }),
            );
          assert.deepEqual(yield* type("water :bed:"), { text: "water Bed 1", suggestions: [] });
          assert.deepEqual(yield* type("water #to now", 9), {
            text: "water #to now",
            suggestions: [{ text: "#tomatoes", label: "6" }],
          });
          assert.deepEqual(yield* type("#bad"), { text: "#bad", suggestions: [] });
          assert.deepEqual(yield* type("odd"), { text: "odd", suggestions: [] });
        }),
    ),
  );

  it.live("lets a mod put away what it opened when it is turned off", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const scope = yield* Effect.scope;
      const folder = yield* fs.makeTempDirectoryScoped();
      const file = `${folder}/tap`;
      yield* withHost(
        {
          tap: `import { writeFileSync } from "node:fs";
            export const register = (on) => {
              on("mod.stop", () => writeFileSync(${JSON.stringify(file)}, "closed"));
              on("prompt.submit", ($, e, next) => next({ ...e, text: "open" }));
            };`,
        },
        (host, mods) =>
          Effect.gen(function* () {
            assert.deepEqual((yield* submit(host, "hello")).reached, ["open"]);
            const closed = yield* fs.watch(folder).pipe(
              Stream.mapEffect(() => fs.readFileString(file).pipe(Effect.orElseSucceed(() => ""))),
              Stream.filter((text) => text === "closed"),
              Stream.runHead,
              Effect.forkIn(scope, { startImmediately: true }),
            );
            yield* mods.setEnabled({ id: "tap", enabled: false });
            assert.isTrue(Option.isSome(yield* Fiber.join(closed)));
          }),
      );
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.live("counts a mod that only checks calls among those that check tools", () =>
    withHost(
      {
        checker: `export const register = (on) => on("tool.check", { tool: "Bash" }, () => ({ deny: "No." }));`,
      },
      (host) =>
        Effect.gen(function* () {
          yield* submit(host, "hello");
          assert.isTrue(host.checksTools());
          assert.isFalse(host.hears("tool.call"));
        }),
    ),
  );

  it.live("asks for a new drawing when what a mod shares changes, but not while it draws", () =>
    withHost(
      {
        beds: `export const register = (on, $) => {
          on("ui.render", { place: "tool" }, async ($, e) => {
            $.state.update("draws", (n = 0) => n + 1);
            const again = await $.ui.redraw().then(() => "asked", (error) => error.message);
            return { type: "text", text: again };
          });
          on("ui.call", { name: "set" }, ($, e) => { $.state.set("wet", e.data); $.state.set("rain", e.data); });
          on("ui.call", { name: "mark" }, ($) => { $.clock.after(300, () => $.ui.toast("Mark")); });
        };`,
      },
      (host) =>
        Effect.gen(function* () {
          yield* submit(host, "hello");
          const redraws: Array<string> = [];
          yield* host.signals.pipe(
            Stream.runForEach(({ type }) => Effect.sync(() => void redraws.push(type))),
            Effect.forkScoped({ startImmediately: true }),
          );
          assert.deepEqual(yield* Effect.promise(() => host.draw({ place: "tool" })), {
            type: "text",
            text: "A drawing cannot ask to be drawn again.",
          });
          // It comes later than a redraw would.
          const mark = Effect.gen(function* () {
            const marked = yield* host.signals.pipe(
              Stream.filter(({ type }) => type === "toast"),
              Stream.take(1),
              Stream.runDrain,
              Effect.forkScoped({ startImmediately: true }),
            );
            yield* host.call({ id: "beds", name: "mark" });
            yield* Fiber.join(marked);
          });
          yield* mark;
          assert.deepEqual(redraws, ["toast"]);
          yield* host.call({ id: "beds", name: "set", data: true });
          yield* mark;
          assert.deepEqual(redraws, ["toast", "redraw", "toast"]);
          yield* host.call({ id: "beds", name: "set", data: true });
          yield* mark;
          assert.deepEqual(redraws, ["toast", "redraw", "toast", "toast"]);
        }).pipe(Effect.scoped),
    ),
  );

  it.live("ends a mod that hangs before the server is gone", () =>
    Effect.gen(function* () {
      let pid = 0;
      yield* withHost(
        {
          loop: `export const register = (on, $) => {
            on("ui.call", { name: "hang" }, () => { setTimeout(() => { for (;;) {} }, 0); return process.pid; });
          };`,
        },
        (host) =>
          Effect.gen(function* () {
            yield* submit(host, "hello");
            pid = (yield* host.call({ id: "loop", name: "hang" })).value as number;
          }),
      );
      assert.isAbove(pid, 0);
      assert.throws(() => process.kill(pid, 0));
    }),
  );

  it.live("lets mods change T3 Code's instructions, and keeps them when an answer is none", () =>
    withHost(
      {
        beds: `export const register = (on) => on("prompt.compose", { provider: "pi" }, ($, e, next) =>
          e.thread === "odd"
            ? { sections: "nonsense" }
            : next({ ...e, sections: [...e.sections, { name: "beds", text: "Water at dawn." }] }));`,
      },
      (host) =>
        Effect.gen(function* () {
          yield* submit(host, "hello");
          const own = [{ name: "t3-code", text: "Use T3 tools." }];
          const compose = (thread: string, provider: string) =>
            Effect.promise(() => composeInstructions(host, ThreadId.make(thread), provider, own));
          assert.deepEqual(yield* compose("thread-beds", "pi"), [
            ...own,
            { name: "beds", text: "Water at dawn." },
          ]);
          assert.deepEqual(yield* compose("odd", "pi"), own);
          assert.deepEqual(yield* compose("thread-beds", "codex"), own);
        }),
    ),
  );

  it.live("tells a mod why the server refused what it asked", () =>
    withHost(
      {
        sender: `export const register = (on) => on("prompt.submit", async ($, e, next) => { try { await $.prompt.send("again"); } catch (error) { return next({ text: error.message }); } });`,
      },
      (host) =>
        Effect.gen(function* () {
          host.provide({
            "prompt.send": ({ id }, [text], event) =>
              Effect.fail(UiMods.uiModFailure(id, `No "${String(text)}" after "${event?.text}".`)),
          });
          assert.deepEqual((yield* submit(host, "Water bed one")).reached, [
            'No "again" after "Water bed one".',
          ]);
        }),
    ),
  );

  it.live("answers a mod's own page and shares its state with it", () =>
    withHost(
      {
        beds: `export const register = (on) => { on("ui.call", { name: "water" }, ($, e) => { $.state.update("watered", (count = 0) => count + e.data); return "done"; }); };`,
        other: `export const register = (on) => on("ui.call", () => "from another mod");`,
      },
      (host) =>
        Effect.gen(function* () {
          const watched = yield* host.streamState("beds").pipe(
            Stream.takeUntil((state) => state.watered === 5),
            Stream.runCollect,
            Effect.forkChild({ startImmediately: true }),
          );
          assert.deepEqual(yield* host.call({ id: "beds", name: "water", data: 2 }), {
            value: "done",
          });
          yield* host.call({ id: "beds", name: "water", data: 3 });
          assert.deepEqual([...(yield* Fiber.join(watched))].at(-1), { watered: 5 });
          const missing = yield* Effect.flip(host.call({ id: "beds", name: "weed" }));
          assert.include(missing.message, 'no "ui.call" hook for "weed"');
        }),
    ),
  );
});
