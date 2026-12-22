import {
  TERMINAL_COPY, terminalPhaseLabel, type TerminalUiPhase
} from '../terminal-input.ts';

export interface StatusBarProps {
  readonly notice: string | null;
  readonly phase: TerminalUiPhase | null;
  readonly faulted: boolean;
  readonly gap: boolean;
  readonly cleanupUnconfirmed: boolean;
  readonly reconnecting: boolean;
  readonly approvalClosed: boolean;
}

export function StatusBar(props: StatusBarProps) {
  const mainText = props.notice ?? (props.phase ? terminalPhaseLabel(props.phase, props.faulted) : '');
  return (
    <footer className="ws-terminal__status" data-testid="terminal-status" role="status" aria-live="polite">
      <span className="ws-terminal__status-main">{mainText}</span>
      {props.reconnecting ? (
        <span className="ws-terminal__notice" data-testid="terminal-reconnect-notice">
          {TERMINAL_COPY.reconnectNotice}
        </span>
      ) : null}
      {props.gap ? (
        <span className="ws-terminal__notice" data-testid="terminal-gap-notice">
          {TERMINAL_COPY.gapNotice}
        </span>
      ) : null}
      {props.approvalClosed ? (
        <span className="ws-terminal__notice" data-testid="terminal-approval-closed">
          {TERMINAL_COPY.approvalClosedNotice}
        </span>
      ) : null}
      {props.cleanupUnconfirmed ? (
        <span className="ws-terminal__warning" data-testid="terminal-cleanup-warning">
          {TERMINAL_COPY.cleanupWarning}
        </span>
      ) : null}
    </footer>
  );
}
