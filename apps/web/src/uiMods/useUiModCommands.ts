import {
  atomCommandFailureMessage,
  isAtomCommandInterrupted,
} from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { UiModDecideInput } from "@t3tools/contracts/uiMod";
import { getMessages, useGT } from "gt-react";
import { useState } from "react";

import { stackedThreadToast, toastManager } from "../components/ui/toast";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";

/** The user's own changes to an environment's mods. Each resolves whether it was made. */
export function useUiModCommands(environmentId: EnvironmentId) {
  const gt = useGT();
  const [busy, setBusy] = useState(false);
  const options = { reportFailure: false };
  const setEnabled = useAtomCommand(serverEnvironment.setUiModEnabled, options);
  const remove = useAtomCommand(serverEnvironment.deleteUiMod, options);
  const decide = useAtomCommand(serverEnvironment.decideUiMod, options);
  const run = async (
    command: () =>
      | ReturnType<typeof setEnabled>
      | ReturnType<typeof remove>
      | ReturnType<typeof decide>,
  ): Promise<boolean> => {
    setBusy(true);
    const result = await command();
    setBusy(false);
    if (result._tag !== "Failure") return true;
    if (!isAtomCommandInterrupted(result)) {
      toastManager.add(
        stackedThreadToast({
          type: "error",
          title: gt`Could not update mods`,
          description: atomCommandFailureMessage(result, await getMessages()),
        }),
      );
    }
    return false;
  };
  return {
    busy,
    setEnabled: (enabled: boolean, id?: string) =>
      run(() => setEnabled({ environmentId, input: { enabled, ...(id ? { id } : {}) } })),
    remove: (id: string) => run(() => remove({ environmentId, input: { id } })),
    decide: (input: UiModDecideInput) => run(() => decide({ environmentId, input })),
  };
}
