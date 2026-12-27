type Input = Readonly<Record<string, unknown>>;

export interface ToolCall {
  readonly id: string;
  readonly tool: string;
  readonly input: Input;
  /** The subagent that asked. Without it, the thread's own agent. */
  readonly agentId?: string | undefined;
}

/** What a provider does before the tool: refuse, ask, run it with other input, or nothing. */
export type BeforeTool =
  | { readonly deny: string }
  | {
      readonly input?: Input;
      /** The user has to agree first, whatever the thread's mode. This is why. */
      readonly ask?: string;
    };

/** What changes after the tool ran. */
export interface AfterTool {
  /** What the agent gets for the result. Text when a mod kept the result from it. */
  readonly result?: unknown;
  readonly context?: string;
}

/** Runs one thread's tool calls through the mods that are on. */
export interface ModToolCalls {
  readonly before: (call: ToolCall, signal?: AbortSignal) => Promise<BeforeTool>;
  readonly after: (
    id: string,
    result: unknown,
    isError: boolean,
    /** The agent gets this result whatever a mod answers, so only `context` can be added. */
    isFixed?: boolean,
  ) => Promise<AfterTool>;
  /** Whether a mod waits to hear how this call went. */
  readonly holds: (id: string) => boolean;
  /**
   * Ends what is left of one call, of one agent's calls, or of everyone's when the session is over.
   * Every call that started must end, by this or by `after`.
   */
  readonly end: (
    whose: { readonly id: string } | { readonly agentId: string | undefined } | "everyone",
  ) => void;
}

/** What a mod did to a call, which its row does not show. */
export interface ModToolNotice {
  readonly id: string;
  readonly notice: string;
}

/** One part of the instructions T3 Code gives an agent. */
export interface InstructionSection {
  readonly name: string;
  readonly text: string;
}

/** The instructions as the user's mods want them. */
export type ComposeInstructions<ThreadId> = (
  threadId: ThreadId,
  provider: string,
  sections: ReadonlyArray<InstructionSection>,
) => Promise<ReadonlyArray<InstructionSection>>;

export type MakeModToolCalls<ThreadId> = (
  threadId: ThreadId,
  onChanged: (change: ModToolNotice) => void,
) => ModToolCalls;
