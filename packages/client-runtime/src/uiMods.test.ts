import { describe, expect, it } from "vite-plus/test";

import { uiModDiffLines, uiModSources } from "./uiMods.ts";

describe("uiModSources", () => {
  it("shows both versions whole when comparing them would take too long", () => {
    const page = (word: string) =>
      Array.from({ length: 16_000 }, (_, line) => `<p>${word} ${(line * 7919) % 16_001}</p>`).join(
        "\n",
      );
    const version = (html: string) => ({ name: "Beds", panel: { title: "Beds", html } });
    const sources = uiModSources({
      approved: version(page("sow")),
      pending: {
        kind: "content",
        revision: "a".repeat(64),
        at: "2030-01-01T00:00:00.000Z",
        version: version(page("reap")),
      },
    } as Parameters<typeof uiModSources>[0]);
    expect(sources.map(({ name }) => name)).toEqual(["before/panel.html", "after/panel.html"]);
  });
});

describe("uiModDiffLines", () => {
  it("cuts a one-line page to the part that changed", () => {
    const page = (word: string) =>
      `${"<p>Sow the beans</p>".repeat(500)}${word}${"<hr>".repeat(500)}`;
    const lines = uiModDiffLines({
      name: "strip.html",
      before: page("Next"),
      after: page("Soon"),
    });
    expect(lines.map(({ kind }) => kind)).toEqual(["removed", "added"]);
    expect(lines[0]!.text).toContain("Next");
    expect(lines[1]!.text).toContain("Soon");
    for (const { text } of lines) expect(text.length).toBeLessThan(200);
  });

  it("keeps every changed line and marks what it leaves out", () => {
    const before = Array.from({ length: 40 }, (_, line) => `line ${line}`);
    const after = before.with(20, "line twenty").concat("line 40");
    const lines = uiModDiffLines({
      name: "styles.css",
      before: before.join("\n"),
      after: after.join("\n"),
    });
    expect(lines.filter(({ kind }) => kind === "added").map(({ text }) => text)).toEqual(
      expect.arrayContaining(["line twenty", "line 40"]),
    );
    expect(lines.some(({ kind }) => kind === "skipped")).toBe(true);
  });
});
