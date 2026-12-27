// oxlint-disable effecttsgo/global-date, effecttsgo/global-timers -- a mod's time is counted between IPC messages, outside the Effect runtime.

/** Time that runs out only while nothing else is being waited for. */
export function startBudget(limitMs: number, onSpent: () => void) {
  let left = limitMs;
  let since = Date.now();
  let paused = 0;
  let timer: ReturnType<typeof setTimeout> | undefined = setTimeout(onSpent, left);
  const stop = () => {
    clearTimeout(timer);
    timer = undefined;
  };
  return {
    pause: () => {
      if (paused++ > 0) return;
      stop();
      left = Math.max(1, left - (Date.now() - since));
    },
    resume: () => {
      if (--paused > 0) return;
      since = Date.now();
      timer = setTimeout(onSpent, left);
    },
    /** Ends it. A `pause` or `resume` that comes later does nothing. */
    stop: () => {
      stop();
      paused = Number.POSITIVE_INFINITY;
    },
  };
}
export type Budget = ReturnType<typeof startBudget>;

/** Says for each key whether it may go on: at most `limit` times in any `windowMs`. */
export function makeRateLimit(limit: number, windowMs: number) {
  const uses = new Map<string, ReadonlyArray<number>>();
  return (key: string, now = Date.now()) => {
    const recent = (uses.get(key) ?? []).filter((at) => at > now - windowMs);
    if (recent.length >= limit) return false;
    uses.set(key, [...recent, now]);
    return true;
  };
}

/** Calls `onFlood` when `count` is called more than `limit` times in one second. */
export function startFloodGuard(limit: number, onFlood: () => void) {
  let second = 0;
  let received = 0;
  return () => {
    const now = Math.floor(Date.now() / 1000);
    if (now !== second) {
      second = now;
      received = 0;
    }
    if (++received > limit) onFlood();
  };
}
