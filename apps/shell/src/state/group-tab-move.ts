import type { WorkspaceState } from './types.ts';
import { groupOf, visibleGroupIds } from './workspace-view-groups.ts';
import { assignGroup, instanceFor, instanceOf } from './workspace-view-instances.ts';

/** The source's identity at pointer-down; do not infer ownership from the DOM. */
export interface GroupTabMove {
  source: {
    viewInstanceId: string;
    docId: string;
    groupId: string;
    hostViewId: string | null;
    workspaceKey: string | null;
    mode: WorkspaceState['mode'];
  };
  toGroupId: string;
  beforeViewInstanceId: string | null;
}

/** No document/session/host actions. Rejected and cancelled gestures are identity updates. */
export function applyGroupTabMove(state: WorkspaceState, move: GroupTabMove): WorkspaceState {
  const { source, toGroupId, beforeViewInstanceId } = move;
  if (state.mode !== source.mode || state.workspaceKey !== source.workspaceKey) return state;
  const visible = visibleGroupIds(state.layoutTree);
  if (!visible.includes(source.groupId) || !visible.includes(toGroupId)) return state;
  const from = groupOf(state.viewGroups, source.groupId);
  const to = groupOf(state.viewGroups, toGroupId);
  const id = source.viewInstanceId;
  const instance = instanceOf(state.viewInstances, id);
  if (!from || !to || !instance ||
      instance.docId !== source.docId || instance.groupId !== source.groupId ||
      instance.hostViewId !== source.hostViewId) return state;
  if (instance.hostViewId !== null && state.retiredViewIds.includes(instance.hostViewId)) return state;
  const doc = state.tabs.find(t => t.docId === instance.docId);
  const index = from.viewInstanceIds.indexOf(id);
  if (!doc || index < 0 || beforeViewInstanceId === id) return state;

  const cross = from !== to;
  // Never close/merge a second view of the same document or move an in-flight live binding.
  if (cross && (instanceFor(state.viewInstances, to.groupId, doc.docId) !== null ||
      to.viewInstanceIds.includes(id) || (doc.mode === 'live' && instance.hostViewId === null))) return state;
  if (beforeViewInstanceId !== null &&
      (instanceOf(state.viewInstances, beforeViewInstanceId)?.groupId !== to.groupId ||
       !to.viewInstanceIds.includes(beforeViewInstanceId))) return state;

  const remaining = from.viewInstanceIds.filter(v => v !== id);
  if (remaining.length !== from.viewInstanceIds.length - 1) return state;
  const target = cross ? [...to.viewInstanceIds] : remaining;
  const insertAt = beforeViewInstanceId === null ? target.length : target.indexOf(beforeViewInstanceId);
  if (insertAt < 0 || (!cross && index === insertAt)) return state;
  target.splice(insertAt, 0, id);

  if (!cross) {
    return { ...state, viewGroups: { ...state.viewGroups, [from.groupId]: { ...from, viewInstanceIds: target } } };
  }
  return {
    ...state,
    focusedGroupId: to.groupId,
    viewInstances: assignGroup(state.viewInstances, id, to.groupId),
    viewGroups: {
      ...state.viewGroups,
      [from.groupId]: {
        ...from, viewInstanceIds: remaining,
        activeViewInstanceId: from.activeViewInstanceId === id
          ? (remaining[index] ?? remaining[index - 1] ?? null)
          : from.activeViewInstanceId,
      },
      [to.groupId]: { ...to, viewInstanceIds: target, activeViewInstanceId: id },
    },
  };
}
