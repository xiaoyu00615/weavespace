import {fork} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import type {TerminalSessionHandle} from './session-registry.ts';
import type {WorkerContext} from './worker-lifecycle.ts';
import {decodeOwnerConfig, decodeOwnerHandle, ownerEnvironment, ownerMessage, readOwnerMessage,
  type OwnerConfig} from './windows-owner-protocol.ts';

type ReleaseResult = Readonly<{status:'released'|'unconfirmed'}>;
type AcquireResult = Readonly<{status:'not-acquired'}> |
  Readonly<{status:'owned';owner:Readonly<{release:()=>Promise<ReleaseResult>}>}>;
const NONE = Object.freeze({status:'not-acquired'} as const);
const RELEASED = Object.freeze({status:'released'} as const);
const UNCONFIRMED = Object.freeze({status:'unconfirmed'} as const);
const ownerEntry = fileURLToPath(new URL('./windows-owner-process.ts', import.meta.url));

/** Unregistered candidate adapter. No shell, HTTP route, or approval authority in B1. */
export function createWindowsOwnerAdapter(raw: unknown) {
  const config = decodeOwnerConfig(raw);
  if (!config) throw Error('Invalid native owner configuration');
  return (handle: TerminalSessionHandle, context: WorkerContext): Promise<AcquireResult> => {
    if (context.signal.aborted || process.platform !== 'win32' || process.arch !== 'x64') return Promise.resolve(NONE);
    const identity = decodeOwnerHandle(handle);
    if (!identity) return Promise.reject(Error('Invalid native owner identity'));
    return acquireOwner(config, identity, context);
  };
}
function acquireOwner(config: OwnerConfig, identity: TerminalSessionHandle, context: WorkerContext): Promise<AcquireResult> {
  // Native calls are never made in the Host process. The dedicated owner is itself
  // supervised by a JS watchdog in this separate process.
  const child = fork(ownerEntry, [], {execArgv:['--experimental-strip-types'],
    env:ownerEnvironment(),stdio:['ignore','ignore','ignore','ipc'],windowsHide:true});
  let ready = false, closing = false, proof = false, invalid = false, finished = false, acquiredSettled = false;
  let startupTimer: NodeJS.Timeout | undefined, cleanupTimer: NodeJS.Timeout | undefined;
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
  function watchdog(): void {
    invalid = true;
    // Kill only the retained owner child; its death is NOT a cleanup proof.
    try {child.kill();} catch {/* uncertainty remains */}
    finish(false);
  }
  function requestClose(): void {
    if (closing || finished) return;
    closing = true;
    clearTimeout(startupTimer);
    cleanupTimer = setTimeout(watchdog,config.cleanupMs);
    if (child.connected) {
      try {child.send(ownerMessage(identity,'close'),error=>{if(error && !proof && !finished) invalid=true;});}
      catch {if(!proof) invalid=true;}
    }
  }
  function protocolFault(): void {
    invalid = true;
    notice('fault');
    requestClose();
  }
  child.on('message',raw=>{
    if (finished) return;
    const kind = readOwnerMessage(raw,identity);
    if (kind === 'ready' && !ready && !proof) {
      ready = true;
      clearTimeout(startupTimer);
      if (closing || context.signal.aborted) {requestClose();return;}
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
  child.once('exit',(code,signal)=>finish(proof && !invalid && code===0 && signal===null));
  child.once('disconnect',()=>{
    if (!finished && !proof) {
      invalid = true;notice('fault');requestClose();
    }
  });
  startupTimer = setTimeout(()=>{notice('fault');requestClose();},config.startupMs);
  context.signal.addEventListener('abort',requestClose,{once:true});
  try {
    child.send({kind:'init',identity,config},error=>{if(error&&!finished)protocolFault();});
  } catch {protocolFault();}
  if (context.signal.aborted) requestClose();
  return acquisition;
}
