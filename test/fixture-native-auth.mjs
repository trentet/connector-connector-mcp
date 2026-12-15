import { validateProcessEvidenceV2 } from './observer-attestation/process-evidence-v2.mjs';
// Fixture-only Windows Chromium startup mitigation. Chromium 541310282 / CL 8835492.
// Never imported by src/ or owner-session code.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
export const FIXTURE_FEATURES = Object.freeze(['AutofillAiWalletPrivatePasses', 'AutofillAmbientAutofill']);
const hash = value => createHash('sha256').update(value).digest('hex');
const fail = message => { throw new Error('WINDOWS_FIXTURE_NATIVE_AUTH: ' + message); };
const canonical = value => path.resolve(value).toLowerCase();

export function mergeFixtureArgs(args, defaults = []) {
  const disabled = [...defaults, ...FIXTURE_FEATURES];
  const result = [];
  for (const arg of args) {
    if (arg.startsWith('--disable-features=')) {
      disabled.push(...arg.slice('--disable-features='.length).split(',').filter(Boolean));
    } else {
      if (arg === '--disable-features' || arg === '--enable-features' || arg.startsWith('--enable-features=') && arg.slice('--enable-features='.length).split(',').some(f => FIXTURE_FEATURES.some(x => f.split(/[<:]/)[0] === x))) {
        fail('conflicting or malformed fixture feature switch');
      }
      if (/^--(?:user-data-dir|profile-directory)(?:=|$)/.test(arg)) fail('fixture may not select owner profile');
      result.push(arg);
    }
  }
  // Some Chromium revisions interpret duplicate switches by last value; emit exactly one.
  return [...result, '--disable-features=' + [...new Set(disabled)].join(',')];
}

// Inspect the installed pinned bundle rather than hard-coding a stale default list.
// Unknown syntax/packaging fails closed on Windows only.
export function extractPatchrightDefaults(bundle) {
  const section = bundle.match(/disabledFeatures\s*=\s*\[([\s\S]*?)\]\.filter\(Boolean\);\s*chromiumSwitches\s*=\s*\(options\)\s*=>\s*\[([\s\S]*?)\]\.filter\(Boolean\);/g);
  if (section?.length !== 1) fail('cannot uniquely identify Patchright default switch list');
  const match = section[0].match(/disabledFeatures\s*=\s*\[([\s\S]*?)\]\.filter\(Boolean\);\s*chromiumSwitches\s*=\s*\(options\)\s*=>\s*\[([\s\S]*?)\]\.filter\(Boolean\);/);
  if (!match[2].includes('"--disable-features=" + disabledFeatures.join(",")')) fail('unrecognized Patchright disable-features rendering');
  const data = match[1].replace(/^\s*\/\/.*$/gm, '').trim().replace(/,\s*$/, '');
  let names;
  try { names = JSON.parse('[' + data + ']'); } catch { fail('unrecognized Patchright disabled feature list'); }
  if (!Array.isArray(names) || !names.length || names.some(x => typeof x !== 'string' || !/^[A-Za-z0-9_-]+$/.test(x)) || new Set(names).size !== names.length) fail('invalid Patchright disabled feature list');
  return names;
}
export function patchrightLaunchOptions(opts, defaults) {
  if (opts.ignoreDefaultArgs != null && opts.ignoreDefaultArgs !== false) fail('fixture may not discard Patchright default switches');
  if (opts.channel) fail('fixture may not select installed browser channel');
  const merged = mergeFixtureArgs(opts.args ?? [], defaults);
  const original = '--disable-features=' + defaults.join(',');
  return { ...opts, args: merged, ignoreDefaultArgs: merged.at(-1) === original ? undefined : [original] };
}
export function patchrightFixtureState() {
  const core = fs.readFileSync(require.resolve('patchright-core/lib/coreBundle'));
  const pkg = require('patchright-core/package.json');
  return { defaults: extractPatchrightDefaults(core.toString('utf8')), coreSha256: hash(core), version: pkg.version };
}
export function resolveCacheChromium(exe, root) {
  if (!exe || !root) fail('an exact installed Playwright Chromium cache executable is required');
  const realRoot = fs.realpathSync(root);
  const realExe = fs.realpathSync(exe);
  const rel = path.relative(realRoot, realExe);
  if (!/^chromium-\d+[\\/](?:chrome-win64|chrome-win)[\\/]chrome\.exe$/i.test(rel) || !fs.statSync(realExe).isFile()) fail('browser is outside the real Playwright Chromium cache');
  return realExe;
}
export function nativeWindowsSnapshot() {
  // Read Security events and exact local account metadata; lack of access is not a clean observation.
  const command = String.raw`
$ErrorActionPreference='Stop'
$id=[Security.Principal.WindowsIdentity]::GetCurrent().Name
$parts=$id.Split('\')
if($parts.Length -ne 2 -or $parts[0] -ine $env:COMPUTERNAME -or $parts[1] -notmatch '^[A-Za-z0-9_. -]+$'){throw 'Exact local Windows identity not established'}
$name=$parts[1]
$acct=@(Get-CimInstance Win32_UserAccount -Filter ("Name='"+$name+"' AND LocalAccount=True"))
if($acct.Count -ne 1){throw 'Exact local account not uniquely established'}
$latest=Get-WinEvent -LogName Security -MaxEvents 1
$q="*[System[(EventID=4625 or EventID=4740)] and EventData[Data[@Name='TargetUserName']='$name']]"
$e=$null
try {$e=Get-WinEvent -LogName Security -FilterXPath $q -MaxEvents 1 -ErrorAction Stop} catch {if($_.FullyQualifiedErrorId -notlike 'NoMatchingEventsFound*'){throw}}
$policy=net accounts
if($LASTEXITCODE -ne 0){throw 'Local lockout policy read failed'}
$windowLine=@($policy|Where-Object {$_ -match '^Lockout observation window \(minutes\):\s+(\d+)\s*$'})
if($windowLine.Count -ne 1){throw 'Cannot prove lockout observation window'}
$window=[int]([regex]::Match($windowLine[0],'\d+\s*$').Value.Trim())
if($window -lt 1){throw 'Invalid lockout window'}
[pscustomobject]@{at=[DateTime]::UtcNow.ToString('o');identity=$id;host=$env:COMPUTERNAME;locked=[bool]$acct[0].Lockout;status=$acct[0].Status;securityRecord=$latest.RecordId;lastFailureRecord=if($e){$e.RecordId}else{0};lastFailureAt=if($e){$e.TimeCreated.ToUniversalTime().ToString('o')}else{$null};windowMinutes=$window}|ConvertTo-Json -Compress
`;
  try { return JSON.parse(execFileSync('powershell.exe', ['-NoProfile','-NonInteractive','-Command',command], { stdio: ['ignore','pipe','pipe'], encoding: 'utf8', windowsHide: true, timeout: 20000 })); } catch { fail('native security event/account/policy observation unavailable'); }
}
export function requireCleanSnapshot(snapshot, now = Date.now()) {
  const at = Date.parse(snapshot?.at);
  const failure = snapshot?.lastFailureAt == null ? null : Date.parse(snapshot.lastFailureAt);
  if (!snapshot?.identity || !snapshot?.host || snapshot.locked !== false || snapshot.status !== 'OK' || !Number.isSafeInteger(snapshot.securityRecord) || !Number.isSafeInteger(snapshot.lastFailureRecord) || !Number.isInteger(snapshot.windowMinutes) || snapshot.windowMinutes < 1 || !Number.isFinite(at) || at > now + 5000 || now - at > 30000 || (failure !== null && (!Number.isFinite(failure) || at - failure < snapshot.windowMinutes * 60_000))) fail('native account or full lockout observation window is not clean');
  return snapshot;
}
export function fixtureIdentity(executablePath, mode, state) {
  return { mode, executablePath, browserSha256: hash(fs.readFileSync(executablePath)), patchrightVersion: state.version, coreSha256: state.coreSha256, flags: mode === 'patchright' ? mergeFixtureArgs([], state.defaults).at(-1) : mergeFixtureArgs([]).at(-1) };
}
export function validateWindowsProof(proof, current, expected, now=Date.now()) {
  requireCleanSnapshot(current, now);
  const before = proof?.before, after = proof?.after;
  const beforeTime = Date.parse(before?.at), afterTime = Date.parse(after?.at);
  if (proof?.schema !== 2 || proof?.mode !== expected.mode || canonical(proof?.executablePath ?? '') !== canonical(expected.executablePath)
      || proof?.browserSha256 !== expected.browserSha256 || proof?.patchrightVersion !== expected.patchrightVersion || proof?.coreSha256 !== expected.coreSha256 || proof?.flags !== expected.flags
      || proof?.launches !== 1 || proof?.browserExited !== true || proof?.observedProcessCount !== 1 || proof?.observedFlags !== expected.flags || canonical(proof?.observedExecutablePath ?? '') !== canonical(expected.executablePath) || !before || !after || before.host !== current.host || after.host !== current.host || before.identity !== current.identity || after.identity !== current.identity
      || before.locked !== false || after.locked !== false || before.status !== 'OK' || after.status !== 'OK' || before.lastFailureRecord !== after.lastFailureRecord || after.lastFailureRecord !== current.lastFailureRecord || before.lastFailureAt !== after.lastFailureAt || after.lastFailureAt !== current.lastFailureAt || before.windowMinutes !== after.windowMinutes || after.windowMinutes !== current.windowMinutes
      || !Number.isFinite(beforeTime) || !Number.isFinite(afterTime) || afterTime - beforeTime < 15000 || afterTime > now || now - afterTime > 60 * 60_000
      || after.securityRecord < before.securityRecord || current.securityRecord < after.securityRecord) fail('missing, stale, mismatched or unsafe exact one-launch observation proof');
  validateProcessEvidenceV2(proof);
  requireCleanSnapshot(before, beforeTime);
  requireCleanSnapshot(after, afterTime);
  return true;
}
export function windowsFixtureProofDir(explicit, homeDir = os.homedir()) {
  if (explicit !== undefined) {
    if (!explicit || !path.win32.isAbsolute(explicit)) fail('explicit native fixture proof directory must be an absolute Windows path');
    return path.win32.normalize(explicit);
  }
  if (!homeDir || !path.win32.isAbsolute(homeDir)) fail('exact absolute Windows user home unavailable for fixture proof');
  return path.win32.join(homeDir, 'AppData', 'Local', 'HELM', 'cc-fixture-native-auth', 'proof');
}
export function preflightWindowsFixture(executablePath, mode, state) {
  const proofDir = windowsFixtureProofDir(process.env.CC_WINDOWS_FIXTURE_NATIVE_AUTH_PROOF_DIR);
  const expected = fixtureIdentity(executablePath, mode, state);
  let proof;
  try { proof = JSON.parse(fs.readFileSync(path.join(proofDir, mode + '.json'), 'utf8')); } catch { fail('cannot read exact native fixture observation proof'); }
  validateWindowsProof(proof, nativeWindowsSnapshot(), expected);
  return expected;
}
