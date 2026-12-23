import assert from 'node:assert/strict';
import {test} from 'vitest';
import {normalizeNativeProcessTrace as normalize,produceObservedNativeEvidence as produce,resolveNativeImage,normalizePreciseEventTime} from './native-process-adapter.mjs';
import {validateProcessEvidenceV2 as privileged} from './trusted-observer-signer.mjs';
import {syntheticV2} from './synthetic-process-evidence-v2.mjs';
const end=Date.parse('2026-12-15T10:00:00Z');
const map=[{native:'\\Device\\HarddiskVolume4',drive:'C:'}];
const dt=x=>new Date(x).toISOString();
const dev=x=>x.replace(/^C:/i,map[0].native);
function input(mode='patchright'){
 const sample={identity:'KPC\\KnottyAI',at:dt(end),securityRecord:100,lastFailureRecord:4,lastFailureAt:dt(end-7200000),windowMinutes:30};
 const p=syntheticV2({mode,flags:'--disable-features=A',executablePath:'C:\\cache\\chrome.exe',before:{...sample,securityRecord:90},after:sample});
 const {processEvidence:t,...proof}=p,l=t.launcher;
 return {proof,reviewed:{mode,cacheRoot:'C:\\cache',launcherPath:l.path,launcherSha256:l.sha256,launcherArgvSha256:l.argvSha256,profilePath:l.profilePath,marker:l.marker},
 observed:{mode,identity:sample.identity,sessionId:1,admin:false,launcherPid:String(l.process.pid),launcherCreatedMs:l.process.createdMs,launcherPath:l.path,launcherSha256:l.sha256,launcherArgvSha256:l.argvSha256,browserPid:String(t.root.pid),browserCreatedMs:t.root.createdMs,browserPath:proof.executablePath,browserFlags:proof.flags,profilePath:l.profilePath,marker:l.marker,browserProcessCount:1},
 native:{source:'Microsoft-Windows-Kernel-Process/22FB2CD6-0E7B-422B-A0C7-2FAD1FD0E716',requestedAt:dt(t.startedMs),startedAt:dt(t.startedMs),endedAt:dt(t.endedMs),eventsLost:0,logBuffersLost:0,realtimeBuffersLost:0,buffersWritten:13,driveMap:structuredClone(map),rows:t.events.map(e=>({eventId:e.kind==='start'?'1':'2',eventAt:dt(e.atMs),processId:String(e.process.pid),parentProcessId:e.kind==='start'?String(e.parent?.pid??900):'',createTime:dt(e.process.createdMs),exitTime:e.kind==='stop'?dt(e.atMs):'',processSequenceNumber:e.process.processSequence,imageName:e.kind==='start'?dev(e.path):'',sessionId:e.kind==='start'?'1':''}))},
 jobReadback:{id:t.job.id,rootPid:String(l.process.pid),observedPids:t.job.members.map(x=>String(x.pid)),totalAssigned:t.job.totalAssigned,activeAtEnd:0,limitTerminated:0,breakawayAllowed:false,assignmentVerified:true},
 baselineCache:t.baselineCache,baselineAt:t.nativeSamples.length?dt(t.nativeSamples[0].atMs):'',finalCache:t.finalCache,finalAt:dt(t.nativeSamples.at(-1).atMs),nativeSamples:t.nativeSamples};
}
const reject=(change,why)=>{const x=input();change(x);assert.throws(()=>produce(x),why);};
test('REQ-G003 native device mapping preserves exact actual C: path',()=>assert.equal(resolveNativeImage('\\Device\\HarddiskVolume4\\cache\\chrome.exe',map),'C:\\cache\\chrome.exe'));
test('REQ-G003 native NT DOS prefix maps exact path',()=>assert.equal(resolveNativeImage('\\??\\C:\\cache\\chrome.exe',map),'C:\\cache\\chrome.exe'));
test('REQ-G003 native device mapping rejects unknown volume',()=>assert.throws(()=>resolveNativeImage('\\Device\\HarddiskVolume9\\cache\\chrome.exe',map),/missing or ambiguous/));
test('REQ-G003 native path rejects traversal',()=>assert.throws(()=>resolveNativeImage('C:\\cache\\..\\chrome.exe',map),/noncanonical/));
test('REQ-G003 normalizes observed mode-specific ETW and actual accounting into both verifiers',()=>assert.equal(privileged(produce(input())),true));
test('REQ-G003 normalizes actual raw mode contract into both verifiers',()=>assert.equal(privileged(produce(input('raw'))),true));
test('REQ-G003 handles actual tracerpt timestamp formats and hexadecimal PID',()=>{const x=input();const row=x.native.rows[0];row.eventAt=row.eventAt.replace('Z','0000Z');row.createTime=row.createTime.replace('Z','0000Z');row.processId='0x64';assert.equal(privileged(produce(x)),true);});
test('REQ-G003 rejects lost ETW event',()=>reject(x=>x.native.eventsLost=1,/lossy/));
test('REQ-G003 rejects lost log buffer',()=>reject(x=>x.native.logBuffersLost=1,/lossy/));
test('REQ-G003 rejects lost realtime buffer',()=>reject(x=>x.native.realtimeBuffersLost=1,/lossy/));
test('REQ-G003 rejects zero actual buffers',()=>reject(x=>x.native.buffersWritten=0,/lossy/));
test('REQ-G003 rejects ambiguous device mapping',()=>reject(x=>x.native.driveMap.push({native:map[0].native,drive:'D:'}),/ambiguous/));
test('REQ-G003 refuses cache baseline nonempty',()=>reject(x=>x.baselineCache.push({pid:1}),/baseline not clean/));
test('REQ-G003 fails actual job count mismatch',()=>reject(x=>x.jobReadback.totalAssigned++,/accounting/));
test('REQ-G003 fails actual job count still active',()=>reject(x=>x.jobReadback.activeAtEnd=1,/accounting/));
test('REQ-G003 fails breakaway allowed',()=>reject(x=>x.jobReadback.breakawayAllowed=true,/accounting/));
test('REQ-G003 fails unverified root assignment',()=>reject(x=>x.jobReadback.assignmentVerified=false,/accounting/));
test('REQ-G003 rejects a job descendant no longer accounted',()=>reject(x=>{x.jobReadback.observedPids.pop();x.jobReadback.totalAssigned--;},/descendant escaped/));
test('REQ-G003 rejects unrelated short-lived cache root',()=>reject(x=>{x.native.rows.unshift({...x.native.rows[0],processId:'600',parentProcessId:'900',processSequenceNumber:'60000',imageName:'\\Device\\HarddiskVolume4\\cache\\chrome.exe'});},/unattributed cache/));
test('REQ-G003 rejects missing start',()=>reject(x=>x.native.rows.splice(1,1),/missing observed parent|unmatched native stop/));
test('REQ-G003 rejects missing exit',()=>reject(x=>x.native.rows.pop(),/match all native/));
test('REQ-G003 rejects mismatched stop sequence',()=>reject(x=>x.native.rows.at(-1).processSequenceNumber='99999',/altered native stop/));
test('REQ-G003 rejects nonmonotonic trace',()=>reject(x=>x.native.rows[1].eventAt=x.native.startedAt,/ordering|start/));
test('REQ-G003 refuses missing native image rather than guessing from prior partial log',()=>reject(x=>x.native.rows[0].imageName='',/missing native image/));
test('REQ-G003 rejects reused job PID after exit',()=>reject(x=>{let r={...x.native.rows[0],eventAt:dt(Date.parse(x.native.rows.at(-1).eventAt)+10),createTime:dt(Date.parse(x.native.rows.at(-1).eventAt)+10),processSequenceNumber:'123456'};x.native.rows.push(r);},/reused native job PID/));
test('REQ-G003 rejects actual creation-time mismatch',()=>reject(x=>x.observed.browserCreatedMs++,/creation identity mismatch/));
test('REQ-G003 rejects missing observed browser root',()=>reject(x=>x.observed.browserPid='999',/creation identity mismatch/));
test('REQ-G003 rejects actual root marker mismatch',()=>reject(x=>x.observed.marker='wrong',/do not match/));
test('REQ-G003 rejects native security sample gap',()=>reject(x=>x.nativeSamples.splice(1,4),/observation proof not exact/));
test('REQ-G003 rejects an actual unrelated descendant after job parent start even when outside cache',()=>reject(x=>{const r=x.native.rows[1];x.native.rows.splice(1,0,{...r,processId:'500',processSequenceNumber:'50000',imageName:'C:\\Windows\\notepad.exe'});},/descendant escaped/));
test('REQ-G003 allows genuinely pretrace unrelated process stop, but no fabricated start',()=>{const x=input();const at=x.native.startedAt;const row={eventId:'2',eventAt:at,processId:'900',parentProcessId:'',createTime:dt(Date.parse(at)-10000),exitTime:at,processSequenceNumber:'99900',imageName:'',sessionId:''};x.native.rows.unshift(row);assert.equal(privileged(produce(x)),true);});
test('REQ-G003 rejects unobserved in-window process stop even outside job',()=>reject(x=>{const at=x.native.startedAt;x.native.rows.unshift({eventId:'2',eventAt:at,processId:'900',parentProcessId:'',createTime:at,exitTime:at,processSequenceNumber:'99900',imageName:'',sessionId:''});},/unmatched native stop/));
test('REQ-G003 rejects identified pretrace cached process stop',()=>reject(x=>{const at=x.native.startedAt;x.native.rows.unshift({eventId:'2',eventAt:at,processId:'900',parentProcessId:'',createTime:dt(Date.parse(at)-10000),exitTime:at,processSequenceNumber:'99900',imageName:'C:\\cache\\chrome.exe',sessionId:''});},/unmatched native stop/));

test('REQ-G003 actual ETW stop basename retains exact start path and sequence',()=>{const x=input();x.native.rows[3].imageName='chrome.exe';x.native.rows.at(-1).imageName='node.exe';assert.equal(privileged(produce(x)),true);});
test('REQ-G003 rejects wrong stop basename',()=>reject(x=>x.native.rows.at(-1).imageName='evil.exe',/altered native stop/));
test('REQ-G003 actual pre-ready logman exit is permitted without fabricating its start',()=>{const x=input();const at=Date.parse(x.native.startedAt)-10;x.native.requestedAt=dt(at-5);x.native.rows.unshift({eventId:'2',eventAt:dt(at),processId:'900',parentProcessId:'',createTime:dt(at-3),exitTime:dt(at),processSequenceNumber:'99900',imageName:'logman.exe',sessionId:''});assert.equal(privileged(produce(x)),true);});
test('REQ-G003 pre-ready cached browser exit remains a refusal',()=>reject(x=>{const at=Date.parse(x.native.startedAt)-10;x.native.requestedAt=dt(at-5);x.native.rows.unshift({eventId:'2',eventAt:dt(at),processId:'900',parentProcessId:'',createTime:dt(at-3),exitTime:dt(at),processSequenceNumber:'99900',imageName:'chrome.exe',sessionId:''});},/unmatched native stop/));
test('REQ-G003 wrong native ready window cannot hide a job start',()=>reject(x=>x.native.startedAt=dt(Date.parse(x.native.rows[0].eventAt)+1),/before native trace ready/));

test('REQ-G003 refuses admin token even when actual process mapping passes',()=>reject(x=>x.observed.admin=true,/ordinary exact interactive/));
test('REQ-G003 refuses wrong ordinary account identity',()=>reject(x=>x.observed.identity='wrong',/ordinary exact interactive/));
test('REQ-G003 refuses session zero proof',()=>reject(x=>x.observed.sessionId=0,/ordinary exact interactive/));
test('REQ-G003 refuses any job member on a different session',()=>reject(x=>x.native.rows[2].sessionId='2',/ordinary exact interactive/));
test('REQ-G003 refuses baseline read after actual launcher creation',()=>reject(x=>x.baselineAt=dt(x.observed.launcherCreatedMs+1),/timestamped cache/));
test('REQ-G003 refuses stale final cache snapshot',()=>reject(x=>x.finalAt=dt(end-10000),/timestamped cache/));

// Actual CP08 native ETW evidence: six unrelated long basenames truncate to
// 14 characters. The full start path and creation/sequence identity remain exact.
function unrelatedStop(x,base,stop){
 const at=Date.parse(x.native.rows.at(-1).eventAt)+1;
 const a={eventId:'1',eventAt:dt(at),processId:'7654',parentProcessId:'900',createTime:dt(at),exitTime:'',processSequenceNumber:'10000001',imageName:'C:\\Windows\\System32\\'+base,sessionId:'1'};
 const b={...a,eventId:'2',eventAt:dt(at+1),parentProcessId:'',exitTime:dt(at+1),imageName:stop,sessionId:''};
 x.native.rows.push(a,b);return [a,b];
}
for(const [base,stop] of [['git-remote-https.exe','git-remote-htt'],['SearchProtocolHost.exe','SearchProtocol'],['SearchFilterHost.exe','SearchFilterHo'],['backgroundTaskHost.exe','backgroundTask'],['RuntimeBroker.exe','RuntimeBroker.'],['NordUpdateService.exe','NordUpdateServ']]){
 test('REQ-G003 actual native unrelated 14-character stop prefix '+base,()=>{const x=input();unrelatedStop(x,base,stop);assert.equal(privileged(produce(x)),true);});
}
test('REQ-G003 refuses unrelated 14-character wrong stop prefix',()=>reject(x=>unrelatedStop(x,'git-remote-https.exe','git-remote-xxx'),/altered native stop/));
test('REQ-G003 refuses shorter unrelated stop prefix',()=>reject(x=>unrelatedStop(x,'git-remote-https.exe','git-remote-ht'),/altered native stop/));
test('REQ-G003 refuses 14-character stop prefix with altered native process sequence',()=>reject(x=>{const [,b]=unrelatedStop(x,'git-remote-https.exe','git-remote-htt');b.processSequenceNumber='10000002';},/altered native stop/));
test('REQ-G003 refuses 14-character stop prefix with altered native creation time',()=>reject(x=>{const [,b]=unrelatedStop(x,'git-remote-https.exe','git-remote-htt');b.createTime=dt(Date.parse(b.createTime)-1);},/altered native stop/));
test('REQ-G003 refuses 14-character stop prefix within actual job membership',()=>{const x=input();const root=x.native.rows.find(r=>r.eventId==='1'&&r.processId===x.jobReadback.rootPid);root.imageName='C:\\Windows\\System32\\git-remote-https.exe';x.native.rows.find(r=>r.eventId==='2'&&r.processId===root.processId).imageName='git-remote-htt';assert.throws(()=>normalize({...x,cacheRoot:x.reviewed.cacheRoot}),/altered native stop/);});
test('REQ-G003 rejects unrelated cache process even with observed 14-character stop prefix',()=>reject(x=>{const [a]=unrelatedStop(x,'git-remote-https.exe','git-remote-htt');a.imageName='C:\\cache\\git-remote-https.exe';},/unattributed cache/));
test('REQ-G003 rejects escaped descendant even with observed 14-character stop prefix',()=>reject(x=>{const [a,b]=unrelatedStop(x,'git-remote-https.exe','git-remote-htt');x.native.rows.splice(-2);const r=x.native.rows[1],at=Date.parse(r.eventAt);a.eventAt=a.createTime=dt(at);a.parentProcessId=x.jobReadback.rootPid;b.eventAt=b.exitTime=dt(at);b.createTime=a.createTime;x.native.rows.splice(1,0,a,b);},/descendant escaped/));


// CP08 turn112 real native trace: a pre-existing installed-browser process exited
// with basename-only ETW image. No historical path is assumed; positive cases
// require a precise, separate protected native-handle snapshot from before trace.
function pretraceBrowser(x){
 const at=Date.parse(x.native.startedAt), created=dt(at-10000).replace(/Z$/,'1234Z');
 const row={eventId:'2',eventAt:dt(at),processId:'900',parentProcessId:'',createTime:created,exitTime:dt(at),processSequenceNumber:'99900',imageName:'chrome.exe',sessionId:''};
 x.native.rows.unshift(row);
 const inventory={source:'Win32_Process+OpenProcess/GetProcessTimes/QueryFullProcessImageNameW',startedAt:dt(at-300),endedAt:dt(at-100),rows:[{pid:'900',createdAt:created,path:'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',name:'chrome.exe'}]};
 x.native.pretraceBrowserInventory=inventory;return {row,inventory,entry:inventory.rows[0]};
}
test('TC-G003-PRETRACE-01 exact native handle snapshot permits only unrelated pretrace browser exit',()=>{const x=input();pretraceBrowser(x);assert.equal(privileged(produce(x)),true);});
test('TC-G003-PRETRACE-02 missing snapshot still rejects historical ambiguous browser stop',()=>reject(x=>{pretraceBrowser(x);delete x.native.pretraceBrowserInventory;},/unmatched native stop/));
test('TC-G003-PRETRACE-03 different PID rejects',()=>reject(x=>pretraceBrowser(x).entry.pid='901',/unmatched native stop/));
test('TC-G003-PRETRACE-04 one 100ns tick changed rejects',()=>reject(x=>pretraceBrowser(x).entry.createdAt=pretraceBrowserTime(x),/unmatched native stop/));
function pretraceBrowserTime(x){return x.native.pretraceBrowserInventory.rows[0].createdAt.replace('1234Z','1235Z');}
test('TC-G003-PRETRACE-05 cache path rejects',()=>reject(x=>pretraceBrowser(x).entry.path='C:\\cache\\chrome.exe',/unsafe or ambiguous/));
test('TC-G003-PRETRACE-06 stale observation rejects',()=>reject(x=>{const v=pretraceBrowser(x).inventory;v.startedAt=dt(Date.parse(x.native.startedAt)-2500);v.endedAt=dt(Date.parse(x.native.startedAt)-1500);},/inventory window/));
test('TC-G003-PRETRACE-07 after trace observation rejects',()=>reject(x=>pretraceBrowser(x).inventory.endedAt=dt(Date.parse(x.native.startedAt)+1),/inventory window/));
test('TC-G003-PRETRACE-08 duplicate inventory PID rejects',()=>reject(x=>{const v=pretraceBrowser(x).inventory;v.rows.push({...v.rows[0]});},/unsafe or ambiguous/));
test('TC-G003-PRETRACE-09 mismatched full path name rejects',()=>reject(x=>pretraceBrowser(x).entry.path='C:\\Windows\\other.exe',/unsafe or ambiguous/));
test('TC-G003-PRETRACE-10 duplicated pretrace stop rejects',()=>reject(x=>{const {row}=pretraceBrowser(x);x.native.rows.unshift({...row});},/unmatched native stop/));
test('TC-G003-PRETRACE-11 wrong stop basename rejects',()=>reject(x=>pretraceBrowser(x).row.imageName='chrome-other.exe',/unmatched native stop/));
test('TC-G003-PRETRACE-12 unexpected source rejects',()=>reject(x=>pretraceBrowser(x).inventory.source='caller assertion',/invalid protected/));
test('TC-G003-PRETRACE-13 in-window stop is never excused even with prior snapshot',()=>reject(x=>pretraceBrowser(x).row.createTime=x.native.startedAt,/unmatched native stop/));
test('TC-G003-PRETRACE-14 job stop is never excused even with prior snapshot',()=>reject(x=>{const v=pretraceBrowser(x);v.row.processId=v.entry.pid=x.jobReadback.rootPid;},/unmatched native stop/));
test('TC-G003-PRETRACE-15 ETW zero-padded nanosecond representation matches 100ns FILETIME exactly',()=>{const x=input();const v=pretraceBrowser(x);v.row.createTime=v.row.createTime.replace('Z','00Z');assert.equal(privileged(produce(x)),true);});
test('TC-G003-PRETRACE-16 nonzero sub-100ns ETW fraction rejects instead of rounding',()=>reject(x=>{const v=pretraceBrowser(x);v.row.createTime=v.row.createTime.replace('Z','01Z');},/invalid precise pretrace creation time/));
// CP08 turn113 actual KPC capture: an isolated browser member's numeric PID
// was reused by session-0 icacls only after all job identities had exited.
// Retain the full exact unrelated lifecycle, never count it as a job member.
function postJobReuse(x){
 const [a,b]=unrelatedStop(x,'icacls.exe','icacls.exe');
 const prior=x.native.rows.find(r=>r.eventId==='1'&&r.processId!==x.jobReadback.rootPid);
 a.processId=b.processId=prior.processId;a.sessionId='0';return {a,b,prior};
}
test('TC-G003-PIDREUSE-01 complete exact post-job unrelated reuse retained but not counted',()=>{const x=input();const {a}=postJobReuse(x);const v=normalize({...x,cacheRoot:x.reviewed.cacheRoot});assert.equal(v.job.members.length,x.jobReadback.totalAssigned);assert.equal(v.trace.rows.filter(r=>r.process.processSequence===a.processSequenceNumber).length,2);assert.equal(privileged(produce(x)),true);});
test('TC-G003-PIDREUSE-02 cache image reuse rejects',()=>reject(x=>postJobReuse(x).a.imageName='C:\\cache\\icacls.exe',/reused native job PID/));
test('TC-G003-PIDREUSE-03 reuse without exact stop rejects',()=>reject(x=>{postJobReuse(x);x.native.rows.pop();},/reused native job PID/));
test('TC-G003-PIDREUSE-04 mismatched new stop sequence rejects',()=>reject(x=>postJobReuse(x).b.processSequenceNumber='999888',/altered native stop/));
test('TC-G003-PIDREUSE-05 same native sequence reused rejects',()=>reject(x=>{const {a,b,prior}=postJobReuse(x);a.processSequenceNumber=b.processSequenceNumber=prior.processSequenceNumber;},/reused native job PID/));
test('TC-G003-PIDREUSE-06 backdated creation before complete job exit rejects',()=>reject(x=>{const {a,b}=postJobReuse(x);a.createTime=b.createTime=x.native.rows.at(-3).eventAt;},/reused native job PID/));
test('TC-G003-PIDREUSE-07 ambiguous parent from prior job rejects',()=>reject(x=>postJobReuse(x).a.parentProcessId=x.jobReadback.rootPid,/reused native job PID/));
test('TC-G003-PIDREUSE-08 exact unrelated active parent permits reuse',()=>{const x=input();const {a,b}=postJobReuse(x);const parent={...a,processId:'8240',processSequenceNumber:'10000999',sessionId:'0'};a.parentProcessId=parent.processId;const stop={...b,processId:parent.processId,processSequenceNumber:parent.processSequenceNumber};x.native.rows.splice(-2,0,parent);x.native.rows.push(stop);assert.equal(privileged(produce(x)),true);});
test('TC-G003-PIDREUSE-09 overlapping live identity rejects',()=>reject(x=>{const {a,b,prior}=postJobReuse(x);x.native.rows.splice(-2);a.eventAt=a.createTime=b.createTime=prior.eventAt;b.eventAt=b.exitTime=prior.eventAt;x.native.rows.splice(x.native.rows.indexOf(prior)+1,0,a,b);},/invalid native process start/));
test('TC-G003-PIDREUSE-10 reuse while any original member remains live rejects',()=>reject(x=>{const {a,b}=postJobReuse(x);x.native.rows.splice(-2);const p=x.native.rows.findIndex(r=>r.eventId==='2'&&r.processId===a.processId);const at=x.native.rows[p].eventAt;a.eventAt=a.createTime=b.createTime=at;b.eventAt=b.exitTime=at;x.native.rows.splice(p+1,0,a,b);},/reused native job PID/));
test('TC-G003-PIDREUSE-11 unrelated reused PID wrong image at exit rejects',()=>reject(x=>postJobReuse(x).b.imageName='chrome.exe',/altered native stop/));
test('TC-G003-PIDREUSE-12 missing stop for earlier job member still rejects',()=>reject(x=>{const {a}=postJobReuse(x);x.native.rows.splice(x.native.rows.findIndex(r=>r.eventId==='2'&&r.processId===a.processId),1);},/invalid native process start|reused native job PID/));


// CP08 turn123 actual 30-minute retained capture: nine unrelated exact
// non-cache starts had delayed (1.255-6.089s) stop notification times.
// All fixture members must still satisfy the original strict bound.
function delayedUnrelated(x){
 const [a,b]=unrelatedStop(x,'chrome.exe','chrome.exe');
 b.eventAt=dt(Date.parse(a.eventAt)+6100);
 b.exitTime=dt(Date.parse(a.eventAt)+10);
 return {a,b};
}
test('TC-G003-DELAY-01 accepts post-job exact unrelated delayed stop, retains event timestamp',()=>{
 const x=input();const {a,b}=delayedUnrelated(x);
 const v=normalize({...x,cacheRoot:x.reviewed.cacheRoot});
 const pair=v.trace.rows.filter(r=>r.process.processSequence===a.processSequenceNumber);
 assert.equal(pair.length,2);assert.equal(pair[1].atMs,Date.parse(b.eventAt));assert.equal(privileged(produce(x)),true);
});
test('TC-G003-DELAY-02 rejects delayed job stop',()=>reject(x=>{
 const b=x.native.rows.at(-1);b.exitTime=dt(Date.parse(b.eventAt)-1001);b.createTime=dt(Date.parse(b.exitTime)-1);
},/invalid native exit time/));
test('TC-G003-DELAY-03 rejects delayed unmatched stop',()=>reject(x=>{delayedUnrelated(x);x.native.rows.splice(-2,1);},/invalid native exit time/));
test('TC-G003-DELAY-04 rejects delayed altered precise creation',()=>reject(x=>{const {a,b}=delayedUnrelated(x);a.createTime=a.createTime.replace(/Z$/,'1000Z');b.createTime=b.createTime.replace(/Z$/,'2000Z');},/invalid native exit time/));
test('TC-G003-DELAY-05 rejects delayed altered sequence',()=>reject(x=>{delayedUnrelated(x).b.processSequenceNumber='10000002';},/invalid native exit time/));
test('TC-G003-DELAY-06 rejects delayed altered name',()=>reject(x=>{delayedUnrelated(x).b.imageName='wrong.exe';},/invalid native exit time/));
test('TC-G003-DELAY-07 rejects delayed cached start',()=>reject(x=>{delayedUnrelated(x).a.imageName='C:\\cache\\chrome.exe';},/unattributed cache/));
test('TC-G003-DELAY-08 rejects exit after native event',()=>reject(x=>{const {b}=delayedUnrelated(x);b.exitTime=dt(Date.parse(b.eventAt)+1);},/invalid native exit time/));
test('TC-G003-DELAY-09 rejects delayed reused job PID',()=>reject(x=>{const {a,b}=postJobReuse(x);b.eventAt=dt(Date.parse(a.eventAt)+6100);},/invalid native exit time/));

// Actual KPC turn123 four post-job unrelated start events were delayed
// 1.578-3.977s; exact stop identity is mandatory before normalization.
function delayedStart(x){
 const [a,b]=unrelatedStop(x,'conhost.exe','conhost.exe');
 a.eventAt=dt(Date.parse(a.createTime)+4000);b.eventAt=b.exitTime=dt(Date.parse(a.eventAt)+1);
 return {a,b};
}
test('TC-G003-STARTDELAY-01 retains exact unrelated complete delayed start',()=>{
 const x=input();const {a}=delayedStart(x);const v=normalize({...x,cacheRoot:x.reviewed.cacheRoot});
 assert.equal(v.trace.rows.find(r=>r.process.processSequence===a.processSequenceNumber).atMs,Date.parse(a.eventAt));
 assert.equal(privileged(produce(x)),true);
});
test('TC-G003-STARTDELAY-02 rejects delayed cache start',()=>reject(x=>delayedStart(x).a.imageName='C:\\cache\\conhost.exe',/invalid native process start/));
test('TC-G003-STARTDELAY-03 rejects delayed job PID',()=>reject(x=>delayedStart(x).a.processId=x.jobReadback.rootPid,/invalid native process start/));
test('TC-G003-STARTDELAY-04 rejects delayed prior job parent',()=>reject(x=>delayedStart(x).a.parentProcessId=x.jobReadback.rootPid,/invalid native process start/));
test('TC-G003-STARTDELAY-05 refuses missing exact stop',()=>reject(x=>{delayedStart(x);x.native.rows.pop();},/no exact completed lifecycle/));
test('TC-G003-STARTDELAY-06 rejects changed stop name',()=>reject(x=>delayedStart(x).b.imageName='wrong.exe',/altered delayed/));
test('TC-G003-STARTDELAY-07 rejects one precise creation tick change',()=>reject(x=>{const {a,b}=delayedStart(x);a.createTime=a.createTime.replace(/Z$/,'1000Z');b.createTime=b.createTime.replace(/Z$/,'2000Z');},/altered delayed/));
test('TC-G003-STARTDELAY-08 rejects event later than measured end',()=>reject(x=>{const {b}=delayedStart(x);b.eventAt=dt(Date.parse(x.native.endedAt)+1);},/ordering/));

// Prospectively sampled new generations after independently completed job.
// Never an access-denial fallback: the full loss-checked trace is already required.
function postExitCensus(x){
 const last=Date.parse(x.native.rows.at(-1).eventAt),bound=last+20,created=dt(bound+200).replace(/Z$/,'1234Z');
 const start={eventId:'1',eventAt:dt(bound+201),processId:'7401',parentProcessId:'900',createTime:created,exitTime:'',processSequenceNumber:'740100',imageName:dev('C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'),sessionId:'1'};
 const stop={...start,eventId:'2',eventAt:dt(bound+410),exitTime:dt(bound+400),parentProcessId:'',sessionId:'',imageName:'chrome.exe'};
 x.native.rows.push(start,stop);
 x.native.pretraceBrowserInventory={source:'Win32_Process+OpenProcess/GetProcessTimes/QueryFullProcessImageNameW',startedAt:dt(last-6500),endedAt:dt(Date.parse(x.native.requestedAt)-100),rows:[]};
 x.native.pretraceBrowserInventory.startedAt=dt(Date.parse(x.native.requestedAt)-300);
 const item={pid:start.processId,createdAt:created.replace(/4Z$/,'0Z'),name:'chrome.exe',enumerationStartedAt:dt(bound+250),enumerationEndedAt:dt(bound+350),sampleAtMs:x.nativeSamples[1].atMs};
 // CIM exposes microseconds; match only a unique exact microsecond bucket,
 // with exact ETW sequence/start/stop and actual observed sample binding.
 x.native.postExitCensus={source:'Win32_Process+full-kernel-trace/post-job-v1',jobExitUpperBoundMs:bound,observations:[item]};
 return {start,stop,item,census:x.native.postExitCensus};
}
test('TC-G003-CENSUS-01 unique post-job new ordinary generation reaches both verifiers',()=>{const x=input();postExitCensus(x);assert.equal(privileged(produce(x)),true);});
test('TC-G003-CENSUS-02 still-live ordinary generation with unique full start',()=>{const x=input();postExitCensus(x);x.native.rows.pop();assert.equal(privileged(produce(x)),true);});
test('TC-G003-CENSUS-03 exact empty actual deferred census retains pretrace gate',()=>{const x=input();postExitCensus(x).census.observations=[];assert.equal(privileged(produce(x)),true);});
test('TC-G003-CENSUS-04 missing start refuses',()=>reject(x=>{postExitCensus(x);x.native.rows.splice(-2);},/deferred census/));
test('TC-G003-CENSUS-05 cache-path start refuses',()=>reject(x=>postExitCensus(x).start.imageName=dev('C:\\cache\\chrome.exe'),/unattributed cache/));
test('TC-G003-CENSUS-06 wrong exact name refuses',()=>reject(x=>postExitCensus(x).item.name='chromium.exe',/deferred census/));
test('TC-G003-CENSUS-07 a different microsecond refuses',()=>reject(x=>postExitCensus(x).item.createdAt=postExitCensusTime(x).replace('1230Z','1240Z'),/deferred census/));
function postExitCensusTime(x){return x.native.postExitCensus.observations[0].createdAt;}
test('TC-G003-CENSUS-08 job PID cannot qualify even after reuse',()=>reject(x=>{const {start,stop,item}=postExitCensus(x);start.processId=stop.processId=item.pid=x.jobReadback.rootPid;},/deferred census/));
test('TC-G003-CENSUS-09 prior job parent cannot qualify',()=>reject(x=>postExitCensus(x).start.parentProcessId=x.jobReadback.rootPid,/deferred census/));
test('TC-G003-CENSUS-10 before job completed refuses',()=>reject(x=>postExitCensus(x).census.jobExitUpperBoundMs=Date.parse(x.native.rows.at(-3).eventAt)-1,/deferred census/));
test('TC-G003-CENSUS-11 pre-bound creation refuses',()=>reject(x=>{const {census,item}=postExitCensus(x);item.createdAt=dt(census.jobExitUpperBoundMs);},/deferred census/));
test('TC-G003-CENSUS-12 no prior native handle inventory refuses',()=>reject(x=>{postExitCensus(x);delete x.native.pretraceBrowserInventory;},/deferred census/));
test('TC-G003-CENSUS-13 loss refuses even with complete matching census',()=>reject(x=>{postExitCensus(x);x.native.eventsLost=1;},/lossy/));
test('TC-G003-CENSUS-14 stop before actual enumeration refuses',()=>reject(x=>{const {stop,census}=postExitCensus(x);stop.exitTime=dt(census.jobExitUpperBoundMs+240);},/deferred census/));
test('TC-G003-CENSUS-15 exact stop timestamp tick mismatch refuses',()=>reject(x=>postExitCensus(x).stop.createTime=postExitCensusTime(x).replace('1230Z','1235Z'),/deferred census/));
test('TC-G003-CENSUS-16 unbound sample refuses',()=>reject(x=>postExitCensus(x).item.sampleAtMs++,/deferred census/));
test('TC-G003-CENSUS-17 duplicate observed PID within one sample refuses',()=>reject(x=>{const {census,item}=postExitCensus(x);census.observations.push({...item});},/deferred census/));
test('TC-G003-CENSUS-18 not a microsecond CIM observation refuses',()=>reject(x=>postExitCensus(x).item.createdAt=postExitCensusTime(x).replace('1230Z','1231Z'),/deferred census/));
test('TC-G003-CENSUS-19 stop or trace coverage not fabricated',()=>reject(x=>postExitCensus(x).item.enumerationEndedAt=dt(Date.parse(x.native.endedAt)+1),/deferred census/));
test('TC-G003-CENSUS-20 unknown extra observation fields reject rather than claim denial recovery',()=>reject(x=>postExitCensus(x).item.accessDenied=true,/deferred census/));
test('TC-G003-CENSUS-21 repeated same live exact generation in different samples is valid',()=>{const x=input();const {census,item}=postExitCensus(x);x.native.rows.pop();const at=x.nativeSamples[2].atMs;census.observations.push({...item,enumerationStartedAt:dt(at-200),enumerationEndedAt:dt(at-100),sampleAtMs:at});assert.equal(privileged(produce(x)),true);});

test('TC-G003-CENSUS-22 multiple exact kernel starts in same microsecond bucket refuse',()=>reject(x=>{
 const {start,stop}=postExitCensus(x);
 const intermediate={...stop,eventAt:start.eventAt,exitTime:start.eventAt};
 const recycled={...start,processSequenceNumber:'740101',createTime:start.createTime.replace('1234Z','1235Z')};
 const recycledStop={...stop,processSequenceNumber:recycled.processSequenceNumber,createTime:recycled.createTime};
 x.native.rows.splice(-2,2,start,intermediate,recycled,recycledStop);
},/deferred census/));
test('TC-G003-CENSUS-23 full clean window must extend from protected job-zero bound',()=>reject(x=>{
 const {census}=postExitCensus(x);census.observations=[];census.jobExitUpperBoundMs=Date.parse(x.finalAt)-1000;
},/deferred census/));
test('TC-G003-CENSUS-24 exact native stop may not be replaced by a different sequence',()=>reject(x=>postExitCensus(x).stop.processSequenceNumber='999999',/altered native stop/));
test('TC-G003-CENSUS-25 enumeration cannot begin before prior actual sample',()=>reject(x=>{
 const {item}=postExitCensus(x);item.sampleAtMs=x.nativeSamples[2].atMs;
},/deferred census/));

// Version 2 independently observes zero rows for the same PID after the
// original enumeration; v1's strict predicate remains unchanged.
function staleCensus(x){
 const {start,stop,item,census}=postExitCensus(x),b=census.jobExitUpperBoundMs;
 census.source='Win32_Process+full-kernel-trace/post-job-v2';
 stop.exitTime=dt(b+230);stop.eventAt=dt(b+240);
 item.absenceRecheck={startedAt:dt(b+351),endedAt:dt(b+360),count:0};
 return {start,stop,item,census};
}
test('TC-G003-CENSUS-26 exact prior emitted stop and independently observed absent PID',()=>{const x=input();staleCensus(x);assert.equal(privileged(produce(x)),true);});
test('TC-G003-CENSUS-27 v1 cannot accept absence field',()=>reject(x=>staleCensus(x).census.source='Win32_Process+full-kernel-trace/post-job-v1',/deferred census/));
test('TC-G003-CENSUS-28 no independent recheck rejects prior stop',()=>reject(x=>{delete staleCensus(x).item.absenceRecheck;},/deferred census/));
test('TC-G003-CENSUS-29 nonzero query cannot support stale row',()=>reject(x=>staleCensus(x).item.absenceRecheck.count=1,/deferred census/));
test('TC-G003-CENSUS-30 recheck cannot predate original enumeration end',()=>reject(x=>{const {item,census}=staleCensus(x);item.absenceRecheck.startedAt=dt(census.jobExitUpperBoundMs+349);},/deferred census/));
test('TC-G003-CENSUS-31 recheck cannot extend past actual sample',()=>reject(x=>{const {item}=staleCensus(x);item.absenceRecheck.endedAt=dt(item.sampleAtMs+1);},/deferred census/));
test('TC-G003-CENSUS-32 delayed native stop event cannot support stale row',()=>reject(x=>{const {stop,census}=staleCensus(x);stop.eventAt=dt(census.jobExitUpperBoundMs+260);},/deferred census/));
test('TC-G003-CENSUS-33 new PID generation within sample cannot support stale row',()=>reject(x=>{const {start,stop,census}=staleCensus(x);const r={...start,createTime:dt(census.jobExitUpperBoundMs+270),eventAt:dt(census.jobExitUpperBoundMs+271),processSequenceNumber:'740101'};x.native.rows.push(r,{...stop,createTime:r.createTime,processSequenceNumber:r.processSequenceNumber,eventAt:dt(census.jobExitUpperBoundMs+410),exitTime:dt(census.jobExitUpperBoundMs+400)});},/deferred census/));
test('TC-G003-CENSUS-34 absent recheck must have exact fields',()=>reject(x=>staleCensus(x).item.absenceRecheck.accessDenied=true,/deferred census/));
test('TC-G003-CENSUS-35 no tolerance for wrong generation despite recheck',()=>reject(x=>staleCensus(x).stop.createTime=postExitCensusTime(x).replace('1230Z','1235Z'),/deferred census/));

test('TC-G003-CENSUS-36 absence of a still-live trace generation refuses',()=>reject(x=>{staleCensus(x);x.native.rows.pop();},/deferred census/));
test('TC-G003-CENSUS-37 absence before exact exit refuses',()=>reject(x=>{const {stop,census}=staleCensus(x);stop.exitTime=dt(census.jobExitUpperBoundMs+400);stop.eventAt=dt(census.jobExitUpperBoundMs+410);},/deferred census/));

test('TC-G003-CENSUS-38 actual tracerpt local offset preserves exact 100ns representation',()=>{
 assert.equal(normalizePreciseEventTime('2026-12-22T19:40:21.028241200-06:00'),'2026-12-23T01:40:21.028241200Z');
 assert.equal(normalizePreciseEventTime('2026-12-22T19:40:21.076599000-06:00'),'2026-12-23T01:40:21.076599000Z');
 assert.equal(normalizePreciseEventTime('2026-12-23T07:10:21.076599000+05:30'),'2026-12-23T01:40:21.076599000Z');
 assert.equal(normalizePreciseEventTime('2026-12-23T01:40:21.0765990Z'),'2026-12-23T01:40:21.076599000Z');
});
test('TC-G003-CENSUS-39 offset never admits invalid or ambiguous sub-tick time',()=>{
 for(const t of ['2026-12-22T19:40:21.076599001-06:00','2026-12-22T19:40:21','2026-12-22T19:40:21-00:00','2026-12-22T19:40:21+14:01','2026-12-22T19:40:21-06:60','2026-02-30T19:40:21-06:00','2026-12-22T24:00:00-06:00'])
  assert.throws(()=>normalizePreciseEventTime(t),/precise deferred census event/);
});
test('TC-G003-CENSUS-40 actual integrated stale census offset conversion preserves order',()=>{
 const x=input();const {stop}=staleCensus(x);
 stop.eventAt=dt(Date.parse(stop.eventAt)-6*3600000).replace('Z','-06:00');
 assert.equal(privileged(produce(x)),true);
});
test('TC-G003-CENSUS-41 delayed offset stop cannot support stale row',()=>reject(x=>{
 const {stop,census}=staleCensus(x);
 stop.eventAt=dt(census.jobExitUpperBoundMs+260-6*3600000).replace('Z','-06:00');
},/deferred census/));
test('TC-G003-CENSUS-42 creation timestamp remains UTC-only',()=>reject(x=>{
 const {stop}=staleCensus(x);stop.createTime=dt(Date.parse(stop.createTime)-6*3600000).replace('Z','-06:00');
},/precise pretrace creation time/));
