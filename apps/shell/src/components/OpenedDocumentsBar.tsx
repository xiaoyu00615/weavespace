import { useState } from 'react';
import { useDocumentActions } from '../state/DocumentActionsContext';
import { describeOpenedDoc, openedDocuments } from '../state/group-tabs';
import { useQuickFile } from '../state/QuickFileContext';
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
 * - 点击一行 = 把这份文档放进**当前聚焦组**，走生产绑定动作（必要时真开一个属于
 *   那一格的 Host View）。它不会凭空制造第二个标签集合，也不改别的组的活动实例。
 *
 * 这里的"关闭文档"是**整份文档**关闭（`closeTab`：释放它的全部视图并收掉记录），
 * 与组内标签上的 ×（`closeView`：只关那一个视图）是两个可辨识的入口，刻意不共用
 * 同一个按钮：把"关一格"当成"关整份"，用户会丢掉另外几格与共享的草稿。
 */
export function OpenedDocumentsBar() {
  const { state } = useWorkspace();
  const actions = useDocumentActions();
  const quick = useQuickFile();
  const [open, setOpen] = useState(false);

  const rows = openedDocuments(state);
  const withoutInstance = rows.filter((row) => !row.hasInstance).length;

  return (
    <div className="docbar">
      <button
        type="button"
        className={open ? 'chip chip--tiny chip--active' : 'chip chip--tiny'}
        aria-expanded={open}
        aria-controls="opened-documents"
        title="查看全部已打开文档（含收起的窗格与没有视图的记录）"
        onClick={() => setOpen((value) => !value)}
      >
        已打开文档（{rows.length}）
      </button>
      {rows.length === 0 ? (
        <span className="docbar__hint">
          尚未打开文档 · 从左侧文件树选择{state.mode === 'live' ? '（真实文件）' : '（演示）'}
        </span>
      ) : (
        <span className="docbar__hint">
          {withoutInstance > 0
            ? `其中 ${withoutInstance} 份当前没有视图（记录与草稿仍保留）`
            : '每份文档的关闭请用组内标签上的 ×；这里可关闭整份文档'}
        </span>
      )}

      {open && (
        <div className="docmenu" id="opened-documents" role="dialog" aria-label="已打开的文档">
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
                      quick.deactivate();
                      setOpen(false);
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
