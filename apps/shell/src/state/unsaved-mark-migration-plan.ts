/**
 * REL-FINAL-04E-B1: isolated read-only planning and content evidence.
 * No production callers, writes, claims, deletion authority or atomicity.
 * A valid log is a local hint, not an authentication/authorization token.
 */
import {isWorkspaceKey, type StorageLike} from './workspace-persistence.ts';
import {
  MAX_CHAIN, MAX_MARK_ENTRIES, MAX_TXN_LENGTH, digestOf, identityOf,
  readMoving, readPointer, readQuarantine, readUnsavedMarks,
  type MarksRead, type MovingEntry, type UnsavedMark,
} from './unsaved-marks.ts';
import {
  collectMarkSources, fitToBudget, measureMarksLength, planMarkSet,
  type AliveProjects, type KeyedBatch, type MarkHintPort, type MarkPlan,
} from './unsaved-mark-plan.ts';
import type {MarkWriterState} from './unsaved-mark-writer.ts';

const validTxn = (v: unknown): v is string =>
  typeof v === 'string' && v.length <= MAX_TXN_LENGTH && /^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(v);
const isTerminal = (e: MovingEntry): boolean => e.phase === 'done' || e.phase === 'superseded';
const unreadable = (r: MarksRead): boolean => r.kind === 'unavailable' || (r.kind === 'invalid' && !r.writable);
const allMarks = (r: MarksRead): UnsavedMark[] => r.kind === 'present' ? [...r.marks, ...r.carry] : [];
const validDirection = (from: unknown, to: unknown): boolean =>
  isWorkspaceKey(from) && isWorkspaceKey(to) && from !== to;

function matchesDelivery(entry: MovingEntry, target: MarksRead): boolean {
  return validDirection(entry.from, entry.to) && validTxn(entry.txn)
    && typeof entry.digest === 'string' && /^[0-9a-f]{16}$/.test(entry.digest)
    && target.kind === 'present' && target.commit !== null
    && target.commit.digest === entry.digest
    && (target.commit.txn === entry.txn || target.commit.txn === null);
}

/** Content evidence ONLY; caller-supplied entry is not trusted as a logged transaction. */
export function verifyDelivery(storage: StorageLike | null, entry: MovingEntry): boolean {
  if (!validDirection(entry.from, entry.to)) return false;
  return matchesDelivery(entry, readUnsavedMarks(storage, entry.to));
}

type ChainStop = 'end' | 'broken' | 'cycle' | 'truncated';
type ChainFailure = 'invalid-key' | 'no-edge' | 'ambiguous' | 'unreadable' | 'broken'
  | 'quarantined' | 'journal-unreadable';
export type MigrationChain =
  | {ok: true; terminalKey: string; hops: MovingEntry[]; stop: ChainStop; truncated: boolean}
  | {ok: false; reason: ChainFailure};

function soleOutEdge(at: string, entries: readonly MovingEntry[]): MovingEntry | 'none' | 'multi' {
  const out = entries.filter(e => e.from === at && e.phase !== 'superseded');
  if (out.length === 0) return 'none';
  if (new Set(out.map(e=>e.to)).size !== 1) return 'multi';
  // Active cycle takes precedence over history; ties are deterministic.
  return [...out].sort((a,b) => Number(a.phase === 'done') - Number(b.phase === 'done')
    || Date.parse(b.ts) - Date.parse(a.ts) || a.txn.localeCompare(b.txn))[0]!;
}

function verifyHop(storage: StorageLike | null, e: MovingEntry): 'verified' | 'unverified' | 'unreadable' {
  const r = readUnsavedMarks(storage, e.phase === 'done' ? e.from : e.to);
  if (unreadable(r)) return 'unreadable';
  return (e.phase === 'done' ? r.kind === 'absent' : matchesDelivery(e,r))
    ? 'verified' : 'unverified';
}

/** Bounded evidence walk; no terminal record adoption or source deletion. */
export function resolveMigrationChain(storage: StorageLike | null, start: string): MigrationChain {
  if (!isWorkspaceKey(start)) return {ok:false, reason:'invalid-key'};
  const q = readQuarantine(storage);
  if (q.kind !== 'unset') return {ok:false, reason:q.kind === 'present' ? 'quarantined' : 'journal-unreadable'};
  const log = readMoving(storage);
  if (log.kind === 'absent') return {ok:false, reason:'no-edge'};
  if (log.kind !== 'present') return {ok:false, reason:'journal-unreadable'};
  const hops: MovingEntry[] = [], seen = new Set([start]);
  let at = start;
  const stop = (reason: ChainStop): MigrationChain => {
    // Reject observable journal changes during this read-only walk.
    const latest = readMoving(storage);
    if (readQuarantine(storage).kind !== 'unset' || latest.kind !== 'present' || latest.raw !== log.raw)
      return {ok:false,reason:'journal-unreadable'};
    return {ok:true,terminalKey:at,hops,stop:reason,truncated:reason === 'truncated'};
  };
  for (;;) {
    const e = soleOutEdge(at,log.entries);
    if (e === 'none') return hops.length ? stop('end') : {ok:false,reason:'no-edge'};
    if (e === 'multi') return {ok:false,reason:'ambiguous'};
    if (hops.length === MAX_CHAIN) return stop('truncated');
    const result = verifyHop(storage,e);
    if (result === 'unreadable') return {ok:false,reason:'unreadable'};
    if (result === 'unverified') return hops.length ? stop('broken') : {ok:false,reason:'broken'};
    if (seen.has(e.to)) return stop('cycle');
    seen.add(e.to); hops.push({...e}); at=e.to;
  }
}

export interface MigrationPlanPort extends MarkHintPort {
  /** Unlike the current runtime port, carry MUST carry its own source identity. */
  adoptedCarryBatch(): KeyedBatch<UnsavedMark>;
}
export interface MigrationPlanArgs {
  storage: StorageLike | null;
  from: string;
  to: string;
  /** Identifier to look up in actual validated journal, not a caller-made entry. */
  entryTxn: string | null;
  state: MarkWriterState;
  port: MigrationPlanPort;
  alive: AliveProjects;
}
export interface MigrationPlan extends MarkPlan {
  from: string;
  to: string;
  digest: string;
  sourceCount: number;
  fromSuppressed: boolean;
}
type PlanFailure = 'invalid-identity' | 'source-unreadable' | 'target-unreadable'
  | 'pointer-unreadable' | 'journal-unreadable' | 'quarantined' | 'transaction-conflict'
  | 'port-failed' | 'alive-unknown' | 'invalid-mode' | 'capacity' | 'policy-drop';
export type MigrationPlanResult = {ok:true;plan:MigrationPlan} | {ok:false;reason:PlanFailure};

/** Seven source categories, one retention calculation. Never returns deletion authority. */
export function planMarksMigration(args: MigrationPlanArgs): MigrationPlanResult {
  const {storage,from,to,entryTxn,state,port,alive} = args;
  const fail = (reason:PlanFailure):MigrationPlanResult => ({ok:false,reason});
  if (!validDirection(from,to) || state.mode !== 'live' || state.workspaceKey !== to
      || (entryTxn !== null && !validTxn(entryTxn))) return fail('invalid-identity');
  if (state.workspaceMode !== 'legacy' && state.workspaceMode !== 'multi') return fail('invalid-mode');
  // Stricter than legacy rebuild-on-write: invalid records are never a migration source.
  const source = readUnsavedMarks(storage,from);
  if (source.kind !== 'present' && source.kind !== 'absent') return fail('source-unreadable');
  const target = readUnsavedMarks(storage,to);
  if (target.kind !== 'present' && target.kind !== 'absent') return fail('target-unreadable');
  const pointer = readPointer(storage);
  if (pointer.kind !== 'present' && pointer.kind !== 'absent') return fail('pointer-unreadable');
  const q = readQuarantine(storage);
  if (q.kind !== 'unset') return fail(q.kind === 'present' ? 'quarantined' : 'journal-unreadable');
  const log = readMoving(storage);
  if (log.kind !== 'present' && log.kind !== 'absent') return fail('journal-unreadable');
  const entries = log.kind === 'present' ? log.entries : [];
  const active = entries.filter(e=>!isTerminal(e));
  const entry = entryTxn === null ? undefined : active.find(e=>e.txn === entryTxn && e.from === from && e.to === to);
  if (entryTxn !== null && !entry) return fail('transaction-conflict');
  if (active.some(e=>e !== entry && (e.from === from || e.from === to || e.to === from || e.to === to)))
    return fail('transaction-conflict');
  // A source owned by another transaction has not yet been safely released.
  if (source.kind === 'present' && source.commit?.txn !== null) return fail('transaction-conflict');
  if (target.kind === 'present' && target.commit?.txn !== null && target.commit?.txn !== entry?.txn)
    return fail('transaction-conflict');

  const deliveredIds = new Set(allMarks(target).map(identityOf));
  const fromSuppressed = entry !== undefined && matchesDelivery(entry,target)
    && allMarks(source).every(mark=>deliveredIds.has(identityOf(mark)));
  try {
    // Capture each port once; reuse the established independently keyed collector.
    const hints = port.unsavedHints(), unclaimed = port.unclaimedBatch(), pending = port.pendingBatch();
    const adopted = port.adoptedCarryBatch();
    const snapshot:MarkHintPort = {
      unsavedHints:()=>hints, unclaimedBatch:()=>unclaimed, pendingBatch:()=>pending,
    };
    const current = collectMarkSources(state,snapshot);
    const previous = collectMarkSources({workspaceKey:from,tabs:[]},snapshot);
    const adoptedCarry = adopted.workspaceKey === from || adopted.workspaceKey === to ? adopted.tabs : [];
    const historical = [
      ...(fromSuppressed ? [] : source.marks), ...target.marks, ...current.historical, ...previous.historical,
    ];
    const storedCarry = [...(fromSuppressed ? [] : source.carry), ...target.carry];
    const candidates = [...current.dirty,...historical,...storedCarry,...adoptedCarry];
    const plan = planMarkSet({dirty:current.dirty,historical,storedCarry,adoptedCarry,mode:state.workspaceMode,alive});
    if (plan.refused !== null) return fail(plan.refused);
    // B1 cannot authorize policy drops. B2/B3 must resolve confirmed consumption
    // and project-removal policy before any destructive transaction is considered.
    if (plan.retention.droppedByPolicy > 0) return fail('policy-drop');
    // Reserve worst-case txn and savedAt length, not ordinary txn:null sizing.
    const fitted = fitToBudget(plan,(marks,carry)=>measureMarksLength(to,marks,carry,false)+MAX_TXN_LENGTH+16);
    if (!fitted.retention.complete || fitted.tooLarge || fitted.marks.length+fitted.carry.length>MAX_MARK_ENTRIES)
      return fail('capacity');
    // Detect any observable preflight change while ports were sampled.
    const currentSource=readUnsavedMarks(storage,from), currentTarget=readUnsavedMarks(storage,to);
    const currentPointer=readPointer(storage), currentLog=readMoving(storage);
    if (currentSource.kind!==source.kind || currentSource.raw!==source.raw) return fail('source-unreadable');
    if (currentTarget.kind!==target.kind || currentTarget.raw!==target.raw) return fail('target-unreadable');
    if (currentPointer.kind!==pointer.kind || (pointer.kind==='present' && (currentPointer.kind!=='present' || currentPointer.raw!==pointer.raw))) return fail('pointer-unreadable');
    if (readQuarantine(storage).kind!=='unset' || currentLog.kind!==log.kind
        || (log.kind==='present' && (currentLog.kind!=='present' || currentLog.raw!==log.raw))) return fail('journal-unreadable');
    return {ok:true,plan:{...fitted,from,to,fromSuppressed,
      sourceCount:new Set(candidates.map(identityOf)).size,
      digest:digestOf(fitted.marks,fitted.carry,fitted.presentationDegraded)}};
  } catch { return fail('port-failed'); }
}
