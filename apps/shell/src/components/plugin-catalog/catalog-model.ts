/**
 * Pure data model for the plugin catalog.
 *
 * Categories are derived from plugin capability declarations rather than a
 * second, manually maintained plugin-to-category registry. A plugin may
 * appear in more than one category, but remains a single catalog entry.
 */

export const PLUGIN_CATEGORIES = [
  {
    id: 'files',
    label: '文件与预览',
    description: '文件查看器、格式预览与内容呈现。',
    capabilities: ['file.viewer'],
  },
  {
    id: 'workspace-pages',
    label: '工作台页面',
    description: '在工作台主导航中提供独立页面。',
    capabilities: ['workspace.primary-page'],
  },
  {
    id: 'side-panels',
    label: '右侧面板',
    description: '在工作台侧边容器中提供业务面板。',
    capabilities: ['workspace.side-panel'],
  },
  {
    id: 'bottom-dock',
    label: '底部 Dock',
    description: '在工作台底部 Dock 中提供工具或状态面板。',
    capabilities: ['workspace.bottom-panel'],
  },
  {
    id: 'ai-extensions',
    label: 'AI 模型扩展',
    description: '扩展 AI Provider、模型协议与适配能力。',
    capabilities: ['ai.model-adapter'],
  },
  {
    id: 'settings',
    label: '设置扩展',
    description: '为统一设置中心提供插件自有设置页面。',
    capabilities: ['workspace.settings-page'],
  },
  {
    id: 'other',
    label: '其他扩展',
    description: '尚未映射到标准工作台区域的能力。',
    capabilities: [],
  },
] as const;

export type PluginCategoryId = (typeof PLUGIN_CATEGORIES)[number]['id'];
export type PluginCategoryFilter = 'all' | PluginCategoryId;
export type PluginStatusFilter = 'all' | 'enabled' | 'disabled';

export interface PluginCatalogEntry {
  readonly pluginId: string;
  readonly displayName?: string;
  readonly description?: string;
  readonly status: string;
  readonly capabilities: readonly string[];
  readonly fileExtensions: readonly string[];
}

export interface PluginCatalogFilters {
  readonly category: PluginCategoryFilter;
  readonly status: PluginStatusFilter;
  readonly query: string;
}

export type PluginCategoryCounts = Readonly<Record<PluginCategoryId, number> & { all: number }>;

const CAPABILITY_CATEGORY: Readonly<Record<string, PluginCategoryId>> = Object.freeze({
  'file.viewer': 'files',
  'workspace.primary-page': 'workspace-pages',
  'workspace.side-panel': 'side-panels',
  'workspace.bottom-panel': 'bottom-dock',
  'ai.model-adapter': 'ai-extensions',
  'workspace.settings-page': 'settings',
});

/**
 * Return category IDs in the catalog's stable display order.
 *
 * Unknown capabilities are retained under "other". Empty capability lists
 * also resolve to "other", so a plugin never disappears from the catalog.
 */
export function getPluginCategoryIds(capabilities: readonly string[]): PluginCategoryId[] {
  const matches = new Set<PluginCategoryId>();
  for (const capability of capabilities) {
    matches.add(CAPABILITY_CATEGORY[capability] ?? 'other');
  }
  if (matches.size === 0) matches.add('other');
  return PLUGIN_CATEGORIES
    .filter((category) => matches.has(category.id))
    .map((category) => category.id);
}

/** Count unique plugin IDs; a multi-capability plugin counts once per category. */
export function getPluginCategoryCounts(
  plugins: readonly PluginCatalogEntry[],
): PluginCategoryCounts {
  const counts = {} as Record<PluginCategoryId, number>;
  for (const category of PLUGIN_CATEGORIES) {
    const pluginIds = new Set<string>();
    for (const plugin of plugins) {
      if (getPluginCategoryIds(plugin.capabilities).includes(category.id)) {
        pluginIds.add(plugin.pluginId);
      }
    }
    counts[category.id] = pluginIds.size;
  }
  return {
    all: new Set(plugins.map((plugin) => plugin.pluginId)).size,
    ...counts,
  };
}

/** Hide empty category navigation entries while preserving the stable order. */
export function getVisiblePluginCategories(
  plugins: readonly PluginCatalogEntry[],
) {
  const counts = getPluginCategoryCounts(plugins);
  return PLUGIN_CATEGORIES.filter((category) => counts[category.id] > 0);
}

/**
 * Apply category, activation-state and text filters in one deterministic pass.
 * The source order is preserved and no plugin is duplicated for multi-category
 * membership.
 */
export function filterPluginCatalog<T extends PluginCatalogEntry>(
  plugins: readonly T[],
  filters: PluginCatalogFilters,
): T[] {
  const query = filters.query.trim().toLocaleLowerCase();
  return plugins.filter((plugin) => {
    if (
      filters.category !== 'all' &&
      !getPluginCategoryIds(plugin.capabilities).includes(filters.category)
    ) {
      return false;
    }

    if (
      filters.status === 'enabled' && plugin.status !== 'ACTIVE' ||
      filters.status === 'disabled' && plugin.status === 'ACTIVE'
    ) {
      return false;
    }

    if (!query) return true;
    const searchable = [
      plugin.displayName ?? '',
      plugin.description ?? '',
      plugin.pluginId,
      ...plugin.capabilities,
      ...plugin.fileExtensions,
    ].join(' ').toLocaleLowerCase();
    return searchable.includes(query);
  });
}
