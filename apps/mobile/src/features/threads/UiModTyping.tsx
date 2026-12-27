import { useAtomValue } from "@effect/atom-react";
import {
  hearUiModTyping,
  makeUiModTyping,
  type TypedText,
  type UiModSuggestions,
  withUiModSuggestion,
} from "@t3tools/client-runtime/ui-mod-typing";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { View } from "react-native";

import { Chip } from "../../components/ui/Chip";
import { serverEnvironment } from "../../state/server";
import { useAtomCommand } from "../../state/use-atom-command";
import {
  captureComposerDraftInsertion,
  getComposerDraftSnapshot,
  rememberComposerDraftSelection,
  setComposerDraftText,
  useComposerDraft,
} from "../../state/use-composer-drafts";

interface UiModTypingProps {
  readonly threadRef: ScopedThreadRef;
  readonly composerDraftKey: string;
}

function Suggestions({ threadRef, composerDraftKey }: UiModTypingProps) {
  const { text } = useComposerDraft(composerDraftKey);
  const [offered, setOffered] = useState<UiModSuggestions | null>(null);
  const ask = useAtomCommand(serverEnvironment.typedForUiMods, { reportFailure: false });
  const typing = useRef<ReturnType<typeof makeUiModTyping> | null>(null);
  const replace = (before: TypedText, next: TypedText) => {
    if (getComposerDraftSnapshot(composerDraftKey).text !== before.text) return;
    setComposerDraftText(composerDraftKey, next.text);
    rememberComposerDraftSelection(composerDraftKey, next.text, {
      start: next.cursor,
      end: next.cursor,
    });
  };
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
          const at = captureComposerDraftInsertion(composerDraftKey);
          return { text: at.text, cursor: at.end };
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

  if (offered === null || offered.text !== text) return null;
  return (
    <View className="mb-2 flex-row flex-wrap gap-2 px-4">
      {offered.suggestions.map((suggestion) => (
        <Chip
          key={suggestion.text}
          label={suggestion.label ?? suggestion.text}
          onPress={() => replace(offered, withUiModSuggestion(offered, suggestion.text))}
        />
      ))}
    </View>
  );
}

/** What mods suggest for the word being typed. Nothing is sent while no mod asks to hear it. */
export function UiModTyping(props: UiModTypingProps) {
  const hears = useAtomValue(
    serverEnvironment.configValueAtom(props.threadRef.environmentId),
    (config) => hearUiModTyping(config?.uiMods),
  );
  return hears ? <Suggestions key={props.composerDraftKey} {...props} /> : null;
}
