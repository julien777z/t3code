import { useAtomValue } from "@effect/atom-react";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import {
  hearUiModTyping,
  makeUiModTyping,
  type UiModSuggestions,
  withUiModSuggestion,
} from "@t3tools/client-runtime/ui-mod-typing";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { Text, View } from "nitro-ui-renderer";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { composerDraftsAtom } from "../../state/composerDrafts.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";
import { readComposerText, replaceComposerText } from "./Composer.tsx";

function Suggestions({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const theme = useTheme();
  // The composer may show another draft than the thread's, such as a queued message.
  const text = useAtomValue(composerDraftsAtom, () => readComposerText(threadRef)?.text ?? "");
  const [offered, setOffered] = useState<UiModSuggestions | null>(null);
  const typing = useRef<ReturnType<typeof makeUiModTyping> | null>(null);
  const onTyped = useEffectEvent((_text: string) => {
    const made =
      typing.current ??
      makeUiModTyping({
        threadId: threadRef.threadId,
        ask: async (input) => {
          const result = await runAtomCommand(appAtomRegistry, serverEnvironment.typedForUiMods, {
            environmentId: threadRef.environmentId,
            input,
          });
          return result._tag === "Success" ? result.value : null;
        },
        read: () => readComposerText(threadRef),
        rewrite: (before, next) => replaceComposerText(threadRef, before.text, next),
        show: setOffered,
      });
    typing.current = made;
    made.changed();
  });
  useEffect(() => onTyped(text), [text]);
  useEffect(() => () => typing.current?.stop(), []);

  if (offered === null || offered.text !== text) return null;
  return (
    <View layout={{ flexDirection: "row", flexWrap: "wrap", gap: 8, marginBottom: 8 }}>
      {offered.suggestions.map((suggestion) => (
        <Pressable
          key={suggestion.text}
          layout={{ minHeight: 32, paddingLeft: 12, paddingRight: 12, justifyContent: "center" }}
          style={{ background: theme.card, cornerRadius: 16 }}
          onPress={() =>
            replaceComposerText(
              threadRef,
              offered.text,
              withUiModSuggestion(offered, suggestion.text),
            )
          }
        >
          <Text fontSize={14} color={theme.foreground} numberOfLines={1}>
            {suggestion.label ?? suggestion.text}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}

/** What mods suggest for the word being typed. Nothing is sent while no mod asks to hear it. */
export function UiModTyping({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const hears = useAtomValue(serverEnvironment.configValueAtom(threadRef.environmentId), (config) =>
    hearUiModTyping(config?.uiMods),
  );
  return hears ? (
    <Suggestions key={`${threadRef.environmentId}:${threadRef.threadId}`} threadRef={threadRef} />
  ) : null;
}
