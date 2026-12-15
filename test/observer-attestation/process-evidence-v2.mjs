// Fixture-only proof v2 verifier. This exact standalone function is copied into the
// independently reviewed privileged signer; no privileged candidate imports.
// The producer must supply loss-checked native process/job observations, not
// reconstruct them from marker-only process enumeration or fabricate samples.
export function validateProcessEvidenceV2(proof) {
  const fail = s => { throw new Error('WINDOWS_FIXTURE_NATIVE_AUTH: observation proof not exact: '+s); };
  const t=proof?.processEvidence;
  const before=Date.parse(proof?.before?.at), after=Date.parse(proof?.after?.at);
  const windowMs=proof?.after?.windowMinutes*60000;
  const int=n=>Number.isSafeInteger(n)&&n>=0;
  const exact=(x,keys)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).sort().join('|')===keys.slice().sort().join('|');
  const validId=x=>exact(x,['pid','createdMs','processSequence'])&&int(x.pid)&&x.pid>0&&int(x.createdMs)&&typeof x.processSequence==='string'&&/^[1-9][0-9]{0,19}$/.test(x.processSequence);
  const key=x=>x.pid+':'+x.createdMs+':'+x.processSequence;
  const same=(a,b)=>validId(a)&&validId(b)&&key(a)===key(b);
  const norm=x=>typeof x==='string'?x.replaceAll('/','\\').toLowerCase():'';
  const path=norm(proof?.executablePath);
  const absolute=x=>/^[a-z]:\\[^\\]/i.test(x)&&!x.split('\\').some(y=>y==='.'||y==='..');
  const hash=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
  const l=t?.launcher;
  if(!['patchright','raw'].includes(proof?.mode)||
     !exact(l,['process','path','sha256','argvSha256','mode','profilePath','marker'])||
     !validId(l.process)||same(l.process,t?.root)||l.mode!==proof.mode||
     !absolute(norm(l.path))||!norm(l.path).endsWith('\\node.exe')||
     !hash(l.sha256)||!hash(l.argvSha256)||!absolute(norm(l.profilePath))||
     typeof l.marker!=='string'||!/^--cc-native-auth-fixture-probe=[0-9a-f-]{36}$/.test(l.marker))
     fail('missing exact reviewed launcher identity');
  if(proof?.schema!==2 || !path || !int(before)||!int(after)||!int(windowMs)||windowMs<60000||
    !exact(t,['source','startedMs','endedMs','eventsLost','buffersLost','root','launcher','events','job','baselineCache','finalCache','nativeSamples'])||
    t.source!=='windows-etw-kernel-process-job/v1'||t.eventsLost!==0||t.buffersLost!==0||
    !int(t.startedMs)||!int(t.endedMs)||t.startedMs>before||t.endedMs<after||!validId(t.root)||
    !Array.isArray(t.baselineCache)||t.baselineCache.length!==0||!Array.isArray(t.finalCache)||t.finalCache.length!==0||
    !Array.isArray(t.events)||t.events.length<2||t.events.length>256) fail('missing or lossy native process observation');
  const j=t.job;
  if(!exact(j,['id','breakawayAllowed','assignmentVerified','members','activeAtEnd','totalAssigned','totalExited','limitTerminated'])||
     typeof j.id!=='string'||!j.id||j.breakawayAllowed!==false||j.assignmentVerified!==true||
     !Array.isArray(j.members)||!Array.isArray(j.activeAtEnd)||j.activeAtEnd.length!==0||
     j.members.some(x=>!validId(x))||new Set(j.members.map(key)).size!==j.members.length||
     j.totalAssigned!==j.members.length||j.totalExited!==j.members.length||j.limitTerminated!==0)fail('isolated job membership is incomplete');
  const seen=new Map(),pids=new Set(),sequences=new Set(),stopped=new Set();
  let last=t.startedMs,finalExit=0,rootCount=0,launcherCount=0;
  for(let i=0;i<t.events.length;i++){
    const e=t.events[i];
    if(!exact(e,['sequence','kind','atMs','process','parent','path','jobId','flags'])||
      e.sequence!==i+1||!int(e.atMs)||e.atMs<last||e.atMs>after||!validId(e.process)||
      e.jobId!==j.id||!norm(e.path))fail('process event gap, identity or containment mismatch');
    const id=key(e.process);last=e.atMs;
    if(e.kind==='start'){
      if(e.atMs<e.process.createdMs||e.atMs-e.process.createdMs>1000||e.atMs<before||pids.has(e.process.pid)||sequences.has(e.process.processSequence)||seen.has(id))fail('duplicate or reused process identity');
      pids.add(e.process.pid);sequences.add(e.process.processSequence);
      if(same(e.process,l.process)){
        launcherCount++;if(e.parent!==null||launcherCount!==1||norm(e.path)!==norm(l.path)||e.flags!==null)fail('wrong exact isolated launcher root');
      }else{
        if(!validId(e.parent)||!seen.has(key(e.parent))||stopped.has(key(e.parent))||e.parent.createdMs>e.process.createdMs)fail('unexplained descendant or parent identity');
        if(same(e.process,t.root)){
          rootCount++;if(rootCount!==1||norm(e.path)!==path||e.flags!==proof.flags)fail('wrong exact browser root');
        }else if(e.flags!==null)fail('unexpected descendant root flags');
      }
      seen.set(id,{path:norm(e.path),parent:e.parent});
    }else if(e.kind==='stop'){
      const s=seen.get(id);
      if(!s||stopped.has(id)||e.atMs<e.process.createdMs||norm(e.path)!==s.path||e.flags!==null||
        (s.parent===null?e.parent!==null:!same(s.parent,e.parent)))fail('unmatched or altered process stop');
      stopped.add(id);finalExit=Math.max(finalExit,e.atMs);
    }else fail('unknown process event');
  }
  if(rootCount!==1||launcherCount!==1||seen.size!==stopped.size||seen.size!==j.members.length||j.members.some(x=>!seen.has(key(x)))||
    after-finalExit<windowMs)fail('residual child, unknown process or post-exit window incomplete');
  // Fixed maximum sample gap; the retained latest Security record must never
  // decrease, the failure record/time and actual policy must remain exact.
  const ss=t.nativeSamples;
  if(!Array.isArray(ss)||ss.length<2||ss.length>512)fail('native observation coverage missing');
  let prev=before,record=proof.before.securityRecord;
  for(let i=0;i<ss.length;i++){
    const s=ss[i];
    if(!exact(s,['atMs','securityRecord','lastFailureRecord','lastFailureAt','windowMinutes','locked','status'])||
      !int(s.atMs)||s.atMs<prev||(i>0&&s.atMs===prev)||s.atMs-prev>30000||!int(s.securityRecord)||s.securityRecord<record||
      s.lastFailureRecord!==proof.before.lastFailureRecord||s.lastFailureAt!==proof.before.lastFailureAt||
      s.windowMinutes!==proof.before.windowMinutes||s.locked!==false||s.status!=='OK')fail('native observation gap, delayed failure or changed policy');
    if(i===0&&(s.atMs!==before||s.securityRecord!==proof.before.securityRecord))fail('native baseline mismatch');
    prev=s.atMs;record=s.securityRecord;
  }
  if(prev!==after||record!==proof.after.securityRecord||proof.before.windowMinutes!==proof.after.windowMinutes||
     proof.before.lastFailureAt!==proof.after.lastFailureAt)fail('native final sample mismatch');
  return true;
}
