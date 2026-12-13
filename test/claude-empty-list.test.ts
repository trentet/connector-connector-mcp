import { afterEach, describe, expect, it, vi } from "vitest";
import os from "node:os";
import path from "node:path";
import { LIST_SETTLE, claudeAdapter, settleRows } from "../src/adapters/claude.js";
import type { AdapterContext } from "../src/adapters/types.js";

const HEADER = "Connector\tType\tStatus";
const noPause = async () => undefined;
/** A read that returns each list in turn, then keeps returning the last one. */
const reads = (...lists: string[][]) => { let i = 0; return async () => lists[Math.min(i++, lists.length - 1)]; };

describe("claude connector list on an account with no connectors yet", () => {
  it("reads a header-only table as an empty list once it has held long enough", async () => {
    const read = vi.fn(reads([HEADER]));
    await expect(settleRows(read, async () => "", noPause)).resolves.toEqual([HEADER]);
    expect(read).toHaveBeenCalledTimes(LIST_SETTLE.headerOnlyStableChecks + 1);
  });

  it("keeps reading while a table is still filling, and returns the full list", async () => {
    const full = [HEADER, "Gmail Web Connected", "HELM Shell Web Custom Connected"];
    await expect(settleRows(reads([HEADER], [HEADER], [HEADER, "Gmail Web Connected"], full), async () => "", noPause)).resolves.toEqual(full);
  });

  it("returns a filled table after the shorter settle", async () => {
    const full = [HEADER, "Gmail Web Connected"];
    const read = vi.fn(reads(full));
    await expect(settleRows(read, async () => "", noPause)).resolves.toEqual(full);
    expect(read).toHaveBeenCalledTimes(LIST_SETTLE.stableChecks + 1);
  });

  it("never reads a page with no table as empty, and quotes what the page shows", async () => {
    await expect(settleRows(reads([]), async () => "Upgrade  to add\n custom connectors", noPause))
      .rejects.toThrow(/no connector table; refusing to read that as an empty list \(page text: "Upgrade to add custom connectors"\)/);
  });

  it("still refuses an empty page when its text cannot be read", async () => {
    await expect(settleRows(reads([]), async () => { throw new Error("page closed"); }, noPause))
      .rejects.toThrow(/no connector table; refusing to read that as an empty list \(page text: ""\)/);
  });

  it("still refuses a list whose size never settles", async () => {
    let n = 1;
    await expect(settleRows(async () => Array.from({ length: n++ }, () => "x Web Connect"), async () => "", noPause))
      .rejects.toThrow(/did not finish loading \(\d+ rows seen\); refusing to report a partial list/);
  });
});

describe("claude adapter list reads through settleRows", () => {
  afterEach(() => { vi.useRealTimers(); });

  function ctxFor(rows: string[], body: string) {
    const shots: string[] = [];
    const page = {
      goto: async () => null,
      waitForSelector: async () => null,
      url: () => "https://claude.ai/customize/connectors/yours",
      evaluate: async () => body,
      $$eval: async () => rows,
      screenshot: async (o: { path: string }) => { shots.push(o.path); },
    };
    const ctx: AdapterContext = {
      platform: "claude", redact: (s) => s,
      session: async () => ({ page, artifactsDir: path.join(os.tmpdir(), "cc-empty-list-test") }) as never,
    };
    return { ctx, shots };
  }

  it("lists nothing for a header-only table", async () => {
    vi.useFakeTimers();
    const { ctx } = ctxFor([HEADER], "Customize Connectors Yours");
    const p = claudeAdapter().list(ctx);
    await vi.runAllTimersAsync();
    await expect(p).resolves.toEqual({ names: [] });
  });

  it("fails with the page text and a screenshot when no table is shown", async () => {
    vi.useFakeTimers();
    const { ctx, shots } = ctxFor([], "Customize Connectors nothing here");
    const p = claudeAdapter().list(ctx);
    const done = expect(p).rejects.toThrow(/claude-list failed: connector list did not load on any list page; .*connector list did not load: .*page text: "Customize Connectors nothing here".*\(screenshot: /);
    await vi.runAllTimersAsync();
    await done;
    expect(shots).toHaveLength(1);
  });
});
