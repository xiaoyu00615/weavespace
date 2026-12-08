/**
 * Trusted Host-only proposal boundary. NOT an execution provider or MCP server.
 * A future gateway exposes propose only to the worker; approve/commit remain
 * trusted UI/Host actions. No production write adapter is installed here.
 */
import {createHash,randomUUID} from 'node:crypto';
import {validateEntryPath,isReservedPath} from '../../../packages/storage/entry-name.ts';
export interface ToolScope {
 readonly actorId:string;readonly projectId:string;readonly rootToken:string;
 readonly sessionId:string;readonly runId:string;readonly path:string;
 readonly kind:'create'|'edit';
}
export type TextEvidence =
 | {readonly kind:'absent';readonly parentToken:string}
 | {readonly kind:'file';readonly identity:string;readonly birthtimeNs:string;readonly parentToken:string;readonly revision:string;readonly text:string};
export interface TextProposal {
 readonly version:1;readonly proposalId:string;readonly scope:ToolScope;
 readonly before:TextEvidence;readonly after:string;readonly digest:string;readonly expiresAt:number;
}
export interface ApprovalDeps {
 /** Synchronous, current trusted actor/run/project/path admission. */
 readonly allow:(scope:ToolScope)=>boolean;
 /** Observe exact authorized text target; throw on ambiguity. */
 readonly observe:(scope:ToolScope)=>Promise<TextEvidence>;
 /** Trusted adapter MUST atomically recheck scope, base evidence and permit
  * at its existing conditional write boundary. No unconditional write fallback. */
 readonly commit:(proposal:TextProposal,permit:()=>boolean)=>Promise<'committed'|'rejected'|'unknown'>;
 readonly now?:()=>number;
}
const MAX_BYTES=65536,MAX_PENDING=64,TTL=120000;
const token=(v:unknown):v is string=>typeof v==='string'&&v.length>0&&v.length<=256&&!/[\x00-\x1f\x7f]/.test(v);
const validText=(v:unknown):v is string=>typeof v==='string'&&Buffer.byteLength(v)<=MAX_BYTES&&Buffer.from(v).toString('utf8')===v;
function scopeOf(s:ToolScope):ToolScope|null{
 if(!s||!['actorId','projectId','rootToken','sessionId','runId','path','kind'].every(k=>Object.hasOwn(s,k))||
 ![s.actorId,s.projectId,s.rootToken,s.sessionId,s.runId].every(token)||
 !validateEntryPath(s.path).ok||isReservedPath(s.path)||!['create','edit'].includes(s.kind)||
 !/\.(md|txt)$/i.test(s.path))return null;
 return Object.freeze({actorId:s.actorId,projectId:s.projectId,rootToken:s.rootToken,sessionId:s.sessionId,runId:s.runId,path:s.path,kind:s.kind});
}
function evidenceOf(e:TextEvidence,kind:ToolScope['kind']):TextEvidence|null{
 if(!e||!token(e.parentToken))return null;
 if(kind==='create')return e.kind==='absent'?Object.freeze({kind:'absent',parentToken:e.parentToken}):null;
 if(e.kind!=='file'||!/^wsid1:\d+:\d+$/.test(e.identity)||!/^\d{1,20}$/.test(e.birthtimeNs)||!token(e.revision)||!validText(e.text))return null;
 return Object.freeze({kind:'file',identity:e.identity,birthtimeNs:e.birthtimeNs,parentToken:e.parentToken,revision:e.revision,text:e.text});
}
type Slot={proposal:TextProposal;state:'pending'|'approved'|'consumed';ticket?:string};
export function createToolApprovalGateway(deps:ApprovalDeps){
 const now=deps.now??Date.now,slots=new Map<string,Slot>();
 const allowed=(s:ToolScope)=>{try{return deps.allow(s)===true;}catch{return false;}};
 const alive=(p:TextProposal)=>now()<p.expiresAt&&allowed(p.scope);
 const denied={status:'denied'} as const;
 const unavailable={status:'unavailable'} as const;
 function prune(){for(const [id,s] of slots)if(!alive(s.proposal))slots.delete(id);}
 return Object.freeze({
  /** scope is issued by Host, never constructed from a model's raw path. */
  async propose(scope:ToolScope,after:unknown){
   const s=scopeOf(scope);if(!s||!validText(after)||!allowed(s))return denied;
   prune();if(slots.size>=MAX_PENDING)return unavailable;
   try{
    const before=evidenceOf(await deps.observe(s),s.kind);
    if(!before||!allowed(s)||slots.size>=MAX_PENDING||before.kind==='file'&&before.text===after)return denied;
    const proposalId=randomUUID(),expiresAt=now()+TTL;
    const fields={version:1 as const,proposalId,scope:s,before,after,expiresAt};
    const digest=createHash('sha256').update(JSON.stringify(fields)).digest('hex');
    const proposal=Object.freeze({...fields,digest});
    slots.set(proposalId,{proposal,state:'pending'});
    return {status:'proposed' as const,proposal};
   }catch{return unavailable;}
  },
  /** UI approval must name the exact displayed digest and trusted actor. */
  approve(actorId:string,proposalId:string,digest:string){
   prune();const slot=slots.get(proposalId);
   if(!slot||slot.state!=='pending'||slot.proposal.scope.actorId!==actorId||slot.proposal.digest!==digest||!alive(slot.proposal))return denied;
   slot.state='approved';slot.ticket=randomUUID();
   return {status:'approved' as const,ticket:slot.ticket};
  },
  reject(actorId:string,proposalId:string){
   const slot=slots.get(proposalId);
   if(!slot||slot.proposal.scope.actorId!==actorId||slot.state==='consumed')return false;
   slots.delete(proposalId);return true;
  },
  revokeRun(runId:string){for(const [id,s] of slots)if(s.proposal.scope.runId===runId)slots.delete(id);},
  async commit(actorId:string,proposalId:string,ticket:string){
   prune();const slot=slots.get(proposalId);
   if(!slot||slot.state!=='approved'||slot.ticket!==ticket||slot.proposal.scope.actorId!==actorId||!alive(slot.proposal))return denied;
   // Consume before any await, including on failed/unknown writes. No replay.
   slot.state='consumed';delete slot.ticket;
   const p=slot.proposal,permit=()=>slots.get(proposalId)===slot&&alive(p);
   try{
    const evidence=evidenceOf(await deps.observe(p.scope),p.scope.kind);
    if(!evidence||JSON.stringify(evidence)!==JSON.stringify(p.before)||!permit())return {status:'rejected' as const};
    const result=await deps.commit(p,permit);
    if(result==='committed')return {status:permit()?'committed' as const:'unknown' as const};
    return {status:result==='rejected'?'rejected' as const:'unknown' as const};
   }catch{return {status:'unknown' as const};}
   finally{if(slots.get(proposalId)===slot)slots.delete(proposalId);}
  },
 });
}
