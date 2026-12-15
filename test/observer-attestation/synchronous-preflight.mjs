// Fixture-only adapter. Never attempts elevation or uses a failed native query
// as a general fallback. Direct admin and ordinary limited pinned gate are
// distinct, explicitly checked routes. The latter uses the protected broker.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { featureFlagDigest } from './attestation.mjs';
import { fixtureIdentity, preflightWindowsFixture } from '../fixture-native-auth.mjs';
const fail=s=>{throw new Error('WINDOWS_FIXTURE_NATIVE_AUTH: '+s)};
export function assertExactMeasuredFlags(args,expected) {
 if(!Array.isArray(args)||args.filter(a=>a.startsWith('--disable-features=')).length!==1||!args.includes(expected.flags))fail('actual fixture feature flags differ from measured proof');
 return true;
}
export function assertClientResult(result,expected) {
 if(!result||result.ok!==true||result.qualificationOnly!==false||result.mode!==expected.mode||result.browserSha256!==expected.browserSha256||result.coreSha256!==expected.coreSha256||result.flagsSha256!==featureFlagDigest(expected.flags)||path.win32.normalize(result.executablePath??'').toLowerCase()!==path.win32.normalize(expected.executablePath).toLowerCase()||!/^[a-f0-9]{40}$/.test(result.head)||!/^[a-f0-9]{64}$/.test(result.observerSession)||!Number.isSafeInteger(result.lastFailureRecord)||!Number.isSafeInteger(result.sampledAtMs))fail('limited gate native observer result differs from exact fixture launch');
 return true;
}
export function routeFixtureNativePreflight(executablePath,mode,state,args) {
 if(process.platform!=='win32')return;
 const expected=fixtureIdentity(executablePath,mode,state);
 assertExactMeasuredFlags(args,expected);
 const ps="$ErrorActionPreference='Stop'; $i=[Security.Principal.WindowsIdentity]::GetCurrent(); $p=[Security.Principal.WindowsPrincipal]::new($i); [pscustomobject]@{isAdmin=$p.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator);identity=$i.Name}|ConvertTo-Json -Compress";
 let current;
 try{current=JSON.parse(execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',ps],{encoding:'utf8',stdio:['ignore','pipe','pipe'],windowsHide:true,timeout:5000}));}catch{fail('current native process token cannot be established');}
 if(current.isAdmin===true)return preflightWindowsFixture(executablePath,mode,state);
 if(current.isAdmin!==false||!current.identity)fail('unverified native fixture process identity');
 // A limited gate may not select arbitrary proof paths or substitute browsers.
 // Protected deterministic source and identity/head lineage are verified inside
 // observer-client. No fallback for stale/failed/unknown source evidence.
 if(process.env.CC_WINDOWS_FIXTURE_NATIVE_AUTH_PROOF_DIR!==undefined)fail('limited gate must use deterministic protected evidence, not arbitrary proof location');
 let result;
 try{
   const client=fileURLToPath(new URL('./observer-client.mjs',import.meta.url));
   result=JSON.parse(execFileSync(process.execPath,[client,mode],{cwd:process.cwd(),encoding:'utf8',windowsHide:true,stdio:['ignore','pipe','pipe'],timeout:30_000}));
 }catch{fail('exact authorized native observation unavailable; limited fixture launch refused');}
 assertClientResult(result,expected);
 return result;
}
