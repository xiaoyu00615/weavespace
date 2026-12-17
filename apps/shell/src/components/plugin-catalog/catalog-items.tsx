import type { PluginCatalogItem, PluginToggleHandler } from './catalog-primitives';
import {
  PluginAction, PluginGlyph, PluginStatus, PluginUnavailableAction,
  categoryLabel, pageLabel, regionLabel,
} from './catalog-primitives';
import { getPluginCategoryId, type PluginViewMode } from './catalog-model';
import { PluginDetails } from './catalog-details';

export function PluginCatalogItems({ items, selected, viewMode, ready, onSelect, onShowDetails, onToggle }: {
  items: readonly PluginCatalogItem[];
  selected: PluginCatalogItem | null;
  viewMode: PluginViewMode;
  ready: boolean;
  onSelect: (pluginId: string) => void;
  onShowDetails: (pluginId: string) => void;
  onToggle: PluginToggleHandler;
}) {
  if (viewMode === 'cards') {
    return (
      <div className="plugin-manager__cards" aria-label="插件卡片列表">
        {items.map((item) => {
          const categoryId = getPluginCategoryId(item.capabilities);
          const selectedCard = selected?.pluginId === item.pluginId;
          return (
            <article className={selectedCard ? 'plugin-manager__card plugin-manager__card--selected' : 'plugin-manager__card'} key={item.pluginId}>
              <button
                type="button"
                className="plugin-manager__card-select"
                data-plugin-select={item.pluginId}
                aria-pressed={selectedCard}
                onClick={() => onSelect(item.pluginId)}
              >
                <div className="plugin-manager__card-top">
                  <PluginGlyph plugin={item} />
                  <PluginStatus status={item.status} conflict={item.conflict} />
                </div>
                <div className="plugin-manager__card-copy">
                  <h3>{item.displayName ?? item.pluginId}</h3>
                  <p>{item.description ?? '该插件尚未提供中文简介。'}</p>
                </div>
                <div className="plugin-manager__card-tags">
                  <span className="plugin-manager__category-tag">{categoryLabel(categoryId)}</span>
                  {item.fileExtensions.slice(0, 3).map((extension) => (
                    <code key={extension}>{extension}</code>
                  ))}
                  {item.fileExtensions.length > 3 && <span>+{item.fileExtensions.length - 3}</span>}
                  {item.ownedPages.slice(0, 1).map((page) => (
                    <span className="plugin-manager__chip" key={'page:' + page}>{pageLabel(page)} · 主导航页面</span>
                  ))}
                  {item.locations.slice(0, 2).map((location) => (
                    <span className="plugin-manager__chip" key={location.pageKey + ':' + location.regionId + ':' + location.contributionLocalId}>
                      {pageLabel(location.pageKey)} · {regionLabel(location.regionId)}
                    </span>
                  ))}
                  {item.locations.length > 2 && <span>+{item.locations.length - 2} 处</span>}
                </div>
              </button>
              <footer className="plugin-manager__card-footer">
                <span className="plugin-manager__card-id" title={item.pluginId}>{item.pluginId}</span>
                <div className="plugin-manager__card-actions">
                  <button type="button" className="plugin-manager__details-link" onClick={() => onShowDetails(item.pluginId)}>详情</button>
                  {item.plugin && !item.conflict
                    ? <PluginAction plugin={item.plugin} ready={ready} onToggle={onToggle} />
                    : <PluginUnavailableAction />}
                </div>
              </footer>
            </article>
          );
        })}
      </div>
    );
  }

  return (
    <div className="plugin-manager__list-layout">
      <aside className="plugin-manager__list-sidebar" aria-label="插件列表">
        <div className="plugin-manager__list-heading">
          <strong>插件列表</strong>
          <span>{items.length}</span>
        </div>
        <ul className="plugin-manager__list">
          {items.map((item) => {
            const selectedRow = selected?.pluginId === item.pluginId;
            return (
              <li key={item.pluginId}>
                <button
                  type="button"
                  className={selectedRow ? 'plugin-manager__item plugin-manager__item--selected' : 'plugin-manager__item'}
                  data-plugin-select={item.pluginId}
                  aria-pressed={selectedRow}
                  onClick={() => onSelect(item.pluginId)}
                >
                  <PluginGlyph plugin={item} />
                  <span className="plugin-manager__item-copy">
                    <span className="plugin-manager__item-title">
                      <strong>{item.displayName ?? item.pluginId}</strong>
                      <PluginStatus status={item.status} conflict={item.conflict} />
                    </span>
                    <span className="plugin-manager__item-description">{item.description ?? '该插件尚未提供中文简介。'}</span>
                    <span className="plugin-manager__item-meta">
                      {categoryLabel(getPluginCategoryId(item.capabilities))} · {item.ownedPages.length + item.locations.length} 个页面/区块位置
                    </span>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      </aside>

      <section className="plugin-manager__detail" aria-label="插件详细介绍">
        {selected ? (
          <PluginDetails item={selected} ready={ready} onToggle={onToggle} />
        ) : (
          <div className="plugin-manager__detail-empty">
            <span className="plugin-manager__detail-empty-mark" aria-hidden="true">⌘</span>
            <h2>选择一个插件</h2>
            <p>查看插件功能、投放位置、版本、依赖和权限声明。</p>
          </div>
        )}
      </section>
    </div>
  );
}
