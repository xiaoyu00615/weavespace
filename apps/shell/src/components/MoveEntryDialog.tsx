/**
 * 移动到…（UX-02C-02）：工作区内的目标文件夹选择界面。
 *
 * - 只在**同一个授权项目**内选择；候选来自 Shell 已加载层表里的真实普通文件夹，
 *   未加载到的分页不假装存在，链接节点不列入；
 * - 目录自身与它的全部后代被排除，根目录显示为「（项目根）」；
 * - 移动前明确展示源相对路径与目标相对路径，用户点「确认移动」才提交；
 * - Esc / 取消零磁盘变更；错误与阻断原因行内保留，不关闭对话框。
 *
 * 组件不 fetch、不碰磁盘：确认动作交给 `TreeCommandsContext` 的同一条编排。
 */
import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { displayPath, moveBrowseAvailable, moveBrowseChildren, moveBrowseTargetOptions } from '../state/structure-change.ts';
import { structureIntentScopeProblem } from '../state/structure-intent.ts';
import { useDocumentActions } from '../state/DocumentActionsContext.tsx';
import { useWorkspace } from '../state/WorkspaceContext.tsx';
import { parentDirOf } from '../state/create-entry.ts';
import { focusWhereOf, shouldRestoreFocus, type FocusWhere } from './focus-restore.ts';
import { useTreeCommands, type MoveDialogState } from './TreeCommandsContext.tsx';

/** 独立于主树展开态：每次只加载当前浏览层；不会递归扫描，不会改写已选目标。 */
function MoveFolderBrowser({ dialog }: { dialog: MoveDialogState }) {
  const { state } = useWorkspace();
  const actions = useDocumentActions();
  const commands = useTreeCommands();
  const [dir, setDir] = useState('');
  const pathRef = useRef<HTMLSpanElement | null>(null);
  const navigate = (next: string) => {
    // Keep Escape/Enter inside the dialog even when the focused folder row unmounts.
    pathRef.current?.focus();
    setDir(next);
  };
  const levels = state.treeByProject[dialog.projectId] ?? {};
  const reachable = moveBrowseAvailable(levels, dir, dialog.sourcePath, dialog.entryKind);
  const level = levels[dir];
  const scopeCurrent = dialog.activeProjectAtStart === state.activeProjectId &&
    structureIntentScopeProblem({ intent: dialog.intent, current: actions.structureWorld() }) === null;
  const children = reachable ? moveBrowseChildren(levels, dir, dialog.sourcePath, dialog.entryKind) : [];
  const options = moveBrowseTargetOptions(levels, dialog.sourcePath, dialog.entryKind, dialog.clipboardEntry?.operation === 'copy');
  useEffect(() => {
    if (!scopeCurrent || !reachable || dialog.submitting) return;
    if (!level || level.status === 'idle') void actions.loadTreeLevel(dialog.projectId, dir, false);
  }, [scopeCurrent, reachable, dialog.submitting, dialog.projectId, dir, level, actions]);

  const disabled = dialog.submitting || !scopeCurrent;
  const load = (append: boolean) => {
    if (!disabled && reachable) {
      pathRef.current?.focus();
      void actions.loadTreeLevel(dialog.projectId, dir, append);
    }
  };
  return (
    <section className="move__browser" aria-label="浏览目标文件夹">
      <div className="move__browser-header">
        <button type="button" className="button button--ghost" data-action="browse" disabled={disabled || dir === ''} onClick={() => navigate(parentDirOf(dir))}>上一级</button>
        <span ref={pathRef} tabIndex={-1} className="move__browser-path">{displayPath(dir)}</span>
      </div>
      <div className="move__folders">
        {!reachable ? <p className="modal__hint">当前文件夹不可用，请返回上一级。</p> :
          !level || level.status === 'idle' || level.status === 'loading' ? <p role="status">正在加载…</p> :
          level.status === 'error' ? (
            <div><p className="modal__hint">{level.errorCode === 'ERR_DIR_CHANGED' ? '目录已变化，请刷新' : '目录加载失败'}</p>
              <button type="button" className="button button--ghost" data-action="browse" disabled={disabled} onClick={() => load(false)}>重试</button></div>
          ) : (
            <>
              {children.map((child) => (
                <button key={child} type="button" className="move__folder" data-action="browse" data-move-dir={child} disabled={disabled} onClick={() => navigate(child)}>
                  <span>{child.slice(child.lastIndexOf('/') + 1)}</span><span aria-hidden="true">›</span>
                </button>
              ))}
              {children.length === 0 && <p className="modal__hint">本页没有可浏览的子文件夹</p>}
              {level.nextCursor !== null && <button type="button" className="button button--ghost" data-action="browse" disabled={disabled || level.loadingMore} onClick={() => load(true)}>加载更多（{level.entries.length}/{level.total}）</button>}
            </>
          )}
      </div>
      <button type="button" className="button button--ghost" data-action="browse" data-move-choose={dir}
        disabled={disabled || !options.includes(dir)}
        onClick={() => commands.setMoveTarget(dir, dialog.intent.sessionId)}>
        选择当前文件夹
      </button>
    </section>
  );
}

export function MoveEntryDialog() {
  const commands = useTreeCommands();
  const dialog = commands.moveDialog;
  const { state } = useWorkspace();
  const actions = useDocumentActions();
  const selectRef = useRef<HTMLSelectElement | null>(null);
  /**
   * 焦点锚点（R2.1 / E）：对话框打开时落在「确认移动」，提交结束后再还回去。
   *
   * 必须在提前 return **之前**声明 hooks：对话框关闭时组件仍然挂在这个位置，
   * hooks 顺序不能因为 `dialog === null` 而变。
   */
  const primaryRef = useRef<HTMLButtonElement | null>(null);
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const submittedSession = useRef<number | null>(null);
  const prevSubmitting = useRef(false);
  const focusAtStart = useRef<FocusWhere>('body');
  const sessionId = dialog?.intent.sessionId ?? null;
  const scopeCurrent = dialog !== null && dialog.activeProjectAtStart === state.activeProjectId &&
    structureIntentScopeProblem({ intent: dialog.intent, current: actions.structureWorld() }) === null;
  useEffect(() => {
    if (dialog && !scopeCurrent) commands.cancelMove();
  }, [dialog, scopeCurrent, commands]);

  // 打开 / 换会话：把焦点放进对话框，Escape 才有接收者
  useEffect(() => {
    if (sessionId === null) return;
    selectRef.current?.focus();
  }, [sessionId]);

  // 提交结束（true → false）：只还给同一个会话，且不抢别人已经拿走的焦点
  useEffect(() => {
    const submitting = dialog?.submitting ?? false;
    const ended = prevSubmitting.current && !submitting;
    prevSubmitting.current = submitting;
    if (submitting) return;
    if (!ended) return;
    if (
      !shouldRestoreFocus({
        ended: true,
        sessionCurrent: sessionId !== null && sessionId === submittedSession.current,
        atStart: focusAtStart.current,
        now: focusWhereOf(document.activeElement, primaryRef.current),
      })
    ) {
      return;
    }
    primaryRef.current?.focus();
  }, [dialog?.submitting, sessionId]);

  if (!dialog || !scopeCurrent) return null;
  const submit = () => {
    // Capture before disabled controls lose focus. Any control inside this modal is ours.
    const active = document.activeElement;
    focusAtStart.current = active && dialogRef.current?.contains(active) ? 'self' : focusWhereOf(active, primaryRef.current);
    submittedSession.current = dialog.intent.sessionId;
    void commands.confirmMove();
  };
  const copying = dialog.clipboardEntry?.operation === 'copy';
  const options = moveBrowseTargetOptions(state.treeByProject[dialog.projectId] ?? {}, dialog.sourcePath, dialog.entryKind, copying);
  const selected = dialog.targetAnchor !== null && dialog.targetVerification === 'verified';

  const targetPath =
    dialog.targetParentDir === ''
      ? dialog.targetName
      : `${dialog.targetParentDir}/${dialog.targetName}`;

  return createPortal(
    <div className="modal__backdrop" role="presentation" onMouseDown={() => commands.cancelMove()}>
      <div
        ref={dialogRef}
        className="modal move__dialog"
        role="dialog"
        aria-modal="true"
        aria-label="移动文件或文件夹"
        onMouseDown={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || event.keyCode === 229) return;
          if (event.key === 'Escape') {
            event.preventDefault();
            commands.cancelMove();
            return;
          }
          /**
           * Enter = 按既有契约提交（R2.1 / E）。
           *
           * 只在对话框内生效；`preventDefault` 同时挡掉按钮的原生激活，
           * 因此不会出现"一次 Enter 提交两次"。提交中一律忽略（单飞已在编排层）。
           */
          if (event.key === 'Enter') {
            if (event.target instanceof HTMLElement && event.target.tagName === 'TEXTAREA') return;
            const element = event.target instanceof HTMLElement ? event.target : null;
            if (element?.tagName === 'SELECT') return;
            if (element instanceof HTMLButtonElement && element.dataset.action === 'browse') {
              event.preventDefault();
              event.stopPropagation();
              if (!event.repeat && !element.disabled) element.click();
              return;
            }
            // Non-interactive focus anchors must never submit a move.
            if (element?.classList.contains('move__browser-path')) {
              event.preventDefault();
              return;
            }
            event.preventDefault();
            /**
             * 次要按钮上的 Enter 走它自己的动作（R2.2 / F02）：
             * 键盘用户 Tab 到「重新确认目标」再按 Enter，不能变成"再提交一次"。
             */
            const action = event.target instanceof HTMLElement ? event.target.dataset.action : undefined;
            if (action === 'reconfirm') {
              commands.reconfirmMoveTarget();
              return;
            }
            if (action === 'cancel') {
              commands.cancelMove();
              return;
            }
            if (dialog.submitting || !selected) return;
            submit();
          }
        }}
      >
        <h2 className="modal__title">{copying ? '确认复制粘贴' : dialog.clipboardEntry ? '确认剪切粘贴' : '移动到…'}</h2>
        <p className="modal__lead">
          {copying ? '仅在当前项目内复制普通文件，保留源文件，不覆盖同名目标。' : '只在当前项目内移动，不会删除磁盘文件，也不会覆盖同名目标。跨项目移动暂不提供。'}
        </p>
        <dl className="move__paths">
          <dt>源位置</dt>
          <dd>{displayPath(dialog.sourcePath)}</dd>
          <dt>目标位置</dt>
          <dd>{selected ? displayPath(targetPath) : '尚未选择'}</dd>
        </dl>
        <label className="move__label" htmlFor="move-target-select">
          目标文件夹
        </label>
        <select
          id="move-target-select"
          ref={selectRef}
          className="move__select"
          value={selected ? dialog.targetParentDir : '/'}
          disabled={dialog.submitting}
          onChange={(event) => commands.setMoveTarget(event.target.value, dialog.intent.sessionId)}
        >
          <option value="/" disabled>请选择目标文件夹</option>
          {selected && !options.includes(dialog.targetParentDir) && <option value={dialog.targetParentDir} disabled>{displayPath(dialog.targetParentDir)}（暂不可用）</option>}
          {options.map((dir) => (
            <option key={dir || '__root__'} value={dir}>
              {displayPath(dir)}
            </option>
          ))}
        </select>
        {copying && (
          <>
            <label className="move__label" htmlFor="copy-target-name">副本名称</label>
            <input id="copy-target-name" className="move__select" type="text"
              value={dialog.targetName} disabled={dialog.submitting}
              onChange={event => commands.setCopyName(event.target.value, dialog.intent.sessionId)} />
          </>
        )}
        <MoveFolderBrowser key={dialog.intent.sessionId} dialog={dialog} />
        {dialog.targetStale && (
          /**
           * 目标被外部替换后的**明确恢复入口**（UX-02C-02-R2.2 / F02）。
           *
           * 为什么需要它：重新选「同一个路径」不会触发 `<select>` 的 change，
           * 所以没有这个按钮，用户只能关掉对话框重开——而重开并不保证他会做。
           * 这里只重新捕获身份，不自动提交、不自动重发。
           */
          <div className="move__stale">
            <p className="modal__hint">
              这个文件夹已经在磁盘上被替换或移动过，原来的身份预期已经失效（不会自动改用新目录）。
            </p>
            <button
              type="button"
              className="button button--ghost"
              data-action="reconfirm"
              disabled={dialog.submitting}
              onClick={commands.reconfirmMoveTarget}
            >
              重新确认目标
            </button>
          </div>
        )}
        {dialog.error && <p className="move__error">{dialog.error}</p>}
        <div className="modal__actions">
          <button
            type="button"
            className="button button--ghost"
            data-action="cancel"
            disabled={dialog.submitting}
            onClick={commands.cancelMove}
          >
            取消（Esc）
          </button>
          <button
            ref={primaryRef}
            type="button"
            className="button"
            disabled={dialog.submitting || !selected}
            onClick={submit}
          >
            {copying ? (dialog.submitting ? '正在复制…' : '确认复制') : (dialog.submitting ? '正在移动…' : '确认移动')}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
