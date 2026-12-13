import { useTrash } from '../state/TrashContext.tsx';
import { useWorkspace } from '../state/WorkspaceContext';
import type { CoreNavKey } from '../state/types';
import { usePrimaryPages } from '../capabilities/CapabilityContext';
import type { PrimaryPageContribution } from '../capabilities/primary-pages.ts';

const NAV_ITEMS: ReadonlyArray<{ key: CoreNavKey; label: string; hint: string }> = [
  { key: 'projects', label: '项目', hint: '项目与文件树' },
  // 回收区（UX-02C-03-P2-02）：按项目隔离；数量是真实记录数，未知时不显示
  { key: 'trash', label: '回收区', hint: '已移入回收区的文件（可恢复，不会永久删除）' },
  { key: 'plugins', label: '插件', hint: '查看已注册插件与能力' },
  { key: 'diagnostics', label: '诊断', hint: '查看本机工作台的当前状态' },
];

/** Workbench rail glyphs follow the same 16px line-icon grid as the toolbar. */
const GLYPHS = {
  projects: 'M2 5h4l1.4 1.5H14l-1.4 6H2zM2 5V3.5h4.4l1.5 1.4H13v1.6',
  trash: 'M2.8 4.5h10.4M6 4.5V2.8h4v1.7M4 4.5l.6 8.5h6.8l.6-8.5M6.7 7v3.5m2.6-3.5v3.5',
  plugins: 'M6.2 3H3v3.3a1.7 1.7 0 1 1 0 3.4V13h3.3a1.7 1.7 0 1 0 3.4 0H13V9.7a1.7 1.7 0 1 1 0-3.4V3H9.8a1.8 1.8 0 1 0-3.6 0Z',
  diagnostics: 'M1.5 8h3L6 4l3 8 1.5-4h4',
  commands: 'M3 4h10M3 8h10M3 12h6',
  expand: 'M6 4.5 9.5 8 6 11.5',
  collapse: 'm10 4.5-3.5 3.5 3.5 3.5',
} as const;

function RailIcon({ name }: { name: keyof typeof GLYPHS }) {
  return (
    <svg className="nav__icon" viewBox="0 0 16 16" width="18" height="18" aria-hidden="true" focusable="false">
      <path d={GLYPHS[name]} fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

/** 左侧全局导航：只负责切换一级入口与折叠自身，不含业务逻辑。 */
export function GlobalNav({ onOpenCommands }: { onOpenCommands: () => void }) {
  const { state, dispatch } = useWorkspace();
  const { badge } = useTrash();
  const collapsed = state.navCollapsed;
  const pages=usePrimaryPages();
  function pluginItem(page:PrimaryPageContribution){
   const active=state.navKey===page.key;
   return <li key={page.key}><button type="button" data-primary-nav={page.key} className={active?'nav__item nav__item--active':'nav__item'} aria-current={active?'page':undefined} aria-label={page.title} title={page.title} onClick={()=>dispatch({type:'SET_NAV_KEY',key:page.key})}><svg className="nav__icon" viewBox="0 0 16 16" width="18" height="18" aria-hidden="true" focusable="false"><path d={page.iconPath??'M3 3H13V13H3Z M3 6H13'} fill="none" stroke="currentColor" strokeWidth="1.25" strokeLinecap="round" strokeLinejoin="round"/></svg><span className="nav__label" aria-hidden="true">{page.title}</span></button></li>;
  }

  return (
    <nav className={collapsed ? 'nav nav--collapsed' : 'nav'} aria-label="全局导航">
      <div className="nav__brand" title="织界 WeaveSpace">
        <span className="nav__mark" aria-hidden="true">
          <svg viewBox="0 0 20 20" width="20" height="20" focusable="false">
            <path d="M4 6h12M4 14h12M6 4v4m0 3v5M10 4v2m0 3v7m4-12v4m0 3v5M4 10h3m5 0h4" fill="none" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" />
          </svg>
        </span>
        <span className="nav__brand-name">织界</span>
      </div>

      <ul className="nav__list" id="shell-navigation-items">
        {NAV_ITEMS.map((item) => {
          const active = state.navKey === item.key;
          const count = item.key === 'trash' && badge !== null && badge > 0 ? badge : null;
          return (
            <li key={item.key}>
              <button
                type="button"
                id={`workbench-nav-${item.key}`}
                className={active ? 'nav__item nav__item--active' : 'nav__item'}
                aria-current={active ? 'page' : undefined}
                aria-label={count === null ? item.label : `${item.label}，${count} 条回收记录`}
                aria-description={item.hint}
                title={count === null ? item.label : `${item.label}（${count}）`}
                onClick={() => dispatch({ type: 'SET_NAV_KEY', key: item.key })}
              >
                <RailIcon name={item.key} />
                <span className="nav__label" aria-hidden="true">{item.label}</span>
                {/*
                  数量徽标：`null` 表示"还没读到"，此时不渲染数字。
                  显示 0 会让用户以为回收区是空的，从而漏掉需要人工核对的记录。
                */}
                {count !== null && (
                  <span className="nav__count" aria-hidden="true">
                    {count > 99 ? '99+' : count}
                  </span>
                )}
              </button>
            </li>
          );
        })}
        {pages.filter(p=>p.position==='top').map(pluginItem)}
      </ul>

      <button type="button" className="nav__item" id="workbench-command-trigger"
        aria-label="命令面板" aria-haspopup="dialog" title="命令面板 · Ctrl/⌘+Shift+P" onClick={onOpenCommands}>
        <RailIcon name="commands" />
        <span className="nav__label" aria-hidden="true">命令面板</span>
      </button>

      <button
        type="button"
        className="nav__toggle nav__item"
        onClick={() => dispatch({ type: 'TOGGLE_NAV' })}
        aria-expanded={!collapsed}
        aria-controls="shell-navigation-items shell-navigation-bottom-items"
        aria-label={collapsed ? '展开导航' : '折叠导航'}
        title={collapsed ? '展开导航' : '折叠导航'}
      >
        <RailIcon name={collapsed ? 'expand' : 'collapse'} />
        <span className="nav__label" aria-hidden="true">收起导航</span>
      </button>
      <ul className="nav__list nav__list--bottom" id="shell-navigation-bottom-items">{pages.filter(p=>p.position==='bottom').map(pluginItem)}</ul>
    </nav>
  );
}
