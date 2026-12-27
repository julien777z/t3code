import { uiModAreaBackground } from "@t3tools/client-runtime/ui-mods";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { createContext } from "react";
import { Image, View } from "react-native";

import { cn } from "../../lib/cn";
import { useAssetUrlState } from "../../state/assets";
import { useShownUiMods } from "../../state/ui-mods";

const RESIZE_MODES = { cover: "cover", contain: "contain", tile: "repeat" } as const;

/** Whether the thread list has an image, so its rows leave out their own surface. */
export const ThreadListImageContext = createContext(false);

/** A mod's image behind an area, under a veil of the surface's own color. */
export function UiModBackground(props: {
  readonly environmentId: EnvironmentId | null;
  readonly area: "conversation" | "sidebar";
  readonly surfaceClassName?: string;
}) {
  const background = uiModAreaBackground(useShownUiMods(props.environmentId), props.area);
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
      <View
        className={cn("absolute inset-0", props.surfaceClassName ?? "bg-screen")}
        style={{ opacity: background.dim }}
      />
    </View>
  );
}
