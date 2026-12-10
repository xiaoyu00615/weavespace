import type { ContextPanelCapability, ContextPanelInput } from '../../../../packages/contracts/types.ts';
import type { PluginRuntime } from '../../../../packages/plugin-runtime/index.ts';

export const CONTEXT_PANEL_CAPABILITY = 'workspace.context-panel';
export const MAX_CONTEXT_PANELS = 4;

export interface ContextPanelContribution extends ContextPanelCapability {
  readonly owner: string;
  readonly key: string;
}

const compareKey = (a: string, b: string): number => a < b ? -1 : a > b ? 1 : 0;

/** One provider-owned contribution per active, declared implementation; only the Shell trusts this code. */
export function collectContextPanels(
  runtime: Pick<PluginRuntime, 'providersOf' | 'resolveCapability'>,
): readonly ContextPanelContribution[] {
  const panels: ContextPanelContribution[] = [];
  for (const { pluginId } of runtime.providersOf(CONTEXT_PANEL_CAPABILITY)) {
    // The resolver's normal fallback is correct for file viewers, not for owner-bound slots.
    const result = runtime.resolveCapability<unknown>(CONTEXT_PANEL_CAPABILITY, { preferPluginId: pluginId });
    if (!result.ok || result.provider.pluginId !== pluginId || !result.value || typeof result.value !== 'object') continue;
    try {
      const { id, title, apiVersion, order, render } = result.value as Partial<ContextPanelCapability>;
      if (typeof id !== 'string' || !/^[a-z][a-z0-9-]{0,47}$/.test(id)) continue;
      if (typeof title !== 'string' || !title.trim() || title.trim().length > 32) continue;
      if (apiVersion !== 1 || typeof render !== 'function') continue;
      if (typeof order !== 'number' || !Number.isInteger(order) || order < -100 || order > 100) continue;
      panels.push({ id, title: title.trim(), apiVersion, order, render, owner: pluginId, key: `${pluginId}:${id}` });
    } catch {
      // A malformed built-in descriptor must not hide other contributions.
    }
  }
  return panels.sort((a, b) => a.order - b.order || compareKey(a.key, b.key)).slice(0, MAX_CONTEXT_PANELS);
}

export function renderContextPanelSafely(
  panel: Pick<ContextPanelCapability, 'render'>,
  input: ContextPanelInput,
): { ok: true; node: unknown } | { ok: false } {
  try {
    // Rebuild an allowlisted, immutable view model. This is not sandboxing.
    const model = Object.freeze({ visiblePaneCount: input.visiblePaneCount });
    return { ok: true, node: panel.render(model) };
  } catch {
    return { ok: false };
  }
}
