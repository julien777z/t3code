import type { OrchestrationV2ConversationMessage } from "@t3tools/contracts/orchestrationV2";

type Outcome = OrchestrationV2ConversationMessage["modOutcome"];

/**
 * A stored message as a provider may see it, or null when a mod refused or answered it. Everything that hands
 * a user's words to a provider goes through this: the stored text is what the user wrote.
 */
export function messageAsSent<
  T extends { readonly text: string; readonly modOutcome?: Outcome | undefined },
>(message: T): T | null {
  const { modOutcome: outcome } = message;
  if (outcome === undefined) return message;
  if (outcome.refused !== undefined || outcome.answered !== undefined) return null;
  const text = [outcome.text ?? message.text, outcome.context]
    .filter((part) => part !== undefined)
    .join("\n\n");
  return { ...message, text };
}

const isMessage = (
  item: unknown,
): item is { readonly text: string; readonly modOutcome: Outcome } =>
  typeof item === "object" &&
  item !== null &&
  "modOutcome" in item &&
  "text" in item &&
  typeof item.text === "string";

/** The same for the rows of a thread, which keep their order. */
export const itemsAsSent = <T>(items: ReadonlyArray<T>): ReadonlyArray<T> =>
  items.flatMap((item) => (isMessage(item) ? (messageAsSent(item) ?? []) : [item]));
