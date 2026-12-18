import type { BottomPanelCapability } from '../../packages/contracts/types.ts';
import type { PluginModule } from '../../packages/plugin-runtime/index.ts';
import { WORKBENCH_PANEL_IDENTITIES, WORKBENCH_BOTTOM_PLACEMENTS } from '../../packages/contracts/project-workbench-regions.ts';

/** Presentation-only contribution; Shell decides if the view is visible. */
export function createTerminalClientModule(
  render: BottomPanelCapability['render'] = () => '终端执行功能尚未开放',
): PluginModule {
  const panel: BottomPanelCapability = {
    id: WORKBENCH_PANEL_IDENTITIES.terminal.contributionLocalId,
    title: '终端',
    order: 10,
    apiVersion: 1,
    placements: WORKBENCH_BOTTOM_PLACEMENTS,
    render,
  };
  return { capabilities: { 'workspace.bottom-panel': panel } };
}
