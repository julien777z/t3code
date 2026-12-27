interface AuditedText {
  readonly text: string;
  readonly path: string;
  readonly large: boolean;
}

export interface PageReading {
  readonly texts: ReadonlyArray<AuditedText>;
  /** The contrast of each text in `texts`, or null where nothing was drawn behind it. */
  readonly contrast: ReadonlyArray<number | null>;
  readonly controls: ReadonlyArray<{ readonly name: string; readonly state: string }>;
  readonly unmatched: ReadonlyArray<string>;
  /** Declarations in the audited CSS, and in every sheet the app applied. */
  readonly written: number;
  readonly applied: number;
  readonly overflow: number;
  readonly failedPages: ReadonlyArray<string | undefined>;
}

const MAX_CONTRAST_FINDINGS = 12;
/** Antialiasing and image scaling move a ratio a little between two captures. */
const CONTRAST_NOISE = 0.3;

const contrastFaults = (reading: PageReading) =>
  reading.texts.flatMap((text, index) => {
    const ratio = reading.contrast[index];
    const needed = text.large ? 3 : 4.5;
    return ratio === null || ratio === undefined || ratio >= needed
      ? []
      : [{ ...text, ratio, needed }];
  });

/**
 * What is wrong with the page, worst first. With a baseline, only what it does not already show:
 * T3 Code has faint text of its own, and a mod answers for what it changes.
 */
export function uiAuditFindings(
  reading: PageReading,
  baseline: PageReading | undefined,
): ReadonlyArray<string> {
  const findings: Array<string> = [];
  for (const { name, state } of reading.controls) {
    const before = baseline?.controls.find((control) => control.name === name)?.state;
    // Some views have no message box. Only a baseline can tell that from a hidden one.
    if (state === "ok" || state === before) continue;
    if (baseline === undefined && state === "missing") continue;
    findings.push(`The ${name} is ${state}.`);
  }
  if (reading.overflow > (baseline?.overflow ?? 0)) {
    findings.push(`The page scrolls sideways by ${reading.overflow}px.`);
  }
  for (const id of reading.failedPages) {
    findings.push(`A page of the mod "${id ?? "unknown"}" did not load.`);
  }

  // By place, not wording: a clock or a counter reads differently in every capture.
  const before = new Map<string, number>();
  for (const { path, ratio } of baseline === undefined ? [] : contrastFaults(baseline)) {
    before.set(path, Math.min(ratio, before.get(path) ?? ratio));
  }
  const faults = contrastFaults(reading)
    .filter(({ path, ratio }) => {
      const known = before.get(path);
      return known === undefined || ratio < known - CONTRAST_NOISE;
    })
    .toSorted((left, right) => left.ratio - right.ratio);
  for (const { text, path, ratio, needed } of faults.slice(0, MAX_CONTRAST_FINDINGS)) {
    findings.push(`"${text}" has a contrast of ${ratio}:1 and needs ${needed}:1. At ${path}`);
  }
  if (faults.length > MAX_CONTRAST_FINDINGS) {
    findings.push(`${faults.length - MAX_CONTRAST_FINDINGS} more texts are hard to read.`);
  }

  for (const selector of reading.unmatched) {
    findings.push(`Nothing in this view matches the selector ${selector}`);
  }
  // Every applied sheet counts, so this can only miss a removal, never invent one.
  if (reading.written > reading.applied) {
    findings.push("Some CSS was removed because it could load a file or was not valid.");
  }
  return findings;
}
