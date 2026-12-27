import { useAtomValue } from "@effect/atom-react";
import { shownUiMods } from "@t3tools/client-runtime/ui-mods";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as Atom from "effect/reactivity/Atom";

import { serverEnvironment } from "./server.ts";

const shownUiModsAtom = Atom.family((environmentId: EnvironmentId) =>
  Atom.make((get) =>
    shownUiMods(get(serverEnvironment.configValueAtom(environmentId))?.uiMods),
  ).pipe(Atom.withLabel(`nitro-ui-mods:shown:${environmentId}`)),
);

/** The mods that are on in a thread's environment. */
export function useShownUiMods(environmentId: EnvironmentId) {
  return useAtomValue(shownUiModsAtom(environmentId));
}
