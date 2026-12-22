import type { TerminalSession } from '../terminal-client.ts';
import { terminalPhaseLabel } from '../terminal-input.ts';

export interface SessionTabsProps {
  readonly sessions: readonly TerminalSession[];
  readonly activeSessionId: string | null;
  readonly busySessionId: string | null;
  readonly onSelect: (sessionId: string) => void;
  readonly onClose: (session: TerminalSession) => void;
}

export function SessionTabs(props: SessionTabsProps) {
  if (props.sessions.length === 0) return null;
  return (
    <div className="ws-terminal__tabs" role="tablist" aria-label="终端会话">
      {props.sessions.map((session) => {
        const active = session.sessionId === props.activeSessionId;
        const removable = session.phase === 'closed' || session.phase === 'failed';
        const label = `${session.profileLabel} · ${session.projectLabel} · ${terminalPhaseLabel(session.phase, session.faulted)}`;
        const closeLabel = removable ? '移除会话' : '关闭会话';
        const closeDisabled = props.busySessionId === session.sessionId || session.phase === 'closing';
        return (
          <div
            key={session.sessionId}
            className="ws-terminal__tab-wrap"
            data-phase={session.phase}
            data-active={active ? 'true' : 'false'}
          >
            <button
              type="button"
              role="tab"
              id={'terminal-tab-' + session.sessionId}
              aria-controls={'terminal-pane-' + session.sessionId}
              aria-selected={active}
              className="ws-terminal__tab"
              data-testid="terminal-session-tab"
              data-session-id={session.sessionId}
              title={label}
              onClick={() => props.onSelect(session.sessionId)}
            >
              <span className="ws-terminal__dot" data-phase={session.phase} aria-hidden="true" />
              <span className="ws-terminal__tab-text">{label}</span>
            </button>
            <button
              type="button"
              className="ws-terminal__tab-close"
              data-testid="terminal-session-close"
              aria-label={closeLabel}
              title={closeLabel}
              disabled={closeDisabled}
              onClick={() => props.onClose(session)}
            >
              ×
            </button>
          </div>
        );
      })}
    </div>
  );
}
