import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { createShellCapabilityRegistry } from '../src/capabilities/registry';
import { createPluginPreferenceStore } from '../src/preferences/workbench-preferences.ts';
import { TerminalFrame } from '../../../plugins/terminal/ui/terminal-frame.tsx';

/**
 * T6-4 test fixture: real Shell registry + real preference store + real
 * TerminalFrame + real Host guard fetch (no injected guard). Buttons only drive
 * the same production `setEnabled` / iframe mount paths used by the Dock.
 */
const registry = createShellCapabilityRegistry({
  preferences: createPluginPreferenceStore(window.localStorage)
});

function Fixture() {
  const [ready, setReady] = useState(false);
  const [revision, setRevision] = useState(0);
  const [frameShown, setFrameShown] = useState(true);
  const [frameKey, setFrameKey] = useState(0);
  const [lastAction, setLastAction] = useState('none');
  const [busy, setBusy] = useState(false);
  const [compact, setCompact] = useState(false);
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
      data-testid="t64-fixture"
      data-ready={ready ? 'true' : 'false'}
      data-active={active ? 'true' : 'false'}
      data-revision={revision}
      style={{ position: 'fixed', inset: 0, display: 'flex', flexDirection: 'column', background: '#fff' }}
    >
      <div className="t64-toolbar" style={{ flex: '0 0 auto', display: 'flex', flexWrap: 'wrap', gap: '4px', padding: '4px', font: '12px sans-serif' }}>
        <button id="t64-enable" type="button" disabled={busy} onClick={() => { void apply(true); }}>enable</button>
        <button id="t64-disable" type="button" disabled={busy} onClick={() => { void apply(false); }}>disable</button>
        <button id="t64-toggle-frame" type="button" onClick={() => setFrameShown((value) => !value)}>toggle-frame</button>
        <button id="t64-remount-frame" type="button" onClick={() => setFrameKey((value) => value + 1)}>remount-frame</button>
        <button id="t64-compact" type="button" onClick={() => setCompact((value) => !value)}>compact</button>
        <output data-testid="t64-active">{active ? 'true' : 'false'}</output>
        <output data-testid="t64-busy">{busy ? 'true' : 'false'}</output>
        <output data-testid="t64-guard-result">{lastAction}</output>
      </div>
      <div
        data-testid="t64-frame-host"
        data-compact={compact ? 'true' : 'false'}
        style={compact
          ? { width: '360px', height: '88px', flex: '0 0 auto', overflow: 'hidden', border: '1px solid #999' }
          : { flex: '1 1 auto', minHeight: 0, position: 'relative', overflow: 'hidden' }}
      >
        {ready && active && frameShown ? <TerminalFrame key={frameKey} /> : null}
      </div>
    </div>
  );
}

const container = document.getElementById('root');
if (!container) throw new Error('missing #root');
createRoot(container).render(<Fixture />);
