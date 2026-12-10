import type { BrowserContext, Page } from "patchright";

/** Chrome's Google account chooser is native browser UI, not a page element. Never act on other dialogs or providers. */
export interface FedCmAccount { email: string; idpConfigUrl: string; idpLoginUrl: string }
export function googleAccountIndex(accounts: readonly FedCmAccount[], expectedEmail: string | undefined): number {
  if (!expectedEmail || accounts.length !== 1) return -1;
  const a = accounts[0];
  const google = (s: string) => { try { const u = new URL(s); return u.protocol === "https:" && u.hostname === "accounts.google.com"; } catch { return false; } };
  return a.email.toLowerCase() === expectedEmail.toLowerCase() && google(a.idpConfigUrl) && google(a.idpLoginUrl) ? 0 : -1;
}

export async function watchGoogleAccountChooser(context: BrowserContext, page: Page, expectedEmail: string | undefined, log: (line: string) => void): Promise<() => Promise<void>> {
  if (!expectedEmail || typeof context.newCDPSession !== "function") return async () => {};
  const s = await context.newCDPSession(page).catch(() => undefined);
  if (!s) return async () => {};
  let active = true;
  s.on("FedCm.dialogShown", async (e) => {
    if (!active || e.dialogType !== "AccountChooser" || page.isClosed()) return;
    try {
      if (new URL(page.url()).origin !== "https://claude.ai") return;
      const accountIndex = googleAccountIndex(e.accounts, expectedEmail);
      if (accountIndex < 0) { log("Native Google account chooser did not show exactly the requested account; no selection made"); return; }
      await s.send("FedCm.selectAccount", { dialogId: e.dialogId, accountIndex });
      log("Selected the exact requested Google account in Chrome's account chooser");
    } catch { log("Native Google account selection did not complete; waiting for sign-in"); }
  });
  try { await s.send("FedCm.enable", { disableRejectionDelay: false }); }
  catch { await s.detach().catch(() => undefined); return async () => {}; }
  return async () => { active = false; await s.detach().catch(() => undefined); };
}