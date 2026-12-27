import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  UiMod,
  UiModId,
  UiModReview,
  UiModRevision,
  UiModVersion,
  UiModView,
} from "@t3tools/contracts/uiMod";
import type { UiModThreadContext } from "@t3tools/shared/uiMods";

import type { EnvironmentThreadShell } from "./state/models.ts";
import { resolveThreadListStatus } from "./state/threadStatus.ts";

/**
 * Which mods one page load shows: the saved choice, none, or exactly these. An entry can name one
 * version, `<id>@<revision>`, which is how the audit pictures an edit nobody approved yet.
 */
export type UiModOverride = "saved" | ReadonlyMap<UiModId, UiModRevision | null>;

/** Reads `?ui-mods=off` or `?ui-mods=<id>,<id>@<revision>` from a web address. */
export function readUiModOverride(search: string): UiModOverride {
  const value = new URLSearchParams(search).get("ui-mods");
  if (value === null) return "saved";
  return new Map(
    value === "off"
      ? []
      : value
          .split(",")
          .filter(Boolean)
          .map((entry) => {
            const [id = "", revision] = entry.split("@");
            return [id, revision ?? null];
          }),
  );
}

/** One version of a mod, as something shows it. */
export type ShownUiMod = UiModView & { readonly id: UiModId };

const NO_MODS: ReadonlyArray<ShownUiMod> = [];

export function shownUiMods(
  mods: ReadonlyArray<UiMod> | undefined,
  override: UiModOverride = "saved",
): ReadonlyArray<ShownUiMod> {
  const shown = mods?.flatMap(({ id, enabled, approved, pending }) => {
    if (override === "saved") return enabled && approved ? [{ ...approved, id }] : [];
    if (!override.has(id)) return [];
    const revision = override.get(id);
    const version =
      revision === null
        ? approved
        : [approved, pending?.version].find((candidate) => candidate?.revision === revision);
    return version ? [{ ...version, id }] : [];
  });
  return shown?.length ? shown : NO_MODS;
}

/** What to call a mod, and what its newest version holds. */
export const newestUiModVersion = ({ approved, pending }: UiMod) => pending?.version ?? approved;

/** The edits a thread's agent made that wait for the user. */
export function pendingUiMods(
  mods: ReadonlyArray<UiMod> | undefined,
  threadId: ThreadId,
): ReadonlyArray<UiMod> {
  return mods?.filter(({ pending }) => pending?.threadId === threadId) ?? [];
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
  mods: ReadonlyArray<ShownUiMod>,
  area: "conversation" | "sidebar",
): (NonNullable<UiModView["background"]> & Pick<ShownUiMod, "id" | "revision">) | null {
  const mod = mods.findLast(
    ({ background }) => background?.area === area || background?.area === "app",
  );
  return mod?.background ? { ...mod.background, id: mod.id, revision: mod.revision } : null;
}

export type UiModPart = "panel" | "strip" | "styles" | "background";

export function uiModParts(mod: UiModView): ReadonlyArray<UiModPart> {
  return [
    ...(mod.panel ? (["panel"] as const) : []),
    ...(mod.strip ? (["strip"] as const) : []),
    ...(mod.hasCss ? (["styles"] as const) : []),
    ...(mod.background ? (["background"] as const) : []),
  ];
}

/** One file's worth of what an edit changes, for a person to compare. */
export interface UiModSource {
  readonly name: "details.json" | "styles.css" | "panel.html" | "strip.html";
  readonly before: string;
  readonly after: string;
}

const detailsOf = (version: UiModVersion | null | undefined) =>
  version
    ? JSON.stringify(
        {
          name: version.name,
          description: version.description,
          background: version.background,
          panel: version.panel && { title: version.panel.title },
          strip: version.strip && { height: version.strip.height },
        },
        null,
        2,
      )
    : "";

/** Everything a waiting edit changes, whole and unformatted, so nothing in it goes unseen. */
export function uiModSources({ approved, pending }: UiModReview): ReadonlyArray<UiModSource> {
  const next = pending?.version;
  if (!next) return [];
  const sources: ReadonlyArray<UiModSource> = [
    { name: "details.json", before: detailsOf(approved), after: detailsOf(next) },
    { name: "styles.css", before: approved?.css ?? "", after: next.css ?? "" },
    { name: "panel.html", before: approved?.panel?.html ?? "", after: next.panel?.html ?? "" },
    { name: "strip.html", before: approved?.strip?.html ?? "", after: next.strip?.html ?? "" },
  ];
  return sources.filter(({ before, after }) => before !== after);
}
