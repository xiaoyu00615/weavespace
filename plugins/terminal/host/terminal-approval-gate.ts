import {decodeTerminalCreateIntent,exactData,opaqueId,type TerminalCreateIntent} from '../../../packages/contracts/terminal.ts';
import type {createSessionSupervisor} from './session-supervisor.ts';
import type {TerminalSessionHandle} from './session-registry.ts';
import {decodeOperationPort,decodeOperation,dispatchOperation,OP_INVALID,OP_DENIED} from './terminal-operations.ts';

type Supervisor=ReturnType<typeof createSessionSupervisor>;
type Facts=Readonly<{rootIdentity:string;contextId:string;executionAllowed:true}>;
type Binding=Readonly<Omit<Facts,'executionAllowed'>&Pick<TerminalCreateIntent,'projectId'|'profileId'>&
  {clientKey:string;sessionId:string;generation:number}>;
type Entry={binding:Binding;handle:TerminalSessionHandle;issued:number;expires:number;
  decision:'pending'|'approved'|'revoked';cancel?:()=>unknown;dialog?:AbortController};
const RELEASED=Object.freeze({status:'released'} as const);
const UNKNOWN=Object.freeze({status:'unknown'} as const);
const UNCONFIRMED=Object.freeze({status:'unconfirmed'} as const);
function decodeFacts(raw:unknown):Facts|null {
  const x=exactData(raw,['rootIdentity','contextId','executionAllowed']);
  return x&&opaqueId(x.rootIdentity,256)&&opaqueId(x.contextId,256)&&x.executionAllowed===true
    ?Object.freeze({rootIdentity:x.rootIdentity,contextId:x.contextId,executionAllowed:true}):null;
}

/** Inert private approval boundary. Injected ports are trusted; no renderer decision or native import. */
export function createTerminalApprovalGate(raw:unknown) {
  const keys=['supervisor','now','approvalTtlMs','resolveContext','requestApproval','scheduleApprovalDeadline'];
  const extended=exactData(raw,[...keys,'operations']),x=extended??exactData(raw,keys);
  const operations=extended?decodeOperationPort(extended.operations):null;
  if(extended&&!operations)throw Error('Invalid terminal operations port');
  const s=exactData(x?.supervisor,['reserve','read','activity','start','close','shutdown']);
  if(!x||!s||Object.values(s).some(v=>typeof v!=='function')||
    typeof x.now!=='function'||typeof x.resolveContext!=='function'||typeof x.requestApproval!=='function'||
    typeof x.scheduleApprovalDeadline!=='function'||typeof x.approvalTtlMs!=='number'||
    !Number.isSafeInteger(x.approvalTtlMs)||x.approvalTtlMs<1||x.approvalTtlMs>120000)
    throw Error('Invalid terminal approval gate options');
  const supervisor=Object.freeze(s) as Supervisor;
  const now=x.now as ()=>unknown,ttl=x.approvalTtlMs;
  const resolveContext=x.resolveContext as (clientKey:string,projectId:string)=>unknown;
  const requestApproval=x.requestApproval as (binding:Binding,signal:AbortSignal)=>unknown;
  const schedule=x.scheduleApprovalDeadline as (ms:number,expire:()=>void)=>unknown;
  // Only private bindings and one-shot decisions; phases/capacity/release belong to supervisor.
  const entries=new Map<string,Entry>();
  let sealed=false,checking=false,shutdownJob:ReturnType<Supervisor['shutdown']>|undefined;
  function time():number|null {
    try{const v=now();return typeof v==='number'&&Number.isSafeInteger(v)&&v>=0?v:null;}
    catch{return null;}
  }
  function facts(clientKey:string,projectId:string):Facts|null {
    try{return decodeFacts(resolveContext(clientKey,projectId));}catch{return null;}
  }
  function matching(e:Entry,f:Facts|null):boolean {
    return f!==null&&f.rootIdentity===e.binding.rootIdentity&&f.contextId===e.binding.contextId;
  }
  function current(e:Entry){return supervisor.read(e.binding.clientKey,e.binding.sessionId);}
  function own(clientKey:unknown,sessionId:unknown):Entry|undefined {
    if(typeof clientKey!=='string'||typeof sessionId!=='string')return undefined;
    const e=entries.get(sessionId);return e?.binding.clientKey===clientKey?e:undefined;
  }
  function cancelTimer(e:Entry):void {
    const cancel=e.cancel;e.cancel=undefined;
    try{cancel?.();}catch{/* revocation/consumption is already published */}
  }
  function closeEntry(e:Entry):ReturnType<Supervisor['close']> {
    e.decision='revoked';
    const result=supervisor.close(e.handle);
    const dialog=e.dialog;e.dialog=undefined;
    dialog?.abort();cancelTimer(e);return result;
  }
  function freshPending(e:Entry):boolean {
    if(sealed||e.decision!=='pending'||current(e)?.phase!=='pendingApproval')return false;
    const at=time();
    return !sealed&&e.decision==='pending'&&at!==null&&at>=e.issued&&at<e.expires&&
      current(e)?.phase==='pendingApproval';
  }
  function decide(e:Entry,value:unknown):void {
    if(e.decision!=='pending')return;
    if(value!==true||!freshPending(e)){void closeEntry(e);return;}
    const f=facts(e.binding.clientKey,e.binding.projectId);
    if(!matching(e,f)||!freshPending(e)){void closeEntry(e);return;}
    // Consume before invoking any cancellation callback. A reentrant close/revoke
    // cannot restore the decision; perform one final live context check afterwards.
    e.decision='approved';
    cancelTimer(e);
    if(sealed||e.decision!=='approved'||current(e)?.phase!=='pendingApproval'){void closeEntry(e);return;}
    const at=time(),latest=facts(e.binding.clientKey,e.binding.projectId);
    if(sealed||e.decision!=='approved'||at===null||at<e.issued||at>=e.expires||
      !matching(e,latest)||current(e)?.phase!=='pendingApproval'){void closeEntry(e);return;}
    // Recheck inside the supervisor after its queued startup and timer callbacks.
    // The original private entry and decision are captured, not renderer fields.
    const admit=()=>{
      if(sealed||e.decision!=='approved'||current(e)?.phase!=='starting')return false;
      const at=time(),live=facts(e.binding.clientKey,e.binding.projectId);
      return !sealed&&e.decision==='approved'&&at!==null&&at>=e.issued&&at<e.expires&&
        matching(e,live)&&current(e)?.phase==='starting';
    };
    void supervisor.start(e.handle,admit).then(result=>{
      if(!result)void closeEntry(e);
    },()=>{void closeEntry(e);});
  }
  function arm(e:Entry):void {
    try{
      const cancel=schedule(ttl,()=>{if(e.decision==='pending')void closeEntry(e);});
      if(typeof cancel!=='function'){void closeEntry(e);return;}
      e.cancel=cancel as ()=>unknown;
      if(e.decision!=='pending'){cancelTimer(e);return;}
    }catch{void closeEntry(e);return;}
    if(!freshPending(e)){void closeEntry(e);return;}
    // Do not open a dialog from an already expired or synchronously revoked record.
    const dialog=new AbortController();e.dialog=dialog;
    function settled(value:unknown):void {
      if(e.dialog===dialog)e.dialog=undefined;
      decide(e,value);
    }
    try{
      const result=requestApproval(e.binding,dialog.signal);
      void Promise.resolve(result).then(settled,()=>settled(false));
    }catch{settled(false);}
  }
  function begin(clientKey:unknown,rawIntent:unknown){
    if(sealed)return Object.freeze({status:'sealed'} as const);
    if(checking)return OP_DENIED;
    const intent=decodeTerminalCreateIntent(rawIntent);
    if(!intent||!opaqueId(clientKey,256))return Object.freeze({status:'invalid'} as const);
    const f=facts(clientKey,intent.projectId),issued=time();
    if(sealed)return Object.freeze({status:'sealed'} as const);
    if(!f||issued===null||!Number.isSafeInteger(issued+ttl))return Object.freeze({status:'denied'} as const);
    const result=supervisor.reserve(clientKey,f.rootIdentity,intent);
    if(result.status==='replayed'){
      const e=own(clientKey,result.session.sessionId);
      if(!e||!matching(e,f)){if(e)void closeEntry(e);return Object.freeze({status:'denied'} as const);}
      return Object.freeze({status:'replayed' as const,session:result.session});
    }
    if(result.status!=='reserved')return result;
    const binding:Binding=Object.freeze({clientKey,projectId:intent.projectId,rootIdentity:f.rootIdentity,
      contextId:f.contextId,profileId:intent.profileId,sessionId:result.session.sessionId,generation:result.handle.generation});
    const e:Entry={binding,handle:result.handle,issued,expires:issued+ttl,decision:'pending'};
    entries.set(binding.sessionId,e);
    // Publish pending before running a trusted scheduler/dialog callback.
    arm(e);
    return Object.freeze({status:'reserved' as const,session:result.session});
  }
  function read(clientKey:unknown,sessionId:unknown){const e=own(clientKey,sessionId);return e?current(e):null;}
  function running(e:Entry):boolean {
    return !sealed&&e.decision==='approved'&&current(e)?.phase==='running';
  }
  function authorized(e:Entry):boolean {
    if(!running(e))return false;
    const f=facts(e.binding.clientKey,e.binding.projectId);
    if(!running(e))return false;
    if(!matching(e,f)){void closeEntry(e);return false;}
    return true;
  }
  function canUse(clientKey:unknown,sessionId:unknown):boolean {
    const e=own(clientKey,sessionId);
    if(checking||!e)return false;
    checking=true;
    try{return authorized(e);}finally{checking=false;}
  }
  function operate(clientKey:unknown,raw:unknown){
    if(sealed||checking)return OP_DENIED;
    checking=true;
    try{
      const op=decodeOperation(raw);
      if(!op)return OP_INVALID;
      const e=own(clientKey,op.sessionId);
      if(!operations||!e||e.handle.generation!==op.generation||!authorized(e))return OP_DENIED;
      try{
        const result=dispatchOperation(operations,e.handle,op);
        // Do not expose drained data after reentrant revocation or root change.
        // Already-dispatched input is not reversible.
        return (op.kind==='drain'?authorized(e):running(e))?result:OP_DENIED;
      }catch{void closeEntry(e);return OP_DENIED;}
    }finally{checking=false;}
  }
  function close(clientKey:unknown,sessionId:unknown){
    const e=own(clientKey,sessionId);return e?closeEntry(e):Promise.resolve(UNKNOWN);
  }
  function revokeEntries(affected:Entry[]){
    // Revoke the entire scope before any timer or supervisor callback reenters.
    for(const e of affected)e.decision='revoked';
    const jobs=affected.map(closeEntry);
    return Promise.all(jobs).then(results=>results.every(r=>r.status==='released')?RELEASED:UNCONFIRMED);
  }
  function revoke(clientKey:unknown,projectId:unknown){
    return revokeEntries([...entries.values()].filter(e=>e.binding.clientKey===clientKey&&e.binding.projectId===projectId));
  }
  /** Called only after trusted client lifetime authority invalidates its context. */
  function revokeClient(clientKey:unknown){
    return revokeEntries([...entries.values()].filter(e=>e.binding.clientKey===clientKey));
  }
  /** Trusted notification/sweep entry. No timer or transport is created here. */
  function refresh(){
    if(checking)return Promise.resolve(UNCONFIRMED);
    if(sealed)return shutdownJob??Promise.resolve(UNCONFIRMED);
    checking=true;
    try{
      const affected:Entry[]=[];
      for(const e of entries.values()){
        const phase=current(e)?.phase;
        if(phase==='closing'){affected.push(e);continue;}
        if(phase!=='pendingApproval'&&phase!=='starting'&&phase!=='running')continue;
        const live=facts(e.binding.clientKey,e.binding.projectId);
        if(sealed||e.decision==='revoked'||!matching(e,live)||current(e)?.phase==='closing')
          affected.push(e);
      }
      // Keep operations blocked until the entire invalid set is marked revoked.
      return revokeEntries(affected);
    }finally{checking=false;}
  }
  function shutdown():ReturnType<Supervisor['shutdown']> {
    if(shutdownJob)return shutdownJob;
    sealed=true;
    for(const e of entries.values())e.decision='revoked';
    // Publish the shared promise before invoking external cancellation callbacks.
    shutdownJob=Promise.resolve().then(()=>supervisor.shutdown());
    for(const e of entries.values())void closeEntry(e);
    return shutdownJob;
  }
  return Object.freeze({begin,read,canUse,operate,refresh,close,revoke,revokeClient,shutdown});
}
