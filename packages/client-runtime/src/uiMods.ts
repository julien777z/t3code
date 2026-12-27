import type { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type {
  UiMod,
  UiModId,
  UiModReview,
  UiModRevision,
  UiModVersion,
  UiModView,
} from "@t3tools/contracts/uiMod";
import type { UiModAnswer, UiModThreadContext } from "@t3tools/shared/uiMods";
import { structuredPatch } from "diff";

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

/** The image behind an area on a phone. `app` is behind both. */
export function uiModAreaBackground(
  mods: ReadonlyArray<ShownUiMod>,
  area: "conversation" | "sidebar",
): (NonNullable<UiModView["background"]> & Pick<ShownUiMod, "id" | "revision">) | null {
  const mod = mods.findLast(
    ({ background }) => background?.area === area || background?.area === "app",
  );
  return mod?.background ? { ...mod.background, id: mod.id, revision: mod.revision } : null;
}

/** What a page's call gets where its mod has no code, or in a review. */
// oxlint-disable-next-line t3code/no-untranslated-copy -- a script reads it, and no client shows it
export const NO_MOD_CODE = { error: "This mod has no code running." };

const KEPT_ANSWERS = 20;

/** Adds an answer for a page. It keeps a few, as a page may miss an update while it loads. */
export const withUiModAnswer = (
  answers: ReadonlyArray<UiModAnswer>,
  answer: UiModAnswer,
): ReadonlyArray<UiModAnswer> => [...answers, answer].slice(-KEPT_ANSWERS);

export type UiModPart = "panel" | "strip" | "styles" | "background" | "code";

export function uiModParts(mod: UiModView): ReadonlyArray<UiModPart> {
  return [
    ...(mod.panel ? (["panel"] as const) : []),
    ...(mod.strip ? (["strip"] as const) : []),
    ...(mod.hasCss ? (["styles"] as const) : []),
    ...(mod.background ? (["background"] as const) : []),
    ...(mod.hasCode ? (["code"] as const) : []),
  ];
}

/** One file's worth of what an edit changes, for a person to compare. */
export interface UiModSource {
  readonly name: string;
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

/** Comparing two long files that share little can take minutes. */
const COMPARE_LIMIT_MS = 300;

const isComparable = ({ name, before, after }: UiModSource) =>
  structuredPatch(name, name, before, after, "", "", { timeout: COMPARE_LIMIT_MS }) !== undefined;

/** Everything a waiting edit changes, whole and unformatted, so nothing in it goes unseen. */
export function uiModSources({ approved, pending }: UiModReview): ReadonlyArray<UiModSource> {
  const next = pending?.version;
  if (!next) return [];
  const sources: ReadonlyArray<UiModSource> = [
    { name: "details.json", before: detailsOf(approved), after: detailsOf(next) },
    { name: "code.js", before: approved?.code ?? "", after: next.code ?? "" },
    { name: "styles.css", before: approved?.css ?? "", after: next.css ?? "" },
    { name: "panel.html", before: approved?.panel?.html ?? "", after: next.panel?.html ?? "" },
    { name: "strip.html", before: approved?.strip?.html ?? "", after: next.strip?.html ?? "" },
  ];
  return sources.flatMap((source) => {
    const { name, before, after } = source;
    if (before === after) return [];
    if (before === "" || after === "" || isComparable(source)) return [source];
    return [
      { name: `before/${name}`, before, after: "" },
      { name: `after/${name}`, before: "", after },
    ];
  });
}

export interface UiModDiffLine {
  /** Its place in the diff. */
  readonly index: number;
  readonly kind: "same" | "removed" | "added" | "skipped";
  readonly text: string;
}

const LINE_CONTEXT_CHARS = 60;

/** Cuts what a replaced line and its replacement share, as generated pages are often one line. */
function onlyChangedPart(before: string, after: string): readonly [string, string] {
  const shortest = Math.min(before.length, after.length);
  let start = 0;
  while (start < shortest && before[start] === after[start]) start++;
  let end = 0;
  while (end < shortest - start && before.at(-1 - end) === after.at(-1 - end)) end++;
  const from = Math.max(0, start - LINE_CONTEXT_CHARS);
  const cut = (line: string) => {
    const to = Math.min(line.length, line.length - end + LINE_CONTEXT_CHARS);
    return `${from > 0 ? "…" : ""}${line.slice(from, to)}${to < line.length ? "…" : ""}`;
  };
  return [cut(before), cut(after)];
}

/** What changed in one source, with the lines around it, for a client without a diff view. */
export function uiModDiffLines({ name, before, after }: UiModSource): ReadonlyArray<UiModDiffLine> {
  const result: Array<Omit<UiModDiffLine, "index">> = [];
  let removed: Array<string> = [];
  let added: Array<string> = [];
  const flush = () => {
    const pairs = removed.length === added.length;
    const cut = removed.map((line, at) => (pairs ? onlyChangedPart(line, added[at]!) : null));
    result.push(
      ...removed.map((text, at) => ({ kind: "removed", text: cut[at]?.[0] ?? text }) as const),
      ...added.map((text, at) => ({ kind: "added", text: cut[at]?.[1] ?? text }) as const),
    );
    removed = [];
    added = [];
  };
  const { hunks } = structuredPatch(name, name, before, after, "", "", { context: 3 });
  let shownUntil = 1;
  for (const { oldStart, oldLines, lines } of hunks) {
    if (oldStart > shownUntil) result.push({ kind: "skipped", text: "…" });
    shownUntil = oldStart + oldLines;
    for (const line of lines) {
      const text = line.slice(1);
      if (line.startsWith("-")) removed.push(text);
      else if (line.startsWith("+")) added.push(text);
      else if (line.startsWith(" ")) {
        flush();
        result.push({ kind: "same", text });
      }
    }
    flush();
  }
  return result.map((line, index) => ({ ...line, index }));
}

/** The pictures to compare when an edit sets a background: the new one, and the one it replaces. */
export function uiModReviewImages({ approved, pending }: Pick<UiMod, "approved" | "pending">) {
  const next = pending?.version;
  if (!next?.background) return [];
  const replaces =
    approved?.background && approved.background.image !== next.background.image ? approved : null;
  return [
    ...(replaces ? [{ when: "now" as const, revision: replaces.revision }] : []),
    { when: replaces ? ("after" as const) : ("new" as const), revision: next.revision },
  ];
}

/** Whose image a thread list shows: the environment it is narrowed to, or the only one there is. */
export const threadListEnvironment = (
  selected: EnvironmentId | null,
  environments: ReadonlyArray<{ readonly environmentId: EnvironmentId }>,
): EnvironmentId | null =>
  selected ?? (environments.length === 1 ? environments[0]!.environmentId : null);
