/**
 * 回收区面板（UX-02C-03-P2-02）。
 *
 * 只渲染 `useTrash().panel` 算好的视图模型：状态徽标、能不能恢复、禁用原因
 * 全部来自 `state/trash.ts`，组件不重新判定一遍（否则两处规则必然走形）。
 *
 * 三条产品约束在这里体现为"没有对应控件"：
 * - 没有永久删除；
 * - 没有自动清理 / 批量；
 * - 没有"恢复到指定位置"——目标由 Host 记录决定。
 */
import { useMemo, useState } from 'react';
import { useDocumentActions } from '../state/DocumentActionsContext.tsx';
import { trashRestoreFeedback, type TrashRestoreFeedback } from '../state/trash.ts';
import { useTrash } from '../state/TrashContext.tsx';
import { useWorkspace } from '../state/WorkspaceContext.tsx';

export function TrashPanel() {
  const { state } = useWorkspace();
  // Remount local notices when the active project or workspace changes. Late results
  // cannot reappear in the new panel, even if another project has the same opId.
  const scope = JSON.stringify([state.mode, state.workspaceMode, state.workspaceKey, state.activeProjectId]);
  return <TrashProjectPanel key={scope} />;
}

function TrashProjectPanel() {
  const { state, dispatch } = useWorkspace();
  const actions = useDocumentActions();
  const { panel, load, restore, precheck, loading } = useTrash();
  const [feedback, setFeedback] = useState<readonly (TrashRestoreFeedback & { opId: string })[]>([]);
  const show = (opId: string, notice: TrashRestoreFeedback | null) => {
    setFeedback(current => {
      const rest = current.filter(item => item.opId !== opId);
      return notice ? [{ ...notice, opId }, ...rest].slice(0, 8) : rest;
    });
  };

  const projectName = useMemo(() => {
    const project = state.projects.find((item) => item.projectId === state.activeProjectId);
    return project?.name ?? null;
  }, [state.projects, state.activeProjectId]);

  const onRestore = async (opId: string, path: string): Promise<void> => {
    const projectId = state.activeProjectId;
    if (!projectId) return;
    const row = panel.kind === 'list' ? panel.rows.find((item) => item.opId === opId) : undefined;
    // 在途 / 待核对的行一律不发起请求（按钮已禁用，这里再挡一层鼠标/键盘的边界情况）
    if (row && (row.busy || row.unconfirmed || !row.canRestore)) return;
    show(opId, null);
    // 先做本地阻断检查：正在编辑/未保存的文件不让移动，避免"恢复了但草稿指向老内容"
    const checked = precheck(projectId, path);
    if (!checked.ok) {
      show(opId, trashRestoreFeedback(path, { status: 'blocked', reasons: checked.reasons }));
      dispatch({ type: 'NOTICE', message: checked.reasons.join(' ') });
      return;
    }
    // 用状态里的**真实记录**（含 size/deletedAt/state），绝不在这里拼一条假的 DTO
    const entry = (state.trashByProject[projectId]?.entries ?? []).find((item) => item.opId === opId);
    if (!entry) {
      show(opId, { tone: 'warn', message: '该回收记录已变化，请刷新后再操作。' });
      return;
    }
    try {
      const result = await restore(projectId, entry);
      show(opId, trashRestoreFeedback(path, result));
    } catch {
      show(opId, { tone: 'warn', message: '恢复结果未确认，请刷新回收区核对；不会自动重发。' });
    }
  };

  return (
    <section className="trash workbench-page__card" aria-label="回收记录">
      <div className="workbench-page__section-head">
        <div>
          <h2>{projectName ?? '当前项目'}</h2>
          <span>{panel.kind === 'list' ? `${panel.count} 条记录` : '按项目隔离'}</span>
          {state.mode === 'live' && state.workspaceMode === 'multi' && state.projects.length > 1 && (
            <label className="trash__project-select">查看项目
              <select aria-label="回收区项目" value={state.activeProjectId ?? ''}
                onChange={event => { if (event.target.value) void actions.switchProject(event.target.value); }}>
                {!state.activeProjectId && <option value="" disabled>请选择项目</option>}
                {state.projects.map(project => <option key={project.projectId} value={project.projectId}
                  disabled={project.status !== 'READY'}>{project.name}{project.status !== 'READY' ? '（不可用）' : ''}</option>)}
              </select>
            </label>
          )}
        </div>
        <button
          type="button"
          className="chip"
          onClick={() => void load()}
          disabled={loading || panel.kind === 'unsupported'}
          title="重新读取回收区（会先与磁盘核对）"
          aria-label="刷新回收区"
        >刷新</button>
      </div>

      {feedback.length > 0 && (
        <div className="trash__feedback" aria-label="恢复操作结果">
          {feedback.map(item => (
            <div key={item.opId} className={`trash__hint trash__feedback-item trash__hint--${item.tone}`} data-trash-feedback={item.tone}
              role={item.tone === 'ok' ? 'status' : 'alert'}>
              <span>{item.message}</span>
              <button type="button" className="chip chip--tiny" aria-label="关闭操作提示" onClick={() => show(item.opId, null)}>关闭</button>
            </div>
          ))}
        </div>
      )}

      {panel.kind === 'unsupported' && (
        <p className="trash__hint" role="status">
          {panel.message}
        </p>
      )}

      {panel.kind === 'loading' && (
        <p className="trash__hint" role="status">
          {panel.message}
        </p>
      )}

      {panel.kind === 'error' && (
        <div className="trash__hint trash__hint--error" role="alert">
          <p>{panel.message}</p>
          <button type="button" className="chip chip--tiny" onClick={() => void load()}>
            重试
          </button>
        </div>
      )}

      {panel.kind === 'list' && (
        <>
          {/*
            台账不可用 = 无法证明"没有未知副作用"：恢复整体关闭。
            这条提示必须排在列表前面——否则用户会先看到一片禁用按钮却不知道为什么。
          */}
          {panel.blocked && (
            <div className="trash__hint trash__hint--error" role="alert">
              <p>{panel.blocked}</p>
            </div>
          )}
          {panel.warning && (
            <p className="trash__hint trash__hint--warn" role="status">
              {panel.warning}
            </p>
          )}
          {panel.degraded && (
            <p className="trash__hint trash__hint--warn" role="status">
              {panel.degraded}
            </p>
          )}
          {panel.rows.length === 0 ? (
            <p className="trash__hint">
              回收区是空的。移入回收区的文件会出现在这里，可随时恢复到原位置。
            </p>
          ) : (
            <ul className="trash__list">
              {panel.rows.map((row) => (
                <li key={row.opId} className="trash__item" data-trash-state={row.stateLabel}>
                  <div className="trash__row">
                    <span className="trash__name" title={row.name}>
                      {row.name}
                    </span>
                    <span className={`trash__badge trash__badge--${row.tone}`}>{row.stateLabel}</span>
                  </div>
                  <div className="trash__path" title={row.originalPath}>
                    原始位置：{row.originalPath}
                  </div>
                  <div className="trash__meta">
                    {row.deletedAtLabel} · {row.sizeLabel}
                  </div>
                  {row.hint && <div className="trash__note">{row.hint}</div>}
                  <div className="trash__actions">
                    {row.unconfirmed ? (
                      <button
                        type="button"
                        className="chip chip--tiny"
                        disabled
                        title="结果未确认：核对完成前不能再次恢复（不会自动重发）"
                      >
                        待核对
                      </button>
                    ) : row.busy ? (
                      <button type="button" className="chip chip--tiny" disabled>
                        恢复中…
                      </button>
                    ) : row.canRestore ? (
                      <button
                        type="button"
                        className="chip chip--tiny chip--primary"
                        onClick={() => void onRestore(row.opId, row.originalPath)}
                      >
                        恢复
                      </button>
                    ) : (
                      <span className="trash__disabled" title={row.hint}>
                        {row.stateLabel === '已恢复' ? '已恢复' : '不可恢复'}
                      </span>
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}
