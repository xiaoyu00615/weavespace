/**
 * 关闭一份文档的**事务编排**（UI-F03-B3-R2 / B 项）。
 *
 * 这段逻辑原来写在 `DocumentActionsContext.closeTab` 里，因此无法被 `node:test`
 * 驱动（`.tsx` 没有 JSX 变换）。而它恰好是最容易写错的部分：
 *
 * 1. 事务必须在**第一个 await 之前**立起来。R1 是"进到 closeDoc 才立"，而这里
 *    还要先刷新编辑队列——那段窗口足以让新的绑定/编辑挤进来；
 * 2. 编辑队列还在途时不能宣告关闭成功；
 * 3. Host 拒绝 / 网络失败 / 队列失败都必须解除事务锁，并且**保留真实状态**；
 * 4. 只有 `closed` 才允许清理本地编辑队列（否则草稿会跟着队列一起没）。
 *
 * 所以它是一个纯函数：依赖全部注入，结论原样返回，不在这里编 UI 文案。
 */
import type { CloseTransaction, DocArbiter } from './doc-arbiter.ts';
import type { CloseDocOutcome } from './view-instance-actions.ts';

export interface CloseDocumentDeps {
  arbiter: DocArbiter;
  /** 文档记录是否还在（读真实状态）。 */
  hasTab(docId: string): boolean;
  /** 事务里要带的编辑代次：期间被改过就中止。 */
  editEpochOf(docId: string): number;
  /** 该文档的编辑队列（可能没有）。 */
  queueOf(docId: string): { flush(): Promise<void> } | null;
  closeDoc(docId: string, options: { transaction: CloseTransaction }): Promise<CloseDocOutcome>;
  /** 只有关闭真的成功时才调用：清理队列、忘记打开器状态、合并写入门禁。 */
  onClosed(docId: string): void;
}

/**
 * 关闭整份文档。
 *
 * 返回的 `status` 与 `closeDoc` 一致，额外两种：
 * - `blocked` + `ERR_SAVE_IN_PROGRESS`：保存还没结束，此时关闭会把正在写盘的
 *   内容与"已关闭"混在一起（B 项第 3 条）；
 * - `blocked` + `ERR_EDIT_QUEUE_PENDING`：编辑还没同步到 Core，关掉就丢了。
 */
export async function closeDocumentInTransaction(
  deps: CloseDocumentDeps,
  docId: string,
): Promise<CloseDocOutcome> {
  if (!deps.hasTab(docId)) return { status: 'missing', closed: 0, errorCode: null };

  /*
   * 保存中不关闭：同步锁（仲裁器）而不是 `tab.saving`——后者要等一次渲染，
   * 双击恰好落在这一拍里就是"保存与关闭同时进行"。
   */
  if (deps.arbiter.isSaving(docId)) {
    return { status: 'blocked', closed: 0, errorCode: 'ERR_SAVE_IN_PROGRESS' };
  }

  /* 事务在这里同步立起，之后的每个 await 期间入口层都看得到"正在关闭"。 */
  const begun = deps.arbiter.beginClose(docId, 'doc', { editEpoch: deps.editEpochOf(docId) });
  if (!begun.ok) return { status: 'blocked', closed: 0, errorCode: begun.errorCode };

  try {
    /*
     * 编辑队列必须先刷完：队列里是一次"已经接受但还没到 Core"的输入，
     * 关掉文档等于把它丢掉。刷新失败就中止——草稿与标签都留下。
     */
    const queue = deps.queueOf(docId);
    if (queue) {
      try {
        await queue.flush();
      } catch {
        return { status: 'blocked', closed: 0, errorCode: 'ERR_EDIT_QUEUE_PENDING' };
      }
    }

    const outcome = await deps.closeDoc(docId, { transaction: begun.tx });
    if (outcome.status === 'closed' || outcome.status === 'missing') {
      deps.onClosed(docId);
    }
    return outcome;
  } finally {
    /* 任何出口都解事务锁：否则这份文档永远"正在关闭"，连编辑都被挡住。 */
    deps.arbiter.end(begun.tx);
  }
}
