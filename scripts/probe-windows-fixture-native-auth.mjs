// One disposable browser launch only. Run with separate active native-security observer.
// A proof is written only after exact-account native records remain unchanged.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { chromium } from 'patchright';
import { fixtureIdentity, mergeFixtureArgs, nativeWindowsSnapshot, patchrightFixtureState, patchrightLaunchOptions, requireCleanSnapshot, resolveCacheChromium, validateWindowsProof } from '../test/fixture-native-auth.mjs';

const [mode, proofDir] = process.argv.slice(2);
if (process.platform !== 'win32' || !['patchright','raw'].includes(mode) || !proofDir) throw new Error('Usage (Windows only): node scripts/probe-windows-fixture-native-auth.mjs patchright|raw <dedicated proof dir>');
const out = path.resolve(proofDir, mode+'.json');
fs.mkdirSync(path.dirname(out), { recursive:true });
if(fs.existsSync(out)) throw new Error('Refusing to replace existing one-launch observation proof');
const root=process.env.PLAYWRIGHT_BROWSERS_PATH || path.join(os.homedir(),'AppData','Local','ms-playwright');
const exe=resolveCacheChromium(process.env.CC_TEST_CHROME ?? chromium.executablePath(),root);
const state=patchrightFixtureState();
const expected=fixtureIdentity(exe,mode,state);
const before=requireCleanSnapshot(nativeWindowsSnapshot());
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
let browser, child, profile, exited, browserExited=false, observed;
const marker='--cc-native-auth-fixture-probe='+randomUUID();
try {
  if(mode==='patchright') {
    browser=await chromium.launch(patchrightLaunchOptions({executablePath:exe,headless:true,args:[marker]},state.defaults));
  } else {
    profile=fs.mkdtempSync(path.join(os.tmpdir(),'cc-native-auth-probe-'));
    const args=mergeFixtureArgs([marker,'--headless=new','--no-sandbox','--disable-gpu','--no-first-run','--no-default-browser-check','--disable-background-networking','--disable-sync','--disable-component-update','--disable-default-apps','--no-pings','--metrics-recording-only']);
    child=spawn(exe,[...args,'--user-data-dir='+profile,'--remote-debugging-port=0','about:blank'],{windowsHide:true,stdio:'ignore'});
    exited=new Promise(resolve=>{child.once('exit',resolve);child.once('error',resolve);});
    const devtools=path.join(profile,'DevToolsActivePort');
    for(let n=0;n<60&&!fs.existsSync(devtools);n++){if(child.exitCode!==null)throw new Error('raw disposable Chromium exited prematurely');await sleep(500);}
    if(!fs.existsSync(devtools))throw new Error('raw disposable Chromium CDP startup timed out');
    const port=Number(fs.readFileSync(devtools,'utf8').split(/\r?\n/)[0]);
    if(!Number.isInteger(port)||port<1||port>65535)throw new Error('invalid disposable CDP port');
    browser=await chromium.connectOverCDP('http://127.0.0.1:'+port);
  }
  const page=await browser.newPage();
  await page.setContent('<title>Disposable local fixture</title><body>fixture</body>');
  if(await page.title()!=='Disposable local fixture') throw new Error('local fixture unreadable');
  const response=JSON.parse(execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',`$ErrorActionPreference='Stop'; $rows=@(Get-CimInstance Win32_Process -Filter "Name='chrome.exe'"|Where-Object {$_.CommandLine -like '*${marker}*' -and $_.CommandLine -notmatch '--type='}|Select-Object ProcessId,ExecutablePath,CommandLine); ConvertTo-Json -InputObject $rows -Compress`],{windowsHide:true,encoding:'utf8',timeout:20000}));
  if(!Array.isArray(response)||response.length!==1||path.resolve(response[0].ExecutablePath).toLowerCase()!==path.resolve(exe).toLowerCase()) throw new Error('unique exact launched fixture executable not observed');
  const observedFlags=response[0].CommandLine.match(/--disable-features=[^"\s]+/g);
  if(observedFlags?.length!==1||observedFlags[0]!==expected.flags) throw new Error('actual merged fixture flags not observed');
  observed={observedProcessCount:1,observedFlags:observedFlags[0],observedExecutablePath:response[0].ExecutablePath};
  if(mode==='raw') {
    await (await browser.newBrowserCDPSession()).send('Browser.close').catch(()=>{});
    await Promise.race([exited,sleep(15000)]);
    if(child.exitCode===null) throw new Error('raw disposable browser did not exit');
  } else await browser.close();
  browserExited=true;
} finally {
  if(browser&&!browserExited) await browser.close().catch(()=>{});
  if(child&&child.exitCode===null&&child.pid) {const killer=spawn('taskkill',['/T','/F','/PID',String(child.pid)],{windowsHide:true,stdio:'ignore'});await new Promise(r=>killer.once('exit',r));}
  if(profile)fs.rmSync(profile,{recursive:true,force:true});
}
await sleep(20000);
const remaining=JSON.parse(execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',`$ErrorActionPreference='Stop'; $rows=@(Get-CimInstance Win32_Process -Filter "Name='chrome.exe'"|Where-Object {$_.CommandLine -like '*${marker}*'}|Select-Object ProcessId); ConvertTo-Json -InputObject $rows -Compress`],{windowsHide:true,encoding:'utf8',timeout:20000}));
if(!Array.isArray(remaining)||remaining.length) throw new Error('probe browser process remains after cleanup');
const after=requireCleanSnapshot(nativeWindowsSnapshot());
const proof={schema:1,...expected,...observed,launches:1,browserExited,before,after};
validateWindowsProof(proof,after,expected);
fs.writeFileSync(out,JSON.stringify(proof,null,2)+'\n',{flag:'wx'});
console.log(JSON.stringify({mode,proof:out,before:before.lastFailureRecord,after:after.lastFailureRecord,observedAt:after.at}));
