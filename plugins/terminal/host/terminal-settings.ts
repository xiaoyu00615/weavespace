import {readFile, writeFile, rename, unlink} from 'node:fs/promises';
import {isAbsolute, join} from 'node:path';
import {
  TERMINAL_SETTINGS_DEFAULTS, decodeTerminalSettings, decodeTerminalSettingsSaveRequest, exactData,
  type TerminalSettings
} from '../../../packages/contracts/terminal.ts';

export const TERMINAL_SETTINGS_FILE = 'terminal-preferences-v1.json';
export const TERMINAL_SETTINGS_TMP_SUFFIX = '.tmp';
const SETTINGS_FILE_MAX_BYTES = 512;

export interface TerminalSettingsIo {
  readFile(path: string): Promise<string>;
  writeFile(path: string, data: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  unlink(path: string): Promise<void>;
}

export interface TerminalSettingsStoreOptions {
  /** Trusted startup store directory; absent or invalid means memory-only storage. */
  readonly storeDir?: string;
  /** Test-only fault injection port; defaults to node:fs/promises. */
  readonly io?: TerminalSettingsIo;
}

export interface TerminalSettingsStore {
  read(): Promise<TerminalSettings>;
  save(settings: TerminalSettings): Promise<boolean>;
}

const encoder = new TextEncoder();

const DEFAULT_IO: TerminalSettingsIo = Object.freeze({
  readFile(path: string): Promise<string> {
    return readFile(path, 'utf8');
  },
  async writeFile(path: string, data: string): Promise<void> {
    await writeFile(path, data, 'utf8');
  },
  async rename(from: string, to: string): Promise<void> {
    await rename(from, to);
  },
  async unlink(path: string): Promise<void> {
    await unlink(path);
  }
});

function validStoreDir(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 32767 &&
    isAbsolute(value) && !value.includes('\0');
}

function byteLength(text: string): number {
  return encoder.encode(text).length;
}

function parseStored(raw: unknown): TerminalSettings | null {
  if (typeof raw !== 'string' || raw.length === 0) return null;
  if (byteLength(raw) > SETTINGS_FILE_MAX_BYTES) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return null;
  }
  const record = exactData(parsed, ['version', 'defaultProfileId', 'followActiveProject', 'fontSize', 'cursorBlink']);
  if (!record || record.version !== 1) return null;
  return decodeTerminalSettings({
    defaultProfileId: record.defaultProfileId,
    followActiveProject: record.followActiveProject,
    fontSize: record.fontSize,
    cursorBlink: record.cursorBlink
  });
}

function serialize(settings: TerminalSettings): string {
  return JSON.stringify({
    version: 1,
    defaultProfileId: settings.defaultProfileId,
    followActiveProject: settings.followActiveProject,
    fontSize: settings.fontSize,
    cursorBlink: settings.cursorBlink
  });
}

/** Fixed-file preference store. Never accepts paths, names or data from requests. */
export function createTerminalSettingsStore(options: TerminalSettingsStoreOptions = {}): TerminalSettingsStore {
  const io = options.io ?? DEFAULT_IO;
  const storeDir = validStoreDir(options.storeDir) ? options.storeDir : null;

  if (storeDir === null) {
    let memory: TerminalSettings = TERMINAL_SETTINGS_DEFAULTS;
    return {
      async read(): Promise<TerminalSettings> {
        return memory;
      },
      async save(settings: TerminalSettings): Promise<boolean> {
        const canonical = decodeTerminalSettingsSaveRequest(settings);
        if (!canonical) return false;
        memory = canonical;
        return true;
      }
    };
  }

  const target = join(storeDir, TERMINAL_SETTINGS_FILE);
  const temporary = target + TERMINAL_SETTINGS_TMP_SUFFIX;
  let queue: Promise<void> = Promise.resolve();

  function enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = queue.then(task, task);
    queue = run.then(() => undefined, () => undefined);
    return run;
  }

  return {
    read(): Promise<TerminalSettings> {
      return enqueue(async () => {
        try {
          const parsed = parseStored(await io.readFile(target));
          return parsed ?? TERMINAL_SETTINGS_DEFAULTS;
        } catch {
          return TERMINAL_SETTINGS_DEFAULTS;
        }
      });
    },
    save(settings: TerminalSettings): Promise<boolean> {
      const canonical = decodeTerminalSettingsSaveRequest(settings);
      if (!canonical) return Promise.resolve(false);
      const data = serialize(canonical);
      if (byteLength(data) > SETTINGS_FILE_MAX_BYTES) return Promise.resolve(false);
      return enqueue(async () => {
        try {
          await io.writeFile(temporary, data);
          await io.rename(temporary, target);
          return true;
        } catch {
          try {
            await io.unlink(temporary);
          } catch {
            // Best-effort cleanup only; never surface paths or exception text.
          }
          return false;
        }
      });
    }
  };
}
