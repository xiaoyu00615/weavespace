import type { PluginCatalogItem, PluginToggleHandler } from './catalog-primitives';
import {
  PluginAction, PluginGlyph, PluginStatus, categoryLabel, placementStateLabel,
  pluginGroupLabel, regionLabel, pageLabel, statusLabel, translateCapability,
  translateDependency, translatePermission,
} from './catalog-primitives';
import { getPluginCategoryId } from './catalog-model';

export function PluginDetails({ item, ready, onToggle }: {
  item: PluginCatalogItem;
  ready: boolean;
  onToggle: PluginToggleHandler;
}) {
  const plugin = item.plugin;
  if (!plugin || item.conflict) {
    return (
      <section className="plugin-manager__error" role="alert">
        <strong>插件身份冲突</strong>
        <p>注册表返回了相互冲突的同一插件标识。为避免错误授权，本条目不提供启停操作；请先修复插件来源。</p>
        <code>{item.pluginId}</code>
      </section>
    );
  }

  const categoryId = getPluginCategoryId(plugin.capabilities);
  const capabilityLabels = plugin.capabilities.map(translateCapability);
  const permissionLabels = plugin.requestedPermissions.map(translatePermission);
  const dependencyLabels = plugin.requires.map(translateDependency);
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
        {item.ownedPages.length > 0 && (
          <section className="plugin-manager__section">
            <h3>主导航页面</h3>
            <div className="plugin-manager__chips">
              {item.ownedPages.map((page) => {
                const active = item.activeOwnedPages.includes(page);
                return <span className="plugin-manager__chip" data-page-state={active ? 'active' : 'installed'} key={page}>
                  {pageLabel(page)} · {active ? '已启用' : '已安装，尚未启用'}
                </span>;
              })}
            </div>
          </section>
        )}
        <section className="plugin-manager__section">
          <h3>投放位置</h3>
          {item.locations.length ? (
            <div className="plugin-manager__chips">
              {item.locations.map((location) => (
                <span
                  className="plugin-manager__chip"
                  data-placement-state={location.state}
                  key={location.pageKey + ':' + location.regionId + ':' + location.contributionLocalId}
                  title={location.pageKey + ' / ' + location.regionId + ' / ' + location.contributionLocalId}
                >
                  {pageLabel(location.pageKey)} · {regionLabel(location.regionId)} · <code>{location.contributionLocalId}</code>
                  {' — '}{placementStateLabel(location.state)}
                </span>
              ))}
            </div>
          ) : (
            <p className="plugin-manager__muted">{pluginGroupLabel(item.group)}</p>
          )}
        </section>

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
