import type { BottomPanelCapability } from '../../packages/contracts/types.ts';
import type { PluginModule } from '../../packages/plugin-runtime/index.ts';
import { WORKBENCH_PANEL_IDENTITIES, WORKBENCH_BOTTOM_PLACEMENTS } from '../../packages/contracts/project-workbench-regions.ts';
import { TerminalFrame } from './ui/terminal-frame.tsx';

/** Inert contribution; the Terminal tab only embeds the isolated terminal page. */
export function createTerminalClientModule(): PluginModule {
  const panel: BottomPanelCapability = {
    id: WORKBENCH_PANEL_IDENTITIES.terminal.contributionLocalId,
    title: '终端',
    order: 10,
    apiVersion: 1,
    placements: WORKBENCH_BOTTOM_PLACEMENTS,
    render: (input) => <TerminalFrame activeProjectId={input.activeProjectId} />,
  };
  return { capabilities: { 'workspace.bottom-panel': panel } };
}
