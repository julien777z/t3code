import { ThreadId } from "@t3tools/contracts/baseSchemas";
import type { UiModTypedInput, UiModTypedResult } from "@t3tools/contracts/uiMod";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { makeUiModTyping, type TypedText, withUiModSuggestion } from "./uiModTyping.ts";

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

function setup(answer: (typed: UiModTypedInput) => UiModTypedResult) {
  const box = { text: "", cursor: 0 };
  const asked: Array<string> = [];
  const show = vi.fn();
  const typing = makeUiModTyping({
    threadId: ThreadId.make("thread-beds"),
    ask: async (typed) => {
      asked.push(typed.text);
      return answer(typed);
    },
    read: () => ({ ...box }),
    rewrite: (_, next) => {
      Object.assign(box, next);
      typing.changed();
    },
    show,
  });
  const type = async (typed: TypedText) => {
    Object.assign(box, typed);
    typing.changed();
    await vi.advanceTimersByTimeAsync(1_000);
  };
  return { box, asked, show, type, typing };
}

it("asks once per pause and offers what fits the text that is there", async () => {
  const suggestions = [{ text: "#tomatoes" }];
  const { asked, show, type, typing, box } = setup(({ text }) => ({ text, suggestions }));
  Object.assign(box, { text: "w", cursor: 1 });
  typing.changed();
  await type({ text: "water #to", cursor: 9 });
  expect(asked).toEqual(["water #to"]);
  expect(show).toHaveBeenLastCalledWith({ text: "water #to", cursor: 9, suggestions });
});

it("rewrites a text once, and leaves it alone when the user undoes that", async () => {
  const { box, type } = setup(({ text }) => ({
    text: text.replaceAll(":bed:", "Bed :bed:"),
    suggestions: [],
  }));
  await type({ text: "go :bed: now", cursor: 8 });
  expect(box).toEqual({ text: "go Bed :bed: now", cursor: 12 });
  await type({ text: "go :bed: now", cursor: 8 });
  expect(box.text).toBe("go :bed: now");
});

it("puts a suggestion in place of the word before the cursor", () => {
  expect(withUiModSuggestion({ text: "water #to today", cursor: 9 }, "#tomatoes")).toEqual({
    text: "water #tomatoes today",
    cursor: 15,
  });
});
