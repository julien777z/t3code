import {
  hearUiModTyping,
  makeUiModTyping,
  type TypedText,
  type UiModSuggestions,
  withUiModSuggestion,
} from "@t3tools/client-runtime/ui-mod-typing";
import { useAtomValue } from "@effect/atom-react";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { type RefObject, useEffect, useEffectEvent, useRef, useState } from "react";

import type { ChatComposerHandle } from "../components/chat/ChatComposer";
import { Button } from "../components/ui/button";
import { Kbd } from "../components/ui/kbd";
import { type ComposerThreadTarget, useComposerThreadDraft } from "../composerDraftStore";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";
import { RUNS_UI_MODS } from "./uiModState";

interface UiModTypingProps {
  readonly threadRef: ScopedThreadRef;
  /** Whose message is typed. */
  readonly draftTarget: ComposerThreadTarget;
  readonly composerRef: RefObject<ChatComposerHandle | null>;
}

function Suggestions({ threadRef, draftTarget, composerRef }: UiModTypingProps) {
  const text = useComposerThreadDraft(draftTarget).prompt;
  const [offered, setOffered] = useState<UiModSuggestions | null>(null);
  const ask = useAtomCommand(serverEnvironment.typedForUiMods, { reportFailure: false });
  const typing = useRef<ReturnType<typeof makeUiModTyping> | null>(null);
  const isComposing = useRef(false);
  const replace = (before: TypedText, next: TypedText) =>
    void composerRef.current?.replaceText(before.text, next);
  const onTyped = useEffectEvent((_text: string) => {
    const made =
      typing.current ??
      makeUiModTyping({
        threadId: threadRef.threadId,
        ask: async (input) => {
          const result = await ask({ environmentId: threadRef.environmentId, input });
          return result._tag === "Success" ? result.value : null;
        },
        read: () => {
          // Text an input method is still composing is not the user's yet.
          if (isComposing.current) return null;
          const box = composerRef.current?.readSnapshot();
          return box ? { text: box.value, cursor: box.expandedCursor } : null;
        },
        rewrite: replace,
        show: setOffered,
      });
    typing.current = made;
    made.changed();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- tells mods what was typed, after a pause
  useEffect(() => onTyped(text), [text]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- ends the wait for a pause with the message box
  useEffect(() => () => typing.current?.stop(), []);

  const onComposition = useEffectEvent((event: Event) => {
    isComposing.current = event.type === "compositionstart";
    if (!isComposing.current) typing.current?.changed();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- hears when an input method composes text
  useEffect(() => {
    const listener = (event: Event) => onComposition(event);
    window.addEventListener("compositionstart", listener);
    window.addEventListener("compositionend", listener);
    return () => {
      window.removeEventListener("compositionstart", listener);
      window.removeEventListener("compositionend", listener);
    };
  }, []);

  const row = useRef<HTMLDivElement>(null);
  const shown = offered?.text === text ? offered : null;
  const take = (suggestion: string) => {
    if (shown !== null) replace(shown, withUiModSuggestion(shown, suggestion));
  };
  const onKeyDown = useEffectEvent((event: KeyboardEvent) => {
    const first = shown?.suggestions[0];
    if (first === undefined || event.key !== "Tab" || event.shiftKey || event.isComposing) return;
    if (!(event.target instanceof HTMLElement && event.target.isContentEditable)) return;
    // Another field on the page, or another thread's message box.
    if (row.current?.parentElement?.contains(event.target) !== true) return;
    // The app's own suggestions are open: Tab is theirs.
    if (event.target.hasAttribute("aria-activedescendant")) return;
    event.preventDefault();
    event.stopPropagation();
    take(first.text);
  });
  const isOffering = shown !== null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a key of the message box, taken before the editor's own
  useEffect(() => {
    if (!isOffering) return;
    const listener = (event: KeyboardEvent) => onKeyDown(event);
    window.addEventListener("keydown", listener, true);
    return () => window.removeEventListener("keydown", listener, true);
  }, [isOffering]);

  if (shown === null) return null;
  return (
    <div ref={row} className="pointer-events-auto mb-2 flex flex-wrap items-center gap-1.5">
      {shown.suggestions.map((suggestion, index) => (
        <Button
          key={suggestion.text}
          size="xs"
          variant="outline"
          title={suggestion.description}
          // Pressing it must not take the focus from the message.
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => take(suggestion.text)}
        >
          <span dir="auto" className="max-w-60 truncate">
            {suggestion.label ?? suggestion.text}
          </span>
          {index === 0 ? <Kbd>Tab</Kbd> : null}
        </Button>
      ))}
    </div>
  );
}

/** What mods suggest for the word being typed. Nothing is sent while no mod asks to hear it. */
export function UiModTyping(
  props: Omit<UiModTypingProps, "threadRef"> & {
    readonly threadRef: ScopedThreadRef | null;
  },
) {
  const { threadRef } = props;
  const hears = useAtomValue(
    serverEnvironment.configValueAtom(threadRef?.environmentId ?? null),
    (config) => RUNS_UI_MODS && hearUiModTyping(config?.uiMods),
  );
  if (!hears || threadRef === null) return null;
  return (
    <Suggestions
      key={`${threadRef.environmentId}:${threadRef.threadId}`}
      {...props}
      threadRef={threadRef}
    />
  );
}
