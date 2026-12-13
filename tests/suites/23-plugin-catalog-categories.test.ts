import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  PLUGIN_CATEGORIES,
  filterPluginCatalog,
  getPluginCategoryId,
  getPluginCategoryIds,
  getPluginCategoryCounts,
  getVisiblePluginCategories,
  type PluginCatalogEntry,
} from '../../apps/shell/src/components/plugin-catalog/catalog-model.ts';

const plugins: PluginCatalogEntry[] = [
  {
    pluginId: 'weavespace.markdown',
    displayName: 'Markdown',
    description: 'Markdown 文件预览',
    status: 'ACTIVE',
    capabilities: ['file.viewer', 'file.viewer'],
    fileExtensions: ['.md', '.markdown'],
  },
  {
    pluginId: 'weavespace.ai-chat',
    displayName: 'AI 对话',
    description: '项目 AI 对话与设置',
    status: 'ACTIVE',
    capabilities: ['workspace.side-panel', 'workspace.settings-page'],
    fileExtensions: [],
  },
  {
    pluginId: 'weavespace.profile',
    displayName: '个人资料',
    description: '工作台个人资料页面',
    status: 'INACTIVE',
    capabilities: ['workspace.primary-page'],
    fileExtensions: [],
  },
  {
    pluginId: 'weavespace.dock-status',
    displayName: '工作区状态',
    description: '底部 Dock 状态面板',
    status: 'FAILED',
    capabilities: ['workspace.bottom-panel'],
    fileExtensions: [],
  },
  {
    pluginId: 'third-party.experimental',
    displayName: '实验插件',
    description: '提供未来版本能力',
    status: 'REGISTERED',
    capabilities: ['future.experimental-capability'],
    fileExtensions: [],
  },
  {
    pluginId: 'third-party.empty',
    displayName: '无能力插件',
    description: '没有声明能力',
    status: 'REGISTERED',
    capabilities: [],
    fileExtensions: [],
  },
];

test('PLUGIN-CATALOG-01 分类由能力声明推导，并保持确定顺序', () => {
  assert.equal(getPluginCategoryId(['workspace.settings-page', 'file.viewer', 'workspace.side-panel']), 'files');
  assert.equal(getPluginCategoryId(['workspace.side-panel', 'workspace.settings-page']), 'side-panels');
  assert.equal(getPluginCategoryId(['ai.model-adapter', 'workspace.side-panel']), 'ai-extensions');
  assert.deepEqual(getPluginCategoryIds([]), ['other']);
  assert.deepEqual(getPluginCategoryIds(['file.viewer', 'file.viewer']), ['files']);
});

test('PLUGIN-CATALOG-02 已知工作区域各有独立分类，设置贡献不重复占用主分类', () => {
  assert.deepEqual(
    PLUGIN_CATEGORIES.map((category) => category.id),
    ['files', 'workspace-pages', 'side-panels', 'bottom-dock', 'ai-extensions', 'settings', 'other'],
  );
  assert.equal(getPluginCategoryId(['workspace.primary-page']), 'workspace-pages');
  assert.equal(getPluginCategoryId(['workspace.bottom-panel']), 'bottom-dock');
  assert.equal(getPluginCategoryId(['ai.model-adapter']), 'ai-extensions');
  assert.equal(getPluginCategoryId(['workspace.settings-page']), 'settings');
  assert.equal(getPluginCategoryId(['workspace.side-panel', 'workspace.settings-page']), 'side-panels');
});

test('PLUGIN-CATALOG-03 每个插件只计入一个主分类，分类总数与插件总数一致', () => {
  const counts = getPluginCategoryCounts(plugins);
  assert.equal(counts.all, 6);
  assert.equal(counts.files, 1);
  assert.equal(counts['side-panels'], 1);
  assert.equal(counts.settings, 0);
  assert.equal(counts['workspace-pages'], 1);
  assert.equal(counts['bottom-dock'], 1);
  assert.equal(counts.other, 2);
  assert.equal(
    PLUGIN_CATEGORIES.reduce((total, category) => total + counts[category.id], 0),
    counts.all,
  );
});

test('PLUGIN-CATALOG-04 分类导航只显示有插件的区域并保持预设顺序', () => {
  assert.deepEqual(
    getVisiblePluginCategories(plugins).map((category) => category.id),
    ['files', 'workspace-pages', 'side-panels', 'bottom-dock', 'other'],
  );
});

test('PLUGIN-CATALOG-05 分类、状态和搜索条件组合过滤且不重复插件', () => {
  const results = filterPluginCatalog(plugins, {
    category: 'side-panels',
    status: 'enabled',
    query: 'AI 对话',
  });
  assert.deepEqual(results.map((plugin) => plugin.pluginId), ['weavespace.ai-chat']);
  assert.deepEqual(
    filterPluginCatalog(plugins, { category: 'all', status: 'all', query: '' }).map((plugin) => plugin.pluginId),
    plugins.map((plugin) => plugin.pluginId),
  );
  assert.deepEqual(
    filterPluginCatalog(plugins, { category: 'other', status: 'disabled', query: '' }).map((plugin) => plugin.pluginId),
    ['third-party.experimental', 'third-party.empty'],
  );
});

test('PLUGIN-CATALOG-06 搜索覆盖名称、标识、简介、能力与文件扩展名且不区分大小写', () => {
  assert.equal(filterPluginCatalog(plugins, { category: 'all', status: 'all', query: 'MARKDOWN' })[0]?.pluginId, 'weavespace.markdown');
  assert.equal(filterPluginCatalog(plugins, { category: 'all', status: 'all', query: 'future.experimental-capability' })[0]?.pluginId, 'third-party.experimental');
  assert.equal(filterPluginCatalog(plugins, { category: 'all', status: 'all', query: '.MARKDOWN' })[0]?.pluginId, 'weavespace.markdown');
});

test('PLUGIN-CATALOG-07 未知能力与无能力插件归入其他扩展，不会丢失', () => {
  assert.equal(getPluginCategoryId(['future.experimental-capability']), 'other');
  assert.equal(getPluginCategoryId([]), 'other');
  assert.equal(getPluginCategoryId(['workspace.side-panel', 'future.experimental-capability']), 'side-panels');
});

test('PLUGIN-CATALOG-08 重复插件身份不会造成列表与计数重复', () => {
  const duplicated = [...plugins, plugins[0]];
  assert.equal(getPluginCategoryCounts(duplicated).all, plugins.length);
  assert.equal(
    filterPluginCatalog(duplicated, { category: 'all', status: 'all', query: '' }).length,
    plugins.length,
  );
});
