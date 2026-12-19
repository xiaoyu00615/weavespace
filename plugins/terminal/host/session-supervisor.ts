import {exactData} from '../../../packages/contracts/terminal.ts';
import {createSessionRegistry, type TerminalSessionHandle, type TerminalSessionSnapshot} from './session-registry.ts';
import type {TerminalSessionEventKind} from './session-state.ts';
import {createWorkerLifecycle, type WorkerLifecycle, type WorkerContext, type ScheduleDeadline} from './worker-lifecycle.ts';

type Outcome = Readonly<{status: 'released' | 'unconfirmed'}>;
type CloseOutcome = Outcome | Readonly<{status: 'unknown'}>;
type Acquire = (handle: TerminalSessionHandle, context: WorkerContext) => unknown;
const RELEASED: Outcome = Object.freeze({status: 'released'});
const UNCONFIRMED: Outcome = Object.freeze({status: 'unconfirmed'});
const UNKNOWN: CloseOutcome = Object.freeze({status: 'unknown'});

interface CloseJob {
  readonly promise: Promise<CloseOutcome>;
  readonly resolve: (result: CloseOutcome) => void;
  settled: boolean;
  cancel?: () => unknown;
}
interface Ownership {
  readonly handle: TerminalSessionHandle;
  readonly clientKey: string;
  acquisition: 'idle' | 'queued' | 'pending' | 'owned' | 'none' | 'uncertain';
  release?: () => unknown;
  releaseStarted: boolean;
  lifecycle?: WorkerLifecycle;
  closing?: CloseJob;
}
function closeJob(): CloseJob {
  let resolve!: (result: CloseOutcome) => void;
  const promise = new Promise<CloseOutcome>(done => {resolve = done;});
  return {promise, resolve, settled: false};
}
function cancelDeadline(job: CloseJob): void {
  const cancel = job.cancel;
  job.cancel = undefined;
  // A late callback is harmless after settlement, even if cancellation fails.
  try {cancel?.();} catch {/* trusted timer adapter failure; do not retry */}
}
function settle(job: CloseJob, result: CloseOutcome): void {
  if (job.settled) return;
  job.settled = true;
  cancelDeadline(job);
  job.resolve(result);
}

/** Inert internal supervisor. Injected ports are trusted; no actual approval or OS proof here. */
export function createSessionSupervisor(rawOptions: unknown) {
  const extended = exactData(rawOptions, ['limits', 'acquire', 'scheduleDeadline', 'scheduleStartupDeadline']);
  const options = extended ?? exactData(rawOptions, ['limits', 'acquire', 'scheduleDeadline']);
  if (!options || typeof options.acquire !== 'function' || typeof options.scheduleDeadline !== 'function' ||
      (extended && typeof extended.scheduleStartupDeadline !== 'function')) {
    throw new Error('Invalid terminal supervisor options');
  }
  const acquire = options.acquire as Acquire, scheduleDeadline = options.scheduleDeadline as ScheduleDeadline;
  const scheduleStartupDeadline = extended?.scheduleStartupDeadline as ScheduleDeadline | undefined;
  const ledger = createSessionRegistry(options.limits);
  const ownership = new Map<object, Ownership>();
  const seenOwners = new WeakSet<object>();
  let shutdownJob: Promise<Outcome> | undefined;

  function reserve(clientKey: unknown, rootIdentity: unknown, rawIntent: unknown) {
    const result = ledger.reserve(clientKey, rootIdentity, rawIntent);
    if (result.status === 'reserved') {
      ownership.set(result.handle, {handle: result.handle, clientKey: clientKey as string,
        acquisition: 'idle', releaseStarted: false});
    }
    return result;
  }
  function find(handle: unknown): Ownership | undefined {
    return handle && typeof handle === 'object' ? ownership.get(handle) : undefined;
  }
  function current(entry: Ownership): TerminalSessionSnapshot | null {
    return ledger.read(entry.clientKey, entry.handle.sessionId);
  }
  function advance(entry: Ownership, kind: TerminalSessionEventKind) {
    return ledger.advance(entry.handle, {kind, generation: entry.handle.generation});
  }
  function uncertain(entry: Ownership, job: CloseJob): void {
    advance(entry, 'faultObserved');
    settle(job, UNCONFIRMED);
  }
  function confirmed(entry: Ownership, job: CloseJob): void {
    if (ledger.confirmCleanup(entry.handle)) settle(job, RELEASED);
    else uncertain(entry, job);
  }
  function arm(entry: Ownership, job: CloseJob): void {
    if (job.settled || entry.acquisition === 'idle' || entry.acquisition === 'none' || entry.acquisition === 'uncertain') return;
    try {
      const cancel = scheduleDeadline(() => {if (!job.settled) uncertain(entry, job);});
      if (typeof cancel !== 'function') {uncertain(entry, job); return;}
      job.cancel = cancel as () => unknown;
      if (job.settled) cancelDeadline(job);
    } catch {uncertain(entry, job);}
  }
  async function releaseOwned(entry: Ownership, job: CloseJob): Promise<void> {
    try {
      const proof = exactData(await entry.release!(), ['status']);
      if (proof?.status === 'released') confirmed(entry, job);
      else uncertain(entry, job);
    } catch {uncertain(entry, job);}
    finally {entry.release = undefined;}
  }
  function drive(entry: Ownership, job: CloseJob): void {
    // A settled timeout is not a reason to stop observing late ownership.
    if (entry.acquisition === 'idle' || entry.acquisition === 'none') {
      if (current(entry)?.phase === 'closing') confirmed(entry, job);
    } else if (entry.acquisition === 'uncertain') uncertain(entry, job);
    else if (entry.acquisition === 'owned' && !entry.releaseStarted) {
      entry.releaseStarted = true;
      void releaseOwned(entry, job);
    }
  }
  function close(handle: unknown): Promise<CloseOutcome> {
    const entry = find(handle);
    if (!entry) return Promise.resolve(UNKNOWN);
    if (entry.closing) return entry.closing.promise;
    const job = closeJob();
    entry.closing = job; // publish before scheduler, release, or reentrant callbacks
    advance(entry, 'closeRequested');
    entry.lifecycle?.stop();
    void Promise.resolve().then(() => {arm(entry, job); drive(entry, job);});
    return job.promise;
  }
  function failAcquisition(entry: Ownership, knownEmpty: boolean): void {
    entry.acquisition = knownEmpty ? 'none' : 'uncertain';
    advance(entry, 'faultObserved');
    void close(entry.handle);
    drive(entry, entry.closing!);
  }
  async function start(handle: unknown, admission?:unknown): Promise<TerminalSessionSnapshot | null> {
    const entry = find(handle);
    if (!entry || entry.acquisition !== 'idle' || !advance(entry, 'approvalAccepted')) return null;
    entry.acquisition = 'queued';
    await Promise.resolve();
    if (current(entry)?.phase !== 'starting') {
      entry.acquisition = 'none';
      void close(entry.handle);
      drive(entry, entry.closing!);
      return current(entry);
    }
    const lifecycle = createWorkerLifecycle(entry.handle, () => current(entry)?.phase, kind => {
      if (kind === 'fault') advance(entry, 'faultObserved');
      void close(entry.handle);
    });
    entry.lifecycle = lifecycle;
    lifecycle.armStartup(scheduleStartupDeadline, () => {
      advance(entry, 'faultObserved');
      void close(entry.handle);
    });
    if (current(entry)?.phase !== 'starting') {
      entry.acquisition = 'none';
      void close(entry.handle);
      drive(entry, entry.closing!);
      return current(entry);
    }
    // Legacy internal callers may omit this predicate. The approval gate always
    // supplies it; no request/renderer receives this trusted supervisor port.
    let allowed=admission===undefined;
    if(typeof admission==='function'){
      try{allowed=admission()===true;}catch{allowed=false;}
    }
    if(current(entry)?.phase!=='starting'){
      entry.acquisition='none';
      void close(entry.handle);drive(entry,entry.closing!);
      return current(entry);
    }
    if(!allowed){
      lifecycle.finishStartup();failAcquisition(entry,true);
      return current(entry);
    }
    entry.acquisition = 'pending'; // established before invoking acquire
    try {
      const result = await acquire(entry.handle, lifecycle.context);
      lifecycle.finishStartup();
      const empty = exactData(result, ['status']);
      if (empty?.status === 'not-acquired') failAcquisition(entry, true);
      else {
        const acquired = exactData(result, ['status', 'owner']);
        const owner = acquired?.owner;
        const port = exactData(owner, ['release']);
        if (acquired?.status !== 'owned' || !owner || typeof owner !== 'object' ||
            typeof port?.release !== 'function' || seenOwners.has(owner)) failAcquisition(entry, false);
        else {
          seenOwners.add(owner);
          const release = port.release as () => unknown;
          entry.release = () => release.call(owner);
          entry.acquisition = 'owned';
          if (!advance(entry, 'workerReady')) {
            void close(entry.handle);
            drive(entry, entry.closing!);
          }
        }
      }
    } catch {lifecycle.finishStartup(); failAcquisition(entry, false);}
    return current(entry);
  }
  function shutdown(): Promise<Outcome> {
    if (shutdownJob) return shutdownJob;
    ledger.seal();
    // Publish shared shutdown before abort callbacks can reenter it.
    const jobs: Promise<CloseOutcome>[] = [];
    shutdownJob = Promise.resolve().then(async () => {
      const results = await Promise.all(jobs);
      return results.every(result => result.status === 'released') ? RELEASED : UNCONFIRMED;
    });
    for (const entry of ownership.values()) jobs.push(close(entry.handle));
    return shutdownJob;
  }
  return Object.freeze({reserve, read: ledger.read, activity: ledger.activity, start, close, shutdown});
}
