/**
 * V0.2-04E-B2 · Read-only seed result and in-memory claim intents.
 *
 * This adapter turns the B1 evidence planner into the SeedResult shape expected
 * by a later runtime caller. It does not persist claims or mutate any storage.
 */
import {
  planSeedSources,
  type RecoveryReadStorage,
  type SeedPlanFailure,
  type SeedPlanningState,
  type SeedSourceCandidate,
} from './unsaved-mark-recovery.ts';
import { MAX_TXN_LENGTH, type UnsavedMark } from './unsaved-marks.ts';

export type SeedFailure =
  | 'invalid-next'
  | 'own-unreadable'
  | 'own-locked'
  | 'journal-unavailable'
  | 'source-unreadable'
  | 'txn-unavailable';

export interface SeedClaim {
  from: string;
  txn: string;
}

export interface SeedSourcesOptions {
  /** Deterministic test seam; production callers should omit this. */
  createTxn?: () => string;
  /** Optional deterministic clock/random inputs for newTxn tests. */
  now?: number;
  random?: number;
}

export type SeedResult =
  | {
      ok: true;
      marks: UnsavedMark[];
      carry: UnsavedMark[];
      claims: SeedClaim[];
      rebuildOwn: boolean;
      journalQuarantined: boolean;
      blockedReason: 'alive-unknown' | 'chain-truncated' | null;
      sourceCandidate: SeedSourceCandidate | null;
    }
  | { ok: false; reason: SeedFailure };

const TXN_PATTERN = /^mv-[0-9a-z]+-[0-9a-f]{6}$/;

/** New transaction identity: mv-<base36 timestamp>-<six lowercase hex digits>. */
export function newTxn(now: number = Date.now(), random: number = Math.random()): string {
  const timestamp = Number.isFinite(now) && now >= 0
    ? Math.min(Math.floor(now), Number.MAX_SAFE_INTEGER)
    : Date.now();
  const sample = Number.isFinite(random)
    ? Math.max(0, Math.min(0.9999999999999999, random))
    : Math.random();
  const suffix = Math.floor(sample * 0x1000000).toString(16).padStart(6, '0');
  return `mv-${timestamp.toString(36)}-${suffix}`;
}

function failureOf(reason: SeedPlanFailure): SeedFailure {
  switch (reason) {
    case 'invalid-next': return 'invalid-next';
    case 'own-unreadable': return 'own-unreadable';
    case 'own-locked': return 'own-locked';
    case 'journal-unavailable': return 'journal-unavailable';
    case 'source-unreadable': return 'source-unreadable';
    // Defensive mapping for a future planner that elects to surface an
    // invalid terminal record as a failure. It must never become a claim.
    case 'source-corrupt':
    case 'source-locked':
      return 'source-unreadable';
  }
}

function validTxn(value: unknown): value is string {
  return typeof value === 'string'
    && value.length <= MAX_TXN_LENGTH
    && TXN_PATTERN.test(value);
}

/**
 * Read-only seed planning.
 *
 * A claim is only an in-memory intent for one verified terminal source. The
 * caller may later persist it through a separately reviewed journal writer.
 * No setItem/removeItem, repair, pointer update, adoption, or deletion occurs here.
 */
export function seedSources(
  next: string,
  storage: RecoveryReadStorage | null,
  state: SeedPlanningState,
  options: SeedSourcesOptions = {},
): SeedResult {
  const planned = planSeedSources(next, storage, state);
  if (!planned.ok) return { ok: false, reason: failureOf(planned.reason) };

  const candidate = planned.sourceCandidate;
  const canClaim = candidate !== null
    && !planned.journalQuarantined
    && planned.blockedReason === null
    && candidate.retentionComplete
    && !candidate.truncated;

  let claims: SeedClaim[] = [];
  if (canClaim && candidate !== null) {
    let txn: string;
    try {
      txn = options.createTxn
        ? options.createTxn()
        : newTxn(options.now, options.random);
    } catch {
      return { ok: false, reason: 'txn-unavailable' };
    }
    if (!validTxn(txn)) return { ok: false, reason: 'txn-unavailable' };
    claims = [{ from: candidate.sourceKey, txn }];
  }

  return {
    ok: true,
    marks: planned.proposedMarks,
    carry: planned.proposedCarry,
    claims,
    rebuildOwn: planned.rebuildOwn,
    journalQuarantined: planned.journalQuarantined,
    blockedReason: planned.blockedReason,
    sourceCandidate: candidate,
  };
}
