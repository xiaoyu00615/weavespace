import {ChildProcess} from 'node:child_process';
import {Worker} from 'node:worker_threads';
import {isAbsolute} from 'node:path';
import {exactData} from '../../../packages/contracts/terminal.ts';
import {currentWindowsLaunchSupport} from './windows-launch-support.ts';

type Outcome=Readonly<{status:'released'|'unconfirmed'}>;
type Guard=Readonly<{status:'guarded';close:()=>Promise<Outcome>}>;
type Attachment=Guard|Readonly<{status:'unconfirmed'}>;
const RELEASED=Object.freeze({status:'released'} as const);
const UNCONFIRMED=Object.freeze({status:'unconfirmed'} as const);
const claimed=new WeakSet<ChildProcess>();
function live(child:ChildProcess):boolean {
  return Number.isSafeInteger(child.pid)&&child.pid!>0&&child.connected&&!child.killed&&
    child.exitCode===null&&child.signalCode===null;
}

export type GuardOptions=Readonly<{jobModuleEntry:string;deadlineMs:number}>;
export function decodeGuardOptions(raw:unknown):GuardOptions|null {
  const cfg=exactData(raw,['jobModuleEntry','deadlineMs']);
  if(!cfg||typeof cfg.jobModuleEntry!=='string'||!isAbsolute(cfg.jobModuleEntry)||
    cfg.jobModuleEntry.length>32767||cfg.jobModuleEntry.includes('\0')||
    typeof cfg.deadlineMs!=='number'||!Number.isSafeInteger(cfg.deadlineMs)||
    cfg.deadlineMs<100||cfg.deadlineMs>60000)return null;
  return Object.freeze({jobModuleEntry:cfg.jobModuleEntry,deadlineMs:cfg.deadlineMs});
}
/** Internal retained-fork port. Does not authorize any request or solve native PID reuse. */
export async function attachWindowsLifetimeGuard(rawChild:unknown,rawOptions:unknown,onFault?:()=>void):Promise<Attachment> {
  const cfg=decodeGuardOptions(rawOptions);
  if(!cfg||!(rawChild instanceof ChildProcess)||!live(rawChild)||claimed.has(rawChild)||
    (onFault!==undefined&&typeof onFault!=='function'))throw Error('Invalid lifetime guard attachment');
  if(!currentWindowsLaunchSupport().supported)return UNCONFIRMED;
  claimed.add(rawChild);
  return observe(rawChild,cfg.jobModuleEntry,cfg.deadlineMs,onFault);
}
function observe(child:ChildProcess,jobModuleEntry:string,deadlineMs:number,onFault?:()=>void):Promise<Attachment> {
  const pid=child.pid!;
  let thread:Worker;
  try {
    thread=new Worker(new URL('./windows-lifetime-guard-thread.ts',import.meta.url),{
      execArgv:['--experimental-strip-types'],workerData:{pid,jobModuleEntry,deadlineMs}
    });
  } catch {return Promise.resolve(UNCONFIRMED);}
  let attached=false, attachSettled=false, closing=false, closeSettled=false;
  let proof=false, invalid=false, threadExited=false, childExited=false;
  let attachTimer:NodeJS.Timeout|undefined,closeTimer:NodeJS.Timeout|undefined;
  let resolveAttach!:(v:Attachment)=>void,resolveClose!:(v:Outcome)=>void;
  const attachment=new Promise<Attachment>(resolve=>{resolveAttach=resolve;});
  const closeResult=new Promise<Outcome>(resolve=>{resolveClose=resolve;});
  const guard:Guard=Object.freeze({status:'guarded',close:requestClose});
  function settleAttach(result:Attachment):void {
    if(attachSettled)return;
    attachSettled=true;clearTimeout(attachTimer);resolveAttach(result);
  }
  function settleClose(result:Outcome):void {
    if(closeSettled)return;
    closeSettled=true;clearTimeout(closeTimer);resolveClose(result);
  }
  function disposeChildListeners():void {
    child.removeListener('exit',onChildExit);
    child.removeListener('error',onChildError);
    child.removeListener('disconnect',onChildDisconnect);
  }
  function checkComplete():void {
    if(!threadExited)return;
    if(!proof||invalid){settleClose(UNCONFIRMED);disposeChildListeners();return;}
    if(childExited){settleClose(RELEASED);disposeChildListeners();}
  }
  function requestClose():Promise<Outcome> {
    if(closing)return closeResult;
    closing=true;
    if(!attachSettled)settleAttach(UNCONFIRMED);
    closeTimer=setTimeout(()=>{invalid=true;settleClose(UNCONFIRMED);},deadlineMs);
    // Do not terminate a blocked thread: win-job has no Drop-based cleanup proof.
    // Keep observing its queued close request even after the original deadline.
    if(!threadExited){try{thread.postMessage({kind:'close'});}catch{invalid=true;settleClose(UNCONFIRMED);}}
    checkComplete();
    return closeResult;
  }
  function fail():void {
    const notify=attached&&!closing;
    invalid=true;settleAttach(UNCONFIRMED);void requestClose();settleClose(UNCONFIRMED);
    if(notify){try{onFault?.();}catch{/* trusted observer cannot restore admission */}}
  }
  function onChildExit():void {childExited=true;void requestClose();checkComplete();}
  function onChildError():void {fail();}
  function onChildDisconnect():void {
    // A normal exit can emit disconnect first; it cannot authorize an attachment.
    if(!attached)void requestClose();
  }
  child.once('exit',onChildExit);
  child.once('error',onChildError);
  child.once('disconnect',onChildDisconnect);
  thread.on('message',raw=>{
    const m=exactData(raw,['kind']);
    if(m?.kind==='guarded'&&!attached&&!proof){
      attached=true;
      if(closing||invalid||child.pid!==pid||!live(child)){void requestClose();return;}
      settleAttach(guard);
    }else if(m?.kind==='released'&&closing&&!proof){proof=true;}
    else if(m?.kind==='failed'){fail();}
    else fail();
  });
  thread.once('error',fail);
  thread.once('exit',code=>{
    threadExited=true;
    if(code!==0||!proof||!closing)fail();
    if(!attachSettled)settleAttach(UNCONFIRMED);
    checkComplete();
  });
  attachTimer=setTimeout(()=>{invalid=true;settleAttach(UNCONFIRMED);void requestClose();},deadlineMs);
  // No event can be dispatched between initial validation and listener setup,
  // but a child whose exit was already observed must never be admitted.
  if(!live(child)){childExited=child.exitCode!==null||child.signalCode!==null;void requestClose();}
  return attachment;
}
