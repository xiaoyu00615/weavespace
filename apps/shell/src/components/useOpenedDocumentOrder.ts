import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { PointerEvent, MouseEvent, KeyboardEvent } from 'react';
import { useDocumentActions } from '../state/DocumentActionsContext';
import { useWorkspace } from '../state/WorkspaceContext';
import { openedDocuments, type OpenedDocRow } from '../state/group-tabs';
import { getBrowserPreferenceStorage } from '../preferences/workbench-preferences.ts';
import { openedOrderKey, orderOpenedRows, moveOpenedRow, readOpenedOrder, writeOpenedOrder,
  sameOpenedScope, type OpenedOrderScope } from '../state/opened-document-order.ts';
import { structureWorldProblem, type StructureWorld } from '../state/structure-ownership.ts';

type Gesture = {
  root: HTMLDivElement; pointerId: number; x: number; y: number; active: boolean;
  docId: string; key: string; sessionId: string | null; world: StructureWorld;
  scope: OpenedOrderScope | null;
};
export function useOpenedDocumentOrder(projectedRows: readonly OpenedDocRow[]) {
  const { state, getState, dispatch } = useWorkspace();
  const actions = useDocumentActions();
  const dock = useSyncExternalStore(actions.sideDock.subscribe, actions.sideDock.snapshot);
  const [order, setOrder] = useState<string[]>([]);
  const [announcement, setAnnouncement] = useState('');
  const orderRef = useRef<string[]>([]);
  const scopeRef = useRef<OpenedOrderScope | null>(null);
  const worldRef = useRef<StructureWorld | null>(null);
  const gesture = useRef<Gesture | null>(null);
  const mark = useRef<HTMLElement | null>(null);
  const suppressClick = useRef(false);
  const focusNext = useRef<{ root: HTMLDivElement; docId: string } | null>(null);
  const update = (next: string[]) => { orderRef.current = next; setOrder(next); };
  const clearMark = () => { mark.current?.removeAttribute('data-doc-drop-active'); mark.current = null; };
  const cancel = () => {
    const g = gesture.current;
    gesture.current = null;
    clearMark();
    if (!g) return;
    g.root.removeAttribute('data-doc-drag-active');
    if (g.root.hasPointerCapture(g.pointerId)) g.root.releasePointerCapture(g.pointerId);
  };

  useLayoutEffect(() => {
    const world = actions.structureWorld();
    const scope = actions.openedOrderScope();
    if (!worldRef.current || structureWorldProblem(worldRef.current, world)) {
      worldRef.current = world;
      scopeRef.current = null;
      cancel();
      update([]);
      setAnnouncement('');
    }
    if (scope && !sameOpenedScope(scopeRef.current, scope)) {
      scopeRef.current = scope;
      cancel();
      update(readOpenedOrder(getBrowserPreferenceStorage(), scope));
    } else if (!scope && scopeRef.current) {
      scopeRef.current = null;
      cancel();
      update([]);
    }
    if (state.navKey !== 'projects') cancel();
  }, [actions, state.mode, state.workspaceMode, state.workspaceKey, state.navKey, state.tabs, dock.generation]);

  useLayoutEffect(() => {
    const next = focusNext.current;
    if (!next) return;
    focusNext.current = null;
    const label = [...next.root.querySelectorAll<HTMLButtonElement>('[data-doc-order-id]')]
      .find(el => el.dataset.docOrderId === next.docId);
    if (label) {
      label.focus({ preventScroll: true });
      const outer = next.root.getBoundingClientRect(), inner = label.getBoundingClientRect();
      if (inner.left < outer.left) next.root.scrollLeft += inner.left - outer.left;
      else if (inner.right > outer.right) next.root.scrollLeft += inner.right - outer.right;
    }
  });

  useEffect(() => {
    const escape = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape' && gesture.current?.active) {
        e.preventDefault();
        cancel();
        setAnnouncement('文档排序已取消。');
      }
    };
    window.addEventListener('keydown', escape);
    window.addEventListener('blur', cancel);
    return () => { window.removeEventListener('keydown', escape); window.removeEventListener('blur', cancel); cancel(); };
  }, []);

  function source(root: HTMLDivElement, target: EventTarget | null) {
    if (!(target instanceof Element)) return null;
    const button = target.closest<HTMLElement>('[data-doc-order-id]');
    if (!button || !root.contains(button)) return null;
    const tab = getState().tabs.find(t => t.docId === button.dataset.docOrderId);
    return tab ?? null;
  }
  function targetAt(root: HTMLDivElement, x: number, y: number) {
    const rect = root.getBoundingClientRect();
    if (x < rect.left || x > rect.right || y < rect.top || y > rect.bottom) return null;
    const hit = root.ownerDocument.elementFromPoint(x,y)?.closest<HTMLElement>('[data-doc-order-id]');
    const rows = orderOpenedRows(openedDocuments(getState()), orderRef.current);
    if (hit && root.contains(hit)) {
      const idx = rows.findIndex(r => r.docId === hit.dataset.docOrderId);
      if (idx < 0) return null;
      const bounds = hit.getBoundingClientRect();
      const after = x >= bounds.left + bounds.width/2;
      return { before: after ? rows[idx+1]?.docId ?? null : rows[idx].docId, mark: hit, edge: after ? 'after' : 'before' };
    }
    return { before: null, mark: root, edge: 'tail' };
  }
  function commit(docId: string, before: string | null, root: HTMLDivElement, start: OpenedOrderScope | null) {
    const rows = orderOpenedRows(openedDocuments(getState()), orderRef.current);
    const next = moveOpenedRow(rows, docId, before);
    if (!next) return;
    const keys = next.map(openedOrderKey);
    update(keys);
    const saved = writeOpenedOrder(getBrowserPreferenceStorage(), start, actions.openedOrderScope(), keys);
    setAnnouncement(saved ? '已保存顶部文档顺序。' : '已调整文档顺序；本次未能持久化。');
    if (!saved && getState().mode === 'live') dispatch({ type: 'NOTICE', message: '文档顺序仅在当前页面生效（工作区尚未核验或本地存储不可用）' });
    focusNext.current = { root, docId };
  }
  return {
    rows: orderOpenedRows(projectedRows, order), announcement,
    handlers: {
      onPointerDown(e: PointerEvent<HTMLDivElement>) {
        if (!e.isPrimary || e.button !== 0 || gesture.current) return;
        suppressClick.current = false;
        const tab = source(e.currentTarget, e.target);
        if (!tab) return;
        gesture.current = { root: e.currentTarget, pointerId: e.pointerId, x:e.clientX,y:e.clientY,active:false,
          docId:tab.docId,key:openedOrderKey(tab),sessionId:tab.sessionId,world:actions.structureWorld(),scope:actions.openedOrderScope() };
        // Capture only after the drag threshold so ordinary quick-select remains a click.
      },
      onPointerMove(e: PointerEvent<HTMLDivElement>) {
        const g = gesture.current;
        if (!g || g.pointerId !== e.pointerId) return;
        if (!g.active) {
          if (Math.hypot(e.clientX-g.x,e.clientY-g.y)<6) return;
          g.active=true; suppressClick.current=true;
          g.root.setPointerCapture(g.pointerId);
          g.root.setAttribute('data-doc-drag-active','');
        }
        const rect=g.root.getBoundingClientRect();
        if (e.clientX>=rect.left && e.clientX<=rect.right && e.clientY>=rect.top && e.clientY<=rect.bottom) {
          if(e.clientX<rect.left+24) g.root.scrollLeft-=18;
          else if(e.clientX>rect.right-24) g.root.scrollLeft+=18;
        }
        const drop=targetAt(g.root,e.clientX,e.clientY);
        clearMark();
        if(drop){mark.current=drop.mark;drop.mark.setAttribute('data-doc-drop-active',drop.edge);}
      },
      onPointerUp(e: PointerEvent<HTMLDivElement>) {
        const g=gesture.current;
        if(!g||g.pointerId!==e.pointerId)return;
        const drop=g.active?targetAt(g.root,e.clientX,e.clientY):null;
        cancel();
        if(!g.active||!drop)return;
        const tab=getState().tabs.find(t=>t.docId===g.docId);
        const scope=actions.openedOrderScope();
        if(!tab||tab.sessionId!==g.sessionId||openedOrderKey(tab)!==g.key||
          structureWorldProblem(g.world,actions.structureWorld())||
          (g.scope!==null||scope!==null)&&!sameOpenedScope(g.scope,scope)) {
          setAnnouncement('文档状态已变化，排序已取消。');return;
        }
        commit(g.docId,drop.before,g.root,g.scope);
      },
      onPointerLeave(e: PointerEvent<HTMLDivElement>) { if(gesture.current?.pointerId===e.pointerId&&!gesture.current.active)cancel(); },
      onPointerCancel(e: PointerEvent<HTMLDivElement>) { if(gesture.current?.pointerId===e.pointerId)cancel(); },
      onLostPointerCapture(e: PointerEvent<HTMLDivElement>) { if(gesture.current?.pointerId===e.pointerId)cancel(); },
      onClickCapture(e: MouseEvent<HTMLDivElement>) {
        if(suppressClick.current&&e.detail!==0){suppressClick.current=false;e.preventDefault();e.stopPropagation();}
      },
      onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
        if(!e.altKey||!e.shiftKey||e.ctrlKey||e.metaKey||e.nativeEvent.isComposing||
          !['ArrowLeft','ArrowRight'].includes(e.key)||gesture.current)return;
        const tab=source(e.currentTarget,e.target);if(!tab)return;
        e.preventDefault();e.stopPropagation();
        const rows=orderOpenedRows(openedDocuments(getState()),orderRef.current);
        const i=rows.findIndex(r=>r.docId===tab.docId);
        if(e.key==='ArrowLeft'&&i>0)commit(tab.docId,rows[i-1].docId,e.currentTarget,actions.openedOrderScope());
        else if(e.key==='ArrowRight'&&i>=0&&i<rows.length-1)commit(tab.docId,rows[i+2]?.docId??null,e.currentTarget,actions.openedOrderScope());
      },
    },
  };
}
