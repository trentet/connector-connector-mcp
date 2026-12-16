// @reqs REQ-D029
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Test files run at the same time (vitest runs files in parallel). A file that starts real Chrome on a fixed CDP port must
 * keep to a port range no other file uses, or one file's test connects to the other file's Chrome and closes it
 * (seen 15 Dec 2026 on KNOTTYAI-PC: threads.test.ts lane 9580 against browser-concurrency.test.ts launchChrome(master, 9580)).
 * A lane base takes its lanes (base + index) and its seed Chrome (base + 50); 60 covers both.
 */
const SPAN = 60;
type Range = { file: string; lo: number; hi: number };

export function portRanges(files: { file: string; text: string }[]): Range[] {
  const out: Range[] = [];
  for (const { file, text } of files) {
    const ports: number[] = [];
    for (const m of text.matchAll(/\bsetup\((\d{4,5})\b/g)) ports.push(Number(m[1]), Number(m[1]) + SPAN);
    for (const m of text.matchAll(/\blaunchChrome\([^,()]+,\s*(\d{4,5})\)/g)) ports.push(Number(m[1]));
    for (const m of text.matchAll(/CC_LANE_PORT_BASE[^\d\n]{0,8}(\d{4,5})/g)) ports.push(Number(m[1]), Number(m[1]) + SPAN);
    if (ports.length) out.push({ file, lo: Math.min(...ports), hi: Math.max(...ports) });
  }
  return out;
}

export function overlaps(ranges: Range[]): string[] {
  const bad: string[] = [];
  for (let i = 0; i < ranges.length; i++) for (let j = i + 1; j < ranges.length; j++) {
    const a = ranges[i], b = ranges[j];
    if (a.lo <= b.hi && b.lo <= a.hi) bad.push(`${a.file} ${a.lo}-${a.hi} overlaps ${b.file} ${b.lo}-${b.hi}`);
  }
  return bad;
}

describe("REQ-D029 test files that start real Chrome keep to their own CDP ports", () => {
  it("TC-D029-01 no two test files use overlapping fixed port ranges", () => {
    const dir = path.resolve("test");
    const files = fs.readdirSync(dir).filter((f) => f.endsWith(".ts") && f !== "test-ports.test.ts").map((f) => ({ file: f, text: fs.readFileSync(path.join(dir, f), "utf8") }));
    const ranges = portRanges(files);
    expect(ranges.map((r) => r.file)).toEqual(expect.arrayContaining(["threads.test.ts", "browser-concurrency.test.ts", "politeness.test.ts"]));
    expect(overlaps(ranges)).toEqual([]);
  });
  it("TC-D029-02 the check catches the overlap seen on 15 Dec 2026", () => {
    const bad = overlaps(portRanges([
      { file: "a.test.ts", text: "await setup(9580, true);" },
      { file: "b.test.ts", text: "const l = await launchChrome(master, 9580);" },
    ]));
    expect(bad).toHaveLength(1);
    expect(bad[0]).toMatch(/a\.test\.ts 9580-9640 overlaps b\.test\.ts 9580-9580/);
  });
});
