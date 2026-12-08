import {randomUUID} from 'node:crypto';
import {createToolApprovalGateway,type ToolScope} from './ai-tool-approval.ts';
type Gateway=ReturnType<typeof createToolApprovalGateway>;
const denied={status:'denied'} as const;
/** One instance per trusted run. Neither scope nor approval capability is
 * accepted from an agent. Real execution remains disabled until PRE-C. */
export function createAgentProposalPort(gateway:Pick<Gateway,'propose'|'revokeRun'>,scope:ToolScope,active:()=>boolean){
 const grantId=randomUUID(),bound=Object.freeze({...scope});
 const used=new Set<string>();
 let pending=false,closed=false;
 const allowed=()=>{try{return !closed&&active()===true;}catch{return false;}};
 return Object.freeze({
  grantId,
  close(){closed=true;gateway.revokeRun(bound.runId);},
  async propose(value:unknown){
   if(!allowed()||pending||used.size>=32||!value||typeof value!=='object'||Array.isArray(value))return denied;
   const v=value as Record<string,unknown>;
   if(Object.keys(v).length!==3||!['grantId','requestId','after'].every(k=>Object.hasOwn(v,k))||
      v.grantId!==grantId||typeof v.requestId!=='string'||!/^[a-zA-Z0-9_-]{1,128}$/.test(v.requestId)||
      used.has(v.requestId)||typeof v.after!=='string'||Buffer.byteLength(v.after)>65536)return denied;
   used.add(v.requestId);pending=true;
   try{
    const result=await gateway.propose(bound,v.after);
    if(!allowed()){gateway.revokeRun(bound.runId);return denied;}
    if(result.status!=='proposed')return denied;
    // Return only the opaque proposal ID, never base bytes, digest or ticket.
    return {status:'proposed' as const,proposalId:result.proposal.proposalId};
   }catch{return denied;}
   finally{pending=false;}
  },
 });
}
