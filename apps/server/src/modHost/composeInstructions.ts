import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { InstructionSection } from "@t3tools/provider-core/server/modToolCalls";

import type { ModHost } from "./ModHost.ts";

const MAX_CHARS = 200_000;

const isSection = (value: unknown): value is InstructionSection =>
  typeof value === "object" &&
  value !== null &&
  "name" in value &&
  typeof value.name === "string" &&
  "text" in value &&
  typeof value.text === "string";

/**
 * Lets mods change the instructions T3 Code itself gives an agent, before a provider gets them. The
 * provider's own instructions and the user's files are not in here. Whatever goes wrong leaves
 * T3 Code's as they are.
 */
export async function composeInstructions(
  host: ModHost["Service"],
  threadId: ThreadId,
  provider: string,
  sections: ReadonlyArray<InstructionSection>,
): Promise<ReadonlyArray<InstructionSection>> {
  const e = { sections, thread: threadId, provider };
  if (!host.listens("prompt.compose", e)) return sections;
  const { answer } = await host.dispatch({
    event: "prompt.compose",
    e,
    core: async (passed) => ({ sections: passed["sections"] }),
  });
  const composed = answer["sections"];
  if (!Array.isArray(composed) || !composed.every(isSection)) return sections;
  return composed.reduce((sum, { text }) => sum + text.length, 0) > MAX_CHARS ? sections : composed;
}
