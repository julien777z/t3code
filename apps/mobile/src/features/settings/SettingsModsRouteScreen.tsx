import { useNavigation } from "@react-navigation/native";
import { newestUiModVersion, uiModParts, type UiModPart } from "@t3tools/client-runtime/ui-mods";
import {
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
} from "@t3tools/client-runtime/state/runtime";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { UiMod } from "@t3tools/contracts/uiMod";
import { T, useGT, useMessages } from "gt-react-native";
import { useState } from "react";
import { Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
import { Menu } from "../../components/ui/Menu";
import { ScreenScrollView } from "../../components/ui/ScreenScrollView";
import { useEnvironments } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { SettingsScreen } from "./components/SettingsScreen";
import { SettingsSection } from "./components/SettingsSection";
import { SettingsSwitchRow } from "./components/SettingsSwitchRow";

export function SettingsModsRouteScreen() {
  const gt = useGT();
  const insets = useSafeAreaInsets();
  const { environments } = useEnvironments();
  const sections = environments.flatMap(({ environmentId, label, serverConfig }) =>
    serverConfig?.uiMods === undefined ? [] : [{ environmentId, label, mods: serverConfig.uiMods }],
  );
  return (
    <SettingsScreen title={gt`Mods`}>
      <ScreenScrollView
        contentContainerStyle={{ padding: 16, paddingBottom: insets.bottom + 24, gap: 20 }}
      >
        <Text className="px-1 text-foreground-muted text-sm">
          <T>
            Changes that agents make to T3 Code. You approve each edit. Styles show on web only.
          </T>
        </Text>
        {sections.length === 0 ? (
          <Text className="px-1 text-foreground-muted text-sm">
            <T>Connect to an environment that supports mods.</T>
          </Text>
        ) : (
          sections.map((section) => <EnvironmentMods key={section.environmentId} {...section} />)
        )}
      </ScreenScrollView>
    </SettingsScreen>
  );
}

function EnvironmentMods(props: {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly mods: ReadonlyArray<UiMod>;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigation = useNavigation();
  const canWrite = useEnvironmentScope(props.environmentId, AuthSettingsWriteScope);
  const setEnabled = useAtomCommand(serverEnvironment.setUiModEnabled, { reportFailure: false });
  const remove = useAtomCommand(serverEnvironment.deleteUiMod, { reportFailure: false });
  const [busy, setBusy] = useState(false);
  const locked = !canWrite || busy;
  const partLabels: Record<UiModPart, string> = {
    panel: gt`Panel`,
    strip: gt`Strip`,
    styles: gt`Styles`,
    background: gt`Background`,
    code: gt`Code`,
  };
  const run = async (
    command: () => ReturnType<typeof setEnabled> | ReturnType<typeof remove>,
  ): Promise<void> => {
    setBusy(true);
    const result = await command();
    setBusy(false);
    if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
    Dialog.alert(gt`Could not update mods`, atomCommandFailureMessage(result, m));
  };
  const { environmentId } = props;
  const mods = props.mods.map((mod) => {
    const version = newestUiModVersion(mod);
    return { mod, version, name: version?.name ?? mod.id };
  });
  const confirmDelete = (id: string, name: string) =>
    Dialog.alert(gt`Delete "${{ name }}"?`, gt`This cannot be undone.`, [
      { text: gt`Cancel`, style: "cancel" },
      {
        text: gt`Delete`,
        style: "destructive",
        onPress: () => void run(() => remove({ environmentId, input: { id } })),
      },
    ]);
  return (
    <SettingsSection title={props.label}>
      {props.mods.length === 0 ? (
        <Text className="px-4 py-3 text-foreground-muted">
          <T>No mods yet. Ask an agent for one.</T>
        </Text>
      ) : null}
      {mods.map(({ mod, name, version }) => (
        <View key={mod.id} className="flex-row items-center">
          <View className="min-w-0 flex-1">
            <SettingsSwitchRow
              icon="square.on.square"
              label={name}
              subtitle={[
                ...(mod.pending ? [gt`Needs approval`] : []),
                ...(version ? uiModParts(version).map((part) => partLabels[part]) : []),
                ...(mod.problem === undefined
                  ? []
                  : [
                      version
                        ? gt`Its code is not running: ${{ problem: mod.problem }}`
                        : mod.problem,
                    ]),
              ].join(" · ")}
              value={mod.enabled}
              disabled={locked || mod.approved === null}
              onValueChange={(enabled) =>
                void run(() => setEnabled({ environmentId, input: { id: mod.id, enabled } }))
              }
            />
          </View>
          <Menu
            accessible
            accessibilityRole="button"
            accessibilityLabel={gt`Actions for ${{ title: name }}`}
            title={name}
            actions={[
              ...(mod.pending ? [{ id: "review", title: gt`Review` }] : []),
              {
                id: "delete",
                title: gt`Delete`,
                attributes: { destructive: true, disabled: locked },
              },
            ]}
            onPressAction={({ nativeEvent }) => {
              if (nativeEvent.event === "review") {
                navigation.navigate("UiModReview", { environmentId, modId: mod.id });
              } else confirmDelete(mod.id, name);
            }}
          >
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={gt`Actions for ${{ title: name }}`}
              className="h-11 w-11 items-center justify-center"
            >
              <SymbolView
                name="ellipsis"
                size={18}
                tintColorClassName="accent-icon"
                type="monochrome"
              />
            </Pressable>
          </Menu>
        </View>
      ))}
      {props.mods.some((mod) => mod.enabled) ? (
        <ListActionRow
          icon="xmark"
          label={gt`Turn off all`}
          disabled={locked}
          onPress={() => void run(() => setEnabled({ environmentId, input: { enabled: false } }))}
        />
      ) : null}
    </SettingsSection>
  );
}
