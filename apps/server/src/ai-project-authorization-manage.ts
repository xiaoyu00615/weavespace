/** Pure Host projection for the management view; never includes paths, tokens or receipts. */
import {parseAiProjectGrantManage,type AiProjectGrantRow,type AiProjectGrantView} from '../../../packages/contracts/ai-project-authorization.ts';
import type {AiProjectAuthorizationState} from '../../../packages/contracts/ai-project-authorization-read.ts';
import type {ProjectSummary} from '../../../packages/project-registry/index.ts';

export function buildAiProjectGrantView(input:{
 readonly revision:string;
 readonly visible:readonly ProjectSummary[];
 readonly grantedIds:readonly string[];
 readonly stateOf:(projectId:string)=>AiProjectAuthorizationState;
 readonly isGranted:(projectId:string)=>boolean;
 readonly isRestricted:(projectId:string)=>boolean;
}):AiProjectGrantView|null{
 const rows:AiProjectGrantRow[]=[];
 const seen=new Set<string>();
 for(const s of input.visible){
  if(seen.has(s.projectId))return null;
  seen.add(s.projectId);
  const state:AiProjectAuthorizationState=s.status==='READY'?input.stateOf(s.projectId):'unavailable';
  const restricted=input.isRestricted(s.projectId);
  rows.push({
   projectId:s.projectId,name:s.name,state,
   canGrant:s.status==='READY'&&state==='not-authorized'&&!restricted,
   canRevoke:input.isGranted(s.projectId)&&!restricted,
  });
 }
 // Historical grants for projects no longer in the workspace remain revocable without reopening roots.
 for(const projectId of [...input.grantedIds].sort()){
  if(seen.has(projectId)||input.isRestricted(projectId)||!input.isGranted(projectId))continue;
  rows.push({projectId,name:projectId,state:'unavailable',canGrant:false,canRevoke:true});
 }
 const view={revision:input.revision,projects:rows};
 return parseAiProjectGrantManage({status:'ready',...view})?Object.freeze(view):null;
}
