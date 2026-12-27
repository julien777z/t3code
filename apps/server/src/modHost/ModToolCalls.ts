import type { ThreadId } from "@t3tools/contracts/baseSchemas";

import type { ModAnswer, ModEvent, ModHost } from "./ModHost.ts";

type Input = Readonly<Record<string, unknown>>;

export interface ToolCall {
  readonly id: string;
  readonly tool: string;
  readonly input: Input;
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
const inputOf = ({ tool: _tool, tool_use_id: _id, thread: _thread, ...input }: ModEvent): Input =>
  input;
const same = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);

/**
 * `tool.call` for providers that ask before a tool and tell after it, in two separate calls. A
 * hook's `next(e)` waits from the one to the other, so every call that starts must also end:
 * by `after`, or by `end` when the turn is over and the provider never said how it went.
 */
export function makeModToolCalls(host: ModHost["Service"], threadId: ThreadId) {
  const parked = new Map<
    string,
    {
      readonly ran: ReturnType<typeof Promise.withResolvers<ModAnswer>>;
      readonly answer: Promise<ModAnswer>;
    }
  >();

  return {
    before: async (call: ToolCall, signal?: AbortSignal): Promise<BeforeTool> => {
      const e = eventOf(threadId, call);
      if (!host.listens("tool.call", e)) return {};
      const ran = Promise.withResolvers<ModAnswer>();
      const reached = Promise.withResolvers<ModEvent>();
      const dispatched = host.dispatch({
        event: "tool.call",
        e,
        core: (passed) => {
          reached.resolve(passed);
          return ran.promise;
        },
        signal,
      });
      const answer = dispatched.then((outcome) => outcome.answer);
      parked.set(call.id, { ran, answer });
      const first = await Promise.race([
        reached.promise.then((passed) => ({ passed })),
        answer.then((refused) => ({ refused })),
      ]);
      if ("refused" in first) {
        parked.delete(call.id);
        return { deny: first.refused.deny ?? "A mod answered this call without running it." };
      }
      const input = inputOf(first.passed);
      return same(input, call.input) ? {} : { input };
    },
    after: async (id: string, result: unknown, isError: boolean): Promise<AfterTool> => {
      const call = parked.get(id);
      if (call === undefined) return {};
      parked.delete(id);
      call.ran.resolve({ result, ...(isError ? { isError } : {}) });
      const { deny, context, ...answer } = await call.answer;
      return {
        ...(deny === undefined ? {} : { withheld: deny }),
        ...(typeof context === "string" ? { context } : {}),
        ...(deny !== undefined || same(answer.result, result) ? {} : { result: answer.result }),
      };
    },
    end: () => {
      for (const { ran } of parked.values()) ran.resolve({ deny: "The tool did not run." });
      parked.clear();
    },
  };
}
export type ModToolCalls = ReturnType<typeof makeModToolCalls>;
