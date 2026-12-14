import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useDocumentActions } from '../state/DocumentActionsContext';
import { describeOpenedDoc, openedDocuments, quickOpenedDocumentView } from '../state/group-tabs';
import { useOpenedDocumentOrder } from './useOpenedDocumentOrder';
import { isQuickFileVisible, useQuickFile } from '../state/QuickFileContext';
import { useProjectPreview } from '../state/ProjectPreviewContext.tsx';
import {useResourcePanes} from '../resource-views/ResourcePaneContext';
import {hasSelectedPaneResource} from '../resource-views/workspace-resource-state.ts';
import { useWorkspace } from '../state/WorkspaceContext';

/**
 * 「已打开文档」入口（UI-F03-B4-R4-01 / D、E 项）。
 *
 * 全局编辑标签栏已经拆成每格自己的标签栏，于是这里**不再是**第二套标签栏：
 *
 * - 一行 = 一条 **文档记录**（`state.tabs`），不是"某个组里的一个视图"；
 * - 它回答的是"工作区里一共打开过哪些文档、它们现在在哪儿"，因此能看见
 *   **休眠组里的文档**和**当前没有任何实例的记录**（PRE 的 `keepRecord` 会留下这种，
 *   里面可能还压着未保存的草稿——这类记录绝不能被自动删掉）；
 * - 快选优先切到现有可见视图；没有可见视图才使用既有生产动作放入聚焦窗格。
 * - 管理列表保留显式「放入当前窗格」操作，不与快选混用。
 *
 * 这里的"关闭文档"是**整份文档**关闭（`closeTab`：释放它的全部视图并收掉记录），
 * 与组内标签上的 ×（`closeView`：只关那一个视图）是两个可辨识的入口，刻意不共用
 * 同一个按钮：把"关一格"当成"关整份"，用户会丢掉另外几格与共享的草稿。
 */
export function OpenedDocumentsBar() {
  const { state } = useWorkspace();
  const actions = useDocumentActions();
  const quick = useQuickFile();
  const projectPreview = useProjectPreview(),resources=useResourcePanes();
  const [open, setOpen] = useState(false);

  const { rows, handlers, announcement } = useOpenedDocumentOrder(openedDocuments(state));
  const root = useRef<HTMLDivElement>(null);
  const switcher = useRef<HTMLDivElement>(null);
  const management = useRef<HTMLButtonElement>(null);
  const activeButton = useRef<HTMLButtonElement>(null);
  const activeId = state.viewGroups[state.focusedGroupId]?.activeViewInstanceId;
  const activeDocId = !hasSelectedPaneResource(state) && !projectPreview.state && !isQuickFileVisible(quick.state) && activeId ? state.viewInstances[activeId]?.docId : null;
  const collisions = new Map<string, number>();
  for (const row of rows) collisions.set(row.title, (collisions.get(row.title) ?? 0) + 1);

  useLayoutEffect(() => {
    const list = switcher.current;
    const item = activeButton.current;
    if (!list || !item) return;
    const outer = list.getBoundingClientRect();
    const inner = item.getBoundingClientRect();
    if (inner.left < outer.left) list.scrollLeft += inner.left - outer.left;
    else if (inner.right > outer.right) list.scrollLeft += inner.right - outer.right;
  }, [activeDocId]);

  useEffect(() => {
    if (!open) return;
    const outside = (event: Event) => {
      if (event.target instanceof Node && !root.current?.contains(event.target)) setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !(event.target instanceof Node) || !root.current?.contains(event.target)) return;
      event.preventDefault();
      setOpen(false);
      management.current?.focus();
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
      document.removeEventListener('keydown', escape);
    };
  }, [open]);

  return (
    <div className="docbar" ref={root}>
      <span className="docbar__caption" title={`已打开文档（${rows.length}）`}>已打开 <span>{rows.length}</span></span>
      <div className="docbar__strip" role="group" aria-label="已打开文档快选" ref={switcher} {...handlers}>
        {rows.length === 0 && <span className="docbar__hint">从项目树打开文档</span>}
        {rows.map((row) => {
          const active = row.docId === activeDocId;
          const disambiguator = (collisions.get(row.title) ?? 0) > 1
            ? [row.projectLabel, row.path.slice(0, Math.max(0, row.path.lastIndexOf('/')))].filter(Boolean).join(' / ')
            : '';
          const location = row.groups.length ? '切到已有视图' : '在当前窗格打开';
          const name = [row.projectLabel, row.path, row.dirty && '未保存', row.saving && '保存中'].filter(Boolean).join(' · ');
          return (
            <button
              key={row.docId}
              type="button"
              ref={active ? activeButton : undefined}
              className="docbar__file"
              data-doc-order-id={row.docId}
              aria-keyshortcuts="Alt+Shift+ArrowLeft Alt+Shift+ArrowRight"
              aria-label={name}
              aria-current={active ? 'true' : undefined}
              title={`${name} · ${location} · 拖动或 Alt+Shift+←/→ 排序`}
              onClick={() => {
                quick.deactivate(); projectPreview.close();
                setOpen(false);
                const target = quickOpenedDocumentView(state, row);
                resources.selectText(target===null?undefined:state.viewInstances[target]?.groupId??undefined);
                if (target === null) void actions.activateDocument(row.docId);
                else void actions.activateView(target);
              }}
            >
              <svg viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false">
                <path d="M5 2.5h4l3 3v8H4v-11h1m4 0v3h3M6 8h4m-4 2.5h4" fill="none" stroke="currentColor" strokeWidth="1.2" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              <span className="docbar__filename">{row.title}</span>
              {disambiguator && <span className="docbar__origin">{disambiguator}</span>}
              {row.dirty && <span aria-hidden="true" className="tab__dirty" />}
            </button>
          );
        })}
      </div>
      <button
        ref={management}
        type="button"
        className="docbar__more"
        aria-expanded={open}
        aria-controls="opened-documents"
        aria-label="管理已打开文档"
        title="管理已打开文档：放入当前窗格或关闭整份文档"
        onClick={() => setOpen((value) => !value)}
      >···</button>

      <span className="docbar__sr" aria-live="polite" role="status">{announcement}</span>
      {open && (
        <div className="docmenu" id="opened-documents" role="group" aria-label="已打开的文档">
          <p className="docmenu__intro">点击文档可放入当前窗格；关闭整份文档会关闭所有视图。</p>
          {rows.length === 0 ? (
            <p className="docmenu__empty">还没有打开任何文档</p>
          ) : (
            <ul className="docmenu__list">
              {rows.map((row) => (
                <li key={row.docId} className="docmenu__row" data-doc-id={row.docId}>
                  <button
                    type="button"
                    className="docmenu__label"
                    title={`${row.path} · 放到当前聚焦窗格`}
                    onClick={() => {
                      // 与点击组内标签同一条纪律：激活文档就是离开 Quick File 预览
                      quick.deactivate(); projectPreview.close();
                      setOpen(false);
                      management.current?.focus();
                      resources.selectText();
                      void actions.activateDocument(row.docId);
                    }}
                  >
                    <span className="docmenu__title">
                      {row.projectLabel && <span className="tab__project">{row.projectLabel}</span>}
                      {row.title}
                    </span>
                    {row.dirty && (
                      <span
                        className="tab__dirty"
                        title={
                          row.mode === 'live' ? '有未保存的真实文件修改' : '有未保存的演示修改'
                        }
                      />
                    )}
                    {row.saving && <span className="docmenu__flag">保存中</span>}
                    <span
                      className={
                        row.hasInstance && row.groups.length > 0
                          ? 'docmenu__where'
                          : 'docmenu__where docmenu__where--orphan'
                      }
                    >
                      {describeOpenedDoc(row)}
                    </span>
                  </button>
                  <button
                    type="button"
                    className="docmenu__close"
                    aria-label={`关闭整份文档 ${row.title}`}
                    title="关闭整份文档：释放它的全部视图并收掉记录（未保存的真实文件修改会被拒绝）"
                    onClick={() => void actions.closeTab(row.docId)}
                  >
                    关闭整份文档
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
