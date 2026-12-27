import { describe, expect, it } from "vite-plus/test";

import { type PageReading, uiAuditFindings } from "./uiAudit.logic.ts";

const reading = (change: Partial<PageReading> = {}): PageReading => ({
  texts: [{ text: "Water the beds", path: "message > p", large: false }],
  contrast: [12],
  controls: [{ name: "message box", state: "ok" }],
  unmatched: [],
  written: 0,
  applied: 0,
  overflow: 0,
  failedPages: [],
  ...change,
});

describe("uiAuditFindings", () => {
  it("reports text a mod makes unreadable, and a control it hides", () => {
    const findings = uiAuditFindings(
      reading({ contrast: [1.1], controls: [{ name: "message box", state: "missing" }] }),
      reading(),
    );
    expect(findings).toEqual([
      "The message box is missing.",
      '"Water the beds" has a contrast of 1.1:1 and needs 4.5:1. At message > p',
    ]);
  });

  it("does not blame a mod for faint text the app already shows, even when its wording moves on", () => {
    const timer = (text: string) =>
      reading({ texts: [{ text, path: "work > timer", large: false }], contrast: [2.1] });
    expect(uiAuditFindings(timer("1m 16s"), timer("1m 12s"))).toEqual([]);
    expect(uiAuditFindings(timer("1m 16s"), undefined)).toHaveLength(1);
  });
});
