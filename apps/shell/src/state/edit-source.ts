/** A UI action's origin. Position is checked at admission; it is not the lifetime of an instance. */
import type { WorkspaceState } from './types.ts';
import {hasSelectedPaneResource} from '../resource-views/workspace-resource-state.ts';
import {paneIsPresented} from './pane-presentation.ts';
import { captureOwnership, verifyOwnership, type ViewOwnership } from './view-lifecycle.ts';
import { visibleGroupIds } from './workspace-view-groups.ts';
import type { ViewInstanceState } from './workspace-view-instances.ts';

export interface EditSource {
  readonly owner: ViewOwnership;
  readonly instance: ViewInstanceState;
}

export function captureEditSource(
  state: WorkspaceState,
  docId: string,
  viewInstanceId: string,
): EditSource | null {
  const instance = state.viewInstances[viewInstanceId];
  if (!instance || instance.docId !== docId || instance.groupId === null) return null;
  const owner = captureOwnership(state, docId, instance.groupId);
  return owner ? { owner, instance } : null;
}

function currentInstance(state: WorkspaceState, docId: string, source: EditSource): ViewInstanceState | null {
  if (source.owner.docId !== docId || !verifyOwnership(source.owner, state).owned) return null;
  const current = state.viewInstances[source.instance.viewInstanceId];
  if (!current || current.docId !== docId || current.groupId === null) return null;
  if (current.hostViewId !== source.instance.hostViewId) return null;
  // An unbound instance has no Host identity to distinguish a same-ID replacement.
  if (current.hostViewId === null && current !== source.instance) return null;
  if (!visibleGroupIds(state.layoutTree).includes(current.groupId)) return null;
  if (!state.viewGroups[current.groupId]?.viewInstanceIds.includes(current.viewInstanceId)) return null;
  return current;
}

export function admitsEditSource(
  state: WorkspaceState,
  docId: string,
  source: EditSource,
  purpose: 'edit' | 'save',
): boolean {
  const current = currentInstance(state, docId, source);
  if (!current || current.groupId === null || current.groupId !== source.owner.groupId) return false;
  const group = state.viewGroups[current.groupId];
  if (state.navKey !== 'projects' || !paneIsPresented(state,current.groupId) || group.activeViewInstanceId !== current.viewInstanceId || hasSelectedPaneResource(state,current.groupId)) return false;
  return purpose === 'edit' ? group.mode === 'editor' : state.focusedGroupId === current.groupId;
}

/** An admitted input may outlive a focus change or a move, but may never use a sibling's binding. */
export function hostViewForEditSource(state: WorkspaceState, docId: string, source: EditSource): string | null {
  return currentInstance(state, docId, source)?.hostViewId ?? null;
}
