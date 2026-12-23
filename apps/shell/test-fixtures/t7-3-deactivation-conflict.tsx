import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import type { BottomPanelCapability } from '../../../packages/contracts/types.ts';
import { createTerminalClientModule } from '../../../plugins/terminal/client.tsx';
import type { BottomPanelContribution } from '../src/capabilities/bottom-panels';
import { createShellCapabilityRegistry } from '../src/capabilities/registry';
import { BottomPanelContent } from '../src/components/dock/BottomPanelContent.tsx';
import { createPluginPreferenceStore } from '../src/preferences/workbench-preferences.ts';

/**
 * T7-3 fixture: real Shell registry + real preference store + real Host guard
 * fetch (no injected guard) + production BottomPanelContent/project hint path
 * to the real TerminalFrame/terminal page. Buttons only drive the same
 * production setEnabled / iframe mount paths; the test controls Host approval
 * and PTY cleanup timing through trusted injected Host ports, never through
 * renderer requests or a bridge.
 */
const registry = createShellCapabilityRegistry({
  preferences: createPluginPreferenceStore(window.localStorage)
});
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
  const [ready, setReady] = useState(false);
  const [revision, setRevision] = useState(0);
  const [activeProjectId, setActiveProjectId] = useState<string | null>('project-b');
  const [busy, setBusy] = useState(false);
  const [lastAction, setLastAction] = useState('none');
  const active = registry.isActive('weavespace.terminal');

  useEffect(() => {
    let alive = true;
    void registry.start().then(() => {
      if (alive) {
        setReady(true);
        setRevision((value) => value + 1);
      }
    });
    return () => { alive = false; };
  }, []);

  async function apply(enabled: boolean): Promise<void> {
    if (busy) return;
    setBusy(true);
    try {
      const result = await registry.setEnabled('weavespace.terminal', enabled);
      setLastAction(JSON.stringify(result));
    } catch (error) {
      setLastAction(JSON.stringify({ ok: false, errorCode: 'ERR_FIXTURE_THROW', reason: String(error) }));
    } finally {
      setBusy(false);
      setRevision((value) => value + 1);
    }
  }

  return (
    <div
      data-testid="t73-fixture"
      data-ready={ready ? 'true' : 'false'}
      data-active={active ? 'true' : 'false'}
      data-revision={revision}
      style={{ position: 'fixed', inset: 0, display: 'flex', flexDirection: 'column', background: '#fff' }}
    >
      <div style={{ flex: '0 0 auto', display: 'flex', flexWrap: 'wrap', gap: '4px', padding: '4px', font: '12px sans-serif' }}>
        <button id="t73-enable" type="button" disabled={busy} onClick={() => { void apply(true); }}>enable</button>
        <button id="t73-disable" type="button" disabled={busy} onClick={() => { void apply(false); }}>disable</button>
        <button id="t73-set-a" type="button" onClick={() => setActiveProjectId('project-a')}>project-a</button>
        <button id="t73-set-b" type="button" onClick={() => setActiveProjectId('project-b')}>project-b</button>
        <output data-testid="t73-active">{active ? 'true' : 'false'}</output>
        <output data-testid="t73-busy">{busy ? 'true' : 'false'}</output>
        <output data-testid="t73-project">{activeProjectId ?? ''}</output>
        <output data-testid="t73-guard-result">{lastAction}</output>
      </div>
      <div
        data-testid="t73-frame-host"
        style={{ flex: '1 1 auto', minHeight: 0, position: 'relative', overflow: 'hidden' }}
      >
        {ready && active
          ? <BottomPanelContent panel={terminalPanel} visiblePaneCount={1} activeProjectId={activeProjectId} />
          : null}
      </div>
    </div>
  );
}

const container = document.getElementById('root');
if (!container) throw new Error('missing #root');
createRoot(container).render(<Fixture />);
