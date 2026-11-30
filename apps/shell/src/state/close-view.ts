/**
 * 单格关闭入口的**准入判定**（UI-F03-B4-R3-PRE）：纯 TS，不依赖 React / DOM。
 *
 * B4-R2 的 `closeView` 直接在 Provider 里写，于是它的入口顺序只能靠人读：
 *
 * ```
 * 快照实例 → 看还有没有别的格子 → 若最后一格且 live：先 syncDraftForSave（await）
 *          → 再 closeDocumentFlow
 * ```
 *
 * 那个"先同步"是**事务之外**的一步。它带来三个真实缺陷：
 *
 * 1. **越过保存/切换的锁**。保存已经持锁（或模式切换已立租约）时，入口仍然先把
 *    草稿刷给 Core —— 一次在 `beginSave` 之后才发出的 `/api/edit`，结论不可信；
 * 2. **先同步再关闭 ≠ 保护草稿**。Shell 脏、Core 干净时，同步只是把草稿从 Shell
 *    搬到 Core，随后整份关闭会把**没有保存到磁盘**的缓冲一起丢掉（Host 只看得见
 *    Core 的脏，看不见"用户还没保存"）；
 * 3. **判定与执行之间可以变**。`await` 期间如果又开了一格，"最后一格"这个判定就
 *    过期了，而整份关闭会把新开的那一格一起关掉。
 *
 * 所以这里把入口拆成两步，**判定一次、原样执行**：
 *
 * - `decideCloseView`：完全同步的纯函数。它只看同步事实（状态 + 仲裁器），
 *   给出四种计划之一：不关、拒绝、关一格、关整份（或先问 demo 丢弃确认）。
 * - `closeViewInOrder`：拿到计划之后**只走那一条路**，中途不再重新判定。
 *   整份关闭的事务由 `closeDocument`（Provider 的 `closeDocumentFlow` →
 *   `closeDocumentInTransaction`）在**第一个 await 之前**立起，因此这里不需要、
 *   也不允许再做任何"关闭前置同步"。
 *
 * 保守策略与 `closeTab` 一致（不虚构丢弃契约）：
 *
 * - live + 未保存 → **明确拒绝**，提示先保存（关掉记录就等于丢掉缓冲）；
 * - demo + 未保存 → 走既有确认（`confirmDiscard`，Provider 传 `window.confirm`）。
 *
 * 为什么 live 脏草稿必须在这里被拒：`Host` 的脏判据只反映 **Core 会话**，
 * 而"用户改了但还没保存到磁盘"在 Core 看来可能是干净的。关闭的语义是把记录从
 * 工作区里拿掉，缓冲随之消失——那就等于丢弃。
 */
import type { DocArbiter } from './doc-arbiter.ts';
import type { WorkspaceState } from './types.ts';
import { docLifecycleOf } from './view-lifecycle.ts';
import { instanceOf, instancesOfDoc } from './workspace-view-instances.ts';
import type { CloseDocOutcome, CloseInstanceOutcome, CloseStatus } from './view-instance-actions.ts';

/** 入口拒绝的原因。都是**在发任何请求之前**得出的结论。 */
export type CloseViewRefusalCode =
  | 'ERR_SAVE_IN_PROGRESS'
  | 'ERR_MODE_SWITCHING'
  | 'ERR_CLOSE_IN_PROGRESS'
  | 'ERR_DRAFT_UNSAVED';

/**
 * 一次关闭计划。
 *
 * `docId` / `lifecycle` 是**判定那一刻**的身份：执行阶段只按它关，不重新解释
 * "现在还有几格"。关闭一份被重新打开过的文档必须失败，而不是关掉新记录。
 */
export type CloseViewDecision =
  | { kind: 'missing' }
  | { kind: 'refuse'; errorCode: CloseViewRefusalCode }
  | { kind: 'close-instance'; docId: string; lifecycle: number }
  | { kind: 'confirm-demo-discard'; docId: string; lifecycle: number }
  | { kind: 'close-document'; docId: string; lifecycle: number };

/** 判定只依赖仲裁器里这四个**同步**事实（Provider / 测试都传同一份仲裁器）。 */
export type CloseViewGates = Pick<
  DocArbiter,
  'isSaving' | 'isModeSwitching' | 'isDocClosing' | 'isInstanceClosing'
>;

/**
 * 关闭入口准入：**同步**给出计划，绝不发请求、绝不 await。
 *
 * 判定顺序本身就是契约（前面的一条否决后面所有条）：
 *
 * 1. 目标实例不存在 → 什么都不做（不虚构成功）；
 * 2. 保存中 / 模式切换中 / 同一文档或同一格已在关闭 → 拒绝，且**零请求**；
 * 3. 还有别的格显示同一份文档 → 单格语义（草稿在共享记录里，不涉及丢弃）；
 * 4. 最后一格：live 未保存 → 拒绝；demo 未保存 → 走既有丢弃确认；
 * 5. 其余 → 整份关闭（事务由执行方在第一个 await 前立起）。
 */
export function decideCloseView(
  state: WorkspaceState,
  gates: CloseViewGates,
  viewInstanceId: string,
): CloseViewDecision {
  const instance = instanceOf(state.viewInstances, viewInstanceId);
  if (instance === null) return { kind: 'missing' };

  const docId = instance.docId;
  const lifecycle = docLifecycleOf(state, docId);

  if (gates.isSaving(docId)) return { kind: 'refuse', errorCode: 'ERR_SAVE_IN_PROGRESS' };
  if (gates.isModeSwitching()) return { kind: 'refuse', errorCode: 'ERR_MODE_SWITCHING' };
  if (gates.isDocClosing(docId) || gates.isInstanceClosing(viewInstanceId)) {
    return { kind: 'refuse', errorCode: 'ERR_CLOSE_IN_PROGRESS' };
  }

  /* 还有别的格子：这一格只是"一个视图"，文档记录与草稿都不动。 */
  if (instancesOfDoc(state.viewInstances, docId).length > 1) {
    return { kind: 'close-instance', docId, lifecycle };
  }

  const tab = state.tabs.find((item) => item.docId === docId);
  /*
   * 记录已经不在：没有可关的东西。不要退化成"关掉这个实例"——那会把一个
   * 没有主人的 Host View 留成孤儿（`closeDoc` 对不存在的记录也是 missing）。
   */
  if (tab === undefined) return { kind: 'missing' };

  if (tab.dirty) {
    /* 与 `closeTab` 同一条策略：live 不提供丢弃契约，必须保存；demo 走确认。 */
    if (tab.mode === 'live') return { kind: 'refuse', errorCode: 'ERR_DRAFT_UNSAVED' };
    return { kind: 'confirm-demo-discard', docId, lifecycle };
  }

  return { kind: 'close-document', docId, lifecycle };
}

export interface CloseViewDeps {
  getState(): WorkspaceState;
  gates: CloseViewGates;
  /** demo 的丢弃确认（Provider 传 `window.confirm`；测试可直接给结论）。 */
  confirmDiscard(): boolean;
  /** 关一格：**只有**判定为单格语义时才会被调用。 */
  closeInstance(viewInstanceId: string): Promise<CloseInstanceOutcome>;
  /**
   * 关整份文档。Provider 传 `closeDocumentFlow`：它会在**第一个 await 之前**
   * 立起关闭事务，并在事务内刷新编辑队列。
   */
  closeDocument(docId: string, lifecycle: number): Promise<CloseDocOutcome>;
}

export interface CloseViewOutcome {
  status: CloseStatus | 'dismissed';
  errorCode: string | null;
  /** 这次走的是哪条路：调用方据此选提示文案（"标签已保留" vs "草稿已保留"）。 */
  scope: 'instance' | 'document' | 'none';
}

/**
 * 按判定结果执行关闭：**一次判定、一条路**。
 *
 * 这里刻意不再读第二次状态：判定之后任何"实例变多了/变少了"都不该改写这次
 * 关闭的范围——那正是旧实现把"关一格"变成"关整份"的入口。
 */
export async function closeViewInOrder(
  deps: CloseViewDeps,
  viewInstanceId: string,
): Promise<CloseViewOutcome> {
  const decision = decideCloseView(deps.getState(), deps.gates, viewInstanceId);

  switch (decision.kind) {
    case 'missing':
      return { status: 'missing', errorCode: null, scope: 'none' };

    case 'refuse':
      return { status: 'blocked', errorCode: decision.errorCode, scope: 'none' };

    case 'close-instance': {
      const outcome = await deps.closeInstance(viewInstanceId);
      return { status: outcome.status, errorCode: outcome.errorCode, scope: 'instance' };
    }

    case 'confirm-demo-discard': {
      if (!deps.confirmDiscard()) {
        return { status: 'dismissed', errorCode: null, scope: 'document' };
      }
      const outcome = await deps.closeDocument(decision.docId, decision.lifecycle);
      return { status: outcome.status, errorCode: outcome.errorCode, scope: 'document' };
    }

    case 'close-document': {
      const outcome = await deps.closeDocument(decision.docId, decision.lifecycle);
      return { status: outcome.status, errorCode: outcome.errorCode, scope: 'document' };
    }
  }
}
