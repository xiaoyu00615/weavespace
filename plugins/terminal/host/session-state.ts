import {exactData} from '../../../packages/contracts/terminal.ts';

export type TerminalSessionPhase =
  'pendingApproval' | 'starting' | 'running' | 'closing' | 'closed' | 'failed';
export type TerminalSessionState = Readonly<{
  generation: number;
  phase: TerminalSessionPhase;
  faulted: boolean;
}>;
export type TerminalSessionEventKind =
  'approvalAccepted' | 'workerReady' | 'closeRequested' | 'faultObserved' | 'cleanupConfirmed';
export type TerminalSessionEvent = Readonly<{kind: TerminalSessionEventKind; generation: number}>;

function validGeneration(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function snapshot(generation: number, phase: TerminalSessionPhase, faulted: boolean): TerminalSessionState {
  return Object.freeze({generation, phase, faulted});
}

export function createSessionState(generation: unknown): TerminalSessionState | null {
  return validGeneration(generation) ? snapshot(generation, 'pendingApproval', false) : null;
}

/**
 * Pure internal transition, not an authorization or resource ownership check.
 * The caller must own the current session and generation. In particular,
 * cleanupConfirmed may only be emitted after actual owner-verified cleanup.
 * No external event, process exit, timeout or approval payload is proof.
 */
export function transitionSession(rawState: unknown, rawEvent: unknown): TerminalSessionState | null {
  const state = exactData(rawState, ['generation', 'phase', 'faulted']);
  const event = exactData(rawEvent, ['kind', 'generation']);
  if (!state || !event || !validGeneration(state.generation) ||
      event.generation !== state.generation || typeof state.faulted !== 'boolean') return null;
  const {generation, phase, faulted} = state;
  if (phase !== 'pendingApproval' && phase !== 'starting' && phase !== 'running' && phase !== 'closing') return null;
  if (faulted && phase !== 'closing') return null;

  switch (event.kind) {
    case 'approvalAccepted':
      return phase === 'pendingApproval' ? snapshot(generation, 'starting', false) : null;
    case 'workerReady':
      return phase === 'starting' ? snapshot(generation, 'running', false) : null;
    case 'closeRequested':
      return snapshot(generation, 'closing', faulted);
    case 'faultObserved':
      return snapshot(generation, 'closing', true);
    case 'cleanupConfirmed':
      return phase === 'closing' ? snapshot(generation, faulted ? 'failed' : 'closed', faulted) : null;
    default:
      return null;
  }
}
