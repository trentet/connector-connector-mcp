// Independent native readback to pure ordinary non-browser launcher qualification.
// This is not the browser proof, signer or production launcher.
import {normalizeNativeProcessTrace} from './native-process-adapter.mjs';
import {buildNativeModePlan,qualifyNativeModeReadback} from './native-mode-launch-contract.mjs';
const fail=s=>{throw Error('NATIVE_MODE_JOB: '+s)};
export function qualifyNativeModeJob(readback,input){
 const {planInput,actual}=readback;
 const {native,jobReadback,cacheRoot,baselineCache,baselineAt,finalCache,finalAt,limitedToken,identity,failureBefore,failureAfter}=input;
 const p=buildNativeModePlan(planInput);
 const {trace,job,identities,sessions}=normalizeNativeProcessTrace({native,jobReadback,cacheRoot,baselineCache});
 const root=identities.get(Number(jobReadback.rootPid));
 const token=/^root=(\d+) observed=([0-9,]+) totalAssigned=(\d+) activeEnd=0 terminatedAccounting=0 breakawayAllowed=false nestedAssignment=true tokenIdentity=([^ ]+) sessionId=([1-9]\d*) admin=false$/.exec(limitedToken);
 if(!root||!token||Number(token[1])!==root.pid||Number(token[3])!==job.totalAssigned||token[2].split(',').sort().join(',')!==jobReadback.observedPids.slice().sort().join(',')||token[4]!==actual.identity||identity!==actual.identity||Number(token[5])!==actual.sessionId||[...sessions.values()].some(s=>s!==actual.sessionId))fail('actual ordinary Limited task and native job mismatch');
 const rows=trace.rows.filter(r=>job.members.some(x=>x.pid===r.process.pid&&x.processSequence===r.process.processSequence));
 const starts=rows.filter(r=>r.kind==='start'&&r.process.pid===root.pid),stops=rows.filter(r=>r.kind==='stop'&&r.process.pid===root.pid);
 // This benign probe may only contain Node and the Windows console host, never a browser.
 const allowed=new Set([p.launcherPath.toLowerCase(),'c:\\windows\\system32\\conhost.exe']);
 if(starts.length!==1||stops.length!==1||rows.some(r=>!allowed.has(r.path.toLowerCase()))||!Array.isArray(finalCache)||finalCache.length||!Number.isSafeInteger(failureBefore)||failureBefore!==failureAfter)fail('unexpected process, cache or native security change');
 const before=Date.parse(baselineAt),after=Date.parse(finalAt),last=Math.max(...rows.map(r=>r.atMs));
 if(!Number.isFinite(before)||!Number.isFinite(after)||before<trace.startedMs||before>starts[0].atMs||after<last||after>trace.endedMs)fail('timestamped cache readback not bound to real job');
 const result=qualifyNativeModeReadback(p,actual,{root,sessionId:sessions.get(root.pid),identity:token[4],image:starts[0].path,startMs:starts[0].atMs,endMs:stops[0].atMs});
 return {...result,actualNativeRows:native.rows.length,jobMembers:job.totalAssigned,jobEvents:rows.length,eventsLost:trace.eventsLost,buffersLost:trace.buffersLost,failureBefore,failureAfter};
}
