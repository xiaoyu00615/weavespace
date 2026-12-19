/** Shared in-process admission for AUTH-03: grants, active runs, reservations and revocations. */
import type {Grant} from './ai-project-authorization-plan.ts';

export function createAiProjectAdmission(initial:readonly Grant[]){
 const rootsOf=(grants:readonly Grant[])=>new Map(grants.map(g=>[g.projectId,g.rootToken]));
 let roots=rootsOf(initial);
 const active=new Map<string,number>();
 const reserved=new Set<string>();
 const restricted=new Set<string>();
 const blocked=new Set<string>();
 function begin(projectId:string):(()=>void)|null{
  if(restricted.has(projectId)||reserved.has(projectId)||blocked.has(projectId)||!roots.has(projectId))return null;
  active.set(projectId,(active.get(projectId)??0)+1);
  let done=false;
  return ()=>{
   if(done)return;
   done=true;
   const remaining=(active.get(projectId)??1)-1;
   if(remaining)active.set(projectId,remaining);else active.delete(projectId);
  };
 }
 return Object.freeze({
  rootToken(projectId:string){return restricted.has(projectId)?undefined:roots.get(projectId);},
  /** Raw grant identity, even after restriction; used only to describe existing grants. */
  grantRoot(projectId:string){return roots.get(projectId);},
  projectIds(){return [...roots.keys()].filter(id=>!restricted.has(id)&&!blocked.has(id));},
  isRestricted(projectId:string){return restricted.has(projectId);},
  begin,
  tryReserveProject(projectId:string):(()=>void)|null{
   if(restricted.has(projectId)||reserved.has(projectId)||active.has(projectId))return null;
   reserved.add(projectId);
   let done=false;
   return ()=>{if(!done){done=true;reserved.delete(projectId);}};
  },
  /** Narrow, releasable block for a revoke window. Refuses while a run or reservation is active. */
  tryBlockProject(projectId:string):(()=>void)|null{
   if(restricted.has(projectId)||reserved.has(projectId)||blocked.has(projectId)||active.has(projectId))return null;
   blocked.add(projectId);
   let done=false;
   return ()=>{if(!done){done=true;blocked.delete(projectId);}};
  },
  publish(grants:readonly Grant[]){roots=rootsOf(grants);},
  restrict(projectId:string){restricted.add(projectId);},
 });
}
