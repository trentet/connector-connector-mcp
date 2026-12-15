// Pure launcher contract for protected native collector; never launches or signs.
// The expected plan comes from reviewed staging; actual argv from CommandLineToArgvW,
// executable/script hashes and profile filesystem readback from the independent observer.
import path from 'node:path';
import {createHash} from 'node:crypto';
const fail=s=>{throw Error('NATIVE_MODE_LAUNCH: '+s)};
const sha=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);
const modeOk=s=>s==='raw'||s==='patchright';
const markerOk=s=>typeof s==='string'&&/^[a-f0-9]{32}$/.test(s);
const absolute=s=>typeof s==='string'&&/^[A-Za-z]:\\[^\\]/.test(s)&&path.win32.normalize(s)===s&&!s.slice(2).includes(':')&&!/[\u0000-\u001f"<>|?*]/.test(s)&&s.split('\\').slice(1).every(p=>p&&p!=='.'&&p!=='..'&&!/[. ]$/.test(p));
const samePath=(a,b)=>absolute(a)&&absolute(b)&&a.toLowerCase()===b.toLowerCase();
const digest=x=>createHash('sha256').update(JSON.stringify(x),'utf8').digest('hex');
const exact=(o,keys)=>o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).sort().join('|')===keys.slice().sort().join('|');
export function buildNativeModePlan({mode,marker,root,launcherPath,launcherSha256,scriptPath,scriptSha256}){
 if(!modeOk(mode)||!markerOk(marker)||!absolute(root)||!absolute(launcherPath)||!absolute(scriptPath)||!sha(launcherSha256)||!sha(scriptSha256)||path.win32.basename(launcherPath).toLowerCase()!=='node.exe'||!scriptPath.endsWith('.mjs'))fail('invalid reviewed launch input');
 if(path.win32.basename(root)!=='fixture-'+marker)fail('dedicated marker root required');
 if(!samePath(path.win32.dirname(scriptPath),root))fail('reviewed script outside dedicated root');
 const profilePath=path.win32.join(root,'profile-'+mode);
 const markerPath=path.win32.join(root,'marker-'+mode+'.txt');
 const argv=[launcherPath,scriptPath,mode,marker,profilePath];
 return {mode,marker,root,launcherPath,launcherSha256,scriptPath,scriptSha256,profilePath,markerPath,argv,launcherArgvSha256:digest(argv)};
}
export function qualifyNativeModeReadback(plan,actual,native){
 const check=buildNativeModePlan(plan);
 if(!exact(plan,Object.keys(check))||JSON.stringify(check)!==JSON.stringify(plan))fail('altered reviewed plan');
 if(!exact(actual,['mode','marker','pid','createdMs','identity','sessionId','admin','launcherPath','launcherSha256','scriptPath','scriptSha256','argv','profilePath','markerPath','markerContent','profileEmpty','profileAbsentBefore','markerAbsentBefore','noReparse','observedAtMs'])||
    !Number.isSafeInteger(actual.pid)||actual.pid<1||!Number.isSafeInteger(actual.createdMs)||!Number.isSafeInteger(actual.observedAtMs)||actual.observedAtMs<actual.createdMs||
    actual.mode!==plan.mode||actual.marker!==plan.marker||actual.markerContent!==plan.marker||actual.admin!==false||!Number.isSafeInteger(actual.sessionId)||actual.sessionId<1||typeof actual.identity!=='string'||!actual.identity.includes('\\')||
    !samePath(actual.launcherPath,plan.launcherPath)||actual.launcherSha256!==plan.launcherSha256||!samePath(actual.scriptPath,plan.scriptPath)||actual.scriptSha256!==plan.scriptSha256||
    !Array.isArray(actual.argv)||actual.argv.some(s=>typeof s!=='string')||JSON.stringify(actual.argv)!==JSON.stringify(plan.argv)||digest(actual.argv)!==plan.launcherArgvSha256||
    !samePath(actual.profilePath,plan.profilePath)||!samePath(actual.markerPath,plan.markerPath)||actual.profileEmpty!==true||actual.profileAbsentBefore!==true||actual.markerAbsentBefore!==true||actual.noReparse!==true)fail('actual executable argv marker profile or ordinary session mismatched');
 if(!exact(native,['root','sessionId','identity','image','startMs','endMs'])||!exact(native.root,['pid','createdMs','processSequence'])||!(/^[1-9][0-9]{0,19}$/.test(native.root.processSequence))||native.root.pid!==actual.pid||native.root.createdMs!==actual.createdMs||native.sessionId!==actual.sessionId||native.identity!==actual.identity||!samePath(native.image,actual.launcherPath)||!Number.isSafeInteger(native.startMs)||!Number.isSafeInteger(native.endMs)||native.startMs<actual.createdMs||native.startMs>actual.observedAtMs||native.endMs<actual.observedAtMs)fail('actual readback not bound to exact native job root');
 return {mode:plan.mode,launcher:native.root,launcherPath:actual.launcherPath,launcherSha256:actual.launcherSha256,launcherArgvSha256:digest(actual.argv),profilePath:actual.profilePath,marker:actual.marker,qualification:'ordinary-limited-no-browser-only'};
}
