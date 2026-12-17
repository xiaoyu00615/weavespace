import { useEffect, useMemo, useState } from 'react';
import {
  getBrowserPreferenceStorage,
  readPluginCatalogViewMode,
  writePluginCatalogViewMode,
} from '../preferences/workbench-preferences';
import type { ShellPluginInfo } from '../capabilities/registry';
import { useCapabilities } from '../capabilities/CapabilityContext';
import {
  filterPluginCatalog,
  getPluginCategoryCounts,
  getVisiblePluginCategories,
  type PluginCategoryFilter,
  type PluginStatusFilter,
  type PluginViewMode,
} from './plugin-catalog/catalog-model';
import { projectPluginCatalog, type PluginCatalogProjection, type PluginCatalogProjectionRow } from './plugin-catalog/catalog-placement-model';
import type { PluginCatalogItem } from './plugin-catalog/catalog-primitives';
import {
  PluginCatalogHeader, PluginCategoryNav, PluginPlacementNav, PluginStatusFilters,
} from './plugin-catalog/catalog-controls';
import { PluginCatalogItems } from './plugin-catalog/catalog-items';
import { WORKBENCH_CATALOG_PLACEMENTS } from '../../../../packages/contracts/project-workbench-regions.ts';
import './PluginPanel.css';
import './plugin-catalog/catalog-responsive.css';

const EMPTY_PROJECTION: PluginCatalogProjection = {
  rows: [], pluginCount: 0, activeCount: 0, placementCount: 0, declaredCount: 0,
};
const ALL_PAGES = 'all';
const PRIMARY_PAGES = '@primary-pages';
const GLOBAL_SERVICES = '@global-services';
const UNPLACED = '@unplaced';

function toCatalogItem(row: PluginCatalogProjectionRow): PluginCatalogItem {
  const fact = row.plugin;
  const conflict = row.conflict || !fact;
  const plugin: ShellPluginInfo | null = conflict || !fact ? null : {
    pluginId: fact.pluginId,
    version: fact.version ?? '',
    apiVersion: fact.apiVersion ?? '',
    status: fact.status as ShellPluginInfo['status'],
    capabilities: [...fact.capabilities],
    fileExtensions: [...(fact.fileExtensions ?? [])],
    requires: [...(fact.requires ?? [])],
    requestedPermissions: [...(fact.requestedPermissions ?? [])],
    entrypoints: { ...(fact.entrypoints ?? {}) },
    ...(fact.protectedPage ? { protectedPage: true } : {}),
    ...(fact.displayName ? { displayName: fact.displayName } : {}),
    ...(fact.description ? { description: fact.description } : {}),
    ...(fact.errorCode ? { errorCode: fact.errorCode } : {}),
    ...(fact.errorMessage ? { errorMessage: fact.errorMessage } : {}),
  };
  return {
    pluginId: row.pluginId,
    plugin,
    conflict,
    group: row.group,
    locations: row.locations,
    ownedPages: row.ownedPages,
    activeOwnedPages: row.activeOwnedPages,
    displayName: conflict ? '插件身份冲突' : plugin?.displayName,
    description: conflict ? '同一插件标识存在冲突记录，启停操作已禁用。' : plugin?.description,
    status: conflict ? 'CONFLICT' : plugin?.status ?? 'UNKNOWN',
    capabilities: plugin?.capabilities ?? [],
    fileExtensions: plugin?.fileExtensions ?? [],
  };
}

function matchesPlacement(item: PluginCatalogItem, pageKey: string, regionId: string): boolean {
  if (pageKey === PRIMARY_PAGES) return !item.conflict && item.ownedPages.length > 0;
  if (pageKey === GLOBAL_SERVICES) return item.group === 'global-service';
  if (pageKey === UNPLACED) return item.group === 'unplaced';
  if (pageKey === ALL_PAGES) return regionId === 'all' || item.locations.some((location) => location.regionId === regionId);
  if (regionId === 'all' && item.ownedPages.includes(pageKey)) return true;
  return item.locations.some((location) =>
    location.pageKey === pageKey && (regionId === 'all' || location.regionId === regionId));
}

export function PluginPanel() {
  const { registry, ready, revision, toggle, notice } = useCapabilities();
  const [hostRevision, setHostRevision] = useState(0);
  void hostRevision;

  useEffect(() => {
    let alive = true;
    void registry.refreshHostPlugins?.().then(() => {
      if (alive) setHostRevision((value) => value + 1);
    });
    return () => { alive = false; };
  }, [registry]);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [category, setCategory] = useState<PluginCategoryFilter>('all');
  const [status, setStatus] = useState<PluginStatusFilter>('all');
  const [pageKey, setPageKey] = useState(ALL_PAGES);
  const [regionId, setRegionId] = useState('all');
  const [viewMode, setViewMode] = useState<PluginViewMode>(
    () => readPluginCatalogViewMode(getBrowserPreferenceStorage()),
  );

  // revision 是注册表订阅信号：状态变化后重新读取唯一插件事实与位置投影。
  void revision;
  const projection = useMemo(() => ready
    ? projectPluginCatalog({ ...registry.pluginCatalogFacts(), declarations: WORKBENCH_CATALOG_PLACEMENTS })
    : EMPTY_PROJECTION,
    [registry, ready, revision, hostRevision]);
  const items = projection.rows.map(toCatalogItem);
  const counts = getPluginCategoryCounts(items);
  const categories = getVisiblePluginCategories(items);
  const activeCount = projection.activeCount;
  const disabledCount = items.filter((item) => !item.conflict && item.status !== 'ACTIVE').length;
  const conflictCount = items.filter((item) => item.conflict).length;

  const placementFiltered = items.filter((item) => matchesPlacement(item, pageKey, regionId));
  const categoryAndSearch = filterPluginCatalog(placementFiltered, { category, status: 'all', query });
  const visiblePlugins = categoryAndSearch.filter((item) => {
    if (status === 'all') return true;
    if (item.conflict) return false;
    return status === 'enabled' ? item.status === 'ACTIVE' : item.status !== 'ACTIVE';
  });
  const selected = visiblePlugins.find((plugin) => plugin.pluginId === selectedId) ?? visiblePlugins[0] ?? null;

  const changeCategory = (nextCategory: PluginCategoryFilter) => {
    setCategory(nextCategory);
    setSelectedId(null);
  };
  const changePage = (nextPage: string) => {
    setPageKey(nextPage);
    setRegionId('all');
    setSelectedId(null);
  };
  const changeRegion = (nextRegion: string) => {
    setRegionId(nextRegion);
    setSelectedId(null);
  };
  const changeViewMode = (nextMode: PluginViewMode) => {
    setViewMode(nextMode);
    writePluginCatalogViewMode(getBrowserPreferenceStorage(), nextMode);
  };
  const selectPlugin = (pluginId: string) => setSelectedId(pluginId);
  const showDetails = (pluginId: string) => {
    setSelectedId(pluginId);
    changeViewMode('list');
  };

  return (
    <section className="plugin-manager" aria-label="插件中心">
      <PluginCatalogHeader
        counts={counts} ready={ready} activeCount={activeCount}
        disabledCount={ready ? disabledCount : 0} conflictCount={ready ? conflictCount : 0}
        query={query} viewMode={viewMode} onQueryChange={setQuery} onViewModeChange={changeViewMode}
      />
      <PluginCategoryNav category={category} categories={categories} counts={counts} ready={ready} onChange={changeCategory} />
      <PluginPlacementNav items={items} pageKey={pageKey} regionId={regionId} onPageChange={changePage} onRegionChange={changeRegion} />
      <PluginStatusFilters
        status={status} allCount={ready ? items.length : 0} enabledCount={ready ? activeCount : 0}
        disabledCount={disabledCount} resultCount={visiblePlugins.length} ready={ready}
        onChange={setStatus}
      />

      <main className="plugin-manager__content">
        {!ready ? (
          <div className="plugin-manager__empty plugin-manager__empty--loading">正在读取插件注册表…</div>
        ) : visiblePlugins.length === 0 ? (
          <div className="plugin-manager__empty plugin-manager__empty--large">
            <span className="plugin-manager__empty-mark" aria-hidden="true">⌕</span>
            <strong>没有找到符合条件的插件</strong>
            <span>尝试更换页面、功能区、分类、状态或搜索关键词。</span>
            <button type="button" className="plugin-manager__reset" onClick={() => {
              setPageKey(ALL_PAGES);
              setRegionId('all');
              setCategory('all');
              setStatus('all');
              setQuery('');
              setSelectedId(null);
            }}>清除筛选条件</button>
          </div>
        ) : (
          <PluginCatalogItems
            items={visiblePlugins} selected={selected} viewMode={viewMode} ready={ready}
            onSelect={selectPlugin} onShowDetails={showDetails}
            onToggle={(pluginId, enabled) => void toggle(pluginId, enabled)}
          />
        )}
      </main>

      <footer className="plugin-manager__notice" role="status" aria-live="polite">
        {notice || '插件由独立模块提供。停用只影响对应功能；存在未保存内容时，系统会阻止停用。'}
      </footer>
    </section>
  );
}
