import { useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { BottomPanelCapability } from '../../../packages/contracts/types.ts';
import { createTerminalClientModule } from '../../../plugins/terminal/client.tsx';
import type { BottomPanelContribution } from '../src/capabilities/bottom-panels';
import { BottomPanelContent } from '../src/components/dock/BottomPanelContent.tsx';

/**
 * T7-1 test fixture: drives the production BottomPanelContent -> safe allowlist
 * -> terminal contribution -> TerminalFrame chain. The fixture only switches
 * the non-sensitive activeProjectId hint; it does not rewrite Dock logic,
 * read tokens or call terminal APIs itself.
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
      data-testid="t71-fixture"
      data-ready="true"
      style={{ position: 'fixed', inset: 0, display: 'flex', flexDirection: 'column', background: '#fff' }}
    >
      <div style={{ flex: '0 0 auto', display: 'flex', flexWrap: 'wrap', gap: '4px', padding: '4px', font: '12px sans-serif' }}>
        <button id="t71-set-a" type="button" onClick={() => setActiveProjectId('project-a')}>project-a</button>
        <button id="t71-set-b" type="button" onClick={() => setActiveProjectId('project-b')}>project-b</button>
        <button id="t71-set-missing" type="button" onClick={() => setActiveProjectId('missing-project-t71')}>missing-project</button>
        <button id="t71-set-invalid" type="button" onClick={() => setActiveProjectId('../invalid/path')}>invalid-hint</button>
        <button id="t71-set-null" type="button" onClick={() => setActiveProjectId(null)}>no-project</button>
        <output data-testid="t71-active-project">{activeProjectId ?? ''}</output>
      </div>
      <div
        data-testid="t71-frame-host"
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
