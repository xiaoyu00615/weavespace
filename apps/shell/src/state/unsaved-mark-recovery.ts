/**
 * V0.2-04E-B1 · Read-only migration recovery inspection and planning.
 *
 * This module may read storage and derive descriptive plans only. It never writes,
 * removes, claims, consumes, adopts, creates transaction IDs, or authorizes deletion.
 * Later execution stages must re-read and independently validate every fact.
 */
import type { WorkspaceMode } from '../client/client-api.ts';
import { isWorkspaceKey, type StorageLike } from './workspace-persistence.ts';
import {
  accountRetention,
  collectMarkSources,
  fitToBudget,
  partitionMarks,
  planMarkSet,
  type AliveProjects,
  type MarkHintPort,
  type MarkPlan,
  type MarkSources,
  type PlanStateLike,
  type PlanTabLike,
} from './unsaved-mark-plan.ts';
import {
  digestOf,
  identityOf,
  MAX_CHAIN,
  MAX_TXN_LENGTH,
  MARKS_VERSION,
  readMoving,
  readPointer,
  readQuarantine,
  readUnsavedMarks,
  type MarksRead,
  type MovingEntry,
  type PointerRead,
  type UnsavedMark,
} from './unsaved-marks.ts';

/** Only getItem is available to this module at the type boundary. */
export type RecoveryReadStorage = Pick<StorageLike, 'getItem'>;

function asReadOnlyStorage(storage: RecoveryReadStorage | null): StorageLike | null {
  if (storage === null) return null;
  return {
    getItem: (key) => storage.getItem(key),
    setItem: () => { throw new Error('unsaved-mark-recovery is read-only'); },
    removeItem: () => { throw new Error('unsaved-mark-recovery is read-only'); },
  };
}

function copyMark(mark: UnsavedMark): UnsavedMark {
  return { projectId: mark.projectId === null ? null : mark.projectId, path: mark.path };
}

function dedupeMarks(items: readonly UnsavedMark[]): UnsavedMark[] {
  const seen = new Set<string>();
  const out: UnsavedMark[] = [];
  for (const item of items) {
    const id = identityOf(item);
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(copyMark(item));
  }
  return out;
}

/** Strict delivery proof: compare content first, then transaction identity. */
export function verifyDelivery(entry: MovingEntry, target: MarksRead): boolean {
  if (target.kind !== 'present' || entry.digest === null || target.commit === null) return false;
  if (target.commit.digest !== entry.digest) return false;
  return target.commit.txn === entry.txn || target.commit.txn === null;
}

export type ChainStop = 'end' | 'broken' | 'cycle' | 'truncated';
export type ChainFailure = 'invalid-start' | 'invalid-journal' | 'no-edge' | 'broken' | 'ambiguous' | 'unreadable';

export interface VerifiedHop {
  kind: MovingEntry['kind'];
  from: string;
  to: string;
  ts: string;
  phase: MovingEntry['phase'];
}

function publicHops(entries: readonly MovingEntry[]): VerifiedHop[] {
  return entries.map(({ kind, from, to, ts, phase }) => ({ kind, from, to, ts, phase }));
}

export type ChainResult =
  | { ok: true; terminalKey: string; hops: VerifiedHop[]; stop: ChainStop; truncated: boolean }
  | { ok: false; reason: ChainFailure };

function soleOutEdge(at: string, entries: readonly MovingEntry[]): MovingEntry | 'none' | 'multi' {
  const outgoing = entries.filter((entry) =>
    entry.from === at && entry.phase !== 'superseded' && entry.to !== at);
  const byDestination = new Map<string, MovingEntry[]>();
  for (const entry of outgoing) {
    const group = byDestination.get(entry.to) ?? [];
    group.push(entry);
    byDestination.set(entry.to, group);
  }
  if (byDestination.size === 0) return 'none';
  if (byDestination.size > 1) return 'multi';
  const group = [...byDestination.values()][0] ?? [];
  const rank = (entry: MovingEntry): number => entry.phase === 'done' ? 1 : 0;
  return [...group].sort((left, right) =>
    rank(left) - rank(right) || right.ts.localeCompare(left.ts))[0] ?? 'none';
}

function verifyHop(
  entry: MovingEntry,
  readRecord: (workspaceKey: string) => MarksRead,
): 'verified' | 'unverified' | 'unreadable' {
  let record: MarksRead;
  try {
    record = readRecord(entry.phase === 'done' ? entry.from : entry.to);
  } catch {
    return 'unreadable';
  }
  if (record.kind === 'unavailable') return 'unreadable';
  if (entry.phase === 'done') return record.kind === 'absent' ? 'verified' : 'unverified';
  return verifyDelivery(entry, record) ? 'verified' : 'unverified';
}

/**
 * Resolve a chain using only journal entries and injected record reads.
 * Ambiguous or unreadable evidence invalidates the whole prefix. A broken edge
 * after a verified prefix returns that prefix; a cycle is detected before
 * reading the edge that would repeat a visited node.
 */
export function resolveChain(
  startKey: string,
  entries: readonly MovingEntry[],
  readRecord: (workspaceKey: string) => MarksRead,
): ChainResult {
  if (!isWorkspaceKey(startKey)) return { ok: false, reason: 'invalid-start' };
  if (!Array.isArray(entries)) return { ok: false, reason: 'invalid-journal' };

  const hops: MovingEntry[] = [];
  const seen = new Set<string>([startKey]);
  let at = startKey;

  for (;;) {
    const edge = soleOutEdge(at, entries);
    if (edge === 'none') {
      return hops.length === 0
        ? { ok: false, reason: 'no-edge' }
        : { ok: true, terminalKey: at, hops: publicHops(hops), stop: 'end', truncated: false };
    }
    if (edge === 'multi') return { ok: false, reason: 'ambiguous' };

    // The thirteenth edge is not read or followed; it only proves truncation.
    if (hops.length === MAX_CHAIN) {
      return { ok: true, terminalKey: at, hops: publicHops(hops), stop: 'truncated', truncated: true };
    }

    // A cycle is a known boundary. Do not try to verify or follow its repeated node.
    if (seen.has(edge.to)) {
      return { ok: true, terminalKey: at, hops: publicHops(hops), stop: 'cycle', truncated: false };
    }

    const evidence = verifyHop(edge, readRecord);
    if (evidence === 'unreadable') return { ok: false, reason: 'unreadable' };
    if (evidence === 'unverified') {
      return hops.length === 0
        ? { ok: false, reason: 'broken' }
        : { ok: true, terminalKey: at, hops: publicHops(hops), stop: 'broken', truncated: false };
    }

    seen.add(edge.to);
    hops.push(edge);
    at = edge.to;
  }
}

export interface SeedPlanningState {
  workspaceMode: WorkspaceMode;
  alive: AliveProjects;
}

export interface SeedSourceCandidate {
  sourceKey: string;
  hops: VerifiedHop[];
  terminalRecord: {
    savedAt: string;
    degraded: boolean;
    digest: string;
    marksCount: number;
    carryCount: number;
  };
  stop: ChainStop;
  truncated: boolean;
  marks: UnsavedMark[];
  carry: UnsavedMark[];
  deferred: UnsavedMark[];
  droppedByPolicy: UnsavedMark[];
  /** False when any identity is deferred because project membership is unknown. */
  retentionComplete: boolean;
}

export type SeedPlanFailure =
  | 'invalid-next'
  | 'own-unreadable'
  | 'own-locked'
  | 'journal-unavailable'
  | 'source-unreadable'
  | 'source-locked'
  | 'source-corrupt';

export type SeedSourcePlan =
  | { ok: false; reason: SeedPlanFailure }
  | {
      ok: true;
      ownMarks: UnsavedMark[];
      ownCarry: UnsavedMark[];
      proposedMarks: UnsavedMark[];
      proposedCarry: UnsavedMark[];
      rebuildOwn: boolean;
      journalQuarantined: boolean;
      sourceCandidate: SeedSourceCandidate | null;
      blockedReason: 'alive-unknown' | 'chain-truncated' | null;
    };

/**
 * Read-only seed inspection. The result deliberately has no claims field,
 * transaction id, mutation callback, or deletion authorization.
 */
export function planSeedSources(
  next: string,
  storage: RecoveryReadStorage | null,
  state: SeedPlanningState,
): SeedSourcePlan {
  if (!isWorkspaceKey(next)) return { ok: false, reason: 'invalid-next' };
  const view = asReadOnlyStorage(storage);
  const own = readUnsavedMarks(view, next);
  if (own.kind === 'unavailable') return { ok: false, reason: 'own-unreadable' };
  if (own.kind === 'invalid' && !own.writable) return { ok: false, reason: 'own-locked' };

  const ownMarks = own.kind === 'present' ? dedupeMarks(own.marks) : [];
  const ownCarry = own.kind === 'present' ? dedupeMarks(own.carry) : [];
  const rebuildOwn = own.kind === 'invalid';

  const quarantine = readQuarantine(view);
  if (quarantine.kind === 'unavailable') return { ok: false, reason: 'journal-unavailable' };
  if (quarantine.kind === 'present') {
    return {
      ok: true, ownMarks, ownCarry, proposedMarks: ownMarks, proposedCarry: ownCarry,
      rebuildOwn, journalQuarantined: true, sourceCandidate: null, blockedReason: null,
    };
  }

  const moving = readMoving(view);
  if (moving.kind === 'unavailable') return { ok: false, reason: 'journal-unavailable' };
  if (moving.kind === 'invalid') {
    if (moving.reason === 'version') return { ok: false, reason: 'journal-unavailable' };
    return {
      ok: true, ownMarks, ownCarry, proposedMarks: ownMarks, proposedCarry: ownCarry,
      rebuildOwn, journalQuarantined: true, sourceCandidate: null, blockedReason: null,
    };
  }
  if (moving.kind === 'absent') {
    return {
      ok: true, ownMarks, ownCarry, proposedMarks: ownMarks, proposedCarry: ownCarry,
      rebuildOwn, journalQuarantined: false, sourceCandidate: null, blockedReason: null,
    };
  }

  const chain = resolveChain(next, moving.entries, (workspaceKey) => readUnsavedMarks(view, workspaceKey));
  if (!chain.ok) {
    if (chain.reason === 'unreadable') return { ok: false, reason: 'source-unreadable' };
    return {
      ok: true, ownMarks, ownCarry, proposedMarks: ownMarks, proposedCarry: ownCarry,
      rebuildOwn, journalQuarantined: false, sourceCandidate: null, blockedReason: null,
    };
  }

  const terminal = readUnsavedMarks(view, chain.terminalKey);
  if (terminal.kind === 'unavailable') return { ok: false, reason: 'source-unreadable' };
  if (terminal.kind === 'invalid') {
    // An invalid terminal is not delivery evidence and therefore not a claim.
    // Keep the caller's own record as the only usable base; never repair or adopt it here.
    return {
      ok: true, ownMarks, ownCarry, proposedMarks: ownMarks, proposedCarry: ownCarry,
      rebuildOwn, journalQuarantined: false, sourceCandidate: null, blockedReason: null,
    };
  }
  if (terminal.kind === 'absent') {
    return {
      ok: true, ownMarks, ownCarry, proposedMarks: ownMarks, proposedCarry: ownCarry,
      rebuildOwn, journalQuarantined: false, sourceCandidate: null, blockedReason: null,
    };
  }

  const split = partitionMarks(
    dedupeMarks([...terminal.marks, ...terminal.carry]),
    state.workspaceMode,
    state.alive,
  );
  const candidate: SeedSourceCandidate = {
    sourceKey: chain.terminalKey,
    hops: [...chain.hops],
    terminalRecord: {
      savedAt: terminal.savedAt ?? '',
      degraded: terminal.degraded,
      digest: terminal.commit?.digest ?? '',
      marksCount: terminal.marks.length,
      carryCount: terminal.carry.length,
    },
    stop: chain.stop,
    truncated: chain.truncated,
    marks: dedupeMarks(split.eligible),
    carry: dedupeMarks(split.mismatch),
    deferred: dedupeMarks(split.deferred),
    droppedByPolicy: dedupeMarks(split.drop),
    retentionComplete: split.deferred.length === 0,
  };
  const blockedReason = candidate.deferred.length > 0
    ? 'alive-unknown'
    : chain.truncated ? 'chain-truncated' : null;
  const candidateCanBeProposed = blockedReason === null;

  return {
    ok: true,
    ownMarks,
    ownCarry,
    proposedMarks: candidateCanBeProposed
      ? dedupeMarks([...ownMarks, ...candidate.marks])
      : ownMarks,
    proposedCarry: candidateCanBeProposed
      ? dedupeMarks([...ownCarry, ...candidate.carry])
      : ownCarry,
    rebuildOwn,
    journalQuarantined: false,
    sourceCandidate: candidate,
    blockedReason,
  };
}

export interface MigrationPlanState extends PlanStateLike {
  workspaceMode: WorkspaceMode;
  alive: AliveProjects;
}

export interface MigrationPlanPort extends MarkHintPort {
  adoptedCarry(): readonly UnsavedMark[];
  /** Identities consumed in memory during the unfinished transaction; do not reintroduce them. */
  pendingConsume(): readonly UnsavedMark[];
}

export interface MigrationPlanArgs {
  from: string;
  to: string;
  storage: RecoveryReadStorage | null;
  state: MigrationPlanState;
  port: MigrationPlanPort;
  entry: MovingEntry | null;
}

export interface MigrationPlan extends MarkPlan {
  from: string;
  to: string;
  digest: string;
  sourceCount: number;
  fromSuppressed: boolean;
  pointer: PointerRead;
  /** Four disjoint identity buckets; deferred is never counted as lost. */
  deferred: UnsavedMark[];
  droppedByPolicy: UnsavedMark[];
  lost: UnsavedMark[];
  retained: UnsavedMark[];
  /** Descriptive only; this never authorizes execution or deletion. */
  planComplete: boolean;
  readOnly: true;
}

export type MigrationPlanFailure =
  | 'invalid-key'
  | 'source-unreadable'
  | 'source-corrupt'
  | 'target-unreadable'
  | 'target-corrupt'
  | 'pointer-unreadable'
  | 'journal-unavailable'
  | 'journal-quarantined'
  | 'entry-stale'
  | 'port-unavailable';

function isUnfinished(entry: MovingEntry): boolean {
  return entry.phase === 'planned' || entry.phase === 'record-verified' || entry.phase === 'blocked';
}

/** Worst-case record size: max savedAt + max txn, and false is longer than true. */
function estimateMigrationRecordLength(
  workspaceKey: string,
  marks: readonly UnsavedMark[],
  carry: readonly UnsavedMark[],
): number {
  return JSON.stringify({
    version: MARKS_VERSION,
    workspaceKey,
    savedAt: 'x'.repeat(40),
    marks: marks.map(copyMark),
    carry: carry.map(copyMark),
    degraded: false,
    commit: { txn: 'x'.repeat(MAX_TXN_LENGTH), digest: '0'.repeat(16) },
  }).length;
}

/**
 * Read-only seven-source migration planner. pendingConsume is removed before
 * planning (not merely from the retention counter) so consumed identities
 * cannot be reintroduced from disk, hints, or carry.
 */
export function planMarksMigration(args: MigrationPlanArgs):
  | { ok: true; plan: MigrationPlan }
  | { ok: false; reason: MigrationPlanFailure } {
  const { from, to } = args;
  if (!isWorkspaceKey(from) || !isWorkspaceKey(to) || from === to) {
    return { ok: false, reason: 'invalid-key' };
  }
  // Runtime tabs and current-key hints belong to state.workspaceKey. Never
  // fold another workspace's in-memory state into a migration from this key.
  if (args.state.workspaceKey !== from) return { ok: false, reason: 'entry-stale' };
  const view = asReadOnlyStorage(args.storage);

  const fromDisk = readUnsavedMarks(view, from);
  if (fromDisk.kind === 'unavailable') return { ok: false, reason: 'source-unreadable' };
  if (fromDisk.kind === 'invalid') {
    return { ok: false, reason: fromDisk.writable ? 'source-corrupt' : 'source-unreadable' };
  }

  const toDisk = readUnsavedMarks(view, to);
  if (toDisk.kind === 'unavailable') return { ok: false, reason: 'target-unreadable' };
  if (toDisk.kind === 'invalid') {
    return { ok: false, reason: toDisk.writable ? 'target-corrupt' : 'target-unreadable' };
  }

  const pointer = readPointer(view);
  // Any invalid pointer is ambiguous in a read-only stage, even if a later
  // writer could technically repair it. Do not derive a migration plan from it.
  if (pointer.kind === 'unavailable' || pointer.kind === 'invalid') {
    return { ok: false, reason: 'pointer-unreadable' };
  }

  const quarantine = readQuarantine(view);
  if (quarantine.kind === 'unavailable') return { ok: false, reason: 'journal-unavailable' };
  if (quarantine.kind === 'present') return { ok: false, reason: 'journal-quarantined' };

  const moving = readMoving(view);
  if (moving.kind === 'unavailable') return { ok: false, reason: 'journal-unavailable' };
  if (moving.kind === 'invalid') {
    return { ok: false, reason: moving.reason === 'version' ? 'journal-unavailable' : 'journal-quarantined' };
  }

  const unfinishedFrom = moving.kind === 'present'
    ? moving.entries.filter((item) => item.from === from && isUnfinished(item))
    : [];
  if (unfinishedFrom.some((item) => item.to !== to)) {
    return { ok: false, reason: 'entry-stale' };
  }

  let currentEntry: MovingEntry | null = null;
  if (args.entry !== null) {
    if (moving.kind !== 'present'
        || args.entry.from !== from || args.entry.to !== to
        || args.entry.phase === 'done' || args.entry.phase === 'superseded') {
      return { ok: false, reason: 'entry-stale' };
    }
    currentEntry = moving.entries.find((item) =>
      item.txn === args.entry!.txn && item.from === from && item.to === to) ?? null;
    if (currentEntry === null || !isUnfinished(currentEntry)) {
      return { ok: false, reason: 'entry-stale' };
    }
  } else if (moving.kind === 'present') {
    const candidates = moving.entries.filter((item) =>
      item.from === from && item.to === to && isUnfinished(item));
    if (candidates.length > 1) return { ok: false, reason: 'entry-stale' };
    currentEntry = candidates[0] ?? null;
  }

  let hintBatches: ReturnType<MarkHintPort['unsavedHints']>;
  let unclaimed: ReturnType<MarkHintPort['unclaimedBatch']>;
  let pending: ReturnType<MarkHintPort['pendingBatch']>;
  let adopted: readonly UnsavedMark[];
  let consumed: readonly UnsavedMark[];
  try {
    hintBatches = args.port.unsavedHints();
    unclaimed = args.port.unclaimedBatch();
    pending = args.port.pendingBatch();
    adopted = args.port.adoptedCarry();
    consumed = args.port.pendingConsume();
  } catch {
    return { ok: false, reason: 'port-unavailable' };
  }

  // Seven-source planning takes current-key hints, but unclaimed/pending only
  // from the explicitly named source key below. Do not let collectMarkSources
  // silently add batches bound to some other currently active workspace.
  const snapshotPort: MarkHintPort = {
    unsavedHints: () => hintBatches,
    unclaimedBatch: () => ({ workspaceKey: null, tabs: [] }),
    pendingBatch: () => ({ workspaceKey: null, tabs: [] }),
  };
  let sources: MarkSources;
  try {
    sources = collectMarkSources(args.state, snapshotPort);
  } catch {
    return { ok: false, reason: 'port-unavailable' };
  }

  const fromUnclaimed = unclaimed.workspaceKey === from
    ? unclaimed.tabs.filter((tab: PlanTabLike) => tab.mode === 'live' && tab.hadUnsavedChanges === true)
        .map((tab: PlanTabLike) => ({ projectId: tab.projectId, path: tab.path }))
    : [];
  const fromPending = pending.workspaceKey === from
    ? pending.tabs.filter((tab: PlanTabLike) => tab.mode === 'live' && tab.hadUnsavedChanges === true)
        .map((tab: PlanTabLike) => ({ projectId: tab.projectId, path: tab.path }))
    : [];

  const fromSuppressed = currentEntry !== null && verifyDelivery(currentEntry, toDisk);
  const historicalAll = dedupeMarks([
    ...(fromSuppressed ? [] : (fromDisk.kind === 'present' ? fromDisk.marks : [])),
    ...(toDisk.kind === 'present' ? toDisk.marks : []),
    ...sources.historical,
    ...fromUnclaimed,
    ...fromPending,
  ]);
  const storedCarry = dedupeMarks([
    ...(fromSuppressed ? [] : (fromDisk.kind === 'present' ? fromDisk.carry : [])),
    ...(toDisk.kind === 'present' ? toDisk.carry : []),
  ]);
  const dirty = dedupeMarks(sources.dirty);
  const adoptedCarry = dedupeMarks(adopted);
  const consumedIds = new Set(dedupeMarks(consumed).map(identityOf));
  const keepUnconsumed = (items: readonly UnsavedMark[]) =>
    items.filter((item) => !consumedIds.has(identityOf(item)));

  const unconsumedDirty = keepUnconsumed(dirty);
  const unconsumedHistorical = keepUnconsumed(historicalAll);
  const unconsumedStoredCarry = keepUnconsumed(storedCarry);
  const unconsumedAdoptedCarry = keepUnconsumed(adoptedCarry);
  const plan = planMarkSet({
    dirty: unconsumedDirty,
    historical: unconsumedHistorical,
    storedCarry: unconsumedStoredCarry,
    adoptedCarry: unconsumedAdoptedCarry,
    mode: args.state.workspaceMode,
    alive: args.state.alive,
  });
  const fitted = fitToBudget(plan, (marks, carry) =>
    estimateMigrationRecordLength(to, marks, carry));

  const candidatePool = dedupeMarks([
    ...unconsumedDirty,
    ...unconsumedHistorical,
    ...unconsumedStoredCarry,
    ...unconsumedAdoptedCarry,
  ]);
  const split = partitionMarks(candidatePool, args.state.workspaceMode, args.state.alive);
  const retained = dedupeMarks([...fitted.marks, ...fitted.carry]);
  const retainedIds = new Set(retained.map(identityOf));
  const droppedIds = new Set(split.drop.map(identityOf));
  const deferredIds = new Set(split.deferred.map(identityOf));
  const lost = candidatePool.filter((item) =>
    !retainedIds.has(identityOf(item))
    && !droppedIds.has(identityOf(item))
    && !deferredIds.has(identityOf(item)));
  // Deferred identities are deliberately outside the retained/lost accounting:
  // membership is unknown, so they are neither a safe deletion nor a proven loss.
  const retentionCandidates = candidatePool.filter((item) => !deferredIds.has(identityOf(item)));
  const retentionInput = {
    candidates: retentionCandidates,
    droppedByPolicy: dedupeMarks(split.drop),
  };
  const retention = accountRetention({
    input: retentionCandidates,
    marks: fitted.marks,
    carry: fitted.carry,
    droppedByPolicy: split.drop,
  });
  const digest = digestOf(fitted.marks, fitted.carry, fitted.presentationDegraded);

  return {
    ok: true,
    plan: {
      ...fitted,
      retentionInput,
      retention,
      counts: {
        ...fitted.counts,
        carried: fitted.carry.length,
        notRetained: retention.lost,
      },
      from,
      to,
      digest,
      sourceCount: candidatePool.length,
      fromSuppressed,
      pointer,
      deferred: dedupeMarks(split.deferred),
      droppedByPolicy: dedupeMarks(split.drop),
      lost: dedupeMarks(lost),
      retained,
      planComplete: fitted.refused === null && !fitted.tooLarge
        && retention.complete && split.deferred.length === 0,
      readOnly: true,
    },
  };
}
