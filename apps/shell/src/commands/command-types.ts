import type { NavKey, WorkspaceState } from '../state/types.ts';

/** Shell-only UI contract, deliberately not Core CommandBus or a plugin permission. */
export type CommandId =
  | 'navigate.projects' | 'navigate.trash' | 'navigate.plugins' | 'navigate.diagnostics'
  | 'layout.navigation' | 'layout.project-sidebar' | 'layout.context-panel';
export type CommandScope = Pick<WorkspaceState, 'navKey' | 'navCollapsed' | 'treeCollapsed' | 'auxCollapsed'> & { readonly diagnosticsAvailable?: boolean; readonly trashAvailable?: boolean; readonly projectWorkbenchAvailable?: boolean };
export type CommandAction =
  | { type: 'SET_NAV_KEY'; key: NavKey }
  | { type: 'TOGGLE_NAV' } | { type: 'TOGGLE_TREE' } | { type: 'TOGGLE_AUX' };
export interface WorkbenchCommand {
  readonly id: CommandId;
  readonly label: string;
  readonly aliases: readonly string[];
  readonly enabled: boolean;
  readonly reason?: string;
}
export interface PaletteKey {
  readonly key: string;
  readonly ctrlKey: boolean;
  readonly metaKey: boolean;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
  readonly repeat: boolean;
  readonly isComposing: boolean;
  readonly defaultPrevented: boolean;
  readonly keyCode: number;
}
