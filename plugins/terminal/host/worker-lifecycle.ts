import {exactData} from '../../../packages/contracts/terminal.ts';
import type {TerminalSessionHandle} from './session-registry.ts';
import type {TerminalSessionPhase} from './session-state.ts';

export type ScheduleDeadline = (callback: () => void) => unknown;
export type WorkerContext = Readonly<{signal: AbortSignal; notify: (raw: unknown) => boolean}>;
export type WorkerLifecycle = Readonly<{
  context: WorkerContext;
  armStartup: (schedule: ScheduleDeadline | undefined, onExpiry: () => void) => void;
  finishStartup: () => void;
  stop: () => void;
}>;

/** Private, single-acquisition notification and cancellation port. Not IPC authentication. */
export function createWorkerLifecycle(
  handle: TerminalSessionHandle,
  phase: () => TerminalSessionPhase | undefined,
  onStop: (kind: 'exited' | 'fault') => void,
): WorkerLifecycle {
  const controller = new AbortController();
  const seen = new Set<'exited' | 'fault'>();
  let startupActive = false;
  let cancelStartup: (() => unknown) | undefined;

  function cancelSafely(cancel: (() => unknown) | undefined): void {
    try {cancel?.();} catch {/* late callback cannot reactivate this deadline */}
  }
  function finishStartup(): void {
    startupActive = false;
    const cancel = cancelStartup;
    cancelStartup = undefined;
    cancelSafely(cancel);
  }
  function armStartup(schedule: ScheduleDeadline | undefined, onExpiry: () => void): void {
    if (!schedule) return; // legacy mock port only; native assembly must supply one
    startupActive = true;
    const expire = () => {
      if (!startupActive) return;
      startupActive = false;
      try {onExpiry();} finally {finishStartup();}
    };
    try {
      const cancel = schedule(expire);
      if (typeof cancel !== 'function') {expire(); return;}
      if (startupActive) cancelStartup = cancel as () => unknown;
      else cancelSafely(cancel as () => unknown);
    } catch {expire();}
  }
  function stop(): void {
    finishStartup();
    if (!controller.signal.aborted) controller.abort();
  }
  function notify(raw: unknown): boolean {
    const value = exactData(raw, ['sessionId', 'generation', 'kind']);
    if (!value || value.sessionId !== handle.sessionId || value.generation !== handle.generation ||
        (value.kind !== 'exited' && value.kind !== 'fault') || seen.has(value.kind)) return false;
    const now = phase();
    if (now !== 'starting' && now !== 'running' && now !== 'closing') return false;
    // Claim before invoking a callback that could reenter this notification.
    seen.add(value.kind);
    if (value.kind === 'fault' || now === 'starting') onStop('fault');
    else if (now === 'running') onStop('exited');
    // Exited during closing is informational, never resource proof.
    return true;
  }
  return Object.freeze({context: Object.freeze({signal: controller.signal, notify}), armStartup, finishStartup, stop});
}
