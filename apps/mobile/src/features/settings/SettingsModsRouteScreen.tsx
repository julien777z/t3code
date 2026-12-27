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
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { AppText as Text } from "../../components/ui/AppText";
import * as Dialog from "../../components/ui/Dialog";
import { ListActionRow } from "../../components/ui/ListActionRow";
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
            Panels, strips and backgrounds that agents add to T3 Code. You approve each edit. Styles
            show on web only.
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
  return (
    <SettingsSection title={props.label}>
      {props.mods.length === 0 ? (
        <Text className="px-4 py-3 text-foreground-muted">
          <T>No mods yet. Ask an agent for one.</T>
        </Text>
      ) : null}
      {mods.flatMap(({ mod, name, version }) => [
        ...(mod.pending
          ? [
              <ListActionRow
                key={`review-${mod.id}`}
                icon="exclamationmark.circle"
                label={gt`Review ${{ name }}`}
                description={gt`Needs approval`}
                onPress={() => navigation.navigate("UiModReview", { environmentId, modId: mod.id })}
              />,
            ]
          : []),
        ...(mod.approved
          ? [
              <SettingsSwitchRow
                key={mod.id}
                icon="square.on.square"
                label={name}
                subtitle={
                  mod.problem === undefined
                    ? uiModParts(version ?? mod.approved)
                        .map((part) => partLabels[part])
                        .join(" · ")
                    : gt`Its code is not running: ${{ problem: mod.problem }}`
                }
                value={mod.enabled}
                disabled={locked}
                onValueChange={(enabled) =>
                  void run(() => setEnabled({ environmentId, input: { id: mod.id, enabled } }))
                }
              />,
            ]
          : []),
      ])}
      {props.mods.some((mod) => mod.enabled) ? (
        <ListActionRow
          icon="xmark"
          label={gt`Turn off all`}
          disabled={locked}
          onPress={() => void run(() => setEnabled({ environmentId, input: { enabled: false } }))}
        />
      ) : null}
      {mods.map(({ mod, name }) => (
        <ListActionRow
          key={`delete-${mod.id}`}
          icon="trash"
          label={gt`Delete ${{ name }}`}
          tone="danger"
          disabled={locked}
          onPress={() =>
            Dialog.alert(gt`Delete "${{ name }}"?`, gt`This cannot be undone.`, [
              { text: gt`Cancel`, style: "cancel" },
              {
                text: gt`Delete`,
                style: "destructive",
                onPress: () => void run(() => remove({ environmentId, input: { id: mod.id } })),
              },
            ])
          }
        />
      ))}
    </SettingsSection>
  );
}
