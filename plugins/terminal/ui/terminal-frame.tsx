import { resolveTerminalOrigin } from '../../../packages/contracts/terminal-origin.ts';
import './terminal-frame.css';

function configuredTerminalOrigin(): unknown {
  try {
    const meta = document.querySelector<HTMLMetaElement>('meta[name="ws-terminal-origin"]');
    if (meta?.content) return meta.content;
  } catch {
    // Fall through to the trusted build-time value.
  }
  return typeof __WS_TERMINAL_ORIGIN__ === 'string' ? __WS_TERMINAL_ORIGIN__ : '';
}

/**
 * Minimal Shell-side frame. The terminal page lives on its own loopback origin;
 * Shell passes no credentials and carries no bridge to the frame.
 */
export function TerminalFrame() {
  const shellOrigin = typeof window !== 'undefined' ? window.location.origin : '';
  const origin = resolveTerminalOrigin(configuredTerminalOrigin(), shellOrigin);
  if (!origin) {
    return (
      <div
        role="status"
        data-testid="terminal-frame-unavailable"
        className="ws-terminal-frame ws-terminal-frame--unavailable"
      >
        终端服务未启用（未以终端模式启动，或终端页面地址无效）
      </div>
    );
  }
  return (
    <div className="ws-terminal-frame">
      <iframe
        data-testid="terminal-iframe"
        className="ws-terminal-frame__iframe"
        title="终端"
        src={origin + '/'}
      />
    </div>
  );
}
