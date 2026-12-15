// Shared fixture-only entry points for the production raw browser mechanism.
import { launchChrome, openSession } from "../src/browser/chrome.js";
import { checkRawFixtureLaunch } from "./fixture-browser.mjs";

export function launchFixtureRaw(...args: Parameters<typeof launchChrome>) {
  checkRawFixtureLaunch();
  return launchChrome(...args);
}
export function openFixtureRaw(...args: Parameters<typeof openSession>) {
  checkRawFixtureLaunch();
  return openSession(...args);
}
