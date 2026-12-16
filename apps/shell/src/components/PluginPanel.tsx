import { useEffect, useState } from 'react';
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
  getPluginCategoryId,
  getVisiblePluginCategories,
  PLUGIN_CATEGORIES,
  type PluginCategoryFilter,
  type PluginStatusFilter,
  type PluginViewMode,
} from './plugin-catalog/catalog-model';
import './PluginPanel.css';
import './plugin-catalog/catalog-responsive.css';

type StatusTone = 'active' | 'busy' | 'error' | 'muted';

const STATUS_LABEL: Record<string, string> = {
  DISCOVERED: '已发现',
  VALIDATED: '已校验',
  REGISTERED: '未启用',
  ACTIVATING: '启用中',
  ACTIVE: '已启用',
  DEACTIVATING: '停用中',
  INACTIVE: '已停用',
  BLOCKED_DEPENDENCY: '依赖缺失',
  DENIED_PERMISSION: '权限受限',
  FAILED: '启动失败',
  QUARANTINED: '已隔离',
};

const CAPABILITY_LABELS: Record<string, string> = {
  'file.viewer': '文件查看器',
  'ai.model-adapter': 'AI 模型适配器',
  'workspace.primary-page': '工作台页面',
  'workspace.side-panel': '右侧面板',
  'workspace.bottom-panel': '底部 Dock 面板',
  'workspace.settings-page': '设置页面',
};

const PERMISSION_LABELS: Record<string, string> = {
  'workspace.read': '读取工作区',
  'workspace.write': '修改工作区',
  'network.request': '网络请求',
  'ai.invoke': '调用 AI',
  'workspace.ui': '显示工作区界面',
};

const DEPENDENCY_LABELS: Record<string, string> = {
  'weavespace.document': '文档服务',
  'weavespace.storage': '存储服务',
  'weavespace.permission': '权限服务',
  'weavespace.command': '命令服务',
};

const STATUS_FILTERS: ReadonlyArray<{ key: PluginStatusFilter; label: string }> = [
  { key: 'all', label: '全部状态' },
  { key: 'enabled', label: '已启用' },
  { key: 'disabled', label: '未启用' },
];

const VIEW_MODES: ReadonlyArray<{ key: PluginViewMode; label: string }> = [
  { key: 'cards', label: '卡片' },
  { key: 'list', label: '列表' },
];

function statusLabel(status: string): string {
  return STATUS_LABEL[status] ?? status;
}

function statusTone(status: string): StatusTone {
  if (status === 'ACTIVE') return 'active';
  if (status === 'ACTIVATING' || status === 'DEACTIVATING') return 'busy';
  if (
    status === 'FAILED' ||
    status === 'QUARANTINED' ||
    status === 'BLOCKED_DEPENDENCY' ||
    status === 'DENIED_PERMISSION'
  ) return 'error';
  return 'muted';
}


function categoryLabel(categoryId: string): string {
  return PLUGIN_CATEGORIES.find((category) => category.id === categoryId)?.label ?? '其他扩展';
}

function translated(values: readonly string[], labels: Record<string, string>): string[] {
  return values.map((value) => labels[value] ?? value);
}

function PluginGlyph({ plugin, large = false }: {
  plugin: Pick<ShellPluginInfo, 'capabilities'>;
  large?: boolean;
}) {
  const category = getPluginCategoryId(plugin.capabilities);
  return (
    <span className={large ? `plugin-manager__glyph plugin-manager__glyph--large plugin-manager__glyph--${category}` : `plugin-manager__glyph plugin-manager__glyph--${category}`} aria-hidden="true">
      <svg viewBox="0 0 24 24" focusable="false">
        {category === 'files' ? (
          <>
            <path d="M6 3.75h8l4 4v12.5H6z" />
            <path d="M14 3.75v4h4M9 12h6M9 15.5h6" />
          </>
        ) : category === 'workspace-pages' ? (
          <>
            <rect x="3.5" y="4" width="17" height="16" rx="2.2" />
            <path d="M3.5 8h17M7 6h.01M10 6h.01M8 12h8M8 15.5h5" />
          </>
        ) : category === 'side-panels' ? (
          <>
            <rect x="3.5" y="4" width="17" height="16" rx="2.2" />
            <path d="M14.5 4v16M7 8h4m-4 3.5h4m-4 3.5h4" />
          </>
        ) : category === 'bottom-dock' ? (
          <>
            <rect x="3.5" y="4" width="17" height="16" rx="2.2" />
            <path d="M3.5 14.5h17M8 17.5h2m4 0h2" />
          </>
        ) : category === 'ai-extensions' ? (
          <>
            <path d="M12 3.5v4M12 16.5v4M3.5 12h4M16.5 12h4" />
            <path d="m7.1 7.1 2.1 2.1m5.6 5.6 2.1 2.1m0-9.8-2.1 2.1m-5.6 5.6-2.1 2.1" />
            <circle cx="12" cy="12" r="3.1" />
          </>
        ) : category === 'settings' ? (
          <>
            <circle cx="12" cy="12" r="3.1" />
            <path d="M19 13.5v-3l-2-.6a5.5 5.5 0 0 0-.7-1.5l1-1.8-2.1-2.1-1.8 1a5.5 5.5 0 0 0-1.5-.7l-.6-2h-3l-.6 2a5.5 5.5 0 0 0-1.5.7l-1.8-1-2.1 2.1 1 1.8a5.5 5.5 0 0 0-.7 1.5l-2 .6v3l2 .6a5.5 5.5 0 0 0 .7 1.5l-1 1.8 2.1 2.1 1.8-1a5.5 5.5 0 0 0 1.5.7l.6 2h3l.6-2a5.5 5.5 0 0 0 1.5-.7l1.8 1 2.1-2.1-1-1.8a5.5 5.5 0 0 0 .7-1.5z" transform="translate(2 0) scale(.83)" />
          </>
        ) : (
          <>
            <path d="M5 7.5h14M5 12h14M5 16.5h9" />
            <circle cx="18" cy="16.5" r="2.5" />
          </>
        )}
      </svg>
    </span>
  );
}

function PluginStatus({ status }: { status: string }) {
  const tone = statusTone(status);
  return (
    <span className={`plugin-manager__status plugin-manager__status--${tone}`}>
      <span className="plugin-manager__status-dot" aria-hidden="true" />
      {statusLabel(status)}
    </span>
  );
}

function PluginAction({ plugin, ready, onToggle }: {
  plugin: ShellPluginInfo;
  ready: boolean;
  onToggle: (pluginId: string, enabled: boolean) => void;
}) {
  const isActive = plugin.status === 'ACTIVE';
  const incompatible = plugin.status === 'BLOCKED_DEPENDENCY' &&
    (plugin.errorCode === 'ERR_PLUGIN_INCOMPATIBLE' || plugin.errorCode === 'ERR_CAPABILITY_INCOMPATIBLE');
  const transitioning = plugin.status === 'ACTIVATING' || plugin.status === 'DEACTIVATING';
  const retryable = plugin.status === 'FAILED' ||
    plugin.status === 'QUARANTINED' ||
    plugin.status === 'BLOCKED_DEPENDENCY';

  return (
    <button
      type="button"
      className="plugin-manager__action"
      data-plugin={plugin.pluginId}
      data-active={isActive ? 'true' : 'false'}
      disabled={!ready || transitioning || incompatible || (isActive && plugin.protectedPage === true)}
      title={isActive && plugin.protectedPage ? '项目工作台为受保护页面，不能停用' : undefined}
      onClick={() => onToggle(plugin.pluginId, !isActive)}
    >
      {incompatible
        ? '版本不兼容'
        : transitioning
          ? '处理中…'
          : isActive
            ? (plugin.protectedPage ? '受保护' : '停用')
            : retryable
              ? '重试启用'
              : '启用'}
    </button>
  );
}

function PluginDetails({ plugin, ready, onToggle }: {
  plugin: ShellPluginInfo;
  ready: boolean;
  onToggle: (pluginId: string, enabled: boolean) => void;
}) {
  const categoryId = getPluginCategoryId(plugin.capabilities);
  const capabilityLabels = translated(plugin.capabilities, CAPABILITY_LABELS);
  const permissionLabels = translated(plugin.requestedPermissions, PERMISSION_LABELS);
  const dependencyLabels = translated(plugin.requires, DEPENDENCY_LABELS);
  const entrypoints = Object.entries(plugin.entrypoints);

  return (
    <>
      <header className="plugin-manager__detail-header">
        <PluginGlyph plugin={plugin} large />
        <div className="plugin-manager__detail-heading">
          <span className="plugin-manager__eyebrow">插件详情</span>
          <h2>{plugin.displayName ?? plugin.pluginId}</h2>
          <p>{plugin.description ?? '该插件尚未提供中文简介。'}</p>
          <div className="plugin-manager__detail-tags">
            <span className="plugin-manager__category-tag">{categoryLabel(categoryId)}</span>
            <PluginStatus status={plugin.status} />
          </div>
        </div>
        <div className="plugin-manager__actions">
          <PluginAction plugin={plugin} ready={ready} onToggle={onToggle} />
        </div>
      </header>

      <div className="plugin-manager__detail-body">
        <section className="plugin-manager__section">
          <h3>插件能力</h3>
          <div className="plugin-manager__chips">
            {capabilityLabels.length
              ? capabilityLabels.map((label, index) => (
                <span className="plugin-manager__chip" key={plugin.capabilities[index]}>{label}</span>
              ))
              : <span className="plugin-manager__muted">未声明能力</span>}
          </div>
          <div className="plugin-manager__subsection">
            <h4>支持的文件类型</h4>
            <div className="plugin-manager__chips">
              {plugin.fileExtensions.length
                ? plugin.fileExtensions.map((extension) => (
                  <code className="plugin-manager__chip plugin-manager__chip--code" key={extension}>{extension}</code>
                ))
                : <span className="plugin-manager__muted">不处理特定文件类型</span>}
            </div>
          </div>
        </section>

        <div className="plugin-manager__section-grid">
          <section className="plugin-manager__section">
            <h3>插件信息</h3>
            <dl className="plugin-manager__facts">
              <div><dt>版本</dt><dd>v{plugin.version}</dd></div>
              <div><dt>接口版本</dt><dd>{plugin.apiVersion}</dd></div>
              <div><dt>插件标识</dt><dd><code>{plugin.pluginId}</code></dd></div>
              <div><dt>运行状态</dt><dd>{statusLabel(plugin.status)}</dd></div>
            </dl>
          </section>

          <section className="plugin-manager__section">
            <h3>模块入口</h3>
            <dl className="plugin-manager__facts">
              {entrypoints.length
                ? entrypoints.map(([kind, path]) => (
                  <div key={kind}>
                    <dt>{kind === 'host' ? '宿主端' : kind === 'client' ? '界面端' : kind}</dt>
                    <dd><code>{path}</code></dd>
                  </div>
                ))
                : <div><dt>入口</dt><dd>未提供</dd></div>}
            </dl>
          </section>
        </div>

        <section className="plugin-manager__section">
          <h3>依赖与权限声明</h3>
          <div className="plugin-manager__subsection">
            <h4>依赖模块</h4>
            <div className="plugin-manager__chips">
              {dependencyLabels.length
                ? dependencyLabels.map((label, index) => (
                  <span className="plugin-manager__chip" key={plugin.requires[index]} title={plugin.requires[index]}>{label}</span>
                ))
                : <span className="plugin-manager__muted">无显式依赖</span>}
            </div>
          </div>
          <div className="plugin-manager__subsection">
            <h4>请求权限</h4>
            <div className="plugin-manager__chips">
              {permissionLabels.length
                ? permissionLabels.map((label, index) => (
                  <span className="plugin-manager__chip" key={plugin.requestedPermissions[index]} title={plugin.requestedPermissions[index]}>{label}</span>
                ))
                : <span className="plugin-manager__muted">未声明额外权限</span>}
            </div>
            <p className="plugin-manager__permission-note">
              清单中的权限是插件声明，不代表已经获得授权；实际访问仍由 WeaveSpace 宿主权限系统控制。
            </p>
          </div>
        </section>

        {(plugin.errorCode || plugin.errorMessage) && (
          <section className="plugin-manager__error" role="alert">
            <strong>{plugin.errorCode ?? '插件状态异常'}</strong>
            {plugin.errorMessage && <p>{plugin.errorMessage}</p>}
          </section>
        )}
      </div>
    </>
  );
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
  const [viewMode, setViewMode] = useState<PluginViewMode>(
    () => readPluginCatalogViewMode(getBrowserPreferenceStorage()),
  );

  // revision 是注册表订阅信号：状态变化后重新读取插件事实。
  void revision;
  const plugins = ready ? registry.list() : [];
  const counts = getPluginCategoryCounts(plugins);
  const categories = getVisiblePluginCategories(plugins);
  const visiblePlugins = filterPluginCatalog(plugins, { category, status, query });
  const selected = visiblePlugins.find((plugin) => plugin.pluginId === selectedId)
    ?? visiblePlugins[0]
    ?? null;
  const activeCount = plugins.filter((plugin) => plugin.status === 'ACTIVE').length;

  const selectPlugin = (pluginId: string) => setSelectedId(pluginId);
  const changeCategory = (nextCategory: PluginCategoryFilter) => {
    setCategory(nextCategory);
    setSelectedId(null);
  };
  const changeViewMode = (nextMode: PluginViewMode) => {
    setViewMode(nextMode);
    writePluginCatalogViewMode(getBrowserPreferenceStorage(), nextMode);
  };

  return (
    <section className="plugin-manager" aria-label="插件中心">
      <header className="plugin-manager__header">
        <div className="plugin-manager__heading">
          <div className="plugin-manager__title-row">
            <h2>插件中心</h2>
            <span className="plugin-manager__count">{ready ? counts.all : '…'}</span>
          </div>
          <p>按工作区域管理扩展模块，查看能力、状态与权限。</p>
          <div className="plugin-manager__summary">
            <span><i className="plugin-manager__summary-dot plugin-manager__summary-dot--active" />{ready ? activeCount : '—'} 个已启用</span>
            <span><i className="plugin-manager__summary-dot" />{ready ? counts.all - activeCount : '—'} 个未启用</span>
          </div>
        </div>

        <div className="plugin-manager__toolbar">
          <label className="plugin-manager__search">
            <svg viewBox="0 0 20 20" aria-hidden="true" focusable="false">
              <circle cx="8.8" cy="8.8" r="5.6" />
              <path d="m13 13 4 4" />
            </svg>
            <input
              type="search"
              aria-label="搜索插件"
              placeholder="搜索插件名称、能力或文件类型"
              value={query}
              onChange={(event) => setQuery(event.currentTarget.value)}
            />
          </label>

          <div className="plugin-manager__view-switch" role="group" aria-label="插件显示模式">
            {VIEW_MODES.map((item) => (
              <button
                key={item.key}
                type="button"
                data-plugin-view={item.key}
                className={viewMode === item.key ? 'plugin-manager__view-button plugin-manager__view-button--active' : 'plugin-manager__view-button'}
                aria-pressed={viewMode === item.key}
                onClick={() => changeViewMode(item.key)}
              >
                {item.key === 'cards' ? (
                  <svg viewBox="0 0 16 16" aria-hidden="true"><rect x="1.5" y="1.5" width="5.2" height="5.2" rx="1" /><rect x="9.3" y="1.5" width="5.2" height="5.2" rx="1" /><rect x="1.5" y="9.3" width="5.2" height="5.2" rx="1" /><rect x="9.3" y="9.3" width="5.2" height="5.2" rx="1" /></svg>
                ) : (
                  <svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5.5 3h9M5.5 8h9m-9 5h9" /><rect x="1.5" y="1.5" width="2" height="2" rx=".4" /><rect x="1.5" y="6.5" width="2" height="2" rx=".4" /><rect x="1.5" y="11.5" width="2" height="2" rx=".4" /></svg>
                )}
                {item.label}
              </button>
            ))}
          </div>
        </div>
      </header>

      <nav className="plugin-manager__category-nav" aria-label="插件分类">
        <button
          type="button"
          data-plugin-category="all"
          className={category === 'all' ? 'plugin-manager__category-button plugin-manager__category-button--active' : 'plugin-manager__category-button'}
          aria-pressed={category === 'all'}
          onClick={() => changeCategory('all')}
        >
          <span>全部插件</span><span className="plugin-manager__category-count">{ready ? counts.all : '—'}</span>
        </button>
        {categories.map((item) => (
          <button
            key={item.id}
            type="button"
            data-plugin-category={item.id}
            className={category === item.id ? 'plugin-manager__category-button plugin-manager__category-button--active' : 'plugin-manager__category-button'}
            aria-pressed={category === item.id}
            onClick={() => changeCategory(item.id)}
          >
            <span>{item.label}</span><span className="plugin-manager__category-count">{ready ? counts[item.id] : '—'}</span>
          </button>
        ))}
      </nav>

      <div className="plugin-manager__filters" role="group" aria-label="插件状态筛选">
        {STATUS_FILTERS.map((item) => {
          const count = item.key === 'all'
            ? plugins.length
            : item.key === 'enabled'
              ? activeCount
              : plugins.length - activeCount;
          return (
            <button
              key={item.key}
              type="button"
              className={status === item.key ? 'plugin-manager__filter plugin-manager__filter--active' : 'plugin-manager__filter'}
              aria-pressed={status === item.key}
              onClick={() => setStatus(item.key)}
            >
              {item.label}<span>{ready ? count : '—'}</span>
            </button>
          );
        })}
        <span className="plugin-manager__result-count">
          {ready ? `显示 ${visiblePlugins.length} / ${plugins.length} 个插件` : '正在读取插件注册表…'}
        </span>
      </div>

      <main className="plugin-manager__content">
        {!ready ? (
          <div className="plugin-manager__empty plugin-manager__empty--loading">正在读取插件注册表…</div>
        ) : visiblePlugins.length === 0 ? (
          <div className="plugin-manager__empty plugin-manager__empty--large">
            <span className="plugin-manager__empty-mark" aria-hidden="true">⌕</span>
            <strong>没有找到符合条件的插件</strong>
            <span>尝试更换分类、状态或搜索关键词。</span>
            <button type="button" className="plugin-manager__reset" onClick={() => {
              setCategory('all');
              setStatus('all');
              setQuery('');
              setSelectedId(null);
            }}>清除筛选条件</button>
          </div>
        ) : viewMode === 'cards' ? (
          <div className="plugin-manager__cards" aria-label="插件卡片列表">
            {visiblePlugins.map((plugin) => {
              const categoryId = getPluginCategoryId(plugin.capabilities);
              const selectedCard = selected?.pluginId === plugin.pluginId;
              return (
                <article className={selectedCard ? 'plugin-manager__card plugin-manager__card--selected' : 'plugin-manager__card'} key={plugin.pluginId}>
                  <button
                    type="button"
                    className="plugin-manager__card-select"
                    data-plugin-select={plugin.pluginId}
                    aria-pressed={selectedCard}
                    onClick={() => selectPlugin(plugin.pluginId)}
                  >
                    <div className="plugin-manager__card-top">
                      <PluginGlyph plugin={plugin} />
                      <PluginStatus status={plugin.status} />
                    </div>
                    <div className="plugin-manager__card-copy">
                      <h3>{plugin.displayName ?? plugin.pluginId}</h3>
                      <p>{plugin.description ?? '该插件尚未提供中文简介。'}</p>
                    </div>
                    <div className="plugin-manager__card-tags">
                      <span className="plugin-manager__category-tag">{categoryLabel(categoryId)}</span>
                      {plugin.fileExtensions.slice(0, 3).map((extension) => (
                        <code key={extension}>{extension}</code>
                      ))}
                      {plugin.fileExtensions.length > 3 && <span>+{plugin.fileExtensions.length - 3}</span>}
                    </div>
                  </button>
                  <footer className="plugin-manager__card-footer">
                    <span className="plugin-manager__card-id" title={plugin.pluginId}>{plugin.pluginId}</span>
                    <div className="plugin-manager__card-actions">
                      <button
                        type="button"
                        className="plugin-manager__details-link"
                        onClick={() => {
                          selectPlugin(plugin.pluginId);
                          changeViewMode('list');
                        }}
                      >详情</button>
                      <PluginAction plugin={plugin} ready={ready} onToggle={(pluginId, enabled) => void toggle(pluginId, enabled)} />
                    </div>
                  </footer>
                </article>
              );
            })}
          </div>
        ) : (
          <div className="plugin-manager__list-layout">
            <aside className="plugin-manager__list-sidebar" aria-label="插件列表">
              <div className="plugin-manager__list-heading">
                <strong>插件列表</strong>
                <span>{visiblePlugins.length}</span>
              </div>
              <ul className="plugin-manager__list">
                {visiblePlugins.map((plugin) => {
                  const selectedRow = selected?.pluginId === plugin.pluginId;
                  return (
                    <li key={plugin.pluginId}>
                      <button
                        type="button"
                        className={selectedRow ? 'plugin-manager__item plugin-manager__item--selected' : 'plugin-manager__item'}
                        data-plugin-select={plugin.pluginId}
                        aria-pressed={selectedRow}
                        onClick={() => selectPlugin(plugin.pluginId)}
                      >
                        <PluginGlyph plugin={plugin} />
                        <span className="plugin-manager__item-copy">
                          <span className="plugin-manager__item-title">
                            <strong>{plugin.displayName ?? plugin.pluginId}</strong>
                            <PluginStatus status={plugin.status} />
                          </span>
                          <span className="plugin-manager__item-description">{plugin.description ?? '该插件尚未提供中文简介。'}</span>
                          <span className="plugin-manager__item-meta">{categoryLabel(getPluginCategoryId(plugin.capabilities))}</span>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            </aside>

            <section className="plugin-manager__detail" aria-label="插件详细介绍">
              {selected ? (
                <PluginDetails
                  plugin={selected}
                  ready={ready}
                  onToggle={(pluginId, enabled) => void toggle(pluginId, enabled)}
                />
              ) : (
                <div className="plugin-manager__detail-empty">
                  <span className="plugin-manager__detail-empty-mark" aria-hidden="true">⌘</span>
                  <h2>选择一个插件</h2>
                  <p>查看插件功能、版本、依赖和权限声明。</p>
                </div>
              )}
            </section>
          </div>
        )}
      </main>

      <footer className="plugin-manager__notice" role="status" aria-live="polite">
        {notice || '插件由独立模块提供。停用只影响对应功能；存在未保存内容时，系统会阻止停用。'}
      </footer>
    </section>
  );
}
