// Runs one mod's code in its own process and speaks to the server over IPC. A mod is plain Node
// code that a person approved; this process keeps its hangs and crashes to itself.
const hooks = [];
const waiting = new Map();
const active = new Map();
const state = new Map();
let sequence = 0;
let identity = {};

const send = (message) => {
  if (process.connected) process.send(message);
};
// The code is loaded from a data: address, which says nothing in a stack and is very long.
const problem = (error) =>
  (error instanceof Error ? (error.stack ?? error.message) : String(error)).replaceAll(
    /data:text\/javascript;base64,[A-Za-z0-9+/=]*/g,
    "code.js",
  );

/** Asks the server for something and waits. `call` names the hook this happens in. */
const ask = (message, call) =>
  new Promise((resolve, reject) => {
    const id = ++sequence;
    waiting.set(id, { resolve, reject });
    send({ ...message, id, ...(call === undefined ? {} : { call }) });
  });

const checkedValue = (value) => {
  const text = JSON.stringify(value ?? null);
  if (text.length > 1_000_000) throw new Error("A stored value may hold at most 1 MB.");
  return JSON.parse(text);
};

const timers = new Set();
const timer = (start, stop) => (ms, run) => {
  const handle = start(
    async () => {
      try {
        await run();
      } catch (error) {
        send({ type: "log", text: problem(error) });
      }
    },
    Math.max(ms, stop === clearInterval ? 1000 : 0),
  );
  timers.add(handle);
  return () => {
    timers.delete(handle);
    stop(handle);
  };
};

/** What a hook reaches as `$`. Whatever is not here is asked of the server as `noun.method`. */
const makeInterface = (call) => {
  const local = {
    mod: identity,
    plugin: identity,
    state: {
      get: (key) => state.get(key),
      set: (key, value) => {
        const next = checkedValue(value);
        state.set(key, next);
        send({ type: "state", key, value: next, ...(call === undefined ? {} : { call }) });
        return next;
      },
      update: (key, change) => local.state.set(key, change(state.get(key))),
    },
    clock: {
      now: () => Date.now(),
      after: timer(setTimeout, clearTimeout),
      every: timer(setInterval, clearInterval),
    },
    log: (...parts) =>
      send({
        type: "log",
        text: parts
          .map((part) => (typeof part === "string" ? part : JSON.stringify(part)))
          .join(" "),
      }),
  };
  return new Proxy(local, {
    get(target, noun) {
      if (typeof noun !== "string" || noun === "then") return undefined;
      if (noun in target) return target[noun];
      return new Proxy(
        {},
        {
          get: (_, method) =>
            typeof method !== "string" || method === "then"
              ? undefined
              : (...args) => ask({ type: "request", noun, method, args }, call),
        },
      );
    },
  });
};

const register = (event, ...rest) => {
  const [matcher, run] = rest.length > 1 ? rest : [undefined, rest[0]];
  if (typeof event !== "string" || typeof run !== "function") {
    throw new TypeError("Use on(event, hook) or on(event, matcher, hook).");
  }
  const hook = { event, matcher: matcher ?? null, run, recover: null };
  hooks.push(hook);
  return {
    // A hook that says what happens when it fails is a guard: the server refuses in its place
    // while this process cannot answer.
    catch(recover) {
      hook.recover = recover;
      return this;
    },
  };
};

async function runHook({ call, hook: index, e, recovering }) {
  const hook = hooks[index];
  const $ = makeInterface(call);
  const entry = active.get(call) ?? { calledNext: false, below: undefined };
  active.set(call, entry);
  const next = (input = e) => {
    entry.calledNext = true;
    entry.below ??= ask({ type: "next", e: input }, call);
    return entry.below;
  };
  Object.defineProperty(next, "called", { get: () => entry.calledNext });
  try {
    if (recovering) {
      if (hook.recover === null) throw new Error("The hook took too long.");
      send({ type: "answer", call, value: await hook.recover($, e, next) });
      return;
    }
    let value;
    try {
      value = await hook.run($, e, next);
    } catch (error) {
      if (hook.recover === null) throw error;
      send({ type: "log", text: problem(error) });
      value = await hook.recover($, e, next);
    }
    send({ type: "answer", call, value });
  } catch (error) {
    send({ type: "answer", call, error: problem(error) });
  } finally {
    active.delete(call);
  }
}

async function start({ id, name, code }) {
  identity = Object.freeze({ id, name });
  try {
    const url = `data:text/javascript;base64,${Buffer.from(code).toString("base64")}`;
    const module = await import(url);
    if (typeof module.register !== "function") {
      throw new Error("The code must export a function named register(on).");
    }
    await module.register(register, makeInterface());
    send({
      type: "ready",
      hooks: hooks.map(({ event, matcher, recover }) => ({
        event,
        matcher,
        guard: recover !== null,
      })),
    });
  } catch (error) {
    send({ type: "failed", error: problem(error) });
  }
}

/** Lets the code put away what it opened. The server is not asked any more, and waits a second. */
let ending = false;
async function end() {
  if (ending) return;
  ending = true;
  setTimeout(() => process.exit(0), 1000);
  const stops = hooks.filter(({ event }) => event === "mod.stop");
  await Promise.allSettled(stops.map(async ({ run }) => run(makeInterface(), {}, async () => {})));
  process.exit(0);
}

process.on("message", (message) => {
  if (message.type === "start") void start(message);
  else if (message.type === "stop") void end();
  else if (message.type === "call") void runHook(message);
  else if (message.type === "reply") {
    const request = waiting.get(message.id);
    waiting.delete(message.id);
    if (message.error === undefined) request?.resolve(message.value);
    else request?.reject(new Error(message.error));
  }
});
process.on("disconnect", () => void end());
process.on("unhandledRejection", (error) => send({ type: "log", text: problem(error) }));
