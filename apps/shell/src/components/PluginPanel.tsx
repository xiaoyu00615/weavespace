import { useEffect,useState } from 'react';
import type { ShellPluginInfo } from '../capabilities/registry';
import { useCapabilities } from '../capabilities/CapabilityContext';
import './PluginPanel.css';

type PluginFilter = 'all' | 'enabled' | 'disabled';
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
  'ai.model-adapter':'AI 模型适配器',
  'workspace.primary-page': '一级页面',
  'workspace.side-panel': '右侧面板',
  'workspace.bottom-panel': '底部 Dock 面板',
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

const FILTERS: ReadonlyArray<{ key: PluginFilter; label: string }> = [
  { key: 'all', label: '全部' },
  { key: 'enabled', label: '已启用' },
  { key: 'disabled', label: '未启用' },
];

function statusLabel(status: string): string {
  return STATUS_LABEL[status] ?? status;
}

function statusTone(status: string): StatusTone {
  if (status === 'ACTIVE') return 'active';
  if (status === 'ACTIVATING' || status === 'DEACTIVATING') return 'busy';
  if (status === 'FAILED' || status === 'QUARANTINED' ||
      status === 'BLOCKED_DEPENDENCY' || status === 'DENIED_PERMISSION') return 'error';
  return 'muted';
}

function capabilityLabel(capability: string): string {
  return CAPABILITY_LABELS[capability] ?? capability;
}

function PluginGlyph({ plugin }: { plugin: Pick<ShellPluginInfo, 'capabilities'> }) {
  const kind = plugin.capabilities.includes('file.viewer')
    ? 'file'
    : plugin.capabilities.includes('workspace.bottom-panel')
      ? 'dock'
      : 'panel';

  return (
    <span className="plugin-manager__glyph" aria-hidden="true">
      <svg viewBox="0 0 24 24" focusable="false">
        {kind === 'file' ? (
          <>
            <path d="M6 3.75h8l4 4v12.5H6z" />
            <path d="M14 3.75v4h4M9 12h6M9 15.5h6" />
          </>
        ) : kind === 'dock' ? (
          <>
            <rect x="3.5" y="4.5" width="17" height="14.5" rx="2.3" />
            <path d="M3.5 14.5h17M8 19v1.5m8-1.5v1.5" />
          </>
        ) : (
          <>
            <rect x="3.5" y="4" width="17" height="16" rx="2.3" />
            <path d="M14.5 4v16M7.5 8h4m-4 3.5h4" />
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

function translated(values: readonly string[], labels: Record<string, string>): string[] {
  return values.map((value) => labels[value] ?? value);
}

export function PluginPanel() {
  const { registry, ready, revision, toggle, notice } = useCapabilities();
  const [hostRevision,setHostRevision]=useState(0);void hostRevision;
  useEffect(()=>{let alive=true;void registry.refreshHostPlugins?.().then(()=>{if(alive)setHostRevision(v=>v+1);});return()=>{alive=false;};},[registry]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<PluginFilter>('all');
  // revision 是注册表订阅信号：状态变化后重新读取插件事实。
  void revision;
  const plugins = ready ? registry.list() : [];
  const activeCount = plugins.filter((plugin) => plugin.status === 'ACTIVE').length;
  const normalizedQuery = query.trim().toLocaleLowerCase();
  const visiblePlugins = plugins.filter((plugin) => {
    const matchesFilter = filter === 'all' ||
      (filter === 'enabled' ? plugin.status === 'ACTIVE' : plugin.status !== 'ACTIVE');
    const searchable = [
      plugin.displayName ?? plugin.pluginId,
      plugin.description ?? '',
      plugin.pluginId,
      ...plugin.capabilities,
      ...plugin.fileExtensions,
    ].join(' ').toLocaleLowerCase();
    return matchesFilter && (!normalizedQuery || searchable.includes(normalizedQuery));
  });
  const selected = visiblePlugins.find((plugin) => plugin.pluginId === selectedId)
    ?? visiblePlugins[0]
    ?? null;

  const isActive = selected?.status === 'ACTIVE';
  const incompatible = selected?.status === 'BLOCKED_DEPENDENCY' &&
    (selected.errorCode === 'ERR_PLUGIN_INCOMPATIBLE' || selected.errorCode === 'ERR_CAPABILITY_INCOMPATIBLE');
  const isTransitioning = selected?.status === 'ACTIVATING' || selected?.status === 'DEACTIVATING';
  const capabilityLabels = selected ? translated(selected.capabilities, CAPABILITY_LABELS) : [];
  const permissionLabels = selected ? translated(selected.requestedPermissions, PERMISSION_LABELS) : [];
  const dependencyLabels = selected ? translated(selected.requires, DEPENDENCY_LABELS) : [];
  const entrypoints = selected ? Object.entries(selected.entrypoints) : [];

  return (
    <section className="plugin-manager" aria-label="插件管理">
      <aside className="plugin-manager__sidebar" aria-label="插件列表区域">
        <div className="plugin-manager__sidebar-head">
          <div className="plugin-manager__sidebar-title">
            <h2>已注册插件</h2>
            <span className="plugin-manager__count">{ready ? plugins.length : '…'}</span>
          </div>
          <p>选择插件，查看功能说明与运行状态</p>
          <label className="plugin-manager__search">
            <svg viewBox="0 0 20 20" aria-hidden="true" focusable="false">
              <circle cx="8.8" cy="8.8" r="5.6" />
              <path d="m13 13 4 4" />
            </svg>
            <input
              type="search"
              aria-label="搜索插件"
              placeholder="搜索名称或功能简介"
              value={query}
              onChange={(event) => setQuery(event.currentTarget.value)}
            />
          </label>
        </div>

        <div className="plugin-manager__filters" role="group" aria-label="插件状态筛选">
          {FILTERS.map((item) => {
            const count = item.key === 'all'
              ? plugins.length
              : item.key === 'enabled' ? activeCount : plugins.length - activeCount;
            return (
              <button
                key={item.key}
                type="button"
                className={filter === item.key ? 'plugin-manager__filter plugin-manager__filter--active' : 'plugin-manager__filter'}
                aria-pressed={filter === item.key}
                onClick={() => setFilter(item.key)}
              >
                {item.label}<span>{ready ? count : '—'}</span>
              </button>
            );
          })}
        </div>

        {ready ? (
          <ul className="plugin-manager__list" aria-label="已注册插件">
            {visiblePlugins.map((plugin) => {
              const selectedRow = selected?.pluginId === plugin.pluginId;
              return (
                <li key={plugin.pluginId}>
                  <button
                    type="button"
                    className={selectedRow ? 'plugin-manager__item plugin-manager__item--selected' : 'plugin-manager__item'}
                    data-plugin-select={plugin.pluginId}
                    aria-pressed={selectedRow}
                    onClick={() => setSelectedId(plugin.pluginId)}
                  >
                    <PluginGlyph plugin={plugin} />
                    <span className="plugin-manager__item-copy">
                      <span className="plugin-manager__item-title">
                        <strong>{plugin.displayName ?? plugin.pluginId}</strong>
                        <PluginStatus status={plugin.status} />
                      </span>
                      <span className="plugin-manager__item-description">
                        {plugin.description ?? '该插件尚未提供中文简介。'}
                      </span>
                      <span className="plugin-manager__item-meta">
                        {plugin.capabilities.map(capabilityLabel).join(' · ') || '工作台扩展'}
                      </span>
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        ) : (
          <div className="plugin-manager__empty">正在读取插件注册表…</div>
        )}
        {ready && visiblePlugins.length === 0 && (
          <div className="plugin-manager__empty">没有找到符合条件的插件。</div>
        )}
      </aside>

      <section className="plugin-manager__detail" aria-label="插件详细介绍">
        {selected ? (
          <>
            <header className="plugin-manager__detail-header">
              <PluginGlyph plugin={selected} />
              <div className="plugin-manager__detail-heading">
                <span className="plugin-manager__eyebrow">插件详情</span>
                <h2>{selected.displayName ?? selected.pluginId}</h2>
                <p>{selected.description ?? '该插件尚未提供中文简介。'}</p>
              </div>
              <div className="plugin-manager__actions">
                <PluginStatus status={selected.status} />
                <button
                  type="button"
                  className="plugin-manager__action"
                  data-plugin={selected.pluginId}
                  data-active={isActive ? 'true' : 'false'}
                  disabled={!ready || isTransitioning || incompatible}
                  onClick={() => void toggle(selected.pluginId, !isActive)}
                >
                  {incompatible ? '版本不兼容' : isTransitioning ? '处理中…' : isActive ? '停用插件' : selected.status === 'FAILED' || selected.status === 'QUARANTINED' || selected.status === 'BLOCKED_DEPENDENCY' ? '重试启用' : '启用插件'}
                </button>
              </div>
            </header>

            <div className="plugin-manager__detail-body">
              <section className="plugin-manager__section">
                <h3>插件能力</h3>
                <div className="plugin-manager__chips">
                  {capabilityLabels.length ? capabilityLabels.map((label) => (
                    <span className="plugin-manager__chip" key={label}>{label}</span>
                  )) : <span className="plugin-manager__muted">未声明能力</span>}
                </div>
                <div className="plugin-manager__subsection">
                  <h4>支持的文件类型</h4>
                  <div className="plugin-manager__chips">
                    {selected.fileExtensions.length ? selected.fileExtensions.map((extension) => (
                      <code className="plugin-manager__chip plugin-manager__chip--code" key={extension}>{extension}</code>
                    )) : <span className="plugin-manager__muted">不处理特定文件类型</span>}
                  </div>
                </div>
              </section>

              <div className="plugin-manager__section-grid">
                <section className="plugin-manager__section">
                  <h3>插件信息</h3>
                  <dl className="plugin-manager__facts">
                    <div><dt>版本</dt><dd>v{selected.version}</dd></div>
                    <div><dt>接口版本</dt><dd>{selected.apiVersion}</dd></div>
                    <div><dt>插件标识</dt><dd><code>{selected.pluginId}</code></dd></div>
                    <div><dt>运行状态</dt><dd>{statusLabel(selected.status)}</dd></div>
                  </dl>
                </section>

                <section className="plugin-manager__section">
                  <h3>模块入口</h3>
                  <dl className="plugin-manager__facts">
                    {entrypoints.length ? entrypoints.map(([kind, path]) => (
                      <div key={kind}>
                        <dt>{kind === 'host' ? '宿主端' : kind === 'client' ? '界面端' : kind}</dt>
                        <dd><code>{path}</code></dd>
                      </div>
                    )) : <div><dt>入口</dt><dd>未提供</dd></div>}
                  </dl>
                </section>
              </div>

              <section className="plugin-manager__section">
                <h3>依赖与权限声明</h3>
                <div className="plugin-manager__subsection">
                  <h4>依赖模块</h4>
                  <div className="plugin-manager__chips">
                    {dependencyLabels.length ? dependencyLabels.map((label, index) => (
                      <span className="plugin-manager__chip" key={selected.requires[index]} title={selected.requires[index]}>{label}</span>
                    )) : <span className="plugin-manager__muted">无显式依赖</span>}
                  </div>
                </div>
                <div className="plugin-manager__subsection">
                  <h4>请求权限</h4>
                  <div className="plugin-manager__chips">
                    {permissionLabels.length ? permissionLabels.map((label, index) => (
                      <span className="plugin-manager__chip" key={selected.requestedPermissions[index]} title={selected.requestedPermissions[index]}>{label}</span>
                    )) : <span className="plugin-manager__muted">未声明额外权限</span>}
                  </div>
                  <p className="plugin-manager__permission-note">
                    清单中的权限是插件声明，不代表已经获得授权；实际访问仍由 WeaveSpace 宿主权限系统控制。
                  </p>
                </div>
              </section>

              {(selected.errorCode || selected.errorMessage) && (
                <section className="plugin-manager__error" role="alert">
                  <strong>{selected.errorCode ?? '插件状态异常'}</strong>
                  {selected.errorMessage && <p>{selected.errorMessage}</p>}
                </section>
              )}
            </div>
          </>
        ) : (
          <div className="plugin-manager__detail-empty">
            <span className="plugin-manager__detail-empty-mark" aria-hidden="true">⌘</span>
            <h2>{ready ? '没有可显示的插件' : '正在加载插件'}</h2>
            <p>{ready ? '调整搜索词或状态筛选，查看其他已注册插件。' : '正在读取本机插件注册表。'}</p>
          </div>
        )}
        <footer className="plugin-manager__notice" role="status" aria-live="polite">
          {notice || '插件由独立模块提供。停用只影响对应功能；存在未保存内容时，系统会阻止停用。'}
        </footer>
      </section>
    </section>
  );
}
