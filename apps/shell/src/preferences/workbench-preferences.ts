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
export const PLUGIN_CATALOG_VIEW_PREFERENCE_STORAGE_KEY = 'ws:preferences:v1:plugin-catalog-view';
export type PluginCatalogViewPreferenceMode = 'cards' | 'list';
export const PROJECT_SIDEBAR_WIDTH_STORAGE_KEY = 'ws:preferences:v1:project-sidebar-width';
export const AI_CHAT_PLUGIN_ID = 'weavespace.ai-chat';
export const DSH_AGENT_PLUGIN_ID = 'weavespace.dsh-ai';

const PERSISTABLE_PLUGIN_IDS = new Set([
  'weavespace.markdown',
  'weavespace.plaintext',
  'weavespace.image-viewer',
  'weavespace.workspace-summary',
  'weavespace.dock-status',
  AI_CHAT_PLUGIN_ID,
]);
export const EXTENDED_PLUGIN_PREFERENCES_STORAGE_KEY = 'ws:preferences:v1:plugin-extensions';
const EXTENDED_PERSISTABLE_PLUGIN_IDS = new Set(['weavespace.profile','weavespace.json-tools','weavespace.diagnostics-page','weavespace.trash-page','weavespace.terminal']);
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

function isPluginCatalogViewPreferenceMode(value: unknown): value is PluginCatalogViewPreferenceMode {
  return value === 'cards' || value === 'list';
}

/** Read the plugin catalog's display preference without coupling it to plugin activation state. */
export function readPluginCatalogViewMode(storage: PreferenceStorage | null): PluginCatalogViewPreferenceMode {
  try {
    const raw = storage?.getItem(PLUGIN_CATALOG_VIEW_PREFERENCE_STORAGE_KEY);
    if (raw === null || raw === undefined || raw.length > 64) return 'cards';
    const value: unknown = JSON.parse(raw);
    if (!isRecord(value) || !exactKeys(value, ['version', 'viewMode']) ||
        value.version !== 1 || !isPluginCatalogViewPreferenceMode(value.viewMode)) return 'cards';
    return value.viewMode;
  } catch {
    return 'cards';
  }
}

/** Persist only the catalog view mode; unavailable storage leaves the in-memory UI usable. */
export function writePluginCatalogViewMode(
  storage: PreferenceStorage | null,
  viewMode: PluginCatalogViewPreferenceMode,
): boolean {
  if (!storage || !isPluginCatalogViewPreferenceMode(viewMode)) return false;
  try {
    storage.setItem(PLUGIN_CATALOG_VIEW_PREFERENCE_STORAGE_KEY, JSON.stringify({ version: 1, viewMode }));
    return true;
  } catch {
    return false;
  }
}

function decodePluginOverrides(raw: string | null, allowed=PERSISTABLE_PLUGIN_IDS): Record<string, boolean> {
  if (raw === null || raw.length > MAX_PLUGIN_PREFERENCES_BYTES) return {};
  try {
    const root: unknown = JSON.parse(raw);
    if (!isRecord(root) || !exactKeys(root, ['version', 'overrides']) || root.version !== 1 ||
        !isRecord(root.overrides)) return {};
    const entries = Object.entries(root.overrides);
    if (entries.length > allowed.size) return {};
    const result: Record<string, boolean> = {};
    for (const [pluginId, enabled] of entries) {
      if (!allowed.has(pluginId) || typeof enabled !== 'boolean') return {};
      result[pluginId] = enabled;
    }
    return result;
  } catch {
    return {};
  }
}

export function isPersistablePluginId(pluginId: string): boolean {
  return PERSISTABLE_PLUGIN_IDS.has(pluginId)||EXTENDED_PERSISTABLE_PLUGIN_IDS.has(pluginId);
}

export function createPluginPreferenceStore(storage: PreferenceStorage | null): PluginPreferenceStore {
  let overrides: Record<string, boolean> = {};
  let extensions: Record<string, boolean> = {};
  try{extensions=decodePluginOverrides(storage?.getItem(EXTENDED_PLUGIN_PREFERENCES_STORAGE_KEY)??null,EXTENDED_PERSISTABLE_PLUGIN_IDS);}catch{extensions={};}
  try {
    overrides = decodePluginOverrides(storage?.getItem(PLUGIN_PREFERENCES_STORAGE_KEY) ?? null);
  } catch {
    overrides = {};
  }

  return {
    get(pluginId) {
      return EXTENDED_PERSISTABLE_PLUGIN_IDS.has(pluginId)?extensions[pluginId]:PERSISTABLE_PLUGIN_IDS.has(pluginId)?overrides[pluginId]:undefined;
    },
    set(pluginId, enabled) {
      if (!storage || !isPersistablePluginId(pluginId) ||
          (enabled !== undefined && typeof enabled !== 'boolean')) return false;
      const extended=EXTENDED_PERSISTABLE_PLUGIN_IDS.has(pluginId);
      const next = { ...(extended?extensions:overrides) };
      if (enabled === undefined) delete next[pluginId];
      else next[pluginId] = enabled;
      try {
        storage.setItem(extended?EXTENDED_PLUGIN_PREFERENCES_STORAGE_KEY:PLUGIN_PREFERENCES_STORAGE_KEY, JSON.stringify({ version: 1, overrides: next }));
        if(extended)extensions=next;else overrides = next;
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

export const BOTTOM_DOCK_PREFERENCES_STORAGE_KEY = 'ws:preferences:v1:bottom-dock';
export const BOTTOM_DOCK_HEIGHT_STORAGE_KEY = 'ws:preferences:v1:bottom-dock-height';
const MIN_BOTTOM_DOCK_HEIGHT = 88;
const MAX_BOTTOM_DOCK_HEIGHT = 420;
const BOTTOM_PANEL_KEY = /^[a-z][a-z0-9.-]{2,100}:[a-z][a-z0-9-]{0,47}$/;

export interface BottomDockPreference {
  readonly expanded: boolean;
  readonly selectedKey: string | null;
}

export function readBottomDockPreference(storage: PreferenceStorage | null): BottomDockPreference {
  try {
    const raw = storage?.getItem(BOTTOM_DOCK_PREFERENCES_STORAGE_KEY);
    if (raw === null || raw === undefined || raw.length > 512) return { expanded: false, selectedKey: null };
    const value: unknown = JSON.parse(raw);
    if (!isRecord(value) || !exactKeys(value, ['version', 'expanded', 'selectedKey']) ||
        value.version !== 1 || typeof value.expanded !== 'boolean' ||
        !(value.selectedKey === null || (typeof value.selectedKey === 'string' && BOTTOM_PANEL_KEY.test(value.selectedKey)))) {
      return { expanded: false, selectedKey: null };
    }
    return { expanded: value.expanded, selectedKey: value.selectedKey };
  } catch {
    return { expanded: false, selectedKey: null };
  }
}

export function writeBottomDockPreference(
  storage: PreferenceStorage | null,
  preference: BottomDockPreference,
): boolean {
  if (!storage || typeof preference.expanded !== 'boolean' ||
      !(preference.selectedKey === null ||
        (typeof preference.selectedKey === 'string' && BOTTOM_PANEL_KEY.test(preference.selectedKey)))) return false;
  try {
    storage.setItem(BOTTOM_DOCK_PREFERENCES_STORAGE_KEY, JSON.stringify({
      version: 1,
      expanded: preference.expanded,
      selectedKey: preference.selectedKey,
    }));
    return true;
  } catch {
    return false;
  }
}

export function readBottomDockHeight(storage: PreferenceStorage | null): number | null {
  try {
    const raw = storage?.getItem(BOTTOM_DOCK_HEIGHT_STORAGE_KEY);
    if (raw === null || raw === undefined || raw.length > 64) return null;
    const value: unknown = JSON.parse(raw);
    if (!isRecord(value) || !exactKeys(value, ['version', 'height']) || value.version !== 1 ||
        typeof value.height !== 'number' || !Number.isSafeInteger(value.height) ||
        value.height < MIN_BOTTOM_DOCK_HEIGHT || value.height > MAX_BOTTOM_DOCK_HEIGHT) return null;
    return value.height;
  } catch {
    return null;
  }
}

export function writeBottomDockHeight(storage: PreferenceStorage | null, height: number): boolean {
  if (!storage || !Number.isSafeInteger(height) ||
      height < MIN_BOTTOM_DOCK_HEIGHT || height > MAX_BOTTOM_DOCK_HEIGHT) return false;
  try {
    storage.setItem(BOTTOM_DOCK_HEIGHT_STORAGE_KEY, JSON.stringify({ version: 1, height }));
    return true;
  } catch {
    return false;
  }
}
