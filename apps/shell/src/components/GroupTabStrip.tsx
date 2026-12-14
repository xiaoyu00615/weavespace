import { useLayoutEffect, useRef } from 'react';
import { useDocumentActions } from '../state/DocumentActionsContext';
import {useMixedPane,useResourcePanes} from '../resource-views/ResourcePaneContext';
import {ResourcePaneTab} from '../resource-views/ResourcePaneTab';
import {useProjectPreview} from '../state/ProjectPreviewContext';
import { useQuickFile } from '../state/QuickFileContext';

/**
 * **一个视图组自己的标签栏**（UI-F03-B4-R4-01 / A 项）。
 *
 * 文档标签仍来自 ViewGroup → ViewInstance → DocTab；资源标签由
 * mixedPaneTabs 按同一 groupId 合并投影，不复制文档或焦点状态。
 *
 * 刻意**不**遍历 `state.tabs`：那是"工作区里打开过哪些文档"（文档管理列表的输入），
 * 不是"这一格有哪几个标签"。按 `state.tabs` 渲染会让每一格都显示同一份全局列表——
 * 那正是上一轮全局标签栏的语义，也是"两个窗格各有一套标签"要拆掉的东西。
 *
 * 顺序**严格**来自 `viewInstanceIds`，React key 用 `viewInstanceId`（不是 docId）：
 * 同一份文档可以同时出现在多个组里，docId 在跨组时并不唯一；而组内一份文档只有
 * 一个实例，所以实例身份在这一层恰好既是唯一键、又能区分"关掉的是哪一个视图"。
 *
 * 关闭按钮调用的是**单实例**关闭（`closeView`），不是整份文档关闭：释放这一格
 * 自己的 Host View，其他组里同一份文档的视图、文档记录与草稿都不受影响。整份
 * 文档的关闭入口在「已打开文档」列表里，两者不混用（D 项）。
 */
export function GroupTabStrip({ groupId }: { groupId: string }) {
  const actions = useDocumentActions();
  const quick = useQuickFile();

  const resources=useResourcePanes(),preview=useProjectPreview();
  const {rows}=useMixedPane(groupId);

  const strip = useRef<HTMLDivElement>(null);
  const activeTab = useRef<HTMLDivElement>(null);
  const activeId = rows.find(row=>row.active)?.viewInstanceId;

  // Reveal the selected tab without scrolling the editor or a sibling pane.
  useLayoutEffect(() => {
    const list = strip.current;
    const tab = activeTab.current;
    if (!list || !tab) return;
    const outer = list.getBoundingClientRect();
    const inner = tab.getBoundingClientRect();
    if (inner.left < outer.left) list.scrollLeft += inner.left - outer.left;
    else if (inner.right > outer.left + list.clientWidth) {
      list.scrollLeft += inner.right - outer.left - list.clientWidth;
    }
  }, [activeId]);

  if (rows.length === 0) return null;

  return (
    <div className="gtabs" ref={strip} role="tablist" aria-label="本窗格标签" data-tab-drop-group={groupId}>
      {rows.map((row) => {
        if(row.kind==='readonly-resource')return <ResourcePaneTab key={row.viewInstanceId} row={row} activeRef={row.active?activeTab:undefined}/>;
        const active = row.active;
        return (
          <div
            key={row.viewInstanceId}
            ref={active ? activeTab : undefined}
            className={active ? 'gtab gtab--active' : 'gtab'}
            data-view-instance-id={row.viewInstanceId}
            data-doc-id={row.docId}
            data-tab-drop-group={groupId}
            data-tab-drop-before={row.viewInstanceId}
          >
            <button
              type="button"
              role="tab"
              aria-selected={active}
              aria-label={[row.projectLabel, row.title, row.mode === 'live' && '真实', row.dirty && '未保存',
                row.saving && '保存中', row.pending && '绑定中'].filter(Boolean).join(' ')}
              className="gtab__label"
              data-tab-drag-view={row.viewInstanceId}
              onPointerDown={(event) => event.stopPropagation()}
              aria-keyshortcuts="Alt+Shift+ArrowLeft Alt+Shift+ArrowRight Alt+Shift+ArrowUp Alt+Shift+ArrowDown"
              title={`${row.path}
Alt+Shift+←/→ 排序，↑/↓ 换窗格`}
              onClick={() => {
                // 切到组内标签 = 离开 Quick File 预览（文件本身仍保留在左列）
                quick.deactivate(); preview.close(); resources.selectText(groupId);
                /*
                 * 聚焦这一组 → 激活这一格的实例 → pending 时经生产动作补绑。
                 * 三个动作都在 `activateInstanceInGroup` 里，组件不重复判定：
                 * 已绑定实例零请求，迟到的绑定响应也不会抢走用户后选的那一格。
                 */
                void actions.activateView(row.viewInstanceId);
              }}
            >
              {row.projectLabel && <span className="tab__project">{row.projectLabel}</span>}
              <span className="gtab__title">{row.title}</span>
              {row.dirty && (
                <span
                  className="tab__dirty"
                  aria-hidden="true"
                  title={row.mode === 'live' ? '有未保存的真实文件修改' : '有未保存的演示修改'}
                />
              )}
              {row.saving && <span className="gtab__saving">保存中</span>}
              {row.pending && (
                <span className="gtab__pending" title="正在为这一格绑定视图">
                  绑定中
                </span>
              )}
              {row.mode === 'live' && <span className="tab__mode">真实</span>}
            </button>
            <button
              type="button"
              className="gtab__close"
              aria-label={`关闭视图 ${row.title}`}
              title="关闭此视图（其他窗格中的同一份文档、文档记录与草稿都保留）"
              onClick={() => void actions.closeView(row.viewInstanceId)}
            >
              ×
            </button>
          </div>
        );
      })}
      <span className="gtabs__drop-tail" aria-hidden="true" data-tab-drop-group={groupId} />
    </div>
  );
}
