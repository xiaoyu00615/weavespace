import {parseAiProjectAuthorizationRead,type AiProjectAuthorizationState} from '../../../packages/contracts/ai-project-authorization-read.ts';
import type {ProjectSummary} from '../../../packages/project-registry/index.ts';

/** Project visibility comes only from the existing Host workspace projection. */
export function readAiProjectAuthorization(
 visible:()=>readonly ProjectSummary[],
 projectState:(projectId:string)=>AiProjectAuthorizationState,
){
 try{
  return parseAiProjectAuthorizationRead({status:'ready',projects:visible().map(({projectId,name,status})=>
   ({projectId,name,state:status==='READY'?projectState(projectId):'unavailable'}))});
 }catch{return null;}
}
