import { uiModBackgroundFor } from "@t3tools/client-runtime/ui-mods";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { Image, View } from "react-native";

import { useAssetUrlState } from "../../state/assets";
import { useShownUiMods } from "../../state/ui-mods";

const RESIZE_MODES = { cover: "cover", contain: "contain", tile: "repeat" } as const;

/** A mod's image behind an area, under a veil of the screen's own color. */
export function UiModBackground(props: {
  readonly environmentId: EnvironmentId | null;
  readonly area: "conversation" | "sidebar";
}) {
  const background = uiModBackgroundFor(useShownUiMods(props.environmentId), props.area);
  const asset = useAssetUrlState(
    background === null ? null : props.environmentId,
    background === null
      ? null
      : { _tag: "ui-mod-background", modId: background.id, revision: background.revision },
  );
  if (background === null || asset._tag !== "Success") return null;
  return (
    <View pointerEvents="none" className="absolute inset-0">
      <Image
        source={{ uri: asset.url }}
        resizeMode={RESIZE_MODES[background.fit]}
        className="absolute inset-0"
        accessibilityIgnoresInvertColors
      />
      <View className="absolute inset-0 bg-screen" style={{ opacity: background.dim }} />
    </View>
  );
}
