/**
 * AUTH-03 production composition for project authorization.
 *
 * Composed only by the trusted startup factory after the Host created its
 * managed Store with owned-read authority. Release and legacy Stores never
 * reach this module, so they remain read-only.
 */
import {createOwnedAiBootstrapPersistence} from './ai-owned-bootstrap-persistence.ts';
import {createAiProjectAdmission} from './ai-project-admission.ts';
import {createAiProjectAuthorizationEdit} from './ai-project-authorization-edit.ts';
import {approveProjectAuthorizationOnWindows,type ProjectAuthorizationApprovalDetails} from './ai-project-authorization-approval.ts';
import type {AiBootstrapVault} from '../../../packages/ai/ai-bootstrap-receipt.ts';
import type {AiProjectGrantEdit,AiProjectGrantOutcome} from '../../../packages/contracts/ai-project-authorization.ts';
import type {EligibleProject,Grant} from './ai-project-authorization-plan.ts';
import type {LocalHostExtensionDeps} from './server.ts';

export interface AiProjectAuthorizationControl {
 readonly snapshot:()=>Readonly<{status:'ready';revision:string}>|Readonly<{status:'unavailable'}>;
 readonly edit:(edit:AiProjectGrantEdit,request:Readonly<{signal:AbortSignal;isAuthorized:()=>boolean}>)=>Promise<AiProjectGrantOutcome>;
}

export type ComposedProjectAuthorization=
 | Readonly<{
  status:'ready';
  projects:readonly Grant[];
  admission:ReturnType<typeof createAiProjectAdmission>;
  control:AiProjectAuthorizationControl;
 }>
 | Readonly<{status:'unavailable';projects:readonly Grant[];authorityUnavailable:true}>;

export function composeProjectAuthorization(
 deps:LocalHostExtensionDeps,
 vault:AiBootstrapVault,
 approve:(details:ProjectAuthorizationApprovalDetails,signal:AbortSignal)=>Promise<boolean>=approveProjectAuthorizationOnWindows,
):ComposedProjectAuthorization|undefined{
 const owned=deps.ownedStoreRead;
 if(!owned)return undefined;
 const persistence=createOwnedAiBootstrapPersistence(owned,vault);
 const initial=persistence.read();
 if(initial.status!=='ready'){
  return Object.freeze({status:'unavailable',projects:Object.freeze([]) as readonly Grant[],authorityUnavailable:true as const});
 }
 const admission=createAiProjectAdmission(initial.config.projects);
 const eligible=():EligibleProject[]=>{
  const rows:EligibleProject[]=[];
  try{
   for(const summary of deps.runtime.list()){
    if(summary.status!=='READY')continue;
    try{const handle=deps.runtime.assertUsable(summary.projectId);rows.push({projectId:summary.projectId,name:summary.name,rootToken:handle.rootToken});}catch{/* unavailable roots are not grantable */}
   }
  }catch{/* no visible workspace projects */}
  return rows;
 };
 let queue:Promise<unknown>=Promise.resolve();
 const edit=createAiProjectAuthorizationEdit({
  enabled:()=>true,
  ownsStore:()=>owned(()=> 'owned').status==='ready',
  readSnapshot:()=>{
   const current=persistence.read();
   if(current.status!=='ready')throw Error('authorization receipt unavailable');
   return {revision:current.revision,eligible:eligible(),grants:current.config.projects};
  },
  approve:async(plan,signal)=>{
   let name=plan.target.projectId,rootDir:string|undefined;
   try{
    const summary=deps.runtime.list().find(s=>s.projectId===plan.target.projectId);
    if(summary?.name)name=summary.name;
    rootDir=deps.runtime.assertUsable(plan.target.projectId).canonicalRoot;
   }catch{rootDir=undefined;}
   return approve({operation:plan.operation,name,...(rootDir?{rootDir}:{})},signal);
  },
  tryReserveProject:id=>admission.tryReserveProject(id),
  blockProject:id=>admission.tryBlockProject(id),
  withCommit:work=>{const next=queue.then(work);queue=next.catch(()=>{});return next;},
  commit:async(plan,canCommit)=>persistence.commit(plan,canCommit),
  publish:next=>admission.publish(next),
  restrict:id=>admission.restrict(id),
 });
 const control:AiProjectAuthorizationControl=Object.freeze({
  snapshot:()=>{
   const current=persistence.read();
   return current.status==='ready'?{status:'ready' as const,revision:current.revision}:{status:'unavailable' as const};
  },
  edit:(raw:AiProjectGrantEdit,request:Readonly<{signal:AbortSignal;isAuthorized:()=>boolean}>)=>edit.edit(raw,request),
 });
 return Object.freeze({status:'ready' as const,projects:initial.config.projects,admission,control});
}
