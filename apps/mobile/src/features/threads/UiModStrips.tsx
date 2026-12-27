import { useNavigation } from "@react-navigation/native";
import { newestUiModVersion, pendingUiMods } from "@t3tools/client-runtime/ui-mods";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { T, useGT, Var } from "gt-react-native";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { useShownUiMods, useUiMods } from "../../state/ui-mods";
import { UiModDrawn } from "./UiModDrawn";
import { UiModPageView } from "./UiModPageView";
import { UiModSignals } from "./UiModSignals";
import { UiModTyping } from "./UiModTyping";

const HEADER_ROW = { place: "header" } as const;

/** Above the message box: edits waiting for the user, then the strips of the mods that are on. */
export function UiModStrips(props: {
  readonly environmentId: EnvironmentId;
  readonly threadRef: ScopedThreadRef | null;
  readonly composerDraftKey: string | null;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const { environmentId, threadRef } = props;
  const mods = useUiMods(environmentId);
  const pending = threadRef === null ? [] : pendingUiMods(mods, threadRef.threadId);
  return (
    <>
      {threadRef === null ? null : (
        <>
          <UiModSignals threadRef={threadRef} />
          {/* The app's header has no room of its own for it. */}
          <UiModDrawn threadRef={threadRef} row={HEADER_ROW}>
            {null}
          </UiModDrawn>
        </>
      )}
      {pending.map((mod) => (
        <View
          key={mod.id}
          className="mb-2 flex-row items-center gap-3 rounded-xl bg-card px-4 py-2"
        >
          <Text className="min-w-0 flex-1 text-foreground" numberOfLines={2}>
            <T>
              <Var>{newestUiModVersion(mod)?.name ?? mod.id}</Var> is waiting for your approval
            </T>
          </Text>
          <Button
            label={gt`Review`}
            onPress={() => navigation.navigate("UiModReview", { environmentId, modId: mod.id })}
          />
        </View>
      ))}
      {useShownUiMods(environmentId).map(({ id, name, revision, strip, hasCode }) =>
        strip ? (
          <View key={`${id}:${strip.page}`} className="mb-2" style={{ height: strip.height }}>
            <UiModPageView
              environmentId={environmentId}
              threadRef={threadRef}
              composerDraftKey={props.composerDraftKey}
              modId={id}
              revision={revision}
              page="strip"
              hasCode={hasCode}
              title={name}
            />
          </View>
        ) : null,
      )}
      {threadRef === null || props.composerDraftKey === null ? null : (
        <UiModTyping threadRef={threadRef} composerDraftKey={props.composerDraftKey} />
      )}
    </>
  );
}
