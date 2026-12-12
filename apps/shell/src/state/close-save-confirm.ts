import type { WorkspaceState } from './types.ts';

export type SaveBeforeCloseOutcome = 'saved' | 'dismissed' | 'blocked' | 'stale';

export interface SaveBeforeCloseOptions {
  readonly docId: string;
  readonly expectedLifecycle: number;
  getState(): WorkspaceState;
  confirm(): boolean;
  save(docId: string): Promise<void>;
}

/**
 * A live dirty document can only close after a user-approved, confirmed disk save.
 * A resolved save call alone does not prove the latest buffer was committed or that
 * the document identity is still the same.
 */
export async function saveBeforeClose(
  options: SaveBeforeCloseOptions,
): Promise<SaveBeforeCloseOutcome> {
  const before = options.getState();
  if ((before.docLifecycle[options.docId] ?? 0) !== options.expectedLifecycle) return 'stale';
  const initial = before.tabs.find((tab) => tab.docId === options.docId);
  if (!initial || initial.mode !== 'live' || !initial.dirty) return 'blocked';
  if (!options.confirm()) return 'dismissed';

  try {
    await options.save(options.docId);
  } catch {
    return 'blocked';
  }

  const after = options.getState();
  if ((after.docLifecycle[options.docId] ?? 0) !== options.expectedLifecycle) return 'stale';
  const saved = after.tabs.find((tab) => tab.docId === options.docId);
  if (!saved || saved.mode !== 'live' || saved.dirty || saved.saving || saved.lastStatus !== 'COMMITTED') {
    return 'blocked';
  }
  return 'saved';
}
