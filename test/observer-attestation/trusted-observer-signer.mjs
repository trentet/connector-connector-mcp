// Pure fixture-only protocol. No access to Windows Security log in a limited gate.
// A currently authorized native observer reads only the necessary account facts;
// the limited gate verifies an exact, single-use, short-lived signed answer.
import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';

export const SCHEMA = 'cc-fixture-native-auth-observer/v1';
export const MAX_REQUEST_MS = 15_000;
export const MAX_RESPONSE_MS = 5_000;
const fail = message => { throw new Error('FIXTURE_NATIVE_ATTESTATION: ' + message); };
const HEX40 = /^[a-f0-9]{40}$/;
const HEX64 = /^[a-f0-9]{64}$/;
const NONCE = /^[a-f0-9]{64}$/;
const SID = /^S-1-5-21-\d+-\d+-\d+-\d+$/;
const modes = new Set(['raw','patchright']);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const exactKeys = (obj, keys) => obj && typeof obj === 'object' && !Array.isArray(obj) && Object.keys(obj).sort().join('\0')===keys.slice().sort().join('\0');
const safeInt = n => Number.isSafeInteger(n) && n>=0;
const sameIdentity = (a,b) => typeof a==='string' && typeof b==='string' && a.toUpperCase()===b.toUpperCase();

const requestKeys=['schema','nonce','requestedAtMs','head','mode','host','identity','sid','proofSha256','browserSha256','coreSha256','flagsSha256'];
const sourceKeys=['schema','sessionId','keyId','publicKeyPem','observerPid','observerStartedAtMs','observerDeadlineMs','host','identity','sid','head','proofSha256ByMode'];
const snapshotKeys=['sampledAtMs','host','identity','sid','status','locked','securityRecord','lastFailureRecord','lastFailureAtMs','windowMinutes'];
const payloadKeys=['schema','sessionId','keyId','observerPid','observerStartedAtMs','observerDeadlineMs','request','snapshot','signedAtMs','expiresAtMs'];

function checkBinding(x) {
  if (!HEX40.test(x?.head) || !modes.has(x?.mode) || typeof x.host!=='string' || !x.host || typeof x.identity!=='string' || !x.identity || !SID.test(x.sid) || ![x.proofSha256,x.browserSha256,x.coreSha256,x.flagsSha256].every(v=>typeof v==='string'&&HEX64.test(v))) fail('invalid exact fixture binding');
}
export function proofDigest(bytes) { return sha(bytes); }
export function featureFlagDigest(flags) {
  if(typeof flags!=='string'||!flags.startsWith('--disable-features='))fail('invalid fixture flag');
  return sha(Buffer.from(flags,'utf8'));
}
export function makeChallenge(binding, now=Date.now(), nonce=randomBytes(32).toString('hex')) {
  checkBinding(binding);
  if(!safeInt(now)||!NONCE.test(nonce))fail('invalid challenge clock or nonce');
  const {head,mode,host,identity,sid,proofSha256,browserSha256,coreSha256,flagsSha256}=binding;
  return {schema:SCHEMA,nonce,requestedAtMs:now,head,mode,host,identity,sid,proofSha256,browserSha256,coreSha256,flagsSha256};
}
export function validateChallenge(q, source, now=Date.now()) {
  if(!exactKeys(q,requestKeys)||q.schema!==SCHEMA||!NONCE.test(q.nonce)||!safeInt(q.requestedAtMs))fail('invalid or overbroad challenge');
  checkBinding(q);
  if(q.requestedAtMs>now||now-q.requestedAtMs>MAX_REQUEST_MS||q.requestedAtMs<source.observerStartedAtMs||now>=source.observerDeadlineMs)fail('challenge stale, future-dated or outside observer lease');
  if(q.head!==source.head||!sameIdentity(q.host,source.host)||!sameIdentity(q.identity,source.identity)||q.sid!==source.sid||q.proofSha256!==source.proofSha256ByMode[q.mode])fail('challenge does not match exact active observer session');
  return true;
}

export function createObserverSource(config, keys=generateKeyPairSync('ed25519')) {
  const {observerPid,observerStartedAtMs,observerDeadlineMs,host,identity,sid,head,proofSha256ByMode}=config;
  if(!safeInt(observerPid)||observerPid===0||!safeInt(observerStartedAtMs)||!safeInt(observerDeadlineMs)||observerDeadlineMs<=observerStartedAtMs||!host||!identity||!SID.test(sid)||!HEX40.test(head)||!exactKeys(proofSha256ByMode,['raw','patchright'])||!Object.values(proofSha256ByMode).every(x=>HEX64.test(x))) fail('invalid bounded observer source');
  const publicKeyPem=keys.publicKey.export({type:'spki',format:'pem'});
  const keyId=sha(keys.publicKey.export({type:'spki',format:'der'}));
  const source={schema:SCHEMA,sessionId:randomBytes(32).toString('hex'),keyId,publicKeyPem,observerPid,observerStartedAtMs,observerDeadlineMs,host,identity,sid,head,proofSha256ByMode};
  return {source,privateKey:keys.privateKey};
}
export function sanitizeSnapshot(snapshot, sid) {
  // Explicit whitelist; raw events, process command lines, privileges,
  // passwords and credentials are never exported.
  return {sampledAtMs:Date.parse(snapshot.at),host:snapshot.host,identity:snapshot.identity,sid,status:snapshot.status,locked:snapshot.locked,securityRecord:snapshot.securityRecord,lastFailureRecord:snapshot.lastFailureRecord,lastFailureAtMs:snapshot.lastFailureAt===null?null:Date.parse(snapshot.lastFailureAt),windowMinutes:snapshot.windowMinutes};
}
function validateSnapshot(s,q,proof,now) {
  if(!exactKeys(s,snapshotKeys)||!safeInt(s.sampledAtMs)||s.sampledAtMs<q.requestedAtMs||s.sampledAtMs>now||!sameIdentity(s.host,q.host)||!sameIdentity(s.identity,q.identity)||s.sid!==q.sid||s.status!=='OK'||s.locked!==false||!safeInt(s.securityRecord)||!safeInt(s.lastFailureRecord)||!Number.isInteger(s.windowMinutes)||s.windowMinutes<1||s.securityRecord<s.lastFailureRecord||s.securityRecord<proof.securityRecord||s.lastFailureRecord!==proof.lastFailureRecord||s.windowMinutes!==proof.windowMinutes||s.lastFailureAtMs!==proof.lastFailureAtMs)fail('native source changed, unavailable, locked or not clean');
  if(s.lastFailureAtMs!==null&&(!safeInt(s.lastFailureAtMs)||s.sampledAtMs-s.lastFailureAtMs<s.windowMinutes*60_000))fail('native observation window not clean');
}
export function signFreshObservation(q, source, privateKey, snapshot, proofBinding, now=Date.now()) {
  // Observer independently loaded and validated the measured proof bytes before
  // signing; a request cannot redirect its native read or supply its own proof.
  validateChallenge(q,source,now);
  if(q.browserSha256!==proofBinding.browserSha256||q.coreSha256!==proofBinding.coreSha256||q.flagsSha256!==proofBinding.flagsSha256||q.proofSha256!==proofBinding.proofSha256)fail('challenge fixture binary or mode proof does not match authorized observer binding');
  validateSnapshot(snapshot,q,proofBinding,now);
  const expiresAtMs=Math.min(now+MAX_RESPONSE_MS,source.observerDeadlineMs,q.requestedAtMs+MAX_REQUEST_MS);
  if(expiresAtMs<=now)fail('observer response lease unavailable');
  const payload={schema:SCHEMA,sessionId:source.sessionId,keyId:source.keyId,observerPid:source.observerPid,observerStartedAtMs:source.observerStartedAtMs,observerDeadlineMs:source.observerDeadlineMs,request:q,snapshot,signedAtMs:now,expiresAtMs};
  const bytes=Buffer.from(JSON.stringify(payload),'utf8');
  return {payload:bytes.toString('base64'),signature:sign(null,bytes,privateKey).toString('base64')};
}

// All runtime dependencies below are built-ins only. This code is reviewed and
// copied by the authorized controller to an admin-write protected source root.
// It never loads candidate code, npm dependencies, Patchright, git, or any
// file from a user-controlled directory. Candidate/Chrome/core/flags are data.
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';

const SYSTEM_PS='C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe';
function readNativeTrusted() {
 const ps=String.raw`
$ErrorActionPreference='Stop'
$id=[Security.Principal.WindowsIdentity]::GetCurrent()
$parts=$id.Name.Split('\')
if($parts.Length -ne 2 -or $parts[0] -ine [Environment]::MachineName -or $parts[1] -notmatch '^[A-Za-z0-9_. -]+$'){throw 'Exact local Windows observer account unavailable'}
$name=$parts[1]
$acct=@(Get-CimInstance Win32_UserAccount -Filter ("Name='"+$name+"' AND LocalAccount=True"))
if($acct.Count -ne 1){throw 'Exact local account not uniquely established'}
$latest=Get-WinEvent -LogName Security -MaxEvents 1
$q="*[System[(EventID=4625 or EventID=4740)] and EventData[Data[@Name='TargetUserName']='$name']]"
$e=$null
try {$e=Get-WinEvent -LogName Security -FilterXPath $q -MaxEvents 1 -ErrorAction Stop} catch {if($_.FullyQualifiedErrorId -notlike 'NoMatchingEventsFound*'){throw}}
$policy=& 'C:\Windows\System32\net.exe' accounts
if($LASTEXITCODE -ne 0){throw 'Local lockout policy read failed'}
$line=@($policy|Where-Object {$_ -match '^Lockout observation window \(minutes\):\s+(\d+)\s*$'})
if($line.Count -ne 1){throw 'Cannot prove lockout observation window'}
$window=[int]([regex]::Match($line[0],'\d+\s*$').Value.Trim())
[pscustomobject]@{at=[DateTime]::UtcNow.ToString('o');identity=$id.Name;sid=$id.User.Value;host=[Environment]::MachineName;locked=[bool]$acct[0].Lockout;status=$acct[0].Status;securityRecord=$latest.RecordId;lastFailureRecord=if($e){$e.RecordId}else{0};lastFailureAt=if($e){$e.TimeCreated.ToUniversalTime().ToString('o')}else{$null};windowMinutes=$window}|ConvertTo-Json -Compress
`;
 try{return JSON.parse(execFileSync(SYSTEM_PS,['-NoProfile','-NonInteractive','-Command',ps],{encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','pipe'],timeout:15000}));}catch{fail('authorized native observation unavailable');}
}
export function validateRetainedProof(proof, expected, initial, now=Date.now()) {
 const b=proof?.before,a=proof?.after;
 const bt=Date.parse(b?.at),at=Date.parse(a?.at),ft=a?.lastFailureAt===null?null:Date.parse(a?.lastFailureAt);
 if(initial?.locked!==false||initial?.status!=='OK'||!Number.isInteger(initial?.windowMinutes)||initial.windowMinutes<1||!safeInt(initial?.securityRecord)||!safeInt(initial?.lastFailureRecord)||proof?.schema!==1||proof.mode!==expected.mode||proof.launches!==1||proof.observedProcessCount!==1||proof.browserExited!==true||proof.browserSha256!==expected.browserSha256||proof.coreSha256!==expected.coreSha256||proof.observedFlags!==proof.flags||featureFlagDigest(proof.flags)!==expected.flagsSha256||typeof proof.executablePath!=='string'||proof.executablePath.toLowerCase()!==expected.executablePath.toLowerCase()||proof.observedExecutablePath?.toLowerCase()!==expected.executablePath.toLowerCase()||!b||!a||!sameIdentity(b.identity,initial.identity)||!sameIdentity(a.identity,initial.identity)||!sameIdentity(b.host,initial.host)||!sameIdentity(a.host,initial.host)||b.locked!==false||a.locked!==false||b.status!=='OK'||a.status!=='OK'||b.lastFailureRecord!==a.lastFailureRecord||a.lastFailureRecord!==initial.lastFailureRecord||a.lastFailureAt!==b.lastFailureAt||a.lastFailureAt!==initial.lastFailureAt||!safeInt(a.securityRecord)||!safeInt(b.securityRecord)||!safeInt(a.lastFailureRecord)||a.securityRecord<b.securityRecord||initial.securityRecord<a.securityRecord||b.windowMinutes!==a.windowMinutes||a.windowMinutes!==initial.windowMinutes||!Number.isFinite(bt)||!Number.isFinite(at)||at-bt<15000||at>now||now-at>=60*60_000||(ft!==null&&(!Number.isFinite(ft)||bt-ft<a.windowMinutes*60_000)))fail('retained measured proof not exact, current and clean');
 return {proofSha256:expected.proofSha256,browserSha256:expected.browserSha256,coreSha256:expected.coreSha256,flagsSha256:expected.flagsSha256,securityRecord:a.securityRecord,lastFailureRecord:a.lastFailureRecord,lastFailureAtMs:ft,windowMinutes:a.windowMinutes,expiresAtMs:at+60*60_000};
}
function readProtectedData(root,name,maxBytes){
 if(!['observer-config.json','proof-patchright.json','proof-raw.json'].includes(name))fail('unsupported protected data name');
 const p=path.win32.join(root,name);
 if(path.win32.normalize(fs.realpathSync(p)).toLowerCase()!==path.win32.normalize(p).toLowerCase()||!fs.statSync(p).isFile()||fs.statSync(p).size>maxBytes)fail('protected data path or size changed');
 return fs.readFileSync(p);
}
export async function main(){
 if(process.platform!=='win32')fail('Windows authorized protected observer required');
 if(process.argv.length!==2)fail('signer accepts no caller-supplied file or executable path');
 const script=fileURLToPath(import.meta.url),sourceDir=path.win32.dirname(script),subject=path.win32.dirname(sourceDir);
 if(path.win32.basename(sourceDir).toLowerCase()!=='protected-source'||path.win32.basename(script).toLowerCase()!=='trusted-observer-signer.mjs'||path.win32.normalize(fs.realpathSync(script)).toLowerCase()!==path.win32.normalize(script).toLowerCase())fail('exact protected signer source required');
 const config=JSON.parse(readProtectedData(subject,'observer-config.json',15000).toString('utf8'));
 const {head,durationMs,host,identity,sid,modeBindings}=config;
 if(!HEX40.test(head)||!Number.isInteger(durationMs)||durationMs<60000||durationMs>900000||!SID.test(sid)||path.win32.basename(subject)!==sid||!exactKeys(modeBindings,['raw','patchright']))fail('invalid reviewed protected observer config');
 const initial=readNativeTrusted();
 if(!sameIdentity(initial.identity,identity)||!sameIdentity(initial.host,host)||initial.sid!==sid||initial.locked!==false||initial.status!=='OK')fail('exact authorized native identity not established');
 const modeProofs={},proofSha256ByMode={};let deadline=Date.now()+durationMs;
 for(const mode of ['patchright','raw']){
  const bytes=readProtectedData(subject,'proof-'+mode+'.json',50000);
  const binding=modeBindings[mode];
  if(!binding||binding.mode!==mode||proofDigest(bytes)!==binding.proofSha256||![binding.browserSha256,binding.coreSha256,binding.flagsSha256].every(x=>HEX64.test(x)))fail('exact reviewed protected proof bytes not established');
  const p=JSON.parse(bytes.toString('utf8'));
  const checked=validateRetainedProof(p,binding,initial);
  modeProofs[mode]={raw:p,binding,...checked};proofSha256ByMode[mode]=binding.proofSha256;
  deadline=Math.min(deadline,checked.expiresAtMs);
 }
 const startPS=`$ErrorActionPreference='Stop'; (Get-Process -Id ${process.pid} -ErrorAction Stop).StartTime.ToUniversalTime().ToString('o')`;
 const observerStartedAtMs=Date.parse(execFileSync(SYSTEM_PS,['-NoProfile','-NonInteractive','-Command',startPS],{encoding:'utf8',windowsHide:true,timeout:5000}).trim());
 const {source,privateKey}=createObserverSource({observerPid:process.pid,observerStartedAtMs,observerDeadlineMs:deadline,host,identity,sid,head,proofSha256ByMode});
 console.log(JSON.stringify({source}));
 const input=readline.createInterface({input:process.stdin,crlfDelay:Infinity,terminal:false});
 const consumed=new Set();
 const timer=setTimeout(()=>input.close(),Math.max(0,deadline-Date.now()));
 try{for await(const line of input){try{
   if(Date.now()>=deadline||line.length>12000||consumed.size>=3000)fail('bounded observer unavailable');
   const q=JSON.parse(line);if(consumed.has(q?.nonce)||!Object.hasOwn(modeProofs,q?.mode))fail('unsupported or replayed challenge');
   const mode=modeProofs[q.mode];if(q.proofSha256!==mode.proofSha256)fail('exact mode proof mismatch');
   // Fixed privileged read only; no action/command/path derived from request.
   const native=readNativeTrusted();
   validateRetainedProof(mode.raw,mode.binding,native);
   const envelope=signFreshObservation(q,source,privateKey,sanitizeSnapshot(native,sid),mode);
   consumed.add(q.nonce);console.log(JSON.stringify({ok:true,envelope}));
 }catch{console.log(JSON.stringify({ok:false,reason:'exact native fixture observation refused'}));}}}
 finally{clearTimeout(timer);input.close();}
}
if(process.argv[1]&&pathToFileURL(path.resolve(process.argv[1])).href===import.meta.url)await main();
