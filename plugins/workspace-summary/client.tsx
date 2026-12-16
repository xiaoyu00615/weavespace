import type { SidePanelCapability } from '../../packages/contracts/types.ts';
import type { PluginModule } from '../../packages/plugin-runtime/index.ts';
import {WORKBENCH_SIDE_PLACEMENTS} from '../../packages/contracts/project-workbench-regions.ts';
import { SummaryPanel } from './panels/summary-panel.tsx';
export function createWorkspaceSummaryClientModule(): PluginModule {
  const panel: SidePanelCapability = {
    id:'pane-summary', apiVersion:1, title:'窗格概览', order:0,
    placements:WORKBENCH_SIDE_PLACEMENTS,
    render:({visiblePaneCount})=><SummaryPanel visiblePaneCount={visiblePaneCount}/>,
  };
  return {capabilities:{'workspace.side-panel':panel}};
}
