import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { View } from "react-native";

import { useShownUiMods } from "../../state/ui-mods";
import { UiModPageView } from "./UiModPageView";

/** The strips of the mods that are on, above the message box. */
export function UiModStrips(props: {
  readonly environmentId: EnvironmentId;
  readonly threadRef: ScopedThreadRef | null;
  readonly composerDraftKey: string | null;
}) {
  return useShownUiMods(props.environmentId).map(({ id, name, strip }) =>
    strip ? (
      <View key={`${id}:${strip.revision}`} className="mb-2" style={{ height: strip.height }}>
        <UiModPageView
          environmentId={props.environmentId}
          threadRef={props.threadRef}
          composerDraftKey={props.composerDraftKey}
          modId={id}
          page="strip"
          title={name}
        />
      </View>
    ) : null,
  );
}
