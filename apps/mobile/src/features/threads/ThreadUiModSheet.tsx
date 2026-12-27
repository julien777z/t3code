import { type StaticScreenProps, useNavigation } from "@react-navigation/native";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { UiModId } from "@t3tools/contracts/uiMod";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import { T, useGT } from "gt-react-native";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { SheetHeader } from "../../components/ui/SheetHeader";
import { useShownUiMods } from "../../state/ui-mods";
import { UiModPageView } from "./UiModPageView";

/** A mod's panel, opened from the thread's menu. */
export function ThreadUiModSheet({
  route,
}: StaticScreenProps<{
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly modId: UiModId;
}>) {
  const gt = useGT();
  const navigation = useNavigation();
  const { environmentId, threadId, modId } = route.params;
  const threadRef = scopeThreadRef(environmentId, threadId);
  const mod = useShownUiMods(environmentId).find(({ id }) => id === modId);
  const panel = mod?.panel;
  return (
    <View className="flex-1 bg-screen">
      <SheetHeader title={panel?.title ?? gt`Mod`} onClose={() => navigation.goBack()} />
      {panel ? (
        <UiModPageView
          key={panel.page}
          revision={mod.revision}
          environmentId={environmentId}
          threadRef={threadRef}
          composerDraftKey={scopedThreadKey(threadRef)}
          modId={modId}
          page="panel"
          hasCode={mod.hasCode}
          title={panel.title}
          onInserted={() => navigation.goBack()}
        />
      ) : (
        <View className="flex-1 items-center justify-center p-4">
          <Text className="text-center text-foreground-muted">
            <T>This mod is off or was deleted.</T>
          </Text>
        </View>
      )}
    </View>
  );
}
