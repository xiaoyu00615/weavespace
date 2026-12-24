import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { BottomPanelCapability } from '../../../packages/contracts/types.ts';
import { createTerminalClientModule } from '../../../plugins/terminal/client.tsx';
import type { BottomPanelContribution } from '../src/capabilities/bottom-panels';
import { BottomPanelContent } from '../src/components/dock/BottomPanelContent.tsx';

/**
 * T7-2 test fixture: hosts the real TerminalFrame through the production
 * BottomPanelContent -> safe allowlist -> terminal contribution chain. It only
 * switches the non-sensitive activeProjectId hint; it never reads tokens or
 * calls terminal settings APIs itself.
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
  const [activeProjectId, setActiveProjectId] = useState<string | null>('project-b');
  return (
    <div
      data-testid="t72-fixture"
      data-ready="true"
      style={{ position: 'fixed', inset: 0, display: 'flex', flexDirection: 'column', background: '#fff' }}
    >
      <div style={{ flex: '0 0 auto', display: 'flex', flexWrap: 'wrap', gap: '4px', padding: '4px', font: '12px sans-serif' }}>
        <button id="t72-set-a" type="button" onClick={() => setActiveProjectId('project-a')}>project-a</button>
        <button id="t72-set-b" type="button" onClick={() => setActiveProjectId('project-b')}>project-b</button>
        <output data-testid="t72-active-project">{activeProjectId ?? ''}</output>
      </div>
      <div
        data-testid="t72-frame-host"
        style={{ flex: '1 1 auto', minHeight: 0, position: 'relative', overflow: 'hidden' }}
      >
        <BottomPanelContent panel={terminalPanel} visiblePaneCount={1} activeProjectId={activeProjectId} />
      </div>
    </div>
  );
}

const container = document.getElementById('root');
if (!container) throw new Error('missing #root');
createRoot(container).render(<Fixture />);
