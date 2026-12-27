import type { ThreadId } from "@t3tools/contracts/baseSchemas";

import type { ModAnswer, ModEvent, ModHost } from "./ModHost.ts";

type Input = Readonly<Record<string, unknown>>;

export interface ToolCall {
  readonly id: string;
  readonly tool: string;
  readonly input: Input;
  /** The subagent that asked. Without it, the thread's own agent. */
  readonly agentId?: string | undefined;
}

/** What a provider does before the tool: refuse, run it with other input, or nothing. */
export type BeforeTool = { readonly deny: string } | { readonly input?: Input };

/** What changes after the tool ran. */
export interface AfterTool {
  readonly result?: unknown;
  readonly context?: string;
  /** The tool ran, and a mod keeps its result from the agent. */
  readonly withheld?: string;
}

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
  /** Tells the user what a mod did to a call, which its row does not show. */
  onChanged: (change: { readonly id: string; readonly notice: string }) => void,
) {
  const parked = new Map<
    string,
    {
      readonly ran: ReturnType<typeof Promise.withResolvers<ModAnswer>>;
      readonly answer: Promise<ModAnswer>;
      readonly dispatched: Promise<{ readonly by: ReadonlyArray<string> }>;
      readonly call: ToolCall;
    }
  >();

  return {
    before: async (call: ToolCall, signal?: AbortSignal): Promise<BeforeTool> => {
      const e = eventOf(threadId, call);
      if (!host.listens("tool.call", e)) return {};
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
      if (same(input, call.input)) return {};
      onChanged({
        id: call.id,
        notice: `${first.by.join(", ")} changed this ${call.tool} call to: ${JSON.stringify(input).slice(0, NOTICE_CHARS)}`,
      });
      return { input };
    },
    after: async (id: string, result: unknown, isError: boolean): Promise<AfterTool> => {
      const call = parked.get(id);
      if (call === undefined) return {};
      parked.delete(id);
      call.ran.resolve({ result, ...(isError ? { isError } : {}) });
      const { deny, context, ...answer } = await call.answer;
      const { by } = await call.dispatched;
      if (deny !== undefined || !same(answer.result, result)) {
        onChanged({
          id: `${id}:result`,
          notice: `${by.join(", ") || "A mod"} ${deny === undefined ? "changed" : "withheld"} what the agent saw of this ${call.call.tool} call's result.`,
        });
      }
      if (typeof context === "string") {
        onChanged({
          id: `${id}:context`,
          notice: `${by.join(", ") || "A mod"} told the agent after this ${call.call.tool} call: ${context.slice(0, NOTICE_CHARS)}`,
        });
      }
      return {
        ...(deny === undefined ? {} : { withheld: deny }),
        ...(typeof context === "string" ? { context } : {}),
        ...(deny !== undefined || same(answer.result, result) ? {} : { result: answer.result }),
      };
    },
    /** Ends what is left of one agent's calls, or of everyone's when the session is over. */
    end: (whose: { readonly agentId: string | undefined } | "everyone") => {
      for (const [id, { ran, call }] of parked) {
        if (whose !== "everyone" && whose.agentId !== call.agentId) continue;
        parked.delete(id);
        ran.resolve({ deny: "The tool did not run." });
      }
    },
  };
}
export type ModToolCalls = ReturnType<typeof makeModToolCalls>;
