import { resolveTerminalOrigin } from '../../../packages/contracts/terminal-origin.ts';
import {
  normalizeTerminalProjectHint, terminalProjectHash
} from '../../../packages/contracts/terminal-binding.ts';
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

export interface TerminalFrameProps {
  readonly activeProjectId?: string | null;
}

/**
 * Minimal Shell-side frame. The terminal page lives on its own loopback origin;
 * Shell passes no credentials and carries no bridge to the frame. The optional
 * project hint is a non-credential fragment (`#project=<opaqueId>`) used only
 * for default selection inside the terminal page.
 */
export function TerminalFrame({ activeProjectId }: TerminalFrameProps = {}) {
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
  const src = origin + '/' + terminalProjectHash(normalizeTerminalProjectHint(activeProjectId));
  return (
    <div className="ws-terminal-frame">
      <iframe
        data-testid="terminal-iframe"
        className="ws-terminal-frame__iframe"
        title="终端"
        src={src}
      />
    </div>
  );
}
