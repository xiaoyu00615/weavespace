/** Shared in-process admission for test-only AUTH-03 composition. */
import type {Grant} from './ai-project-authorization-plan.ts';

export function createAiProjectAdmission(initial:readonly Grant[]){
 const rootsOf=(grants:readonly Grant[])=>new Map(grants.map(g=>[g.projectId,g.rootToken]));
 let roots=rootsOf(initial);
 const active=new Map<string,number>();
 const reserved=new Set<string>();
 const restricted=new Set<string>();
 function begin(projectId:string):(()=>void)|null{
  if(restricted.has(projectId)||reserved.has(projectId)||!roots.has(projectId))return null;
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
  projectIds(){return [...roots.keys()].filter(id=>!restricted.has(id));},
  isRestricted(projectId:string){return restricted.has(projectId);},
  begin,
  tryReserveProject(projectId:string):(()=>void)|null{
   if(restricted.has(projectId)||reserved.has(projectId)||active.has(projectId))return null;
   reserved.add(projectId);
   let done=false;
   return ()=>{if(!done){done=true;reserved.delete(projectId);}};
  },
  publish(grants:readonly Grant[]){roots=rootsOf(grants);},
  restrict(projectId:string){restricted.add(projectId);},
 });
}
