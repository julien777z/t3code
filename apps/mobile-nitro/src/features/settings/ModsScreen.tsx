import { useAtomValue } from "@effect/atom-react";
import {
  type AtomCommandResult,
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
  runAtomCommand,
} from "@t3tools/client-runtime/state/runtime";
import { uiModParts, type UiModPart } from "@t3tools/client-runtime/ui-mods";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { UiMod } from "@t3tools/contracts/uiMod";
import { msg } from "gt-i18n";
import { View } from "nitro-ui-renderer";

import { m as mNow, useMessages } from "../../i18n/messages.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment, useEnvironmentScope } from "../../state/server.ts";
import { GroupedSection } from "../../ui/Grouped.tsx";
import { showAlert } from "../../ui/uikit.ts";
import { ActionRow, Note, SettingsPage, TextBlock, ToggleRow } from "./controls.tsx";
import { EllipsisMenu } from "./EllipsisMenu.tsx";
import { type SettingsTarget, settingsTargetsAtom } from "./EnvironmentPicker.tsx";

const PART_LABELS: Record<UiModPart, string> = {
  panel: msg("Panel"),
  strip: msg("Strip"),
  styles: msg("Styles"),
  background: msg("Background"),
};

export function ModsScreen() {
  const m = useMessages();
  const targets = useAtomValue(settingsTargetsAtom);
  return (
    <SettingsPage>
      <Note>
        {m(
          msg(
            "Panels, strips and backgrounds that agents add to T3 Code. Styles show on web only.",
          ),
        )}
      </Note>
      {targets.map((target) => (
        <EnvironmentMods key={target.environmentId} target={target} />
      ))}
    </SettingsPage>
  );
}

async function report(pending: Promise<AtomCommandResult<unknown, unknown>>) {
  const outcome = await pending;
  if (outcome._tag === "Failure" && !isAtomCommandInterrupted(outcome)) {
    void showAlert(mNow(msg("Could not update mods")), atomCommandFailureMessage(outcome, mNow));
  }
}

function EnvironmentMods(props: { readonly target: SettingsTarget }) {
  const m = useMessages();
  const { environmentId } = props.target;
  const mods = useAtomValue(serverEnvironment.configValueAtom(environmentId))?.uiMods;
  const canWrite = useEnvironmentScope(environmentId, AuthSettingsWriteScope);
  const setEnabled = (enabled: boolean, id?: string) =>
    void report(
      runAtomCommand(appAtomRegistry, serverEnvironment.setUiModEnabled, {
        environmentId,
        input: { enabled, ...(id === undefined ? {} : { id }) },
      }),
    );
  const remove = async (mod: UiMod) => {
    const choice = await showAlert(m(msg("Delete mod?")), mod.name, [
      { title: m(msg("Cancel")), style: "cancel" },
      { title: m(msg("Delete")), style: "destructive" },
    ]);
    if (choice !== 1) return;
    void report(
      runAtomCommand(appAtomRegistry, serverEnvironment.deleteUiMod, {
        environmentId,
        input: { id: mod.id },
      }),
    );
  };
  return (
    <GroupedSection title={props.target.label}>
      {mods === undefined || mods.length === 0 ? (
        <TextBlock
          lines={[
            mods === undefined
              ? m(msg("This environment has not sent any mods."))
              : m(msg("No mods yet. Ask an agent for one.")),
          ]}
        />
      ) : (
        mods.map((mod) => (
          <View key={mod.id} layout={{ flexDirection: "row", alignItems: "center" }}>
            <View layout={{ flex: 1 }}>
              <ToggleRow
                title={mod.name}
                description={uiModParts(mod)
                  .map((part) => m(PART_LABELS[part]))
                  .join(" · ")}
                value={mod.enabled}
                disabled={!canWrite}
                onChange={(enabled) => setEnabled(enabled, mod.id)}
              />
            </View>
            <EllipsisMenu
              accessibilityTitle={m(msg`Actions for ${{ title: mod.name }}`)}
              items={[
                { id: "delete", title: m(msg("Delete")), destructive: true, disabled: !canWrite },
              ]}
              onSelect={() => void remove(mod)}
            />
          </View>
        ))
      )}
      {mods?.some((mod) => mod.enabled) ? (
        <ActionRow
          icon="xmark"
          title={m(msg("Turn off all"))}
          disabled={!canWrite}
          onPress={() => setEnabled(false)}
        />
      ) : null}
    </GroupedSection>
  );
}
