import {describe,it,expect} from 'vitest';
import {buildNativeModePlan} from './native-mode-launch-contract.mjs';
import {browserFixtureMarker} from './native-browser-readback.mjs';
import {produceNativeBrowserModeEvidence as produce} from './native-browser-mode-adapter.mjs';
import {validateProcessEvidenceV2 as privileged} from './trusted-observer-signer.mjs';
import {syntheticV2} from './synthetic-process-evidence-v2.mjs';
const end=Date.parse('2026-12-15T15:00:00Z'),dt=n=>new Date(n).toISOString();
function data(mode='raw'){
 const marker='a'.repeat(32),root='C:\\Temp\\fixture-'+marker,node='C:\\Program Files\\nodejs\\node.exe',script=root+'\\qualification.mjs',sha='b'.repeat(64),identity='KPC\\KnottyAI',sid=1;
 const planInput={mode,marker,root,launcherPath:node,launcherSha256:sha,scriptPath:script,scriptSha256:sha},p=buildNativeModePlan(planInput);
 const exe='C:\\cache\\chrome.exe',flags='--disable-features=AutofillAiWalletPrivatePasses,AutofillAmbientAutofill',profile=mode==='raw'?p.profilePath:p.profilePath+'\\playwright_chromiumdev_profile-Ab12Cd';
 const sample={identity,at:dt(end),securityRecord:100,lastFailureRecord:4,lastFailureAt:dt(end-7200000),windowMinutes:30};
 const {processEvidence:t,...proof}=syntheticV2({mode,flags,executablePath:exe,browserSha256:sha,coreSha256:sha,patchrightVersion:'1.56.0',before:{...sample,securityRecord:90},after:sample});
 const lp=t.launcher.process,bp=t.root;
 return {reviewedLaunch:{planInput,cacheRoot:'C:\\cache',browser:{mode,executablePath:exe,browserSha256:sha,coreSha256:sha,patchrightVersion:'1.56.0',flags},identity,sessionId:sid},
 launcherReadback:{mode,marker,pid:lp.pid,createdMs:lp.createdMs,identity,sessionId:sid,admin:false,launcherPath:node,launcherSha256:sha,scriptPath:script,scriptSha256:sha,argv:p.argv.slice(),profilePath:p.profilePath,markerPath:p.markerPath,markerContent:marker,profileEmpty:true,profileAbsentBefore:true,markerAbsentBefore:true,noReparse:true,observedAtMs:lp.createdMs+100},
 browserReadback:{mode,identity,sessionId:sid,pid:bp.pid,createdMs:bp.createdMs,observedAtMs:bp.createdMs+100,browserPath:exe,browserSha256:sha,argv:[exe,flags,'--user-data-dir='+profile,browserFixtureMarker(marker),mode==='raw'?'--remote-debugging-port=9555':'--remote-debugging-pipe'],profilePath:profile,realProfilePath:profile,profileNoReparse:true,rootCount:1},
 proof,native:{source:'Microsoft-Windows-Kernel-Process/22FB2CD6-0E7B-422B-A0C7-2FAD1FD0E716',requestedAt:dt(t.startedMs),startedAt:dt(t.startedMs),endedAt:dt(t.endedMs),eventsLost:0,logBuffersLost:0,realtimeBuffersLost:0,buffersWritten:13,driveMap:[{native:'\\Device\\HarddiskVolume4',drive:'C:'}],rows:t.events.map(e=>({eventId:e.kind==='start'?'1':'2',eventAt:dt(e.atMs),processId:String(e.process.pid),parentProcessId:e.kind==='start'?String(e.parent?.pid??900):'',createTime:dt(e.process.createdMs),exitTime:e.kind==='stop'?dt(e.atMs):'',processSequenceNumber:e.process.processSequence,imageName:e.kind==='start'?e.path:'',sessionId:e.kind==='start'?'1':''}))},
 jobReadback:{id:t.job.id,rootPid:String(lp.pid),observedPids:t.job.members.map(x=>String(x.pid)),totalAssigned:t.job.totalAssigned,activeAtEnd:0,limitTerminated:0,breakawayAllowed:false,assignmentVerified:true},
 limitedToken:'root=100 observed=100,101,102 totalAssigned=3 activeEnd=0 terminatedAccounting=0 breakawayAllowed=false nestedAssignment=true tokenIdentity='+identity+' sessionId=1 admin=false',
 baselineCache:[],baselineAt:proof.before.at,finalCache:[],finalAt:proof.after.at,nativeSamples:t.nativeSamples};
}
describe('native browser mode bridge, synthetic only',()=>{
 for(const mode of ['raw','patchright'])it('binds '+mode+' actual mode contract to unchanged privileged v2 validator',()=>{const x=data(mode);const pr=produce(x);expect(privileged(pr)).toBe(true);expect(pr.processEvidence.launcher.marker).toBe(browserFixtureMarker(x.reviewedLaunch.planInput.marker));expect(pr.processEvidence.launcher.profilePath).toBe(x.browserReadback.profilePath)});
 const cases=[
 ['missing browser readback',x=>delete x.browserReadback],
 ['different proof mode',x=>x.proof.mode='patchright'],
 ['different browser binary digest',x=>x.proof.browserSha256='c'.repeat(64)],
 ['different pinned core digest',x=>x.proof.coreSha256='c'.repeat(64)],
 ['different pinned version',x=>x.proof.patchrightVersion='0'],
 ['different proof executable',x=>x.proof.executablePath='C:\\other\\chrome.exe'],
 ['wrong expected identity',x=>x.reviewedLaunch.identity='KPC\\Other'],
 ['wrong browser identity',x=>x.browserReadback.identity='KPC\\Other'],
 ['wrong browser session',x=>x.browserReadback.sessionId=2],
 ['wrong browser creation identity',x=>x.browserReadback.createdMs++],
 ['missing browser job PID',x=>x.browserReadback.pid=999],
 ['launcher as browser',x=>x.browserReadback.pid=100],
 ['reused or stale launcher readback',x=>x.launcherReadback.createdMs--],
 ['late prelaunch readback',x=>x.launcherReadback.observedAtMs=x.browserReadback.createdMs],
 ['precreation browser readback',x=>x.browserReadback.observedAtMs=x.browserReadback.createdMs-1],
 ['post-exit browser readback',x=>x.browserReadback.observedAtMs=Date.parse(x.native.rows[3].eventAt)],
 ['different argv marker',x=>x.browserReadback.argv[3]='--helm-fixture-native-marker='+x.reviewedLaunch.planInput.marker],
 ['unreviewed launcher script hash',x=>x.launcherReadback.scriptSha256='c'.repeat(64)],
 ['wrong ordinary token',x=>x.limitedToken=x.limitedToken.replace('admin=false','admin=true')],
 ['incomplete job count',x=>x.jobReadback.totalAssigned--],
 ['wrong observed member identity',x=>x.limitedToken=x.limitedToken.replace('100,101,102','100,101,103')],
 ['wrong native job session',x=>x.native.rows[1].sessionId='2'],
 ['no browser native image',x=>x.native.rows[1].imageName=x.launcherReadback.launcherPath],
 ['different true browser process parent',x=>{x.browserReadback.pid=102;x.browserReadback.createdMs=Date.parse(x.native.rows[2].createTime);x.browserReadback.observedAtMs=x.browserReadback.createdMs+100}],
 ['lost native event',x=>x.native.eventsLost=1],
 ['nonempty final cache',x=>x.finalCache.push({pid:4})],
 ['full native safety window short',x=>{x.proof.after.windowMinutes=31}],
 ['changed native Security failure record',x=>x.nativeSamples[1].lastFailureRecord++],
 ['missing native safety samples',x=>x.nativeSamples.splice(1,5)],
 ];
 for(const [name,change] of cases)it('rejects '+name,()=>{const x=data();change(x);expect(()=>produce(x)).toThrow()});
});

describe('prospective census bound to protected actual job-zero readback',()=>{
 function add(x){
   x.lastJobExitUpperBoundMs=Date.parse(x.native.rows.at(-1).eventAt)+20;
   const at=Date.parse(x.native.requestedAt);
   x.native.pretraceBrowserInventory={source:'Win32_Process+OpenProcess/GetProcessTimes/QueryFullProcessImageNameW',startedAt:dt(at-300),endedAt:dt(at-100),rows:[]};
   x.native.postExitCensus={source:'Win32_Process+full-kernel-trace/post-job-v1',jobExitUpperBoundMs:x.lastJobExitUpperBoundMs,observations:[]};
   return x;
 }
 for(const mode of ['raw','patchright'])it('validates actual '+mode+' candidate with matching exact protected bound',()=>expect(privileged(produce(add(data(mode))))).toBe(true));
 it('rejects absent independent protected job-zero readback',()=>{const x=add(data());delete x.lastJobExitUpperBoundMs;expect(()=>produce(x)).toThrow(/not bound/);});
 it('rejects altered independent protected job-zero readback',()=>{const x=add(data());x.lastJobExitUpperBoundMs++;expect(()=>produce(x)).toThrow(/not bound/);});
});
