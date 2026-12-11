/**
 * V0.2-04E-B3 · Durable seed-claim journal reservation.
 *
 * This module persists only the seed transaction intent in MARKS_MOVING_KEY.
 * It does not write mark records or pointers, adopt runtime state, or execute
 * the migration. Delivery remains unproven while digest is null.
 */
import { isWorkspaceKey, type StorageLike } from './workspace-persistence.ts';
import type { SeedClaim } from './unsaved-mark-seed.ts';
import {
  MAX_MOVING,
  MAX_TXN_LENGTH,
  readMoving,
  readQuarantine,
  upsertMovingEntry,
  type MovingEntry,
} from './unsaved-marks.ts';

export type SeedClaimJournalFailure =
  | 'invalid-claim'
  | 'journal-unavailable'
  | 'journal-quarantined'
  | 'entry-conflict'
  | 'transaction-conflict'
  | 'journal-full'
  | 'journal-write-failed';

export type SeedClaimJournalResult =
  | {
      ok: true;
      entry: MovingEntry;
      persisted: boolean;
      reused: boolean;
    }
  | { ok: false; reason: SeedClaimJournalFailure };

const TXN_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;

function validTxn(value: unknown): value is string {
  return typeof value === 'string'
    && value.length <= MAX_TXN_LENGTH
    && TXN_RE.test(value);
}

function unfinished(entry: MovingEntry): boolean {
  return entry.phase === 'planned'
    || entry.phase === 'record-verified'
    || entry.phase === 'blocked';
}

function terminal(entry: MovingEntry): boolean {
  return entry.phase === 'done' || entry.phase === 'superseded';
}

function copyEntry(entry: MovingEntry): MovingEntry {
  return { ...entry };
}

/**
 * Persist a B2 in-memory seed claim as a journal-only reservation.
 *
 * Retry behavior is intentionally conservative:
 * - an unfinished seed for the same direction is returned unchanged;
 * - an unfinished move for the same direction blocks this seed;
 * - any reused txn identity is rejected rather than resurrected or rewritten.
 *
 * The underlying journal writer performs schema validation and read-back.
 * This synchronous read-modify-write is not a cross-window compare-and-swap.
 */
export function persistSeedClaim(
  storage: StorageLike | null,
  to: string,
  claim: SeedClaim,
): SeedClaimJournalResult {
  if (!isWorkspaceKey(to)
      || claim === null || typeof claim !== 'object'
      || !isWorkspaceKey(claim.from)
      || claim.from === to
      || !validTxn(claim.txn)) {
    return { ok: false, reason: 'invalid-claim' };
  }

  const quarantine = readQuarantine(storage);
  if (quarantine.kind === 'unavailable') {
    return { ok: false, reason: 'journal-unavailable' };
  }
  if (quarantine.kind === 'present') {
    return { ok: false, reason: 'journal-quarantined' };
  }

  const moving = readMoving(storage);
  if (moving.kind === 'unavailable' || moving.kind === 'invalid') {
    return { ok: false, reason: 'journal-unavailable' };
  }
  const entries = moving.kind === 'present' ? moving.entries : [];

  const direction = entries.find((entry) =>
    entry.from === claim.from && entry.to === to && unfinished(entry));

  // A source may have only one unfinished outgoing destination. The target may
  // not already have another unfinished incoming transaction: the normal
  // record writer would otherwise reject both transactions as conflicting.
  const competingSource = entries.some((entry) =>
    unfinished(entry) && entry.from === claim.from && entry.to !== to);
  const competingTarget = entries.some((entry) =>
    unfinished(entry) && entry.to === to && entry.from !== claim.from);
  if (competingSource || competingTarget) {
    return { ok: false, reason: 'entry-conflict' };
  }

  if (direction !== undefined) {
    if (direction.kind !== 'seed') {
      return { ok: false, reason: 'entry-conflict' };
    }
    // Preserve the original txn, digest, attempts and phase on every retry.
    return {
      ok: true,
      entry: copyEntry(direction),
      persisted: false,
      reused: true,
    };
  }

  // A txn is globally unique within the journal, including terminal tombstones.
  // Do not let a collision rewrite a different transaction or resurrect a tombstone.
  if (entries.some((entry) => entry.txn === claim.txn)) {
    return { ok: false, reason: 'transaction-conflict' };
  }

  // The underlying upsert may evict safe terminal tombstones, but never an
  // unfinished entry. If all slots are active, refuse before attempting a write.
  if (entries.length >= MAX_MOVING && !entries.some(terminal)) {
    return { ok: false, reason: 'journal-full' };
  }

  const candidate: MovingEntry = {
    txn: claim.txn,
    kind: 'seed',
    from: claim.from,
    to,
    ts: new Date().toISOString(),
    digest: null,
    attempts: 0,
    phase: 'planned',
    degraded: false,
  };

  if (!upsertMovingEntry(storage, candidate)) {
    return { ok: false, reason: 'journal-write-failed' };
  }

  return {
    ok: true,
    entry: copyEntry(candidate),
    persisted: true,
    reused: false,
  };
}
