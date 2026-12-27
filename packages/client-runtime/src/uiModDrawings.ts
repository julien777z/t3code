import type {
  EnvironmentId,
  MessageId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import type {
  UiMod,
  UiModDrawInput,
  UiModDrawing,
  UiModDrawResult,
  UiModPlace,
} from "@t3tools/contracts/uiMod";
import * as Atom from "effect/reactivity/Atom";

/** One place in a thread that mods may draw. */
export type UiModRow =
  | { readonly place: "tool"; readonly itemId: TurnItemId }
  | { readonly place: "message"; readonly messageId: MessageId }
  /** With what its mods are told, so a new title or branch is drawn. */
  | { readonly place: "header"; readonly title: string; readonly branch: string | null };

/** What a right-click menu shows of a drawing: its buttons and links, in order. */
export const uiModMenuItems = (
  drawing: UiModDrawing,
): ReadonlyArray<Extract<UiModDrawing, { type: "button" | "link" }>> =>
  drawing.type === "box"
    ? drawing.children.flatMap(uiModMenuItems)
    : drawing.type === "button" || drawing.type === "link"
      ? [drawing]
      : [];

/** Rows that come on the screen together are asked for together. */
const BATCH_MS = 20;
const MAX_ROWS = 50;
const MAX_KEPT = 1_000;
const FIRST_RETRY_MS = 2_000;
const MAX_RETRY_MS = 30_000;

/**
 * The mods that draw at a place, as text that changes when what they draw may. Null when none does,
 * and then nothing is asked for that place.
 */
export function uiModDrawVersion(
  mods: ReadonlyArray<UiMod> | undefined,
  place: UiModPlace,
  redraws: number,
): string | null {
  const drawn = (mods ?? []).flatMap(({ id, approved, draws }) =>
    approved && draws?.includes(place) ? [`${id}@${approved.revision}`] : [],
  );
  return drawn.length === 0 ? null : `${redraws}:${drawn.join()}`;
}

/** Whether any mod that is on has code, which alone can do something on a screen. */
export const runsUiModCode = (mods: ReadonlyArray<UiMod> | undefined): boolean =>
  mods?.some(({ enabled, approved }) => enabled && approved?.hasCode === true) === true;

const askedRow = (row: UiModRow): UiModDrawInput["rows"][number] =>
  row.place === "header" ? { place: "header" } : row;

/**
 * Asks the server for drawings in batches, and keeps the newest answers. Undefined when it could
 * not be asked, which is not kept.
 */
export function makeUiModDrawer(
  ask: (environmentId: EnvironmentId, input: UiModDrawInput) => Promise<UiModDrawResult | null>,
) {
  const kept = new Map<string, Promise<UiModDrawing | null | undefined>>();
  const waiting = new Map<
    string,
    {
      readonly environmentId: EnvironmentId;
      readonly threadId: ThreadId;
      readonly rows: Array<{
        readonly row: UiModRow;
        readonly settle: (drawing: UiModDrawing | null | undefined) => void;
      }>;
    }
  >();

  const send = async (thread: string) => {
    const batch = waiting.get(thread);
    waiting.delete(thread);
    if (batch === undefined) return;
    const { environmentId, threadId, rows } = batch;
    const result = await ask(environmentId, {
      threadId,
      rows: rows.map(({ row }) => askedRow(row)),
    }).catch(() => null);
    rows.forEach(({ settle }, index) =>
      settle(result === null ? undefined : (result.drawings[index] ?? null)),
    );
  };

  return (
    environmentId: EnvironmentId,
    threadId: ThreadId,
    row: UiModRow,
    version: string,
  ): Promise<UiModDrawing | null | undefined> => {
    const thread = `${environmentId}\n${threadId}`;
    const key = `${thread}\n${JSON.stringify(row)}\n${version}`;
    const found = kept.get(key);
    if (found !== undefined) return found;
    const { promise, resolve } = Promise.withResolvers<UiModDrawing | null | undefined>();
    kept.set(key, promise);
    void promise.then((drawn) => drawn === undefined && kept.delete(key));
    if (kept.size > MAX_KEPT) kept.delete(kept.keys().next().value!);
    const batch = waiting.get(thread) ?? { environmentId, threadId, rows: [] };
    batch.rows.push({ row, settle: resolve });
    if (batch.rows.length === 1) {
      waiting.set(thread, batch);
      // oxlint-disable-next-line effecttsgo/global-timers -- plain promises, used outside Effect
      setTimeout(() => void send(thread), BATCH_MS);
    } else if (batch.rows.length === MAX_ROWS) void send(thread);
    return promise;
  };
}

interface Asked {
  readonly threadRef: ScopedThreadRef;
  readonly row: UiModRow;
  readonly version: string;
}

/** What a client's rows read: how often mods asked to be drawn again, and what they drew. */
export function makeUiModDrawingAtoms(ask: Parameters<typeof makeUiModDrawer>[0]) {
  const draw = makeUiModDrawer(ask);
  const none = Atom.make((): UiModDrawing | null | undefined => null);
  const noRedraws = Atom.make(0);
  const redraws = Atom.family((environmentId: EnvironmentId) =>
    Atom.make(0).pipe(Atom.keepAlive, Atom.withLabel(`ui-mods:redraws:${environmentId}`)),
  );
  // Keyed by an `Asked` as text, since each render makes a new one.
  const drawing = Atom.family((asked: string) =>
    Atom.make((get): UiModDrawing | null | undefined => {
      const { threadRef, row, version } = JSON.parse(asked) as Asked;
      let retry: ReturnType<typeof setTimeout> | undefined;
      let isOver = false;
      const attempt = async (wait: number) => {
        const drawn = await draw(threadRef.environmentId, threadRef.threadId, row, version);
        if (isOver) return;
        if (drawn !== undefined) return get.setSelf(drawn);
        // Offline, say: the row keeps its own drawing until the server answers.
        // oxlint-disable-next-line effecttsgo/global-timers -- plain promises, used outside Effect
        retry = setTimeout(() => void attempt(Math.min(wait * 2, MAX_RETRY_MS)), wait);
      };
      get.addFinalizer(() => {
        isOver = true;
        clearTimeout(retry);
      });
      void attempt(FIRST_RETRY_MS);
      return undefined;
    }).pipe(Atom.withLabel("ui-mods:drawing")),
  );
  return {
    redraws,
    redrawsOf: (threadRef: ScopedThreadRef | null) =>
      threadRef === null ? noRedraws : redraws(threadRef.environmentId),
    /** Null for T3 Code's own drawing, undefined until the server has answered. */
    drawingOf: (threadRef: ScopedThreadRef | null, row: UiModRow | null, version: string | null) =>
      threadRef === null || row === null || version === null
        ? none
        : drawing(JSON.stringify({ threadRef, row, version } satisfies Asked)),
  };
}

/** Whether the built-in drawing is anywhere in what mods drew. Without it, a client offers it. */
export const keepsOriginal = (drawing: UiModDrawing): boolean =>
  drawing.type === "original" || (drawing.type === "box" && drawing.children.some(keepsOriginal));
