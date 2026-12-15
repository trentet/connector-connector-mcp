import { syntheticV2 } from './synthetic-process-evidence-v2.mjs';
import assert from 'node:assert/strict';
import { test } from 'vitest';
import { generateKeyPairSync, sign } from 'node:crypto';
import { createObserverSource, featureFlagDigest, makeChallenge, proofDigest, sanitizeSnapshot, signFreshObservation, verifyFreshObservation } from './attestation.mjs';
import { assertProtectedArtifactTrust, assertProtectedAncestorChain } from './artifact-trust.mjs';

const BASE=Date.parse('2026-12-15T08:00:00Z');
const SID='S-1-5-21-100000001-100000002-100000003-1001';
const HEAD='0123456789012345678901234567890123456789';
const HOST='FIXTURE-HOST', USER='FIXTURE-HOST\\fixture-user';
const binding={head:HEAD,mode:'patchright',host:HOST,identity:USER,sid:SID,proofSha256:proofDigest(Buffer.from('independently measured proof bytes')),browserSha256:'a'.repeat(64),coreSha256:'b'.repeat(64),flagsSha256:featureFlagDigest('--disable-features=AutofillAiWalletPrivatePasses,AutofillAmbientAutofill')};
const proof={...binding,securityRecord:1300,lastFailureRecord:1200,lastFailureAtMs:BASE-49*60_000,windowMinutes:30};
const snapshot={sampledAtMs:BASE+160,host:HOST,identity:USER,sid:SID,status:'OK',locked:false,securityRecord:1400,lastFailureRecord:proof.lastFailureRecord,lastFailureAtMs:proof.lastFailureAtMs,windowMinutes:30};
function fresh() {
 const {source,privateKey}=createObserverSource({observerPid:9001,observerStartedAtMs:BASE-3000,observerDeadlineMs:BASE+60_000,host:HOST,identity:USER,sid:SID,head:HEAD,proofSha256ByMode:{patchright:binding.proofSha256,raw:'d'.repeat(64)}});
 const expected={host:HOST,identity:USER,sid:SID,head:HEAD,observerPid:source.observerPid,observerStartedAtMs:source.observerStartedAtMs,sessionId:source.sessionId,keyId:source.keyId,liveReadOnlyObserver:true,protectedArtifactTrust:true};
 const q=makeChallenge(binding,BASE,'c'.repeat(64));
 const signed=signFreshObservation(q,source,privateKey,snapshot,proof,BASE+200);
 return {source,privateKey,expected,q,signed,seen:new Set(),now:BASE+400};
}
function verify(x,changes={}) {const y={...x,...changes};return verifyFreshObservation(y.signed,y.q,y.source,y.expected,proof,y.seen,y.now);}
function resign(x,payload){const bytes=Buffer.from(JSON.stringify(payload));return {payload:bytes.toString('base64'),signature:sign(null,bytes,x.privateKey).toString('base64')};}
test('TC-G003-FIXTURE-03 REQ-G003 REQ-G004: fresh exact single-use observer attestation verifies',()=>{const x=fresh();assert.deepEqual(verify(x),snapshot);assert.throws(()=>verify(x),/consumed/);});
test('REQ-G003 REQ-G004: altered or foreign-key signature fails closed',()=>{const x=fresh();const fake=JSON.parse(Buffer.from(x.signed.payload,'base64'));fake.snapshot.securityRecord++;assert.throws(()=>verify(x,{signed:{...x.signed,payload:Buffer.from(JSON.stringify(fake)).toString('base64')}}),/signature/);const {privateKey}=generateKeyPairSync('ed25519');assert.throws(()=>verify(x,{signed:{...x.signed,signature:sign(null,Buffer.from(x.signed.payload,'base64'),privateKey).toString('base64')}}),/signature/);});
test('REQ-G003 REQ-G004: reject replay against fresh nonce, another mode, head, hash or identity',()=>{const x=fresh();for(const patch of [{nonce:'e'.repeat(64)},{mode:'raw'},{head:'f'.repeat(40)},{browserSha256:'c'.repeat(64)},{coreSha256:'c'.repeat(64)},{flagsSha256:'c'.repeat(64)},{proofSha256:'c'.repeat(64)},{identity:'FIXTURE-HOST\\Someone'},{sid:'S-1-5-21-1-2-3-1001'}])assert.throws(()=>verify(x,{q:{...x.q,...patch}}),/mismatch|match|replay/);});
test('REQ-G003 REQ-G004: no trusted source, unavailable observer, expired response/session, or stale challenge refuses',()=>{const x=fresh();for(const patch of [{liveReadOnlyObserver:false},{protectedArtifactTrust:false},{observerPid:9},{observerStartedAtMs:0},{keyId:'d'.repeat(64)},{sessionId:'d'.repeat(64)}])assert.throws(()=>verify(x,{expected:{...x.expected,...patch}}),/untrusted/);assert.throws(()=>verify(x,{now:BASE+5400}),/expired/);assert.throws(()=>verify(x,{now:BASE-1}),/challenge|source/);assert.throws(()=>verify(x,{now:BASE+70_000}),/expired/);});
test('REQ-G003 REQ-G004: even valid signature over changed native record or lockout does not authorize a launch',()=>{const x=fresh();const p=JSON.parse(Buffer.from(x.signed.payload,'base64'));for(const patch of [{lastFailureRecord:1201},{locked:true},{status:'Degraded'},{securityRecord:1},{windowMinutes:10},{lastFailureAtMs:BASE-1000},{sampledAtMs:BASE-1},{sid:'S-1-5-21-1-2-3-1001'}])assert.throws(()=>verify(x,{signed:resign(x,{...p,snapshot:{...p.snapshot,...patch}})}),/native source|signed evidence/);});
test('REQ-G003 REQ-G004: producer refuses altered proof binding and unknown request field',()=>{const x=fresh();assert.throws(()=>signFreshObservation({...x.q,command:'whoami'},x.source,x.privateKey,snapshot,proof,BASE+200),/overbroad/);assert.throws(()=>signFreshObservation({...x.q,browserSha256:'c'.repeat(64)},x.source,x.privateKey,snapshot,proof,BASE+200),/binary/);assert.throws(()=>signFreshObservation(x.q,x.source,x.privateKey,{...snapshot,lastFailureRecord:1201},proof,BASE+200),/native source/);});
test('REQ-G003 REQ-G004: source key substitution, malformed source or overbroad payload fails',()=>{const x=fresh();const fake=generateKeyPairSync('ed25519').publicKey.export({type:'spki',format:'pem'});assert.throws(()=>verify(x,{source:{...x.source,publicKeyPem:fake}}),/key mismatch/);const p=JSON.parse(Buffer.from(x.signed.payload,'base64'));p.rawEvent='secret';assert.throws(()=>verify(x,{signed:resign(x,p)}),/signed evidence/);assert.throws(()=>verify(x,{signed:undefined}),/malformed/);});
test('REQ-G003 REQ-G004: sanitization emits native minimum only; no event log data, privilege, process, or password',()=>{const r=sanitizeSnapshot({at:new Date(snapshot.sampledAtMs).toISOString(),host:HOST,identity:USER,status:'OK',locked:false,securityRecord:snapshot.securityRecord,lastFailureRecord:snapshot.lastFailureRecord,lastFailureAt:new Date(snapshot.lastFailureAtMs).toISOString(),windowMinutes:30,rawEvent:'private',password:'secret',command:'private',privileges:'sensitive'},SID);assert.deepEqual(r,snapshot);});
const SYSTEM='S-1-5-18',ADMIN='S-1-5-32-544',USERS='S-1-5-32-545',AU='S-1-5-11',CO='S-1-3-0';
const rule=(sid,mask,inheritOnly=false)=>({sid,mask,type:'allow',inheritOnly});
const root={canonical:true,reparse:false,ownerSid:ADMIN,protected:true,rules:[rule(SYSTEM,0x1f01ff),rule(ADMIN,0x1f01ff),rule(SID,0x1200a9)]};
test('REQ-G003 REQ-G004: strict new protected artifact allows only system/admin writer and exact reader',()=>assert.equal(assertProtectedArtifactTrust(root,SID),true));
test('REQ-G003 REQ-G004: artifact rejects attacker-owned, reparse, inherited, public/writable, missing reader or writer ACLs',()=>{for(const meta of [{...root,canonical:false},{...root,reparse:true},{...root,ownerSid:SID},{...root,protected:false},{...root,rules:[...root.rules,rule(USERS,0x1200a9)]},{...root,rules:[...root.rules,rule(SID,2)]},{...root,rules:[...root.rules,rule(SID,0x10000)]},{...root,rules:[...root.rules,rule(SID,0x40000)]},{...root,rules:root.rules.slice(0,2)},{...root,rules:root.rules.slice(1)}])assert.throws(()=>assertProtectedArtifactTrust(meta,SID),/TRUST/);});
test('REQ-G003 REQ-G004: ancestor replacement guard accepts ordinary create-only parent but refuses delete-child, owner/ACL or reparse change',()=>{const parent={canonical:true,reparse:false,ownerSid:ADMIN,rules:[rule(SYSTEM,0x1f01ff),rule(ADMIN,0x1f01ff),rule(USERS,0x1200a9),rule(USERS,0x116),rule(CO,0x10000000,true)]};assert.equal(assertProtectedAncestorChain([parent]),true);for(const patch of [{reparse:true},{canonical:false},{ownerSid:SID},{rules:[...parent.rules,rule(AU,0x40)]},{rules:[...parent.rules,rule(USERS,0x40000)]},{rules:[...parent.rules,rule(AU,0x10000)]}])assert.throws(()=>assertProtectedAncestorChain([{...parent,...patch}]),/TRUST/);});

import fs from 'node:fs';
import path from 'node:path';
import { validateBootstrapMetadata, validateObserverProcessIdentity } from './trust-bootstrap.mjs';
import { localPipeName, decodeSingleLine, transportFailureCode, pipeExchangeOptions } from './local-pipe.mjs';
import { validateRetainedProof, signFreshObservation as protectedSign } from './trusted-observer-signer.mjs';
import { assertClientResult, assertExactMeasuredFlags } from './synchronous-preflight.mjs';

test('REQ-G003 REQ-G004: independent deterministic protected source and mode proofs exclude caller paths/reparse/foreign owner',()=>{
 const programData='C:\\ProgramData';
 const base=path.win32.join(programData,'HELM');
 const dir=path.win32.join(base,'cc-fixture-native-auth-attestation');
 const subject=path.win32.join(dir,SID);
 const sourcePath=path.win32.join(subject,'source.json');
 const ancestors=['C:\\',programData,base].map(p=>({...root,path:p,isDirectory:true}));
 const artifacts=[dir,subject,sourcePath,path.win32.join(subject,'proof-patchright.json'),path.win32.join(subject,'proof-raw.json')].map((p,i)=>({...root,path:p,isDirectory:i<2}));
 const meta={programData,host:HOST,identity:USER,sid:SID,sourcePath,ancestors,artifacts};
 const actual=validateBootstrapMetadata(meta);
 assert.equal(actual.sourcePath,sourcePath);
 for(const patch of [{...meta,sourcePath:'C:\\Users\\fixture-user\\source.json'},{...meta,identity:'OTHER\\fixture-user'},{...meta,artifacts:artifacts.map((a,i)=>i===2?{...a,reparse:true}:a)},{...meta,artifacts:artifacts.map((a,i)=>i===3?{...a,ownerSid:SID}:a)},{...meta,artifacts:artifacts.map((a,i)=>i===4?{...a,path:sourcePath}:a)}])assert.throws(()=>validateBootstrapMetadata(patch),/FIXTURE_/);
});
test('REQ-G003 REQ-G004: protected pipe namespace and framing rejects foreign remote or multiline input',()=>{
 const {source}=fresh();
 assert.equal(localPipeName(source),'\\\\.\\pipe\\helm-cc-fixture-native-auth-'+source.sessionId);
 assert.throws(()=>localPipeName({sessionId:'\\\\remote\\pipe\\other'}),/session/);
 assert.deepEqual(decodeSingleLine(Buffer.from('{"ok":true}\n')),{ok:true});
 for(const data of ['{"ok":true}','{"ok":true}\r\n','{"ok":true}\n{"other":true}\n','null\n\n','x\n','a'.repeat(20000)+'\n'])assert.throws(()=>decodeSingleLine(Buffer.from(data)),/PIPE/);
});
test('REQ-G003 REQ-G004: standalone protected signer uses only built-in imports and exact synthetic proof as data',()=>{
 const signer=fs.readFileSync(new URL('./trusted-observer-signer.mjs',import.meta.url),'utf8');
 const imports=Array.from(signer.matchAll(/^import\s+.*?from\s+['"]([^'"]+)['"]/gm),m=>m[1]);
 assert.ok(imports.length>=5);assert.ok(imports.every(x=>x.startsWith('node:')));
 assert.ok(!/import\s*\(/.test(signer));assert.ok(!/require\s*\(/.test(signer));
 for(const mode of ['patchright','raw']){
  const executablePath='C:\\Users\\fixture-user\\AppData\\Local\\ms-playwright\\chromium-1234\\chrome-win64\\chrome.exe';
  const flags=mode==='raw'?'--disable-features=AutofillAiWalletPrivatePasses,AutofillAmbientAutofill':'--disable-features=OtherDefault,AutofillAiWalletPrivatePasses,AutofillAmbientAutofill';
  const before={at:new Date(BASE-30_000).toISOString(),identity:USER,host:HOST,locked:false,status:'OK',securityRecord:1300,lastFailureRecord:1200,lastFailureAt:new Date(BASE-90*60_000).toISOString(),windowMinutes:30};
  const after={...before,at:new Date(BASE-10_000).toISOString(),securityRecord:1400};
  const p=syntheticV2({schema:1,mode,executablePath,browserSha256:'1'.repeat(64),patchrightVersion:'1.63.0',coreSha256:'2'.repeat(64),flags,observedProcessCount:1,observedFlags:flags,observedExecutablePath:executablePath,launches:1,browserExited:true,before,after});
  const bytes=Buffer.from(JSON.stringify(p));
  const expected={mode,proofSha256:proofDigest(bytes),browserSha256:p.browserSha256,coreSha256:p.coreSha256,flagsSha256:featureFlagDigest(p.flags),executablePath:p.executablePath};
  const initial={...p.after,securityRecord:p.after.securityRecord+1};
  const now=Date.parse(p.after.at)+500;
  const result=validateRetainedProof(p,expected,initial,now);
  assert.equal(result.lastFailureRecord,1200);
  for(const patch of [{...expected,flagsSha256:'a'.repeat(64)},{...expected,browserSha256:'b'.repeat(64)},{...expected,executablePath:'C:\\untrusted.exe'}])assert.throws(()=>validateRetainedProof(p,patch,initial,now),/not exact/);
  for(const patch of [{...initial,lastFailureRecord:1201},{...initial,windowMinutes:10},{...initial,locked:true},{...initial,identity:'SOMEONE\\ELSE'},{...initial,securityRecord:0}])assert.throws(()=>validateRetainedProof(p,expected,patch,now),/not exact/);
  assert.throws(()=>validateRetainedProof(p,expected,initial,now+60*60_000),/not exact/);
 }
});
test('REQ-G003 REQ-G004: standalone privileged producer is interoperable with limited verifier and refuses new records',()=>{
 const x=fresh();
 const produced=protectedSign(x.q,x.source,x.privateKey,snapshot,proof,BASE+200);
 assert.deepEqual(verify(x,{signed:produced}),snapshot);
 assert.throws(()=>protectedSign(x.q,x.source,x.privateKey,{...snapshot,lastFailureRecord:1201},proof,BASE+200),/native source/);
});
test('TC-G003-FIXTURE-04 REQ-G003 REQ-G004: exact synchronous guard refuses qualification-only result/changed launch or duplicate flags',()=>{
 const e={mode:'raw',browserSha256:'a'.repeat(64),coreSha256:'b'.repeat(64),flags:'--disable-features=AutofillAiWalletPrivatePasses,AutofillAmbientAutofill',executablePath:'C:\\Users\\fixture-user\\AppData\\Local\\ms-playwright\\chromium-1243\\chrome-win64\\chrome.exe'};
 assert.equal(assertExactMeasuredFlags(['--test-only',e.flags],e),true);
 for(const args of [[],['--disable-features=Other'],[e.flags,e.flags]])assert.throws(()=>assertExactMeasuredFlags(args,e),/flags/);
 const r={ok:true,qualificationOnly:false,mode:e.mode,browserSha256:e.browserSha256,coreSha256:e.coreSha256,flagsSha256:featureFlagDigest(e.flags),executablePath:e.executablePath,head:HEAD,observerSession:'c'.repeat(64),lastFailureRecord:1200,sampledAtMs:BASE};
 assert.equal(assertClientResult(r,e),true);
 for(const patch of [{ok:false},{qualificationOnly:true},{mode:'patchright'},{browserSha256:'c'.repeat(64)},{coreSha256:'c'.repeat(64)},{flagsSha256:'c'.repeat(64)},{head:'invalid'},{observerSession:'invalid'},{executablePath:'C:\\untrusted.exe'}])assert.throws(()=>assertClientResult({...r,...patch},e),/differs/);
});

// Actual ordinary Limited token can read CIM creation time but not elevated StartTime.
test('REQ-G003 REQ-G004: ordinary process metadata must match exact protected signer PID and creation instant',()=>{
 const {source}=fresh();const meta={pid:source.observerPid,name:'node.exe',startedAtMs:source.observerStartedAtMs};
 assert.equal(validateObserverProcessIdentity(meta,source),source.observerStartedAtMs);
 for(const bad of [null,{...meta,pid:meta.pid+1},{...meta,name:'other.exe'},{...meta,startedAtMs:null},{...meta,startedAtMs:meta.startedAtMs+1},{...meta,startedAtMs:String(meta.startedAtMs)}])assert.throws(()=>validateObserverProcessIdentity(bad,source),/observer start identity mismatch/);
});

test('REQ-G003 REQ-G004: bounded transport diagnostic exposes only validated stage/type/status, not request or stderr',()=>{
 assert.equal(transportFailureCode({stderr:Buffer.from('private text\nHELM_PIPE_DIAG:connect:IOException:-2147024891\r\n')}),'connect:IOException:-2147024891');
 assert.equal(transportFailureCode({stderr:'HELM_PIPE_DIAG:bogus:IOException:1\nprivate'}),'unclassified');
 assert.equal(transportFailureCode({stderr:'HELM_PIPE_DIAG:read:Oops:1\nHELM_PIPE_DIAG:write:Oops:1'}),'unclassified');
 assert.equal(transportFailureCode({code:'ETIMEDOUT'}),'ETIMEDOUT');
});

test('REQ-G003 REQ-G004: native transport passes explicit UTF-8 bytes with default binary output, not pseudo-encoding',()=>{
 const payload={sessionId:'a'.repeat(64),deadlineMs:3000,request:'{"test":true}'};
 const opt=pipeExchangeOptions(payload,3000);assert.ok(Buffer.isBuffer(opt.input));assert.deepEqual(JSON.parse(opt.input.toString('utf8')),payload);assert.equal(opt.encoding,undefined);assert.equal(opt.timeout,3000);assert.equal(transportFailureCode({code:'ERR_UNKNOWN_ENCODING'}),'ERR_UNKNOWN_ENCODING');
});
