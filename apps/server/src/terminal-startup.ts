import {createRequire} from 'node:module';
import {isAbsolute} from 'node:path';
import {release} from 'node:os';
import {parseLoopbackOrigin} from '../../../packages/contracts/terminal-origin.ts';
import type {TerminalStatusReason} from '../../../packages/contracts/terminal.ts';
import type {LocalHostExtension, LocalHostExtensionDeps, LocalHostExtensionFactory} from './local-host-extensions.ts';
import {evaluateWindowsLaunchSupport} from '../../../plugins/terminal/host/windows-launch-support.ts';
import {
  loadTerminalNativeLauncher, TERMINAL_NATIVE_LAUNCHER_ENTRY
} from '../../../plugins/terminal/host/windows-native-launcher.ts';
import {
  createTerminalConsole, type TerminalConsoleOptions
} from '../../../plugins/terminal/host/terminal-console.ts';
import {createTerminalExtension} from '../../../plugins/terminal/host/terminal-extension.ts';
import {createTerminalSettingsStore} from '../../../plugins/terminal/host/terminal-settings.ts';

export interface TerminalHostStartupOptions {
  readonly terminalOrigin: string;
  /** Trusted startup store directory for fixed terminal preferences; absent means memory only. */
  readonly storeDir?: string;
  readonly platform?: string;
  readonly arch?: string;
  readonly osRelease?: string;
  readonly launcherEntry?: string;
  /** Explicit trusted PTY module entry (tests/packaging); absent resolves root node-pty. */
  readonly ptyModuleEntry?: string | null;
  readonly createAdapter?: TerminalConsoleOptions['createAdapter'];
  readonly runConfirmation?: TerminalConsoleOptions['runConfirmation'];
  readonly now?: TerminalConsoleOptions['now'];
  readonly scheduleDeadline?: TerminalConsoleOptions['scheduleDeadline'];
  readonly scheduleStartupDeadline?: TerminalConsoleOptions['scheduleStartupDeadline'];
  readonly scheduleTimer?: TerminalConsoleOptions['scheduleTimer'];
  readonly pumpIntervalMs?: number;
}

export interface TerminalHostStartup {
  readonly factory: LocalHostExtensionFactory;
  readonly guard: Readonly<{activity(): unknown}>;
  readonly availability: TerminalStatusReason;
}

function validAbsolutePath(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 32767 &&
    isAbsolute(value) && !value.includes('\0');
}

function resolvePtyModuleEntry(explicit: string | null | undefined): string | null {
  if (explicit !== undefined) return validAbsolutePath(explicit) ? explicit : null;
  try {
    const resolved = createRequire(import.meta.url).resolve('node-pty');
    return validAbsolutePath(resolved) ? resolved : null;
  } catch { return null; }
}

/**
 * Trusted Host startup for the optional terminal service. Called only by main.ts
 * after parseStartup accepted --terminal/--terminal-origin in managed mode.
 * No HTTP request can choose origin, availability or any native entry.
 */
export function createTerminalHostStartup(options: TerminalHostStartupOptions): TerminalHostStartup {
  const origin = parseLoopbackOrigin(options.terminalOrigin);
  if (!origin) throw Error('Invalid terminal origin');
  const verdict = evaluateWindowsLaunchSupport({
    platform: options.platform ?? process.platform,
    arch: options.arch ?? process.arch,
    osRelease: options.osRelease ?? release()
  });
  let reason: TerminalStatusReason;
  if (!verdict.supported) {
    reason = verdict.reason === 'unsupported-windows-build' ? 'unsupported-build' : 'unsupported-platform';
  } else if (!loadTerminalNativeLauncher(options.launcherEntry ?? TERMINAL_NATIVE_LAUNCHER_ENTRY)) {
    reason = 'native-launcher-missing';
  } else {
    const pty = resolvePtyModuleEntry(options.ptyModuleEntry);
    reason = pty === null ? 'native-launcher-missing' : 'ready';
  }
  const ptyModuleEntry = resolvePtyModuleEntry(options.ptyModuleEntry);
  const settingsStore = createTerminalSettingsStore(
    validAbsolutePath(options.storeDir) ? {storeDir: options.storeDir} : {}
  );
  let holder: ReturnType<typeof createTerminalConsole> | null = null;
  const factory: LocalHostExtensionFactory = Object.freeze({
    namespace: 'terminal',
    create: (deps: LocalHostExtensionDeps): LocalHostExtension => {
      const console = createTerminalConsole({
        actorId: deps.actorId,
        terminalOrigin: origin.origin,
        runtime: deps.runtime,
        permission: deps.permission,
        isDisposed: deps.isDisposed,
        availability: reason,
        ptyModuleEntry: reason === 'ready' ? ptyModuleEntry : null,
        settingsStore,
        ...(options.createAdapter ? {createAdapter: options.createAdapter} : {}),
        ...(options.runConfirmation ? {runConfirmation: options.runConfirmation} : {}),
        ...(options.now ? {now: options.now} : {}),
        ...(options.scheduleDeadline ? {scheduleDeadline: options.scheduleDeadline} : {}),
        ...(options.scheduleStartupDeadline ? {scheduleStartupDeadline: options.scheduleStartupDeadline} : {}),
        ...(options.scheduleTimer ? {scheduleTimer: options.scheduleTimer} : {}),
        ...(options.pumpIntervalMs ? {pumpIntervalMs: options.pumpIntervalMs} : {})
      });
      holder = console;
      return createTerminalExtension({console, terminalOrigin: origin.origin});
    }
  });
  const guard = Object.freeze({
    activity(): unknown {
      if (!holder) throw Error('Terminal service unavailable');
      return holder.activity();
    }
  });
  return Object.freeze({factory, guard, availability: reason});
}
