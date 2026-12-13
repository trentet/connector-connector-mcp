// @reqs REQ-D024
// REQ-D024: the claude adapter reads the connector list on the Customize > Connectors page as well as the old table,
// and refuses any page whose rows it cannot read as connectors instead of reporting an empty list.
import { afterEach, describe, expect, it, vi } from "vitest";
import os from "node:os";
import path from "node:path";
import fs from "node:fs";
import { claudeAdapter, isHeaderRow, parseRow, pickRows, rowsOrRefuse } from "../src/adapters/claude.js";
import type { AdapterContext } from "../src/adapters/types.js";

const HEADER = "Connector\tType\tStatus";
const sel = JSON.parse(fs.readFileSync(path.resolve("data", "selectors", "claude.json"), "utf8"));

describe("REQ-D024 claude connector list on the Customize > Connectors page", () => {
  it("TC-D024-01 reads a row whose lines are the name, labels and a status", () => {
    expect(parseRow("Gmail\nConnected")).toEqual({ name: "Gmail", custom: false, connected: true });
    expect(parseRow("HELM Shell\nCustom\nConnect")).toEqual({ name: "HELM Shell", custom: true, connected: false });
    expect(parseRow("HELM Drive\nWeb\nCustom\nNeeds reauthorization")).toEqual({ name: "HELM Drive", custom: true, connected: false, status: "Needs reauthorization" });
  });

  it("TC-D024-02 still reads the old table rows exactly as before", () => {
    expect(parseRow("Gmail\tWeb\tConnected")).toEqual({ name: "Gmail", custom: false, connected: true });
    expect(parseRow("HELM Shell Web Custom Connect")).toEqual({ name: "HELM Shell", custom: true, connected: false });
    expect(isHeaderRow(HEADER)).toBe(true);
    expect(parseRow(HEADER)).toBeUndefined();
  });

  it("TC-D024-03 never reads a tab, a heading or a link as a connector", () => {
    expect(parseRow("Yours")).toBeUndefined();
    expect(parseRow("Browse connectors")).toBeUndefined();
    expect(parseRow("Gmail\nRead and send mail from your account\nConnected")).toBeUndefined();
  });

  it("TC-D024-04 picks the first row selector that shows connectors, then a header-only table, else none", () => {
    const nav = { sel: "main a", texts: ["Yours", "Browse"] };
    expect(pickRows([{ sel: "tr", texts: [] }, nav, { sel: "main li", texts: ["Gmail\nConnected"] }])?.sel).toBe("main li");
    expect(pickRows([{ sel: "tr", texts: [HEADER] }, nav])?.sel).toBe("tr");
    expect(pickRows([{ sel: "tr", texts: [] }, nav])).toBeUndefined();
  });

  it("TC-D024-05 refuses settled rows of which none is a connector, and quotes the page outline", () => {
    expect(() => rowsOrRefuse(["Yours", "Browse"], '{"path":"/customize/connectors"}'))
      .toThrow(/2 rows read, none is a connector; refusing to read that as an empty list \(page structure: \{"path":"\/customize\/connectors"\}\)/);
    expect(rowsOrRefuse([HEADER], "")).toEqual([]);
    expect(rowsOrRefuse([HEADER, "Gmail Web Connected"], "")).toEqual([{ name: "Gmail", custom: false, connected: true }]);
  });

  it("TC-D024-06 the selector file names both list pages, the new row selectors and the new add-dialog wording", () => {
    expect(sel.listUrls).toEqual(["https://claude.ai/customize/connectors/yours", "https://claude.ai/customize/connectors"]);
    expect(sel.listRows[0]).toBe("tr");
    expect(sel.listRows.length).toBeGreaterThan(1);
    expect(new RegExp(sel.add.addHeaderText, "i").test("Add extra header")).toBe(true);
    expect(new RegExp(sel.add.addHeaderText, "i").test("Add header")).toBe(true);
    expect(new RegExp(sel.add.openAddButton, "i").test("+ Add")).toBe(true);
    expect(sel.add.otherOptionsText && sel.add.signInMethodControl && sel.add.openAddMenuItem).toBeTruthy();
  });
});

describe("REQ-D024 claude adapter tries each list page", () => {
  afterEach(() => { vi.useRealTimers(); });

  function ctxFor(rowsByUrl: Record<string, Record<string, string[]>>) {
    const visited: string[] = [];
    const shots: string[] = [];
    let at = "";
    const page = {
      goto: async (u: string) => { at = u; visited.push(u); return null; },
      waitForSelector: async () => null,
      url: () => at,
      evaluate: async () => "Customize Connectors",
      $$eval: async (q: string) => rowsByUrl[at]?.[q] ?? [],
      screenshot: async (o: { path: string }) => { shots.push(o.path); },
    };
    const ctx: AdapterContext = {
      platform: "claude", redact: (s) => s,
      session: async () => ({ page, artifactsDir: path.join(os.tmpdir(), "cc-plugins-page-test") }) as never,
    };
    return { ctx, visited, shots };
  }

  it("TC-D024-07 moves on to the Customize > Connectors page when the old table page shows no table, and lists its rows", async () => {
    vi.useFakeTimers();
    const { ctx, visited } = ctxFor({ [sel.listUrls[1]]: { "main li": ["Gmail\nConnected", "HELM Shell\nCustom\nConnect"] } });
    const p = claudeAdapter().list(ctx);
    await vi.runAllTimersAsync();
    await expect(p).resolves.toEqual({ names: ["Gmail", "HELM Shell (custom) [not connected]"] });
    expect(visited).toEqual(sel.listUrls);
  });

  it("TC-D024-08 fails with every page's outline and one screenshot when no list page shows connectors", async () => {
    vi.useFakeTimers();
    const { ctx, shots } = ctxFor({});
    const p = claudeAdapter().list(ctx);
    const done = expect(p).rejects.toThrow(/claude-list failed: connector list did not load on any list page; .*\/yours: .*page structure: .*customize\/connectors: .*page structure: .*\(screenshot: /);
    await vi.runAllTimersAsync();
    await done;
    expect(shots).toHaveLength(1);
  });
});
