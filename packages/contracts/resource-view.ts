/** IMG-VIEW-01: identity and UI admission only. A reference is NOT a read grant.
 * The Host still validates the loaded tree anchor and authorizes each read.
 * No mutable document session, buffer, host view or persistence of bytes here.
 */
export interface ProjectResourceReference {
  readonly kind: 'project-resource';
  readonly workspaceKey: string;
  readonly projectId: string;
  readonly path: string;
  readonly anchor: string;
  readonly extension: string;
  readonly providerId: string;
}
export type ResourceReference = ProjectResourceReference;
export interface ResourceViewInstance {
  readonly kind: 'readonly-resource';
  readonly viewInstanceId: string;
  readonly groupId: string;
  readonly reference: ResourceReference;
}
export type PaneViewSubject =
  | {readonly kind: 'document'; readonly docId: string}
  | {readonly kind: 'readonly-resource'; readonly reference: ResourceReference};
export type ResourceOpenPlacement = 'single' | 'current-pane' | 'right' | 'below';

const nonempty = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0 && !value.includes('\0');

/** Copy only declared metadata. Path/anchor are opaque Host inputs, NOT normalized
 * or validated as filesystem authority by this constructor. */
export function projectResourceReference(input: Omit<ProjectResourceReference, 'kind'>): ProjectResourceReference | null {
  if (!input || ![input.workspaceKey,input.projectId,input.path,input.anchor,input.extension,input.providerId].every(nonempty)) return null;
  const extension = input.extension.toLowerCase();
  if (!/^\.[a-z0-9][a-z0-9_-]*$/.test(extension)) return null;
  return Object.freeze({
    kind:'project-resource', workspaceKey:input.workspaceKey, projectId:input.projectId,
    path:input.path, anchor:input.anchor, extension, providerId:input.providerId,
  });
}

/** Exact request identity, including the observed tree anchor. No concatenation
 * ambiguity and no equivalence across a changed anchor, provider or workspace. */
export function resourceRequestKey(ref: ResourceReference): string {
  return JSON.stringify([ref.kind,ref.workspaceKey,ref.projectId,ref.path,ref.anchor,ref.extension,ref.providerId]);
}

export interface ResourceAdmissionSnapshot {
  readonly mode: string;
  readonly workspaceMode: string;
  readonly navKey: string;
  readonly workspaceKey: string | null;
  readonly activeProjectId: string | null;
  readonly projectReady: boolean;
  readonly viewer: null | {
    readonly providerId: string;
    readonly active: boolean;
    readonly acceptsBytes: boolean;
    readonly extensions: readonly string[];
  };
}
/** Local UI precondition only; the read port must re-evaluate it on every
 * asynchronous boundary and still require the existing Host authorization. */
export function admitsProjectResource(ref: ProjectResourceReference, current: ResourceAdmissionSnapshot): boolean {
  const viewer = current.viewer;
  return current.mode === 'live' && current.workspaceMode === 'multi' && current.navKey === 'projects'
    && current.workspaceKey === ref.workspaceKey && current.activeProjectId === ref.projectId
    && current.projectReady && viewer !== null && viewer.active && viewer.acceptsBytes
    && viewer.providerId === ref.providerId && viewer.extensions.includes(ref.extension);
}
