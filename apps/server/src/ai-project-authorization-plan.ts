/** Pure Host planner: no receipt writes, authority changes, IO or approval side effects.
 * A ready plan is not permission. Caller must re-read and re-plan under trusted commit admission.
 */
import {parseAiProjectGrantEdit} from '../../../packages/contracts/ai-project-authorization.ts';
export type Grant=Readonly<{projectId:string;rootToken:string}>;
export type EligibleProject=Readonly<{projectId:string;name:string;rootToken:string}>;
type Snapshot=Readonly<{revision:string;grants:readonly Grant[];eligible:readonly EligibleProject[]}>;
export type GrantPlan=
 | Readonly<{status:'invalid'|'conflict'|'denied'|'unchanged'|'limit'}>
 | Readonly<{status:'ready';revision:string;operation:'grant'|'revoke';target:Grant;next:readonly Grant[]}>;
const validId=(id:unknown):id is string=>typeof id==='string'&&!!id&&id.length<=128&&!/[\u0000-\u001f\u007f]/.test(id);
const validRoot=(token:unknown):token is string=>typeof token==='string'&&/^\d+:\d+:\d+$/.test(token)&&token.length<=128;
const freezeGrant=(g:Grant):Grant=>Object.freeze({projectId:g.projectId,rootToken:g.rootToken});
export function planAiProjectGrant(snapshot:Snapshot,raw:unknown):GrantPlan{
 const edit=parseAiProjectGrantEdit(raw);
 if(!edit)return {status:'invalid'};
 if(edit.expectedRevision!==snapshot.revision)return {status:'conflict'};
 const grants=new Map<string,Grant>(),eligible=new Map<string,EligibleProject>();
 if(snapshot.grants.length>128)return {status:'invalid'};
 for(const row of snapshot.grants){
  if(!validId(row.projectId)||!validRoot(row.rootToken)||grants.has(row.projectId))return {status:'invalid'};
  grants.set(row.projectId,freezeGrant(row));
 }
 for(const row of snapshot.eligible){
  if(!validId(row.projectId)||!validRoot(row.rootToken)||eligible.has(row.projectId))return {status:'invalid'};
  eligible.set(row.projectId,row);
 }
 const existing=grants.get(edit.projectId);
 let target:Grant;
 if(edit.operation==='grant'){
  const candidate=eligible.get(edit.projectId);
  if(!candidate)return {status:'denied'};
  if(existing)return {status:existing.rootToken===candidate.rootToken?'unchanged':'conflict'};
  if(grants.size>=128)return {status:'limit'};
  target=freezeGrant(candidate);grants.set(target.projectId,target);
 }else{
  // A removed/unavailable workspace project may still have an old AI grant.
  // Revocation never requires reopening its root.
  if(!existing)return {status:'unchanged'};
  target=existing;grants.delete(target.projectId);
 }
 return Object.freeze({status:'ready',revision:snapshot.revision,operation:edit.operation,target,next:Object.freeze([...grants.values()])});
}
