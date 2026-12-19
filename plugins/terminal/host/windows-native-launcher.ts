import {createRequire} from 'node:module';
import {fileURLToPath} from 'node:url';

/**
 * Single Node-side load and opaque lease facade for the H02 native launcher.
 * Raw OS HANDLEs/PIDs never cross into this layer; callers only get bounded
 * operations and must fail closed when the module is missing or malformed.
 */
export const TERMINAL_NATIVE_LAUNCHER_ENTRY = fileURLToPath(
  new URL('../native/windows/build/Release/terminal_launcher.node', import.meta.url));

export interface TerminalNativeJob {
  activeCount(): number;
  terminate(code?: number): boolean;
  close(): void;
}
export interface TerminalNativeProcess {
  inJob(job: TerminalNativeJob): boolean;
  resume(): boolean;
  waitExit(timeoutMs: number): Readonly<{exited: boolean; exitCode: number | null}>;
  terminate(code?: number): boolean;
  close(): void;
}
export interface TerminalNativeLaunchOptions {
  application: string;
  args?: readonly string[];
  cwd: string;
  environment: Readonly<Record<string, string>>;
  jobs?: readonly TerminalNativeJob[];
}
export interface TerminalNativeLauncher {
  createJob(): TerminalNativeJob;
  launch(options: TerminalNativeLaunchOptions): TerminalNativeProcess;
  measureCommandLine(options: Readonly<{application: string; args?: readonly string[]}>): number;
}

type RawNativeObject = Record<string, unknown>;
type NativeBinding = {
  supported?: unknown;
  createJob?: () => RawNativeObject;
  launch?: (options: unknown) => RawNativeObject;
  measureCommandLine?: (options: unknown) => number;
};

const nativeToken = new WeakMap<TerminalNativeJob, object>();

function method(object: RawNativeObject, name: string): (...args: unknown[]) => unknown {
  const fn = object[name];
  if (typeof fn !== 'function') throw Error('Native terminal lease is malformed');
  return (fn as (...args: unknown[]) => unknown).bind(object);
}

function wrapJob(raw: RawNativeObject): TerminalNativeJob {
  const close = method(raw, 'close');
  const activeCount = method(raw, 'activeCount');
  const terminate = method(raw, 'terminate');
  const job: TerminalNativeJob = Object.freeze({
    activeCount: () => {
      const count = activeCount();
      if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) {
        throw Error('Native Job activeCount returned an invalid value');
      }
      return count;
    },
    terminate(code = 1) {
      if (typeof code !== 'number' || !Number.isSafeInteger(code) || code < 0 || code > 0xffffffff) {
        throw Error('Native Job terminate code is invalid');
      }
      return terminate(code) === true;
    },
    close: () => { close(); }
  });
  nativeToken.set(job, raw);
  return job;
}

function wrapProcess(raw: RawNativeObject): TerminalNativeProcess {
  const inJob = method(raw, 'inJob');
  const resume = method(raw, 'resume');
  const waitExit = method(raw, 'waitExit');
  const terminate = method(raw, 'terminate');
  const close = method(raw, 'close');
  const processLease: TerminalNativeProcess = Object.freeze({
    inJob(job: TerminalNativeJob) {
      const token = nativeToken.get(job);
      if (!token) throw Error('inJob requires a native Job lease from this module');
      return inJob(token) === true;
    },
    resume() { return resume() === true; },
    waitExit(timeoutMs: number) {
      const result = waitExit(timeoutMs);
      if (!result || typeof result !== 'object') throw Error('Native waitExit returned an invalid value');
      const r = result as {exited?: unknown; exitCode?: unknown};
      if (typeof r.exited !== 'boolean' ||
          !(r.exited ? typeof r.exitCode === 'number' && Number.isSafeInteger(r.exitCode) : r.exitCode === null)) {
        throw Error('Native waitExit returned an invalid shape');
      }
      return Object.freeze({exited: r.exited, exitCode: r.exitCode as number | null});
    },
    terminate(code = 1) { return terminate(code) === true; },
    close() { close(); }
  });
  return processLease;
}

/** Loads and validates the native launcher; returns null when unavailable (caller refuses to launch). */
export function loadTerminalNativeLauncher(
  entry: string = TERMINAL_NATIVE_LAUNCHER_ENTRY
): TerminalNativeLauncher | null {
  if (typeof entry !== 'string' || entry.length === 0 || entry.length > 32767 || entry.includes('\0')) return null;
  let binding: NativeBinding;
  try {
    binding = createRequire(import.meta.url)(entry) as NativeBinding;
  } catch {
    return null;
  }
  if (!binding || binding.supported !== true ||
      typeof binding.createJob !== 'function' || typeof binding.launch !== 'function' ||
      typeof binding.measureCommandLine !== 'function') return null;
  const createJobFn = binding.createJob;
  const launchFn = binding.launch;
  const measureFn = binding.measureCommandLine;
  return Object.freeze({
    createJob() {
      const raw = createJobFn();
      if (!raw || typeof raw !== 'object') throw Error('Native Job lease is malformed');
      return wrapJob(raw);
    },
    launch(options: TerminalNativeLaunchOptions) {
      if (!options || typeof options !== 'object' || Array.isArray(options)) {
        throw Error('Invalid native launch options');
      }
      const jobs = options.jobs?.map((job) => {
        const token = nativeToken.get(job);
        if (!token) throw Error('jobs requires native Job leases from this module');
        return token;
      });
      const raw = launchFn({
        application: options.application,
        args: options.args ? [...options.args] : [],
        cwd: options.cwd,
        environment: {...options.environment},
        ...(jobs && jobs.length > 0 ? {jobs} : {})
      });
      if (!raw || typeof raw !== 'object') throw Error('Native process lease is malformed');
      return wrapProcess(raw);
    },
    measureCommandLine(options: Readonly<{application: string; args?: readonly string[]}>) {
      return measureFn({
        application: options.application,
        args: options.args ? [...options.args] : []
      });
    }
  });
}
