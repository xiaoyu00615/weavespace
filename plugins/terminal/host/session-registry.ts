import {randomUUID} from 'node:crypto';
import {
  decodeTerminalCreateIntent, exactData, opaqueId,
  type TerminalActivitySnapshot, type TerminalCreateIntent,
} from '../../../packages/contracts/terminal.ts';
import {createSessionState, transitionSession, type TerminalSessionState} from './session-state.ts';

/** Absolute memory guard, not a product default or a process concurrency policy. */
export const MAX_SESSION_LEDGER_RECORDS = 4096;
const MAX_BINDING_LENGTH = 256;
export type TerminalSessionSnapshot = Readonly<TerminalCreateIntent & TerminalSessionState & {sessionId: string}>;
/** Object identity is meaningful only inside the owning ledger. Never serialize this handle. */
export type TerminalSessionHandle = Readonly<{sessionId: string; generation: number}>;
export type TerminalReservation =
  | Readonly<{status: 'reserved'; session: TerminalSessionSnapshot; handle: TerminalSessionHandle}>
  | Readonly<{status: 'replayed'; session: TerminalSessionSnapshot}>
  | Readonly<{status: 'conflict' | 'invalid' | 'capacity' | 'sealed'}>;

interface Entry {
  readonly clientKey: string;
  readonly rootIdentity: string;
  readonly intent: TerminalCreateIntent;
  readonly handle: TerminalSessionHandle;
  state: TerminalSessionState;
}
function validLimit(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= MAX_SESSION_LEDGER_RECORDS;
}
function snapshot(entry: Entry): TerminalSessionSnapshot {
  return Object.freeze({...entry.intent, ...entry.state, sessionId: entry.handle.sessionId});
}
function live(state: TerminalSessionState): boolean {
  return state.phase !== 'closed' && state.phase !== 'failed';
}

/**
 * In-memory, Host-internal ledger only. No process, grant, persistent session,
 * HTTP route or renderer capability. Caller supplies already resolved bindings.
 * Keep original owner handles private; future resource owner must verify actual
 * cleanup before calling confirmCleanup. Never treat reservation as permission.
 */
export function createSessionRegistry(rawOptions: unknown) {
  const options = exactData(rawOptions, ['maxActive', 'maxRecords']);
  if (!options || !validLimit(options.maxActive) || !validLimit(options.maxRecords) ||
      options.maxActive > options.maxRecords) throw new Error('Invalid terminal ledger limits');
  const {maxActive, maxRecords} = options;
  const entries = new Map<string, Entry>();
  const operations = new Map<string, Entry>();
  const handles = new Map<object, Entry>();
  let sealed = false;

  function activity(): TerminalActivitySnapshot {
    const counts = {pendingApprovals: 0, starting: 0, running: 0, closing: 0};
    for (const entry of entries.values()) {
      switch (entry.state.phase) {
        case 'pendingApproval': counts.pendingApprovals++; break;
        case 'starting': counts.starting++; break;
        case 'running': counts.running++; break;
        case 'closing': counts.closing++; break;
      }
    }
    return Object.freeze({state: 'known', ...counts});
  }
  function reserve(clientKey: unknown, rootIdentity: unknown, rawIntent: unknown): TerminalReservation {
    if (sealed) return Object.freeze({status: 'sealed'});
    const intent = decodeTerminalCreateIntent(rawIntent);
    // Validation can inspect descriptors; check the seal again before committing.
    if (sealed) return Object.freeze({status: 'sealed'});
    if (!intent || !opaqueId(clientKey, MAX_BINDING_LENGTH) || !opaqueId(rootIdentity, MAX_BINDING_LENGTH)) {
      return Object.freeze({status: 'invalid'});
    }
    const key = JSON.stringify([clientKey, intent.operationId]);
    const existing = operations.get(key);
    if (existing) {
      if (existing.rootIdentity !== rootIdentity || existing.intent.projectId !== intent.projectId ||
          existing.intent.profileId !== intent.profileId) return Object.freeze({status: 'conflict'});
      return Object.freeze({status: 'replayed', session: snapshot(existing)});
    }
    const counts = activity();
    if (entries.size >= maxRecords ||
        counts.pendingApprovals + counts.starting + counts.running + counts.closing >= maxActive) {
      return Object.freeze({status: 'capacity'});
    }
    const sessionId = randomUUID();
    // Do not reuse any identity or consume a record if allocation fails.
    if (entries.has(sessionId)) throw new Error('Terminal session identity collision');
    const state = createSessionState(entries.size + 1);
    if (!state) throw new Error('Terminal session generation exhausted');
    const handle = Object.freeze({sessionId, generation: state.generation});
    const entry: Entry = {clientKey, rootIdentity, intent, handle, state};
    entries.set(sessionId, entry);
    operations.set(key, entry);
    handles.set(handle, entry);
    return Object.freeze({status: 'reserved', session: snapshot(entry), handle});
  }
  function read(clientKey: unknown, sessionId: unknown): TerminalSessionSnapshot | null {
    if (typeof clientKey !== 'string' || typeof sessionId !== 'string') return null;
    const entry = entries.get(sessionId);
    return entry && entry.clientKey === clientKey ? snapshot(entry) : null;
  }
  function owned(handle: unknown): Entry | undefined {
    return handle && typeof handle === 'object' ? handles.get(handle) : undefined;
  }
  function apply(entry: Entry, event: unknown): TerminalSessionSnapshot | null {
    const next = transitionSession(entry.state, event);
    if (!next) return null;
    entry.state = next;
    return snapshot(entry);
  }
  function advance(handle: unknown, rawEvent: unknown): TerminalSessionSnapshot | null {
    const entry = owned(handle);
    if (!entry) return null;
    const event = exactData(rawEvent, ['kind', 'generation']);
    if (!event || event.kind === 'cleanupConfirmed') return null;
    // Use the copied data, not a second read of the supplied object.
    return apply(entry, event);
  }
  /** Future trusted supervisor supplies cleanup evidence; this is only a ledger transition. */
  function confirmCleanup(handle: unknown): TerminalSessionSnapshot | null {
    const entry = owned(handle);
    return entry ? apply(entry, {kind: 'cleanupConfirmed', generation: entry.state.generation}) : null;
  }
  function seal(): void {
    if (sealed) return;
    sealed = true;
    for (const entry of entries.values()) {
      if (live(entry.state)) apply(entry, {kind: 'closeRequested', generation: entry.state.generation});
    }
  }
  return Object.freeze({reserve, read, activity, advance, confirmCleanup, seal});
}
