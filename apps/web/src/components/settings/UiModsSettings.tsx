import { newestUiModVersion, uiModParts, type UiModPart } from "@t3tools/client-runtime/ui-mods";
import { AuthSettingsWriteScope } from "@t3tools/contracts/auth";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { UiMod } from "@t3tools/contracts/uiMod";
import { textDirection } from "@t3tools/shared/textDirection";
import { T, Var, useGT } from "gt-react";
import { Trash2Icon } from "lucide-react";

import { requestConfirmDialog } from "../../confirmDialog";
import { useEnvironments } from "../../state/environments";
import { useEnvironmentScope } from "../../state/session";
import { UiModReviewButton } from "../../uiMods/UiModReviewDialog";
import { useUiModCommands } from "../../uiMods/useUiModCommands";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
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
          description={gt`Changes that agents make to T3 Code. You approve each edit.`}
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
      description={gt`Changes that agents make to T3 Code. You approve each edit.`}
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
  const version = newestUiModVersion(mod);
  const name = version?.name ?? mod.id;
  const partLabels: Record<UiModPart, string> = {
    panel: gt`Panel`,
    strip: gt`Strip`,
    styles: gt`Styles`,
    background: gt`Background`,
    code: gt`Code`,
  };
  const confirmRemove = async () => {
    const message = `${gt`Delete "${{ name }}"?`}\n${gt`This cannot be undone.`}`;
    const confirmed =
      (await requestConfirmDialog(message, { variant: "destructive" })) ?? window.confirm(message);
    if (confirmed) await remove(mod.id);
  };
  return (
    <SettingsRow
      title={
        <span className="flex items-center gap-2">
          <span dir={textDirection(name)}>{name}</span>
          {mod.pending ? (
            <Badge variant="warning">
              <T>Needs approval</T>
            </Badge>
          ) : null}
        </span>
      }
      description={version?.description ? <span dir="auto">{version.description}</span> : undefined}
      status={
        <>
          {version
            ? uiModParts(version)
                .map((part) => partLabels[part])
                .join(" · ")
            : null}
          {mod.problem === undefined ? null : (
            <span role="alert" className="block break-words text-destructive-foreground">
              {version ? (
                <T>
                  Its code is not running: <Var>{mod.problem}</Var>
                </T>
              ) : (
                mod.problem
              )}
            </span>
          )}
        </>
      }
      control={
        <div className="flex items-center gap-2">
          {mod.pending ? <UiModReviewButton environmentId={props.environmentId} mod={mod} /> : null}
          <Button
            size="icon-xs"
            variant="ghost-muted"
            aria-label={gt`Delete ${{ name }}`}
            disabled={!props.canWrite || busy}
            onClick={() => void confirmRemove()}
          >
            <Trash2Icon />
          </Button>
          {mod.approved ? (
            <Switch
              checked={mod.enabled}
              disabled={!props.canWrite || busy}
              onCheckedChange={(checked) => void setEnabled(checked, mod.id)}
              aria-label={name}
            />
          ) : null}
        </div>
      }
    />
  );
}
