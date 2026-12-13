import type { PreferenceStorage } from '../preferences/workbench-preferences.ts';
import { isSafeRelativePath } from './workspace-persistence.ts';
import type { OpenedDocRow } from './group-tabs.ts';

export const OPENED_ORDER_PREFIX = 'ws:preferences:v1:opened-order:';
const LIMIT = 128;
const MAX_BYTES = 65536;
export interface OpenedOrderScope {
  readonly workspaceKey: string;
  readonly epoch: number;
  readonly identityRevision: number;
}
type Row = Pick<OpenedDocRow, 'docId' | 'mode' | 'projectId' | 'path'>;
function validKey(key: unknown): key is string {
  if (typeof key !== 'string' || key.length > 4096) return false;
  try {
    const p: unknown = JSON.parse(key);
    return Array.isArray(p) && p.length === 2 && typeof p[0] === 'string' &&
      p[0].length <= 128 && isSafeRelativePath(p[0]) && !p[0].includes('/') &&
      isSafeRelativePath(p[1]) && JSON.stringify(p) === key;
  } catch { return false; }
}
export function openedOrderKey(row: Row): string {
  return row.mode === 'live' && row.projectId !== null
    ? JSON.stringify([row.projectId, row.path]) : 'session:' + row.docId;
}
export function sameOpenedScope(a: OpenedOrderScope | null, b: OpenedOrderScope | null): boolean {
  return a !== null && b !== null && a.workspaceKey === b.workspaceKey &&
    a.epoch === b.epoch && a.identityRevision === b.identityRevision;
}
function recordKey(scope: OpenedOrderScope | null): string | null {
  return scope && /^[a-f0-9]{64}$/.test(scope.workspaceKey) ? OPENED_ORDER_PREFIX + scope.workspaceKey : null;
}
/** Rank only existing rows. Never reopen a document, alter a group, or discard a draft. */
export function orderOpenedRows<T extends Row>(rows: readonly T[], order: readonly string[]): T[] {
  const rank = new Map(order.map((key, i) => [key, i]));
  return [...rows].sort((a, b) => (rank.get(openedOrderKey(a)) ?? Infinity) - (rank.get(openedOrderKey(b)) ?? Infinity));
}
export function moveOpenedRow<T extends Row>(rows: readonly T[], sourceId: string, beforeId: string | null): T[] | null {
  const source = rows.find(row => row.docId === sourceId);
  if (!source || beforeId === sourceId || new Set(rows.map(r => r.docId)).size !== rows.length) return null;
  const next = rows.filter(row => row !== source);
  const index = beforeId === null ? next.length : next.findIndex(row => row.docId === beforeId);
  if (index < 0) return null;
  next.splice(index, 0, source);
  return next.every((row, i) => row === rows[i]) ? null : next;
}
export function readOpenedOrder(storage: PreferenceStorage | null, scope: OpenedOrderScope | null): string[] {
  const key = recordKey(scope);
  if (!storage || !key) return [];
  try {
    const raw = storage.getItem(key);
    if (!raw || raw.length > MAX_BYTES) return [];
    const p = JSON.parse(raw);
    if (!p || Object.keys(p).length !== 3 || p.version !== 1 || p.workspaceKey !== scope!.workspaceKey ||
        !Array.isArray(p.order) || p.order.length > LIMIT || !p.order.every(validKey) ||
        new Set(p.order).size !== p.order.length) return [];
    return p.order;
  } catch { return []; }
}
export function writeOpenedOrder(storage: PreferenceStorage | null, start: OpenedOrderScope | null,
  current: OpenedOrderScope | null, order: readonly string[]): boolean {
  const key = recordKey(current);
  if (!storage || !key || !sameOpenedScope(start, current) || order.length > LIMIT ||
      !order.every(validKey) || new Set(order).size !== order.length) return false;
  const raw = JSON.stringify({ version: 1, workspaceKey: current!.workspaceKey, order });
  if (raw.length > MAX_BYTES) return false;
  try { storage.setItem(key, raw); return true; } catch { return false; }
}
