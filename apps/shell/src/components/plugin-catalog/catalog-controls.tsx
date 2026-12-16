import type { PluginCategoryFilter, PluginStatusFilter, PluginViewMode, PluginCategoryCounts } from './catalog-model';
import { PLUGIN_CATEGORIES } from './catalog-model';
import type { PluginCatalogItem } from './catalog-primitives';
import { PLUGIN_STATUS_FILTERS, pageLabel, regionLabel } from './catalog-primitives';

interface RegionOption { id: string; label: string; count: number; }
interface PageOption { key: string; label: string; count: number; regions: RegionOption[]; }

const ALL_PAGES = 'all';
const PRIMARY_PAGES = '@primary-pages';
const GLOBAL_SERVICES = '@global-services';
const UNPLACED = '@unplaced';

export function PluginCatalogHeader({ counts, activeCount, disabledCount, conflictCount, query, viewMode, ready, onQueryChange, onViewModeChange }: {
  counts: PluginCategoryCounts;
  activeCount: number;
  disabledCount: number;
  conflictCount: number;
  ready: boolean;
  query: string;
  viewMode: PluginViewMode;
  onQueryChange: (value: string) => void;
  onViewModeChange: (value: PluginViewMode) => void;
}) {
  return (
    <header className="plugin-manager__header">
      <div className="plugin-manager__heading">
        <div className="plugin-manager__title-row">
          <h2>插件中心</h2>
          <span className="plugin-manager__count">{ready ? counts.all : '…'}</span>
        </div>
        <p>按页面与功能区块定位扩展，查看能力、状态与权限。</p>
        <div className="plugin-manager__summary">
          <span><i className="plugin-manager__summary-dot plugin-manager__summary-dot--active" />{ready ? activeCount : '—'} 个已启用</span>
          <span><i className="plugin-manager__summary-dot" />{ready ? disabledCount : '—'} 个未启用</span>
          {ready && conflictCount > 0 && <span>{conflictCount} 个身份待核验</span>}
        </div>
      </div>
      <div className="plugin-manager__toolbar">
        <label className="plugin-manager__search">
          <svg viewBox="0 0 20 20" aria-hidden="true" focusable="false">
            <circle cx="8.8" cy="8.8" r="5.6" /><path d="m13 13 4 4" />
          </svg>
          <input type="search" aria-label="搜索插件" placeholder="搜索插件名称、能力或文件类型" value={query}
            onChange={(event) => onQueryChange(event.currentTarget.value)} />
        </label>
        <div className="plugin-manager__view-switch" role="group" aria-label="插件显示模式">
          {(['cards', 'list'] as const).map((mode) => (
            <button key={mode} type="button" data-plugin-view={mode}
              className={viewMode === mode ? 'plugin-manager__view-button plugin-manager__view-button--active' : 'plugin-manager__view-button'}
              aria-pressed={viewMode === mode} onClick={() => onViewModeChange(mode)}>
              {mode === 'cards' ? (
                <svg viewBox="0 0 16 16" aria-hidden="true"><rect x="1.5" y="1.5" width="5.2" height="5.2" rx="1" /><rect x="9.3" y="1.5" width="5.2" height="5.2" rx="1" /><rect x="1.5" y="9.3" width="5.2" height="5.2" rx="1" /><rect x="9.3" y="9.3" width="5.2" height="5.2" rx="1" /></svg>
              ) : (
                <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5.5 3h9M5.5 8h9m-9 5h9" /><rect x="1.5" y="1.5" width="2" height="2" rx=".4" /><rect x="1.5" y="6.5" width="2" height="2" rx=".4" /><rect x="1.5" y="11.5" width="2" height="2" rx=".4" /></svg>
              )}
              {mode === 'cards' ? '卡片' : '列表'}
            </button>
          ))}
        </div>
      </div>
    </header>
  );
}

export function PluginCategoryNav({ category, categories, counts, ready, onChange }: {
  category: PluginCategoryFilter;
  categories: readonly (typeof PLUGIN_CATEGORIES)[number][];
  counts: PluginCategoryCounts;
  ready: boolean;
  onChange: (value: PluginCategoryFilter) => void;
}) {
  return (
    <nav className="plugin-manager__category-nav" aria-label="插件分类">
      <button type="button" data-plugin-category="all"
        className={category === 'all' ? 'plugin-manager__category-button plugin-manager__category-button--active' : 'plugin-manager__category-button'}
        aria-pressed={category === 'all'} onClick={() => onChange('all')}>
        <span>全部插件</span><span className="plugin-manager__category-count">{ready ? counts.all : '—'}</span>
      </button>
      {categories.map((item) => (
        <button key={item.id} type="button" data-plugin-category={item.id}
          className={category === item.id ? 'plugin-manager__category-button plugin-manager__category-button--active' : 'plugin-manager__category-button'}
          aria-pressed={category === item.id} onClick={() => onChange(item.id)}>
          <span>{item.label}</span><span className="plugin-manager__category-count">{ready ? counts[item.id] : '—'}</span>
        </button>
      ))}
    </nav>
  );
}

export function PluginPlacementNav({ items, pageKey, regionId, onPageChange, onRegionChange }: {
  items: readonly PluginCatalogItem[];
  pageKey: string;
  regionId: string;
  onPageChange: (value: string) => void;
  onRegionChange: (value: string) => void;
}) {
  const pageMap = new Map<string, Map<string, Set<string>>>();
  const pageOwners = new Map<string, Set<string>>();
  for (const item of items) {
    for (const page of item.ownedPages) {
      const owners = pageOwners.get(page) ?? new Set<string>();
      owners.add(item.pluginId);
      pageOwners.set(page, owners);
      if (!pageMap.has(page)) pageMap.set(page, new Map<string, Set<string>>());
    }
    for (const location of item.locations) {
      const regions = pageMap.get(location.pageKey) ?? new Map<string, Set<string>>();
      const plugins = regions.get(location.regionId) ?? new Set<string>();
      plugins.add(item.pluginId);
      regions.set(location.regionId, plugins);
      pageMap.set(location.pageKey, regions);
    }
  }

  const pages: PageOption[] = Array.from(pageMap.entries()).map(([key, regionMap]) => {
    const pluginIds = new Set<string>(pageOwners.get(key) ?? []);
    const regions = Array.from(regionMap.entries()).map(([id, ids]) => {
      ids.forEach((pluginId) => pluginIds.add(pluginId));
      return { id, label: regionLabel(id), count: ids.size };
    }).sort((a, b) => a.label.localeCompare(b.label, 'zh-CN'));
    return { key, label: pageLabel(key), count: pluginIds.size, regions };
  }).sort((a, b) => a.label.localeCompare(b.label, 'zh-CN'));

  const primaryPageCount = items.filter((item) => !item.conflict && item.ownedPages.length > 0).length;
  const globalCount = items.filter((item) => item.group === 'global-service').length;
  const unplacedCount = items.filter((item) => item.group === 'unplaced').length;
  const virtualPages: PageOption[] = [
    { key: PRIMARY_PAGES, label: '独立页面', count: primaryPageCount, regions: [] },
    { key: GLOBAL_SERVICES, label: '全局服务', count: globalCount, regions: [] },
    { key: UNPLACED, label: '未分配位置', count: unplacedCount, regions: [] },
  ].filter((item) => item.count > 0);

  const regionMap = new Map<string, Set<string>>();
  for (const page of pages) {
    if (pageKey !== ALL_PAGES && page.key !== pageKey) continue;
    for (const region of page.regions) {
      const ids = regionMap.get(region.id) ?? new Set<string>();
      for (const item of items) {
        if (item.locations.some((location) => location.pageKey === page.key && location.regionId === region.id)) ids.add(item.pluginId);
      }
      regionMap.set(region.id, ids);
    }
  }
  const regions: RegionOption[] = Array.from(regionMap.entries()).map(([id, ids]) => ({
    id, label: regionLabel(id), count: ids.size,
  })).sort((a, b) => a.label.localeCompare(b.label, 'zh-CN'));
  const isVirtualPage = pageKey === PRIMARY_PAGES || pageKey === GLOBAL_SERVICES || pageKey === UNPLACED;

  return (
    <nav className="plugin-manager__placement-nav" aria-label="三级插件位置目录">
      <div className="plugin-manager__placement-level" data-catalog-depth="page">
        <span className="plugin-manager__placement-label">页面</span>
        <button type="button" data-catalog-page={ALL_PAGES}
          className={pageKey === ALL_PAGES ? 'plugin-manager__placement-button plugin-manager__placement-button--active' : 'plugin-manager__placement-button'}
          aria-pressed={pageKey === ALL_PAGES} onClick={() => onPageChange(ALL_PAGES)}>
          全部页面
        </button>
        {pages.concat(virtualPages).map((page) => (
          <button key={page.key} type="button" data-catalog-page={page.key}
            className={pageKey === page.key ? 'plugin-manager__placement-button plugin-manager__placement-button--active' : 'plugin-manager__placement-button'}
            aria-pressed={pageKey === page.key} onClick={() => onPageChange(page.key)}>
            {page.label}<span>{page.count}</span>
          </button>
        ))}
      </div>
      <div className="plugin-manager__placement-level" data-catalog-depth="region">
        <span className="plugin-manager__placement-label">功能区块</span>
        <button type="button" data-catalog-region="all"
          className={regionId === 'all' ? 'plugin-manager__placement-button plugin-manager__placement-button--active' : 'plugin-manager__placement-button'}
          aria-pressed={regionId === 'all'} disabled={isVirtualPage} onClick={() => onRegionChange('all')}>
          全部功能区
        </button>
        {regions.map((region) => (
          <button key={region.id} type="button" data-catalog-region={region.id}
            className={regionId === region.id ? 'plugin-manager__placement-button plugin-manager__placement-button--active' : 'plugin-manager__placement-button'}
            aria-pressed={regionId === region.id} onClick={() => onRegionChange(region.id)}>
            {region.label}<span>{region.count}</span>
          </button>
        ))}
        {isVirtualPage && <span className="plugin-manager__placement-hint">该分组不属于页面功能区投放</span>}
      </div>
    </nav>
  );
}

export function PluginStatusFilters({ status, allCount, enabledCount, disabledCount, resultCount, ready, onChange }: {
  status: PluginStatusFilter;
  allCount: number;
  enabledCount: number;
  disabledCount: number;
  resultCount: number;
  ready: boolean;
  onChange: (value: PluginStatusFilter) => void;
}) {
  const counts = { all: allCount, enabled: enabledCount, disabled: disabledCount };
  return (
    <div className="plugin-manager__filters" role="group" aria-label="插件状态筛选">
      {PLUGIN_STATUS_FILTERS.map((item) => (
        <button key={item.key} type="button"
          className={status === item.key ? 'plugin-manager__filter plugin-manager__filter--active' : 'plugin-manager__filter'}
          aria-pressed={status === item.key} onClick={() => onChange(item.key)}>
          {item.label}<span>{ready ? counts[item.key] : '—'}</span>
        </button>
      ))}
      <span className="plugin-manager__result-count">{ready ? '显示 ' + resultCount + ' / ' + allCount + ' 个插件' : '正在读取插件注册表…'}</span>
    </div>
  );
}
