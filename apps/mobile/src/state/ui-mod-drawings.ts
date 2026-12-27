import { useAtomValue } from "@effect/atom-react";
import {
  makeUiModDrawingAtoms,
  runsUiModCode,
  uiModDrawVersion,
  type UiModRow,
} from "@t3tools/client-runtime/ui-mod-drawings";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { UiModDrawing, UiModPlace, UiModSignal } from "@t3tools/contracts/uiMod";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import { useEffect, useEffectEvent, useState } from "react";

import { appAtomRegistry } from "./atom-registry";
import { serverEnvironment } from "./server";

const drawings = makeUiModDrawingAtoms(async (environmentId, input) => {
  const result = await runAtomCommand(appAtomRegistry, serverEnvironment.drawUiMods, {
    environmentId,
    input,
  });
  return result._tag === "Success" ? result.value : null;
});

const redrawUiMods = (environmentId: EnvironmentId) =>
  appAtomRegistry.update(drawings.redraws(environmentId), (count) => count + 1);

/** What mods draw in a row, or null while T3 Code's own drawing is what to show. */
export function useUiModDrawing(
  threadRef: ScopedThreadRef | null,
  row: UiModRow | null,
): UiModDrawing | null {
  const redraws = useAtomValue(drawings.redrawsOf(threadRef));
  const version = useAtomValue(
    serverEnvironment.configValueAtom(threadRef?.environmentId ?? null),
    (config) => (row === null ? null : uiModDrawVersion(config?.uiMods, row.place, redraws)),
  );
  const drawing = useAtomValue(drawings.drawingOf(threadRef, row, version));
  // The old drawing stays until the new one is here, so a row does not flicker.
  const [last, setLast] = useState<UiModDrawing | null>(null);
  if (drawing !== undefined && drawing !== last) setLast(drawing);
  return drawing === undefined ? last : drawing;
}

/** Whether a mod may draw at a place, so rows there can have any height. */
export const useUiModsDraw = (environmentId: EnvironmentId, place: UiModPlace): boolean =>
  useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => uiModDrawVersion(config?.uiMods, place, 0) !== null,
  );

/** Calls `handle` for each thing mods do on the user's screens, while the caller is on screen. */
export function useUiModSignals(
  environmentId: EnvironmentId,
  handle: (signal: Exclude<UiModSignal, { type: "redraw" }>) => void,
) {
  const hasCode = useAtomValue(serverEnvironment.configValueAtom(environmentId), (config) =>
    runsUiModCode(config?.uiMods),
  );
  const onSignal = useEffectEvent((signal: UiModSignal) => {
    if (signal.type === "redraw") redrawUiMods(environmentId);
    else handle(signal);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- holds a subscription to what mods do
  useEffect(() => {
    if (!hasCode) return;
    // Subscribed to directly: a component would only see the last of several at once.
    let last: UiModSignal | undefined;
    return appAtomRegistry.subscribe(
      serverEnvironment.uiModSignalsLive({ environmentId, input: {} }),
      (result) => {
        const signal = Option.getOrUndefined(AsyncResult.value(result));
        if (signal === undefined || signal === last) return;
        last = signal;
        onSignal(signal);
      },
    );
  }, [environmentId, hasCode]);
}
