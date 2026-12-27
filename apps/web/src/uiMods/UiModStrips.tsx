import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { useEffect } from "react";

import { useRightPanelStore } from "../rightPanelStore";
import { UiModPendingNotice } from "./UiModReviewDialog";
import { LINKED_UI_MOD_PANEL, usePendingUiMods, useShownUiMods } from "./uiModState";
import { UiModPageFrame } from "./UiModPageFrame";

let linkedPanelOpened = false;

/** Above the message box: edits waiting for the user, then the strips of the mods that are on. */
export function UiModStrips(props: {
  readonly environmentId: EnvironmentId;
  readonly threadRef: ScopedThreadRef | null;
  readonly onInsertText: (text: string) => void;
}) {
  const mods = useShownUiMods(props.environmentId);
  const linked = mods.find(({ id }) => id === LINKED_UI_MOD_PANEL);
  const { threadRef } = props;
  const linkedTitle = linked?.panel?.title;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opens the panel the address names, once its mod has arrived
  useEffect(() => {
    if (linkedPanelOpened || !threadRef || !LINKED_UI_MOD_PANEL || !linkedTitle) return;
    linkedPanelOpened = true;
    useRightPanelStore
      .getState()
      .openUiMod(threadRef, { id: LINKED_UI_MOD_PANEL, title: linkedTitle });
  }, [threadRef, linkedTitle]);
  const strips = mods.flatMap(({ id, name, revision, strip, hasCode }) =>
    strip ? [{ id, name, revision, hasCode, ...strip }] : [],
  );
  const pending = usePendingUiMods(threadRef);
  if (strips.length === 0 && pending.length === 0) return null;
  return (
    // Tall strips scroll together, so they never push the message box off a short window.
    <div className="pointer-events-auto mb-2 flex max-h-[35vh] flex-col gap-2 overflow-y-auto">
      {pending.map((mod) => (
        <UiModPendingNotice key={mod.id} environmentId={props.environmentId} mod={mod} />
      ))}
      {strips.map(({ id, name, height, revision, page, hasCode }) => (
        // The conversation scrolls under it.
        <div
          key={id}
          data-ui-mod-strip={id}
          className="shrink-0 overflow-hidden rounded-xl bg-background/85 backdrop-blur-md"
          style={{ height }}
        >
          <UiModPageFrame
            key={page}
            revision={revision}
            environmentId={props.environmentId}
            threadRef={props.threadRef}
            modId={id}
            page="strip"
            title={name}
            hasCode={hasCode}
            onInsertText={props.onInsertText}
          />
        </div>
      ))}
    </div>
  );
}
