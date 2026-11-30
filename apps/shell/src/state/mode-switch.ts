/**
 * 模式切换的**事务编排**（UI-F03-B3-R3 / C 项）。纯 TS，不依赖 React / DOM。
 *
 * 切模式实际上是"拆掉整个工作区再建一个新的"：每个格子都要把 Host View 还回去，
 * 每一次 `closeDocument` 都是一个 await。R2 把这段写成一条裸循环，留下四个缺口：
 *
 * 1. **没有租约**：窗口期内新发起的打开/保存/关闭照样进入，和"正在被拆除的旧工作区"
 *    抢同一份状态；
 * 2. **把队列与草稿一起清掉**：`queues.current.clear()` + `SET_MODE` 会让这段窗口里
 *    被接受的输入彻底消失；
 * 3. **Host 拒绝关闭时仍然继续**：拒绝通常意味着"最后一个视图还有未保存内容"，
 *    此时继续切换等于把草稿丢掉；
 * 4. **失败与异常没有统一下场**：有的写待清理项，有的直接往下走。
 *
 * 现在的契约：
 *
 * | 情况 | 结论 | 状态 |
 * |---|---|---|
 * | 前置条件不满足（保存中/关闭中/队列未同步/有脏草稿） | `blocked` | 完全不动 |
 * | 期间有编辑被接受 | `aborted` + `ERR_EDITED_DURING_SWITCH` | 已关的格子摘成 pending，草稿与队列保留 |
 * | Host 拒绝关闭 | `aborted` + 该错误码 | 同上（被拒的那格仍然有效） |
 * | 网络异常 | `aborted` + `ERR_STORAGE_IO` | 同上 |
 * | 全部归还成功 | `switched` | 调用方提交 `SET_MODE` |
 *
 * 中止**不是**失败：文档、草稿、队列都还在，用户可以继续写、继续保存；已经归还的
 * Host View 对应的实例被摘成 pending，下一次编辑/保存会通过 `ensureHostView` 重新绑定。
 *
 * R4 / B 补的是中止**收尾的顺序**：R3 在租约仍然有效时就重排脏草稿，而重绑会撞上
 * `ERR_MODE_SWITCHING`，草稿于是永远停在本地。现在固定为
 * 回滚实例绑定 → 解除租约 → 重排脏草稿（并等首次同步的结论），
 * 于是"用户什么都不用再做"这件事才是真的。
 */
import { hasUnsavedDrafts } from './doc-identity.ts';
import type { DocArbiter, ModeLease } from './doc-arbiter.ts';
import type { WorkspaceAction, WorkspaceState } from './types.ts';

export interface ModeSwitchDeps {
  arbiter: DocArbiter;
  getState(): WorkspaceState;
  dispatch(action: WorkspaceAction): void;
  /** 归还一个 Host View（live 客户端）。只做这一件事，便于故障注入。 */
  closeView(
    sessionId: string,
    viewId: string,
  ): Promise<{ status: string; errorCode?: string | null }>;
  /**
   * 切换被中止后把**脏草稿**重新排进编辑队列。
   *
   * 中止期间 `editDoc` 只更新缓冲、不排队列（避免在拆除窗口里新建 View），
   * 所以收尾时必须补这一步，否则"已经接受的输入"就永远停在本地。
   *
   * R4 / B：调用点必须**晚于**租约解除。排队列会去打 `ensureHostView`，而绑定入口
   * 在租约仍然有效时会明确拒绝（`ERR_MODE_SWITCHING`）——那样这次恢复同步会把
   * 一次"本来能成功"的重绑记成失败，草稿于是永远停在本地。允许返回 Promise，
   * 便于调用方把首次同步的结论一起等出来。
   */
  rescheduleDrafts?(docIds: readonly string[]): void | Promise<void>;
  /**
   * 租约到手后的第一件事（同步）：作废在途加载。
   *
   * 放在这里而不是调用方开头，是因为"被前置检查挡住"时**不应该**作废任何在途加载
   * （用户只是点了一下切模式，什么都没发生）。
   */
  onLease?(): void;
  /** 全部归还成功后才调用：由 Provider 提交 `SET_MODE` 并重新加载工作区。 */
  commit(): Promise<void>;
}

export type ModeSwitchStatus = 'switched' | 'blocked' | 'aborted';

export interface ModeSwitchOutcome {
  status: ModeSwitchStatus;
  errorCode: string | null;
  /** 本次成功归还的 Host View 数量（中止时说明回滚的规模）。 */
  released: number;
  /** 给用户的一句话（Provider 直接展示）。 */
  notice: string | null;
}

function blocked(errorCode: string, notice: string): ModeSwitchOutcome {
  return { status: 'blocked', errorCode, released: 0, notice };
}

export async function switchModeInTransaction(
  deps: ModeSwitchDeps,
  target: 'live' | 'demo',
): Promise<ModeSwitchOutcome> {
  const state = deps.getState();
  if (state.mode === target) return { status: 'switched', errorCode: null, released: 0, notice: null };

  /*
   * 前置检查（C3）：全部在**同步段**完成，任何一条不满足就一个请求都不发。
   * 这里不"顺手先把队列刷一下"——那会在用户点了切换之后又产生新的 Host View。
   */
  if (hasUnsavedDrafts(state.tabs)) {
    return blocked('ERR_UNSAVED_DRAFTS', '有未保存修改，已阻止切换模式（请先保存）');
  }
  if (deps.arbiter.isModeSwitching()) {
    return blocked('ERR_MODE_SWITCH_IN_PROGRESS', '正在切换工作区模式，请稍候');
  }
  if (state.tabs.some((tab) => deps.arbiter.isSaving(tab.docId))) {
    return blocked('ERR_SAVE_IN_PROGRESS', '正在保存，请稍候再切换模式');
  }
  if (state.tabs.some((tab) => deps.arbiter.transactionOf(tab.docId) !== null)) {
    return blocked('ERR_CLOSE_IN_PROGRESS', '正在关闭文档，请稍候再切换模式');
  }

  /* 目标快照：只还**现在**存在的这些 View，中途新增的要被租约挡住。 */
  const targets = Object.values(state.viewInstances)
    .map((instance) => {
      const owner = state.tabs.find((tab) => tab.docId === instance.docId);
      return {
        viewInstanceId: instance.viewInstanceId,
        docId: instance.docId,
        hostViewId: instance.hostViewId,
        sessionId: owner?.sessionId ?? null,
        mode: owner?.mode ?? null,
      };
    })
    .filter(
      (item): item is { viewInstanceId: string; docId: string; hostViewId: string; sessionId: string; mode: 'live' | 'demo' } =>
        typeof item.hostViewId === 'string' &&
        item.hostViewId !== '' &&
        typeof item.sessionId === 'string' &&
        item.sessionId !== '' &&
        item.mode === 'live',
    );

  /* 租约必须早于第一个 await（C1），并在同一拍推进模式代次。 */
  const begun = deps.arbiter.beginModeSwitch();
  if (!begun.ok) {
    return blocked(begun.errorCode, '正在切换工作区模式，请稍候');
  }
  const lease: ModeLease = begun.lease;
  /* 用户一旦要求切换，所有在途加载立即失效（S11-C-R2）。 */
  deps.onLease?.();

  /** 本轮真正归还掉的 View：中止时要把对应实例摘成 pending。 */
  const released: Array<{ viewInstanceId: string; docId: string; hostViewId: string }> = [];

  const abort = async (errorCode: string, notice: string): Promise<ModeSwitchOutcome> => {
    deps.arbiter.abortModeSwitch(lease, errorCode);
    /*
     * 回滚已经归还的视图：Host 侧确认它们没了，实例就不能再指向它们。
     * 只摘绑定，不删实例、不删文档记录——草稿还在用户眼前。
     */
    for (const item of released) {
      deps.dispatch({
        type: 'UNBIND_VIEW_INSTANCE',
        viewInstanceId: item.viewInstanceId,
        expectedHostViewId: item.hostViewId,
      });
    }
    /*
     * **先**解除租约，**再**恢复草稿同步（R4 / B）。
     *
     * R3 的顺序是"重排 → 返回 → finally 里解租约"。而重排会立刻排队列，队列去
     * `ensureHostView` 补绑，绑定入口看到租约仍在 → 明确拒绝 `ERR_MODE_SWITCHING`。
     * 用户什么都没做错，输入却永远停在本地（`lastSynced` 为 null）。
     *
     * 解除是幂等的：`finally` 仍会再调一次，两个出口都安全。
     */
    deps.arbiter.endModeSwitch(lease);
    /* 已经接受的输入必须继续被同步（中止期间没有排进队列）。 */
    const dirty = deps
      .getState()
      .tabs.filter((tab) => tab.dirty && tab.mode === 'live' && tab.sessionId)
      .map((tab) => tab.docId);
    if (dirty.length > 0) await deps.rescheduleDrafts?.(dirty);
    return { status: 'aborted', errorCode, released: released.length, notice };
  };

  try {
    for (const item of targets) {
      /*
       * 每关一个之前再看一眼：草稿优先。用户在等待 Host 响应的这几十毫秒里敲了字，
       * 那这次切换必须停手——继续下去就是"已经接受的输入被清空"。
       */
      if (lease.interruptedByEdit) {
        return await abort('ERR_EDITED_DURING_SWITCH', '检测到新的输入，已取消切换模式（草稿已保留）');
      }
      if (lease.abortReason !== null) {
        return await abort(lease.abortReason, '切换模式已中止（草稿已保留）');
      }
      let outcome: { status: string; errorCode?: string | null };
      try {
        outcome = await deps.closeView(item.sessionId, item.hostViewId);
      } catch {
        return await abort('ERR_STORAGE_IO', '归还文档视图时网络中断，已取消切换（草稿已保留）');
      }
      if (outcome.status !== 'APPLIED') {
        /*
         * Host 拒绝（最后一个视图还有未保存内容 / 权限变化）：**不能**继续切换。
         * R2 在这里记一条待清理项然后照常清空草稿——那正是 C6 要修的行为。
         */
        return await abort(
          outcome.errorCode ?? 'ERR_PERMISSION_DENIED',
          'Host 拒绝释放文档视图，已取消切换（草稿已保留）',
        );
      }
      released.push(item);
    }

    if (lease.interruptedByEdit) {
      return await abort('ERR_EDITED_DURING_SWITCH', '检测到新的输入，已取消切换模式（草稿已保留）');
    }

    await deps.commit();
    return { status: 'switched', errorCode: null, released: released.length, notice: null };
  } finally {
    /* 任何出口都释放租约，否则以后再也切不了模式（也保存不了）。 */
    deps.arbiter.endModeSwitch(lease);
  }
}
