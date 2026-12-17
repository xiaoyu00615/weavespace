import {randomUUID} from 'node:crypto';
import {exactData,opaqueId} from '../../../packages/contracts/terminal.ts';

type Lease=Readonly<{clientKey:string;contextId:string}>;
type Outcome=Readonly<{status:'released'|'unconfirmed'}>;
type CloseOutcome=Outcome|Readonly<{status:'unknown'}>;
type Entry={lease:Lease;signal:AbortSignal;isLive:()=>unknown;last:number;expires:number;
  checking:boolean;timer?:object;cancel?:()=>unknown;disconnect:()=>void;job?:Promise<Outcome>};
const RELEASED=Object.freeze({status:'released'} as const);
const UNCONFIRMED=Object.freeze({status:'unconfirmed'} as const);
const UNKNOWN=Object.freeze({status:'unknown'} as const);

/** Internal lifetime port, not request authentication or execution approval. */
export function createTerminalClientLifetime(raw:unknown){
  const o=exactData(raw,['maxClients','idleMs','now','scheduleDeadline','revokeClient']);
  if(!o||typeof o.maxClients!=='number'||!Number.isSafeInteger(o.maxClients)||o.maxClients<1||o.maxClients>256||
    typeof o.idleMs!=='number'||!Number.isSafeInteger(o.idleMs)||o.idleMs<1||o.idleMs>120000||
    typeof o.now!=='function'||typeof o.scheduleDeadline!=='function'||typeof o.revokeClient!=='function')
    throw Error('Invalid terminal client lifetime options');
  const max=o.maxClients,idle=o.idleMs,clock=o.now as ()=>unknown;
  const schedule=o.scheduleDeadline as (ms:number,expire:()=>void)=>unknown;
  const revoke=o.revokeClient as (key:string)=>unknown;
  const active=new Map<string,Entry>(),byLease=new WeakMap<object,Entry>();
  const usedProofs=new WeakSet<object>(),usedSignals=new WeakSet<AbortSignal>();
  let sealed=false,attaching=false,shutdownJob:Promise<Outcome>|undefined;
  function time():number|null{
    try{const n=clock();return typeof n==='number'&&Number.isSafeInteger(n)&&n>=0&&Number.isSafeInteger(n+idle)?n:null;}
    catch{return null;}
  }
  function proofLive(signal:AbortSignal,check:()=>unknown):boolean{
    try{return !signal.aborted&&check()===true&&!signal.aborted;}catch{return false;}
  }
  function cancelTimer(e:Entry):void{
    e.timer=undefined;
    const cancel=e.cancel;e.cancel=undefined;
    try{cancel?.();}catch{/* stale callback has lost its identity */}
  }
  function closeEntry(e:Entry):Promise<Outcome>{
    if(e.job)return e.job;
    let done!:(value:Outcome)=>void;
    e.job=new Promise(resolve=>{done=resolve;});
    // Publish invalidity and shared close before any injected callback.
    e.signal.removeEventListener('abort',e.disconnect);
    cancelTimer(e);
    function settle(raw:unknown):void{
      const proof=exactData(raw,['status']);
      if(proof?.status==='released'){
        active.delete(e.lease.clientKey);done(RELEASED);
      }else done(UNCONFIRMED); // keep capacity occupied, never retry uncertain release
    }
    try{void Promise.resolve(revoke(e.lease.clientKey)).then(settle,()=>settle(UNCONFIRMED));}
    catch{settle(UNCONFIRMED);}
    return e.job;
  }
  function checkedTime(e:Entry):number|null{
    if(sealed||e.job||e.checking)return null;
    e.checking=true;
    try{
      const before=time();
      const live=before!==null&&before>=e.last&&before<e.expires&&proofLive(e.signal,e.isLive);
      const after=live?time():null;
      if(sealed||e.job)return null;
      if(after===null||before===null||after<before||after<e.last||after>=e.expires||e.signal.aborted){
        void closeEntry(e);return null;
      }
      e.last=after;return after;
    }finally{e.checking=false;}
  }
  function arm(e:Entry):boolean{
    cancelTimer(e);
    if(sealed||e.job)return false;
    const token={};e.timer=token;
    try{
      const cancel=schedule(idle,()=>{
        // Any current deadline callback is a fail-closed expiry signal.
        if(e.timer===token&&!e.job)void closeEntry(e);
      });
      if(typeof cancel!=='function'){void closeEntry(e);return false;}
      if(e.timer!==token||e.job||sealed){try{cancel();}catch{}return false;}
      e.cancel=cancel as ()=>unknown;
      return true;
    }catch{void closeEntry(e);return false;}
  }
  function attach(rawProof:unknown):Lease|null{
    if(sealed||attaching||active.size>=max)return null;
    const p=exactData(rawProof,['signal','isLive']);
    if(!p||!(p.signal instanceof AbortSignal)||typeof p.isLive!=='function'||!rawProof||typeof rawProof!=='object'||
      usedProofs.has(rawProof)||usedSignals.has(p.signal))return null;
    const signal=p.signal,isLive=p.isLive as ()=>unknown;
    attaching=true;
    try{
      const before=time();
      if(before===null||!proofLive(signal,isLive))return null;
      const at=time();
      if(sealed||signal.aborted||at===null||at<before)return null;
      // All identity originates in Host. Neither a lease copy nor a repeated
      // wrapper around the same retained connection can register again.
      const lease=Object.freeze({clientKey:randomUUID(),contextId:randomUUID()});
      const e:Entry={lease,signal,isLive,last:at,expires:at+idle,checking:false,disconnect:()=>{void closeEntry(e);}};
      usedProofs.add(rawProof);usedSignals.add(signal);
      active.set(lease.clientKey,e);byLease.set(lease,e);
      signal.addEventListener('abort',e.disconnect,{once:true});
      if(!arm(e)||checkedTime(e)===null){void closeEntry(e);return null;}
      return lease;
    }finally{attaching=false;}
  }
  function find(rawLease:unknown):Entry|undefined{
    return rawLease&&typeof rawLease==='object'?byLease.get(rawLease):undefined;
  }
  function heartbeat(rawLease:unknown):boolean{
    const e=find(rawLease);
    if(!e)return false;
    const at=checkedTime(e);
    if(at===null)return false;
    e.expires=at+idle;
    // Keep renewal non-reentrant even if the scheduler/cancel adapter calls back.
    e.checking=true;
    let armed=false;
    try{armed=arm(e);}finally{e.checking=false;}
    return armed&&checkedTime(e)!==null;
  }
  function resolveClientContext(clientKey:unknown):string|null{
    if(!opaqueId(clientKey,256)||sealed)return null;
    const e=active.get(clientKey);
    return e&&checkedTime(e)!==null?e.lease.contextId:null;
  }
  function invalidate(rawLease:unknown):Promise<CloseOutcome>{
    const e=find(rawLease);return e?closeEntry(e):Promise.resolve(UNKNOWN);
  }
  function aggregate(jobs:Promise<Outcome>[]):Promise<Outcome>{
    return Promise.all(jobs).then(results=>results.every(r=>r.status==='released')?RELEASED:UNCONFIRMED);
  }
  function sweep():Promise<Outcome>{
    const jobs:Promise<Outcome>[]=[];
    for(const e of [...active.values()]){
      checkedTime(e);
      if(e.job)jobs.push(e.job);
    }
    return aggregate(jobs);
  }
  function shutdown():Promise<Outcome>{
    if(shutdownJob)return shutdownJob;
    sealed=true;
    const jobs:Promise<Outcome>[]=[];
    shutdownJob=Promise.resolve().then(()=>aggregate(jobs));
    for(const e of [...active.values()])jobs.push(closeEntry(e));
    return shutdownJob;
  }
  return Object.freeze({attach,heartbeat,resolveClientContext,invalidate,sweep,shutdown});
}
