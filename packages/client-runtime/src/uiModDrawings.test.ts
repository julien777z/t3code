import { EnvironmentId, ThreadId, TurnItemId } from "@t3tools/contracts/baseSchemas";
import type { UiMod, UiModDrawInput, UiModDrawing } from "@t3tools/contracts/uiMod";
import { describe, expect, it } from "vite-plus/test";

import { keepsOriginal, makeUiModDrawer, uiModDrawVersion } from "./uiModDrawings.ts";

const GARDEN = EnvironmentId.make("garden");
const THREAD = ThreadId.make("thread-beds");
const row = (id: string) => ({ place: "tool" as const, itemId: TurnItemId.make(id) });
const text = (value: string): UiModDrawing => ({ type: "text", text: value });

describe("makeUiModDrawer", () => {
  it("asks for the rows of one moment together, and once for each version", async () => {
    const asked: Array<UiModDrawInput> = [];
    const draw = makeUiModDrawer(async (_environmentId, input) => {
      asked.push(input);
      return { drawings: input.rows.map((_, index) => (index === 0 ? null : text("Dry"))) };
    });
    const first = [draw(GARDEN, THREAD, row("a"), "1"), draw(GARDEN, THREAD, row("b"), "1")];
    expect(await Promise.all(first)).toEqual([null, text("Dry")]);
    await draw(GARDEN, THREAD, row("b"), "1");
    expect(asked.map(({ rows }) => rows.length)).toEqual([2]);
    await draw(GARDEN, THREAD, row("b"), "2");
    expect(asked).toHaveLength(2);
  });

  it("asks again for what the server could not be asked", async () => {
    let isOnline = false;
    const draw = makeUiModDrawer(async () => {
      if (!isOnline) throw new Error("offline");
      return { drawings: [text("Dry")] };
    });
    expect(await draw(GARDEN, THREAD, row("a"), "1")).toBeUndefined();
    isOnline = true;
    expect(await draw(GARDEN, THREAD, row("a"), "1")).toEqual(text("Dry"));
  });

  it("draws the header again when the title or branch it shows changes", async () => {
    const asked: Array<UiModDrawInput> = [];
    const draw = makeUiModDrawer(async (_environmentId, input) => {
      asked.push(input);
      return { drawings: [null] };
    });
    const header = (branch: string) => ({ place: "header" as const, title: "Beds", branch });
    await draw(GARDEN, THREAD, header("dry"), "1");
    await draw(GARDEN, THREAD, header("wet"), "1");
    expect(asked.map(({ rows }) => rows)).toEqual([[{ place: "header" }], [{ place: "header" }]]);
  });
});

it("asks nothing for places no running mod draws", () => {
  const mod = {
    id: "beds",
    enabled: true,
    draws: ["tool"],
    approved: { revision: "a1" },
    pending: null,
  } as unknown as UiMod;
  expect(uiModDrawVersion([mod], "tool", 3)).toBe("3:beds@a1");
  expect(uiModDrawVersion([mod], "message", 3)).toBeNull();
  expect(uiModDrawVersion(undefined, "tool", 0)).toBeNull();
});

it("knows whether the built-in drawing is still shown", () => {
  const box = (...children: ReadonlyArray<UiModDrawing>): UiModDrawing => ({
    type: "box",
    children,
  });
  expect(keepsOriginal(box(text("Dry"), box({ type: "original" })))).toBe(true);
  expect(keepsOriginal(box(text("Dry")))).toBe(false);
});
