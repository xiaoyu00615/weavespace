import type { TerminalProfileId } from '../../../packages/contracts/terminal.ts';
import './terminal-dock-panel.css';

const profiles: readonly Readonly<{ id: TerminalProfileId; title: string }>[] = [
  { id: 'cmd', title: 'CMD' },
  { id: 'windows-powershell-5.1', title: 'Windows PowerShell 5.1' },
  { id: 'powershell-7', title: 'PowerShell 7' },
];

/** The render-only Dock contribution. No profile discovery, Host or OS port. */
export function TerminalDockPanel() {
  return (
    <section className="ws-terminal-dock" aria-label="终端面板" data-terminal-state="not-connected">
      <header className="ws-terminal-dock__bar">
        <div className="ws-terminal-dock__controls">
          <label className="ws-terminal-dock__profile">
            <span>Shell 类型</span>
            <select aria-label="Shell 类型" disabled>
              {profiles.map(({id,title}) => <option key={id} value={id}>{title}</option>)}
            </select>
          </label>
          <button type="button" aria-label="新建终端会话" disabled>
            <svg viewBox="0 0 16 16" width="16" height="16" aria-hidden="true"><path d="M4 8h8M8 4v8" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round"/></svg>
          </button>
        </div>
        <span className="ws-terminal-dock__badge">执行未开放</span>
      </header>
      <div className="ws-terminal-dock__empty">
        <strong>没有终端会话</strong>
        <span>终端尚未连接本机执行服务，不能运行命令。</span>
      </div>
    </section>
  );
}
