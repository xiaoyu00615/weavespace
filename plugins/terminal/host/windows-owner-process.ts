import {setTimeout as delay} from 'node:timers/promises';
import {exactData} from '../../../packages/contracts/terminal.ts';
import {connectChannel, openChannelServer,
  type ChannelServer, type TerminalChannel} from '../../../packages/terminal-channel/index.ts';
import {
  createTerminalChannelSpec, decodeChannelEnvironment, decodeOwnerConfig, decodeOwnerHandle,
  ownerMessage, readOwnerMessage, TERMINAL_CHANNEL_ENV, workerEnvironment,
  type OwnerConfig, type OwnerKind
} from './windows-owner-protocol.ts';
import type {TerminalSessionHandle} from './session-registry.ts';
import {ptyEnvelope, readPtyEnvelope, toWorker} from './pty-wire.ts';
import {currentWindowsLaunchSupport} from './windows-launch-support.ts';
import {loadTerminalNativeLauncher,
  type TerminalNativeJob, type TerminalNativeProcess} from './windows-native-launcher.ts';

let identity: TerminalSessionHandle | undefined, config: OwnerConfig | undefined;
let hostChannel: TerminalChannel | undefined;
let job: TerminalNativeJob | undefined, lease: TerminalNativeProcess | undefined;
let workerServer: ChannelServer | undefined, workerChannel: TerminalChannel | undefined;
let closing = false, ready = false, shellVerified = false;
let workerExited = false, workerExitCode: number | null = null;
let jobClosed = false, jobCloseSucceeded = false, leaseClosed = false;
let serverClosed = false, workerChannelClosed = false;
let exitPollTimer: NodeJS.Timeout | undefined;
let startupDeadline = 0;

function sendHostMessage(message: unknown): boolean {
  if (!hostChannel) return false;
  try { return hostChannel.send(message) === true; }
  catch { return false; }
}
function sendHost(kind: OwnerKind): Promise<void> {
  return new Promise((resolve, reject) => {
    if (!identity || !hostChannel || !sendHostMessage(ownerMessage(identity, kind))) {
      reject(Error('Private owner channel closed')); return;
    }
    resolve();
  });
}
function notify(kind: 'exited' | 'fault'): void { void sendHost(kind).catch(() => {}); }
function sendWorker(message: unknown): boolean {
  if (!workerChannel || workerChannelClosed || closing) return false;
  try { return workerChannel.send(message) === true; }
  catch { return false; }
}
function closeJob(): boolean {
  if (!job) return true;
  if (jobClosed) return jobCloseSucceeded;
  jobClosed = true;
  try { job.close(); jobCloseSucceeded = true; return true; }
  catch { jobCloseSucceeded = false; return false; }
}
function closeWorkerChannel(): void {
  if (workerChannelClosed || !workerChannel) return;
  workerChannelClosed = true;
  try { workerChannel.close(); } catch { /* already closed */ }
}
function closeServer(): void {
  if (serverClosed || !workerServer) return;
  serverClosed = true;
  try { workerServer.close(); } catch { /* already closed */ }
}
function closeLease(): void {
  if (leaseClosed || !lease) return;
  leaseClosed = true;
  try { lease.close(); } catch { /* uncertainty already recorded */ }
}
function observeExit(): boolean {
  if (workerExited) return true;
  if (!lease) return false;
  try {
    const result = lease.waitExit(0);
    if (result.exited) { workerExited = true; workerExitCode = result.exitCode; return true; }
    return false;
  } catch { return false; }
}
function startExitPolling(): void {
  if (exitPollTimer || workerExited || closing) return;
  exitPollTimer = setTimeout(pollExit, 20);
}
function pollExit(): void {
  exitPollTimer = undefined;
  if (closing || workerExited || !lease) return;
  const exited = observeExit();
  if (workerExited) {
    if (!closing) stop(ready && workerExitCode === 0 ? 'exited' : 'fault');
    return;
  }
  if (!exited) exitPollTimer = setTimeout(pollExit, 20);
}
async function cleanup(): Promise<void> {
  const end = Date.now() + (config?.cleanupMs ?? 5000);
  let proved = true;
  clearTimeout(exitPollTimer); exitPollTimer = undefined;
  try {
    // Terminate every process in this owner's own inner Job through the retained
    // Job HANDLE, then observe the worker's original process HANDLE exit and prove
    // the inner Job has no active members before closing it exactly once.
    if (job && !jobClosed) job.terminate(1);
    if (lease && !workerExited) {
      while (Date.now() < end) {
        if (observeExit()) break;
        await delay(20);
      }
      if (!workerExited) throw Error('Worker exit unconfirmed');
    }
    if (job) {
      while (!jobClosed && job.activeCount() !== 0) {
        if (Date.now() >= end) throw Error('Owned inner Job not empty');
        await delay(20);
      }
      if (!jobClosed && !closeJob()) throw Error('Job close unconfirmed');
    }
  } catch {
    proved = false;
    try { closeJob(); } catch { /* no retry; OS closes remaining handles */ }
    if (lease && !workerExited) { try { lease.terminate(1); } catch { /* uncertainty remains */ } }
  }
  closeWorkerChannel(); closeServer(); closeLease();
  // The Host requires both this report (actually flushed to the private pipe)
  // and a successful owner process exit.
  if (proved) {
    try { await sendHost('released'); await hostChannel?.flush(2000); }
    catch { proved = false; }
  }
  process.exit(proved ? 0 : 1);
}
function stop(kind?: 'exited' | 'fault'): void {
  if (closing) return;
  closing = true;
  if (kind) notify(kind);
  void cleanup().catch(() => process.exit(1));
}
async function start(): Promise<void> {
  if (!config || !identity || closing || !hostChannel) { stop('fault'); return; }
  if (!currentWindowsLaunchSupport().supported) { stop('fault'); return; }
  const launcher = loadTerminalNativeLauncher(config.nativeLauncherEntry);
  if (!launcher) { stop('fault'); return; }
  try { job = launcher.createJob(); }
  catch { job = undefined; stop('fault'); return; }
  startupDeadline = Date.now() + config.startupMs;
  const spec = createTerminalChannelSpec();
  try { workerServer = await openChannelServer({path: spec.pipe, token: spec.token}); }
  catch { workerServer = undefined; stop('fault'); return; }
  if (closing) {
    if (!serverClosed && workerServer) { serverClosed = true; try { workerServer.close(); } catch { /* closed */ } }
    return;
  }
  let environment: Readonly<Record<string, string>>;
  try { environment = workerEnvironment(Boolean(config.pty), spec); }
  catch { stop('fault'); return; }
  try {
    lease = launcher.launch({
      application: process.execPath,
      args: ['--experimental-strip-types', config.workerEntry, ...config.workerArgs],
      cwd: process.cwd(),
      environment,
      jobs: [job]
    });
  } catch { lease = undefined; stop('fault'); return; }
  let member = false;
  try { member = lease.inJob(job) === true; } catch { member = false; }
  if (!member) {
    try { lease.terminate(1); } catch { /* retain uncertainty */ }
    stop('fault'); return;
  }
  try {
    if (lease.resume() !== true) throw Error('Native resume refused');
  } catch {
    try { lease.terminate(1); } catch { /* retain uncertainty */ }
    stop('fault'); return;
  }
  startExitPolling();
  if (closing) return;
  let accepted: TerminalChannel;
  try { accepted = await workerServer.accept(Math.max(1, startupDeadline - Date.now())); }
  catch { if (!closing) stop('fault'); return; }
  if (closing || workerExited) {
    try { accepted.close(); } catch { /* closed */ }
    if (!closing) stop('fault');
    return;
  }
  workerChannel = accepted;
  accepted.onMessage(dispatchWorker);
  // A natural exit closes the pipe too; let the retained-HANDLE exit observation
  // classify it (100ms grace) instead of misreporting it as a protocol fault.
  accepted.onFault(() => {
    if (closing) return;
    setTimeout(() => {
      if (closing) return;
      if (observeExit()) {
        stop(ready && workerExitCode === 0 ? 'exited' : 'fault');
        return;
      }
      stop('fault');
    }, 100);
  });
  if (!sendWorker(config.pty ? {kind: 'go', identity} : {kind: 'go'})) { stop('fault'); return; }
}
function dispatchWorker(raw: unknown): void {
  if (closing) return;
  try {
    if (workerExited) { stop('fault'); return; }
    if (config?.pty && !shellVerified && !ready) {
      const shell = exactData(raw, ['kind', 'pid']);
      if (shell?.kind === 'shell' && typeof shell.pid === 'number' &&
          Number.isSafeInteger(shell.pid) && shell.pid > 0 && shell.pid !== process.pid) {
        // The shell is created by the bound worker inside this inner Job and
        // inherits it; its reported PID is only a handshake observation, never
        // used to open, bind or terminate anything.
        shellVerified = true;
        if (!sendWorker({kind: 'admit'})) stop('fault');
        return;
      }
      stop('fault'); return;
    }
    if (ready) {
      const frame = config?.pty ? readPtyEnvelope(raw, identity!) : null;
      if (!frame || toWorker(frame) || !hostChannel || !sendHostMessage(ptyEnvelope(identity!, frame))) {
        stop('fault'); return;
      }
      return;
    }
    const message = exactData(raw, ['kind']);
    if (message?.kind !== 'ready' || (config?.pty && !shellVerified)) { stop('fault'); return; }
    ready = true;
    if (!sendHostMessage(ownerMessage(identity!, 'ready'))) { stop('fault'); return; }
  } catch { stop('fault'); }
}
function dispatch(raw: unknown): void {
  if (closing) return;
  if (!identity) {
    const message = exactData(raw, ['kind', 'identity', 'config']);
    identity = decodeOwnerHandle(message?.identity) ?? undefined;
    config = decodeOwnerConfig(message?.config) ?? undefined;
    if (message?.kind !== 'init' || !identity || !config) { stop('fault'); return; }
    void start();
    return;
  }
  if (readOwnerMessage(raw, identity) === 'close') { stop(); return; }
  const frame = config?.pty ? readPtyEnvelope(raw, identity) : null;
  if (!frame || !ready || !toWorker(frame) || !workerChannel) { stop('fault'); return; }
  if (!sendWorker(ptyEnvelope(identity, frame))) stop('fault');
}
async function boot(): Promise<void> {
  try {
    const spec = decodeChannelEnvironment(process.env[TERMINAL_CHANNEL_ENV]);
    if (!spec) process.exit(1);
    let opened: TerminalChannel;
    try { opened = await connectChannel({path: spec.pipe, token: spec.token}); }
    catch { process.exit(1); }
    if (hostChannel) { try { opened.close(); } catch { /* closed */ } process.exit(1); }
    hostChannel = opened;
    opened.onMessage(dispatch);
    opened.onFault(() => { if (!closing) stop('fault'); });
  } catch {
    process.exit(1);
  }
}
void boot();
