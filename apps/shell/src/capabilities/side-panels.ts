import type { SidePanelCapability, SidePanelInput } from '../../../../packages/contracts/types.ts';
import type { PageRegionPlacement } from '../../../../packages/contracts/page-regions.ts';
import { parsePageRegionPlacements } from './page-regions.ts';
import type { PluginRuntime } from '../../../../packages/plugin-runtime/index.ts';
import { CONTEXT_PANEL_CAPABILITY } from './context-panels.ts';

export const SIDE_PANEL_CAPABILITY = 'workspace.side-panel';

export interface SidePanelContribution extends SidePanelCapability {
  readonly owner: string;
  readonly key: string;
  readonly source: 'native' | 'legacy';
  readonly placements?: readonly PageRegionPlacement[];
  /** Internal fail-closed marker; never accepted from plugin payloads. */
  readonly placementError?: boolean;
}

type RuntimePort = Pick<PluginRuntime, 'providersOf' | 'resolveCapability'>;
const compareKey = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0;

/**
 * Collect one panel per active declared owner, independently of the legacy
 * collector's display cap. A native declaration is authoritative for its owner,
 * even if its implementation fails validation. Viewer-style fallback is unsafe
 * for owner-bound slots. Neither collection nor validation calls render().
 */
export function collectSidePanels(runtime: RuntimePort): readonly SidePanelContribution[] {
  const owners = new Map<string, { capability: string; source: 'native' | 'legacy' }>();
  // Collect native declarations first, including declarations without an implementation.
  for (const [capability, source] of [
    [SIDE_PANEL_CAPABILITY, 'native'],
    [CONTEXT_PANEL_CAPABILITY, 'legacy'],
  ] as const) {
    for (const provider of runtime.providersOf(capability)) {
      if (provider.status !== 'ACTIVE' || !provider.capabilities.includes(capability)) continue;
      if (!owners.has(provider.pluginId)) owners.set(provider.pluginId, { capability, source });
    }
  }

  const panels: SidePanelContribution[] = [];
  for (const [owner, { capability, source }] of owners) {
    try {
      // Keep resolution inside the same per-owner failure boundary as descriptor reads.
      const result = runtime.resolveCapability<unknown>(capability, { preferPluginId: owner });
      if (!result.ok || result.capability !== capability || result.provider.pluginId !== owner
          || result.provider.status !== 'ACTIVE' || !result.provider.capabilities.includes(capability)) continue;
      const value = result.value;
      if (value === null || typeof value !== 'object' || Array.isArray(value)) continue;
      const { id, title, order, apiVersion, render } = value as Partial<SidePanelCapability>;
      if (typeof id !== 'string' || !/^[a-z][a-z0-9-]{0,47}$/.test(id)) continue;
      if (typeof title !== 'string' || !title.trim() || title.trim().length > 32) continue;
      if (typeof order !== 'number' || !Number.isInteger(order) || order < -100 || order > 100) continue;
      if (apiVersion !== 1 || typeof render !== 'function') continue;
      let placements: readonly PageRegionPlacement[] | undefined;
      let placementError = false;
      const hasPlacementField = Object.hasOwn(value, 'placements') || 'placements' in value;
      if (hasPlacementField) {
        const field = Object.getOwnPropertyDescriptor(value, 'placements');
        if (source !== 'native' || !field || !Object.hasOwn(field, 'value') || !field.enumerable) {
          placementError = true;
        } else {
          const parsed = parsePageRegionPlacements(field.value);
          if (parsed) placements = parsed;
          else placementError = true;
        }
      }
      panels.push(Object.freeze({
        owner, key: owner + ':' + id, source, id, title: title.trim(), order, apiVersion, render,
        ...(placements ? { placements } : {}),
        ...(placementError ? { placementError: true } : {}),
      }));
    } catch {
      // Do not expose arbitrary plugin errors or substitute another owner's implementation.
    }
  }
  return Object.freeze(panels.sort((a, b) => a.order - b.order || compareKey(a.key, b.key)));
}

export function resolveSidePanelKey(
  panels: readonly Pick<SidePanelContribution, 'key'>[],
  requested: string | null,
): string | null {
  return panels.some(panel => panel.key === requested) ? requested : panels[0]?.key ?? null;
}

/** Rebuild a minimal immutable view model; contain synchronous errors, not untrusted code. */
export function renderSidePanelSafely(
  panel: Pick<SidePanelContribution, 'render'>,
  input: SidePanelInput,
): { ok: true; node: unknown } | { ok: false } {
  try {
    return { ok: true, node: panel.render(Object.freeze({ visiblePaneCount: input.visiblePaneCount, ...(typeof input.openSettings==='function'?{openSettings:input.openSettings}:{}) })) };
  } catch {
    return { ok: false };
  }
}
