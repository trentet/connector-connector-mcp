import fs from "node:fs";
import path from "node:path";
import type { Page } from "patchright";
import { configureClaudeAuthDropdown } from "./claude-auth-dropdown.js";
import { domClick, domFill, sleep } from "../browser/dom.js";
import { guarded, snapshot } from "../browser/chrome.js";
import type { AdapterContext, AdapterOutcome, PlatformAdapter, ResolvedConnector } from "./types.js";

const sel = JSON.parse(fs.readFileSync(path.resolve("data", "selectors", "claude.json"), "utf8"));
const rx = (p: string) => new RegExp(p, "i");

export class DuplicateUrlError extends Error {}

const squash = (x: string) => x.toLowerCase().replace(/[^a-z0-9]/g, "");
/** True when `text` mentions `name`, ignoring case, spaces and punctuation. Exported for tests. */
export const sameName = (text: string, name: string) => squash(text).includes(squash(name));

export interface Row { name: string; custom: boolean; connected: boolean; /** Raw status text when it is neither "Connected" nor "Connect" (e.g. a re-authorise state), so the row is still found and can be removed. */ status?: string }

const ICONS = /[\uE000-\uF8FF\u200B-\u200D\u2060\uFEFF]/g;
const STATUS_LINE = rx(sel.listStatusLine ?? "^(connected|connect)$");
const LABEL_LINE = /^(web|custom|remote|local|desktop)$/i;
const CONNECTED = rx(sel.listConnectedStatus ?? "^connected$");

/** True for the table's own header row ("Connector Type Status"). Exported for tests. */
export const isHeaderRow = (text: string) => /^connector type status$/i.test(text.replace(ICONS, " ").trim().replace(/\s+/g, " "));

/** Parse one connector row. Two layouts are read: the table text ("Name Web [Custom] Connected|Connect") and a row whose
 * lines are the name, then labels and a status line (the Customize > Connectors page). A row with no status line and no
 * Custom label is not a connector row (a tab, a heading or a link), so it is never counted. */
export function parseRow(text: string): Row | undefined {
  // claude.ai renders icons from a private-use font (U+E000-F8FF) inside the row text; they are not whitespace.
  const t = text.replace(ICONS, " ").trim().replace(/\s+/g, " ");
  if (!t || isHeaderRow(t)) return undefined;
  const m = /^(.*?)\s+Web\b(\s+Custom)?\s*(.*)$/i.exec(t);
  if (m) {
    const status = (m[3] ?? "").trim();
    const row: Row = { name: m[1].trim(), custom: !!m[2], connected: /^connected$/i.test(status) };
    if (status && !/^(connected|connect)$/i.test(status)) row.status = status;
    return row;
  }
  const lines = text.replace(ICONS, " ").split(/\n+/).map((l) => l.trim().replace(/\s+/g, " ")).filter(Boolean);
  if (lines.length < 2) return undefined;
  const rest = lines.slice(1);
  const statusLine = rest.find((l) => STATUS_LINE.test(l));
  const custom = rest.some((l) => /^custom$/i.test(l));
  if (!statusLine && !custom) return undefined;
  if (rest.some((l) => l !== statusLine && !LABEL_LINE.test(l))) return undefined;
  const row: Row = { name: lines[0], custom, connected: CONNECTED.test(statusLine ?? "") };
  if (statusLine && !CONNECTED.test(statusLine) && !/^connect$/i.test(statusLine)) row.status = statusLine;
  return row;
}

async function assertSignedIn(page: Page): Promise<void> {
  const u = page.url();
  const body = (await page.evaluate(() => document.body.innerText.slice(0, 600)).catch(() => "")).toLowerCase();
  if (/\/login|\/logout/.test(u) || (sel.signedOutMarkers as string[]).some((m) => body.includes(m) && !body.includes("customize"))) {
    throw new Error("claude.ai is not signed in for this account; run `cc browser signin --account <id>` (it signs in with Google using the account's vault entry)");
  }
}

/** How long readRows waits for the connector table to settle. A header-only table (a new account with no connectors yet)
 * must stay header-only for longer than a filled table must stay the same size, so a table still filling is not read as empty. */
export const LIST_SETTLE = { tries: 40, stableChecks: 3, headerOnlyStableChecks: 8, intervalMs: 800 };

/** Wait until the connector table's row count is stable, and refuse to report a partial list. One row that parses as the
 * header ("Connector Type Status") is a real, empty list once it has held for LIST_SETTLE.headerOnlyStableChecks reads.
 * No table at all is never read as empty: the error quotes what the page shows instead. Exported for tests. */
export async function settleRows(read: () => Promise<string[]>, pageText: () => Promise<string>, pause: (ms: number) => Promise<unknown> = sleep): Promise<string[]> {
  let texts: string[] = [];
  let stable = 0, last = -1;
  for (let i = 0; i < LIST_SETTLE.tries; i++) {
    texts = await read();
    stable = texts.length === last && texts.length >= 1 ? stable + 1 : 0;
    last = texts.length;
    const headerOnly = texts.length === 1 && isHeaderRow(texts[0]);
    if (stable >= (headerOnly ? LIST_SETTLE.headerOnlyStableChecks : LIST_SETTLE.stableChecks)) return texts;
    await pause(LIST_SETTLE.intervalMs);
  }
  if (texts.length === 0) {
    const shown = (await pageText().catch(() => "")).replace(/\s+/g, " ").trim().slice(0, 300);
    throw new Error(`connector list did not load: the page shows no connector table; refusing to read that as an empty list (page text: "${shown}")`);
  }
  throw new Error(`connector list did not finish loading (${texts.length} rows seen); refusing to report a partial list`);
}

const LIST_URLS: string[] = sel.listUrls ?? [sel.listUrl];
const LIST_ROWS: string[] = sel.listRows ?? [sel.listRow];
/** The card layout (data/selectors/claude.json listItems): one card per connector, found by its "View <name>" button. */
const ITEMS = sel.listItems as { scope: string; button: string; label: string; connectButton: string; sectionHeadings: string } | undefined;
const ITEM_SEL = ITEMS ? `${ITEMS.scope} ${ITEMS.button}` : "";


/** From the texts each row selector reads (in selector order), pick the list to settle on: the first selector with a row
 * that parses as a connector, else the first that shows only the table header (an empty list), else none. Exported for tests. */
export function pickRows(found: { sel: string; texts: string[] }[]): { sel: string; texts: string[] } | undefined {
  return found.find((f) => f.texts.some((t) => parseRow(t))) ?? found.find((f) => f.texts.length === 1 && isHeaderRow(f.texts[0]));
}

/** After the list settled: refuse rows of which none is a connector or the header, so a page layout cc does not know is
 * never reported as an empty list. Exported for tests. */
export function rowsOrRefuse(texts: string[], describe: string): Row[] {
  const rows = texts.map(parseRow).filter((r): r is Row => !!r);
  if (!rows.length && !(texts.length === 1 && isHeaderRow(texts[0]))) {
    throw new Error(`connector list did not load: ${texts.length} rows read, none is a connector; refusing to read that as an empty list (page structure: ${describe})`);
  }
  return rows;
}

/** One-line, redacted outline of the list page, scoped to main: headings, tabs, links, buttons and row-like text.
 * Put in a failure so a normal run shows what a selector fix needs. */
async function outline(page: Page, redact: (s: string) => string): Promise<string> {
  const data = await page.evaluate((item: string) => {
    const root: ParentNode = document.querySelector("main") ?? document.body;
    const clean = (x: string | null | undefined, n = 80) => (x ?? "").replace(/[\uE000-\uF8FF\u200B-\u200D\u2060\uFEFF]/g, " ").replace(/\s+/g, " ").trim().slice(0, n);
    const all = (q: string) => [...root.querySelectorAll(q)];
    const vis = (e: Element) => { const h = e as HTMLElement; return !!(h.offsetWidth || h.offsetHeight); };
    const idless = (p: string) => p.replace(/[0-9a-f]{8}-[0-9a-f-]{27,}/gi, "<id>");
    return {
      path: idless(location.pathname),
      main: !!document.querySelector("main"),
      headings: all("h1,h2,h3,[role=heading]").filter(vis).map((e) => clean((e as HTMLElement).innerText)).filter(Boolean).slice(0, 10),
      tabs: all("[role=tab]").filter(vis).map((e) => clean((e as HTMLElement).innerText, 40)).slice(0, 10),
      links: all("a[href]").filter(vis).map((e) => clean((e as HTMLElement).innerText, 50) + " -> " + idless(new URL((e as HTMLAnchorElement).href, location.href).pathname)).slice(0, 25),
      buttons: all("button,[role=button]").filter(vis).map((e) => clean(e.getAttribute("aria-label") || (e as HTMLElement).innerText, 40)).filter(Boolean).slice(0, 60),
      rows: all("tr,[role=row],li,[role=listitem]").filter(vis).map((e) => clean((e as HTMLElement).innerText.replace(/\n+/g, " | "), 120)).filter(Boolean).slice(0, 20),
      cards: item ? all(item).map((b) => { let c: Element = b; while (c.parentElement && c.parentElement !== root && c.parentElement.querySelectorAll(item).length === 1) c = c.parentElement; return clean((c as HTMLElement).innerText.replace(/\n+/g, " | "), 150); }).slice(0, 15) : [],
    };
  }, ITEMS?.button ?? "").catch((e) => ({ outlineError: String(e).slice(0, 200) }));
  return redact(JSON.stringify(data)).slice(0, 3000);
}

/** Read the cards as row text "<name>\n<status>": the name from the View button's label; the status from a status line
 * in the card, else "Connect" when the card has a Connect button, else the heading of the section the card sits under.
 * A card is the largest box around its View button that holds no other View button. */
async function readItems(page: Page): Promise<string[]> {
  if (!ITEMS) return [];
  const got = await page.evaluate((c) => {
    const root = document.querySelector(c.scope);
    if (!root) return [] as string[];
    const clean = (x: string) => x.replace(/[\uE000-\uF8FF\u200B-\u200D\u2060\uFEFF]/g, " ").replace(/\s+/g, " ").trim();
    const heads = [...root.querySelectorAll(c.sectionHeadings)];
    const out: string[] = [];
    for (const b of [...root.querySelectorAll(c.button)]) {
      const m = new RegExp(c.label, "i").exec(b.getAttribute("aria-label") ?? "");
      if (!m) continue;
      let card: Element = b;
      while (card.parentElement && card.parentElement !== root && card.parentElement.querySelectorAll(c.button).length === 1) card = card.parentElement;
      const lines = ((card as HTMLElement).innerText ?? "").split(/\n+/).map(clean).filter(Boolean);
      const statusLine = lines.find((l) => new RegExp(c.status, "i").test(l));
      const hasConnect = [...card.querySelectorAll("button,[role=button]")].some((x) => new RegExp(c.connectButton, "i").test(clean((x as HTMLElement).innerText || x.getAttribute("aria-label") || "")));
      const section = heads.filter((h) => h.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING).pop();
      const status = statusLine ?? (hasConnect ? "Connect" : clean((section as HTMLElement | undefined)?.innerText ?? ""));
      out.push(`${clean(m[1])}\n${status || "unknown"}`);
    }
    return out;
  }, { ...ITEMS, status: sel.listStatusLine as string });
  return Array.isArray(got) ? got : [];
}

/** Row text for one row selector, the card layout included. */
async function readSel(page: Page, q: string): Promise<string[]> {
  if (q === ITEM_SEL) return readItems(page).catch(() => [] as string[]);
  return page.$$eval(q, (rs) => rs.map((r) => (r as HTMLElement).innerText)).catch(() => [] as string[]);
}
const ROW_SELS = ITEM_SEL ? [...LIST_ROWS, ITEM_SEL] : LIST_ROWS;

/** Open the connector list and read its rows. Each list page in LIST_URLS is tried in order; on each, the row selectors
 * in LIST_ROWS and then the card layout are read together and settled by settleRows. Returns the rows and the selector they came from. */
async function openList(ctx: AdapterContext): Promise<{ rows: Row[]; rowSel: string }> {
  const s = await ctx.session();
  const failures: string[] = [];
  for (const url of LIST_URLS) {
    await s.page.goto(url, { waitUntil: "domcontentloaded", timeout: 45000 });
    await s.page.waitForSelector(ROW_SELS.join(","), { timeout: 20000 }).catch(() => {});
    await assertSignedIn(s.page);
    let rowSel = ROW_SELS[0];
    try {
      const texts = await settleRows(
        async () => {
          const found: { sel: string; texts: string[] }[] = [];
          for (const q of ROW_SELS) found.push({ sel: q, texts: await readSel(s.page, q) });
          const picked = pickRows(found);
          if (picked) rowSel = picked.sel;
          return picked?.texts ?? [];
        },
        () => s.page.evaluate(() => document.body.innerText),
      );
      return { rows: rowsOrRefuse(texts, await outline(s.page, ctx.redact)), rowSel };
    } catch (e) {
      const msg = (e as Error).message;
      if (!/connector list did not load/.test(msg)) throw e;
      failures.push(`${url}: ${msg}${/page structure:/.test(msg) ? "" : ` (page structure: ${await outline(s.page, ctx.redact)})`}`);
    }
  }
  return guarded(s, "claude-list", ctx.redact, async () => { throw new Error(`connector list did not load on any list page; ${failures.join(" ; ")}`); });
}

async function readRows(ctx: AdapterContext): Promise<Row[]> {
  return (await openList(ctx)).rows;
}

async function doAdd(ctx: AdapterContext, c: ResolvedConnector): Promise<void> {
  const s = await ctx.session();
  const page = s.page;
  const a = sel.add;
  const g = async <T>(label: string, fn: () => Promise<T>): Promise<T> => {
    const r = await guarded(s, "claude-add-" + label, ctx.redact, fn);
    // Opt-in diagnostics (CC_DEBUG=1): redacted, dialog-scoped snapshot after every step, to stderr.
    if (process.env.CC_DEBUG) console.error(`[debug after ${label}] ` + JSON.stringify(await snapshot(page, ctx.redact, { containing: "[role=dialog]", up: 0 }).catch((e) => ({ snapshotError: String(e) }))));
    return r;
  };

  const dialogHeading = () => page.getByRole("heading", { name: rx(a.dialogHeading) }).or(page.getByText(rx(a.dialogHeading))).first();
  await g("open-dialog", async () => {
    await page.goto(sel.addUrl, { waitUntil: "domcontentloaded", timeout: 45000 });
    await assertSignedIn(page);
    try { await dialogHeading().waitFor({ timeout: 15000 }); } catch {
      // The Customize > Connectors page opens the dialog from "+ Add", then "Add custom connector".
      await page.goto(LIST_URLS[LIST_URLS.length - 1], { waitUntil: "domcontentloaded", timeout: 45000 });
      await domClick(page.getByRole("button", { name: rx(a.openAddButton) }).first());
      await sleep(800);
      await domClick(page.getByRole("menuitem", { name: rx(a.openAddMenuItem) }).or(page.getByRole("button", { name: rx(a.openAddMenuItem) })).or(page.getByText(rx(a.openAddMenuItem))).first());
      await dialogHeading().waitFor({ timeout: 15000 });
    }
  });
  const nameField = () => page.getByPlaceholder(rx(a.namePlaceholder)).or(page.getByRole("textbox", { name: rx(a.namePlaceholder) })).first();
  await g("fill-url", () => domFill(page.getByPlaceholder(rx(a.urlPlaceholder)).or(page.getByRole("textbox", { name: rx(a.urlPlaceholder) })).first(), c.url));
  // The name box comes before Continue on the old dialog and after it on the new one; it is filled wherever it shows.
  await g("fill-name", async () => { if (await nameField().count()) await domFill(nameField(), c.name); });
  await g("continue", async () => {
    await domClick(page.getByRole("button", { name: rx(a.continueButton) }).first());
    await sleep(2500);
  });
  await g("check-duplicate-url", async () => {
    // claude.ai refuses a second connector with the same URL ("already exists in your organization").
    const body = (await page.evaluate(() => document.body.innerText)).toLowerCase();
    if ([a.duplicateUrlText, ...(a.duplicateUrlTexts ?? [])].some((text: string) => body.includes(text.toLowerCase()))) throw new DuplicateUrlError(`claude.ai says a connector with this URL already exists in your organization; "${c.name}" was not added. Use the existing connector or give this one a distinct URL.`);
  });
  await g("dismiss-server-warning", async () => {
    // A failed live check overlays the dialog with "Continue anyway"; it would cover the header controls.
    const w = page.getByText(rx(a.serverWarningContinue)).first();
    if (await w.count()) { await domClick(w); await sleep(1000); }
  });
  await g("check-name", async () => {
    if (await nameField().count() !== 1) throw new Error("Unverified connector name; registration stopped");
    if (await nameField().inputValue() !== c.name) await domFill(nameField(), c.name);
    if (await nameField().inputValue() !== c.name) throw new Error("Unverified connector name; registration stopped");
  });
  let dropdownConfigured = false;
  await g("verify-auth-method", async () => {
    dropdownConfigured = await configureClaudeAuthDropdown(page, page.getByRole("dialog").last(), c);
  });
  if (!dropdownConfigured && c.def.auth.mode !== "oauth") {
    await g("select-no-sign-in", async () => {
      // Default is "Sign in now" (OAuth); a header/URL-token server must use "No sign-in" or nothing gets created.
      const choice = () => page.getByRole("radio", { name: rx(a.noSignInRadio) }).or(page.getByRole("option", { name: rx(a.noSignInRadio) })).or(page.getByText(rx("^" + a.noSignInRadio + "$"))).first();
      if (!(await choice().count())) {
        // The new dialog keeps the choice in a "Sign-in method" list; open it first.
        await domClick(page.getByRole("combobox", { name: rx(a.signInMethodControl) }).or(page.getByRole("button", { name: rx(a.signInMethodControl) })).or(page.getByLabel(rx(a.signInMethodControl))).first());
        await sleep(600);
      }
      await domClick(choice());
      await sleep(600);
    });
  }
  if (!dropdownConfigured && c.def.auth.mode === "header" && c.headerValue && c.def.auth.headerName) {
    const headerName = c.def.auth.headerName;
    const headerValue = c.headerValue;
    await g("add-header", async () => {
      const addHeader = () => page.getByRole("button", { name: rx(a.addHeaderText) }).or(page.getByText(rx(a.addHeaderText))).first();
      if (!(await addHeader().count())) {
        // The new dialog keeps extra headers under "Other options".
        await domClick(page.getByRole("button", { name: rx(a.otherOptionsText) }).or(page.getByText(rx(a.otherOptionsText))).first());
        await sleep(600);
      }
      await domClick(addHeader());
      await sleep(800);
      const nameField = page.getByRole("combobox", { name: rx(a.headerNameCombobox) }).or(page.getByRole("textbox", { name: rx(a.headerNameCombobox) })).or(page.getByPlaceholder(rx("^" + a.headerNameCombobox + "$"))).first();
      await domClick(nameField);
      await nameField.pressSequentially(headerName, { delay: 20 });
      const opt = page.getByRole("option", { name: headerName, exact: true }).first();
      if (await opt.count()) await domClick(opt); else await page.keyboard.press("Enter");
      await sleep(400);
      const valueField = page.getByRole("textbox", { name: rx(a.headerValueTextbox) }).or(page.getByPlaceholder(rx(a.headerValueTextbox))).first();
      await domFill(valueField, headerValue);
      if (await page.getByText(/choose a header name/i).count()) throw new Error("header name was not accepted");
    });
  }
  await g("final-submit", async () => {
    // The dialog's own last button: the page header behind it also has an "Add" button (13 Dec 2026).
    const inDialog = page.getByRole("dialog").last().getByRole("button", { name: rx(a.finalSubmit) });
    await domClick((await inDialog.count()) ? inDialog.last() : page.getByRole("button", { name: rx(a.finalSubmit) }).last());
    await sleep(3000);
  });
}

async function connectIfNeeded(ctx: AdapterContext, name: string): Promise<Row | undefined> {
  const s = await ctx.session();
  const { rowSel } = await openList(ctx);
  // Same substring-match hazard as remove() (fixed above): hasText on a plain string matches
  // "name" as a prefix too, so this must resolve the exact row by parsed name, not loose hasText.
  const rowTexts = await readSel(s.page, rowSel);
  const rowIndex = rowTexts.findIndex((t) => parseRow(t)?.name === name);
  if (rowIndex >= 0) {
    const row = s.page.locator(rowSel).nth(rowIndex);
    const btn = row.getByRole("button", { name: rx(sel.add.rowConnectButton) });
    if (await btn.count()) { await domClick(btn.first()); await sleep(5000); }
  }
  return (await readRows(ctx)).find((r) => r.name === name);
}

export function claudeAdapter(): PlatformAdapter {
  const find = async (ctx: AdapterContext, name: string) => (await readRows(ctx)).find((r) => r.name === name);
  return {
    platform: "claude",
    async list(ctx) { return { names: (await readRows(ctx)).map((r) => r.name + (r.custom ? " (custom)" : "") + (r.connected ? "" : r.status ? ` [not connected: ${r.status}]` : " [not connected]")) }; },
    async probe(ctx) { const rows = await readRows(ctx); return { status: "ok", detail: `signed in; ${rows.length} connectors listed` }; },
    async verify(ctx, c): Promise<AdapterOutcome> {
      const r = await find(ctx, c.name);
      if (!r) return { status: "error", detail: `"${c.name}" is not registered on claude.ai` };
      return r.connected ? { status: "ok", detail: `"${c.name}" registered and Connected` } : { status: "error", detail: `"${c.name}" is registered but not Connected` };
    },
    async add(ctx, c, ifExisting): Promise<AdapterOutcome> {
      const existing = await find(ctx, c.name);
      if (existing) {
        if (ifExisting === "skip") return { status: "skipped", detail: `"${c.name}" already registered` };
        if (ifExisting === "fail") return { status: "error", detail: `"${c.name}" already registered` };
        const rm = await this.remove(ctx, c);
        if (rm.status === "error" || rm.status === "not-implemented") return rm;
      }
      try { await doAdd(ctx, c); } catch (e) { if (/connector with this URL already exists/.test((e as Error).message)) return { status: "error", detail: (e as Error).message.replace(/^claude-add-check-duplicate-url failed: /, "").replace(/ \(screenshot:.*$/, "") }; throw e; }
      const row = await connectIfNeeded(ctx, c.name);
      if (!row) return { status: "error", detail: `submitted, but "${c.name}" did not appear in the list` };
      return row.connected ? { status: "ok", detail: `"${c.name}" added and Connected` } : { status: "error", detail: `"${c.name}" added but not Connected` };
    },
    async update(ctx, c) { return this.add(ctx, c, "update"); },
    async remove(ctx, c): Promise<AdapterOutcome> {
      const row = await find(ctx, c.name);
      if (!row) return { status: "skipped", detail: `"${c.name}" not registered` };
      const s = await ctx.session();
      const page = s.page;
      const r = sel.remove;
      const g = async <T>(label: string, fn: () => Promise<T>): Promise<T> => {
        const res = await guarded(s, "claude-remove-" + label, ctx.redact, fn);
        if (process.env.CC_DEBUG) console.error(`[debug remove after ${label}] ` + JSON.stringify(await page.evaluate(() => ({ url: location.pathname.replace(/[0-9a-f-]{36}/, "<id>"), dialogs: [...document.querySelectorAll("[role=dialog],[role=alertdialog]")].map((d) => ({ role: d.getAttribute("role"), text: (d as HTMLElement).innerText.replace(/[\uE000-\uF8FF]/g, "").replace(/\s+/g, " ").slice(0, 300), buttons: [...d.querySelectorAll("button")].map((b) => b.innerText.trim().replace(/\s+/g, " ")) })) })).then((x) => JSON.parse(ctx.redact(JSON.stringify(x)))).catch((e) => ({ err: String(e) }))));
        return res;
      };
      await g("open-detail", async () => {
        const { rowSel } = await openList(ctx);
        const listHref = page.url();
        // hasText on a plain string is a SUBSTRING match - unsafe whenever one connector's name is a
        // prefix of another's (e.g. a production connector's name vs. its own "... TEST" tier
        // variant): it would pick whichever row DOM order puts first, regardless of which one was
        // asked for, and could delete the wrong connector outright. Confirmed live 2026-10-02: this
        // exact collision deleted a TEST-tier connector while trying to repair its production
        // counterpart. Use the same exact-name match parseRow()/find() already use elsewhere in this
        // file instead.
        const rowTexts = await readSel(page, rowSel);
        const rowIndex = rowTexts.findIndex((t) => parseRow(t)?.name === c.name);
        if (rowIndex < 0) throw new Error(`row for "${c.name}" not found (listed ${rowTexts.length} rows)`);
        const tr = page.locator(rowSel).nth(rowIndex);
        await tr.click();
        // The connector's own page has its own address (/yours/id/<id> on the old table page). A click that stays on the
        // list page is refused here, so Remove is never pressed on the list itself.
        await page.waitForURL((u) => u.href !== listHref, { timeout: 15000 });
        await sleep(1500);
        // guard against clicking the wrong connector's detail page
        const heading = (await page.locator("main").innerText()).replace(/[\uE000-\uF8FF]/g, " ");
        // Case/punctuation-insensitive: a connector in an error state can show the server's own name instead of the display name.
        // The row was already picked by exact name above, so this is only a second guard against a mis-click.
        // An errored connector's page shows its URL instead of its name (seen live): accept the connector's own host as well (host only, never the query).
        let host = ""; try { host = new URL(c.url).host.toLowerCase(); } catch { /* keep empty */ }
        if (!sameName(heading, c.name) && !(host && heading.toLowerCase().includes(host))) throw new Error(`opened a detail page that does not mention "${c.name}". Page text: ${heading.replace(/\s+/g, " ").slice(0, 300)}`);
      });
      await g("open-menu", async () => { await page.locator("main").getByRole("button", { name: rx(r.moreButton) }).first().click(); await sleep(800); });
      await g("click-remove", async () => { await page.getByRole("menuitem", { name: rx(r.removeMenuItem) }).first().click(); await sleep(1200); });
      await g("confirm", async () => {
        // Remove opens an ALERTDIALOG ("Remove <name>? ..." with Cancel / Remove), not a plain dialog.
        const dlg = page.getByRole("alertdialog").or(page.getByRole("dialog")).last();
        await dlg.waitFor({ timeout: 8000 });
        const text = (await dlg.innerText()).replace(/[\uE000-\uF8FF]/g, " ");
        if (!text.includes(c.name)) throw new Error(`confirmation dialog does not mention "${c.name}"; not confirming`);
        await domClick(dlg.getByRole("button", { name: rx(r.confirmButton) }).last());
        await sleep(2500);
      });
      const gone = !(await find(ctx, c.name));
      return gone ? { status: "ok", detail: `"${c.name}" removed` } : { status: "error", detail: `clicked Remove but "${c.name}" is still listed` };
    },
  };
}
