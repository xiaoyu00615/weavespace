import {
  TERMINAL_DEACTIVATE_RACE_CODE,
  TERMINAL_DEACTIVATE_RACE_REASON,
  TERMINAL_DEACTIVATE_ROLLBACK_FAILED_CODE,
  TERMINAL_DEACTIVATE_ROLLBACK_FAILED_REASON,
  type TerminalDeactivationGuardPort
} from './terminal-guard.ts';

/**
 * Pure Shell-side confirmation for a terminal plugin deactivation that has
 * already written the preference and called runtime.deactivate successfully.
 *
 * A second guard check must still allow deactivation; otherwise the preference
 * and plugin activation are rolled back and only fixed, non-sensitive error
 * codes/reasons are returned. No DOM, network, storage or logging here.
 */
export interface TerminalDeactivationRuntimePort {
  activate(pluginId: string): Promise<{ readonly status?: string } | undefined>;
}

export interface TerminalDeactivationPreferencePort {
  set(pluginId: string, enabled: boolean | undefined): boolean;
}

export interface ConfirmTerminalDeactivationOptions {
  readonly pluginId: string;
  readonly wasActive: boolean;
  readonly previousPreference: boolean | undefined;
  readonly runtime: TerminalDeactivationRuntimePort;
  readonly preferenceStore?: TerminalDeactivationPreferencePort;
  readonly guard: TerminalDeactivationGuardPort;
}

export type TerminalDeactivationConfirmation =
  | Readonly<{ ok: true }>
  | Readonly<{
    ok: false;
    errorCode: typeof TERMINAL_DEACTIVATE_RACE_CODE | typeof TERMINAL_DEACTIVATE_ROLLBACK_FAILED_CODE;
    reason: string;
  }>;

export async function confirmTerminalDeactivation(
  options: ConfirmTerminalDeactivationOptions
): Promise<TerminalDeactivationConfirmation> {
  let second: Awaited<ReturnType<TerminalDeactivationGuardPort['check']>> | null = null;
  try {
    second = await options.guard.check();
  } catch {
    second = null;
  }
  if (second?.ok === true) return { ok: true };

  let preferenceRestored = true;
  if (options.preferenceStore) {
    try {
      preferenceRestored = options.preferenceStore.set(options.pluginId, options.previousPreference) === true;
    } catch {
      preferenceRestored = false;
    }
  }

  let pluginRestored = false;
  if (options.wasActive) {
    try {
      const activated = await options.runtime.activate(options.pluginId);
      pluginRestored = activated?.status === 'ACTIVE';
    } catch {
      pluginRestored = false;
    }
  }

  if (preferenceRestored && options.wasActive && pluginRestored) {
    try {
      options.guard.noteActivated();
    } catch { /* guard snapshot remains conservative */ }
    return Object.freeze({
      ok: false,
      errorCode: TERMINAL_DEACTIVATE_RACE_CODE,
      reason: TERMINAL_DEACTIVATE_RACE_REASON
    });
  }
  return Object.freeze({
    ok: false,
    errorCode: TERMINAL_DEACTIVATE_ROLLBACK_FAILED_CODE,
    reason: TERMINAL_DEACTIVATE_ROLLBACK_FAILED_REASON
  });
}
