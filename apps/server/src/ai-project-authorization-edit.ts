/**
 * Internal authorization transaction policy. Deliberately not composed into
 * startup, native approval, the Store, or an HTTP route in this stage.
 */
import {parseAiProjectGrantEdit,type AiProjectGrantOutcome} from '../../../packages/contracts/ai-project-authorization.ts';
import {planAiProjectGrant,type Grant,type GrantPlan} from './ai-project-authorization-plan.ts';

type Snapshot=Parameters<typeof planAiProjectGrant>[0];
type Ready=Extract<GrantPlan,{status:'ready'}>;
type Request=Readonly<{signal:AbortSignal;isAuthorized:()=>boolean}>;
type Receipt='verified'|'not-committed'|'unknown';
interface Ports {
 enabled():boolean;
 ownsStore():boolean;
 readSnapshot():Snapshot;
 approve(plan:Ready,signal:AbortSignal):Promise<boolean>;
 /** Shared with ordinary AI admission; reserves the project only if idle. */
 tryReserveProject(projectId:string):(()=>void)|null;
 /** Serialize the final decision, durable receipt and publication. Never holds UI approval. */
 withCommit<T>(work:()=>Promise<T>):Promise<T>;
 /** An adapter must recheck admission at its durable commit point. */
 commit(plan:Ready,canCommit:()=>boolean):Promise<Receipt>;
 publish(next:readonly Grant[]):void;
 restrict(projectId:string):void;
}

const notReady=(plan:Exclude<GrantPlan,Ready>):AiProjectGrantOutcome=>
 plan.status==='limit'?'denied':plan.status;

export function createAiProjectAuthorizationEdit(ports:Ports){
 const unresolved=new Set<string>();
 const availability=()=>ports.enabled()&&ports.ownsStore();
 const identity=(s:Snapshot,id:string)=>s.eligible.find(row=>row.projectId===id)?.rootToken;
 const unknown=(target:string):AiProjectGrantOutcome=>{
  unresolved.add(target);
  try{ports.restrict(target);}catch{/* this service still blocks another attempt */}
  return 'unknown';
 };
 return Object.freeze({
  async edit(raw:unknown,request:Request):Promise<AiProjectGrantOutcome>{
   const edit=parseAiProjectGrantEdit(raw);
   if(!edit)return 'invalid';
   const authorized=()=>!request.signal.aborted&&request.isAuthorized()===true;
   try{
    if(!availability())return 'unavailable';
    if(!authorized())return 'denied';
    if(unresolved.has(edit.projectId))return 'unknown';
    const baseline=ports.readSnapshot();
    const planned=planAiProjectGrant(baseline,edit);
    if(planned.status!=='ready')return notReady(planned);
    let approved:boolean;
    try{approved=await ports.approve(planned,request.signal);}
    catch{return 'denied';}
    if(approved!==true||!authorized())return 'denied';

    return await ports.withCommit<AiProjectGrantOutcome>(async()=>{
     if(!availability())return 'unavailable';
     if(!authorized())return 'denied';
     if(unresolved.has(edit.projectId))return 'unknown';
     const reserve=ports.tryReserveProject(edit.projectId);
     if(!reserve)return 'busy';
     try{
      const current=ports.readSnapshot();
      const next=planAiProjectGrant(current,edit);
      if(next.status!=='ready')return next.status==='unchanged'?'conflict':notReady(next);
      const root=identity(baseline,edit.projectId);
      if(root!==identity(current,edit.projectId)||planned.target.rootToken!==next.target.rootToken)return 'conflict';
      const canCommit=()=>{
       if(!availability()||!authorized())return false;
       const latest=ports.readSnapshot();
       return latest.revision===current.revision&&identity(latest,edit.projectId)===root;
      };
      if(!canCommit())return 'conflict';
      let receipt:Receipt;
      try{receipt=await ports.commit(next,canCommit);}
      catch{return unknown(edit.projectId);}
      if(receipt==='not-committed')return 'unavailable';
      if(receipt!=='verified'||!availability())return unknown(edit.projectId);
      // Receipt is already committed; a client disconnect must not revert it.
      try{ports.publish(next.next);}
      catch{return unknown(edit.projectId);}
      return 'committed';
     }finally{reserve();}
    });
   }catch{return 'unavailable';}
  },
 });
}
