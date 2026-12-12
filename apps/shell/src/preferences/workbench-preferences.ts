import { DEFAULT_PROJECT_WIDTH } from '../layout/project-sidebar-size.ts';

export interface PreferenceStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

export function getBrowserPreferenceStorage(): PreferenceStorage | null {
  try {
    const browser = globalThis as unknown as { window?: { localStorage?: PreferenceStorage } };
    return browser.window?.localStorage ?? null;
  } catch {
    return null;
  }
}

export const PLUGIN_PREFERENCES_STORAGE_KEY = 'ws:preferences:v1:plugins';
export const PROJECT_SIDEBAR_WIDTH_STORAGE_KEY = 'ws:preferences:v1:project-sidebar-width';
export const AI_CHAT_PLUGIN_ID = 'weavespace.ai-chat';
export const DSH_AGENT_PLUGIN_ID = 'weavespace.dsh-ai';

const PERSISTABLE_PLUGIN_IDS = new Set([
  'weavespace.markdown',
  'weavespace.plaintext',
  'weavespace.workspace-summary',
  'weavespace.dock-status',
  AI_CHAT_PLUGIN_ID,
]);
const MAX_PLUGIN_PREFERENCES_BYTES = 4096;
const MIN_SIDEBAR_WIDTH = 1;
const MAX_SIDEBAR_WIDTH = 560;

export interface PluginPreferenceStore {
  get(pluginId: string): boolean | undefined;
  /** undefined removes an explicit override and restores the manifest default. */
  set(pluginId: string, enabled: boolean | undefined): boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value);
  return actual.length === keys.length && keys.every((key) => Object.prototype.hasOwnProperty.call(value, key));
}

function decodePluginOverrides(raw: string | null): Record<string, boolean> {
  if (raw === null || raw.length > MAX_PLUGIN_PREFERENCES_BYTES) return {};
  try {
    const root: unknown = JSON.parse(raw);
    if (!isRecord(root) || !exactKeys(root, ['version', 'overrides']) || root.version !== 1 ||
        !isRecord(root.overrides)) return {};
    const entries = Object.entries(root.overrides);
    if (entries.length > PERSISTABLE_PLUGIN_IDS.size) return {};
    const result: Record<string, boolean> = {};
    for (const [pluginId, enabled] of entries) {
      if (!PERSISTABLE_PLUGIN_IDS.has(pluginId) || typeof enabled !== 'boolean') return {};
      result[pluginId] = enabled;
    }
    return result;
  } catch {
    return {};
  }
}

export function isPersistablePluginId(pluginId: string): boolean {
  return PERSISTABLE_PLUGIN_IDS.has(pluginId);
}

export function createPluginPreferenceStore(storage: PreferenceStorage | null): PluginPreferenceStore {
  let overrides: Record<string, boolean> = {};
  try {
    overrides = decodePluginOverrides(storage?.getItem(PLUGIN_PREFERENCES_STORAGE_KEY) ?? null);
  } catch {
    overrides = {};
  }

  return {
    get(pluginId) {
      return isPersistablePluginId(pluginId) ? overrides[pluginId] : undefined;
    },
    set(pluginId, enabled) {
      if (!storage || !isPersistablePluginId(pluginId) ||
          (enabled !== undefined && typeof enabled !== 'boolean')) return false;
      const next = { ...overrides };
      if (enabled === undefined) delete next[pluginId];
      else next[pluginId] = enabled;
      try {
        storage.setItem(PLUGIN_PREFERENCES_STORAGE_KEY, JSON.stringify({ version: 1, overrides: next }));
        overrides = next;
        return true;
      } catch {
        return false;
      }
    },
  };
}

/** DSH remains disabled by policy; other plugins use an explicit user override or manifest default. */
export function shouldActivatePlugin(
  pluginId: string,
  manifestDefault: boolean,
  preferences?: PluginPreferenceStore,
): boolean {
  if (pluginId === DSH_AGENT_PLUGIN_ID) return false;
  return preferences?.get(pluginId) ?? manifestDefault;
}

export function readProjectSidebarWidth(
  storage: PreferenceStorage | null,
  fallback = DEFAULT_PROJECT_WIDTH,
): number {
  try {
    const raw = storage?.getItem(PROJECT_SIDEBAR_WIDTH_STORAGE_KEY);
    if (raw === null || raw === undefined || raw.length > 64) return fallback;
    const value: unknown = JSON.parse(raw);
    if (!isRecord(value) || !exactKeys(value, ['version', 'width']) || value.version !== 1 ||
        typeof value.width !== 'number' || !Number.isSafeInteger(value.width) ||
        value.width < MIN_SIDEBAR_WIDTH || value.width > MAX_SIDEBAR_WIDTH) return fallback;
    return value.width;
  } catch {
    return fallback;
  }
}

export function writeProjectSidebarWidth(
  storage: PreferenceStorage | null,
  width: number,
): boolean {
  if (!storage || !Number.isSafeInteger(width) ||
      width < MIN_SIDEBAR_WIDTH || width > MAX_SIDEBAR_WIDTH) return false;
  try {
    storage.setItem(PROJECT_SIDEBAR_WIDTH_STORAGE_KEY, JSON.stringify({ version: 1, width }));
    return true;
  } catch {
    return false;
  }
}
