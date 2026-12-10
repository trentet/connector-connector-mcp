// @reqs ACCT-C01 ACCT-C06
import { describe, expect, it, vi } from "vitest";
import type { BrowserContext } from "patchright";
import { advanceOneStep, loadConsentSpec } from "../src/browser/googleConsent.js";
import { driveSignIn, loadSignInSpec } from "../src/browser/signin.js";

vi.mock("../src/browser/googleConsent.js", async (importOriginal) => {
  const original = await importOriginal<typeof import("../src/browser/googleConsent.js")>();
  return { ...original, advanceOneStep: vi.fn() };
});

function fixture({ closePopup = true, sessionAppears = true, error = "locator.count: Target page, context or browser has been closed" } = {}) {
  const email = "fixture@example.test";
  let closed = false, polls = 0;
  const popup = { isClosed: () => closed, url: () => "https://accounts.google.com/signin" };
  const main = {
    isClosed: () => false, url: () => "https://claude.ai/login",
    goto: vi.fn(async () => undefined), close: vi.fn(async () => undefined),
    evaluate: vi.fn(async () => ({ email_address: email })),
    getByRole: () => ({ first: () => ({ count: async () => 1, click: async () => undefined }) }),
  };
  const context = { newPage: async () => main, pages: () => [main, popup] } as unknown as BrowserContext;
  const hasSession = async () => closed && sessionAppears && ++polls > 7;
  vi.mocked(advanceOneStep).mockReset().mockImplementation(async () => { closed = closePopup; throw new Error(error); });
  const google = loadConsentSpec();
  return { run: () => driveSignIn({
    context, credential: { username: email, password: "fixture-only" }, email, hasSession,
    spec: { ...loadSignInSpec(), settleMs: 0, timeoutMs: 100 },
    google: { ...google, limits: { ...google.limits, settleMs: 1, maxSteps: 1 } },
  }), main, email };
}

describe("Google popup closure race", () => {
  it("waits past the action budget for a delayed Claude callback and confirms the actual account", async () => {
    const { run, main, email } = fixture();
    await expect(run()).resolves.toMatchObject({ status: "signed-in", confirmed: true, email });
    expect(main.evaluate).toHaveBeenCalled();
    expect(main.close).toHaveBeenCalled();
  });
  it("does not mistake a closed popup for a successful login without a session", async () => {
    const { run, main } = fixture({ sessionAppears: false });
    await expect(run()).rejects.toThrow(/sign-in did not finish/);
    expect(main.evaluate).not.toHaveBeenCalled();
  });
  it("does not suppress an identity failure even when a popup has closed", async () => {
    const { run } = fixture({ error: "ACCOUNT_MISMATCH: wrong account" });
    await expect(run()).rejects.toThrow(/ACCOUNT_MISMATCH/);
  });
  it("does not suppress a browser-close error while the Google popup is still open", async () => {
    const { run } = fixture({ closePopup: false });
    await expect(run()).rejects.toThrow(/Target page, context or browser has been closed/);
  });
});