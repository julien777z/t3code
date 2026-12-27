import {
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
} from "@t3tools/client-runtime/state/runtime";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { UiMod } from "@t3tools/contracts/uiMod";
import { textDirection } from "@t3tools/shared/textDirection";
import { getMessages, T, useGT } from "gt-react";
import { Trash2Icon } from "lucide-react";
import { useState } from "react";

import { requestConfirmDialog } from "../../confirmDialog";
import { useEnvironments } from "../../state/environments";
import { serverEnvironment } from "../../state/server";
import { useEnvironmentScope } from "../../state/session";
import { useAtomCommand } from "../../state/use-atom-command";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { stackedThreadToast, toastManager } from "../ui/toast";
import { SettingsPageContainer, SettingsRow, SettingsSection } from "./settingsLayout";

export function UiModsSettings() {
  const gt = useGT();
  const { environments } = useEnvironments();
  const sections = environments.flatMap(({ environmentId, label, serverConfig }) =>
    serverConfig?.uiMods === undefined ? [] : [{ environmentId, label, mods: serverConfig.uiMods }],
  );
  return (
    <SettingsPageContainer>
      {sections.length === 0 ? (
        <SettingsSection
          id="ui-mods"
          title={gt`Mods`}
          description={gt`Panels, strips, styles and backgrounds that agents add to T3 Code.`}
        >
          <SettingsRow
            title={gt`No mods available`}
            description={gt`Connect to an environment that supports mods.`}
          />
        </SettingsSection>
      ) : (
        sections.map((section, index) => (
          <UiModsSection
            key={section.environmentId}
            {...section}
            id={index === 0 ? "ui-mods" : undefined}
            title={sections.length === 1 ? gt`Mods` : section.label}
          />
        ))
      )}
    </SettingsPageContainer>
  );
}

function useUiModCommands(environmentId: EnvironmentId) {
  const gt = useGT();
  const [busy, setBusy] = useState(false);
  const setEnabled = useAtomCommand(serverEnvironment.setUiModEnabled, { reportFailure: false });
  const remove = useAtomCommand(serverEnvironment.deleteUiMod, { reportFailure: false });
  const run = async (
    command: () => ReturnType<typeof setEnabled> | ReturnType<typeof remove>,
  ): Promise<void> => {
    setBusy(true);
    const result = await command();
    setBusy(false);
    if (result._tag !== "Failure" || isAtomCommandInterrupted(result)) return;
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: gt`Could not update mods`,
        description: atomCommandFailureMessage(result, await getMessages()),
      }),
    );
  };
  return {
    busy,
    setEnabled: (enabled: boolean, id?: string) =>
      run(() => setEnabled({ environmentId, input: { enabled, ...(id ? { id } : {}) } })),
    remove: (id: string) => run(() => remove({ environmentId, input: { id } })),
  };
}

function UiModsSection(props: {
  readonly id: string | undefined;
  readonly title: string;
  readonly environmentId: EnvironmentId;
  readonly mods: ReadonlyArray<UiMod>;
}) {
  const gt = useGT();
  const canWrite = useEnvironmentScope(props.environmentId, AuthSettingsWriteScope);
  const { busy, setEnabled } = useUiModCommands(props.environmentId);
  return (
    <SettingsSection
      {...(props.id ? { id: props.id } : {})}
      title={props.title}
      description={gt`Panels, strips, styles and backgrounds that agents add to T3 Code.`}
      headerAction={
        props.mods.some((mod) => mod.enabled) ? (
          <Button
            size="xs"
            variant="outline"
            disabled={!canWrite || busy}
            onClick={() => void setEnabled(false)}
          >
            <T>Turn off all</T>
          </Button>
        ) : undefined
      }
    >
      {props.mods.length === 0 ? (
        <SettingsRow
          title={gt`No mods yet`}
          description={gt`Ask an agent for one, such as "add a panel with my release checklist".`}
        />
      ) : (
        props.mods.map((mod) => (
          <UiModRow
            key={mod.id}
            mod={mod}
            environmentId={props.environmentId}
            canWrite={canWrite}
          />
        ))
      )}
    </SettingsSection>
  );
}

function UiModRow(props: {
  readonly mod: UiMod;
  readonly environmentId: EnvironmentId;
  readonly canWrite: boolean;
}) {
  const gt = useGT();
  const { mod } = props;
  const { busy, setEnabled, remove } = useUiModCommands(props.environmentId);
  const parts = [
    mod.panel ? gt`Panel` : null,
    mod.strip ? gt`Strip` : null,
    mod.hasCss ? gt`Styles` : null,
    mod.background ? gt`Background` : null,
  ].filter((part) => part !== null);
  const confirmRemove = async () => {
    const message = `${gt`Delete "${{ name: mod.name }}"?`}\n${gt`This cannot be undone.`}`;
    const confirmed =
      (await requestConfirmDialog(message, { variant: "destructive" })) ?? window.confirm(message);
    if (confirmed) await remove(mod.id);
  };
  return (
    <SettingsRow
      title={<span dir={textDirection(mod.name)}>{mod.name}</span>}
      description={mod.description ? <span dir="auto">{mod.description}</span> : undefined}
      status={parts.join(" · ")}
      control={
        <div className="flex items-center gap-2">
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label={gt`Delete ${{ name: mod.name }}`}
            disabled={!props.canWrite || busy}
            onClick={() => void confirmRemove()}
          >
            <Trash2Icon />
          </Button>
          <Switch
            checked={mod.enabled}
            disabled={!props.canWrite || busy}
            onCheckedChange={(checked) => void setEnabled(checked, mod.id)}
            aria-label={mod.name}
          />
        </div>
      }
    />
  );
}
