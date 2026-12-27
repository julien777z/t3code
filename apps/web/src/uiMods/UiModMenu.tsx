import { useAtomValue } from "@effect/atom-react";
import { uiModDrawVersion, uiModMenuItems } from "@t3tools/client-runtime/ui-mod-drawings";
import { MessageId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { ContextMenuItem } from "@t3tools/contracts/ipc";
import { useGT } from "gt-react";
import { useEffect, useEffectEvent } from "react";

import { writeTextToClipboard } from "../hooks/useCopyToClipboard";
import { ensureLocalApi } from "../localApi";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";
import { RUNS_UI_MODS } from "./uiModState";

/** A menu that opens later than this feels broken, so it opens without the mods' rows. */
const WAIT_MS = 600;
const MAX_SELECTION = 10_000;
/** Things with a menu of their own, or the browser's. */
const OWN_MENU = "a, button, input, textarea, img, video, canvas, iframe, [contenteditable=true]";

/**
 * The right-click menu of a thread, while some mod adds to it. The browser's own cannot be added
 * to, so this one takes its place and copies what is selected.
 */
export function UiModMenu(props: {
  readonly threadRef: ScopedThreadRef | null;
  readonly viewport: HTMLElement | null;
}) {
  const gt = useGT();
  const { threadRef, viewport } = props;
  const isWanted = useAtomValue(
    serverEnvironment.configValueAtom(threadRef?.environmentId ?? null),
    (config) => RUNS_UI_MODS && uiModDrawVersion(config?.uiMods, "menu", 0) !== null,
  );
  const draw = useAtomCommand(serverEnvironment.drawUiMods, { reportFailure: false });
  const callMod = useAtomCommand(serverEnvironment.callUiMod, { reportFailure: true });

  const open = async (event: MouseEvent, target: Element) => {
    if (threadRef === null) return;
    const { environmentId, threadId } = threadRef;
    const messageId = target.closest<HTMLElement>("[data-message-id]")?.dataset["messageId"];
    const itemId = target.closest<HTMLElement>("[data-item-id]")?.dataset["itemId"];
    const selection = window.getSelection()?.toString() ?? "";
    const asked = draw({
      environmentId,
      input: {
        threadId,
        rows: [
          {
            place: "menu",
            ...(messageId === undefined ? {} : { messageId: MessageId.make(messageId) }),
            ...(itemId === undefined ? {} : { itemId: TurnItemId.make(itemId) }),
            ...(selection === "" ? {} : { selection: selection.slice(0, MAX_SELECTION) }),
          },
        ],
      },
    });
    const result = await Promise.race([
      asked,
      new Promise<null>((resolve) => setTimeout(() => resolve(null), WAIT_MS)),
    ]);
    const drawing = result?._tag === "Success" ? result.value.drawings[0] : null;
    const added = drawing ? uiModMenuItems(drawing) : [];
    const items: Array<ContextMenuItem> = [
      { id: "copy", label: gt`Copy`, icon: "copy", disabled: selection === "" },
      ...added.map((item, index) => ({
        id: String(index),
        label: item.type === "button" ? item.label : item.text,
        separatorBefore: index === 0,
      })),
    ];
    const chosen = await ensureLocalApi().contextMenu.show(items, {
      x: event.clientX,
      y: event.clientY,
    });
    if (chosen === null) return;
    if (chosen === "copy") return void (await writeTextToClipboard(selection));
    const item = added[Number(chosen)];
    if (item?.type === "link") await ensureLocalApi().shell.openExternal(item.url);
    else if (item?.mod !== undefined) {
      const { mod: id, action: name, data } = item;
      await callMod({
        environmentId,
        input: { id, name, threadId, ...(data === undefined ? {} : { data }) },
      });
    }
  };
  const onContextMenu = useEffectEvent((event: MouseEvent) => {
    // With Shift the browser's own menu is meant.
    if (event.defaultPrevented || event.shiftKey || !(event.target instanceof Element)) return;
    if (event.target.closest(OWN_MENU) !== null) return;
    event.preventDefault();
    void open(event, event.target);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens on an element another component owns
  useEffect(() => {
    if (!isWanted || viewport === null) return;
    const listener = (event: MouseEvent) => onContextMenu(event);
    viewport.addEventListener("contextmenu", listener);
    return () => viewport.removeEventListener("contextmenu", listener);
  }, [isWanted, viewport]);
  return null;
}
