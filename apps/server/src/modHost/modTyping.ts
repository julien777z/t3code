import {
  UI_MOD_TYPED_MAX_LENGTH,
  type UiModSuggestion,
  UiModTypedResult,
  type UiModTypedInput,
} from "@t3tools/contracts/uiMod";
import * as Schema from "effect/Schema";

import type * as ModHost from "./ModHost.ts";

/** The user is waiting to go on typing. */
const TYPING_LIMIT_MS = 2_000;
const MAX_SUGGESTIONS = 8;
const isSuggestions = Schema.is(UiModTypedResult.fields.suggestions);

/**
 * What mods make of a message while it is typed: first the text itself, then what could take the
 * place of the word before the cursor. A mod that fails or refuses changes nothing.
 */
export async function typedForMods(
  host: Pick<ModHost.ModHost["Service"], "listens" | "dispatch">,
  { threadId, text: typed, cursor }: UiModTypedInput,
): Promise<UiModTypedResult> {
  const thread = threadId;
  let text = typed;
  const edit = { text, cursor, thread };
  if (host.listens("prompt.edit", edit)) {
    const { answer } = await host.dispatch({
      event: "prompt.edit",
      e: edit,
      core: async (input) => ({ text: input["text"] }),
      limitMs: TYPING_LIMIT_MS,
    });
    const edited = answer["text"];
    if (typeof edited === "string" && edited.length <= UI_MOD_TYPED_MAX_LENGTH) text = edited;
  }
  // The word that a suggestion would replace is another one now.
  if (text !== typed) return { text, suggestions: [] };

  const token = /\S+$/u.exec(text.slice(0, cursor))?.[0];
  if (token === undefined) return { text, suggestions: [] };
  const word = { ...edit, token, start: cursor - token.length };
  if (!host.listens("prompt.autocomplete", word)) return { text, suggestions: [] };
  const { answer } = await host.dispatch({
    event: "prompt.autocomplete",
    e: word,
    core: async () => ({ suggestions: [] }),
    limitMs: TYPING_LIMIT_MS,
  });
  const suggestions = answer["suggestions"];
  return {
    text,
    suggestions: isSuggestions(suggestions)
      ? (suggestions as ReadonlyArray<UiModSuggestion>).slice(0, MAX_SUGGESTIONS)
      : [],
  };
}
