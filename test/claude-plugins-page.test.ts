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
  it("REQ-D024: active section is selected instead of its Connectors subsection; inactive and attention cards remain visible", () => {
    expect(sel.listItems.sectionHeadings).toBe("section h2");
    expect(parseRow("Patchright MCP\nActive")).toEqual({ name: "Patchright MCP", custom: false, connected: true });
    expect(parseRow("HELM Desktop Control\nActive")).toEqual({ name: "HELM Desktop Control", custom: false, connected: true });
    expect(parseRow("Figma\nNot active")?.connected).toBe(false);
    expect(parseRow("arr-mcp-connector TEST\nNeeds attention")?.connected).toBe(false);
    expect(sel.add.duplicateUrlTexts).toContain("you already have a connector with this url");
  });
  it("TC-D024-01 reads a row whose lines are the name, labels and a status", () => {
    expect(parseRow("Gmail\nConnected")).toEqual({ name: "Gmail", custom: false, connected: true });
    expect(parseRow("HELM Shell\nCustom\nConnect")).toEqual({ name: "HELM Shell", custom: true, connected: false });
    expect(parseRow("HELM Drive\nWeb\nCustom\nNeeds reauthorization")).toEqual({ name: "HELM Drive", custom: true, connected: false, status: "Needs reauthorization" });
    expect(parseRow("Connector Connector\nActive")).toEqual({ name: "Connector Connector", custom: false, connected: true });
    expect(parseRow("DSM Connect\nInactive")).toEqual({ name: "DSM Connect", custom: false, connected: false, status: "Inactive" });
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
    expect(sel.listUrls).toEqual(["https://claude.ai/plugins/yours", "https://claude.ai/customize/connectors/yours"]);
    expect(sel.listUrls).not.toContain("https://claude.ai/plugins");
    expect(sel.listRows[0]).toBe("tr");
    expect(sel.listItems.button).toBe("button[aria-label^='View ']");
    expect(new RegExp(sel.listItems.label, "i").exec("View HELM Shell")?.[1]).toBe("HELM Shell");
    expect(new RegExp(sel.add.addHeaderText, "i").test("Add extra header")).toBe(true);
    expect(new RegExp(sel.add.addHeaderText, "i").test("Add header")).toBe(true);
    expect(new RegExp(sel.add.openAddButton, "i").test("+ Add")).toBe(true);
    expect(sel.add.otherOptionsText && sel.add.signInMethodControl && sel.add.openAddMenuItem).toBeTruthy();
  });

  it("TC-D024-10 the add dialog's web address box is found by its new label or placeholder, and by the old wording", () => {
    const url = new RegExp(sel.add.urlPlaceholder, "i");
    expect(url.test("Server URL")).toBe(true);
    expect(url.test("https://mcp.example.com/mcp")).toBe(true);
    expect(url.test("MCP server URL")).toBe(true);
    expect(url.test("Name")).toBe(false);
    expect(url.test("Search")).toBe(false);
  });
  it("TC-D024-11 the add dialog's last button is found when it reads Add anyway, and still when it reads Add or Save", () => {
    const re = new RegExp(sel.add.finalSubmit, "i");
    for (const ok of ["Add anyway", "Add", "Save"]) expect(re.test(ok)).toBe(true);
    for (const no of ["Add extra header", "Add custom connector", "Back", "Cancel"]) expect(re.test(no)).toBe(false);
  });
});

describe("REQ-D024 claude adapter tries each list page", () => {
  afterEach(() => { vi.useRealTimers(); });

  function ctxFor(rowsByUrl: Record<string, Record<string, string[]>>, itemsByUrl: Record<string, string[]> = {}) {
    const visited: string[] = [];
    const shots: string[] = [];
    let at = "";
    const page = {
      goto: async (u: string) => { at = u; visited.push(u); return null; },
      waitForSelector: async () => null,
      url: () => at,
      // The card reader passes the listItems config; every other evaluate reads page text or the outline.
      evaluate: async (_fn: unknown, arg?: { button?: string }) => (arg && typeof arg === "object" && arg.button ? itemsByUrl[at] ?? [] : "Your plugins"),
      $$eval: async (q: string) => rowsByUrl[at]?.[q] ?? [],
      screenshot: async (o: { path: string }) => { shots.push(o.path); },
    };
    const ctx: AdapterContext = {
      platform: "claude", redact: (s) => s,
      session: async () => ({ page, artifactsDir: path.join(os.tmpdir(), "cc-plugins-page-test") }) as never,
    };
    return { ctx, visited, shots };
  }

  it("TC-D024-07 reads the connector cards on the Your plugins page", async () => {
    vi.useFakeTimers();
    const { ctx, visited } = ctxFor({}, { [sel.listUrls[0]]: ["Connector Connector\nActive", "HELM Shell\nConnect"] });
    const p = claudeAdapter().list(ctx);
    await vi.runAllTimersAsync();
    await expect(p).resolves.toEqual({ names: ["Connector Connector", "HELM Shell [not connected]"] });
    expect(visited).toEqual([sel.listUrls[0]]);
  });

  it("TC-D024-09 moves on to the next list page when the first shows no connectors, and reads its table", async () => {
    vi.useFakeTimers();
    const { ctx, visited } = ctxFor({ [sel.listUrls[1]]: { tr: [HEADER, "Gmail Web Connected"] } });
    const p = claudeAdapter().list(ctx);
    await vi.runAllTimersAsync();
    await expect(p).resolves.toEqual({ names: ["Gmail"] });
    expect(visited).toEqual(sel.listUrls);
  });

  it("TC-D024-08 fails with every page's outline and one screenshot when no list page shows connectors", async () => {
    vi.useFakeTimers();
    const { ctx, shots } = ctxFor({});
    const p = claudeAdapter().list(ctx);
    const done = expect(p).rejects.toThrow(/claude-list failed: connector list did not load on any list page; .*plugins\/yours: .*page structure: .*customize\/connectors\/yours: .*page structure: .*\(screenshot: /);
    await vi.runAllTimersAsync();
    await done;
    expect(shots).toHaveLength(1);
  });
});
