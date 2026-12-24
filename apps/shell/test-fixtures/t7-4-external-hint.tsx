import { createRoot } from 'react-dom/client';
import type { BottomPanelCapability } from '../../../packages/contracts/types.ts';
import { createTerminalClientModule } from '../../../plugins/terminal/client.tsx';
import type { BottomPanelContribution } from '../src/capabilities/bottom-panels';
import { BottomPanelContent } from '../src/components/dock/BottomPanelContent.tsx';

/**
 * T7-4 test fixture: hosts the real terminal page through the production
 * BottomPanelContent -> safe allowlist -> terminal contribution -> TerminalFrame
 * chain. It only supplies the non-sensitive active project hint (project-a);
 * it never reads tokens, calls terminal APIs or stores anything itself.
 */
const terminalModule = createTerminalClientModule() as unknown as {
  capabilities: { 'workspace.bottom-panel': BottomPanelCapability };
};
const capability = terminalModule.capabilities['workspace.bottom-panel'];
const terminalPanel: BottomPanelContribution = {
  ...capability,
  owner: 'weavespace.terminal',
  key: 'weavespace.terminal:terminal'
};

function Fixture() {
  return (
    <div
      data-testid="t74-fixture"
      data-ready="true"
      style={{ position: 'fixed', inset: 0, display: 'flex', flexDirection: 'column', background: '#fff' }}
    >
      <div
        data-testid="t74-frame-host"
        style={{ flex: '1 1 auto', minHeight: 0, position: 'relative', overflow: 'hidden' }}
      >
        <BottomPanelContent panel={terminalPanel} visiblePaneCount={1} activeProjectId="project-a" />
      </div>
    </div>
  );
}

const container = document.getElementById('root');
if (!container) throw new Error('missing #root');
createRoot(container).render(<Fixture />);
