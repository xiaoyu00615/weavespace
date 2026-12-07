/**
 * 关闭一份文档的**事务编排**（UI-F03-B3-R2 / B 项；R3 补齐队列结论）。
 *
 * 这段逻辑原来写在 `DocumentActionsContext.closeTab` 里，因此无法被 `node:test`
 * 驱动（`.tsx` 没有 JSX 变换）。而它恰好是最容易写错的部分：
 *
 * 1. 事务必须在**第一个 await 之前**立起来。R1 是"进到 closeDoc 才立"，而这里
 *    还要先刷新编辑队列——那段窗口足以让新的绑定/编辑挤进来；
 * 2. 编辑队列还在途时不能宣告关闭成功；
 * 3. Host 拒绝 / 网络失败 / 队列失败都必须解除事务锁，并且**保留真实状态**；
 * 4. 只有 `closed` / `missing` 才允许清理本地编辑队列（否则草稿会跟着队列一起没）。
 *
 * R3 补的是第 2 条的**真实判据**：`EditQueue.flush()` 返回的是
 * `EditFlushResult`（`ok: false` 表示"最新草稿没有落到 Core"），不是 void。
 * R2 在 Provider 里写成 `queue.flush().then(() => undefined)`，把结论吞掉了：
 * 队列明明失败，关闭照样进行，用户看到"关掉了"而 Core 里是旧内容。
 *
 * 现在用 `flushLatest(queue, draft)`：它先刷一次，再核对 `lastSynced` 是否等于
 * **当前草稿**，不一致就再提交一次最新缓冲；两轮仍不一致就是失败。判据只认
 * 队列的返回值，不依赖它是否抛错。
 *
 * 所以它是一个纯函数：依赖全部注入，结论原样返回，不在这里编 UI 文案。
 */
import type { EditQueue, EditFlushResult } from '../client/edit-queue.ts';
import { flushLatest } from '../client/edit-queue.ts';
import type { CloseTransaction, DocArbiter } from './doc-arbiter.ts';
import type { CloseDocOutcome } from './view-instance-actions.ts';

export interface CloseDocumentDeps<Source = never> {
  arbiter: DocArbiter;
  /** 文档记录是否还在（读真实状态）。 */
  hasTab(docId: string): boolean;
  /** 事务里要带的编辑代次：期间被改过就中止。 */
  editEpochOf(docId: string): number;
  /** 该文档的编辑队列（可能没有）。必须是**真实**队列，不能是包装过的空壳。 */
  queueOf(docId: string): EditQueue<Source> | null;
  /** 当前草稿（`tab.buffer`）：用来核对队列同步的到底是不是用户最后看到的那份。 */
  draftOf(docId: string): string;
  closeDoc(docId: string, options: { transaction: CloseTransaction }): Promise<CloseDocOutcome>;
  /** 只有关闭真的成功时才调用：清理队列、忘记打开器状态、合并写入门禁。 */
  onClosed(docId: string): void;
}

/**
 * 编辑队列的结论是否足以支撑"关闭"。
 *
 * 三种失败都必须挡住关闭：
 * - `flush()` 抛错（网络异常 / 业务拒绝被包装成异常）；
 * - `ok: false`（队列记录了 `lastError`）；
 * - `lastSynced !== 当前草稿`（队列成功同步的是旧内容，用户最后那次输入还在本地）。
 *
 * 最后一条要看**两处**：`flushLatest` 会核对它拿到的目标草稿，而刷新期间用户可能
 * 又敲了字——那批输入还没有机会进队列。所以在 flush 之后再读一次草稿。
 */
export type EditSyncVerdict =
  | { ok: true; lastSynced: string }
  | { ok: false; errorCode: 'ERR_EDIT_QUEUE_PENDING' | 'ERR_EDIT_UNSYNCED' };

export async function settleEditsBeforeClose<Source>(
  queue: EditQueue<Source> | null,
  draftOf: () => string,
): Promise<EditSyncVerdict> {
  const draft = draftOf();
  if (queue === null) return { ok: true, lastSynced: draft };

  let result: EditFlushResult;
  try {
    /*
     * `flushLatest` 是保存流程用的同一把尺子：先 `flush()`，再核对 `lastSynced`
     * 与目标草稿；不一致时把最新缓冲再提交一次（最多两轮）。因此它既能发现
     * `ok: false`，也能发现"队列成功同步的是旧内容"。
     */
    result = await flushLatest(queue, draft);
  } catch {
    return { ok: false, errorCode: 'ERR_EDIT_QUEUE_PENDING' };
  }
  if (!result.ok) return { ok: false, errorCode: 'ERR_EDIT_QUEUE_PENDING' };

  /*
   * 刷新期间又被编辑：那一批输入在队列里没有对应条目（`editDoc` 刚派发过）。
   * 此时"已同步"指的是旧内容——关掉文档就等于把最后这次输入扔掉。
   */
  const draftNow = draftOf();
  if (draftNow !== result.lastSynced) return { ok: false, errorCode: 'ERR_EDIT_UNSYNCED' };
  return { ok: true, lastSynced: result.lastSynced };
}

/**
 * 关闭整份文档。
 *
 * 返回的 `status` 与 `closeDoc` 一致，额外几种 `blocked`：
 * - `ERR_SAVE_IN_PROGRESS`：保存还没结束，此时关闭会把正在写盘的内容与"已关闭"混在一起；
 * - `ERR_MODE_SWITCHING`：模式切换租约持有中（R3 / C 项）；
 * - `ERR_EDIT_QUEUE_PENDING`：编辑还没同步到 Core（`ok:false` 或抛错）；
 * - `ERR_EDIT_UNSYNCED`：队列同步成功，但同步的不是当前草稿。
 */
export async function closeDocumentInTransaction<Source>(
  deps: CloseDocumentDeps<Source>,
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
     * 编辑队列必须先**确认同步成功**：队列里是一次"已经接受但还没到 Core"的输入，
     * 关掉文档等于把它丢掉。失败（含 `ok:false` 与内容不一致）就中止——草稿、标签、
     * 队列全部原样保留。
     */
    const queue = deps.queueOf(docId);
    if (queue !== null) {
      const settled = await settleEditsBeforeClose(queue, () => deps.draftOf(docId));
      if (!settled.ok) {
        return { status: 'blocked', closed: 0, errorCode: settled.errorCode };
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
