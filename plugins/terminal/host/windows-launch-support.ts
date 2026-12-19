import {release} from 'node:os';
import {exactData} from '../../../packages/contracts/terminal.ts';

/** Declared native-handle launch support matrix: Windows 11 x64, build >= 26100 (H08 final adjudication). */
export const MIN_SUPPORTED_WINDOWS_BUILD = 26100;

export type LaunchSupportRefusal =
  'unsupported-platform' | 'unsupported-architecture' | 'unsupported-windows-build';
export type LaunchSupportVerdict =
  | Readonly<{supported: true; windowsBuild: number}>
  | Readonly<{supported: false; reason: LaunchSupportRefusal}>;

function refuse(reason: LaunchSupportRefusal): LaunchSupportVerdict {
  return Object.freeze({supported: false, reason});
}

/** `os.release()` on Windows is `10.0.<build>`; anything else is not a supported build proof. */
export function parseWindowsBuild(osRelease: unknown): number | null {
  if (typeof osRelease !== 'string') return null;
  const match = /^10\.0\.(\d{1,5})(?:\.\d{1,5})?$/.exec(osRelease);
  if (!match) return null;
  const build = Number(match[1]);
  return Number.isSafeInteger(build) && build > 0 ? build : null;
}

/**
 * Single fail-closed launch support gate. Unsupported platform, architecture or build is
 * refused before any owner process, Job or native binding is touched; there is no PID fallback.
 */
export function evaluateWindowsLaunchSupport(raw: unknown): LaunchSupportVerdict {
  const o = exactData(raw, ['platform', 'arch', 'osRelease']);
  if (!o || typeof o.platform !== 'string' || typeof o.arch !== 'string') {
    throw Error('Invalid launch support input');
  }
  if (o.platform !== 'win32') return refuse('unsupported-platform');
  if (o.arch !== 'x64') return refuse('unsupported-architecture');
  const build = parseWindowsBuild(o.osRelease);
  if (build === null || build < MIN_SUPPORTED_WINDOWS_BUILD) return refuse('unsupported-windows-build');
  return Object.freeze({supported: true, windowsBuild: build});
}

/** Current process environment verdict. Callers must stop acquisition when `supported` is false. */
export function currentWindowsLaunchSupport(): LaunchSupportVerdict {
  return evaluateWindowsLaunchSupport({
    platform: process.platform, arch: process.arch, osRelease: release()
  });
}
