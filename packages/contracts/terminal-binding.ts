/**
 * Non-credential project hint shared by the Shell frame and the terminal page.
 *
 * The fragment only preselects a default project for the New Session panel.
 * It is never authorization: the Host still validates project membership,
 * root identity and the per-session native approval. Pure module: no DOM,
 * network, storage, logging or Node APIs.
 */

export const TERMINAL_PROJECT_HINT_MAX = 128;

/** Normalize an opaque project hint; invalid or padded values are rejected. */
export function normalizeTerminalProjectHint(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  if (raw.length === 0 || raw.length > TERMINAL_PROJECT_HINT_MAX) return null;
  if (raw.trim() !== raw) return null;
  if (/[\u0000-\u001f\u007f/\\:]/.test(raw)) return null;
  return raw;
}

/** Canonical URL fragment for a validated project hint, or '' when absent/invalid. */
export function terminalProjectHash(hint: unknown): string {
  const normalized = normalizeTerminalProjectHint(hint);
  return normalized === null ? '' : '#project=' + encodeURIComponent(normalized);
}

/** Parse only the canonical `#project=<opaqueId>` fragment; anything else is ignored. */
export function parseTerminalProjectHash(hash: unknown): string | null {
  if (typeof hash !== 'string' || !hash.startsWith('#project=')) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(hash.slice('#project='.length));
  } catch {
    return null;
  }
  const normalized = normalizeTerminalProjectHint(decoded);
  if (normalized === null) return null;
  return terminalProjectHash(normalized) === hash ? normalized : null;
}
