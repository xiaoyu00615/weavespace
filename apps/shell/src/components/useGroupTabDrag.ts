import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { KeyboardEvent, MouseEvent, PointerEvent } from 'react';
import { applyGroupTabMove, groupTabAfterAnchor, planGroupTabKeyMove } from '../state/group-tab-move';
import type { GroupTabMove } from '../state/group-tab-move';
import type { WorkspaceState } from '../state/types';
import { instanceOf, type ViewInstanceState } from '../state/workspace-view-instances';

const DRAG_THRESHOLD = 6;
const KEY_DIRECTIONS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']);

type Source = { instance: ViewInstanceState; source: GroupTabMove['source'] };
type Gesture = Source & {
  pointerId: number;
  x: number;
  y: number;
  active: boolean;
  root: HTMLDivElement;
};
type Drop = { target: HTMLElement; edge: 'before' | 'after' | 'tail'; request: GroupTabMove };

function tabSource(state: WorkspaceState, target: EventTarget | null, root: HTMLDivElement): Source | null {
  if (!(target instanceof Element)) return null;
  const label = target.closest<HTMLElement>('[data-tab-drag-view]');
  if (!label || !root.contains(label)) return null;
  const instance = instanceOf(state.viewInstances, label.dataset.tabDragView ?? '');
  if (instance === null || instance.groupId === null) return null;
  return {
    instance,
    source: {
      viewInstanceId: instance.viewInstanceId, docId: instance.docId,
      groupId: instance.groupId, hostViewId: instance.hostViewId,
      workspaceKey: state.workspaceKey, mode: state.mode,
    },
  };
}

export function useGroupTabDrag(
  readState: () => WorkspaceState,
  move: (request: GroupTabMove) => boolean,
) {
  const gesture = useRef<Gesture | null>(null);
  const mark = useRef<{ target: HTMLElement; value: string } | null>(null);
  const suppressClick = useRef(false);
  const restoreFocus = useRef<{ root: HTMLDivElement; id: string } | null>(null);
  const [announcement, setAnnouncement] = useState('');

  function pickTarget(g: Gesture, e: PointerEvent<HTMLDivElement>, state: WorkspaceState): Drop | null {
    const target = g.root.ownerDocument.elementFromPoint(e.clientX, e.clientY)
      ?.closest<HTMLElement>('[data-tab-drop-group]');
    if (!target?.dataset.tabDropGroup || !g.root.contains(target)) return null;
    const toGroupId = target.dataset.tabDropGroup;
    const hoveredId = target.dataset.tabDropBefore;
    let edge: Drop['edge'] = 'tail';
    let beforeViewInstanceId: string | null = null;
    if (hoveredId !== undefined) {
      const rect = target.getBoundingClientRect();
      edge = e.clientX < rect.left + rect.width / 2 ? 'before' : 'after';
      const next = edge === 'before' ? hoveredId : groupTabAfterAnchor(state, toGroupId, hoveredId);
      if (next === undefined) return null;
      beforeViewInstanceId = next;
    }
    return { target, edge, request: { source: g.source, toGroupId, beforeViewInstanceId } };
  }

  function updateMark(next: typeof mark.current) {
    if (mark.current?.target === next?.target && mark.current?.value === next?.value) return;
    mark.current?.target.removeAttribute('data-tab-drop-active');
    mark.current = next;
    next?.target.setAttribute('data-tab-drop-active', next.value);
  }

  function clear(g: Gesture) {
    gesture.current = null;
    updateMark(null);
    g.root.removeAttribute('data-tab-drag-active');
    if (g.root.hasPointerCapture(g.pointerId)) g.root.releasePointerCapture(g.pointerId);
  }

  function finish(request: GroupTabMove, root: HTMLDivElement) {
    const label = readState().tabs.find(t => t.docId === request.source.docId)?.title ?? '标签';
    if (!move(request)) {
      setAnnouncement(`未移动「${label}」：当前位置不支持放置。`);
      return;
    }
    restoreFocus.current = { root, id: request.source.viewInstanceId };
    setAnnouncement(request.toGroupId === request.source.groupId
      ? `已调整「${label}」的标签顺序。` : `已将「${label}」移到另一窗格。`);
  }

  useLayoutEffect(() => {
    const pending = restoreFocus.current;
    if (!pending) return;
    restoreFocus.current = null;
    const label = [...pending.root.querySelectorAll<HTMLElement>('[data-tab-drag-view]')]
      .find(el => el.dataset.tabDragView === pending.id);
    label?.focus({ preventScroll: true });
    label?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  });

  useEffect(() => {
    const cancel = () => {
      const g = gesture.current;
      if (g) clear(g);
    };
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape' && gesture.current?.active) {
        event.preventDefault();
        cancel();
        setAnnouncement('标签移动已取消。');
      }
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('blur', cancel);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('blur', cancel);
      cancel();
    };
  }, []);

  return {
    announcement,
    handlers: {
      onPointerDownCapture(e: PointerEvent<HTMLDivElement>) {
        if (!e.isPrimary || e.button !== 0 || gesture.current) return;
        suppressClick.current = false;
        const source = tabSource(readState(), e.target, e.currentTarget);
        if (source === null) return;
        gesture.current = {
          ...source, pointerId: e.pointerId, x: e.clientX, y: e.clientY, active: false, root: e.currentTarget,
        };
      },
      onPointerMove(e: PointerEvent<HTMLDivElement>) {
        const g = gesture.current;
        if (!g || g.pointerId !== e.pointerId) return;
        if (!g.active) {
          if (Math.hypot(e.clientX - g.x, e.clientY - g.y) < DRAG_THRESHOLD) return;
          g.active = true;
          suppressClick.current = true;
          g.root.setPointerCapture(e.pointerId);
          g.root.setAttribute('data-tab-drag-active', '');
        }
        const state = readState();
        const drop = pickTarget(g, e, state);
        const value = drop && applyGroupTabMove(state, drop.request) !== state ? drop.edge : 'blocked';
        updateMark(drop ? { target: drop.target, value } : null);
      },
      onPointerUp(e: PointerEvent<HTMLDivElement>) {
        const g = gesture.current;
        if (!g || g.pointerId !== e.pointerId) return;
        const state = readState();
        const drop = g.active ? pickTarget(g, e, state) : null;
        clear(g);
        if (!g.active) return;
        // A rebound, removed, or moved instance must never become a different gesture's source.
        if (!drop || instanceOf(state.viewInstances, g.source.viewInstanceId) !== g.instance) {
          setAnnouncement('标签移动已取消。');
          return;
        }
        finish(drop.request, e.currentTarget);
      },
      onPointerLeave(e: PointerEvent<HTMLDivElement>) {
        const g = gesture.current;
        if (g && g.pointerId === e.pointerId && !g.active) clear(g);
      },
      onPointerCancel(e: PointerEvent<HTMLDivElement>) {
        const g = gesture.current;
        if (g && g.pointerId === e.pointerId) clear(g);
      },
      onLostPointerCapture(e: PointerEvent<HTMLDivElement>) {
        const g = gesture.current;
        if (g && g.pointerId === e.pointerId &&
            e.target === g.root && !g.root.hasPointerCapture(g.pointerId)) clear(g);
      },
      onClickCapture(e: MouseEvent<HTMLDivElement>) {
        if (suppressClick.current && e.detail !== 0) {
          suppressClick.current = false;
          e.preventDefault();
          e.stopPropagation();
        }
      },
      onKeyDown(e: KeyboardEvent<HTMLDivElement>) {
        if (!e.altKey || !e.shiftKey || e.ctrlKey || e.metaKey || gesture.current ||
            !KEY_DIRECTIONS.has(e.key)) return;
        const state = readState();
        const current = tabSource(state, e.target, e.currentTarget);
        if (!current) return;
        e.preventDefault();
        e.stopPropagation();
        const request = planGroupTabKeyMove(state, current.source, e.key);
        if (request) finish(request, e.currentTarget);
        else setAnnouncement('该方向没有可移动的位置。');
      },
    },
  };
}
