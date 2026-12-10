import type { BottomPanelCapability } from '../../packages/contracts/types.ts';
import type { PluginModule } from '../../packages/plugin-runtime/index.ts';
import { DockStatusPanel } from './panels/status-panel.tsx';

export function createDockStatusClientModule(): PluginModule {
  const panel: BottomPanelCapability = {
    id:'workspace-status', title:'工作区状态', order:0, apiVersion:1,
    render: ({visiblePaneCount}) => <DockStatusPanel visiblePaneCount={visiblePaneCount} />,
  };
  return {capabilities:{'workspace.bottom-panel':panel}};
}
