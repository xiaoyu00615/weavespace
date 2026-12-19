import {fileURLToPath} from 'node:url';
import {isAbsolute} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import type {TerminalSessionHandle} from './session-registry.ts';
import type {WorkerContext} from './worker-lifecycle.ts';
import {createTerminalChannelSpec, decodeOwnerOptions, decodeOwnerHandle, encodeChannelEnvironment,
  ownerEnvironment, ownerMessage, readOwnerMessage, TERMINAL_CHANNEL_ENV,
  type OwnerConfig} from './windows-owner-protocol.ts';
import {openChannelServer, type ChannelServer, type ChannelFault, type TerminalChannel}
  from '../../../packages/terminal-channel/index.ts';
import {ptyEnvelope, readPtyEnvelope, toWorker, type PtyFrame} from './pty-wire.ts';
import type {OwnerPtyPort} from './pty-host-port.ts';
import {currentWindowsLaunchSupport, type LaunchSupportVerdict} from './windows-launch-support.ts';
import {loadTerminalNativeLauncher, TERMINAL_NATIVE_LAUNCHER_ENTRY,
  type TerminalNativeJob, type TerminalNativeProcess} from './windows-native-launcher.ts';

type ReleaseResult = Readonly<{status:'released'|'unconfirmed'}>;
type AcquireResult = Readonly<{status:'not-acquired'}> |
  Readonly<{status:'owned';owner:Readonly<{release:()=>Promise<ReleaseResult>}>}>;
const NONE = Object.freeze({status:'not-acquired'} as const);
const RELEASED = Object.freeze({status:'released'} as const);
const UNCONFIRMED = Object.freeze({status:'unconfirmed'} as const);
const ownerEntry = fileURLToPath(new URL('./windows-owner-process.ts', import.meta.url));

/** Unregistered candidate adapter. No shell, HTTP route, or approval authority in B1. */
type BindPty=(handle:TerminalSessionHandle,context:WorkerContext,send:(frame:PtyFrame)=>boolean)=>OwnerPtyPort;
export function createWindowsOwnerAdapter(raw: unknown,bindPty?:BindPty,
  support:LaunchSupportVerdict=currentWindowsLaunchSupport(),launcherEntry:string=TERMINAL_NATIVE_LAUNCHER_ENTRY) {
  const options = decodeOwnerOptions(raw);
  if (!options || Boolean(options.pty)!==Boolean(bindPty)) throw Error('Invalid native owner configuration');
  if (typeof launcherEntry !== 'string' || launcherEntry.length === 0 || launcherEntry.length > 32767 ||
      !isAbsolute(launcherEntry) || launcherEntry.includes('\0')) {
    throw Error('Invalid native owner launcher entry');
  }
  // The same trusted launcher module is used for the outer Host->owner boundary
  // and, inside the owner process, for the inner owner->worker Job boundary.
  const config: OwnerConfig = Object.freeze({...options, nativeLauncherEntry: launcherEntry});
  return (handle: TerminalSessionHandle, context: WorkerContext): Promise<AcquireResult> => {
    if (context.signal.aborted || !support.supported) return Promise.resolve(NONE);
    const identity = decodeOwnerHandle(handle);
    if (!identity) return Promise.reject(Error('Invalid native owner identity'));
    return acquireOwner(config, identity, context, handle, bindPty, support, launcherEntry);
  };
}
function acquireOwner(config: OwnerConfig, identity: TerminalSessionHandle, context: WorkerContext,
  original: TerminalSessionHandle, bindPty: BindPty|undefined, support: LaunchSupportVerdict,
  launcherEntry: string): Promise<AcquireResult> {
  if (!support.supported) return Promise.resolve(NONE);
  // The outer owner is created suspended inside the native outer Job, verified by
  // its retained original HANDLE, then resumed. Host and owner exchange only the
  // authenticated private pipe; the owner runs the same creation-time native
  // boundary for its inner worker Job.
  let ready = false, closing = false, proof = false, invalid = false, finished = false, acquiredSettled = false;
  let initSent = false, ownerExited = false;
  let startupTimer: NodeJS.Timeout | undefined, cleanupTimer: NodeJS.Timeout | undefined;
  let exitPollTimer: NodeJS.Timeout | undefined;
  let job: TerminalNativeJob | undefined, lease: TerminalNativeProcess | undefined;
  let server: ChannelServer | undefined, channel: TerminalChannel | undefined;
  let jobClosed = false, jobCloseSucceeded = false, serverClosed = false, channelClosed = false, leaseClosed = false;
  let pty: OwnerPtyPort | undefined;
  let resolveAcquire!: (value: AcquireResult) => void, rejectAcquire!: (error: Error) => void;
  let resolveRelease!: (value: ReleaseResult) => void;
  const acquisition = new Promise<AcquireResult>((resolve,reject)=>{resolveAcquire=resolve;rejectAcquire=reject;});
  const releaseResult = new Promise<ReleaseResult>(resolve=>{resolveRelease=resolve;});
  const owner = Object.freeze({release:()=>{requestClose();return releaseResult;}});
  const startupDeadline = Date.now() + config.startupMs;

  function notice(kind: 'exited'|'fault'): void {
    context.notify(ownerMessage(identity,kind));
  }
  function closeJob(): boolean {
    if (!job) return true;
    if (jobClosed) return jobCloseSucceeded;
    jobClosed = true;
    try { job.close(); jobCloseSucceeded = true; return true; }
    catch { jobCloseSucceeded = false; return false; }
  }
  function closeServer(): void {
    if (serverClosed) return;
    serverClosed = true;
    try { server?.close(); } catch { /* already closed */ }
  }
  function closeChannel(): void {
    if (channelClosed) return;
    channelClosed = true;
    try { channel?.close(); } catch { /* already closed */ }
  }
  function closeLease(): void {
    if (leaseClosed || !lease) return;
    leaseClosed = true;
    try { lease.close(); } catch { /* uncertainty already recorded */ }
  }
  function finish(ok: boolean): void {
    if (finished) return;
    finished = true;
    pty?.stop(); pty = undefined;
    clearTimeout(startupTimer); clearTimeout(cleanupTimer); clearTimeout(exitPollTimer);
    context.signal.removeEventListener('abort',requestClose);
    if (!jobClosed) closeJob();
    closeChannel(); closeServer(); closeLease();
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
    // Kill only through the retained original process HANDLE / outer Job; death is NOT a cleanup proof.
    if (lease && !ownerExited) { try { lease.terminate(1); } catch { /* uncertainty remains */ } }
    closeJob();
    finish(false);
  }
  function requestClose(): void {
    if (closing || finished) return;
    closing = true;
    pty?.stop();
    clearTimeout(startupTimer);
    cleanupTimer = setTimeout(watchdog,config.cleanupMs);
    if (!initSent) {
      // Pending attach stays observed; do not send an inner close to an inert owner.
      // If the native owner already exists, closing the outer Job is the only stop path.
      if (lease && !ownerExited) { if (!closeJob()) invalid = true; }
    } else if (channel && !ownerExited) {
      if (!sendMessage(ownerMessage(identity,'close'))) { if (!proof) invalid = true; }
    }
  }
  function protocolFault(): void {
    invalid = true;
    notice('fault');
    requestClose();
  }
  function sendMessage(message: unknown): boolean {
    if (!channel || channelClosed || finished) return false;
    try { return channel.send(message) === true; }
    catch { return false; }
  }
  function sendPty(frame:PtyFrame):boolean {
    if(!ready||closing||finished||context.signal.aborted||!channel||!toWorker(frame))return false;
    try {
      const ok=sendMessage(ptyEnvelope(identity,frame));
      if(!ok)protocolFault();
      return ok;
    } catch {protocolFault();return false;}
  }
  function cancelBeforeLaunch(): void {
    if (finished) return;
    closeServer(); closeJob();
    finish(!invalid);
  }
  function onChannelMessage(raw: unknown): void {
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
      let member = false;
      try { member = !!lease && !!job && !jobClosed && lease.inJob(job) === true; } catch { member = false; }
      if (exitObservedOrInvalid() || !member) { protocolFault(); return; }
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
      proof = true; // must still observe successful owner exit and outer Job emptiness
    } else protocolFault();
  }
  function exitObservedOrInvalid(): boolean {
    return ownerExited || invalid || finished || jobClosed;
  }
  function onChannelFault(reason: ChannelFault): void {
    if (finished) return;
    if (reason === 'protocol-fault') { protocolFault(); return; }
    if (!proof && (initSent || !closing)) { invalid = true; notice('fault'); requestClose(); }
  }
  function startExitPolling(): void {
    if (exitPollTimer || ownerExited || finished) return;
    exitPollTimer = setTimeout(pollExit, 20);
  }
  function pollExit(): void {
    exitPollTimer = undefined;
    if (finished || ownerExited || !lease) return;
    let result: Readonly<{exited:boolean; exitCode:number|null}>;
    try { result = lease.waitExit(0); }
    catch { invalid = true; notice('fault'); closeJob(); finish(false); return; }
    if (result.exited) { void onOwnerExit(result.exitCode); return; }
    exitPollTimer = setTimeout(pollExit, 20);
  }
  async function onOwnerExit(code: number|null): Promise<void> {
    ownerExited = true;
    clearTimeout(exitPollTimer); exitPollTimer = undefined;
    if (finished) return;
    // Inert cancellation has no inner resources; all other paths need both the
    // inner release proof and successful exit in addition to outer cleanliness.
    const innerOk = initSent ? proof && code === 0 : closing;
    if (!innerOk) { invalid = true; notice('fault'); requestClose(); }
    let outerOk = false;
    if (jobClosed) {
      outerOk = jobCloseSucceeded;
    } else if (job) {
      try {
        for (let i = 0; i < 50; i++) {
          if (job.activeCount() === 0) { outerOk = true; break; }
          await delay(20);
          if (finished) return;
        }
      } catch { outerOk = false; }
      if (!outerOk) invalid = true;
      if (!closeJob()) outerOk = false;
    }
    closeChannel(); closeServer();
    finish(innerOk && outerOk && !invalid && jobCloseSucceeded);
  }
  async function startOwner(): Promise<void> {
    const launcher = loadTerminalNativeLauncher(launcherEntry);
    if (!launcher) { invalid = true; finish(false); return; }
    try { job = launcher.createJob(); }
    catch { job = undefined; invalid = true; finish(false); return; }
    const spec = createTerminalChannelSpec();
    try { server = await openChannelServer({path:spec.pipe, token:spec.token}); }
    catch { server = undefined; invalid = true; finish(false); return; }
    if (closing || finished) { cancelBeforeLaunch(); return; }
    let environment: Record<string,string>;
    try {
      environment = {
        ...(ownerEnvironment(config.pty) as Record<string,string>),
        [TERMINAL_CHANNEL_ENV]: encodeChannelEnvironment(spec)
      };
    } catch { invalid = true; closeServer(); closeJob(); finish(false); return; }
    try {
      lease = launcher.launch({
        application: process.execPath,
        args: ['--experimental-strip-types', ownerEntry],
        cwd: process.cwd(),
        environment,
        jobs: [job]
      });
    } catch { lease = undefined; invalid = true; closeJob(); closeServer(); finish(false); return; }
    let member = false;
    try { member = lease.inJob(job) === true; } catch { member = false; }
    if (!member) {
      try { lease.terminate(1); } catch { /* retain uncertainty */ }
      invalid = true; closeJob(); closeServer(); finish(false); return;
    }
    try {
      if (lease.resume() !== true) throw Error('Native resume refused');
    } catch {
      try { lease.terminate(1); } catch { /* retain uncertainty */ }
      invalid = true; closeJob(); closeServer(); finish(false); return;
    }
    startExitPolling();
    if (closing || finished) { if (!jobClosed) closeJob(); return; }
    let accepted: TerminalChannel;
    try { accepted = await server.accept(Math.max(1, startupDeadline - Date.now())); }
    catch {
      if (closing || finished) return;
      try { if (lease && !ownerExited) lease.terminate(1); } catch { /* retain uncertainty */ }
      invalid = true; closeJob(); closeServer(); finish(false); return;
    }
    if (finished || channelClosed) { try { accepted.close(); } catch { /* closed */ } return; }
    channel = accepted;
    accepted.onMessage(onChannelMessage);
    accepted.onFault(onChannelFault);
    if (closing || invalid || ownerExited || context.signal.aborted) {
      if (!closing && !finished) requestClose();
      if (!jobClosed) closeJob();
      return;
    }
    pty = bindPty?.(original, context, sendPty);
    if (closing || invalid || ownerExited || context.signal.aborted) {
      pty?.stop();
      if (!closing && !finished) requestClose();
      if (!jobClosed) closeJob();
      return;
    }
    initSent = true;
    if (!sendMessage({kind:'init', identity, config})) protocolFault();
  }
  startupTimer = setTimeout(()=>{notice('fault');requestClose();},config.startupMs);
  context.signal.addEventListener('abort',requestClose,{once:true});
  if (context.signal.aborted) requestClose();
  void startOwner();
  return acquisition;
}
