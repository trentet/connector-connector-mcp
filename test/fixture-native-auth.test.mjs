import { syntheticV2 } from './observer-attestation/synthetic-process-evidence-v2.mjs';
import assert from 'node:assert/strict';
import { test } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { extractPatchrightDefaults, FIXTURE_FEATURES, mergeFixtureArgs, patchrightLaunchOptions, requireCleanSnapshot, resolveCacheChromium, validateWindowsProof, windowsFixtureProofDir } from './fixture-native-auth.mjs';
import { scanFixtureLaunches, assertGuardedFixtures } from './support/check-fixture-browser-coverage.mjs';

const arg = values => '--disable-features=' + values.join(',');
const defaults = ['DefaultOne','DefaultTwo'];
test('TC-G003-FIXTURE-01 single merged flag preserves Patchright defaults and caller disables, deduplicates', () => {
  const opts = patchrightLaunchOptions({ executablePath:'fixture.exe', headless:true,args:['--no-sandbox',arg(['DefaultOne','CallerFeature']),arg(FIXTURE_FEATURES)] }, defaults);
  assert.deepEqual(opts.ignoreDefaultArgs, [arg(defaults)]);
  assert.deepEqual(opts.args, ['--no-sandbox',arg([...defaults,...FIXTURE_FEATURES,'CallerFeature'])]);
  assert.equal(opts.executablePath,'fixture.exe');
  assert.equal(opts.headless,true);
});
test('raw flags preserve arguments and merge only two upstream fixture features', () => {
  assert.deepEqual(mergeFixtureArgs(['--headless=new','--no-sandbox']), ['--headless=new','--no-sandbox',arg(FIXTURE_FEATURES)]);
  assert.deepEqual(mergeFixtureArgs(mergeFixtureArgs(['--headless=new'])), mergeFixtureArgs(['--headless=new']));
});
test('conflicting native-probe feature enable or profile selector fails closed', () => {
  for(const bad of ['--enable-features='+FIXTURE_FEATURES[0], '--enable-features='+FIXTURE_FEATURES[1]+'<Study', '--enable-features='+FIXTURE_FEATURES[0]+':param', '--enable-features', '--disable-features', '--user-data-dir=C:/owner','--profile-directory=Default']) assert.throws(()=>mergeFixtureArgs([bad]),/WINDOWS_FIXTURE_NATIVE_AUTH/);
  assert.throws(()=>patchrightLaunchOptions({ignoreDefaultArgs:true},defaults),/default switches/);
  assert.throws(()=>patchrightLaunchOptions({channel:'chrome'},defaults),/installed browser/);
});
test('extract only uniquely recognized installed bundle default disabled feature list', () => {
  const bundle='disabledFeatures = [\n // upstream comment\n "DefaultOne",\n "DefaultTwo"\n].filter(Boolean);\n chromiumSwitches = (options) => [ "--disable-features=" + disabledFeatures.join(",") ].filter(Boolean);';
  assert.deepEqual(extractPatchrightDefaults(bundle), defaults);
  assert.throws(()=>extractPatchrightDefaults(bundle+bundle),/uniquely/);
  assert.throws(()=>extractPatchrightDefaults(bundle.replace('disabledFeatures.join(",")','different')),/rendering/);
});
test('resolve real bundled cache file, reject other browser and symlink escape', () => {
  const temp=fs.mkdtempSync(path.join(os.tmpdir(),'fixture-guard-'));
  try {
    const root=path.join(temp,'cache'); const p=path.join(root,'chromium-1243','chrome-win64','chrome.exe');
    fs.mkdirSync(path.dirname(p),{recursive:true}); fs.writeFileSync(p,'fixture');
    const installed=path.join(temp,'installed.exe'); fs.writeFileSync(installed,'owner');
    assert.equal(resolveCacheChromium(p,root),fs.realpathSync(p));
    assert.throws(()=>resolveCacheChromium(installed,root),/outside/);
    const link=path.join(root,'chromium-1248','chrome-win64','chrome.exe');
    fs.mkdirSync(path.dirname(link),{recursive:true});
    if(process.platform!=='win32') {fs.symlinkSync(installed,link); assert.throws(()=>resolveCacheChromium(link,root),/outside/);}
  } finally {fs.rmSync(temp,{recursive:true,force:true});}
});
const T=Date.parse('2026-12-15T07:45:00Z');
const snapshot=(at=T)=>({at:new Date(at).toISOString(),identity:'W540\\Trent',host:'W540',locked:false,status:'OK',securityRecord:10,lastFailureRecord:2,lastFailureAt:new Date(T-30*60_000).toISOString(),windowMinutes:10});
const expected={mode:'patchright',executablePath:'fixture.exe',browserSha256:'a',patchrightVersion:'1.63.0',coreSha256:'b',flags:arg(FIXTURE_FEATURES)};
const proof=syntheticV2({schema:1,...expected,launches:1,browserExited:true,observedProcessCount:1,observedFlags:expected.flags,observedExecutablePath:expected.executablePath,before:snapshot(T-30000),after:snapshot(T-10000)});
test('clean exact one-launch native proof passes',()=>assert.equal(validateWindowsProof(proof,snapshot(),expected,T),true));
test('fail closed for unclean, locked, stale, missing or malformed current observation',()=>{
  for(const bad of [undefined,{...snapshot(),locked:true},{...snapshot(),status:'Degraded'},{...snapshot(),lastFailureAt:new Date(T-599999).toISOString()},{...snapshot(),windowMinutes:undefined},{...snapshot(),securityRecord:undefined},snapshot(T-31000)]) assert.throws(()=>requireCleanSnapshot(bad,T),/observation window/);
});
test('TC-G003-FIXTURE-02 fail closed on changed native event, host, binary, feature flags, proof age, mode or launch count',()=>{
  for(const bad of [{...proof,launches:2},{...proof,browserExited:false},{...proof,after:{...proof.after,lastFailureRecord:3}},{...proof,before:{...proof.before,identity:'other'}},{...proof,flags:'wrong'},{...proof,browserSha256:'c'},{...proof,mode:'raw'},{...proof,after:snapshot(T-61*60000)},undefined]) assert.throws(()=>validateWindowsProof(bad,snapshot(),expected,T),/observation proof/);
  assert.throws(()=>validateWindowsProof(proof,{...snapshot(),lastFailureRecord:3},expected,T),/observation proof/);
});

test('TC-G003-FIXTURE-03 real fixture scan refuses direct launch or raw import before collection',()=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'cc-fixture-ast-'));
 try {
  fs.writeFileSync(path.join(root,'bad.test.ts'),"import {chromium} from 'patchright'; chromium.launch();");
  fs.writeFileSync(path.join(root,'bad2.test.ts'),"import {openSession} from '../src/browser/chrome.js'; openSession({});");
  fs.writeFileSync(path.join(root,'good.test.ts'),"import {launchFixtureChromium} from './fixture-browser.mjs'; launchFixtureChromium({headless:true});");
  const problems=scanFixtureLaunches(root);assert.equal(problems.length,2);assert.throws(()=>assertGuardedFixtures(root),/direct browser launch/);
  fs.rmSync(path.join(root,'bad.test.ts'));fs.rmSync(path.join(root,'bad2.test.ts'));assert.doesNotThrow(()=>assertGuardedFixtures(root));
 } finally {fs.rmSync(root,{recursive:true,force:true});}
});

test('TC-G003-FIXTURE-02 proof directory defaults to exact user home, explicit override must be absolute', () => {
  const home = 'C:/Users/FixtureRunner';
  assert.equal(windowsFixtureProofDir(undefined, home), path.win32.join(home, 'AppData','Local','HELM','cc-fixture-native-auth','proof'));
  assert.equal(windowsFixtureProofDir('D:/isolated/proof', home), path.win32.normalize('D:/isolated/proof'));
  for (const invalid of ['', 'relative']) assert.throws(() => windowsFixtureProofDir(invalid, home), /absolute Windows path/);
  assert.throws(() => windowsFixtureProofDir(undefined,'relative'), /absolute Windows user home/);
});
