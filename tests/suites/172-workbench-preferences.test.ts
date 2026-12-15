import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  AI_CHAT_PLUGIN_ID,
  BOTTOM_DOCK_HEIGHT_STORAGE_KEY,
  BOTTOM_DOCK_PREFERENCES_STORAGE_KEY,
  DSH_AGENT_PLUGIN_ID,
  PLUGIN_PREFERENCES_STORAGE_KEY,
  PLUGIN_CATALOG_VIEW_PREFERENCE_STORAGE_KEY,
  PROJECT_SIDEBAR_WIDTH_STORAGE_KEY,
  createPluginPreferenceStore,
  readBottomDockHeight,
  readBottomDockPreference,
  readPluginCatalogViewMode,
  isPersistablePluginId,
  readProjectSidebarWidth,
  shouldActivatePlugin,
  writeProjectSidebarWidth,
  writeBottomDockHeight,
  writeBottomDockPreference,
  writePluginCatalogViewMode,
  type PreferenceStorage,
  type PluginCatalogViewPreferenceMode,
} from '../../apps/shell/src/preferences/workbench-preferences.ts';

class MemoryStorage implements PreferenceStorage {
  readonly values = new Map<string, string>();
  getItem(key: string): string | null { return this.values.get(key) ?? null; }
  setItem(key: string, value: string): void { this.values.set(key, value); }
}

test('WB-PREF-01 plugin activation overrides survive a new store instance', () => {
  const storage = new MemoryStorage();
  const first = createPluginPreferenceStore(storage);
  assert.equal(first.get(AI_CHAT_PLUGIN_ID), undefined);
  assert.equal(shouldActivatePlugin(AI_CHAT_PLUGIN_ID, false, first), false);
  assert.equal(first.set(AI_CHAT_PLUGIN_ID, true), true);
  assert.equal(first.set('weavespace.markdown', false), true);

  const restored = createPluginPreferenceStore(storage);
  assert.equal(restored.get(AI_CHAT_PLUGIN_ID), true);
  assert.equal(restored.get('weavespace.markdown'), false);
  assert.equal(shouldActivatePlugin(AI_CHAT_PLUGIN_ID, false, restored), true);
  assert.equal(shouldActivatePlugin('weavespace.markdown', true, restored), false);
  assert.equal(shouldActivatePlugin('weavespace.plaintext', true, restored), true);
});

test('WB-PREF-02 DSH is never persisted or auto-activated by preferences', () => {
  const storage = new MemoryStorage();
  const preferences = createPluginPreferenceStore(storage);
  assert.equal(isPersistablePluginId(DSH_AGENT_PLUGIN_ID), false);
  assert.equal(preferences.set(DSH_AGENT_PLUGIN_ID, true), false);
  assert.equal(preferences.get(DSH_AGENT_PLUGIN_ID), undefined);
  assert.equal(shouldActivatePlugin(DSH_AGENT_PLUGIN_ID, true, preferences), false);
  assert.equal(storage.getItem(PLUGIN_PREFERENCES_STORAGE_KEY), null);
});

test('WB-PREF-03 malformed, oversized, unknown or wrong-version plugin preferences fail closed', () => {
  const storage = new MemoryStorage();
  for (const raw of [
    '{',
    'x'.repeat(4097),
    JSON.stringify({ version: 2, overrides: { [AI_CHAT_PLUGIN_ID]: true } }),
    JSON.stringify({ version: 1, overrides: { 'unknown.plugin': true } }),
    JSON.stringify({ version: 1, overrides: { [AI_CHAT_PLUGIN_ID]: 'true' } }),
    JSON.stringify({ version: 1, overrides: {}, extra: true }),
  ]) {
    storage.values.set(PLUGIN_PREFERENCES_STORAGE_KEY, raw);
    const preferences = createPluginPreferenceStore(storage);
    assert.equal(preferences.get(AI_CHAT_PLUGIN_ID), undefined);
    assert.equal(shouldActivatePlugin(AI_CHAT_PLUGIN_ID, false, preferences), false);
  }
});

test('WB-PREF-04 clearing an override returns to manifest default', () => {
  const storage = new MemoryStorage();
  const preferences = createPluginPreferenceStore(storage);
  assert.equal(preferences.set('weavespace.markdown', false), true);
  assert.equal(preferences.get('weavespace.markdown'), false);
  assert.equal(preferences.set('weavespace.markdown', undefined), true);
  const restored = createPluginPreferenceStore(storage);
  assert.equal(restored.get('weavespace.markdown'), undefined);
  assert.equal(shouldActivatePlugin('weavespace.markdown', true, restored), true);
});

test('WB-PREF-05 unavailable storage is non-throwing and never claims a write', () => {
  const broken: PreferenceStorage = {
    getItem() { throw new Error('blocked'); },
    setItem() { throw new Error('blocked'); },
  };
  const preferences = createPluginPreferenceStore(broken);
  assert.equal(preferences.get(AI_CHAT_PLUGIN_ID), undefined);
  assert.equal(preferences.set(AI_CHAT_PLUGIN_ID, true), false);
  assert.equal(readProjectSidebarWidth(broken), 260);
  assert.equal(writeProjectSidebarWidth(broken, 300), false);
});

test('WB-PREF-06 project sidebar width is versioned, bounded and restored', () => {
  const storage = new MemoryStorage();
  assert.equal(readProjectSidebarWidth(storage), 260);
  assert.equal(writeProjectSidebarWidth(storage, 420), true);
  assert.equal(storage.getItem(PROJECT_SIDEBAR_WIDTH_STORAGE_KEY), JSON.stringify({ version: 1, width: 420 }));
  assert.equal(readProjectSidebarWidth(storage), 420);

  for (const invalid of [0, 561, -1, 260.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.equal(writeProjectSidebarWidth(storage, invalid), false);
  }
  storage.values.set(PROJECT_SIDEBAR_WIDTH_STORAGE_KEY, JSON.stringify({ version: 2, width: 420 }));
  assert.equal(readProjectSidebarWidth(storage), 260);
  storage.values.set(PROJECT_SIDEBAR_WIDTH_STORAGE_KEY, JSON.stringify({ version: 1, width: 999 }));
  assert.equal(readProjectSidebarWidth(storage), 260);
});

test('WB-PREF-07 bottom Dock expanded and selected panel state survive reload', () => {
  const storage = new MemoryStorage();
  assert.deepEqual(readBottomDockPreference(storage), { expanded: false, selectedKey: null });
  const preference = { expanded: true, selectedKey: 'weavespace.dock-status:status' };
  assert.equal(writeBottomDockPreference(storage, preference), true);
  assert.equal(storage.getItem(BOTTOM_DOCK_PREFERENCES_STORAGE_KEY), JSON.stringify({ version: 1, ...preference }));
  assert.deepEqual(readBottomDockPreference(storage), preference);
  assert.equal(writeBottomDockPreference(storage, { expanded: true, selectedKey: '../unsafe' }), false);
  storage.values.set(BOTTOM_DOCK_PREFERENCES_STORAGE_KEY, JSON.stringify({ version: 2, ...preference }));
  assert.deepEqual(readBottomDockPreference(storage), { expanded: false, selectedKey: null });
});

test('WB-PREF-08 bottom Dock height is bounded, versioned and restored', () => {
  const storage = new MemoryStorage();
  assert.equal(readBottomDockHeight(storage), null);
  assert.equal(writeBottomDockHeight(storage, 180), true);
  assert.equal(storage.getItem(BOTTOM_DOCK_HEIGHT_STORAGE_KEY), JSON.stringify({ version: 1, height: 180 }));
  assert.equal(readBottomDockHeight(storage), 180);
  for (const invalid of [87, 421, -1, 180.5, Number.NaN, Number.POSITIVE_INFINITY]) {
    assert.equal(writeBottomDockHeight(storage, invalid), false);
  }
  storage.values.set(BOTTOM_DOCK_HEIGHT_STORAGE_KEY, JSON.stringify({ version: 2, height: 180 }));
  assert.equal(readBottomDockHeight(storage), null);
});

test('WB-PREF-09 image viewer disabled and enabled states survive new preference stores', () => {
  const id='weavespace.image-viewer';const storage=new MemoryStorage();
  const first=createPluginPreferenceStore(storage);
  assert.equal(shouldActivatePlugin(id,true,first),true);
  assert.equal(first.set(id,false),true);
  const second=createPluginPreferenceStore(storage);
  assert.equal(shouldActivatePlugin(id,true,second),false);
  assert.equal(second.set(id,true),true);
  assert.equal(shouldActivatePlugin(id,true,createPluginPreferenceStore(storage)),true);
  assert.equal(shouldActivatePlugin(DSH_AGENT_PLUGIN_ID,true,createPluginPreferenceStore(storage)),false);
});

test('WB-PREF-10 plugin catalog view mode defaults, persists and stays separate from activation overrides', () => {
  const storage = new MemoryStorage();
  assert.equal(readPluginCatalogViewMode(storage), 'cards');
  assert.equal(writePluginCatalogViewMode(storage, 'list'), true);
  assert.equal(
    storage.getItem(PLUGIN_CATALOG_VIEW_PREFERENCE_STORAGE_KEY),
    JSON.stringify({ version: 1, viewMode: 'list' }),
  );
  assert.equal(readPluginCatalogViewMode(storage), 'list');
  assert.equal(readPluginCatalogViewMode(storage), 'list', 'a new component instance restores the saved view');
  assert.equal(writePluginCatalogViewMode(storage, 'cards'), true);
  assert.equal(readPluginCatalogViewMode(storage), 'cards');

  assert.equal(storage.getItem(PLUGIN_PREFERENCES_STORAGE_KEY), null, 'view mode must not share plugin activation storage');
  const activation = createPluginPreferenceStore(storage);
  assert.equal(activation.get('weavespace.markdown'), undefined);
  assert.equal(activation.set('weavespace.markdown', false), true);
  assert.equal(readPluginCatalogViewMode(storage), 'cards');
});

test('WB-PREF-11 invalid or unavailable plugin catalog view preferences safely fall back', () => {
  const storage = new MemoryStorage();
  for (const raw of [
    '{',
    'x'.repeat(65),
    JSON.stringify({ version: 2, viewMode: 'list' }),
    JSON.stringify({ version: 1, viewMode: 'grid' }),
    JSON.stringify({ version: 1, viewMode: 'list', extra: true }),
    JSON.stringify({ version: 1, viewMode: 1 }),
  ]) {
    storage.values.set(PLUGIN_CATALOG_VIEW_PREFERENCE_STORAGE_KEY, raw);
    assert.equal(readPluginCatalogViewMode(storage), 'cards');
  }

  assert.equal(
    writePluginCatalogViewMode(storage, 'grid' as PluginCatalogViewPreferenceMode),
    false,
  );
  assert.equal(readPluginCatalogViewMode(null), 'cards');
  assert.equal(writePluginCatalogViewMode(null, 'list'), false);

  const broken: PreferenceStorage = {
    getItem() { throw new Error('blocked'); },
    setItem() { throw new Error('blocked'); },
  };
  assert.equal(readPluginCatalogViewMode(broken), 'cards');
  assert.equal(writePluginCatalogViewMode(broken, 'list'), false);
});
