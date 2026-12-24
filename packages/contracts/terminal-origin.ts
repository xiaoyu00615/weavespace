/**
 * Pure terminal-origin and security-header contract shared by the Shell frame,
 * Vite configs and tests. No DOM, Node or environment access lives here.
 */

const LOOPBACK_HTTP = /^http:\/\/127\.0\.0\.1:([1-9][0-9]{3,4})$/;

const SHELL_CSP_FRAME_ANCESTORS_NONE = "frame-ancestors 'none'";

/** Parse an exact loopback origin: http://127.0.0.1:<1024-65535>, no path/query/hash/userinfo. */
export function parseLoopbackOrigin(raw: unknown): { readonly origin: string; readonly port: number } | null {
  if (typeof raw !== 'string') return null;
  const match = LOOPBACK_HTTP.exec(raw);
  if (!match) return null;
  const port = Number(match[1]);
  if (!Number.isSafeInteger(port) || port < 1024 || port > 65535) return null;
  if (String(port) !== match[1]) return null;
  return Object.freeze({ origin: raw, port });
}

/**
 * Validate a configured terminal origin against the current trusted Shell
 * origin. Both must be exact loopback origins with different ports.
 */
export function resolveTerminalOrigin(raw: unknown, currentShellOrigin: unknown): string | null {
  const terminal = parseLoopbackOrigin(raw);
  const shell = parseLoopbackOrigin(currentShellOrigin);
  if (!terminal || !shell || terminal.port === shell.port) return null;
  return terminal.origin;
}

/** Exact response headers for the terminal page (independent loopback origin). */
export function terminalSecurityHeaders(shellOrigin: unknown): Readonly<Record<string, string>> {
  const shell = parseLoopbackOrigin(shellOrigin);
  if (!shell) throw Error('Invalid shell origin');
  return Object.freeze({
    'Content-Security-Policy':
      "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; " +
      "connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors " + shell.origin,
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Cache-Control': 'no-store'
  });
}

/** Minimum Shell response policy: deny framing except by the exact terminal origin. */
export function shellSecurityHeaders(terminalOrigin?: unknown): Readonly<Record<string, string>> {
  let frameSrc = "'none'";
  if (terminalOrigin !== undefined && terminalOrigin !== '') {
    const terminal = parseLoopbackOrigin(terminalOrigin);
    if (!terminal) throw Error('Invalid terminal origin');
    frameSrc = terminal.origin;
  }
  return Object.freeze({
    'Content-Security-Policy': SHELL_CSP_FRAME_ANCESTORS_NONE + '; frame-src ' + frameSrc,
    'X-Frame-Options': 'DENY'
  });
}
