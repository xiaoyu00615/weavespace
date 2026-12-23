import type { BottomPanelCapability, BottomPanelInput } from '../../../../packages/contracts/types.ts';
import { normalizeTerminalProjectHint } from '../../../../packages/contracts/terminal-binding.ts';
import type { PageRegionPlacement } from '../../../../packages/contracts/page-regions.ts';
import { parsePageRegionPlacements } from './page-regions.ts';
import type { PluginRuntime } from '../../../../packages/plugin-runtime/index.ts';

export const BOTTOM_PANEL_CAPABILITY = 'workspace.bottom-panel';
export const MAX_BOTTOM_PANELS = 4;
export interface BottomPanelContribution extends BottomPanelCapability {
  readonly owner: string;
  readonly key: string;
  readonly placements?: readonly PageRegionPlacement[];
  /** Internal fail-closed marker; never accepted from plugin payloads. */
  readonly placementError?: boolean;
}
const compare = (a: string,b: string) => a < b ? -1 : a > b ? 1 : 0;

/** One contribution per active owner. Keep the legacy Dock cap separate from per-region allocation. */
export function collectBottomPanels(
  runtime: Pick<PluginRuntime,'providersOf'|'resolveCapability'>,
  scope: 'legacy' | 'page-region' = 'legacy',
): readonly BottomPanelContribution[] {
  const panels: BottomPanelContribution[] = [];
  for (const provider of runtime.providersOf(BOTTOM_PANEL_CAPABILITY)) {
    const {pluginId}=provider;
    if(provider.status!=='ACTIVE'||!provider.capabilities.includes(BOTTOM_PANEL_CAPABILITY))continue;
    try {
      const result = runtime.resolveCapability<unknown>(BOTTOM_PANEL_CAPABILITY,{preferPluginId:pluginId});
      if (!result.ok || result.capability!==BOTTOM_PANEL_CAPABILITY || result.provider.pluginId !== pluginId ||
          result.provider.status!=='ACTIVE' || !result.provider.capabilities.includes(BOTTOM_PANEL_CAPABILITY) ||
          !result.value || typeof result.value !== 'object' || Array.isArray(result.value)) continue;
      const {id,title,order,apiVersion,render} = result.value as Partial<BottomPanelCapability>;
      if (typeof id !== 'string' || !/^[a-z][a-z0-9-]{0,47}$/.test(id)) continue;
      if (typeof title !== 'string' || !title.trim() || title.trim().length > 32) continue;
      if (apiVersion !== 1 || typeof render !== 'function') continue;
      if (typeof order !== 'number' || !Number.isInteger(order) || order < -100 || order > 100) continue;
      let placements: readonly PageRegionPlacement[] | undefined;
      let placementError = false;
      const hasPlacementField = Object.hasOwn(result.value, 'placements') || 'placements' in result.value;
      if (hasPlacementField) {
        const field = Object.getOwnPropertyDescriptor(result.value, 'placements');
        if (!field || !Object.hasOwn(field, 'value') || !field.enumerable) {
          placementError = true;
        } else {
          const parsed = parsePageRegionPlacements(field.value);
          if (parsed) placements = parsed;
          else placementError = true;
        }
      }
      panels.push(Object.freeze({
        id,title:title.trim(),order,apiVersion,render,owner:pluginId,key:pluginId+':'+id,
        ...(placements ? { placements } : {}),
        ...(placementError ? { placementError: true } : {}),
      }));
    } catch {
      // An invalid descriptor cannot prevent another active provider from contributing.
    }
  }
  panels.sort((a,b)=>a.order-b.order || compare(a.key,b.key));
  // Page-region projection applies its own target-specific capacity and placement order.
  return scope==='page-region' ? panels : panels.slice(0,MAX_BOTTOM_PANELS);
}

export function resolveBottomPanelKey(panels: readonly Pick<BottomPanelContribution,'key'>[], requested: string|null): string|null {
  return panels.some(p=>p.key===requested) ? requested : panels[0]?.key ?? null;
}

export function renderBottomPanelSafely(panel: Pick<BottomPanelCapability,'render'>, input: BottomPanelInput): {ok:true;node:unknown}|{ok:false} {
  try {
    const model: {visiblePaneCount:number;activeProjectId?:string} = {visiblePaneCount:input.visiblePaneCount};
    const projectHint = normalizeTerminalProjectHint(input.activeProjectId);
    if (projectHint !== null) model.activeProjectId = projectHint;
    return {ok:true,node:panel.render(Object.freeze(model))};
  } catch {
    return {ok:false};
  }
}
