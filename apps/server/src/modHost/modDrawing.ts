import { type UiModId, UiModDrawing, type UiModPlace } from "@t3tools/contracts/uiMod";
import * as Cause from "effect/Cause";
import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";

const decode = Schema.decodeUnknownExit(UiModDrawing);
const MAX_NODES = 300;
const MAX_CHARS = 1_000_000;

/** Every place, for a hook that names none. */
export const PLACES: ReadonlyArray<UiModPlace> = ["tool", "message", "header", "menu"];

const nodesOf = (drawing: UiModDrawing): ReadonlyArray<UiModDrawing> =>
  drawing.type === "box" ? [drawing, ...drawing.children.flatMap(nodesOf)] : [drawing];

const keyOf = (node: UiModDrawing) => JSON.stringify(node);

/**
 * What a mod's hook drew, with its name on its buttons, or null when it drew nothing. A button that
 * came from a mod below keeps that mod's name, and a mod cannot put another's on one of its own.
 */
export function ownDrawing(
  value: unknown,
  mod: UiModId,
  below: UiModDrawing | null,
): UiModDrawing | null {
  if (value === undefined || value === null) return null;
  const decoded = decode(value);
  if (Exit.isFailure(decoded)) {
    throw new Error(`This is not a drawing: ${Cause.pretty(decoded.cause).slice(0, 500)}`);
  }
  if (nodesOf(decoded.value).length > MAX_NODES) {
    throw new Error(`A drawing may hold at most ${MAX_NODES} elements.`);
  }
  if (JSON.stringify(decoded.value).length > MAX_CHARS) {
    throw new Error("A drawing may hold at most 1 MB, pictures included.");
  }
  const passedOn = new Set(below === null ? [] : nodesOf(below).map(keyOf));
  const own = (node: UiModDrawing): UiModDrawing => {
    if (node.type === "box") return { ...node, children: node.children.map(own) };
    return node.type === "button" && !passedOn.has(keyOf(node)) ? { ...node, mod } : node;
  };
  return own(decoded.value);
}
