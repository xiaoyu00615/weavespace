import type { ShellPluginInfo } from '../../capabilities/registry';
import { getPluginCategoryId, PLUGIN_CATEGORIES, type PluginCatalogEntry } from './catalog-model';
import type { CatalogPluginGroup, CatalogPluginLocation } from './catalog-placement-model';
import { WORKBENCH_PAGE_KEY } from '../../../../../packages/contracts/project-workbench-regions';

export interface PluginCatalogItem extends PluginCatalogEntry {
  readonly plugin: ShellPluginInfo | null;
  readonly conflict: boolean;
  readonly group: CatalogPluginGroup;
  readonly locations: readonly CatalogPluginLocation[];
}

export type PluginToggleHandler = (pluginId: string, enabled: boolean) => void;
type StatusTone = 'active' | 'busy' | 'error' | 'muted';

const STATUS_LABEL: Record<string, string> = {
  DISCOVERED: '已发现', VALIDATED: '已校验', REGISTERED: '未启用',
  ACTIVATING: '启用中', ACTIVE: '已启用', DEACTIVATING: '停用中',
  INACTIVE: '已停用', BLOCKED_DEPENDENCY: '依赖缺失',
  DENIED_PERMISSION: '权限受限', FAILED: '启动失败', QUARANTINED: '已隔离',
};

const CAPABILITY_LABELS: Record<string, string> = {
  'file.viewer': '文件查看器', 'ai.model-adapter': 'AI 模型适配器',
  'workspace.primary-page': '工作台页面', 'workspace.side-panel': '右侧面板',
  'workspace.bottom-panel': '底部 Dock 面板', 'workspace.settings-page': '设置页面',
};

const PERMISSION_LABELS: Record<string, string> = {
  'workspace.read': '读取工作区', 'workspace.write': '修改工作区',
  'network.request': '网络请求', 'ai.invoke': '调用 AI', 'workspace.ui': '显示工作区界面',
};

const DEPENDENCY_LABELS: Record<string, string> = {
  'weavespace.document': '文档服务', 'weavespace.storage': '存储服务',
  'weavespace.permission': '权限服务', 'weavespace.command': '命令服务',
};

export const PLUGIN_STATUS_FILTERS = [
  { key: 'all', label: '全部状态' },
  { key: 'enabled', label: '已启用' },
  { key: 'disabled', label: '未启用' },
] as const;

export const PLUGIN_VIEW_MODES = [
  { key: 'cards', label: '卡片' },
  { key: 'list', label: '列表' },
] as const;

export function statusLabel(status: string, conflict = false): string {
  return conflict ? '身份冲突' : STATUS_LABEL[status] ?? status;
}

function statusTone(status: string, conflict = false): StatusTone {
  if (conflict) return 'error';
  if (status === 'ACTIVE') return 'active';
  if (status === 'ACTIVATING' || status === 'DEACTIVATING') return 'busy';
  if (status === 'FAILED' || status === 'QUARANTINED' ||
      status === 'BLOCKED_DEPENDENCY' || status === 'DENIED_PERMISSION') return 'error';
  return 'muted';
}

export function categoryLabel(categoryId: string): string {
  return PLUGIN_CATEGORIES.find((category) => category.id === categoryId)?.label ?? '其他扩展';
}

function translated(values: readonly string[], labels: Record<string, string>): string[] {
  return values.map((value) => labels[value] ?? value);
}

export function pageLabel(pageKey: string): string {
  if (pageKey === WORKBENCH_PAGE_KEY) return '项目工作台';
  const [, owner, id] = pageKey.split(':');
  return id && owner ? id + ' · ' + owner : pageKey;
}

export function regionLabel(regionId: string): string {
  if (regionId === 'side-dock') return '右侧面板';
  if (regionId === 'bottom-dock') return '底部 Dock';
  return regionId;
}

export function placementStateLabel(state: CatalogPluginLocation['state']): string {
  return state === 'accepted' ? '已投放（可挂载）' : '已声明（不代表已启用）';
}

export function pluginGroupLabel(group: CatalogPluginGroup): string {
  if (group === 'global-service') return '全局服务：由宿主提供，不属于工作区页面区块。';
  if (group === 'page') return '独立页面插件：提供主导航页面，未声明额外工作区区块。';
  return '未分配位置：目前没有可验证的页面或功能区块声明。';
}

export function PluginGlyph({ plugin, large = false }: {
  plugin: Pick<PluginCatalogEntry, 'capabilities'>;
  large?: boolean;
}) {
  const category = getPluginCategoryId(plugin.capabilities);
  const sizeClass = large ? ' plugin-manager__glyph--large' : '';
  return (
    <span className={'plugin-manager__glyph plugin-manager__glyph--' + category + sizeClass} aria-hidden="true">
      <svg viewBox="0 0 24 24" focusable="false">
        {category === 'files' ? (
          <><path d="M6 3.75h8l4 4v12.5H6z" /><path d="M14 3.75v4h4M9 12h6M9 15.5h6" /></>
        ) : category === 'workspace-pages' ? (
          <><rect x="3.5" y="4" width="17" height="16" rx="2.2" /><path d="M3.5 8h17M7 6h.01M10 6h.01M8 12h8M8 15.5h5" /></>
        ) : category === 'side-panels' ? (
          <><rect x="3.5" y="4" width="17" height="16" rx="2.2" /><path d="M14.5 4v16M7 8h4m-4 3.5h4m-4 3.5h4" /></>
        ) : category === 'bottom-dock' ? (
          <><rect x="3.5" y="4" width="17" height="16" rx="2.2" /><path d="M3.5 14.5h17M8 17.5h2m4 0h2" /></>
        ) : category === 'ai-extensions' ? (
          <><path d="M12 3.5v4M12 16.5v4M3.5 12h4M16.5 12h4" /><path d="m7.1 7.1 2.1 2.1m5.6 5.6 2.1 2.1m0-9.8-2.1 2.1m-5.6 5.6-2.1 2.1" /><circle cx="12" cy="12" r="3.1" /></>
        ) : category === 'settings' ? (
          <><circle cx="12" cy="12" r="3.1" /><path d="M19 13.5v-3l-2-.6a5.5 5.5 0 0 0-.7-1.5l1-1.8-2.1-2.1-1.8 1a5.5 5.5 0 0 0-1.5-.7l-.6-2h-3l-.6 2a5.5 5.5 0 0 0-1.5.7l-1.8-1-2.1 2.1 1 1.8a5.5 5.5 0 0 0-.7 1.5l-2 .6v3l2 .6a5.5 5.5 0 0 0 .7 1.5l-1 1.8 2.1 2.1 1.8-1a5.5 5.5 0 0 0 1.5.7l.6 2h3l.6-2a5.5 5.5 0 0 0 1.5-.7l1.8 1 2.1-2.1-1-1.8a5.5 5.5 0 0 0 .7-1.5z" transform="translate(2 0) scale(.83)" /></>
        ) : (
          <><path d="M5 7.5h14M5 12h14M5 16.5h9" /><circle cx="18" cy="16.5" r="2.5" /></>
        )}
      </svg>
    </span>
  );
}

export function PluginStatus({ status, conflict = false }: { status: string; conflict?: boolean }) {
  const tone = statusTone(status, conflict);
  return (
    <span className={'plugin-manager__status plugin-manager__status--' + tone}>
      <span className="plugin-manager__status-dot" aria-hidden="true" />
      {statusLabel(status, conflict)}
    </span>
  );
}

export function PluginAction({ plugin, ready, onToggle }: {
  plugin: ShellPluginInfo;
  ready: boolean;
  onToggle: PluginToggleHandler;
}) {
  const isActive = plugin.status === 'ACTIVE';
  const incompatible = plugin.status === 'BLOCKED_DEPENDENCY' &&
    (plugin.errorCode === 'ERR_PLUGIN_INCOMPATIBLE' || plugin.errorCode === 'ERR_CAPABILITY_INCOMPATIBLE');
  const transitioning = plugin.status === 'ACTIVATING' || plugin.status === 'DEACTIVATING';
  const retryable = plugin.status === 'FAILED' || plugin.status === 'QUARANTINED' ||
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
      {incompatible ? '版本不兼容' : transitioning ? '处理中…' : isActive
        ? (plugin.protectedPage ? '受保护' : '停用')
        : retryable ? '重试启用' : '启用'}
    </button>
  );
}

export function PluginUnavailableAction() {
  return <button type="button" className="plugin-manager__action" disabled title="身份冲突时禁止启停">身份冲突</button>;
}

export function translateCapability(value: string): string {
  return CAPABILITY_LABELS[value] ?? value;
}

export function translatePermission(value: string): string {
  return PERMISSION_LABELS[value] ?? value;
}

export function translateDependency(value: string): string {
  return DEPENDENCY_LABELS[value] ?? value;
}
