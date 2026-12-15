// Synthetic test data only. Never a Windows runtime proof.
export function syntheticV2(p) {
 const end=Date.parse(p.after.at), window=p.after.windowMinutes*60000, start=end-window-20000;
 const before={...p.before,at:new Date(start).toISOString()};
 const root={pid:101,createdMs:start+1000,processSequence:"10001"}, child={pid:102,createdMs:start+2000,processSequence:"10002"};
 const launcher={pid:100,createdMs:start+500,processSequence:"10000"};
 const launcherPath='C:\\Program Files\\nodejs\\node.exe';
 const jobId='synthetic-job';
 const event=(sequence,kind,atMs,process,parent,path,flags)=>({sequence,kind,atMs,process,parent,path,jobId,flags});
 const events=[event(1,'start',launcher.createdMs,launcher,null,launcherPath,null),event(2,'start',root.createdMs,root,launcher,p.executablePath,p.flags),event(3,'start',child.createdMs,child,root,p.executablePath,null),event(4,'stop',start+4000,root,launcher,p.executablePath,null),event(5,'stop',start+5000,child,root,p.executablePath,null),event(6,'stop',start+6000,launcher,null,launcherPath,null)];
 const nativeSamples=[];
 const sample=(atMs,securityRecord)=>({atMs,securityRecord,lastFailureRecord:before.lastFailureRecord,lastFailureAt:before.lastFailureAt,windowMinutes:before.windowMinutes,locked:false,status:'OK'});
 for(let at=start;at<end;at+=15000)nativeSamples.push(sample(at,before.securityRecord));
 nativeSamples.push(sample(end,p.after.securityRecord));
 return {...p,mode:p.mode??'patchright',schema:2,before,processEvidence:{source:'windows-etw-kernel-process-job/v1',startedMs:start,endedMs:end,eventsLost:0,buffersLost:0,root,launcher:{process:launcher,path:launcherPath,sha256:'a'.repeat(64),argvSha256:'b'.repeat(64),mode:p.mode??'patchright',profilePath:'C:\\temp\\cc-profile',marker:'--cc-native-auth-fixture-probe=12345678-1234-1234-1234-123456789abc'},events,job:{id:jobId,breakawayAllowed:false,assignmentVerified:true,members:[launcher,root,child],activeAtEnd:[],totalAssigned:3,totalExited:3,limitTerminated:0},baselineCache:[],finalCache:[],nativeSamples}};
}
