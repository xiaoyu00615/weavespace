import type { SidePanelCapability } from '../../packages/contracts/types.ts';
import type { PluginModule } from '../../packages/plugin-runtime/index.ts';
import { SummaryPanel } from './panels/summary-panel.tsx';
export function createWorkspaceSummaryClientModule(): PluginModule {
  const panel: SidePanelCapability = {
    id:'pane-summary', apiVersion:1, title:'窗格概览', order:0,
    render:({visiblePaneCount})=><SummaryPanel visiblePaneCount={visiblePaneCount}/>,
  };
  return {capabilities:{'workspace.side-panel':panel}};
}
