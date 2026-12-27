import { useAtomValue } from "@effect/atom-react";
import { atomCommandFailureMessage } from "@t3tools/client-runtime/state/runtime";
import {
  pendingUiMods,
  readUiModOverride,
  NO_MOD_CODE,
  shownUiMods,
  withUiModAnswer,
} from "@t3tools/client-runtime/ui-mods";
import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type { UiMod, UiModId, UiModState } from "@t3tools/contracts/uiMod";
import { readUiModCall, type UiModAnswer } from "@t3tools/shared/uiMods";
import { useMessages } from "gt-react";
import * as Option from "effect/Option";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import { useState } from "react";

import { localEnvironmentIdAtom } from "../state/primaryEnvironment";
import { serverEnvironment } from "../state/server";
import { useAtomCommand } from "../state/use-atom-command";

// Read once: routing drops the parameter, and the choice holds until the page loads again.
const override = readUiModOverride(typeof window === "undefined" ? "" : window.location.search);

/** Whether this page load shows the mods as they run. With `?ui-mods=` it shows chosen pages only. */
export const RUNS_UI_MODS = override === "saved";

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
  const callMod = useAtomCommand(serverEnvironment.callUiMod, { reportFailure: false });
  const m = useMessages();
  /** Handles a page's message if it is a call. */
  const handleMessage = (message: unknown) => {
    const asked = readUiModCall(message);
    if (asked === undefined) return;
    const { id, name, data } = asked;
    const answer = (outcome: Omit<UiModAnswer, "id">) =>
      setAnswers((kept) => withUiModAnswer(kept, { id, ...outcome }));
    if (!live) return answer(NO_MOD_CODE);
    void callMod({ environmentId, input: { id: modId, name, data, threadId } }).then((result) =>
      answer(
        result._tag === "Failure"
          ? { error: atomCommandFailureMessage(result, m) }
          : { value: result.value.value },
      ),
    );
  };
  return { state, answers, handleMessage };
}
