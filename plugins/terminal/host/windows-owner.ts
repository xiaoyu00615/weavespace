import {fork} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import type {TerminalSessionHandle} from './session-registry.ts';
import type {WorkerContext} from './worker-lifecycle.ts';
import {decodeOwnerConfig, decodeOwnerHandle, ownerEnvironment, ownerMessage, readOwnerMessage,
  type OwnerConfig} from './windows-owner-protocol.ts';
import {ptyEnvelope,readPtyEnvelope,toWorker,type PtyFrame} from './pty-wire.ts';
import type {OwnerPtyPort} from './pty-host-port.ts';
import {attachWindowsLifetimeGuard,decodeGuardOptions,type GuardOptions} from './windows-lifetime-guard.ts';
import {currentWindowsLaunchSupport,type LaunchSupportVerdict} from './windows-launch-support.ts';

type ReleaseResult = Readonly<{status:'released'|'unconfirmed'}>;
type AcquireResult = Readonly<{status:'not-acquired'}> |
  Readonly<{status:'owned';owner:Readonly<{release:()=>Promise<ReleaseResult>}>}>;
const NONE = Object.freeze({status:'not-acquired'} as const);
const RELEASED = Object.freeze({status:'released'} as const);
const UNCONFIRMED = Object.freeze({status:'unconfirmed'} as const);
const ownerEntry = fileURLToPath(new URL('./windows-owner-process.ts', import.meta.url));

/** Unregistered candidate adapter. No shell, HTTP route, or approval authority in B1. */
type BindPty=(handle:TerminalSessionHandle,context:WorkerContext,send:(frame:PtyFrame)=>boolean)=>OwnerPtyPort;
export function createWindowsOwnerAdapter(raw: unknown,rawGuard:unknown,bindPty?:BindPty,support:LaunchSupportVerdict=currentWindowsLaunchSupport()) {
  const config = decodeOwnerConfig(raw);
  const guardOptions=decodeGuardOptions(rawGuard);
  if (!config || !guardOptions || Boolean(config.pty)!==Boolean(bindPty)) throw Error('Invalid native owner configuration');
  return (handle: TerminalSessionHandle, context: WorkerContext): Promise<AcquireResult> => {
    if (context.signal.aborted || !support.supported) return Promise.resolve(NONE);
    const identity = decodeOwnerHandle(handle);
    if (!identity) return Promise.reject(Error('Invalid native owner identity'));
    return acquireOwner(config,guardOptions,identity,context,handle,bindPty);
  };
}
function acquireOwner(config: OwnerConfig, guardOptions:GuardOptions, identity: TerminalSessionHandle, context: WorkerContext, original:TerminalSessionHandle, bindPty?:BindPty): Promise<AcquireResult> {
  // Inner native calls live in the owner process; outer calls in a Host Worker Thread.
  // The owner remains inert until the explicit outer membership proof arrives.
  const child = fork(ownerEntry, [], {execArgv:['--experimental-strip-types'],
    env:ownerEnvironment(config.pty),stdio:['ignore','ignore','ignore','ipc'],windowsHide:true});
  let ready = false, closing = false, proof = false, invalid = false, finished = false, acquiredSettled = false;
  let startupTimer: NodeJS.Timeout | undefined, cleanupTimer: NodeJS.Timeout | undefined;
  let pty:OwnerPtyPort|undefined;
  let guard:Extract<Awaited<ReturnType<typeof attachWindowsLifetimeGuard>>,{status:'guarded'}>|undefined;
  let initSent=false,ownerExited=false;
  let resolveAcquire!: (value: AcquireResult) => void, rejectAcquire!: (error: Error) => void;
  let resolveRelease!: (value: ReleaseResult) => void;
  const acquisition = new Promise<AcquireResult>((resolve,reject)=>{resolveAcquire=resolve;rejectAcquire=reject;});
  const releaseResult = new Promise<ReleaseResult>(resolve=>{resolveRelease=resolve;});
  const owner = Object.freeze({release:()=>{requestClose();return releaseResult;}});

  function notice(kind: 'exited'|'fault'): void {
    context.notify(ownerMessage(identity,kind));
  }
  function finish(ok: boolean): void {
    if (finished) return;
    finished = true;
    pty?.stop();
    clearTimeout(startupTimer);clearTimeout(cleanupTimer);
    context.signal.removeEventListener('abort',requestClose);
    if (!ok) notice('fault');
    resolveRelease(ok ? RELEASED : UNCONFIRMED);
    if (!acquiredSettled) {
      acquiredSettled = true;
      if (ok) resolveAcquire(NONE);
      else rejectAcquire(Error('Native ownership unconfirmed'));
    }
  }
  function killRetainedOwner():void {
    if(!ownerExited){try {child.kill();}catch{/* uncertainty remains */}}
  }
  function closeGuard():void {
    if(guard)void guard.close().catch(()=>{invalid=true;});
  }
  function watchdog(): void {
    invalid = true;
    // Kill only the retained owner child; its death is NOT a cleanup proof.
    closeGuard();killRetainedOwner();finish(false);
  }
  function requestClose(): void {
    if (closing || finished) return;
    closing = true;
    pty?.stop();
    clearTimeout(startupTimer);
    cleanupTimer = setTimeout(watchdog,config.cleanupMs);
    if(!initSent){
      // Pending attach stays observed; do not send an inner close to an inert owner.
      // Once attached, the guard closes the still-inert process.
      closeGuard();
    }else if (child.connected && !ownerExited) {
      try {child.send(ownerMessage(identity,'close'),error=>{if(error && !proof && !finished) invalid=true;});}
      catch {if(!proof) invalid=true;}
    }
  }
  function protocolFault(): void {
    invalid = true;
    notice('fault');
    requestClose();
  }
  function sendPty(frame:PtyFrame):boolean {
    if(!ready||closing||finished||context.signal.aborted||!child.connected||!toWorker(frame))return false;
    try {
      const ok=child.send(ptyEnvelope(identity,frame),err=>{if(err&&!closing)protocolFault();});
      if(!ok)protocolFault();
      return ok;
    } catch {protocolFault();return false;}
  }
  child.on('message',raw=>{
    if (finished) return;
    if(!initSent){protocolFault();return;}
    const frame=pty&&readPtyEnvelope(raw,identity);
    if(frame){
      if(closing)return;
      if(!ready||toWorker(frame)||!pty!.receive(frame))protocolFault();
      return;
    }
    const kind = readOwnerMessage(raw,identity);
    if (kind === 'ready' && !ready && !proof) {
      ready = true;
      clearTimeout(startupTimer);
      if (closing || context.signal.aborted) {requestClose();return;}
      pty?.ready();
      acquiredSettled = true;
      resolveAcquire(Object.freeze({status:'owned',owner}));
    } else if (kind === 'fault' || kind === 'exited') {
      if (proof) {protocolFault();return;}
      notice(kind);
      requestClose();
    } else if (kind === 'released' && !proof && closing) {
      proof = true; // must still observe successful owner exit
    } else protocolFault();
  });
  child.once('error',()=>{
    if (finished) return;
    invalid = true;
    notice('fault');
    requestClose();
    // Spawn failure may emit no exit event; watchdog still settles uncertainty.
  });
  child.once('exit',(code,signal)=>{
    ownerExited=true;
    if(finished){closeGuard();return;}
    // Inert cancellation has no inner resources; all other paths need the
    // existing inner proof and successful exit in addition to outer release.
    const innerOk=initSent?proof&&code===0&&signal===null:closing;
    if(!innerOk){invalid=true;notice('fault');requestClose();}
    const held=guard;
    if(!held){invalid=true;finish(false);return;}
    void held.close().then(outer=>finish(innerOk&&!invalid&&outer.status==='released'),
      ()=>finish(false));
  });
  child.once('disconnect',()=>{
    if (!finished && !proof && (initSent||!closing)) {
      invalid = true;notice('fault');requestClose();
    }
  });
  startupTimer = setTimeout(()=>{notice('fault');requestClose();},config.startupMs);
  context.signal.addEventListener('abort',requestClose,{once:true});
  async function attachAndInit():Promise<void> {
    try{
      const result=await attachWindowsLifetimeGuard(child,guardOptions,protocolFault);
      if(result.status!=='guarded'){
        invalid=true;killRetainedOwner();finish(false);return;
      }
      guard=result;
      if(closing||finished||invalid||ownerExited||context.signal.aborted){
        if(!closing&&!finished)requestClose();
        closeGuard();
        return;
      }
      pty=bindPty?.(original,context,sendPty);
      if(closing||finished||invalid||context.signal.aborted){
        pty?.stop();if(!closing&&!finished)requestClose();closeGuard();return;
      }
      initSent=true;
      child.send({kind:'init',identity,config},error=>{if(error&&!finished)protocolFault();});
    }catch{
      invalid=true;closeGuard();killRetainedOwner();finish(false);
    }
  }
  if (context.signal.aborted) requestClose();
  void attachAndInit();
  return acquisition;
}
