import {exactData} from '../../../packages/contracts/terminal.ts';
type Outcome=Readonly<{status:'released'|'unconfirmed'}>;
type Action=()=>unknown;
type Slot={token?:object;cancel?:Action};
const RELEASED=Object.freeze({status:'released'} as const);
const UNCONFIRMED=Object.freeze({status:'unconfirmed'} as const);
function port(raw:unknown,keys:string[]):Record<string,Action>|null{
  const p=exactData(raw,keys);
  return p&&Object.values(p).every(v=>typeof v==='function')?Object.freeze(p) as Record<string,Action>:null;
}
function duration(v:unknown):v is number{
  return typeof v==='number'&&Number.isSafeInteger(v)&&v>=1&&v<=120000;
}
function invoke(action:Action):Promise<Outcome>{
  try{return Promise.resolve(action()).then(v=>exactData(v,['status'])?.status==='released'?RELEASED:UNCONFIRMED,()=>UNCONFIRMED);}
  catch{return Promise.resolve(UNCONFIRMED);}
}
/** Inert coordinator for one trusted terminal owner. No route or process admission. */
export function createTerminalLifecycle(raw:unknown){
  const o=exactData(raw,['gate','clients','confirmation','isDisposed','checkMs','checkTimeoutMs','shutdownMs','scheduleDeadline']);
  const gate=port(o?.gate,['begin','read','canUse','operate','refresh','close','revoke','revokeClient','shutdown']);
  const clients=port(o?.clients,['attach','heartbeat','resolveClientContext','invalidate','sweep','shutdown']);
  const confirmation=port(o?.confirmation,['requestApproval','shutdown']);
  if(!o||!gate||!clients||!confirmation||typeof o.isDisposed!=='function'||typeof o.scheduleDeadline!=='function'||
    !duration(o.checkMs)||!duration(o.checkTimeoutMs)||o.checkTimeoutMs<o.checkMs||!duration(o.shutdownMs))
    throw Error('Invalid terminal lifecycle options');
  // Capture the validated functions; nested callbacks retain non-null types.
  const {sweep,shutdown:shutdownClients}=clients;
  const {refresh,shutdown:shutdownGate}=gate;
  const {shutdown:shutdownConfirmation}=confirmation;
  const disposed=o.isDisposed as Action,schedule=o.scheduleDeadline as (ms:number,fn:()=>void)=>unknown;
  const checkMs=o.checkMs,checkTimeoutMs=o.checkTimeoutMs,shutdownMs=o.shutdownMs;
  const periodic:Slot={},checkDeadline:Slot={},stopDeadline:Slot={};
  let started=false,sealed=false,faulted=false,checking=false,finished=false;
  let shutdownJob:Promise<Outcome>|undefined;
  function clear(slot:Slot):void{
    slot.token=undefined;
    const cancel=slot.cancel;slot.cancel=undefined;
    try{cancel?.();}catch{/* old callbacks cannot regain the slot */}
  }
  function arm(slot:Slot,ms:number,fire:()=>void):boolean{
    clear(slot);
    const token={};slot.token=token;
    let registering=true,early=false;
    try{
      const cancel=schedule(ms,()=>{
        if(slot.token!==token)return;
        // An injected timer that fires synchronously is not a valid deadline.
        if(registering){early=true;return;}
        clear(slot);fire();
      });
      registering=false;
      if(typeof cancel!=='function'){clear(slot);return false;}
      if(early||slot.token!==token){
        if(slot.token===token)clear(slot);
        try{cancel();}catch{}
        return false;
      }
      slot.cancel=cancel as Action;return true;
    }catch{clear(slot);return false;}
  }
  function fail():void{faulted=true;void shutdown();}
  function live():boolean{
    try{
      const value=disposed();
      if(value===false)return !sealed;
      if(value===true)void shutdown();else fail();
    }catch{fail();}
    return false;
  }
  function rearm():boolean{
    if(sealed)return false;
    if(!arm(periodic,checkMs,runCheck)){if(!sealed)fail();return false;}
    if(sealed){clear(periodic);return false;}
    return true;
  }
  function runCheck():void{
    if(sealed||checking||!live())return;
    checking=true;
    if(!arm(checkDeadline,checkTimeoutMs,fail)){if(!sealed)fail();return;}
    if(sealed){clear(checkDeadline);return;}
    // Start both checks synchronously. An uncertain client close must not
    // postpone checking unrelated sessions.
    const jobs=[invoke(sweep),invoke(refresh)];
    void Promise.all(jobs).then(results=>{
      if(sealed)return;
      clear(checkDeadline);checking=false;
      if(sealed)return;
      if(results.some(r=>r.status!=='released')){fail();return;}
      if(live())rearm();
    });
  }
  function start():boolean{
    if(started||sealed)return false;
    started=true;
    return live()&&rearm();
  }
  function shutdown():Promise<Outcome>{
    if(shutdownJob)return shutdownJob;
    sealed=true;
    let done!:(value:Outcome)=>void;
    shutdownJob=new Promise(resolve=>{done=resolve;});
    function finish(ok:boolean):void{
      if(finished)return;
      finished=true;
      clear(stopDeadline);
      done(ok&&!faulted?RELEASED:UNCONFIRMED);
    }
    // Local owner seals before aborting the gate's dialog. Gate seals new
    // sessions; client shutdown invalidates every retained connection.
    const jobs=[invoke(shutdownConfirmation),invoke(shutdownGate),invoke(shutdownClients)];
    clear(periodic);clear(checkDeadline);
    if(!arm(stopDeadline,shutdownMs,()=>finish(false)))finish(false);
    void Promise.all(jobs).then(results=>finish(results.every(r=>r.status==='released')));
    return shutdownJob;
  }
  /** Adapt explicit resource proof to the existing generic Host close contract. */
  async function close():Promise<void>{
    if((await shutdown()).status!=='released')throw Error('Terminal cleanup incomplete');
  }
  return Object.freeze({start,shutdown,close});
}
