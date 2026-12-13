/**
 * Pure data model for the plugin catalog.
 *
 * Each installable plugin has one primary catalog home, derived from the
 * capabilities it contributes. Secondary contributions remain visible in its
 * detail view; they do not duplicate the plugin across categories.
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
export type PluginViewMode = 'cards' | 'list';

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

/**
 * Primary-category precedence is explicit and stable. A plugin that contributes
 * several surfaces appears once, under its most specific product area.
 * Settings is a fallback category only when no primary workspace area exists.
 */
const PRIMARY_CATEGORY_RULES: ReadonlyArray<{
  id: PluginCategoryId;
  capability: string;
}> = [
  { id: 'files', capability: 'file.viewer' },
  { id: 'workspace-pages', capability: 'workspace.primary-page' },
  { id: 'ai-extensions', capability: 'ai.model-adapter' },
  { id: 'side-panels', capability: 'workspace.side-panel' },
  { id: 'bottom-dock', capability: 'workspace.bottom-panel' },
  { id: 'settings', capability: 'workspace.settings-page' },
];

/** Return the single primary category derived from the plugin's manifest. */
export function getPluginCategoryId(capabilities: readonly string[]): PluginCategoryId {
  const match = PRIMARY_CATEGORY_RULES.find((rule) => capabilities.includes(rule.capability));
  return match?.id ?? 'other';
}

/** Compatibility helper for consumers that prefer a collection-shaped result. */
export function getPluginCategoryIds(capabilities: readonly string[]): PluginCategoryId[] {
  return [getPluginCategoryId(capabilities)];
}

/** Count unique plugins; every plugin belongs to exactly one primary category. */
export function getPluginCategoryCounts(
  plugins: readonly PluginCatalogEntry[],
): PluginCategoryCounts {
  const counts = {} as Record<PluginCategoryId, number>;
  for (const category of PLUGIN_CATEGORIES) counts[category.id] = 0;

  const seen = new Set<string>();
  for (const plugin of plugins) {
    if (seen.has(plugin.pluginId)) continue;
    seen.add(plugin.pluginId);
    counts[getPluginCategoryId(plugin.capabilities)] += 1;
  }

  return { all: seen.size, ...counts };
}

/** Hide empty category navigation entries while preserving the stable order. */
export function getVisiblePluginCategories(
  plugins: readonly PluginCatalogEntry[],
) {
  const counts = getPluginCategoryCounts(plugins);
  return PLUGIN_CATEGORIES.filter((category) => counts[category.id] > 0);
}

/** Apply category, activation-state and text filters in one deterministic pass. */
export function filterPluginCatalog<T extends PluginCatalogEntry>(
  plugins: readonly T[],
  filters: PluginCatalogFilters,
): T[] {
  const query = filters.query.trim().toLocaleLowerCase();
  const seen = new Set<string>();

  return plugins.filter((plugin) => {
    if (seen.has(plugin.pluginId)) return false;
    seen.add(plugin.pluginId);

    if (
      filters.category !== 'all' &&
      getPluginCategoryId(plugin.capabilities) !== filters.category
    ) {
      return false;
    }

    if (
      (filters.status === 'enabled' && plugin.status !== 'ACTIVE') ||
      (filters.status === 'disabled' && plugin.status === 'ACTIVE')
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
