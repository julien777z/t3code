import { useAtomValue } from "@effect/atom-react";
import { pendingUiMods, readUiModOverride, shownUiMods } from "@t3tools/client-runtime/ui-mods";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { UiMod } from "@t3tools/contracts/uiMod";
import * as Atom from "effect/reactivity/Atom";

import { localEnvironmentIdAtom } from "../state/primaryEnvironment";
import { serverEnvironment } from "../state/server";

// Read once: routing drops the parameter, and the choice holds until the page loads again.
const override = readUiModOverride(typeof window === "undefined" ? "" : window.location.search);

const shownUiModsAtom = Atom.family((environmentId: EnvironmentId | null) =>
  Atom.make((get) =>
    shownUiMods(get(serverEnvironment.configValueAtom(environmentId))?.uiMods, override),
  ).pipe(Atom.withLabel(`web-ui-mods:shown:${environmentId}`)),
);

/** The mod whose panel this page load opens, from `?ui-mod-panel=<id>`. */
export const LINKED_UI_MOD_PANEL =
  typeof window === "undefined"
    ? null
    : new URLSearchParams(window.location.search).get("ui-mod-panel");

/** The mods that style the app: those of the server it is served from, as with themes. */
export const styledUiModsAtom = Atom.make((get) => {
  const environmentId = get(localEnvironmentIdAtom);
  return { environmentId, mods: get(shownUiModsAtom(environmentId)) };
}).pipe(Atom.withLabel("web-ui-mods:styled"));

/** The mods a thread of this environment shows pages from. */
export function useShownUiMods(environmentId: EnvironmentId | null) {
  return useAtomValue(shownUiModsAtom(environmentId));
}

const NO_PENDING: ReadonlyArray<UiMod> = [];

/** The edits this thread's agent made that wait for the user. */
export function usePendingUiMods(threadRef: ScopedThreadRef | null): ReadonlyArray<UiMod> {
  const mods = useAtomValue(
    serverEnvironment.configValueAtom(threadRef?.environmentId ?? null),
    (config) => config?.uiMods,
  );
  const pending = threadRef === null ? NO_PENDING : pendingUiMods(mods, threadRef.threadId);
  // A page load that pictures chosen mods shows the app, not what waits.
  return override === "saved" ? pending : NO_PENDING;
}
