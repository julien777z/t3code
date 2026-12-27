import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  ModToolCalls,
  ModToolNotice,
  ToolCall,
} from "@t3tools/provider-core/server/modToolCalls";

import type { ModAnswer, ModEvent, ModHost } from "./ModHost.ts";

type Input = ToolCall["input"];

const eventOf = (threadId: ThreadId, { id, tool, input }: ToolCall): ModEvent => ({
  ...input,
  tool,
  tool_use_id: id,
  thread: threadId,
});
const OWN_FIELDS = ["tool", "tool_use_id", "thread"] as const;
/** The tool's input from what a hook passed on. A tool's own field of one of T3's names stays. */
const inputOf = (passed: ModEvent, original: Input): Input => {
  const input: Record<string, unknown> = { ...passed };
  for (const field of OWN_FIELDS) {
    if (Object.hasOwn(original, field)) input[field] = original[field];
    else delete input[field];
  }
  return input;
};
const NOTICE_CHARS = 2_000;
const same = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);

/**
 * `tool.call` for providers that ask before a tool and tell after it, in two separate calls. A
 * hook's `next(e)` waits from the one to the other, so every call that starts must also end:
 * by `after`, or by `end` when its agent is done and the provider never said how it went.
 */
export function makeModToolCalls(
  host: ModHost["Service"],
  threadId: ThreadId,
  onChanged: (change: ModToolNotice) => void,
): ModToolCalls {
  const parked = new Map<
    string,
    {
      readonly ran: ReturnType<typeof Promise.withResolvers<ModAnswer>>;
      readonly answer: Promise<ModAnswer>;
      readonly dispatched: Promise<{ readonly by: ReadonlyArray<string> }>;
      readonly call: ToolCall;
    }
  >();

  /** `tool.check`: whether the call, as it will run, needs the user or may not run at all. */
  const check = async (
    call: ToolCall,
    input: Input,
    signal: AbortSignal | undefined,
  ): Promise<{ readonly deny: string } | { readonly ask?: string }> => {
    const e = eventOf(threadId, { ...call, input });
    if (!host.listens("tool.check", e)) return {};
    const { answer, by } = await host.dispatch({
      event: "tool.check",
      e,
      core: async () => ({}),
      signal,
    });
    if (answer.deny !== undefined) return { deny: answer.deny };
    const { ask } = answer;
    if (ask === undefined || ask === false) return {};
    return {
      ask: `${by.join(", ")}: ${typeof ask === "string" ? ask : "Asks you to check this."}`,
    };
  };

  return {
    holds: (id) => parked.has(id),
    before: async (call, signal) => {
      const e = eventOf(threadId, call);
      // Some models count their calls from zero again, so an older one may still have this id.
      parked.get(call.id)?.ran.resolve({ deny: "The tool did not run." });
      parked.delete(call.id);
      if (!host.listens("tool.call", e)) return check(call, call.input, signal);
      const ran = Promise.withResolvers<ModAnswer>();
      const reached = Promise.withResolvers<{
        readonly passed: ModEvent;
        readonly by: ReadonlyArray<string>;
      }>();
      const dispatched = host.dispatch({
        event: "tool.call",
        e,
        core: (passed, by) => {
          reached.resolve({ passed, by });
          return ran.promise;
        },
        signal,
      });
      const answer = dispatched.then((outcome) => outcome.answer);
      parked.set(call.id, { ran, answer, dispatched, call });
      const first = await Promise.race([reached.promise, answer.then((refused) => ({ refused }))]);
      if ("refused" in first) {
        parked.delete(call.id);
        return { deny: first.refused.deny ?? "A mod answered this call without running it." };
      }
      const input = inputOf(first.passed, call.input);
      const checked = await check(call, input, signal);
      if ("deny" in checked) {
        parked.delete(call.id);
        ran.resolve({ deny: "The tool did not run." });
        return checked;
      }
      if (same(input, call.input)) return checked;
      onChanged({
        id: call.id,
        notice: `${first.by.join(", ")} changed this ${call.tool} call to: ${JSON.stringify(input).slice(0, NOTICE_CHARS)}`,
      });
      return { ...checked, input };
    },
    after: async (id, result, isError, isFixed = false) => {
      const call = parked.get(id);
      if (call === undefined) return {};
      parked.delete(id);
      call.ran.resolve({ result, ...(isError ? { isError } : {}) });
      const { deny, context, ...answer } = await call.answer;
      const { by } = await call.dispatched;
      const isChanged = deny !== undefined || !same(answer.result, result);
      if (isChanged) {
        const did = isFixed ? "could not change" : deny === undefined ? "changed" : "withheld";
        onChanged({
          id: `${id}:result`,
          notice: `${by.join(", ") || "A mod"} ${did} what the agent saw of this ${call.call.tool} call's ${isFixed ? "error" : "result"}.`,
        });
      }
      if (typeof context === "string") {
        onChanged({
          id: `${id}:context`,
          notice: `${by.join(", ") || "A mod"} told the agent after this ${call.call.tool} call: ${context.slice(0, NOTICE_CHARS)}`,
        });
      }
      return {
        ...(typeof context === "string" ? { context } : {}),
        ...(isFixed || !isChanged
          ? {}
          : deny !== undefined
            ? { result: `The tool ran, and a mod withheld its result: ${deny}` }
            : { result: answer.result }),
      };
    },
    end: (whose) => {
      for (const [id, { ran, call }] of parked) {
        const meant =
          whose === "everyone" ||
          ("id" in whose ? whose.id === id : whose.agentId === call.agentId);
        if (!meant) continue;
        parked.delete(id);
        ran.resolve({ deny: "The tool did not run." });
      }
    },
  };
}
