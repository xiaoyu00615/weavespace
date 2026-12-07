import type { ContextPanelCapability } from '../../packages/contracts/types.ts';
import type { PluginModule } from '../../packages/plugin-runtime/index.ts';

export function createWorkspaceSummaryClientModule(): PluginModule {
  const panel: ContextPanelCapability = {
    id: 'pane-summary',
    apiVersion: 1,
    title: '窗格概览',
    order: 0,
    render: ({ visiblePaneCount }) => (
      <p className="aux__note">可见窗格：{visiblePaneCount} 个</p>
    ),
  };
  return { capabilities: { 'workspace.context-panel': panel } };
}
