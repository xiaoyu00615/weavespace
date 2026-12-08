/** Side Dock preferences only. No document data or authority is stored here. */
import { isWorkspaceKey } from '../state/workspace-persistence.ts';

export interface SideDockScope {
  readonly workspaceKey: string;
  readonly epoch: number;
  readonly identityRevision: number;
}
export interface SideDockLayout {
  readonly selectedKey: string | null;
  readonly preferredWidth: number;
  readonly collapsed: boolean;
}
export interface SideDockLayoutTicket {
  readonly scope: SideDockScope;
  readonly layout: SideDockLayout;
}
export type SideDockWriteOutcome = 'written' | 'unchanged' | 'stale' | 'invalid' | 'unavailable';
export interface SideDockPersistencePort {
  storage: { getItem(key: string): string | null; setItem(key: string, value: string): void } | null;
  /** Must return live, independently verified ownership, never a cached render snapshot. */
  scope(): SideDockScope | null;
  legacyCollapsed(workspaceKey: string): boolean | undefined;
}

export const SIDE_DOCK_LAYOUT_PREFIX = 'ws:side-dock:v1:';
const DEFAULT_LAYOUT: SideDockLayout = Object.freeze({selectedKey:null,preferredWidth:300,collapsed:true});
const PANEL_KEY = /^[a-z][a-z0-9.-]{2,100}:[a-z][a-z0-9-]{0,47}$/;
const isRevision = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
function objectOf(value: unknown): Record<string, unknown> | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null;
  return value as Record<string,unknown>;
}
function exactKeys(row: Record<string,unknown>, expected: readonly string[]): boolean {
  const keys = Reflect.ownKeys(row);
  return keys.length === expected.length && expected.every(key => Object.prototype.hasOwnProperty.call(row,key));
}
function decodeLayout(value: unknown): SideDockLayout | null {
  const row = objectOf(value);
  if (!row || !exactKeys(row,['selectedKey','preferredWidth','collapsed'])) return null;
  const {selectedKey,preferredWidth,collapsed} = row;
  if (!(selectedKey === null || (typeof selectedKey === 'string' && PANEL_KEY.test(selectedKey)))) return null;
  if (typeof preferredWidth !== 'number' || !Number.isInteger(preferredWidth) || preferredWidth < 160 || preferredWidth > 720) return null;
  if (typeof collapsed !== 'boolean') return null;
  return Object.freeze({selectedKey,preferredWidth,collapsed});
}
function decodeRecord(raw: string, key: string): SideDockLayout | null {
  if (raw.length > 2048) return null;
  try {
    const row = objectOf(JSON.parse(raw));
    if (!row || !exactKeys(row,['version','workspaceKey','selectedKey','preferredWidth','collapsed']) ||
        row.version !== 1 || row.workspaceKey !== key) return null;
    return decodeLayout({selectedKey:row.selectedKey,preferredWidth:row.preferredWidth,collapsed:row.collapsed});
  } catch { return null; }
}
function sameScope(a: SideDockScope | null,b: SideDockScope | null): boolean {
  return a !== null && b !== null && a.workspaceKey === b.workspaceKey &&
    a.epoch === b.epoch && a.identityRevision === b.identityRevision;
}
function sameLayout(a: SideDockLayout,b: SideDockLayout): boolean {
  return a.selectedKey === b.selectedKey && a.preferredWidth === b.preferredWidth && a.collapsed === b.collapsed;
}
function ticketFor(scope: SideDockScope, layout: SideDockLayout): SideDockLayoutTicket {
  return Object.freeze({scope,layout});
}

export function createSideDockLayoutStore(port: SideDockPersistencePort) {
  let current: SideDockLayoutTicket | null = null;
  function readScope(): SideDockScope | null {
    try {
      const raw = port.scope();
      if (!raw) return null;
      const {workspaceKey,epoch,identityRevision} = raw;
      if (!isWorkspaceKey(workspaceKey) || !isRevision(epoch) || !isRevision(identityRevision)) return null;
      return Object.freeze({workspaceKey,epoch,identityRevision});
    } catch { return null; }
  }
  function refresh(): SideDockLayoutTicket | null {
    const scope = readScope();
    if (!scope || !port.storage) { current = null; return null; }
    if (current && sameScope(current.scope,scope)) return current;
    current = null;
    try {
      const raw = port.storage.getItem(SIDE_DOCK_LAYOUT_PREFIX+scope.workspaceKey);
      let layout: SideDockLayout | null;
      if (raw === null) {
        if (!sameScope(scope,readScope())) return null;
        const legacy = port.legacyCollapsed(scope.workspaceKey);
        layout = Object.freeze({...DEFAULT_LAYOUT,collapsed:typeof legacy === 'boolean' ? legacy : DEFAULT_LAYOUT.collapsed});
      } else {
        layout = decodeRecord(raw,scope.workspaceKey);
      }
      if (!layout || !sameScope(scope,readScope())) return null;
      current = ticketFor(scope,layout);
      return current;
    } catch { return null; }
  }
  function commit(ticket: SideDockLayoutTicket, candidate: SideDockLayout): SideDockWriteOutcome {
    const scope = readScope();
    if (current && !sameScope(current.scope,scope)) current = null;
    if (!current || ticket !== current || !scope) return 'stale';
    let layout: SideDockLayout | null;
    try { layout = decodeLayout(candidate); } catch { return 'invalid'; }
    if (!layout) return 'invalid';
    if (!sameScope(scope,readScope()) || current !== ticket) { current = null; return 'stale'; }
    if (sameLayout(ticket.layout,layout)) return 'unchanged';
    if (!port.storage) { current = null; return 'unavailable'; }
    try {
      // Narrow synchronous storage port: no awaits between authority recheck and write.
      // This is not a cross-tab compare-and-swap protocol.
      port.storage.setItem(SIDE_DOCK_LAYOUT_PREFIX+scope.workspaceKey,JSON.stringify({version:1,workspaceKey:scope.workspaceKey,...layout}));
      current = ticketFor(scope,layout);
      return 'written';
    } catch { return 'unavailable'; }
  }
  /** Only checks the live port; it never reads or writes Storage. */
  function isCurrent(ticket: SideDockLayoutTicket): boolean {
    const scope = readScope();
    if (current && !sameScope(current.scope,scope)) current = null;
    return current !== null && current === ticket;
  }
  return {refresh,commit,isCurrent,invalidate(){current=null;}};
}
