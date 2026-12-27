import { shownUiMods } from "@t3tools/client-runtime/ui-mods";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { UiModSignal } from "@t3tools/contracts/uiMod";

import { toastManager } from "../components/ui/toast";
import { useRightPanelStore } from "../rightPanelStore";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { useEnvironmentIdentities } from "../state/environments";
import { serverEnvironment } from "../state/server";
import { useUiModSignals } from "./uiModDrawingState";

function handle(environmentId: EnvironmentId, signal: Exclude<UiModSignal, { type: "redraw" }>) {
  switch (signal.type) {
    case "toast":
      toastManager.add({ type: signal.tone, title: signal.name, description: signal.text });
      return;
    case "sound":
      // A browser may refuse until the user has touched the page.
      return void new Audio(signal.src).play().catch(() => {});
    case "open": {
      const config = appAtomRegistry.get(serverEnvironment.configValueAtom(environmentId));
      const panel = shownUiMods(config?.uiMods).find(({ id }) => id === signal.mod)?.panel;
      if (panel === undefined) return;
      useRightPanelStore.getState().openUiMod(scopeThreadRef(environmentId, signal.threadId), {
        id: signal.mod,
        title: panel.title,
      });
    }
  }
}

function EnvironmentUiModSignals({ environmentId }: { readonly environmentId: EnvironmentId }) {
  useUiModSignals(environmentId, (signal) => handle(environmentId, signal));
  return null;
}

/** Toasts, sounds and panels that mods of any environment ask for. */
export function UiModSignals() {
  return useEnvironmentIdentities().map(({ environmentId }) => (
    <EnvironmentUiModSignals key={environmentId} environmentId={environmentId} />
  ));
}
