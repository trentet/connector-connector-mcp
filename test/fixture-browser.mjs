// Shared local fixture launch path. Never used for production or live accounts.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'patchright';
import { mergeFixtureArgs, patchrightFixtureState, patchrightLaunchOptions, preflightWindowsFixture, resolveCacheChromium } from './fixture-native-auth.mjs';

function cachePath(root) {
  if (!root || !fs.existsSync(root)) return undefined;
  const dir = fs.readdirSync(root).filter(d => /^chromium-\d+$/.test(d)).sort().at(-1);
  if (!dir) return undefined;
  return ['chrome-linux/chrome','chrome-linux64/chrome','chrome-win64/chrome.exe','chrome-win/chrome.exe'].map(p => path.join(root,dir,p)).find(p => fs.existsSync(p));
}
export function fixtureBrowserPath(mode = 'patchright') {
  if (process.platform !== 'win32') return process.env.CC_TEST_CHROME ?? cachePath(process.env.PLAYWRIGHT_BROWSERS_PATH || '/opt/pw-browsers');
  const root = process.env.PLAYWRIGHT_BROWSERS_PATH || path.join(os.homedir(),'AppData','Local','ms-playwright');
  return resolveCacheChromium(process.env.CC_TEST_CHROME ?? chromium.executablePath(), root);
}
export function launchFixtureChromium(options = {}) {
  const executablePath = fixtureBrowserPath('patchright');
  if (process.platform !== 'win32') return chromium.launch({ ...options, executablePath });
  const state = patchrightFixtureState();
  const opts = patchrightLaunchOptions({ ...options, executablePath }, state.defaults);
  // Throw synchronously: existing optional-browser catch/skip cannot swallow this safety refusal.
  preflightWindowsFixture(executablePath, 'patchright', state);
  return chromium.launch(opts);
}
export function fixtureRawArguments(args) {
  if (process.platform !== 'win32') return args;
  const exe = fixtureBrowserPath('raw');
  if (!exe) throw new Error('Windows raw browser fixture not configured');
  preflightWindowsFixture(exe, 'raw', patchrightFixtureState());
  return mergeFixtureArgs(args.split(/\s+/).filter(Boolean)).join(' ');
}
export function checkRawFixtureLaunch() {
  if (process.platform !== 'win32') return;
  const exe = fixtureBrowserPath('raw');
  if (fs.realpathSync(process.env.CC_CHROME_PATH).toLowerCase() !== exe.toLowerCase()) throw new Error('raw fixture browser executable changed');
  const args = process.env.CC_CHROME_EXTRA_ARGS?.split(/\s+/).filter(Boolean) ?? [];
  if (JSON.stringify(args) !== JSON.stringify(mergeFixtureArgs(args))) throw new Error('raw fixture browser launch flags changed');
  preflightWindowsFixture(exe, 'raw', patchrightFixtureState());
}
