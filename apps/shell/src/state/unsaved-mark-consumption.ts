/**
 * Same-key consumption after an explicit clean open or verified save.
 * No migration, no forced cleanup, no cross-window CAS claim.
 */
import { isWorkspaceKey, type StorageLike } from './workspace-persistence.ts';
import { identityOf, readUnsavedMarks, readMoving, readQuarantine, readPointer,
  writeMarksRecord, writePointer, clearPointerIfOurs, unsavedMarkKey, type UnsavedMark } from './unsaved-marks.ts';

export interface MarkReceipt { readonly workspaceKey: string; readonly raw: string; }
export function captureMarkReceipt(storage: StorageLike | null, workspaceKey: string | null): MarkReceipt | null {
  if (!isWorkspaceKey(workspaceKey)) return null;
  const record = readUnsavedMarks(storage, workspaceKey);
  return record.kind === 'present' && record.commit?.txn === null && record.raw !== null
    ? Object.freeze({ workspaceKey, raw: record.raw }) : null;
}

export function consumeConfirmedMark(storage: StorageLike | null, receipt: MarkReceipt | null, mark: UnsavedMark): boolean {
  if (!storage || !receipt || !isWorkspaceKey(receipt.workspaceKey)) return false;
  const key = receipt.workspaceKey, storageKey = unsavedMarkKey(key);
  const stored = readUnsavedMarks(storage, key);
  if (stored.kind !== 'present' || stored.raw !== receipt.raw || stored.commit?.txn !== null) return false;
  if (readQuarantine(storage).kind !== 'unset') return false;
  const journal = readMoving(storage);
  if (journal.kind !== 'absent' && journal.kind !== 'present') return false;
  if (journal.kind === 'present' && journal.entries.some(e=>e.phase !== 'done' && e.phase !== 'superseded')) return false;
  const id = identityOf(mark);
  const marks = stored.marks.filter(m=>identityOf(m)!==id);
  const carry = stored.carry.filter(m=>identityOf(m)!==id);
  if (marks.length === stored.marks.length && carry.length === stored.carry.length) return false;
  const pointer = readPointer(storage);
  if (pointer.kind === 'unavailable' || pointer.kind === 'invalid') return false;
  const guard = () => {
    if (storageKey === null || storage.getItem(storageKey) !== receipt.raw) throw new Error('mark receipt stale');
  };
  const checked: StorageLike = {
    getItem: k=>storage.getItem(k),
    setItem: (k,v)=>{ if(k===storageKey)guard(); storage.setItem(k,v); },
    removeItem: k=>{ if(k===storageKey)guard(); storage.removeItem(k); },
  };
  const result = writeMarksRecord(checked,key,{marks,carry,degraded:stored.degraded},{txn:null});
  if (!result.ok || !result.verified) return false;
  // Do not replace another workspace's global hint pointer during consumption.
  const latest = readPointer(storage);
  if (pointer.kind === 'present' && pointer.workspaceKey === key
      && latest.kind === 'present' && latest.raw === pointer.raw) {
    if (result.removed) clearPointerIfOurs(storage,key);
    else writePointer(storage,key,result.digest,{mode:pointer.mode,projects:pointer.projects});
  }
  return true;
}
