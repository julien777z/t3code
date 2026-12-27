import { uiModConversationBackground } from "@t3tools/client-runtime/ui-mods";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { Image, View } from "nitro-ui-renderer";

import { useAssetUrlState } from "../../state/assets.ts";
import { useShownUiMods } from "../../state/uiMods.ts";
import { imageLoaderFor } from "../../ui/RemoteImage.tsx";
import { useTheme } from "../../ui/theme.ts";

const FILL = { position: "absolute", top: 0, left: 0, right: 0, bottom: 0 } as const;

/**
 * A mod's image behind the conversation, under a veil of the screen's own color. The thread list
 * has none: its rows are opaque, so that their swipe actions stay hidden behind them.
 */
export function UiModBackground(props: { readonly environmentId: EnvironmentId }) {
  const theme = useTheme();
  const background = uiModConversationBackground(useShownUiMods(props.environmentId));
  const asset = useAssetUrlState(
    background === null ? null : props.environmentId,
    background === null
      ? null
      : {
          _tag: "ui-mod-background",
          modId: background.id,
          revision: background.revision,
        },
  );
  if (background === null || asset._tag !== "Success") return null;
  return (
    <View layout={FILL}>
      <Image
        image={imageLoaderFor(asset.url)}
        // The native image has no tiling, so a tiled mod covers here.
        resizeMode={background.fit === "contain" ? "contain" : "cover"}
        layout={FILL}
      />
      <View layout={FILL} style={{ background: theme.screen, opacity: background.dim }} />
    </View>
  );
}
