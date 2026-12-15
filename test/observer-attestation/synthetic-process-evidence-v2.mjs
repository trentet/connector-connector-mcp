// Synthetic test data only. Never a Windows runtime proof.
export function syntheticV2(p) {
 const end=Date.parse(p.after.at), window=p.after.windowMinutes*60000, start=end-window-20000;
 const before={...p.before,at:new Date(start).toISOString()};
 const root={pid:101,createdMs:start+1000,processSequence:"10001"}, child={pid:102,createdMs:start+2000,processSequence:"10002"};
 const jobId='synthetic-job';
 const event=(sequence,kind,atMs,process,parent,path,flags)=>({sequence,kind,atMs,process,parent,path,jobId,flags});
 const events=[event(1,'start',root.createdMs,root,null,p.executablePath,p.flags),event(2,'start',child.createdMs,child,root,p.executablePath,null),event(3,'stop',start+4000,root,null,p.executablePath,null),event(4,'stop',start+5000,child,root,p.executablePath,null)];
 const nativeSamples=[];
 const sample=(atMs,securityRecord)=>({atMs,securityRecord,lastFailureRecord:before.lastFailureRecord,lastFailureAt:before.lastFailureAt,windowMinutes:before.windowMinutes,locked:false,status:'OK'});
 for(let at=start;at<end;at+=15000)nativeSamples.push(sample(at,before.securityRecord));
 nativeSamples.push(sample(end,p.after.securityRecord));
 return {...p,schema:2,before,processEvidence:{source:'windows-etw-kernel-process-job/v1',startedMs:start,endedMs:end,eventsLost:0,buffersLost:0,root,events,job:{id:jobId,breakawayAllowed:false,assignmentVerified:true,members:[root,child],activeAtEnd:[],totalAssigned:2,totalExited:2,limitTerminated:0},baselineCache:[],finalCache:[],nativeSamples}};
}
