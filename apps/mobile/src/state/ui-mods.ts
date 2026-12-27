import { useAtomValue } from "@effect/atom-react";
import { shownUiMods } from "@t3tools/client-runtime/ui-mods";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { UiMod } from "@t3tools/contracts/uiMod";
import * as Atom from "effect/reactivity/Atom";

import { serverEnvironment } from "./server";

const shownUiModsAtom = Atom.family((environmentId: EnvironmentId | null) =>
  Atom.make((get) =>
    shownUiMods(get(serverEnvironment.configValueAtom(environmentId))?.uiMods),
  ).pipe(Atom.withLabel(`mobile-ui-mods:shown:${environmentId}`)),
);

/** The mods that are on in a thread's environment. */
export function useShownUiMods(environmentId: EnvironmentId | null) {
  return useAtomValue(shownUiModsAtom(environmentId));
}

const NO_MODS: ReadonlyArray<UiMod> = [];

/** Every mod of an environment, with the edits that wait for the user. */
export function useUiMods(environmentId: EnvironmentId | null): ReadonlyArray<UiMod> {
  return useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.uiMods ?? NO_MODS,
  );
}
