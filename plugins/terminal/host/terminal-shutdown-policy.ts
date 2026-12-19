import {exactData} from '../../../packages/contracts/terminal.ts';

type Outcome = Readonly<{status: 'released' | 'unconfirmed'}>;
type State = 'ready' | 'closing' | 'released' | 'unconfirmed';
type Diagnostic =
  | Readonly<{status: 'ready'; restartRequired: false}>
  | Readonly<{status: 'closing'; restartRequired: false}>
  | Readonly<{status: 'released'; restartRequired: false}>
  | Readonly<{status: 'unconfirmed'; restartRequired: true; code: 'terminal-cleanup-unconfirmed'}>;
type Action = () => unknown;

const RELEASED: Outcome = Object.freeze({status: 'released'});
const UNCONFIRMED: Outcome = Object.freeze({status: 'unconfirmed'});
const DIAGNOSTICS: Readonly<Record<State, Diagnostic>> = Object.freeze({
  ready: Object.freeze({status: 'ready', restartRequired: false}),
  closing: Object.freeze({status: 'closing', restartRequired: false}),
  released: Object.freeze({status: 'released', restartRequired: false}),
  unconfirmed: Object.freeze({
    status: 'unconfirmed', restartRequired: true, code: 'terminal-cleanup-unconfirmed'
  })
});

/**
 * Trusted Host shutdown policy for the terminal feature. Inert composition
 * only: no process exit, no renderer route, no unrelated service shutdown.
 * `shutdown` must be the existing terminal lifecycle shutdown, which seals
 * admission synchronously; this policy adds the Host bound, the sticky verdict
 * and a fixed diagnostic (never terminal data, paths or credentials).
 */
export function createTerminalShutdownPolicy(raw: unknown) {
  const o = exactData(raw, ['shutdown', 'shutdownMs', 'scheduleDeadline']);
  if (!o || typeof o.shutdown !== 'function' || typeof o.scheduleDeadline !== 'function' ||
      typeof o.shutdownMs !== 'number' || !Number.isSafeInteger(o.shutdownMs) ||
      o.shutdownMs < 1 || o.shutdownMs > 120000)
    throw Error('Invalid terminal shutdown policy options');
  const shutdownOwner = o.shutdown as Action;
  const schedule = o.scheduleDeadline as (ms: number, fire: () => void) => unknown;
  const shutdownMs = o.shutdownMs;
  let state: State = 'ready';
  let shutdownJob: Promise<Outcome> | undefined;

  function status(): State { return state; }
  function diagnostic(): Diagnostic { return DIAGNOSTICS[state]; }

  function shutdown(): Promise<Outcome> {
    if (shutdownJob) return shutdownJob;
    // Synchronous admission seal: nothing may observe an open policy once
    // Host shutdown has started, before the owner or any callback runs.
    state = 'closing';
    let done!: (value: Outcome) => void;
    const job = new Promise<Outcome>(resolve => { done = resolve; });
    shutdownJob = job;
    let finished = false, cancel: Action | undefined;
    function finish(released: boolean): void {
      if (finished) return;
      finished = true;
      const stop = cancel;
      cancel = undefined;
      try { stop?.(); } catch {/* a failed cancel cannot reopen or upgrade the verdict */}
      state = released ? 'released' : 'unconfirmed';
      done(released ? RELEASED : UNCONFIRMED);
    }
    let result: unknown;
    try {
      // The existing lifecycle seals gate, clients and confirmation synchronously.
      result = shutdownOwner();
    } catch {
      finish(false);
      return job;
    }
    // Arm the Host bound after the owner has begun closing. A broken or
    // synchronously firing scheduler fails the verdict closed, never blocks it.
    let registering = true, early = false;
    try {
      const register = schedule(shutdownMs, () => {
        if (registering) { early = true; return; }
        finish(false);
      });
      registering = false;
      if (typeof register !== 'function') { finish(false); return job; }
      cancel = register as Action;
      if (early) { finish(false); return job; }
    } catch {
      registering = false;
      finish(false);
      return job;
    }
    // Only the exact trusted released proof can report released; a late proof
    // after the bound never upgrades a logged unconfirmed verdict.
    void Promise.resolve(result).then(value => {
      const proof = exactData(value, ['status']);
      finish(proof?.status === 'released');
    }, () => { finish(false); });
    return job;
  }

  /** Adapter to the existing generic LocalHostExtension close contract. */
  async function close(): Promise<void> {
    if ((await shutdown()).status !== 'released') throw Error('Terminal cleanup incomplete');
  }

  return Object.freeze({status, diagnostic, shutdown, close});
}
