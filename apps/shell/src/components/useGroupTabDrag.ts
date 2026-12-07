import { useEffect, useRef } from 'react';
import type { MouseEvent, PointerEvent } from 'react';
import type { GroupTabMove } from '../state/group-tab-move';
import type { WorkspaceState } from '../state/types';
import { instanceOf, type ViewInstanceState } from '../state/workspace-view-instances';

const DRAG_THRESHOLD = 6;
type Gesture = {
  pointerId: number;
  x: number;
  y: number;
  active: boolean;
  instance: ViewInstanceState;
  source: GroupTabMove['source'];
  root: HTMLDivElement;
};

export function useGroupTabDrag(
  readState: () => WorkspaceState,
  move: (request: GroupTabMove) => boolean,
) {
  const gesture = useRef<Gesture | null>(null);
  const mark = useRef<HTMLElement | null>(null);
  const suppressClick = useRef(false);

  function pickTarget(g: Gesture, e: PointerEvent<HTMLDivElement>): HTMLElement | null {
    const target = g.root.ownerDocument.elementFromPoint(e.clientX, e.clientY)
      ?.closest<HTMLElement>('[data-tab-drop-group]');
    return target && g.root.contains(target) ? target : null;
  }

  function clear(g: Gesture) {
    gesture.current = null;
    mark.current?.removeAttribute('data-tab-drop-active');
    mark.current = null;
    g.root.removeAttribute('data-tab-drag-active');
    if (g.root.hasPointerCapture(g.pointerId)) g.root.releasePointerCapture(g.pointerId);
  }

  useEffect(() => {
    const cancel = () => {
      const g = gesture.current;
      if (g) clear(g);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && gesture.current?.active) {
        event.preventDefault();
        cancel();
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
    onPointerDownCapture(e: PointerEvent<HTMLDivElement>) {
      if (!e.isPrimary || e.button !== 0 || gesture.current) return;
      suppressClick.current = false;
      if (!(e.target instanceof Element)) return;
      const label = e.target.closest<HTMLElement>('[data-tab-drag-view]');
      if (!label || !e.currentTarget.contains(label)) return;
      const state = readState();
      const instance = instanceOf(state.viewInstances, label.dataset.tabDragView ?? '');
      if (instance === null || instance.groupId === null) return;
      gesture.current = {
        pointerId: e.pointerId, x: e.clientX, y: e.clientY, active: false,
        instance,
        source: {
          viewInstanceId: instance.viewInstanceId, docId: instance.docId,
          groupId: instance.groupId, hostViewId: instance.hostViewId,
          workspaceKey: state.workspaceKey, mode: state.mode,
        },
        root: e.currentTarget,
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
      const target = pickTarget(g, e);
      if (target === mark.current) return;
      mark.current?.removeAttribute('data-tab-drop-active');
      mark.current = target;
      target?.setAttribute('data-tab-drop-active', '');
    },
    onPointerUp(e: PointerEvent<HTMLDivElement>) {
      const g = gesture.current;
      if (!g || g.pointerId !== e.pointerId) return;
      const target = g.active ? pickTarget(g, e) : null;
      clear(g);
      if (!target?.dataset.tabDropGroup) return;
      // If the instance was rebound, removed, or moved during the gesture, discard it.
      if (instanceOf(readState().viewInstances, g.source.viewInstanceId) !== g.instance) return;
      move({
        source: g.source,
        toGroupId: target.dataset.tabDropGroup,
        beforeViewInstanceId: target.dataset.tabDropBefore ?? null,
      });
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
  };
}
