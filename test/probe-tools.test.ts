// Diagnostic probe tools run only against an in-process fixture browser; no live browser or network is used.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ session: null as any, opened: 0, closed: 0, credential: true }));

vi.mock("../dist/browser/chrome.js", () => ({
  openSession: async () => { state.opened++; return state.session; },
  snapshot: async (page: any) => ({ title: await page.title() }),
}));
vi.mock("../dist/core/vaultClient.js", () => ({
  getCredential: async () => state.credential ? { username: "fixture@example.invalid", password: "fixture-password" } : null,
  waitForCredential: async () => ({ password: "123456" }),
  deleteCredential: async () => {},
}));
vi.mock("../dist/core/redact.js", () => ({
  Redactor: class { add() {} redact(x: unknown) { return String(x).split("fixture-password").join("<REDACTED>"); } },
}));
vi.mock("../dist/core/registry.js", () => ({
  loadRegistry: () => ({ connectors: [{ id: "fixture", url: "https://fixture.invalid/mcp", urlByPlatform: { grok: "https://fixture.invalid/mcp" }, auth: { headerName: "Authorization", headerValue: "fixture-header" } }] }),
}));
vi.mock("../dist/core/secrets.js", () => ({ resolve: async (x: string) => x }));

const root = process.cwd();
let tmp: string;

// A deterministic in-process browser and DOM. Evaluating callbacks here also measures the code those callbacks run.
function fakeElement(text = "cc-selftest\nConnected\nRemove connector"): any {
  const el: any = {
    innerText: text, textContent: text, tagName: "BUTTON", id: "fixture", className: "fixture",
    offsetWidth: 100, offsetHeight: 20, scrollHeight: 200, clientHeight: 100, scrollTop: 0,
    value: "", type: "text", name: "fixture", placeholder: "My Connector", disabled: false,
    href: "https://fixture.invalid/connectors", checked: false, role: "button",
    attributes: [], children: [], options: [],
    getAttribute: (n: string) => n === "href" ? "/connectors" : n === "aria-label" ? "Remove connector" : n === "role" ? "button" : null,
    hasAttribute: () => false,
    closest: () => null,
    getBoundingClientRect: () => ({ x: 0, y: 0, top: 0, left: 0, right: 100, bottom: 20, width: 100, height: 20 }),
    matches: () => false,
  };
  el.parentElement = null;
  el.querySelector = () => el;
  el.querySelectorAll = () => [fakeChild()];
  return el;
}
function fakeChild(): any {
  const e: any = {
    innerText: "Remove connector", textContent: "Remove connector", tagName: "BUTTON", className: "fixture",
    offsetWidth: 100, offsetHeight: 20, scrollHeight: 200, clientHeight: 100,
    getAttribute: () => null, closest: () => null, querySelectorAll: () => [], querySelector: () => null,
    getBoundingClientRect: () => ({ x: 0, y: 0, top: 0, left: 0, right: 100, bottom: 20, width: 100, height: 20 }),
  };
  return e;
}

function withDom<T>(fn: () => T): T {
  const el = fakeElement();
  const gmail = fakeElement("Gmail\nConnected");
  const doc = {
    body: el, documentElement: el, title: "Fixture",
    querySelector: () => el,
    querySelectorAll: () => [el, gmail],
    getElementById: () => el,
  };
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const values: Record<string, unknown> = {
    document: doc,
    location: { pathname: "/connectors", search: "", href: "https://chatgpt.com/connectors", origin: "https://chatgpt.com" },
    window: { innerWidth: 1200, innerHeight: 800 },
    getComputedStyle: () => ({ overflowY: "auto", display: "block", visibility: "visible" }),
  };
  for (const [k, v] of Object.entries(values)) {
    saved.set(k, Object.getOwnPropertyDescriptor(globalThis, k));
    Object.defineProperty(globalThis, k, { value: v, configurable: true, writable: true });
  }
  try { return fn(); }
  finally {
    for (const [k, d] of saved) {
      if (d) Object.defineProperty(globalThis, k, d);
      else delete (globalThis as any)[k];
    }
  }
}

function mockPage(mode: string, calls: string[]): any {
  let current = "https://chatgpt.com/plugins";
  const make = (label: string): any => new Proxy(function () {}, {
    get(_t, prop) {
      if (prop === "then") return undefined;
      if (prop === Symbol.toPrimitive) return () => label;
      if (prop === Symbol.iterator) return undefined;
      const p = String(prop);
      if (p === "keyboard" || p === "mouse") return make(p);
      if (["locator", "getByRole", "getByText", "getByLabel", "getByPlaceholder", "first", "last", "nth", "filter", "or", "and"].includes(p)) {
        return (...args: any[]) => make(label + "." + p + "(" + String(args[0] ?? "") + ")");
      }
      return async (...args: any[]) => {
        calls.push(p);
        if (p === "goto") {
          if (mode === "failure") throw new Error("fixture navigation failed");
          current = String(args[0]);
          return null;
        }
        if (p === "url") return current;
        if (p === "title") return "Fixture";
        if (p === "count") return 1;
        if (p === "isDisabled") return false;
        if (p === "isVisible") return true;
        if (p === "innerText" || p === "textContent") return "cc-selftest Connected";
        if (p === "inputValue") return "fixture";
        if (p === "evaluate" || p === "waitForFunction") return withDom(() => typeof args[0] === "function" ? args[0](p === "evaluate" && label !== "page" ? fakeElement() : args[1], args[1]) : undefined);
        if (p === "evaluateAll" || p === "$$eval") {
          const fn = p === "$$eval" ? args[1] : args[0];
          return withDom(() => fn([fakeElement(), fakeElement("Gmail")]));
        }
        return undefined;
      };
    },
  });
  const page = make("page");
  return new Proxy(page, {
    get(t, p) {
      if (p === "url") return () => current;
      return Reflect.get(t, p);
    },
  });
}

async function runProbe(file: string, mode: "fixture" | "failure" | "refuse" | "missing") {
  const calls: string[] = [];
  const proxyPage = mockPage(mode, calls);
  state.opened = 0; state.closed = 0;
  state.credential = mode !== "missing";
  state.session = {
    page: proxyPage,
    context: { waitForEvent: async () => null, pages: () => [proxyPage] },
    close: async () => { state.closed++; },
  };
  const logs: string[] = [];
  const exits: number[] = [];
  const argv = process.argv;
  const realTimeout = globalThis.setTimeout;
  const spies = [
    vi.spyOn(console, "log").mockImplementation((...a: unknown[]) => { logs.push(a.map(String).join(" ")); }),
    vi.spyOn(console, "error").mockImplementation((...a: unknown[]) => { logs.push(a.map(String).join(" ")); }),
    vi.spyOn(process, "exit").mockImplementation(((code?: number) => { exits.push(Number(code ?? 0)); throw new Error("fixture exit " + code); }) as never),
    vi.spyOn(globalThis, "setTimeout").mockImplementation(((fn: any, _ms?: number, ...args: any[]) => realTimeout(fn, 0, ...args)) as any),
  ];
  const fetched: string[] = [];
  vi.stubGlobal("fetch", async (url: string) => {
    fetched.push(String(url));
    if (mode === "failure") throw new Error("fixture fetch failed");
    return new Response("fixture response", { status: 200, headers: { "content-type": "application/json" } });
  });
  let error: unknown;
  try {
    const args = file === "server-probe.mjs" ? ["registry.json", "fixture"] : [mode === "refuse" ? "real-connector" : "cc-selftest"];
    process.argv = [argv[0], file, ...args];
    if (file === "probe.mjs") process.argv = [argv[0], file, "grok"];
    vi.resetModules();
    await import(/* @vite-ignore */ pathToFileURL(path.join(root, "tools", "probe", file)).href);
  } catch (e) { error = e; }
  finally {
    process.argv = argv;
    for (const s of spies) s.mockRestore();
    vi.unstubAllGlobals();
  }
  return { logs, exits, error, fetched, opened: state.opened, closed: state.closed };
}

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cc-probe-test-"));
  fs.cpSync(path.join(root, "data"), path.join(tmp, "data"), { recursive: true });
  fs.mkdirSync(path.join(tmp, "artifacts"));
  process.chdir(tmp);
});

afterAll(async () => {
  process.chdir(root);
  if (tmp) fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const files = fs.readdirSync(path.join(root, "tools", "probe")).filter((f) => f.endsWith(".mjs")).sort();

describe("diagnostic probe tools with an isolated browser", () => {
  for (const file of files) {
    for (const mode of ["fixture", "failure"] as const) {
      it(file + " reports its result and closes its session (" + mode + ")", async () => {
        const r = await runProbe(file, mode);
        if (file === "server-probe.mjs") {
          expect(r.error).toBeUndefined();
          expect(r.fetched.length).toBe(7);
          expect(r.logs.join("\n")).toContain(mode === "failure" ? "fixture fetch failed" : "fixture response");
        } else {
          expect(r.opened).toBe(1);
          expect(r.closed).toBe(1);
          expect(r.logs.join("\n")).not.toContain("fixture-password");
        }
      }, 30000);
    }
  }
  for (const file of ["claude-remove-click-probe.mjs", "grok-remove-probe.mjs", "chatgpt-remove-probe.mjs"]) {
    it(file + " refuses a connector that is not a throwaway", async () => {
      const r = await runProbe(file, "refuse");
      expect(r.exits).toEqual([2]);
      expect(r.opened).toBe(0);
    });
  }
  for (const file of ["chatgpt-login-probe.mjs", "grok-login-probe.mjs"]) {
    it(file + " stops before opening a browser when the credential is missing", async () => {
      const r = await runProbe(file, "missing");
      expect(r.exits).toEqual([1]);
      expect(r.opened).toBe(0);
    });
  }
});
