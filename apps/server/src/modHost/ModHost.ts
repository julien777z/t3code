import {
  UI_MOD_PROBLEM_MAX_LENGTH,
  type UiModCallInput,
  type UiModCallResult,
  type UiModDrawing,
  type UiModError,
  type UiModId,
  type UiModPlace,
  type UiModSignal,
  type UiModState,
} from "@t3tools/contracts/uiMod";
import { ThreadId } from "@t3tools/contracts/baseSchemas";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as PubSub from "effect/PubSub";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import { type StoredUiMod, uiModFailure, UiModService, UNREADABLE } from "../uiMods.ts";
import { forkParked } from "../serverActivation.ts";
import { startBudget } from "./budget.ts";
import { ownDrawing, PLACES } from "./modDrawing.ts";
import { makeRateLimit } from "./budget.ts";
import { type ModHook, type ModProcess, startModProcess } from "./ModProcess.ts";

/** What a hook is given, and may pass on changed. */
export type ModEvent = Readonly<Record<string, unknown>>;
/** What a hook or the server answers. `deny` refuses, with the reason. */
export type ModAnswer = Readonly<Record<string, unknown>> & { readonly deny?: string | undefined };

export type ModStatus =
  | { readonly state: "running" }
  /** `reason` is why it went down before, until it runs again. */
  | { readonly state: "starting"; readonly reason?: string }
  | { readonly state: "restarting" | "failed"; readonly reason: string };

export interface ModDispatch {
  readonly event: string;
  readonly e: ModEvent;
  /** What happens when every hook has passed the event on. */
  readonly core: (e: ModEvent, changedBy: ReadonlyArray<string>) => Promise<ModAnswer>;
  readonly signal?: AbortSignal | undefined;
  /** Asks this mod alone. */
  readonly only?: UiModId | undefined;
  /** What all hooks together may take, for work that is meant to take long. */
  readonly limitMs?: number | undefined;
}

export interface ModProblem {
  readonly summary: string;
  readonly detail: string;
}

/** The line of a stack that says what went wrong. A syntax error's comes after the code. */
const summaryOf = (detail: string) => {
  const lines = detail.split("\n").map((line) => line.trim());
  const said = lines.find((line) => /^\w*Error: /.test(line)) ?? lines.find(Boolean) ?? detail;
  return said.replace(/^Error: /, "").slice(0, UI_MOD_PROBLEM_MAX_LENGTH);
};

export interface ModCaller {
  readonly id: UiModId;
  readonly name: string;
}

/** Answers `$.<noun>.<method>(...)`, by that name. `event` is what the asking hook was given. */
export type ModRequests = Readonly<
  Record<
    string,
    (
      mod: ModCaller,
      args: ReadonlyArray<unknown>,
      event: ModEvent | undefined,
    ) => Effect.Effect<unknown, Error>
  >
>;

export interface ModCommand {
  readonly mod: UiModId;
  /** What follows the slash. */
  readonly name: string;
  readonly description?: string;
  /** What to type after it. */
  readonly hint?: string;
}

export interface ModTool {
  readonly mod: UiModId;
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Readonly<Record<string, unknown>>;
}

/** What agents call a mod's tool. */
export const MOD_TOOL_PREFIX = "mod_";
export const modToolName = ({ mod, name }: Pick<ModTool, "mod" | "name">) =>
  `${MOD_TOOL_PREFIX}${mod.replaceAll("-", "_")}_${name}`.slice(0, 64);

export class ModHost extends Context.Service<
  ModHost,
  {
    /** Whether any mod could have a hook for this, so callers can skip the work. */
    readonly listens: (event: string, e: ModEvent) => boolean;
    /** Whether a mod that is on has, or guards with, any hook for this event. */
    readonly hears: (event: string) => boolean;
    /** Whether any mod checks tool calls, so a provider that lets nobody check must say so. */
    readonly checksTools: () => boolean;
    /** Runs the event through the hooks of every mod that is on, then `core`. */
    readonly dispatch: (
      input: ModDispatch,
    ) => Promise<{ readonly answer: ModAnswer; readonly by: ReadonlyArray<string> }>;
    /** The commands mods added, one per name. */
    readonly commands: () => ReadonlyArray<ModCommand>;
    /** The mod a command belongs to, also while its code starts again. */
    readonly commandOwner: (name: string) => ModCaller | undefined;
    /** The tools mods added for agents. */
    readonly tools: () => ReadonlyArray<ModTool>;
    readonly statuses: () => ReadonlyMap<UiModId, ModStatus>;
    /** Why a mod that is on does not run: in a line for its user, and in full for its author. */
    readonly problemOf: (id: UiModId) => ModProblem | undefined;
    /** Adds calls that `$` offers, from the parts of the server that can answer them. */
    readonly provide: (requests: ModRequests) => void;
    /** Emits when a mod's code starts, stops, fails, or adds a command or tool. */
    readonly statusChanges: Stream.Stream<void>;
    /** Runs a mod's `ui.call` hook for one of its pages and returns what the hook does. */
    readonly call: (input: UiModCallInput) => Effect.Effect<UiModCallResult, UiModError>;
    /** The places a mod's code draws. */
    readonly draws: (id: UiModId) => ReadonlyArray<UiModPlace>;
    /** Whether a mod's code hears what the user types. */
    readonly hearsTyping: (id: UiModId) => boolean;
    /** What mods draw in a place, or null where nothing changes. */
    readonly draw: (e: ModEvent & { readonly place: UiModPlace }) => Promise<UiModDrawing | null>;
    /** What mods do on the user's screens, as it happens. */
    readonly signals: Stream.Stream<UiModSignal>;
    /** What a mod's code shares with its pages: now, then after each change. */
    readonly streamState: (id: UiModId) => Stream.Stream<UiModState>;
  }
>()("t3/modHost/ModHost") {}

const MAX_RESTARTS = 3;
const MAX_DETAIL_CHARS = 4_000;
const HEALTHY_AFTER = Duration.minutes(5);
const EVENT_LIMIT_MS = 60_000;
const RETRY_BLOCKED = Duration.seconds(3);

/** What one mod keeps on the server: its own values, and the guards it last registered. */
const ModData = Schema.Struct({
  store: Schema.Record(Schema.String, Schema.Unknown),
  guards: Schema.Array(
    Schema.Struct({
      event: Schema.String,
      matcher: Schema.NullOr(Schema.Record(Schema.String, Schema.Unknown)),
    }),
  ),
});
type ModData = typeof ModData.Type;
const ModDataJson = Schema.fromJsonString(ModData);
const decodeModData = Schema.decodeUnknownExit(ModDataJson);
const encodeModData = Schema.encodeEffect(ModDataJson);
const NO_DATA: ModData = { store: {}, guards: [] };
const MAX_STORE_CHARS = 1_000_000;

/** A matcher's keys must all be equal in the event, or be in its list. */
const matches = (hook: Pick<ModHook, "event" | "matcher">, event: string, e: ModEvent) =>
  hook.event === event &&
  Object.entries(hook.matcher ?? {}).every(([key, wanted]) =>
    Array.isArray(wanted) ? wanted.includes(e[key]) : wanted === e[key],
  );

/** What a mod keeps. One per id: a new version goes on with the old one's, writes included. */
interface Kept {
  readonly id: UiModId;
  data: ModData;
  /** Its writes, one after another, so an older value never lands last. */
  saving: Promise<unknown>;
  deleted: boolean;
}

interface Running {
  readonly id: UiModId;
  readonly name: string;
  readonly code: string;
  process: ModProcess | null;
  hooks: ReadonlyArray<ModHook>;
  status: ModStatus;
  restarts: number;
  stopped: boolean;
  /** Settles when the mod has registered, or cannot. */
  settled: ReturnType<typeof Promise.withResolvers<void>>;
  readonly kept: Kept;
  state: UiModState;
  /** What its code added, by name. A run that starts adds to a new list, which counts once it runs. */
  commands: Map<string, ModCommand>;
  tools: Map<string, ModTool>;
  adding: Pick<Running, "commands" | "tools">;
}

const COMMAND_NAME = /^[a-z0-9][a-z0-9-]{0,31}$/;
const TOOL_NAME = /^[a-z][a-z0-9_]{0,39}$/;
/** What T3 Code or its clients run themselves. */
const RESERVED_COMMANDS: ReadonlySet<string> = new Set([
  "compact",
  "model",
  "wrapped",
  "secret",
  "side",
  "btw",
  "fork",
  "plan",
  "default",
  "clear",
  "usage-limits",
]);
const MAX_SOUND_BYTES = 1024 * 1024;
const SOUND_TYPES: Readonly<Record<string, string>> = {
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".m4a": "audio/mp4",
};
const REDRAW_PAUSE = Duration.millis(100);
const MAX_SHOWN = 10;
const SHOWN_WINDOW_MS = 10_000;
/** A row waits on the screen for it. */
const DRAW_LIMIT_MS = 2_000;
const MAX_ADDED = 32;
const TOO_MANY = `A mod may add at most ${MAX_ADDED} of these.`;
const MAX_SCHEMA_CHARS = 20_000;
const shortText = <Key extends string>(key: Key, value: unknown) =>
  typeof value === "string" && value.trim() !== ""
    ? ({ [key]: value.trim().slice(0, 200) } as { readonly [K in Key]: string })
    : {};

const asAnswer = (value: unknown): ModAnswer | null =>
  typeof value === "object" && value !== null ? (value as ModAnswer) : null;

const make = Effect.gen(function* () {
  const { uiModDataDir, uiModsDir } = yield* ServerConfig.ServerConfig;
  const mods = yield* UiModService;
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const context = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
  const run = Effect.runPromiseWith(context);
  const log = (id: UiModId, text: string) =>
    void run(Effect.logInfo("mod log").pipe(Effect.annotateLogs({ mod: id, text })));
  const running = new Map<UiModId, Running>();
  const more = new Map<string, ModRequests[string]>();
  const stateChanges = yield* PubSub.sliding<UiModId>(256);
  const setState = (mod: Running, state: UiModState) => {
    mod.state = state;
    void run(PubSub.publish(stateChanges, mod.id));
  };
  /** Asks clients to draw a mod's rows again, once for all that it changes in a moment. */
  const redrawing = new Set<UiModId>();
  const redraw = (mod: Running) => {
    if (placesOf(mod).length === 0 || redrawing.has(mod.id)) return;
    redrawing.add(mod.id);
    void run(Effect.sleep(REDRAW_PAUSE)).then(() => {
      redrawing.delete(mod.id);
      signal({ type: "redraw", mod: mod.id });
    });
  };
  const mayShow = makeRateLimit(MAX_SHOWN, SHOWN_WINDOW_MS);
  /** Toasts and sounds reach every screen, and a mod can ask for them in a loop. */
  const checkShown = (mod: Running, what: string) => {
    if (!mayShow(`${mod.id}\n${what}`)) {
      throw new Error(`A mod may use ${what} ${MAX_SHOWN} times in ten seconds.`);
    }
  };
  const isDrawing = (mod: Running, hook: number | undefined) =>
    hook !== undefined && mod.hooks[hook]?.event === "ui.render";
  const signals = yield* PubSub.sliding<UiModSignal>(256);
  const signal = (value: UiModSignal) => void run(PubSub.publish(signals, value));
  const placesOf = (mod: Running) =>
    PLACES.filter((place) =>
      mod.hooks.some((hook) => {
        const wanted = hook.matcher?.["place"];
        return (
          hook.event === "ui.render" &&
          (wanted === undefined ||
            (Array.isArray(wanted) ? wanted.includes(place) : wanted === place))
        );
      }),
    );
  const statusChanges = yield* PubSub.sliding<void>(1);
  const setStatus = (mod: Running, status: ModStatus) => {
    mod.status = status;
    void run(PubSub.publish(statusChanges, undefined));
  };
  const dataPath = (id: UiModId) => path.join(uiModDataDir, `${id}.json`);

  /** What a mod kept, or null when that cannot be read. */
  const readData = (id: UiModId) =>
    fs.readFileString(dataPath(id)).pipe(
      Effect.catchIf(
        (error) => error.reason._tag === "NotFound",
        () => Effect.succeed(null),
      ),
      Effect.retry({ times: 3, schedule: Schedule.spaced(Duration.millis(200)) }),
      Effect.map((raw) => {
        if (raw === null) return NO_DATA;
        const decoded = decodeModData(raw);
        return Exit.isSuccess(decoded) ? decoded.value : null;
      }),
      Effect.orElseSucceed(() => null),
    );
  /** Mods that do not run as a file of theirs cannot be read. Without `guards`, nobody knows those. */
  const blocked = new Map<
    UiModId,
    {
      readonly name: string;
      readonly reason: string;
      readonly remedy: string;
      readonly guards: ModData["guards"] | null;
    }
  >();
  const kept = new Map<UiModId, Kept>();
  const saveData = (of: Kept): Promise<void> => {
    const written = of.saving.then(() => (of.deleted ? undefined : run(writeData(of.id, of.data))));
    of.saving = written.catch(() => {});
    return written;
  };
  const writeData = (id: UiModId, data: ModData) =>
    encodeModData(data).pipe(
      Effect.flatMap((contents) => writeFileStringAtomically({ filePath: dataPath(id), contents })),
    );

  const requests: Readonly<
    Record<
      string,
      (mod: Running, args: ReadonlyArray<unknown>, event: ModEvent | undefined) => Promise<unknown>
    >
  > = {
    "store.get": async (mod, [key]) => mod.kept.data.store[String(key)],
    "store.set": async (mod, [key, value]) => {
      const store = { ...mod.kept.data.store, [String(key)]: value ?? null };
      if (JSON.stringify(store).length > MAX_STORE_CHARS) {
        throw new Error("A mod may keep at most 1 MB.");
      }
      mod.kept.data = { ...mod.kept.data, store };
      await saveData(mod.kept);
    },
    "store.delete": async (mod, [key]) => {
      const { [String(key)]: _removed, ...store } = mod.kept.data.store;
      mod.kept.data = { ...mod.kept.data, store };
      await saveData(mod.kept);
    },
    "ui.toast": async (mod, [text, options]) => {
      checkShown(mod, "$.ui.toast");
      const { tone } = asAnswer(options) ?? {};
      if (typeof text !== "string" || text.trim() === "") throw new Error("Pass the text.");
      signal({
        type: "toast",
        mod: mod.id,
        name: mod.name,
        text: text.trim().slice(0, 500),
        tone: tone === "success" || tone === "warning" || tone === "error" ? tone : "info",
      });
    },
    "ui.open": async (mod, [options], event) => {
      const thread = asAnswer(options)?.["thread"] ?? event?.["thread"];
      if (typeof thread !== "string") throw new Error("Name a thread: { thread: id }.");
      signal({ type: "open", mod: mod.id, threadId: ThreadId.make(thread) });
    },
    "ui.redraw": async (mod) => redraw(mod),
    "audio.play": async (mod, [options]) => {
      checkShown(mod, "$.audio.play");
      const { file } = asAnswer(options) ?? {};
      if (typeof file !== "string" || !path.isAbsolute(file)) {
        throw new Error("Pass { file }, the absolute path of an MP3, WAV, OGG or M4A file.");
      }
      const type = SOUND_TYPES[path.extname(file).toLowerCase()];
      if (type === undefined) throw new Error("The sound must be an MP3, WAV, OGG or M4A file.");
      const bytes = await run(fs.readFile(file));
      if (bytes.length > MAX_SOUND_BYTES) throw new Error("The sound may be at most 1 MB.");
      const data = Buffer.from(bytes).toString("base64");
      signal({ type: "sound", mod: mod.id, src: `data:${type};base64,${data}` });
    },
    "command.register": async (mod, [options]) => {
      const { name, description, hint } = asAnswer(options) ?? {};
      if (typeof name !== "string" || !COMMAND_NAME.test(name) || RESERVED_COMMANDS.has(name)) {
        throw new Error(
          "Name a command in up to 32 lowercase letters, digits and hyphens. T3 Code's own cannot be replaced.",
        );
      }
      const { commands } = mod.adding;
      if (commands.size >= MAX_ADDED && !commands.has(name)) throw new Error(TOO_MANY);
      commands.set(name, {
        mod: mod.id,
        name,
        ...shortText("description", description),
        ...shortText("hint", hint),
      });
      setStatus(mod, mod.status);
    },
    "tool.register": async (mod, [options]) => {
      const { name, description, inputSchema } = asAnswer(options) ?? {};
      if (typeof name !== "string" || !TOOL_NAME.test(name)) {
        throw new Error("Name a tool in up to 40 lowercase letters, digits and underscores.");
      }
      if (typeof description !== "string" || description.trim() === "") {
        throw new Error("Describe the tool: agents decide by that when to call it.");
      }
      const schema = asAnswer(inputSchema) ?? { type: "object", properties: {} };
      if (schema.type !== "object" || JSON.stringify(schema).length > MAX_SCHEMA_CHARS) {
        throw new Error('A tool\'s inputSchema is a JSON Schema of type "object", up to 20 KB.');
      }
      const { tools } = mod.adding;
      if (tools.size >= MAX_ADDED && !tools.has(name)) throw new Error(TOO_MANY);
      const shown = modToolName({ mod: mod.id, name });
      const others = [...running.values()].flatMap((other) => [...other.adding.tools.values()]);
      if (
        others.some((tool) => tool.name !== name && modToolName(tool) === shown) ||
        others.some((tool) => tool.mod !== mod.id && modToolName(tool) === shown)
      ) {
        throw new Error(`Another tool is already called ${shown}. Use a different name.`);
      }
      tools.set(name, {
        mod: mod.id,
        name,
        description: description.slice(0, 2_000),
        inputSchema: schema,
      });
      setStatus(mod, mod.status);
    },
  };

  const launch = (mod: Running) => {
    setStatus(mod, {
      state: "starting",
      ...("reason" in mod.status ? { reason: mod.status.reason } : {}),
    });
    setState(mod, {});
    mod.adding = { commands: new Map(), tools: new Map() };
    const { id, name, code } = mod;
    const started = startModProcess(
      { id, name, code },
      {
        onReady: (hooks) => {
          mod.hooks = hooks;
          mod.commands = mod.adding.commands;
          mod.tools = mod.adding.tools;
          setStatus(mod, { state: "running" });
          const guards = hooks
            .filter(({ guard }) => guard)
            .map(({ event, matcher }) => ({ event, matcher }));
          mod.kept.data = { ...mod.kept.data, guards };
          // Before anything counts on it: a restart of the server must know what it guards.
          void saveData(mod.kept)
            .catch((cause: unknown) => log(mod.id, String(cause)))
            .then(() => mod.settled.resolve());
          // One crash now and then is not a mod that cannot run.
          void run(Effect.sleep(HEALTHY_AFTER)).then(() => {
            if (mod.process === started) mod.restarts = 0;
          });
        },
        onDown: (reason) => {
          mod.process = null;
          log(mod.id, reason);
          if (mod.restarts >= MAX_RESTARTS) setStatus(mod, { state: "failed", reason });
          else {
            setStatus(mod, { state: "restarting", reason });
            void run(Effect.sleep(Duration.millis(500 * 4 ** mod.restarts))).then(() => {
              if (!mod.stopped) launch(mod);
            });
            mod.restarts += 1;
          }
          mod.settled.resolve();
        },
        onLog: (text) => log(mod.id, text),
        // It crossed the process boundary as JSON.
        onState: (key, value, hook) => {
          if (JSON.stringify(mod.state[key]) === JSON.stringify(value)) return;
          const state = { ...mod.state, [key]: value as Schema.Json };
          if (JSON.stringify(state).length > MAX_STORE_CHARS) {
            return log(mod.id, "A mod may share at most 1 MB of state. This change is left out.");
          }
          setState(mod, state);
          // What it draws may use what it shares. A change made while drawing would never end.
          if (!isDrawing(mod, hook)) redraw(mod);
        },
        onRequest: ({ noun, method, args, event, hook }) => {
          const answer = requests[`${noun}.${method}`];
          const provided = more.get(`${noun}.${method}`);
          if (mod.stopped) return Promise.reject(new Error("This version of the mod is over."));
          if (`${noun}.${method}` === "ui.redraw" && isDrawing(mod, hook)) {
            return Promise.reject(new Error("A drawing cannot ask to be drawn again."));
          }
          if (provided !== undefined) return run(provided(mod, args, event));
          return answer === undefined
            ? Promise.reject(new Error(`$.${noun}.${method} does not exist in T3 Code.`))
            : answer(mod, args, event);
        },
      },
    );
    mod.process = started;
  };

  /** Mods that were turned off and are still putting away what they opened. */
  const stopping = new Set<Running>();
  const stop = async (mod: Running) => {
    mod.stopped = true;
    mod.settled.resolve();
    running.delete(mod.id);
    stopping.add(mod);
    await mod.process?.stop();
    stopping.delete(mod);
  };

  // Until the mods are read nobody knows what they guard, so events wait for that.
  let started = false;
  let unreadReason = "";
  const startedUp = Promise.withResolvers<void>();

  const reconcile = Effect.fn("ModHost.reconcile")(function* (list: ReadonlyArray<StoredUiMod>) {
    const wanted = new Map(
      list.flatMap(({ id, enabled, approved }) =>
        enabled && approved?.code !== undefined
          ? [[id, { name: approved.name, code: approved.code }] as const]
          : [],
      ),
    );
    // Read before anything stops.
    const unread: typeof blocked = new Map();
    for (const { id, unreadable } of list) {
      if (!unreadable) continue;
      const guards = (yield* readData(id))?.guards ?? null;
      unread.set(id, {
        name: id,
        reason: UNREADABLE,
        remedy: "Delete it in Settings > Mods, or fix the file.",
        guards,
      });
    }
    for (const [id, { name }] of wanted) {
      if (kept.has(id)) continue;
      const data = yield* readData(id);
      if (data === null) {
        unread.set(id, {
          name,
          reason: `${dataPath(id)} cannot be read.`,
          remedy: "Turn it off or delete it in Settings > Mods, or fix the file.",
          guards: null,
        });
        continue;
      }
      kept.set(id, { id, data, saving: Promise.resolve(), deleted: false });
    }
    // A write that was still waiting must not bring a deleted mod's file back, and a mod made
    // again under the same id waits for that. A record that cannot be read is not a deleted one.
    for (const [id, of] of kept) {
      if (wanted.has(id)) of.deleted = false;
      else if (!of.deleted && !list.some((mod) => mod.id === id)) {
        const recorded = yield* fs
          .exists(path.join(uiModsDir, `${id}.json`))
          .pipe(Effect.orElseSucceed(() => true));
        if (recorded) continue;
        of.deleted = true;
        of.data = NO_DATA;
        of.saving = of.saving.then(() =>
          run(fs.remove(dataPath(id), { force: true }).pipe(Effect.ignore({ log: true }))),
        );
      }
    }
    // From here to the end nothing waits, so a mod that is replaced guards without a gap.
    const changed = [...blocked.keys(), ...unread.keys()].some(
      (id) => blocked.has(id) !== unread.has(id),
    );
    blocked.clear();
    for (const [id, block] of unread) blocked.set(id, block);
    if (changed) void run(PubSub.publish(statusChanges, undefined));
    for (const mod of running.values()) {
      if (wanted.get(mod.id)?.code !== mod.code) void stop(mod);
    }
    for (const [id, { name, code }] of wanted) {
      const own = kept.get(id);
      if (running.has(id) || own === undefined) continue;
      const mod: Running = {
        id,
        name,
        code,
        process: null,
        hooks: [],
        status: { state: "starting" },
        restarts: 0,
        stopped: false,
        settled: Promise.withResolvers<void>(),
        kept: own,
        state: {},
        commands: new Map(),
        tools: new Map(),
        adding: { commands: new Map(), tools: new Map() },
      };
      running.set(id, mod);
      launch(mod);
    }
    started = true;
    startedUp.resolve();
  });

  /**
   * The guards of a mod that cannot answer now: those it last registered, also when that was an
   * earlier version. An approved edit that never starts must not take its guards away.
   */
  const missingGuards = (mod: Running) =>
    mod.process !== null && mod.status.state === "running" ? [] : mod.kept.data.guards;

  const blocking = (event: string, e: ModEvent, only?: UiModId) =>
    [...blocked].find(
      ([id, { guards }]) =>
        (only === undefined || id === only) &&
        (guards === null || guards.some((guard) => matches(guard, event, e))),
    )?.[1];

  const listens: ModHost["Service"]["listens"] = (event, e) =>
    !started ||
    blocking(event, e) !== undefined ||
    [...running.values()].some(
      (mod) =>
        mod.status.state === "starting" ||
        mod.hooks.some((hook) => matches(hook, event, e)) ||
        missingGuards(mod).some((hook) => matches(hook, event, e)),
    );

  const hears: ModHost["Service"]["hears"] = (event) =>
    !started ||
    [...blocked.values()].some(
      ({ guards }) => guards === null || guards.some((guard) => guard.event === event),
    ) ||
    [...running.values()].some(
      (mod) =>
        mod.status.state === "starting" ||
        [...mod.hooks, ...missingGuards(mod)].some((hook) => hook.event === event),
    );

  const dispatch: ModHost["Service"]["dispatch"] = async ({
    event,
    e,
    core,
    signal,
    only,
    limitMs = EVENT_LIMIT_MS,
  }) => {
    await startedUp.promise;
    if (!started) {
      return {
        answer: {
          deny: `T3 Code could not read its mods, so it cannot tell what they guard. ${unreadReason}`,
        },
        by: [],
      };
    }
    const block = blocking(event, e, only);
    if (block !== undefined) {
      return {
        answer: {
          deny: `The mod "${block.name}" may guard this and is not running: ${block.reason} ${block.remedy}`,
        },
        by: [block.name],
      };
    }
    // A mod that is starting registers in moments, or is given up on after ten seconds.
    await Promise.all([...running.values()].map((mod) => mod.settled.promise));
    // By id, so a mod that was edited keeps its place.
    const asked = [...running.values()]
      .filter((mod) => only === undefined || mod.id === only)
      .toSorted((left, right) => (left.id < right.id ? -1 : 1));
    const down = asked.find((mod) => missingGuards(mod).some((hook) => matches(hook, event, e)));
    if (down !== undefined) {
      return {
        answer: {
          deny: `The mod "${down.name}" guards this and is not running. Turn it off in Settings > Mods, or fix it.`,
        },
        by: [down.name],
      };
    }
    const by = new Set<string>();
    const chain = asked.flatMap((mod) =>
      mod.hooks.flatMap((hook, index) => (hook.event === event ? [{ mod, hook, index }] : [])),
    );
    const stopped = new AbortController();
    const abort = signal ? AbortSignal.any([signal, stopped.signal]) : stopped.signal;
    // One budget for all hooks of the event. What `core` takes is not theirs.
    const budget = startBudget(limitMs, () => stopped.abort());
    const runCore = async (input: ModEvent) => {
      budget.pause();
      try {
        return await core(input, [...by]);
      } finally {
        budget.resume();
      }
    };
    const invoke = async (at: number, input: ModEvent): Promise<ModAnswer> => {
      const entry = chain[at];
      if (entry === undefined) return runCore(input);
      const { mod, hook, index } = entry;
      if (!matches(hook, event, input)) return invoke(at + 1, input);
      let below: Promise<ModAnswer> | undefined;
      const next = (changed: ModEvent) => {
        if (JSON.stringify(changed) !== JSON.stringify(input)) by.add(mod.name);
        return (below ??= invoke(at + 1, changed));
      };
      try {
        if (mod.process === null) throw new Error("The mod is not running.");
        const returned = await mod.process.call({ hook: index, e: input, next, signal: abort });
        // A mod asked alone that says nothing has done what was asked.
        const value = only !== undefined && returned === undefined && !below ? null : returned;
        // A page gets whatever its mod returns. Other events have answers of a known shape.
        const answer =
          event === "ui.render"
            ? asAnswer(
                ownDrawing(
                  value,
                  mod.id,
                  below === undefined ? null : ((await below) as unknown as UiModDrawing),
                ),
              )
            : only !== undefined && value !== undefined
              ? { value }
              : asAnswer(value);
        if (answer === null) return below === undefined ? next(input) : await below;
        if (below === undefined || JSON.stringify(answer) !== JSON.stringify(await below)) {
          by.add(mod.name);
        }
        return answer;
      } catch (cause) {
        const reason = cause instanceof Error ? cause.message : String(cause);
        log(mod.id, `${event}: ${reason}`);
        // What already ran is not undone, so its answer stands.
        if (below !== undefined) return below;
        // Nobody else can answer for a mod asked alone, so its own error is the answer.
        if (only !== undefined) return { deny: `It failed: ${summaryOf(reason)}` };
        if (hook.guard) by.add(mod.name);
        return hook.guard
          ? { deny: `The mod "${mod.name}" guards this and failed: ${reason}` }
          : next(input);
      }
    };
    try {
      return { answer: await invoke(0, e), by: [...by] };
    } finally {
      budget.stop();
    }
  };

  yield* fs.makeDirectory(uiModDataDir, { recursive: true }).pipe(Effect.ignore({ log: true }));
  // While an update hands over, the old server still runs the same mods and writes their values.
  yield* mods.list.pipe(
    Effect.flatMap(reconcile),
    Effect.tapError((error) =>
      Effect.sync(() => {
        unreadReason = error.message;
      }),
    ),
    Effect.sandbox,
    Effect.retry({ times: 5, schedule: Schedule.spaced(Duration.seconds(1)) }),
    Effect.ignoreCause({ log: true }),
    Effect.andThen(Effect.sync(() => startedUp.resolve())),
    Effect.andThen(
      // A blocked mod is tried again, as nothing tells when its file can be read. In one stream
      // with the changes, so two never overlap.
      Stream.merge(
        mods.streamChanges,
        Stream.tick(RETRY_BLOCKED).pipe(
          Stream.filter(() => blocked.size > 0),
          Stream.flatMap(() => Stream.ignore(Stream.fromEffect(mods.list))),
        ),
      ).pipe(Stream.runForEach(reconcile)),
    ),
    Effect.ignoreCause({ log: true }),
    forkParked,
  );
  // Waited for: a mod that hangs reads nothing, and only this process can end it.
  yield* Effect.addFinalizer(() =>
    Effect.forEach([...running.values(), ...stopping], (mod) => Effect.promise(() => stop(mod)), {
      concurrency: "unbounded",
      discard: true,
    }),
  );

  const call: ModHost["Service"]["call"] = Effect.fn("ModHost.call")(function* (input) {
    const { id, name, data, threadId } = input;
    const missing = `The mod has no "ui.call" hook for "${name}".`;
    const { answer } = yield* Effect.tryPromise({
      try: (signal) =>
        dispatch({
          event: "ui.call",
          e: { name, data, thread: threadId },
          core: async () => ({ deny: missing }),
          signal,
          only: id,
        }),
      catch: (cause) => uiModFailure(id, "The mod did not answer.", cause),
    });
    const refused = answer.deny ?? asAnswer(answer.value)?.deny;
    if (refused !== undefined) return yield* uiModFailure(id, refused);
    return { value: answer.value as Schema.Json };
  });

  const streamState: ModHost["Service"]["streamState"] = (id) => {
    const current = Effect.sync(() => running.get(id)?.state ?? {});
    return Stream.unwrap(
      Effect.map(PubSub.subscribe(stateChanges), (subscription) =>
        Stream.concat(
          Stream.fromEffect(current),
          Stream.fromSubscription(subscription).pipe(
            Stream.filter((changed) => changed === id),
            // A mod may set several keys at once, or many times a second.
            Stream.debounce(Duration.millis(30)),
            Stream.mapEffect(() => current),
          ),
        ),
      ),
    );
  };

  /** What the mods that run added, in the order of their ids. */
  const added = <A>(of: (mod: Running) => ReadonlyMap<string, A>) =>
    [...running.values()]
      .filter((mod) => mod.status.state === "running")
      .toSorted((left, right) => (left.id < right.id ? -1 : 1))
      .flatMap((mod) => [...of(mod).values()]);

  return ModHost.of({
    // The first mod to add a command keeps it.
    commands: () => [
      ...new Map(
        added((mod) => mod.commands)
          .toReversed()
          .map((command) => [command.name, command]),
      ).values(),
    ],
    commandOwner: (name) => {
      const mod = [...running.values()]
        .toSorted((left, right) => (left.id < right.id ? -1 : 1))
        .find(({ commands }) => commands.has(name));
      return mod && { id: mod.id, name: mod.name };
    },
    tools: () => added((mod) => mod.tools),
    provide: (requests) => {
      for (const [name, answer] of Object.entries(requests)) more.set(name, answer);
    },
    problemOf: (id) => {
      const block = blocked.get(id);
      if (block !== undefined) return { summary: summaryOf(block.reason), detail: block.reason };
      const status = running.get(id)?.status;
      return status !== undefined && "reason" in status
        ? { summary: summaryOf(status.reason), detail: status.reason.slice(0, MAX_DETAIL_CHARS) }
        : undefined;
    },
    statusChanges: Stream.fromPubSub(statusChanges),
    signals: Stream.fromPubSub(signals),
    draws: (id) => {
      const mod = running.get(id);
      return mod?.status.state === "running" ? placesOf(mod) : [];
    },
    hearsTyping: (id) => {
      const mod = running.get(id);
      return (
        mod?.status.state === "running" &&
        mod.hooks.some(({ event }) => event === "prompt.edit" || event === "prompt.autocomplete")
      );
    },
    draw: async (e) => {
      if (!listens("ui.render", e)) return null;
      const original = { type: "original" } as const;
      const { answer } = await dispatch({
        event: "ui.render",
        e,
        core: async () => original,
        limitMs: DRAW_LIMIT_MS,
      });
      // A refusal is not a drawing: the user keeps what T3 Code shows.
      const { type } = answer as unknown as UiModDrawing;
      return type === undefined || type === "original" ? null : (answer as unknown as UiModDrawing);
    },
    call,
    streamState,
    listens,
    hears,
    checksTools: () => hears("tool.call") || hears("tool.check"),
    dispatch,
    statuses: () => new Map([...running.values()].map(({ id, status }) => [id, status])),
  });
});

export const layer = Layer.effect(ModHost, make);
