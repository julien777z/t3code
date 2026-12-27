import { useAtomValue } from "@effect/atom-react";
import { atomCommandFailureMessage, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { NO_MOD_CODE, shownUiMods, withUiModAnswer } from "@t3tools/client-runtime/ui-mods";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { UiMod, UiModId, UiModState } from "@t3tools/contracts/uiMod";
import { readUiModCall, type UiModAnswer } from "@t3tools/shared/uiMods";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { useState } from "react";

import { m as mNow } from "../i18n/messages.ts";
import { appAtomRegistry } from "./registry.ts";
import { serverEnvironment } from "./server.ts";

export const shownUiModsAtom = Atom.family((environmentId: EnvironmentId | null) =>
  Atom.make((get) =>
    shownUiMods(get(serverEnvironment.configValueAtom(environmentId))?.uiMods),
  ).pipe(Atom.withLabel(`nitro-ui-mods:shown:${environmentId}`)),
);

/** The mods that are on in a thread's environment. */
export function useShownUiMods(environmentId: EnvironmentId) {
  return useAtomValue(shownUiModsAtom(environmentId));
}

/** The environment whose mod image is behind the thread list, whose rows then have no surface. */
export const threadListImageAtom = Atom.make<EnvironmentId | null>(null).pipe(
  Atom.keepAlive,
  Atom.withLabel("nitro-ui-mods:thread-list-image"),
);

const NO_MODS: ReadonlyArray<UiMod> = [];

/** Every mod of an environment, with the edits that wait for the user. */
export function useUiMods(environmentId: EnvironmentId): ReadonlyArray<UiMod> {
  return useAtomValue(
    serverEnvironment.configValueAtom(environmentId),
    (config) => config?.uiMods ?? NO_MODS,
  );
}

const NO_STATE: UiModState = {};
type StateAtom = Atom.Atom<AsyncResult.AsyncResult<UiModState, unknown>>;
const NO_STATE_ATOM: StateAtom = Atom.make(AsyncResult.success<UiModState>(NO_STATE));

/** A page's side of its mod's code: the state it shares, and the answers to the page's calls. */
export function useUiModCode(input: {
  readonly environmentId: EnvironmentId;
  readonly modId: UiModId;
  /** Null in a review, where nothing of the mod runs. */
  readonly threadId: ThreadId | null;
  readonly hasCode: boolean;
}) {
  const { environmentId, modId, threadId } = input;
  const live = input.hasCode && threadId !== null;
  const stateAtom: StateAtom = live
    ? serverEnvironment.uiModStateLive({ environmentId, input: { id: modId } })
    : NO_STATE_ATOM;
  const state = useAtomValue(
    stateAtom,
    (result) => Option.getOrUndefined(AsyncResult.value(result)) ?? NO_STATE,
  );
  const [answers, setAnswers] = useState<ReadonlyArray<UiModAnswer>>([]);
  /** Handles a page's message if it is a call. */
  const handleMessage = (message: unknown) => {
    const asked = readUiModCall(message);
    if (asked === undefined) return;
    const { id, name, data } = asked;
    const answer = (outcome: Omit<UiModAnswer, "id">) =>
      setAnswers((kept) => withUiModAnswer(kept, { id, ...outcome }));
    if (!live) return answer(NO_MOD_CODE);
    void runAtomCommand(appAtomRegistry, serverEnvironment.callUiMod, {
      environmentId,
      input: { id: modId, name, data, threadId },
    }).then((result) =>
      answer(
        result._tag === "Failure"
          ? { error: atomCommandFailureMessage(result, mNow) }
          : { value: result.value.value },
      ),
    );
  };
  return { state, answers, handleMessage };
}
