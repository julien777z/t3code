import type { UiModDecideInput, UiModId, UiModRevision } from "@t3tools/contracts/uiMod";
import { writeFileStringAtomically } from "@t3tools/shared/atomicWrite";
import * as Effect from "effect/Effect";

import {
  encodeApprovals,
  NOT_SAVED,
  readApprovals,
  type UiModPaths,
  type UiModService,
  uiModFailure,
  versionRevision,
} from "./uiMods.ts";

const recordApproval = (paths: UiModPaths, id: UiModId, revision: UiModRevision) =>
  readApprovals(paths.uiModApprovalsPath).pipe(
    Effect.flatMap((approvals) => encodeApprovals({ ...approvals, [id]: revision })),
    Effect.flatMap((contents) =>
      writeFileStringAtomically({ filePath: paths.uiModApprovalsPath, contents }),
    ),
    Effect.mapError((cause) => uiModFailure(id, NOT_SAVED, cause)),
  );

/**
 * Records a person's answer to an agent's edit. Only the client RPC that a person's session calls
 * may import this (t3code/no-layout-command-approval-writes): nothing an agent can reach approves.
 */
export const decideUiMod = Effect.fn("UiModApprovalWrites.decide")(function* (
  mods: UiModService["Service"],
  { id, revision, decision }: UiModDecideInput,
) {
  yield* mods.change(({ internals: store }) =>
    store.locked(
      id,
      Effect.gen(function* () {
        const mod = yield* store.find(id);
        const { pending } = mod;
        if (pending?.revision !== revision) {
          return yield* uiModFailure(id, "This changed since you opened it. Review it again.");
        }
        if (decision === "decline") {
          // Nothing approved is left of a mod nobody ever agreed to.
          return yield* mod.approved === null
            ? store.erase(id)
            : store.write({ ...mod, pending: null });
        }
        if (pending.kind === "delete") return yield* store.erase(id);
        if (pending.version === null) {
          return yield* store.write({ ...mod, enabled: pending.kind === "on", pending: null });
        }
        yield* store.checkCss(id, pending.version, yield* store.read);
        // The record first. A crash before the approval leaves content that is not approved.
        yield* store.write({ id, enabled: true, approved: pending.version, pending: null });
        yield* recordApproval(store.paths, id, versionRevision(pending.version));
      }),
    ),
  );
});
