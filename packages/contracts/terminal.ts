/** Non-executing terminal request syntax. Host authorization is a separate future gate. */
export const TERMINAL_EXECUTION_DEFAULT = false as const;
export type TerminalProfileId = 'cmd' | 'windows-powershell-5.1' | 'powershell-7';
export type TerminalCreateIntent = Readonly<{
  projectId: string;
  profileId: TerminalProfileId;
  operationId: string;
}>;
export type TerminalActivitySnapshot = Readonly<{
  state: 'known';
  pendingApprovals: number;
  starting: number;
  running: number;
  closing: number;
}>;

/** Read exact own enumerable data fields, without coercing or invoking getters. */
/** @internal Shared terminal-only shape reader; not exported from the contracts barrel. */
export function exactData(raw: unknown, keys: readonly string[]): Record<string, unknown> | null {
  try {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const proto = Object.getPrototypeOf(raw);
    if (proto !== Object.prototype && proto !== null) return null;
    if (Reflect.ownKeys(raw).length !== keys.length) return null;
    const values: Record<string, unknown> = Object.create(null);
    for (const key of keys) {
      const field = Object.getOwnPropertyDescriptor(raw, key);
      if (!field || !field.enumerable || !('value' in field)) return null;
      values[key] = field.value;
    }
    return values;
  } catch {
    return null;
  }
}

/** @internal Terminal-only opaque identity syntax, not an authorization check. */
export function opaqueId(value: unknown, max: number): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= max &&
    value.trim() === value && !/[\u0000-\u001f\u007f/\\:]/.test(value);
}

export function decodeTerminalCreateIntent(raw: unknown): TerminalCreateIntent | null {
  const values = exactData(raw, ['projectId', 'profileId', 'operationId']);
  if (!values) return null;
  const { projectId, profileId, operationId } = values;
  // Same 128-character opaque project transport bound as the AI grant contract.
  // Actual managed project membership/root identity must be resolved by Host.
  if (!opaqueId(projectId, 128) || !opaqueId(operationId, 256)) return null;
  if (profileId !== 'cmd' && profileId !== 'windows-powershell-5.1' && profileId !== 'powershell-7') return null;
  return Object.freeze({ projectId, profileId, operationId });
}

/** Pure projection only: caller must supply a fresh authoritative Host snapshot. */
export function canDeactivateTerminal(raw: unknown): boolean {
  const values = exactData(raw, ['state', 'pendingApprovals', 'starting', 'running', 'closing']);
  return values !== null && values.state === 'known' &&
    values.pendingApprovals === 0 && values.starting === 0 &&
    values.running === 0 && values.closing === 0;
}
