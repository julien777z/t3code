import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import {
  UI_MOD_TYPED_MAX_LENGTH,
  type UiMod,
  type UiModSuggestion,
  type UiModTypedInput,
  type UiModTypedResult,
} from "@t3tools/contracts/uiMod";

/** A pause in typing: mods are asked about words, not about each key. */
const PAUSE_MS = 200;

export interface TypedText {
  readonly text: string;
  readonly cursor: number;
}

/** Suggestions for exactly this text. Once it changes they are out of date. */
export interface UiModSuggestions extends TypedText {
  readonly suggestions: ReadonlyArray<UiModSuggestion>;
}

export const hearUiModTyping = (mods: ReadonlyArray<UiMod> | undefined): boolean =>
  mods?.some(({ hearsTyping }) => hearsTyping === true) === true;

/** The message with a suggestion in place of the word before the cursor. */
export function withUiModSuggestion({ text, cursor }: TypedText, suggestion: string): TypedText {
  const start = cursor - (/\S+$/u.exec(text.slice(0, cursor))?.[0].length ?? 0);
  return {
    text: text.slice(0, start) + suggestion + text.slice(cursor),
    cursor: start + suggestion.length,
  };
}

/** Where the cursor belongs after a mod changed the text: as far from the end as it was. */
const cursorAfter = (before: TypedText, text: string) =>
  Math.max(0, text.length - (before.text.length - before.cursor));

/** Asks mods about one thread's message while it is typed. */
export function makeUiModTyping(input: {
  readonly threadId: ThreadId;
  readonly ask: (typed: UiModTypedInput) => Promise<UiModTypedResult | null>;
  /** Null when the message box is not there to be read. */
  readonly read: () => TypedText | null;
  /** Puts `next` in the message box in place of what was read. */
  readonly rewrite: (before: TypedText, next: TypedText) => void;
  readonly show: (suggestions: UiModSuggestions | null) => void;
}) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let turn = 0;
  // What a mod changed and what it made of it: a user who undoes the change keeps their own words.
  const settled = new Set<string>();

  const ask = async (asked: number) => {
    const typed = input.read();
    if (typed === null || typed.text.trim() === "") return;
    if (typed.text.length > UI_MOD_TYPED_MAX_LENGTH) return;
    const answer = await input.ask({ threadId: input.threadId, ...typed }).catch(() => null);
    if (answer === null || asked !== turn || input.read()?.text !== typed.text) return;
    if (answer.text !== typed.text && !settled.has(typed.text)) {
      settled.add(typed.text).add(answer.text);
      input.rewrite(typed, { text: answer.text, cursor: cursorAfter(typed, answer.text) });
    } else if (answer.suggestions.length > 0) {
      input.show({ ...typed, suggestions: answer.suggestions });
    }
  };

  const stop = () => {
    turn += 1;
    clearTimeout(timer);
  };
  return {
    changed: () => {
      stop();
      input.show(null);
      const asked = turn;
      // oxlint-disable-next-line effecttsgo/global-timers -- plain promises, used outside Effect
      timer = setTimeout(() => void ask(asked), PAUSE_MS);
    },
    stop,
  };
}
