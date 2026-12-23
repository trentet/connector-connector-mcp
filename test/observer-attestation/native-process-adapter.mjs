// Pure adapter for the independently collected Windows Kernel-Process event stream.
// No privilege, browser launch, fabricated samples or proof write. The protected
// collector must supply actual ControlTrace counters, QueryDosDevice map, all process
// start/stop rows, baseline/final cache snapshots and actual job accounting.
import path from 'node:path';
import {produceProcessEvidenceV2} from './process-evidence-producer.mjs';
const fail=s=>{throw new Error('WINDOWS_FIXTURE_NATIVE_AUTH: native adapter: '+s);};
const exact=(x,keys)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).sort().join('|')===keys.slice().sort().join('|');
const nat=n=>Number.isSafeInteger(n)&&n>=0;
const pid=x=>{if(typeof x!=='string'||!(/^\d+$/.test(x.trim())||/^0x[0-9a-f]+$/i.test(x.trim())))fail('invalid native PID');const n=Number(x.trim());if(!nat(n)||n>0xffffffff)fail('invalid native PID');return n;};
const seq=x=>{if(typeof x!=='string'||!/^[1-9][0-9]{0,19}$/.test(x.trim()))fail('invalid native process sequence');return x.trim();};
const ms=x=>{if(typeof x!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/.test(x.trim()))fail('invalid native time');const n=Date.parse(x.trim());if(!nat(n))fail('invalid native time');return n;};
const k=x=>x.pid+':'+x.createdMs+':'+x.processSequence;
const norm=x=>x.toLowerCase();
const bareImage=x=>typeof x==='string'&&/^[A-Za-z0-9_. -]{1,260}$/.test(x.trim());
const browserLike=x=>/^(?:chrome|chromium|headless_shell|crashpad)/i.test(x.trim());
const within=(p,root)=>norm(p)===norm(root)||norm(p).startsWith(norm(root)+'\\');
const validDrive=x=>typeof x==='string'&&/^[A-Za-z]:$/.test(x);
export function resolveNativeImage(raw, driveMap){
 if(typeof raw!=='string'||!raw.trim())fail('missing native image path');
 let s=raw.trim().replaceAll('/','\\');
 if(s.startsWith('\\??\\'))s=s.slice(4);
 if(/^\\Device\\HarddiskVolume[^\\]+\\/i.test(s)){
   const matches=driveMap.filter(x=>within(s,x.native));
   if(matches.length!==1)fail('native image has missing or ambiguous device mapping');
   s=matches[0].drive+s.slice(matches[0].native.length);
 }
 if(!/^[A-Za-z]:\\[^\\]/.test(s)||s.split('\\').some(x=>x==='.'||x==='..')||path.win32.normalize(s)!==s)fail('noncanonical native image path');
 return s;
}
function checkMap(m){
 if(!Array.isArray(m)||m.length===0||m.some(x=>!exact(x,['native','drive'])||typeof x.native!=='string'||!/^\\Device\\HarddiskVolume[^\\]+$/i.test(x.native)||!validDrive(x.drive))||
    new Set(m.map(x=>norm(x.native))).size!==m.length||new Set(m.map(x=>norm(x.drive))).size!==m.length)fail('invalid or ambiguous actual drive map');
}
// Only ETW System.TimeCreated may carry a local explicit offset. Normalize
// the whole-second instant, preserving all FILETIME precision separately.
export function normalizePreciseEventTime(x){
 const m=typeof x==='string'&&/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:\d{2})$/.exec(x);
 if(!m||/[1-9]/.test((m[2]??'').slice(7)))fail('invalid precise deferred census event time');
 const wall=Date.parse(m[1]+'Z'), zone=m[3];
 if(!Number.isSafeInteger(wall)||new Date(wall).toISOString().slice(0,19)!==m[1])fail('invalid precise deferred census event calendar');
 let offset=0;
 if(zone!=='Z'){
   const h=Number(zone.slice(1,3)),min=Number(zone.slice(4,6));
   if(h>14||min>59||(h===14&&min!==0)||zone==='-00:00')fail('invalid precise deferred census event offset');
   offset=(h*60+min)*(zone[0]==='-'?-1:1);
 }
 const utc=new Date(wall-offset*60000).toISOString();
 if(!/^\d{4}-/.test(utc))fail('invalid precise deferred census event range');
 return utc.slice(0,19)+'.'+(m[2]??'').padEnd(9,'0')+'Z';
}
export function normalizeNativeProcessTrace({native,jobReadback,cacheRoot,baselineCache}){
 const nativeKeys=['source','requestedAt','startedAt','endedAt','eventsLost','logBuffersLost','realtimeBuffersLost','buffersWritten','driveMap','rows'];
 if((!exact(native,nativeKeys)&&!exact(native,[...nativeKeys,'pretraceBrowserInventory'])&&!exact(native,[...nativeKeys,'pretraceBrowserInventory','postExitCensus'])&&!exact(native,[...nativeKeys,'postExitCensus']))||
    native.source!=='Microsoft-Windows-Kernel-Process/22FB2CD6-0E7B-422B-A0C7-2FAD1FD0E716'||native.eventsLost!==0||native.logBuffersLost!==0||native.realtimeBuffersLost!==0||
    !nat(native.buffersWritten)||native.buffersWritten<1||!Array.isArray(native.rows)||!native.rows.length||native.rows.length>100000)fail('lossy or incomplete actual trace');
 checkMap(native.driveMap);
 const requestedMs=ms(native.requestedAt),startedMs=ms(native.startedAt),endedMs=ms(native.endedAt);
 if(startedMs<requestedMs||endedMs<=startedMs||!Array.isArray(baselineCache)||baselineCache.length!==0)fail('trace window or cache baseline not clean');
 const cache=resolveNativeImage(cacheRoot,native.driveMap);
 // Exact protected native handle snapshots corroborate an unrelated pre-existing
 // browser stop whose ETW image is basename-only. This is not a fabricated start.
 // Historical captures without it preserve the original strict rejection.
 const exactTicks=x=>{
   const m=typeof x==='string'&&/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?Z$/.exec(x);
   // ETW XML can render 9 fractional digits while GetProcessTimes is a 100ns FILETIME.
   // Only zero-padding is representational; never round away a meaningful sub-tick.
   if(!m||/[1-9]/.test((m[2]??'').slice(7)))fail('invalid precise pretrace creation time');ms(x);
   return m[1]+'.'+(m[2]??'').padEnd(9,'0')+'Z';
 };
 const pretrace=new Map(),pretraceStopped=new Set();
 if(Object.hasOwn(native,'pretraceBrowserInventory')){
   const v=native.pretraceBrowserInventory;
   if(!exact(v,['source','startedAt','endedAt','rows'])||v.source!=='Win32_Process+OpenProcess/GetProcessTimes/QueryFullProcessImageNameW'||!Array.isArray(v.rows)||v.rows.length>2048)fail('invalid protected pretrace inventory');
   const b=ms(v.startedAt),e=ms(v.endedAt);
   if(e<b||e-b>10000||e>requestedMs||requestedMs-e>1000)fail('invalid protected pretrace inventory window');
   for(const r of v.rows){
     if(!exact(r,['pid','createdAt','path','name'])||!bareImage(r.name)||!browserLike(r.name))fail('invalid protected pretrace browser row');
     const n=pid(r.pid),created=ms(r.createdAt),image=resolveNativeImage(r.path,native.driveMap);
     if(n===0||created>b||pretrace.has(n)||within(image,cache)||norm(path.win32.basename(image))!==norm(r.name))fail('unsafe or ambiguous protected pretrace browser row');
     pretrace.set(n,{created:exactTicks(r.createdAt),image,name:r.name});
   }
 }
 if(!exact(jobReadback,['id','rootPid','observedPids','totalAssigned','activeAtEnd','limitTerminated','breakawayAllowed','assignmentVerified'])||
    typeof jobReadback.id!=='string'||!jobReadback.id||!Array.isArray(jobReadback.observedPids)||!jobReadback.observedPids.length||
    jobReadback.totalAssigned!==jobReadback.observedPids.length||jobReadback.activeAtEnd!==0||jobReadback.limitTerminated!==0||jobReadback.breakawayAllowed!==false||jobReadback.assignmentVerified!==true)fail('actual job accounting not complete');
 const rootPid=pid(jobReadback.rootPid), jobPids=new Set(jobReadback.observedPids.map(pid));
 if(jobPids.size!==jobReadback.observedPids.length||!jobPids.has(rootPid))fail('duplicate or missing job PID');
 const active=new Map(),all=new Map(),creationEvidence=new Map(),members=new Map(),sessions=new Map(),exited=new Set(),reusedOutsideJob=new Set(),delayedUnrelatedStarts=new Set(),rows=[];
 let last=requestedMs,lastJobExitAt=-1;
 const isMember=p=>p!=null&&members.has(p.pid)&&k(members.get(p.pid))===k(p);
 for(const r of native.rows){
   if(!exact(r,['eventId','eventAt','processId','parentProcessId','createTime','exitTime','processSequenceNumber','imageName','sessionId'])||
      !['1','2'].includes(r.eventId))fail('unexpected native process row');
   const atMs=ms(r.eventAt), process={pid:pid(r.processId),createdMs:ms(r.createTime),processSequence:seq(r.processSequenceNumber)};
   if(process.pid===0||atMs<last||atMs>endedMs||process.createdMs>atMs)fail('native event ordering or identity mismatch');
   last=atMs;
   const id=k(process);
   if(r.eventId==='1'){
      if(process.createdMs<requestedMs||active.has(process.pid)||all.has(id)||r.exitTime!=='')fail('invalid native process start');
      const parentPid=pid(r.parentProcessId),sessionId=pid(r.sessionId),image=resolveNativeImage(r.imageName,native.driveMap);
      if(parentPid===process.pid)fail('self parent');
      const parent=active.get(parentPid)?.process??null;
      // Kernel notification latency for a completely unrelated, post-job
      // generation is distinct from its actual process creation timestamp.
      // Retain the real timestamps; require its exact complete lifecycle.
      if(atMs-process.createdMs>1000){
         if(jobPids.has(process.pid)||jobPids.has(parentPid)||isMember(parent)||
            within(image,cache)||members.size!==jobPids.size||
            [...members.values()].some(x=>!exited.has(k(x)))||
            lastJobExitAt<0||process.createdMs<=lastJobExitAt)
           fail('invalid native process start');
         delayedUnrelatedStarts.add(id);
      }
      if(jobPids.has(process.pid)&&members.has(process.pid)){
         // Windows may recycle a numeric PID during the full post-job security
         // observation. Only after EVERY independently accounted job identity
         // has exited; no cache image, job ancestry, ambiguous prior parent,
         // overlapping creation or reused sequence is permitted. The distinct
         // new identity is retained in the full trace and must itself exit.
         if(members.size!==jobPids.size||[...members.values()].some(x=>!exited.has(k(x)))||
            process.createdMs<=lastJobExitAt||process.processSequence===members.get(process.pid).processSequence||
            isMember(parent)||(!parent&&jobPids.has(parentPid))||within(image,cache))fail('reused native job PID');
         reusedOutsideJob.add(id);
      }else if(jobPids.has(process.pid)){
         if(atMs<startedMs||process.createdMs<startedMs)fail('job started before native trace ready');
         if(process.pid!==rootPid&&(!parent||!isMember(parent)))fail('job child missing observed parent');
         if(process.pid===rootPid&&isMember(parent))fail('wrong launcher parent');
         members.set(process.pid,process);sessions.set(process.pid,sessionId);
      }else if(isMember(parent))fail('native descendant escaped actual job');
      if(within(image,cache)&&!isMember(process))fail('unattributed cache process in native trace');
      const row={kind:'start',atMs,process,parent,path:image};
      active.set(process.pid,row);all.set(id,row);creationEvidence.set(id,r.createTime);if(atMs>=startedMs)rows.push(row);
      // sessionId is required native data even though the guard's protected identity
      // verification binds the session independently of the process-event schema.
      if(!nat(sessionId))fail('invalid native session');
   }else{
      if(r.parentProcessId!==''||r.sessionId!==''||!r.exitTime)fail('unexpected native stop shape');
      const exitMs=ms(r.exitTime);
      if(exitMs<process.createdMs||exitMs>atMs)fail('invalid native exit time');
      const start=active.get(process.pid);
      // The actual ETW event timestamp can trail an unrelated process's
      // ExitTime. Keep both native times and the complete event stream; never
      // backdate or omit an event. Only an already observed, fully identified,
      // non-cache process begun after ALL job identities exited may have a
      // delayed notification. Unknown/pretrace, job/reused job PID, cache,
      // mismatched creation/sequence/name and pre-exit notifications retain
      // the strict original one-second bound.
      if(atMs-exitMs>1000){
         if(!start||k(start.process)!==id||jobPids.has(process.pid)||within(start.path,cache)||
            !r.imageName||norm(path.win32.basename(start.path))!==norm(r.imageName.trim())||
            members.size!==jobPids.size||[...members.values()].some(x=>!exited.has(k(x)))||
            lastJobExitAt<0||process.createdMs<=lastJobExitAt||exitMs<lastJobExitAt||
            isMember(start.parent)||exactTicks(creationEvidence.get(id))!==exactTicks(r.createTime))
           fail('invalid native exit time');
      }
      if(!start){
         // A pretrace process may exit during the window. A clean actual cache baseline
         // excludes pre-existing cache processes; any supplied cache image or job PID
         // must still fail. Never skip a stop for a process created in the trace.
         if(process.createdMs>=startedMs||jobPids.has(process.pid))fail('unmatched native stop');
         if(r.imageName){
            // Kernel stop ImageName is often basename-only (sometimes 15-character
            // truncation). A pre-ready unrelated stop is not a process start.
            if(bareImage(r.imageName)){
               if(browserLike(r.imageName)){
                 const prior=pretrace.get(process.pid);
                 // Exact 100ns creation identity and native handle path are required.
                 // No fallback, truncated basename, PID-only match or cache/job stop.
                 if(!prior||pretraceStopped.has(process.pid)||prior.created!==exactTicks(r.createTime)||norm(prior.name)!==norm(r.imageName.trim())||within(prior.image,cache))fail('unmatched native stop');
                 pretraceStopped.add(process.pid);
               }
            }
            else if(within(resolveNativeImage(r.imageName,native.driveMap),cache))fail('unmatched native stop');
         }
         continue;
      }
      if(k(start.process)!==id||exited.has(id))fail('altered native stop identity');
      if(delayedUnrelatedStarts.has(id)&&(!r.imageName||
         norm(path.win32.basename(start.path))!==norm(r.imageName.trim())||
         exactTicks(creationEvidence.get(id))!==exactTicks(r.createTime)))
         fail('altered delayed native start identity');
      if(r.imageName){
         const name=r.imageName.trim(), base=path.win32.basename(start.path);
         // Real KPC ETW stop ImageName reports 14 characters for some unrelated
         // long basenames (114 events in the measured 30-minute raw run).
         // Only the already matched exact PID/creation/sequence may use that
         // prefix, never a job member or cache path. Complete ancestry, active
         // accounting, path and all other loss/ordering checks are unchanged.
         const match=bareImage(name)?(norm(name)===norm(base)||((name.length===15||(name.length===14&&!isMember(process)&&!within(start.path,cache)))&&base.length>name.length&&norm(base).startsWith(norm(name)))):norm(resolveNativeImage(name,native.driveMap))===norm(start.path);
         if(!match)fail('altered native stop identity');
      }
      active.delete(process.pid);exited.add(id);if(isMember(process))lastJobExitAt=Math.max(lastJobExitAt,atMs);if(atMs>=startedMs)rows.push({kind:'stop',atMs,process,parent:start.parent,path:start.path});
   }
 }
 if(members.size!==jobPids.size||[...members.values()].some(x=>!exited.has(k(x))))fail('job accounting does not match all native start/stop rows');
 if([...reusedOutsideJob].some(id=>!exited.has(id)))fail('reused native job PID has no exact completed unrelated lifecycle');
 if([...delayedUnrelatedStarts].some(id=>!exited.has(id)))fail('delayed unrelated native start has no exact completed lifecycle');
 // Prospectively collected CIM census rows only after the protected job reports
 // zero active processes. The independent full trace is mandatory already.
 // This never recovers an OpenProcess denial or changes the pretrace/active gate.
 // Every deferred row must be uniquely attributable to a new ordinary generation.
 if(Object.hasOwn(native,'postExitCensus')){
   const v=native.postExitCensus, bound=v?.jobExitUpperBoundMs;
   const reject=()=>fail('unqualified deferred census');
   const v2=v?.source==='Win32_Process+full-kernel-trace/post-job-v2';
   if(!Object.hasOwn(native,'pretraceBrowserInventory')||
      !exact(v,['source','jobExitUpperBoundMs','observations'])||
      (v.source!=='Win32_Process+full-kernel-trace/post-job-v1'&&!v2)||
      !nat(bound)||bound<lastJobExitAt||bound>=endedMs||!Array.isArray(v.observations)||v.observations.length>4096)reject();
   // CIM CreationDate has microsecond precision. Compare the exact bucket,
   // never a +/- time tolerance, and require exactly one versioned kernel start.
   // Exact 100ns ETW start/stop identity is independently enforced below.
   const bucket=x=>exactTicks(x).slice(0,26);
   const pids=new Set(),seen=new Set(),sampleWindows=new Map();
   for(const o of v.observations){
     const keys=['pid','createdAt','name','enumerationStartedAt','enumerationEndedAt','sampleAtMs'];
     const hasRecheck=o&&Object.hasOwn(o,'absenceRecheck');
     if(!(hasRecheck&&v2?exact(o,[...keys,'absenceRecheck']):exact(o,keys))||
        !bareImage(o.name)||!browserLike(o.name)||!nat(o.sampleAtMs))reject();
     const n=pid(o.pid),c=exactTicks(o.createdAt),b=exactTicks(o.enumerationStartedAt),e=exactTicks(o.enumerationEndedAt),bm=ms(o.enumerationStartedAt),em=ms(o.enumerationEndedAt);
     // No deferred row from existing job/pretrace generation, no active-phase
     // or retrospective identity. A recycled pretrace PID is allowed only if
     // the new generation demonstrably started after job zero, not the prior one.
     if(n===0||jobPids.has(n)||c.slice(26)!=='000Z'||ms(o.createdAt)<=bound||
        bm<bound||e<b||c>e||em-bm>10000||o.sampleAtMs<em||o.sampleAtMs-em>10000||o.sampleAtMs>endedMs)reject();
     if(hasRecheck){
       const q=o.absenceRecheck;
       if(!exact(q,['startedAt','endedAt','count'])||q.count!==0||
          exactTicks(q.startedAt)<e||exactTicks(q.endedAt)<exactTicks(q.startedAt)||ms(q.endedAt)>o.sampleAtMs)reject();
     }
     const key=n+':'+o.sampleAtMs,window=b+'|'+e;
     if(seen.has(key)||(sampleWindows.has(o.sampleAtMs)&&sampleWindows.get(o.sampleAtMs)!==window))reject();
     seen.add(key);sampleWindows.set(o.sampleAtMs,window);pids.add(n);
   }
   const starts=new Map(),stops=new Map();
   for(const r of native.rows){
     const n=pid(r.processId);
     if(!pids.has(n))continue;
     if(r.eventId==='1'){
       const key=n+':'+bucket(r.createTime),a=starts.get(key)??[];
       a.push(r);starts.set(key,a);
     }else{
       const key=n+':'+seq(r.processSequenceNumber),a=stops.get(key)??[];
       a.push(r);stops.set(key,a);
     }
   }
   for(const o of v.observations){
     const n=pid(o.pid),same=starts.get(n+':'+bucket(o.createdAt))??[];
     if(same.length!==1)reject();
     const start=same[0],c=exactTicks(start.createTime),generation={pid:n,createdMs:ms(start.createTime),processSequence:seq(start.processSequenceNumber)};
     const image=resolveNativeImage(start.imageName,native.driveMap),stopsFor=stops.get(n+':'+generation.processSequence)??[];
     if(!all.has(k(generation))||generation.createdMs<=bound||c>exactTicks(o.enumerationEndedAt)||ms(start.eventAt)>endedMs||
        jobPids.has(pid(start.parentProcessId))||isMember(all.get(k(generation)).parent)||within(image,cache)||
        norm(path.win32.basename(image))!==norm(o.name)||stopsFor.length>1)reject();
     if(Object.hasOwn(o,'absenceRecheck')&&stopsFor.length!==1)reject();
     if(stopsFor.length===1){
       const stop=stopsFor[0];
       if(exactTicks(stop.createTime)!==c||!exited.has(k(generation)))reject();
       const exit=exactTicks(stop.exitTime),event=normalizePreciseEventTime(stop.eventAt),begin=exactTicks(o.enumerationStartedAt);
       if(Object.hasOwn(o,'absenceRecheck')&&exit>exactTicks(o.absenceRecheck.endedAt))reject();
       if(exit<begin){
         // No tolerance or mere disappearance: independently observed absence
         // plus the exact prior emitted stop and no subsequent PID generation.
         if(!v2||!Object.hasOwn(o,'absenceRecheck')||exit<c||event<exit||event>=begin||
            native.rows.some(r=>r.eventId==='1'&&pid(r.processId)===n&&exactTicks(r.createTime)>c&&ms(r.createTime)<=o.sampleAtMs))reject();
       }
     }else if(exited.has(k(generation))||k(active.get(n)?.process??{})!==k(generation))reject();
   }
 }
 const job={id:jobReadback.id,breakawayAllowed:false,assignmentVerified:true,members:[...members.values()],activeAtEnd:[],totalAssigned:jobReadback.totalAssigned,totalExited:jobReadback.totalAssigned,limitTerminated:0};
 return {trace:{source:'windows-etw-kernel-process-job/v1',startedMs,endedMs,eventsLost:native.eventsLost,buffersLost:native.logBuffersLost+native.realtimeBuffersLost,rows},job,identities:members,sessions};
}
export function produceObservedNativeEvidence({proof,reviewed,observed,native,jobReadback,baselineCache,baselineAt,finalCache,finalAt,nativeSamples}){
 if(!exact(observed,['mode','identity','sessionId','admin','launcherPid','launcherCreatedMs','launcherPath','launcherSha256','launcherArgvSha256','browserPid','browserCreatedMs','browserPath','browserFlags','profilePath','marker','browserProcessCount']))fail('actual launcher/browser readback missing');
 const {trace,job,identities,sessions}=normalizeNativeProcessTrace({native,jobReadback,cacheRoot:reviewed.cacheRoot,baselineCache});
 const launcher=identities.get(pid(observed.launcherPid)),browser=identities.get(pid(observed.browserPid));
 if(!launcher||!browser||launcher.pid!==pid(jobReadback.rootPid)||launcher.createdMs!==observed.launcherCreatedMs||browser.createdMs!==observed.browserCreatedMs)fail('actual readback and native creation identity mismatch');
 if(typeof observed.identity!=='string'||!observed.identity||observed.identity!==proof.before?.identity||observed.identity!==proof.after?.identity||
    !nat(observed.sessionId)||observed.sessionId===0||observed.admin!==false||[...sessions.values()].some(x=>x!==observed.sessionId))
    fail('ordinary exact interactive launcher/session/token readback missing');
 const b=ms(baselineAt),f=ms(finalAt),before=ms(proof.before.at),after=ms(proof.after.at);
 const lastExit=Math.max(...trace.rows.filter(r=>r.kind==='stop'&&job.members.some(m=>k(m)===k(r.process))).map(r=>r.atMs));
 if(b<trace.startedMs||b>launcher.createdMs||Math.abs(b-before)>1000||f>trace.endedMs||Math.abs(f-after)>1000||
   !nat(proof.after.windowMinutes)||f-lastExit<proof.after.windowMinutes*60000)
   fail('actual timestamped cache observations do not cover the full proof window');
 if(native.postExitCensus){
   const v=native.postExitCensus;
   if(!Array.isArray(nativeSamples)||v.jobExitUpperBoundMs>f||f-v.jobExitUpperBoundMs<proof.after.windowMinutes*60000)
     fail('unqualified deferred census: full actual post-job window unavailable');
   for(const o of v.observations){
     const matches=nativeSamples.map((q,i)=>q.atMs===o.sampleAtMs?i:-1).filter(i=>i>=0);
     if(matches.length!==1||matches[0]===0||ms(o.enumerationStartedAt)<nativeSamples[matches[0]-1].atMs||o.sampleAtMs>f)
       fail('unqualified deferred census: actual native safety sample binding');
   }
 }
 const {identity,sessionId,admin,launcherPid,launcherCreatedMs,browserPid,browserCreatedMs,...rest}=observed;
 return produceProcessEvidenceV2({proof,reviewed,observed:{...rest,launcher,browser},trace,job,baselineCache,finalCache,nativeSamples});
}
