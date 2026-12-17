import type { BottomPanelCapability } from '../../packages/contracts/types.ts';
import type { PluginModule } from '../../packages/plugin-runtime/index.ts';
import {WORKBENCH_PANEL_IDENTITIES,WORKBENCH_BOTTOM_PLACEMENTS} from '../../packages/contracts/project-workbench-regions.ts';
import { DockStatusPanel } from './panels/status-panel.tsx';

export function createDockStatusClientModule(): PluginModule {
  const panel: BottomPanelCapability = {
    id:WORKBENCH_PANEL_IDENTITIES.dockStatus.contributionLocalId, title:'工作区状态', order:0, apiVersion:1,
    placements:WORKBENCH_BOTTOM_PLACEMENTS,
    render: ({visiblePaneCount}) => <DockStatusPanel visiblePaneCount={visiblePaneCount} />,
  };
  return {capabilities:{'workspace.bottom-panel':panel}};
}
