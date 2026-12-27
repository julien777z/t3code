// oxlint-disable effecttsgo/node-builtin-import -- a mod's process needs IPC and killable Promise boundaries outside the Effect runtime.
import * as NodeChildProcess from "node:child_process";
import * as NodeSea from "node:sea";

import { rawAsset } from "../rawAsset.ts";
import { type Budget, startBudget, startFloodGuard } from "./budget.ts";

const entry = rawAsset("modHost/child.raw.js");

/** Runs in the child, for single executables that cannot evaluate source from arguments. */
export const runModWorker = () => {
  if (!process.send) throw new Error("A mod's process needs an IPC channel.");
  new Function(entry)();
};

const childArgs = () => (NodeSea.isSea() ? ["__mod-host"] : ["--input-type=module", "-e", entry]);

/** A mod gets where things are, and none of the server's keys. */
const PASSED_ENVIRONMENT = [
  "PATH",
  "HOME",
  "TMPDIR",
  "LANG",
  "SystemRoot",
  "USERPROFILE",
  "TEMP",
] as const;

export interface ModHook {
  readonly event: string;
  readonly matcher: Readonly<Record<string, unknown>> | null;
  /** It says what happens when it fails, so the server refuses while it cannot run. */
  readonly guard: boolean;
}

type Payload = Readonly<Record<string, unknown>>;

export interface ModProcessEvents {
  readonly onReady: (hooks: ReadonlyArray<ModHook>) => void;
  /** The process is gone, or never became ready. */
  readonly onDown: (reason: string) => void;
  readonly onLog: (text: string) => void;
  /** `hook` is the one that shares it, if one does. */
  readonly onState: (key: string, value: unknown, hook: number | undefined) => void;
  readonly onRequest: (request: {
    readonly noun: string;
    readonly method: string;
    readonly args: ReadonlyArray<unknown>;
    /** What the hook that asks was given, if one does. */
    readonly event: Payload | undefined;
    /** Which hook that is, in the order they were registered. */
    readonly hook: number | undefined;
  }) => Promise<unknown>;
}

const START_LIMIT_MS = 10_000;
const HOOK_LIMIT_MS = 10_000;
const RECOVER_LIMIT_MS = 2_000;
/** A mod that sends more than this in a second is stopped: it would hold up the server. */
const MESSAGES_PER_SECOND = 2_000;

interface Call {
  readonly settle: (outcome: { readonly value?: unknown; readonly error?: string }) => void;
  readonly next: (e: Payload) => Promise<unknown>;
  budget: Budget;
  readonly e: Payload;
  readonly hook: number;
}

/** How long a mod that was turned off may take to put away what it opened. */
const STOP_LIMIT_MS = 1_500;

export interface ModProcess {
  readonly call: (input: {
    readonly hook: number;
    readonly e: Payload;
    readonly next: (e: Payload) => Promise<unknown>;
    readonly signal: AbortSignal;
  }) => Promise<unknown>;
  /** Resolves when the process is gone. */
  readonly stop: () => Promise<void>;
}

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function startModProcess(
  mod: { readonly id: string; readonly name: string; readonly code: string },
  events: ModProcessEvents,
): ModProcess {
  const env: NodeJS.ProcessEnv = { ELECTRON_RUN_AS_NODE: "1" };
  for (const name of PASSED_ENVIRONMENT) {
    if (process.env[name] !== undefined) env[name] = process.env[name];
  }
  const child = NodeChildProcess.spawn(process.execPath, childArgs(), {
    stdio: ["ignore", "ignore", "pipe", "ipc"],
    env,
  });
  const calls = new Map<number, Call>();
  let sequence = 0;
  let down = false;
  let stderr = "";

  const goDown = (reason: string) => {
    if (down) return;
    down = true;
    starting.stop();
    child.kill("SIGKILL");
    for (const call of calls.values()) call.settle({ error: reason });
    calls.clear();
    events.onDown(reason);
  };
  const starting = startBudget(START_LIMIT_MS, () =>
    goDown("The mod did not finish starting in 10 seconds."),
  );
  const countMessage = startFloodGuard(MESSAGES_PER_SECOND, () =>
    goDown("The mod sent too many messages."),
  );
  const send = (value: unknown) => {
    if (!down && child.connected) child.send(value as NodeChildProcess.Serializable, () => {});
  };

  child.stderr?.on("data", (chunk: Buffer) => {
    stderr = `${stderr}${chunk.toString()}`.slice(-2000);
  });
  const gone = Promise.withResolvers<void>();
  child.on("error", (error) => {
    goDown(error.message);
    // One that never started does not exit.
    if (child.pid === undefined) gone.resolve();
  });
  child.on("exit", (code, signal) => {
    gone.resolve();
    goDown(stderr.trim() || `The mod's process ended (${signal ?? code}).`);
  });
  child.on("message", (raw) => {
    countMessage();
    if (down) return;
    const incoming = raw as {
      readonly type: string;
      readonly id?: number;
      readonly call?: number;
      readonly [key: string]: unknown;
    };
    const call = incoming.call === undefined ? undefined : calls.get(incoming.call);
    const reply = (work: Promise<unknown>) => {
      call?.budget.pause();
      work
        .then(
          (value) => ({ value }),
          (error: unknown) => ({ error: message(error) }),
        )
        .then((outcome) => {
          call?.budget.resume();
          send({ type: "reply", id: incoming.id, ...outcome });
        });
    };
    switch (incoming.type) {
      case "ready":
        starting.stop();
        return events.onReady(incoming.hooks as ReadonlyArray<ModHook>);
      case "failed":
        return goDown(String(incoming.error));
      case "log":
        return events.onLog(String(incoming.text).slice(0, 4000));
      case "state":
        return events.onState(String(incoming.key), incoming.value, call?.hook);
      case "next":
        // A late `next` of a hook that was given up on must not run anything.
        return reply(
          call?.next((incoming.e ?? {}) as Payload) ??
            Promise.reject(new Error("This hook is over.")),
        );
      case "request":
        return reply(
          events.onRequest({
            noun: String(incoming.noun),
            method: String(incoming.method),
            args: Array.isArray(incoming.args) ? incoming.args : [],
            event: call?.e,
            hook: call?.hook,
          }),
        );
      case "answer":
        return call?.settle(
          incoming.error === undefined
            ? { value: incoming.value }
            : { error: String(incoming.error) },
        );
    }
  });
  send({ type: "start", ...mod });

  return {
    stop: () => {
      if (!down) {
        send({ type: "stop" });
        down = true;
        starting.stop();
        const killing = startBudget(STOP_LIMIT_MS, () => child.kill("SIGKILL"));
        void gone.promise.then(() => killing.stop());
        for (const call of calls.values()) call.settle({ error: "The mod was turned off." });
        calls.clear();
      }
      return gone.promise;
    },
    call: ({ hook, e, next, signal }) =>
      new Promise((resolve, reject) => {
        if (down) return reject(new Error("The mod is not running."));
        const id = ++sequence;
        const abort = () => settle({ error: "The turn was stopped." });
        const settle: Call["settle"] = ({ value, error }) => {
          if (!calls.delete(id)) return;
          call.budget.stop();
          signal.removeEventListener("abort", abort);
          if (error === undefined) resolve(value);
          else reject(new Error(error));
        };
        // Its own time only: waiting for `next` or for the server does not count.
        const call: Call = {
          settle,
          next,
          e,
          hook,
          budget: startBudget(HOOK_LIMIT_MS, () => {
            // Not even its own recovery comes back when the process hangs.
            call.budget = startBudget(RECOVER_LIMIT_MS, () => goDown("The mod stopped answering."));
            send({ type: "call", call: id, hook, e, recovering: true });
          }),
        };
        calls.set(id, call);
        if (signal.aborted) return abort();
        signal.addEventListener("abort", abort, { once: true });
        send({ type: "call", call: id, hook, e });
      }),
  };
}
