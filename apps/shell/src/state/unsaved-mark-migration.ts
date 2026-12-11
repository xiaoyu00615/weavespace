/**
 * V0.2-04E-B4 · Restart-safe unsaved-mark migration executor.
 *
 * This module is deliberately isolated from React and Provider wiring. It
 * orchestrates the existing read-only planner and the existing verified
 * record/pointer/journal storage primitives. It does not claim multi-key CAS.
 */
import { isWorkspaceKey, type StorageLike } from './workspace-persistence.ts';
import { newTxn } from './unsaved-mark-seed.ts';
import {
  planMarksMigration,
  verifyDelivery,
  type MigrationPlan,
  type MigrationPlanPort,
  type MigrationPlanState,
} from './unsaved-mark-recovery.ts';
import {
  MAX_ATTEMPTS,
  deleteUnsavedMarks,
  pruneDoneTombstones,
  identityOf,
  readMoving,
  readPointer,
  readQuarantine,
  readUnsavedMarks,
  repairJournal,
  upsertMovingEntry,
  writeMarksRecord,
  writePointer,
  type MovingEntry,
  type PointerMeta,
  type UnsavedMark,
} from './unsaved-marks.ts';

export type MarksBlock =
  | 'source-of-pending-move'
  | 'target-unverified'
  | 'pointer-pending'
  | 'source-delete-pending'
  | 'journal-cleanup-pending'
  | 'journal-unavailable';

export type MigrationFailure =
  | 'invalid-key'
  | 'storage-unavailable'
  | 'journal-unreadable'
  | 'journal-quarantined'
  | 'journal-write-failed'
  | 'entry-conflict'
  | 'preflight-failed'
  | 'retry-budget'
  | 'target-write-failed'
  | 'pointer-write-failed'
  | 'source-delete-failed'
  | 'journal-cleanup-failed';

export interface MigrationSettlement {
  /** The exact verified target record after migration. */
  marks: readonly UnsavedMark[];
  carry: readonly UnsavedMark[];
  /** Captured queue identities excluded from the plan. */
  consumed: readonly UnsavedMark[];
}

export interface MigrationExecutionPort extends MigrationPlanPort {
  /**
   * Atomically replace hints/carry and retire exactly the supplied consumed
   * identities. Called only after the durable done tombstone is verified.
   */
  commitMigration(next: MigrationSettlement): void;
}

export interface MigrationExecutionContext {
  storage: StorageLike | null;
  state: MigrationPlanState;
  port: MigrationExecutionPort;
  pointerMetaFor(workspaceKey: string): PointerMeta;
}

export interface RunMarksMigrationArgs extends MigrationExecutionContext {
  from: string;
  to: string;
  /** Deterministic test seam. Production callers should omit this. */
  createTxn?: () => string;
  force?: boolean;
}

export interface FlushOptions {
  /** Explicit retry trigger; bypasses MAX_ATTEMPTS but not any safety check. */
  force?: boolean;
}

export interface FlushResult {
  status: 'idle' | 'completed' | 'blocked';
  blocks: MarksBlock[];
  journalQuarantined: boolean;
  journalUnavailable: boolean;
  completed: number;
  superseded: number;
  /** Durable migration may complete even if the in-memory port cannot settle. */
  memorySyncFailed: boolean;
  reason?: MigrationFailure;
}

type JournalInspection =
  | { ok: true; entries: MovingEntry[]; absent: boolean }
  | { ok: false; journalQuarantined: boolean; journalUnavailable: boolean; reason: MigrationFailure };

type Planned = {
  ok: true;
  plan: MigrationPlan;
  consumed: UnsavedMark[];
} | {
  ok: false;
  reason: MigrationFailure;
};

type SourceSnapshot =
  | { kind: 'absent'; raw: null; digest: null; txn: null }
  | { kind: 'present'; raw: string; digest: string; txn: string | null };

/** Capture the exact source commit identity used by a migration plan. */
function captureSourceSnapshot(storage: StorageLike | null, workspaceKey: string): SourceSnapshot | null {
  const source = readUnsavedMarks(storage, workspaceKey);
  if (source.kind === 'absent') {
    return { kind: 'absent', raw: null, digest: null, txn: null };
  }
  if (source.kind !== 'present' || source.raw === null || source.commit === null) return null;
  return {
    kind: 'present',
    raw: source.raw,
    digest: source.commit.digest,
    txn: source.commit.txn,
  };
}

function sameSourceSnapshot(a: SourceSnapshot, b: SourceSnapshot): boolean {
  return a.kind === b.kind && a.raw === b.raw;
}

const TXN_PATTERN = /^mv-[0-9a-z]+-[0-9a-f]{6}$/;

function validTxn(value: unknown): value is string {
  return typeof value === 'string' && TXN_PATTERN.test(value) && value.length <= 64;
}

function copyMarks(items: readonly UnsavedMark[]): UnsavedMark[] {
  return items.map((item) => ({ projectId: item.projectId, path: item.path }));
}

function unfinished(entry: MovingEntry): boolean {
  return entry.phase === 'planned'
    || entry.phase === 'record-verified'
    || entry.phase === 'blocked';
}

function terminal(entry: MovingEntry): boolean {
  return entry.phase === 'done' || entry.phase === 'superseded';
}

function emptyResult(): FlushResult {
  return {
    status: 'idle',
    blocks: [],
    journalQuarantined: false,
    journalUnavailable: false,
    completed: 0,
    superseded: 0,
    memorySyncFailed: false,
  };
}

function resultWithBlock(
  block: MarksBlock,
  reason: MigrationFailure,
  options: { journalQuarantined?: boolean; journalUnavailable?: boolean } = {},
): FlushResult {
  return {
    status: 'blocked',
    blocks: [block],
    journalQuarantined: options.journalQuarantined ?? false,
    journalUnavailable: options.journalUnavailable ?? false,
    completed: 0,
    superseded: 0,
    memorySyncFailed: false,
    reason,
  };
}

function inspectJournal(storage: StorageLike | null): JournalInspection {
  const quarantine = readQuarantine(storage);
  if (quarantine.kind === 'unavailable') {
    return {
      ok: false, journalQuarantined: false, journalUnavailable: true,
      reason: 'storage-unavailable',
    };
  }
  if (quarantine.kind === 'present') {
    return {
      ok: false, journalQuarantined: true, journalUnavailable: false,
      reason: 'journal-quarantined',
    };
  }

  const moving = readMoving(storage);
  if (moving.kind === 'unavailable') {
    return {
      ok: false, journalQuarantined: false, journalUnavailable: true,
      reason: 'storage-unavailable',
    };
  }
  if (moving.kind === 'invalid') {
    if (moving.reason === 'version') {
      return {
        ok: false, journalQuarantined: false, journalUnavailable: true,
        reason: 'journal-unreadable',
      };
    }
    const repaired = repairJournal(storage, moving.raw);
    if (!repaired.ok) {
      return {
        ok: false, journalQuarantined: false, journalUnavailable: true,
        reason: 'journal-unreadable',
      };
    }
    return {
      ok: false, journalQuarantined: true, journalUnavailable: false,
      reason: 'journal-quarantined',
    };
  }
  return {
    ok: true,
    entries: moving.kind === 'present' ? moving.entries.map((item) => ({ ...item })) : [],
    absent: moving.kind === 'absent',
  };
}

function inspectResult(inspection: Extract<JournalInspection, { ok: false }>): FlushResult {
  return resultWithBlock(
    'journal-unavailable',
    inspection.reason,
    {
      journalQuarantined: inspection.journalQuarantined,
      journalUnavailable: inspection.journalUnavailable,
    },
  );
}

function planIsComplete(plan: MigrationPlan): boolean {
  return plan.planComplete
    && plan.refused === null
    && !plan.tooLarge
    && plan.retention.complete
    && plan.retention.lost === 0
    && plan.deferred.length === 0
    && plan.lost.length === 0;
}

/** Capture pendingConsume once so planning and post-tombstone settlement agree. */
function planCurrent(
  args: MigrationExecutionContext,
  from: string,
  to: string,
  entry: MovingEntry | null,
): Planned {
  let consumed: UnsavedMark[];
  try {
    consumed = copyMarks(args.port.pendingConsume());
  } catch {
    return { ok: false, reason: 'preflight-failed' };
  }

  const snapshotPort: MigrationPlanPort = {
    unsavedHints: () => args.port.unsavedHints(),
    unclaimedBatch: () => args.port.unclaimedBatch(),
    pendingBatch: () => args.port.pendingBatch(),
    adoptedCarry: () => args.port.adoptedCarry(),
    pendingConsume: () => consumed,
  };
  const planned = planMarksMigration({
    from,
    to,
    storage: args.storage,
    state: args.state,
    port: snapshotPort,
    entry,
  });
  if (!planned.ok) return { ok: false, reason: 'preflight-failed' };
  return { ok: true, plan: planned.plan, consumed };
}

function payloadOf(plan: MigrationPlan) {
  return {
    marks: copyMarks(plan.marks),
    carry: copyMarks(plan.carry),
    degraded: plan.presentationDegraded,
    retention: plan.retention,
    counts: { ...plan.counts, notRetained: plan.retention.lost },
  };
}

function updatePhase(storage: StorageLike | null, entry: MovingEntry, phase: MovingEntry['phase']): boolean {
  return upsertMovingEntry(storage, { ...entry, phase });
}

function collidesWithOtherDirection(
  entries: readonly MovingEntry[],
  from: string,
  to: string,
  existing: MovingEntry | null,
): boolean {
  return entries.some((item) =>
    unfinished(item)
    && item.txn !== existing?.txn
    && ((item.from === from && item.to !== to) || (item.to === to && item.from !== from)));
}

function createUniqueTxn(
  entries: readonly MovingEntry[],
  create: (() => string) | undefined,
): string | null {
  const make = create ?? (() => newTxn());
  const used = new Set(entries.map((item) => item.txn));
  for (let i = 0; i < 8; i += 1) {
    let candidate: string;
    try {
      candidate = make();
    } catch {
      return null;
    }
    if (validTxn(candidate) && !used.has(candidate)) return candidate;
  }
  return null;
}

function capturePendingConsume(port: MigrationExecutionPort): UnsavedMark[] | null {
  try {
    return copyMarks(port.pendingConsume());
  } catch {
    return null;
  }
}

function settleMemory(
  storage: StorageLike | null,
  entry: MovingEntry,
  port: MigrationExecutionPort,
  consumed: readonly UnsavedMark[] | null,
): boolean {
  const target = readUnsavedMarks(storage, entry.to);
  if (target.kind !== 'present') return true;
  const queue = consumed === null ? capturePendingConsume(port) : copyMarks(consumed);
  if (queue === null) return true;
  try {
    const durableIds = new Set([...target.marks, ...target.carry].map(identityOf));
    // A consume queued after the target record was verified is not yet durable.
    // Retire only queue identities already absent from that verified record;
    // leave included identities queued for the next ordinary write.
    const retired = queue.filter((item) => !durableIds.has(identityOf(item)));
    port.commitMigration({
      marks: copyMarks(target.marks),
      carry: copyMarks(target.carry),
      consumed: retired,
    });
    return false;
  } catch {
    return true;
  }
}

function pointerMatches(
  pointer: ReturnType<typeof readPointer>,
  workspaceKey: string,
  digest: string,
  meta: PointerMeta,
): boolean {
  return pointer.kind === 'present'
    && pointer.workspaceKey === workspaceKey
    && pointer.digest === digest
    && pointer.mode === meta.mode
    && JSON.stringify(pointer.projects) === JSON.stringify(meta.projects);
}

/**
 * Finish only from verified storage facts. If the target is already verified,
 * this path never rewrites the target record.
 */
interface PointerWriteGuard {
  attempted: boolean;
}

function finishVerified(
  storage: StorageLike | null,
  entry: MovingEntry,
  pointerMetaFor: (workspaceKey: string) => PointerMeta,
  port: MigrationExecutionPort,
  consumed: readonly UnsavedMark[] | null,
  pointerWrite: PointerWriteGuard,
): FlushResult {
  let target = readUnsavedMarks(storage, entry.to);
  if (!verifyDelivery(entry, target) || target.kind !== 'present') {
    return resultWithBlock('target-unverified', 'target-write-failed');
  }
  const digest = target.commit?.digest;
  if (!digest || digest !== entry.digest) {
    return resultWithBlock('target-unverified', 'target-write-failed');
  }

  let pointerMeta: PointerMeta;
  try {
    pointerMeta = pointerMetaFor(entry.to);
  } catch {
    return resultWithBlock('pointer-pending', 'pointer-write-failed');
  }
  let pointer = readPointer(storage);
  if (pointer.kind === 'unavailable' || pointer.kind === 'invalid') {
    return resultWithBlock('pointer-pending', 'pointer-write-failed');
  }
  if (!pointerMatches(pointer, entry.to, digest, pointerMeta)) {
    // A journal flush can touch a chain of entries. Share this guard across
    // the whole invocation so the global pointer is written at most once.
    if (pointerWrite.attempted) {
      return resultWithBlock('pointer-pending', 'pointer-write-failed');
    }
    pointerWrite.attempted = true;
    if (!writePointer(storage, entry.to, digest, pointerMeta)) {
      return resultWithBlock('pointer-pending', 'pointer-write-failed');
    }
  }

  target = readUnsavedMarks(storage, entry.to);
  pointer = readPointer(storage);
  if (!verifyDelivery(entry, target)
      || !pointerMatches(pointer, entry.to, digest, pointerMeta)
      || target.kind !== 'present'
      || target.commit?.digest !== digest) {
    return resultWithBlock('pointer-pending', 'pointer-write-failed');
  }

  // Final delivery proof immediately before source deletion.
  const finalTarget = readUnsavedMarks(storage, entry.to);
  const finalPointer = readPointer(storage);
  if (!verifyDelivery(entry, finalTarget)
      || finalPointer.kind !== 'present'
      || !pointerMatches(finalPointer, entry.to, digest, pointerMeta)) {
    return resultWithBlock('target-unverified', 'target-write-failed');
  }

  const source = readUnsavedMarks(storage, entry.from);
  if (source.kind === 'unavailable' || source.kind === 'invalid') {
    return resultWithBlock('source-delete-pending', 'source-delete-failed');
  }
  if (source.kind === 'present') {
    // A verified target does not prove that the source stayed unchanged.
    // Require the source commit captured before target planning, including on
    // restart; legacy entries without this receipt may not delete a live source.
    if (!source.writable || source.commit === null
        || entry.sourceDigest === undefined || entry.sourceTxn === undefined
        || entry.sourceDigest === null
        || source.commit.digest !== entry.sourceDigest
        || source.commit.txn !== entry.sourceTxn) {
      return resultWithBlock('source-delete-pending', 'source-delete-failed');
    }
    const removed = deleteUnsavedMarks(storage, entry.from, {
      digest: entry.sourceDigest,
      txn: entry.sourceTxn,
    });
    if (!removed && readUnsavedMarks(storage, entry.from).kind !== 'absent') {
      return resultWithBlock('source-delete-pending', 'source-delete-failed');
    }
  }

  if (readUnsavedMarks(storage, entry.from).kind !== 'absent') {
    return resultWithBlock('source-delete-pending', 'source-delete-failed');
  }

  const done: MovingEntry = { ...entry, phase: 'done' };
  if (!upsertMovingEntry(storage, done)) {
    return resultWithBlock('journal-cleanup-pending', 'journal-cleanup-failed');
  }
  pruneDoneTombstones(storage);

  return {
    status: 'completed',
    blocks: [],
    journalQuarantined: false,
    journalUnavailable: false,
    completed: 1,
    superseded: 0,
    memorySyncFailed: settleMemory(storage, done, port, consumed),
  };
}

function writePlannedTarget(
  args: MigrationExecutionContext,
  entry: MovingEntry,
  plan: MigrationPlan,
  consumed: readonly UnsavedMark[],
  pointerWrite: PointerWriteGuard,
): FlushResult {
  const write = writeMarksRecord(
    args.storage,
    entry.to,
    payloadOf(plan),
    { txn: entry.txn, verify: true, keepEmpty: true },
  );
  const target = readUnsavedMarks(args.storage, entry.to);
  if (!verifyDelivery(entry, target)) {
    // A failed write attempt consumes one attempt; recording blocked is best effort.
    updatePhase(args.storage, entry, 'blocked');
    return resultWithBlock('target-unverified', 'target-write-failed');
  }

  // The verified target is authoritative. The phase update is advisory only.
  const verifiedEntry: MovingEntry = { ...entry, phase: 'record-verified' };
  // The storage proof is authoritative even when the writer returned an
  // ambiguous failure; phase is advisory and is updated best-effort.
  if (write.ok || verifyDelivery(entry, target)) updatePhase(args.storage, verifiedEntry, 'record-verified');

  return finishVerified(
    args.storage,
    verifiedEntry,
    args.pointerMetaFor,
    args.port,
    consumed,
    pointerWrite,
  );
}

function advanceUnverified(
  currentKey: string,
  args: MigrationExecutionContext,
  entry: MovingEntry,
  force: boolean,
  pointerWrite: PointerWriteGuard,
): FlushResult {
  if (currentKey !== entry.to) {
    return resultWithBlock('source-of-pending-move', 'preflight-failed');
  }
  // The B1 planner intentionally binds runtime tabs/hints to the source key.
  // Never relabel a target-bound state as the source.
  if (args.state.workspaceKey !== entry.from) {
    return resultWithBlock('target-unverified', 'preflight-failed');
  }
  if (entry.attempts >= MAX_ATTEMPTS && !force) {
    return resultWithBlock('target-unverified', 'retry-budget');
  }

  const sourceBefore = captureSourceSnapshot(args.storage, entry.from);
  if (sourceBefore === null) return resultWithBlock('target-unverified', 'preflight-failed');
  // Once a previously present source has disappeared before target proof, do
  // not manufacture a replacement from an empty read.
  if (sourceBefore.kind === 'absent' && entry.sourceDigest !== null) {
    return resultWithBlock('target-unverified', 'preflight-failed');
  }
  const planned = planCurrent(args, entry.from, entry.to, entry);
  if (!planned.ok || !planIsComplete(planned.plan)) {
    return resultWithBlock('target-unverified', 'preflight-failed');
  }
  const sourceAfter = captureSourceSnapshot(args.storage, entry.from);
  const targetNow = readUnsavedMarks(args.storage, entry.to);
  if (sourceAfter === null || !sameSourceSnapshot(sourceBefore, sourceAfter)) {
    return resultWithBlock('target-unverified', 'preflight-failed');
  }
  // An existing transaction with neither durable side and no live candidate
  // cannot be converted into an empty success after an out-of-order deletion.
  if (sourceAfter.kind === 'absent' && targetNow.kind === 'absent'
      && planned.plan.sourceCount === 0) {
    return resultWithBlock('target-unverified', 'preflight-failed');
  }

  const next: MovingEntry = {
    ...entry,
    digest: planned.plan.digest,
    attempts: entry.attempts + 1,
    phase: 'planned',
    degraded: planned.plan.presentationDegraded,
    sourceDigest: sourceAfter.digest,
    sourceTxn: sourceAfter.txn,
  };
  if (!upsertMovingEntry(args.storage, next)) {
    return resultWithBlock('target-unverified', 'journal-write-failed');
  }
  return writePlannedTarget(args, next, planned.plan, planned.consumed, pointerWrite);
}

/** Try the evidence-based superseded terminal; never deletes the old source. */
function trySupersede(
  storage: StorageLike | null,
  entry: MovingEntry,
  entries: readonly MovingEntry[],
): 'not-superseded' | 'superseded' | 'write-failed' {
  if (entry.digest === null) return 'not-superseded';
  const target = readUnsavedMarks(storage, entry.to);
  if (target.kind !== 'absent') return 'not-superseded';
  const successors = entries.filter((next) =>
    next.from === entry.to && next.txn !== entry.txn && next.phase !== 'superseded');
  if (successors.length !== 1) return 'not-superseded';
  const successor = successors[0]!;
  const successorProven = verifyDelivery(successor, readUnsavedMarks(storage, successor.to));
  if (!successorProven) return 'not-superseded';
  return upsertMovingEntry(storage, { ...entry, phase: 'superseded' })
    ? 'superseded'
    : 'write-failed';
}

/**
 * Initial migration entry point. It preflights before creating/updating the
 * journal, writes the journal before the target, and then runs A → B → C.
 */
export function runMarksMigration(args: RunMarksMigrationArgs): FlushResult {
  if (!isWorkspaceKey(args.from) || !isWorkspaceKey(args.to) || args.from === args.to) {
    return resultWithBlock('target-unverified', 'invalid-key');
  }
  const inspection = inspectJournal(args.storage);
  if (!inspection.ok) return inspectResult(inspection);

  const unfinishedDirection = inspection.entries.filter((item) =>
    item.from === args.from && item.to === args.to && unfinished(item));
  if (unfinishedDirection.length > 1) {
    return resultWithBlock('journal-unavailable', 'journal-unreadable', { journalUnavailable: true });
  }
  const existing = unfinishedDirection[0] ?? null;
  if (collidesWithOtherDirection(inspection.entries, args.from, args.to, existing)) {
    return resultWithBlock('target-unverified', 'entry-conflict');
  }

  const pointerWrite: PointerWriteGuard = { attempted: false };
  const target = readUnsavedMarks(args.storage, args.to);
  if (existing && verifyDelivery(existing, target)) {
    return finishVerified(args.storage, existing, args.pointerMetaFor, args.port, null, pointerWrite);
  }
  if (existing && existing.attempts >= MAX_ATTEMPTS && !args.force) {
    return resultWithBlock('target-unverified', 'retry-budget');
  }

  const sourceBefore = captureSourceSnapshot(args.storage, args.from);
  if (sourceBefore === null) return resultWithBlock('target-unverified', 'preflight-failed');
  if (existing !== null && sourceBefore.kind === 'absent' && existing.sourceDigest !== null) {
    return resultWithBlock('target-unverified', 'preflight-failed');
  }
  const planned = planCurrent(args, args.from, args.to, existing);
  if (!planned.ok || !planIsComplete(planned.plan)) {
    return resultWithBlock('target-unverified', 'preflight-failed');
  }
  const sourceAfter = captureSourceSnapshot(args.storage, args.from);
  const targetNow = readUnsavedMarks(args.storage, args.to);
  if (sourceAfter === null || !sameSourceSnapshot(sourceBefore, sourceAfter)) {
    return resultWithBlock('target-unverified', 'preflight-failed');
  }
  if (existing !== null && sourceAfter.kind === 'absent' && targetNow.kind === 'absent'
      && planned.plan.sourceCount === 0) {
    return resultWithBlock('target-unverified', 'preflight-failed');
  }

  const txn = existing?.txn ?? createUniqueTxn(inspection.entries, args.createTxn);
  if (txn === null) return resultWithBlock('target-unverified', 'journal-write-failed');

  const entry: MovingEntry = {
    txn,
    kind: existing?.kind ?? 'move',
    from: args.from,
    to: args.to,
    ts: existing?.ts ?? new Date().toISOString(),
    digest: planned.plan.digest,
    attempts: (existing?.attempts ?? 0) + 1,
    phase: 'planned',
    degraded: planned.plan.presentationDegraded,
    sourceDigest: sourceAfter.digest,
    sourceTxn: sourceAfter.txn,
  };
  if (!upsertMovingEntry(args.storage, entry)) {
    return resultWithBlock('target-unverified', 'journal-write-failed');
  }
  return writePlannedTarget(args, entry, planned.plan, planned.consumed, pointerWrite);
}

/**
 * Retry engine. A source-only session may finish a verified target; it may not
 * invent a plan. A target session may re-plan only with a source-bound snapshot.
 */
export function flushMigrationJournal(
  currentKey: string,
  args: MigrationExecutionContext,
  options: FlushOptions = {},
): FlushResult {
  if (!isWorkspaceKey(currentKey)) return resultWithBlock('journal-unavailable', 'invalid-key');
  const inspection = inspectJournal(args.storage);
  if (!inspection.ok) return inspectResult(inspection);
  if (inspection.absent || inspection.entries.length === 0) return emptyResult();

  const result = emptyResult();
  const pointerWrite: PointerWriteGuard = { attempted: false };
  let settledDone = false;
  const add = (next: FlushResult): void => {
    for (const block of next.blocks) {
      if (!result.blocks.includes(block)) result.blocks.push(block);
    }
    result.completed += next.completed;
    result.superseded += next.superseded;
    result.memorySyncFailed ||= next.memorySyncFailed;
    result.journalQuarantined ||= next.journalQuarantined;
    result.journalUnavailable ||= next.journalUnavailable;
    result.reason ??= next.reason;
  };

  for (const original of inspection.entries) {
    if (original.phase === 'superseded'
        || (original.from !== currentKey && original.to !== currentKey)) continue;
    if (original.phase === 'done') {
      // A terminal migration belongs to its destination. Do not hydrate the
      // destination's hints into a still-open source-key session.
      if (currentKey !== original.to) continue;
      const doneTarget = readUnsavedMarks(args.storage, original.to);
      if (verifyDelivery(original, doneTarget)) {
        // A done tombstone may have been persisted even when its immediate
        // read-back failed. Rehydrate from its still-matching target proof.
        result.memorySyncFailed ||= settleMemory(args.storage, original, args.port, null);
        settledDone = true;
      }
      continue;
    }

    // Re-read the latest journal before acting on an earlier snapshot entry.
    const latest = readMoving(args.storage);
    if (latest.kind !== 'present') {
      add(resultWithBlock('journal-unavailable', 'journal-unreadable', { journalUnavailable: true }));
      break;
    }
    const entry = latest.entries.find((item) => item.txn === original.txn);
    if (!entry || terminal(entry)) continue;
    if (collidesWithOtherDirection(latest.entries, entry.from, entry.to, entry)) {
      add(resultWithBlock(
        currentKey === entry.from ? 'source-of-pending-move' : 'target-unverified',
        'entry-conflict',
      ));
      continue;
    }

    const superseded = trySupersede(args.storage, entry, latest.entries);
    if (superseded === 'superseded') {
      result.superseded += 1;
      continue;
    }
    if (superseded === 'write-failed') {
      add(resultWithBlock('journal-cleanup-pending', 'journal-cleanup-failed'));
      continue;
    }

    const target = readUnsavedMarks(args.storage, entry.to);
    if (verifyDelivery(entry, target)) {
      add(finishVerified(args.storage, entry, args.pointerMetaFor, args.port, null, pointerWrite));
      continue;
    }

    if (currentKey === entry.from) {
      add(resultWithBlock('source-of-pending-move', 'preflight-failed'));
      continue;
    }
    add(advanceUnverified(currentKey, args, entry, options.force === true, pointerWrite));
  }

  result.status = result.blocks.length > 0
    ? 'blocked'
    : (result.completed > 0 || result.superseded > 0 || settledDone ? 'completed' : 'idle');
  return result;
}
