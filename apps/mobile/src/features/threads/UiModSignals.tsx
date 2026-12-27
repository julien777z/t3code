import { useNavigation } from "@react-navigation/native";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { UiModSignal } from "@t3tools/contracts/uiMod";
import { createAudioPlayer } from "expo-audio";
import { useEffect, useState } from "react";
import { View } from "react-native";

import { Toast } from "../../components/ui/Toast";
import { useUiModSignals } from "../../state/ui-mod-drawings";

const TOAST_MS = 4_000;
const TONES = {
  info: "default",
  success: "success",
  warning: "warning",
  error: "danger",
} as const;

function playSound(src: string) {
  const player = createAudioPlayer(src);
  player.addListener("playbackStatusUpdate", ({ didJustFinish }) => {
    if (didJustFinish) player.remove();
  });
  player.play();
}

/** Toasts, sounds and panels that mods ask for, while a thread of their environment is open. */
export function UiModSignals({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const navigation = useNavigation();
  const [toast, setToast] = useState<Extract<UiModSignal, { type: "toast" }> | null>(null);
  useUiModSignals(threadRef.environmentId, (signal) => {
    if (signal.type === "toast") setToast(signal);
    else if (signal.type === "sound") playSound(signal.src);
    else if (signal.threadId === threadRef.threadId) {
      navigation.navigate("ThreadUiMod", { ...threadRef, modId: signal.mod });
    }
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- a timer that takes the toast away
  useEffect(() => {
    if (toast === null) return;
    const timer = setTimeout(() => setToast(null), TOAST_MS);
    return () => clearTimeout(timer);
  }, [toast]);
  if (toast === null) return null;
  return (
    <View className="mb-2 px-4">
      <Toast
        message={toast.name}
        description={toast.text}
        tone={TONES[toast.tone]}
        onDismiss={() => setToast(null)}
      />
    </View>
  );
}
