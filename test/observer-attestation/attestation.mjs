// Pure fixture-only protocol. No access to Windows Security log in a limited gate.
// A currently authorized native observer reads only the necessary account facts;
// the limited gate verifies an exact, single-use, short-lived signed answer.
import { createHash, createPublicKey, generateKeyPairSync, randomBytes, sign, verify } from 'node:crypto';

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
export function validateSource(source, expected, now=Date.now()) {
  // expected is obtained independently from the protected source-key file and
  // ordinary live process metadata; it is never supplied by the signed payload.
  if(!exactKeys(source,sourceKeys)||source.schema!==SCHEMA||!NONCE.test(source.sessionId)||!HEX64.test(source.keyId)||!safeInt(source.observerPid)||source.observerPid===0||!safeInt(source.observerStartedAtMs)||!safeInt(source.observerDeadlineMs)||source.observerStartedAtMs>now||now>=source.observerDeadlineMs||!sameIdentity(source.host,expected.host)||!sameIdentity(source.identity,expected.identity)||source.sid!==expected.sid||source.head!==expected.head||source.observerPid!==expected.observerPid||source.observerStartedAtMs!==expected.observerStartedAtMs||source.sessionId!==expected.sessionId||source.keyId!==expected.keyId||!expected.liveReadOnlyObserver||!expected.protectedArtifactTrust)fail('untrusted, unavailable, expired or wrong-source observer');
  if(!exactKeys(source.proofSha256ByMode,['raw','patchright'])||!Object.values(source.proofSha256ByMode).every(x=>HEX64.test(x)))fail('invalid bound proof digests');
  let publicKey;try{publicKey=createPublicKey(source.publicKeyPem);}catch{fail('invalid observer public key');}
  if(publicKey.asymmetricKeyType!=='ed25519'||sha(publicKey.export({type:'spki',format:'der'}))!==source.keyId)fail('observer key mismatch');
  return publicKey;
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
export function verifyFreshObservation(envelope,q,source,expectedSource,proofBinding,consumedNonces,now=Date.now()) {
  if(!(consumedNonces instanceof Set)||consumedNonces.has(q?.nonce))fail('challenge already consumed or missing replay state');
  const publicKey=validateSource(source,expectedSource,now);
  validateChallenge(q,source,now);
  if(!exactKeys(envelope,['payload','signature'])||typeof envelope.payload!=='string'||envelope.payload.length>12000||typeof envelope.signature!=='string'||envelope.signature.length>200)fail('missing or malformed signed native evidence');
  let bytes,payload,sig;
  try{bytes=Buffer.from(envelope.payload,'base64');sig=Buffer.from(envelope.signature,'base64');if(!verify(null,bytes,publicKey,sig))fail('signature verification failed');payload=JSON.parse(bytes.toString('utf8'));}catch(e){fail('signature or payload invalid');}
  if(!exactKeys(payload,payloadKeys)||payload.schema!==SCHEMA||payload.sessionId!==source.sessionId||payload.keyId!==source.keyId||payload.observerPid!==source.observerPid||payload.observerStartedAtMs!==source.observerStartedAtMs||payload.observerDeadlineMs!==source.observerDeadlineMs||!exactKeys(payload.request,requestKeys)||requestKeys.some(k=>payload.request[k]!==q[k])||!safeInt(payload.signedAtMs)||!safeInt(payload.expiresAtMs)||payload.signedAtMs<q.requestedAtMs||payload.signedAtMs>now||now>=payload.expiresAtMs||payload.expiresAtMs>payload.signedAtMs+MAX_RESPONSE_MS||payload.expiresAtMs>source.observerDeadlineMs||payload.expiresAtMs>q.requestedAtMs+MAX_REQUEST_MS||payload.snapshot?.sampledAtMs>payload.signedAtMs)fail('signed evidence replay, mismatch or expired');
  if(q.browserSha256!==proofBinding.browserSha256||q.coreSha256!==proofBinding.coreSha256||q.flagsSha256!==proofBinding.flagsSha256||q.proofSha256!==proofBinding.proofSha256)fail('fixture proof/binary or flags mismatched');
  validateSnapshot(payload.snapshot,q,proofBinding,payload.signedAtMs);
  consumedNonces.add(q.nonce);
  return payload.snapshot;
}
