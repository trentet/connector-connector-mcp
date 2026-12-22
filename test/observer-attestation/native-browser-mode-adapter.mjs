// Pure adapter for independently observed real browser proof. No browser launch,
// signature, credential, permission or proof-file action. A benign qualification
// from a different run cannot be reused: the actual launcher, native root, browser
// creation identity and prelaunch/observed timestamps must belong to this job.
import {normalizeNativeProcessTrace,produceObservedNativeEvidence} from './native-process-adapter.mjs';
import {buildNativeModePlan,qualifyNativeModeReadback} from './native-mode-launch-contract.mjs';
import {bindActualBrowserReadback} from './native-browser-readback.mjs';
const fail=s=>{throw Error('NATIVE_BROWSER_MODE: '+s)};
const same=(a,b)=>typeof a==='string'&&typeof b==='string'&&a.toLowerCase()===b.toLowerCase();
const sha=s=>typeof s==='string'&&/^[a-f0-9]{64}$/.test(s);

export function produceNativeBrowserModeEvidence({reviewedLaunch,launcherReadback,browserReadback,proof,native,jobReadback,baselineCache,baselineAt,finalCache,finalAt,nativeSamples,limitedToken,lastJobExitUpperBoundMs}){
 const {planInput,cacheRoot,browser,identity,sessionId}=reviewedLaunch;
 const p=buildNativeModePlan(planInput), a=launcherReadback, b=browserReadback;
 if(!browser||browser.mode!==p.mode||!sha(browser.browserSha256)||!sha(browser.coreSha256)||typeof browser.patchrightVersion!=='string'||!browser.patchrightVersion||
    proof?.mode!==p.mode||!same(proof.executablePath,browser.executablePath)||proof.flags!==browser.flags||
    proof.browserSha256!==browser.browserSha256||proof.coreSha256!==browser.coreSha256||proof.patchrightVersion!==browser.patchrightVersion||
    a?.identity!==identity||a?.sessionId!==sessionId||a?.admin!==false||proof.before?.identity!==identity||proof.after?.identity!==identity||
    !b||b.identity!==identity||b.sessionId!==sessionId||!Number.isSafeInteger(b.observedAtMs)||!Number.isSafeInteger(b.createdMs)||!Number.isSafeInteger(b.pid))
    fail('reviewed host, mode, binary, core, flags or actual ordinary identity mismatch');
 if(native?.postExitCensus&&native.postExitCensus.jobExitUpperBoundMs!==lastJobExitUpperBoundMs)fail('deferred census not bound to protected job-zero readback');
 const {trace,job,identities,sessions}=normalizeNativeProcessTrace({native,jobReadback,cacheRoot,baselineCache});
 const root=identities.get(Number(jobReadback.rootPid)), br=identities.get(b.pid);
 const token=/^root=(\d+) observed=([0-9,]+) totalAssigned=(\d+) activeEnd=0 terminatedAccounting=0 breakawayAllowed=false nestedAssignment=true tokenIdentity=([^ ]+) sessionId=([1-9]\d*) admin=false$/.exec(limitedToken);
 if(!root||!br||!token||Number(token[1])!==root.pid||Number(token[3])!==job.totalAssigned||
    token[2].split(',').sort().join(',')!==jobReadback.observedPids.slice().sort().join(',')||
    token[4]!==identity||Number(token[5])!==sessionId||[...sessions.values()].some(s=>s!==sessionId)||
    root.pid===br.pid||br.createdMs!==b.createdMs||a.observedAtMs>=br.createdMs||b.observedAtMs<br.createdMs)fail('actual ordinary Limited token, job or browser creation identity mismatch');
 const rowsFor=id=>trace.rows.filter(r=>r.process.pid===id.pid&&r.process.processSequence===id.processSequence);
 const edges=id=>{const r=rowsFor(id),s=r.filter(x=>x.kind==='start'),e=r.filter(x=>x.kind==='stop');if(s.length!==1||e.length!==1)fail('missing exact process lifecycle');return [s[0],e[0]]};
 const [ls,le]=edges(root),[bs,be]=edges(br);
 if(!same(bs.path,b.browserPath)||bs.parent?.pid!==root.pid||bs.parent?.processSequence!==root.processSequence||b.observedAtMs>=be.atMs)fail('browser not independently observed alive as a direct child of exact launcher');
 const qualification=qualifyNativeModeReadback(p,a,{root,sessionId,identity,image:ls.path,startMs:ls.atMs,endMs:le.atMs});
 const bound=bindActualBrowserReadback({mode:p.mode,marker:p.marker,profileRoot:p.profilePath,expected:browser,actual:b});
 // A raw profile is independently prescribed. For Patchright, the permitted
 // actual profile is independently constrained to its dedicated direct child by
 // bindActualBrowserReadback; the full exact dynamic path is then bound to v2.
 const reviewed={mode:p.mode,cacheRoot,launcherPath:p.launcherPath,launcherSha256:p.launcherSha256,launcherArgvSha256:p.launcherArgvSha256,profilePath:bound.profilePath,marker:bound.marker};
 const observed={...bound,identity,sessionId,admin:false,launcherPid:String(root.pid),launcherCreatedMs:root.createdMs,launcherPath:qualification.launcherPath,launcherSha256:qualification.launcherSha256,launcherArgvSha256:qualification.launcherArgvSha256,browserPid:String(br.pid),browserCreatedMs:br.createdMs};
 return produceObservedNativeEvidence({proof,reviewed,observed,native,jobReadback,baselineCache,baselineAt,finalCache,finalAt,nativeSamples});
}
