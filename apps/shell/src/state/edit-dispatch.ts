/**
 * 编辑请求的**发送前仲裁**（UI-F03-B4-R2 / B 项）：纯 TS，不依赖 React / DOM。
 *
 * 为什么需要它：`resolveViewId()` 只是一次"此刻哪个 View 可用"的查询，而它和
 * 真正发出 `/api/edit` 之间隔着一次 `await`（`ensureHostView` 补绑时甚至隔着一次
 * 网络往返）。这段时间里，那个 View 完全可能已经开始被关闭：
 *
 * ```
 * 取到 view-1 ──await──▶ 关闭事务立起（view-1 正在被释放）──▶ applyEdit(view-1) → 403
 * ```
 *
 * 结果是队列把 `lastSynced` 留在旧值，保存被挡住，用户看到"我什么都没做错，
 * 怎么就是同步不上去"。只靠"选择时检查一次"永远补不上这个窗口，所以在**请求真的
 * 发出之前**再复核一次，并且不可用时改选**同一会话的另一个**可用 View。
 *
 * 三条纪律：
 *
 * 1. **失败要真**。Host 拒绝与传输异常都原样抛出（带真实 `errorCode`），不重试、
 *    不降级成"当成成功"。重试只用于"这个 View 不能用了，换一个"。
 * 2. **有界**。改选最多一轮（默认 2 次尝试），绝不在关闭/绑定之间打转。
 * 3. **不抢别人的 View**。发出前领使用租约（`arbiter.beginViewUse`），关闭方
 *    在释放同一个 View 之前会等它结束——而不是把请求底下的 View 抽走。
 */
import type { ClientMode } from './types.ts';
import type { ViewUseLease } from './doc-arbiter.ts';

/** 发送期间用到的、属于**这一条**文档记录的身份。 */
export interface EditDispatchTarget {
  docId: string;
  projectId: string | null;
  sessionId: string | null;
  mode: ClientMode;
  baseVersion: string | null;
  revision: number;
}

export interface EditDispatchDeps {
  docId: string;
  /** 队列建立时固定的身份：它们不随 state 漂移。 */
  sessionId: string;
  projectId: string | null;
  /** 队列建立时的文档生命周期（0 = 未知，跳过该判据）。 */
  lifecycle: number;
  /** 读当前文档记录（不存在 = null）。 */
  tab(): EditDispatchTarget | null;
  /** 读当前文档生命周期（记录不存在时返回 0）。 */
  lifecycleNow(): number;
  /** 文档级可用 Host View（含"pending 时补绑"），拿不到就 null。 */
  resolveViewId(): Promise<string | null>;
  /** 这个 viewId 此刻是否仍然可用（未被关闭 / 未退役 / 仍属于这份文档）。 */
  isViewUsable(hostViewId: string): boolean;
  /** 使用租约：关闭方据此等待这次请求结束。 */
  beginViewUse(hostViewId: string | null): ViewUseLease | null;
  endViewUse(lease: ViewUseLease | null): void;
  applyEdit(
    sessionId: string,
    buffer: string,
    expectedVersion: string | null,
    viewId: string | null,
  ): Promise<{ status: string; errorCode?: string | null; document?: { revision: number; documentState: string } | null }>;
  /** 最多尝试几次"选 View"（默认 2：原选择 + 一次改选）。 */
  maxAttempts?: number;
}

export interface EditDispatchResult {
  /** 这次请求实际使用的 View（demo / 无 viewId 时为 null）。 */
  viewId: string | null;
  /** Core 返回的 revision（没有文档快照时为 null）。 */
  revision: number | null;
  documentState: string | null;
}

const failure = (message: string, errorCode: string): Error =>
  Object.assign(new Error(message), { errorCode });

/**
 * 把一份缓冲送到 Core，并在发送前完成身份与可用性复核。
 *
 * 抛出即"没有同步成功"：调用方（编辑队列）据此记录真实失败，保存流程据此阻止写盘。
 */
export async function dispatchEdit(deps: EditDispatchDeps, text: string): Promise<EditDispatchResult> {
  const attempts = Math.max(1, deps.maxAttempts ?? 2);

  const assertOwnership = (): EditDispatchTarget => {
    const current = deps.tab();
    if (current === null) throw failure('文档记录已经不存在', 'ERR_OWNER_CHANGED');
    if (current.sessionId !== deps.sessionId) throw failure('会话已经更换', 'ERR_OWNER_CHANGED');
    if (current.projectId !== deps.projectId) throw failure('文档已经换了项目', 'ERR_OWNER_CHANGED');
    /*
     * 生命周期复核（R4 的同一把尺子）：关闭 → 重开会产生**另一条**记录，
     * 旧队列里排着的输入不得借新记录的会话发出去。
     */
    if (deps.lifecycle !== 0 && deps.lifecycleNow() !== deps.lifecycle) {
      throw failure('文档记录已经更换', 'ERR_OWNER_CHANGED');
    }
    return current;
  };

  let lastSelection: string | null = null;
  let changedUnderneath = false;

  for (let attempt = 0; attempt < attempts; attempt += 1) {
    assertOwnership();
    /*
     * 选一个可用 View。它可能触发一次补绑（pending → 新 Host View），因此
     * 下面的复核是**必须**的：补绑本身也要一点时间。
     */
    const chosen = await deps.resolveViewId();
    const current = assertOwnership();

    if (current.mode === 'live' && chosen === null) {
      throw failure('该文档当前没有可用的 Host View', 'ERR_VIEW_NOT_BOUND');
    }

    const lease = deps.beginViewUse(chosen);
    try {
      /*
       * **唯一**的复核点，也是唯一有意义的那一个：从选完到发出去之间隔着
       * `resolveViewId` 的 await（补绑时还隔着一次网络往返），那个 View 可能
       * 已经开始被关闭。这里到 `applyEdit` 之间只有同步代码，中间不会再有人把
       * 事务立起来——所以复核必须放在这里，而不是"选完先看一眼、发之前不再看"。
       */
      assertOwnership();
      if (chosen !== null && !deps.isViewUsable(chosen)) {
        changedUnderneath = true;
        lastSelection = chosen;
        continue;
      }
      const outcome = await deps.applyEdit(
        deps.sessionId,
        text,
        current.baseVersion ?? null,
        chosen,
      );
      if (outcome.status !== 'APPLIED') {
        /*
         * Host 的拒绝就是结论（R2 / B）：不重试、不吞掉。
         * 403 之类的拒绝意味着"这个 View 不行"，但对用户而言仍是**真实失败**，
         * 队列必须把它记成失败，保存才不会把旧内容写盘。
         */
        throw failure(
          `applyEdit 被拒绝: ${outcome.errorCode ?? 'unknown'}`,
          outcome.errorCode ?? 'ERR_EDIT_REJECTED',
        );
      }
      return {
        viewId: chosen,
        revision: outcome.document?.revision ?? null,
        documentState: outcome.document?.documentState ?? null,
      };
    } finally {
      deps.endViewUse(lease);
    }
  }

  throw failure(
    lastSelection === null
      ? '没有可用的 Host View'
      : `可用的 Host View 在发送前被关闭（${lastSelection}）`,
    changedUnderneath ? 'ERR_VIEW_RELEASED' : 'ERR_VIEW_NOT_BOUND',
  );
}
