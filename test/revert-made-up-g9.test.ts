// @reqs REQ-G004
// Revert of 4 Dec 2026, audit row 499 (docs/revert-2026-12-04-made-up-requirements.md): REQ-G004 no longer states
// Claude's numbers as the owner's decided requirement, and no longer says the owner ordered the 30-second slice.
// The behaviour it governs stays (checked last).
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";

const ledger = readFileSync("docs/requirements.yaml", "utf8");
const start = ledger.indexOf("- id: REQ-G004\n");
const end = ledger.indexOf("\n- id: ", start + 1);
const block = start >= 0 ? ledger.slice(start, end < 0 ? undefined : end) : "";
const acText = (n: number) => {
  const m = block.match(new RegExp(`\\{id: REQ-G004\\.AC${n}, text: "([^"]*)"`));
  return m ? m[1] : "";
};
// title and text: everything before the next field after text (defaults, which holds the numbers, or prior_art).
const titleAndText = block.slice(0, block.search(/\n  (?:defaults|prior_art):/));
const flat = block.replace(/\s+/g, " ");
const NUMBER = /\b\d+(?:\.\d+)?\s?(?:s|min|minutes?|seconds?)\b/;

describe("revert row 499: REQ-G004 states no number as the owner's requirement", () => {
  it("REQ-G004 is still in the ledger", () => {
    expect(block).toContain("id: REQ-G004");
  });
  for (const n of [1, 3, 4, 5]) {
    it(`acceptance criterion AC${n} names no time value`, () => {
      expect(acText(n)).not.toBe("");
      expect(acText(n)).not.toMatch(NUMBER);
    });
  }
  it("the requirement text names no time value", () => {
    expect(titleAndText).not.toMatch(NUMBER);
  });
  it("the 30-second slice is no longer said to be the owner's order", () => {
    expect(flat).not.toContain("is the regular automatic check-in the owner ordered");
  });
  it("the defaults are named as Claude's own numbers, not the owner's words", () => {
    expect(block).toMatch(/defaults: >/);
    expect(flat).toContain("Claude's own numbers, not the owner's words");
  });
});

describe("revert row 499 keeps the behaviour (his REQ-U012 goal)", () => {
  it("every poster call still has a hard limit", async () => {
    const p = await import("../scripts/status-poster.mjs");
    expect(Object.values(p.LIMITS_MS).every((v) => typeof v === "number" && v > 0)).toBe(true);
  });
});
