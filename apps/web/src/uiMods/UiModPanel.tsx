import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { T } from "gt-react";

import type { UiModSurface } from "../rightPanelStore";
import { useShownUiMods } from "./uiModState";
import { UiModPageFrame } from "./UiModPageFrame";

/** A mod's panel, in its right panel tab. */
export function UiModPanel(props: {
  readonly surface: UiModSurface;
  readonly environmentId: EnvironmentId;
  readonly threadRef: ScopedThreadRef;
  readonly onInsertText: (text: string) => void;
}) {
  const mod = useShownUiMods(props.environmentId).find(({ id }) => id === props.surface.modId);
  if (!mod?.panel) {
    return (
      <p className="flex min-h-0 flex-1 items-center justify-center p-4 text-center text-muted-foreground text-sm">
        <T>This mod is off or was deleted.</T>
      </p>
    );
  }
  return (
    <div className="min-h-0 flex-1" data-ui-mod-panel={mod.id}>
      <UiModPageFrame
        key={mod.panel.page}
        revision={mod.revision}
        environmentId={props.environmentId}
        threadRef={props.threadRef}
        modId={mod.id}
        page="panel"
        title={mod.panel.title}
        hasCode={mod.hasCode}
        onInsertText={props.onInsertText}
      />
    </div>
  );
}
