import type { UiMod, UiModId } from "@t3tools/contracts/uiMod";
import type { UiModThreadContext } from "@t3tools/shared/uiMods";

import type { EnvironmentThreadShell } from "./state/models.ts";
import { resolveThreadListStatus } from "./state/threadStatus.ts";

/** Which mods one page load shows: the saved choice, none, or exactly these. */
export type UiModOverride = "saved" | ReadonlySet<UiModId>;

/** Reads `?ui-mods=off` or `?ui-mods=<id>,<id>` from a web address. */
export function readUiModOverride(search: string): UiModOverride {
  const value = new URLSearchParams(search).get("ui-mods");
  if (value === null) return "saved";
  return new Set(value === "off" ? [] : value.split(",").filter(Boolean));
}

const NO_MODS: ReadonlyArray<UiMod> = [];

export function shownUiMods(
  mods: ReadonlyArray<UiMod> | undefined,
  override: UiModOverride = "saved",
): ReadonlyArray<UiMod> {
  const shown = mods?.filter(({ id, enabled }) =>
    override === "saved" ? enabled : override.has(id),
  );
  return shown?.length ? shown : NO_MODS;
}

/** What a mod's page is told about the thread it is beside. */
export function uiModThreadContext(
  thread: EnvironmentThreadShell,
  project: string | null,
): UiModThreadContext {
  return {
    title: thread.title,
    project,
    branch: thread.branch,
    status: resolveThreadListStatus(thread),
  };
}

/** The image behind an area on a phone, where `app` covers both the thread and the thread list. */
export function uiModBackgroundFor(
  mods: ReadonlyArray<UiMod>,
  area: "conversation" | "sidebar",
): (NonNullable<UiMod["background"]> & { readonly modId: UiModId }) | null {
  const mod = mods.findLast(
    ({ background }) => background?.area === area || background?.area === "app",
  );
  return mod?.background ? { ...mod.background, modId: mod.id } : null;
}

export type UiModPart = "panel" | "strip" | "styles" | "background";

export function uiModParts(mod: UiMod): ReadonlyArray<UiModPart> {
  return [
    ...(mod.panel ? (["panel"] as const) : []),
    ...(mod.strip ? (["strip"] as const) : []),
    ...(mod.hasCss ? (["styles"] as const) : []),
    ...(mod.background ? (["background"] as const) : []),
  ];
}
