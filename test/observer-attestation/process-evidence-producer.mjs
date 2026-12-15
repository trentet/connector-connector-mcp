// Pure normalization only. Does not launch, observe, attest, or sign anything.
// Caller must be the independently reviewed native collector, passing every
// normalized event, not a filtered process enumeration or candidate assertion.
import {validateProcessEvidenceV2} from './process-evidence-v2.mjs';
const fail=s=>{throw new Error('WINDOWS_FIXTURE_NATIVE_AUTH: producer: '+s);};
const exact=(x,keys)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).sort().join('|')===keys.slice().sort().join('|');
const norm=x=>typeof x==='string'?x.replaceAll('/','\\').toLowerCase():'';
const validId=x=>exact(x,['pid','createdMs','processSequence'])&&Number.isSafeInteger(x.pid)&&x.pid>0&&Number.isSafeInteger(x.createdMs)&&x.createdMs>=0&&typeof x.processSequence==='string'&&/^[1-9][0-9]{0,19}$/.test(x.processSequence);
const key=x=>{if(!validId(x))fail('incomplete native identity');return x.pid+':'+x.createdMs+':'+x.processSequence;};
const same=(a,b)=>key(a)===key(b);
const abs=x=>/^[a-z]:\\[^\\]/i.test(x)&&!x.split('\\').some(y=>y==='.'||y==='..');
const inside=(p,root)=>p===root||p.startsWith(root+'\\');
const sha=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);

// Reviewed is supplied by protected launch configuration. Observed comes from
// actual executable/argument readback and native job identity, never the plan.
export function produceProcessEvidenceV2({proof,reviewed,observed,trace,job,baselineCache,finalCache,nativeSamples}){
 if(!exact(reviewed,['mode','cacheRoot','launcherPath','launcherSha256','launcherArgvSha256','profilePath','marker'])||
    !exact(observed,['mode','launcher','launcherPath','launcherSha256','launcherArgvSha256','browser','browserPath','browserFlags','profilePath','marker','browserProcessCount'])||
    !['raw','patchright'].includes(reviewed.mode)||reviewed.mode!==proof?.mode||observed.mode!==reviewed.mode||
    !abs(norm(reviewed.cacheRoot))||!abs(norm(reviewed.launcherPath))||!abs(norm(reviewed.profilePath))||
    !inside(norm(proof.executablePath),norm(reviewed.cacheRoot))||
    !sha(reviewed.launcherSha256)||!sha(reviewed.launcherArgvSha256)||
    norm(observed.launcherPath)!==norm(reviewed.launcherPath)||observed.launcherSha256!==reviewed.launcherSha256||
    observed.launcherArgvSha256!==reviewed.launcherArgvSha256||
    norm(observed.browserPath)!==norm(proof.executablePath)||observed.browserFlags!==proof.flags||
    norm(observed.profilePath)!==norm(reviewed.profilePath)||observed.marker!==reviewed.marker||
    observed.browserProcessCount!==1||same(observed.launcher,observed.browser))
    fail('reviewed launch and actual executable/arguments/profile do not match');
 if(!exact(trace,['source','startedMs','endedMs','eventsLost','buffersLost','rows'])||
    trace.source!=='windows-etw-kernel-process-job/v1'||trace.eventsLost!==0||trace.buffersLost!==0||
    !Array.isArray(trace.rows)||trace.rows.length===0||trace.rows.length>100000||
    !job||!Array.isArray(job.members))fail('native trace or job incomplete');
 const ids=new Set(job.members.map(key));
 if(ids.size!==job.members.length||!ids.has(key(observed.launcher))||!ids.has(key(observed.browser)))fail('launch identities not in actual job');
 const events=[];
 let last=trace.startedMs;
 for(const row of trace.rows){
   if(!exact(row,['kind','atMs','process','parent','path'])||
      !['start','stop'].includes(row.kind)||!Number.isSafeInteger(row.atMs)||row.atMs<last||row.atMs>trace.endedMs||
      !abs(norm(row.path)))fail('malformed or unordered native trace');
   last=row.atMs;
   const id=key(row.process);
   const contained=ids.has(id);
   if(!contained){
      if(inside(norm(row.path),norm(reviewed.cacheRoot)))fail('unattributed cache process during observation');
      // An event outside the job whose exact parent is inside it is an escape,
      // including an otherwise unrelated executable.
      if(row.parent!==null&&ids.has(key(row.parent)))fail('descendant outside observed job');
      continue;
   }
   const isLauncher=same(row.process,observed.launcher);
   if(isLauncher&&row.parent!==null&&ids.has(key(row.parent)))fail('launcher parent unexpectedly in job');
   if(!isLauncher&&(row.parent===null||!ids.has(key(row.parent))))fail('job member without exact observed job parent');
   events.push({sequence:events.length+1,kind:row.kind,atMs:row.atMs,process:structuredClone(row.process),
     parent:isLauncher?null:structuredClone(row.parent),path:row.path,jobId:job.id,
     flags:row.kind==='start'&&same(row.process,observed.browser)?observed.browserFlags:null});
 }
 const processEvidence={source:trace.source,startedMs:trace.startedMs,endedMs:trace.endedMs,eventsLost:trace.eventsLost,buffersLost:trace.buffersLost,root:structuredClone(observed.browser),launcher:{process:structuredClone(observed.launcher),path:observed.launcherPath,sha256:observed.launcherSha256,argvSha256:observed.launcherArgvSha256,mode:observed.mode,profilePath:observed.profilePath,marker:observed.marker},events,job:structuredClone(job),baselineCache:structuredClone(baselineCache),finalCache:structuredClone(finalCache),nativeSamples:structuredClone(nativeSamples)};
 const candidate={...proof,schema:2,processEvidence};
 validateProcessEvidenceV2(candidate);
 return candidate;
}
