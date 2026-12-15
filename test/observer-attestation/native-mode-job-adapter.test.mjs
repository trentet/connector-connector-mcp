import {describe,it,expect} from 'vitest';
import {buildNativeModePlan} from './native-mode-launch-contract.mjs';
import {qualifyNativeModeJob} from './native-mode-job-adapter.mjs';
const t=Date.parse('2026-12-15T13:00:00Z'),d=n=>new Date(t+n).toISOString();
function data(mode='raw'){
 const marker='a'.repeat(32),root='C:\\Temp\\fixture-'+marker,node='C:\\Program Files\\nodejs\\node.exe',script=root+'\\qualification.mjs',sha='b'.repeat(64),identity='KPC\\KnottyAI',sid=1;
 const planInput={mode,marker,root,launcherPath:node,launcherSha256:sha,scriptPath:script,scriptSha256:sha},p=buildNativeModePlan(planInput);
 const readback={planInput,actual:{mode,marker,pid:100,createdMs:t+100,identity,sessionId:sid,admin:false,launcherPath:node,launcherSha256:sha,scriptPath:script,scriptSha256:sha,argv:p.argv.slice(),profilePath:p.profilePath,markerPath:p.markerPath,markerContent:marker,profileEmpty:true,profileAbsentBefore:true,markerAbsentBefore:true,noReparse:true,observedAtMs:t+300}};
 const rows=[{id:'1',pid:100,pp:10,seq:'1001',created:100,at:100,path:node},{id:'1',pid:101,pp:100,seq:'1002',created:200,at:200,path:node},{id:'2',pid:101,pp:0,seq:'1002',created:200,at:500,path:''},{id:'2',pid:100,pp:0,seq:'1001',created:100,at:600,path:''}].map(r=>({eventId:r.id,eventAt:d(r.at),processId:String(r.pid),parentProcessId:r.id==='1'?String(r.pp):'',createTime:d(r.created),exitTime:r.id==='2'?d(r.at):'',processSequenceNumber:r.seq,imageName:r.path,sessionId:r.id==='1'?'1':''}));
 const input={identity,limitedToken:'root=100 observed=100,101 totalAssigned=2 activeEnd=0 terminatedAccounting=0 breakawayAllowed=false nestedAssignment=true tokenIdentity='+identity+' sessionId=1 admin=false',failureBefore:4,failureAfter:4,native:{source:'Microsoft-Windows-Kernel-Process/22FB2CD6-0E7B-422B-A0C7-2FAD1FD0E716',requestedAt:d(0),startedAt:d(0),endedAt:d(900),eventsLost:0,logBuffersLost:0,realtimeBuffersLost:0,buffersWritten:2,driveMap:[{native:'\\Device\\HarddiskVolume4',drive:'C:'}],rows},jobReadback:{id:'job1',rootPid:'100',observedPids:['100','101'],totalAssigned:2,activeAtEnd:0,limitTerminated:0,breakawayAllowed:false,assignmentVerified:true},cacheRoot:'C:\\cache',baselineCache:[],baselineAt:d(10),finalCache:[],finalAt:d(800)};
 return {readback,input};
}
describe('native mode job integration (synthetic)',()=>{
 for(const mode of ['raw','patchright'])it('binds exact '+mode+' ordinary root and native lifecycle',()=>{const {readback,input}=data(mode);expect(qualifyNativeModeJob(readback,input)).toMatchObject({mode,jobMembers:2,jobEvents:4,qualification:'ordinary-limited-no-browser-only'})});
 const cases=[
 ['lost events',x=>x.input.native.eventsLost=1],
 ['new failure',x=>x.input.failureAfter++],
 ['cache baseline',x=>x.input.baselineCache.push({pid:8})],
 ['cache final',x=>x.input.finalCache.push({pid:8})],
 ['browser inside job',x=>x.input.native.rows[1].imageName='C:\\cache\\chrome.exe'],
 ['unexpected executable',x=>x.input.native.rows[1].imageName='C:\\Windows\\notepad.exe'],
 ['late baseline',x=>x.input.baselineAt=d(200)],
 ['early final',x=>x.input.finalAt=d(400)],
 ['wrong token root',x=>x.input.limitedToken=x.input.limitedToken.replace('root=100','root=999')],
 ['wrong token members',x=>x.input.limitedToken=x.input.limitedToken.replace('observed=100,101','observed=100,102')],
 ['wrong token count',x=>x.input.limitedToken=x.input.limitedToken.replace('totalAssigned=2','totalAssigned=3')],
 ['wrong token session',x=>x.input.limitedToken=x.input.limitedToken.replace('sessionId=1','sessionId=2')],
 ['admin token',x=>x.input.limitedToken=x.input.limitedToken.replace('admin=false','admin=true')],
 ['native job member session',x=>x.input.native.rows[1].sessionId='2'],
 ['wrong task identity',x=>x.input.identity='KPC\\other'],
 ['actual process creation mismatch',x=>x.readback.actual.createdMs++],
 ['actual commandline marker mismatch',x=>x.readback.actual.argv[3]='c'.repeat(32)],
 ['missing root exit',x=>x.input.native.rows.pop()],
 ];
 for(const [name,change] of cases)it('rejects '+name,()=>{const x=data();change(x);expect(()=>qualifyNativeModeJob(x.readback,x.input)).toThrow()});
});
