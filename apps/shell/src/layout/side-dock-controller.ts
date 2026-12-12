/** Host-owned visual preferences; the workspace reducer alone owns active collapse. */
import type { WorkspaceAction } from '../state/types.ts';
import type { createSideDockLayoutStore, SideDockLayoutTicket } from './side-dock-persistence.ts';

export interface SideDockSnapshot {
  readonly selectedKey: string | null;
  readonly preferredWidth: number;
  /** Rotate on ownership/admission boundaries to cancel in-progress pointer gestures. */
  readonly generation: number;
}
export interface SideDockControllerPort {
  store: ReturnType<typeof createSideDockLayoutStore>;
  identity(): string;
  collapsed(): boolean;
  restoreCollapsed(value: boolean): void;
  /** Preserve legacy V1 UI-only behavior outside Multi mode. */
  resetUnverifiedCollapse?(): boolean;
  onUnavailable?(): void;
}
export type SideDockController = ReturnType<typeof createSideDockController>;
const PANEL_KEY = /^[a-z][a-z0-9.-]{2,100}:[a-z][a-z0-9-]{0,47}$/;
export function createSideDockController(port: SideDockControllerPort) {
  let identity = port.identity();
  let value: SideDockSnapshot = Object.freeze({selectedKey:null,preferredWidth:300,generation:0});
  let ticket: SideDockLayoutTicket | null = null;
  let explicit = false;
  // The requested owner is durable; a rendered fallback never becomes a preference.
  let preferredKey: string | null = null;
  let explicitCollapse: boolean | undefined;
  let resetPending = true;
  let restorePending = false;
  let notifying = false;
  const listeners = new Set<()=>void>();
  function update(selectedKey: string|null, preferredWidth: number, rotate = false) {
    if (!rotate && value.selectedKey === selectedKey && value.preferredWidth === preferredWidth) return;
    value = Object.freeze({selectedKey,preferredWidth,generation:value.generation+(rotate?1:0)});
    if (notifying) return;
    notifying = true;
    try { for (const fn of [...listeners]) { try { fn(); } catch { /* observer only */ } } }
    finally { notifying = false; }
  }
  function syncIdentity() {
    const now = port.identity();
    if (now !== identity) {
      identity = now;
      port.store.invalidate();
      ticket = null; explicit = false; explicitCollapse = undefined; preferredKey = null;
      resetPending = true; restorePending = false;
      update(null,300,true);
      return false;
    }
    if (ticket && !port.store.isCurrent(ticket)) {
      ticket = null;
      update(value.selectedKey,value.preferredWidth,true);
      return false;
    }
    return true;
  }
  function restore(value: boolean) {
    if (port.collapsed() !== value) port.restoreCollapsed(value);
  }
  function refresh() {
    syncIdentity();
    const next = port.store.refresh();
    if (next && ticket !== next) {
      ticket = next;
      const hydrate = !explicit;
      if (hydrate) preferredKey = next.layout.selectedKey;
      update(hydrate?next.layout.selectedKey:value.selectedKey,hydrate?next.layout.preferredWidth:value.preferredWidth,true);
      resetPending = false; restorePending = false;
      restore(explicitCollapse ?? (hydrate?next.layout.collapsed:port.collapsed()));
    } else if (next && restorePending) {
      restorePending = false;
      restore(explicitCollapse ?? next.layout.collapsed);
    } else if (!next && (resetPending || restorePending)) {
      resetPending = false; restorePending = false;
      if (port.resetUnverifiedCollapse?.() !== false) restore(explicitCollapse ?? true);
    }
  }
  function persist() {
    if (!ticket) return;
    const out = port.store.commit(ticket,{selectedKey:preferredKey,preferredWidth:value.preferredWidth,collapsed:port.collapsed()});
    if (out === 'written') ticket = port.store.refresh();
    else if (out === 'stale') { ticket = null; update(value.selectedKey,value.preferredWidth,true); }
    else if (out === 'unavailable') port.onUnavailable?.();
  }
  function observeCommit(action: WorkspaceAction) {
    syncIdentity();
    // Never dispatch from the synchronous store observer. Refresh is scheduled by the host.
    if (action.type === 'TOGGLE_AUX') {
      explicit = true; explicitCollapse = port.collapsed();
      resetPending = false;
      persist();
    } else if (action.type === 'HYDRATE_UI') {
      restorePending = true;
    }
  }
  function select(key:string|null, user:boolean, origin:SideDockSnapshot):boolean {
    if (!syncIdentity() || origin !== value || (key !== null && !PANEL_KEY.test(key))) return false;
    if (user) { explicit = true; preferredKey = key; }
    update(key,value.preferredWidth);
    if (user) persist();
    return true;
  }
  function resize(width:number,origin:SideDockSnapshot):boolean {
    if (!syncIdentity() || origin !== value || !Number.isFinite(width)) return false;
    explicit = true;
    update(value.selectedKey,Math.max(160,Math.min(720,Math.round(width))));
    persist();
    return true;
  }
  return {
    snapshot:()=>value,
    subscribe(fn:()=>void){listeners.add(fn);return ()=>{listeners.delete(fn);};},
    refresh,observeCommit,select,resize,
    invalidate(){port.store.invalidate();ticket=null;update(value.selectedKey,value.preferredWidth,true);},
  };
}
