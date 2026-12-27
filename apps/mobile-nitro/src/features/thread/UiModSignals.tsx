import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { UiModSignal } from "@t3tools/contracts/uiMod";
import { useEffect, useState } from "react";
import { type StackNavigationProp, useNavigation } from "nitro-ui-navigation";
import { Text } from "nitro-ui-renderer";

import type { DetailRoutes } from "../../routes.ts";
import { useUiModSignals } from "../../state/uiModDrawings.ts";
import { useShownUiMods } from "../../state/uiMods.ts";
import { createAudioPlayer } from "../../ui/AudioPlayer.ts";
import { Pressable } from "../../ui/Pressable.tsx";
import { useTheme } from "../../ui/theme.ts";

const TOAST_MS = 4_000;

function playSound(src: string) {
  const player = createAudioPlayer();
  let isStarted = false;
  player.setOnStatus(({ isLoaded, didJustFinish, error }) => {
    if (didJustFinish || error) return player.release();
    if (!isLoaded || isStarted) return;
    isStarted = true;
    player.play();
  });
  player.load(src);
}

/** Toasts, sounds and panels that mods ask for, while a thread of their environment is open. */
export function UiModSignals({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const theme = useTheme();
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const mods = useShownUiMods(threadRef.environmentId);
  const [toast, setToast] = useState<Extract<UiModSignal, { type: "toast" }> | null>(null);
  useUiModSignals(threadRef.environmentId, (signal) => {
    if (signal.type === "toast") setToast(signal);
    else if (signal.type === "sound") playSound(signal.src);
    else if (signal.threadId === threadRef.threadId) {
      const title = mods.find(({ id }) => id === signal.mod)?.panel?.title;
      if (title !== undefined) {
        navigation.push("ThreadUiMod", { ...threadRef, modId: signal.mod, title });
      }
    }
  });
  useEffect(() => {
    if (toast === null) return;
    const timer = setTimeout(() => setToast(null), TOAST_MS);
    return () => clearTimeout(timer);
  }, [toast]);
  if (toast === null) return null;
  const color =
    toast.tone === "error"
      ? theme.danger
      : toast.tone === "warning"
        ? theme.warningForeground
        : theme.foreground;
  return (
    <Pressable
      layout={{ padding: 12, marginBottom: 8, gap: 2 }}
      style={{ background: theme.card, cornerRadius: 12 }}
      onPress={() => setToast(null)}
    >
      <Text fontSize={15} color={color}>
        {toast.name}
      </Text>
      <Text fontSize={13} color={theme.muted}>
        {toast.text}
      </Text>
    </Pressable>
  );
}
