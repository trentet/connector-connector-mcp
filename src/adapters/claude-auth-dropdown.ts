// New Claude sign-in method selector, captured 2026-12-14 on the named account.
// No submitted form, credential, or network calls are part of this selector helper.
import type { Locator, Page } from "patchright";
import { domFill, sleep } from "../browser/dom.js";
import type { ResolvedConnector } from "./types.js";

const norm = (s: string) => s.trim().replace(/\s+/g, " ");
async function visibleMatches(nodes: Locator, matches: (s: string) => boolean): Promise<Locator[]> {
  const result: Locator[] = [];
  for (let i = 0; i < await nodes.count(); i++) {
    const node = nodes.nth(i);
    if (await node.isVisible() && matches(norm(await node.innerText()))) result.push(node);
  }
  return result;
}
async function exact(nodes: Locator, text: string, problem: string): Promise<Locator> {
  const found = await visibleMatches(nodes, s => s === text);
  if (found.length !== 1) throw new Error(problem);
  return found[0];
}
const options = "[role=option],[role=menuitem],[role=menuitemradio],option";
const methodText = {
  header: ["API key", "API key Claude sends your key with every request."],
  none: ["No sign-in", "No sign-in For servers that work without an account or key."],
  oauth: ["OAuth", "OAuth You sign in to the service with your own account."],
} as const;
const supportedHeaders = ["x-api-key", "api-key", "x-api-token", "x-auth-token"] as const;

/** Only exact, observed controls are allowed. False means the legacy UI has no dropdown. */
export async function configureClaudeAuthDropdown(page: Page, dialog: Locator, c: ResolvedConnector): Promise<boolean> {
  const combos = () => dialog.locator("button[role=combobox]");
  const visible = await visibleMatches(combos(), () => true);
  if (!visible.length) return false;
  if (visible.length !== 1 || norm(await visible[0].innerText()) !== "Detect when connecting")
    throw new Error("Unrecognized or ambiguous Claude auth dropdown; registration stopped");
  const [method, option] = methodText[c.def.auth.mode];
  const headerName = c.def.auth.headerName?.toLowerCase();
  if (c.def.auth.mode === "header" &&
      (!headerName || !c.headerValue || !supportedHeaders.some(x => x === headerName)))
    throw new Error("Claude auth header has no verified dropdown mapping or value; registration stopped");
  await visible[0].click({ timeout: 5000 });
  await sleep(350);
  await (await exact(page.locator(options), option, "Claude sign-in option missing or ambiguous")).click({ timeout: 5000 });
  await sleep(350);
  await exact(combos(), method, "Claude selected sign-in method not verified");
  if (c.def.auth.mode !== "header") return true;
  const send = await exact(combos(), "Authorization: Bearer", "Claude Send as control missing or ambiguous");
  await send.click({ timeout: 5000 });
  await sleep(350);
  await (await exact(page.locator(options), headerName!, "Claude exact header option missing or ambiguous")).click({ timeout: 5000 });
  await sleep(350);
  await exact(combos(), headerName!, "Claude selected header not verified");
  const field = dialog.locator('input[type=password][placeholder="Paste your API key"]');
  if (await field.count() !== 1 || !await field.isVisible()) throw new Error("Claude API key field missing or ambiguous");
  await domFill(field, c.headerValue!);
  if (await field.inputValue() !== c.headerValue) throw new Error("Claude API key input not verified");
  return true;
}
