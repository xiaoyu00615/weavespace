/**
 * 编辑请求串行队列（S9-B）。
 *
 * 问题：编辑器每次按键都发一次 applyEdit，HTTP 响应顺序不保证；若让「旧响应」覆盖
 * 新输入，或让多个请求并发乱序到达 Core，缓冲就会回退。
 *
 * 规则（与 DATA-002 一致：Core 是权威，UI 不得伪造）：
 * - **同一时刻最多一个在途请求**，因此到达 Core 的顺序 == 用户输入顺序；
 * - 在途期间产生的新输入只保留**最新一份**（中间态无意义，Core 只关心最终缓冲）；
 * - 队列不把服务端返回的内容写回编辑器，因此不存在「回填覆盖用户输入」的路径；
 * - **失败必须能被保存流程看见**：`apply` 一旦抛错（业务拒绝或网络异常），
 *   `flush()` 返回 `ok:false`，调用方不得据此认为草稿已同步（S9B-F01）。
 */

/** `flush()` 的结论：是否「最新草稿已成功落到 Core」。 */
export type EditFlushResult =
  | { ok: true; lastSynced: string }
  | { ok: false; error: unknown; lastSynced: string | null };

export interface EditQueue<Source = never> {
  /** 提交一份新缓冲（同步返回，内部串行发送）。 */
  schedule(text: string, source?: Source): void;
  /** A transaction can accept local input while temporarily prohibiting sends. */
  rememberSource?(source?: Source): void;
  /** Retry without changing provenance unless the caller supplies a fresh source. */
  retry?(text: string, source?: Source): void;
  /** 等待当前及排队的编辑完成，并报告最终是否同步成功。 */
  flush(): Promise<EditFlushResult>;
  /** 是否仍有在途或排队中的编辑。 */
  pending(): boolean;
  /** 最近一次 apply 的错误（成功后清空）。 */
  lastError(): unknown;
  /** 最后一次**成功**同步到 Core 的缓冲；从未成功时为 null。 */
  lastSynced(): string | null;
}

/**
 * `apply` 必须以「抛错」表达失败（业务拒绝 / 网络异常）：
 * 队列无法从返回值判断业务成败，因此要求调用方显式区分。
 */
export function createEditQueue<T, Source = never>(apply: (text: string, source?: Source) => Promise<T>): EditQueue<Source> {
  let inflight = false;
  let next: { text: string; source: Source | undefined } | null = null;
  let latestSource: Source | undefined;
  let lastError: unknown = null;
  let synced: string | null = null;
  let waiters: Array<(result: EditFlushResult) => void> = [];

  const snapshot = (): EditFlushResult =>
    lastError === null && synced !== null
      ? { ok: true, lastSynced: synced }
      : { ok: false, error: lastError, lastSynced: synced };

  const settleWaiters = (): void => {
    const pending = waiters;
    waiters = [];
    const value = snapshot();
    for (const resolve of pending) resolve(value);
  };

  const drain = async (): Promise<void> => {
    if (inflight) return;
    inflight = true;
    try {
      while (next !== null) {
        const { text, source } = next;
        next = null;
        try {
          await apply(text, source);
          // 只有成功才推进「已同步」指针；失败保留旧值，便于调用方发现落后
          synced = text;
          lastError = null;
        } catch (err) {
          // 单个编辑失败不终止队列（后续输入仍需提交），但必须留下失败状态
          lastError = err;
        }
      }
    } finally {
      inflight = false;
      settleWaiters();
    }
  };

  const queue: EditQueue<Source> = {
    schedule(text, source) {
      latestSource = source;
      next = { text, source };
      void drain();
    },
    rememberSource(source) {
      latestSource = source;
    },
    retry(text, source) {
      queue.schedule(text, source ?? latestSource);
    },
    pending(): boolean {
      return inflight || next !== null;
    },
    flush(): Promise<EditFlushResult> {
      if (!queue.pending()) return Promise.resolve(snapshot());
      return new Promise<EditFlushResult>((resolve) => {
        waiters.push(resolve);
      });
    },
    lastError(): unknown {
      return lastError;
    },
    lastSynced(): string | null {
      return synced;
    },
  };

  return queue;
}

/**
 * 确认「当前编辑器缓冲」已经同步到 Core。
 *
 * `flush()` 只保证**排队时**的草稿已处理；若期间又出现新输入，需要再提交一次最新缓冲。
 * 这里做「最多两轮」的收敛：仍不一致就返回失败，由保存流程阻止写盘
 * （绝不能把旧内容写盘后把新草稿标记成已保存）。
 *
 * R4 / D05：**第一次同步就失败**（`lastSynced === null`）时也必须再提交一次。
 *
 * R4 之前这里有一个前置条件：只有"这一轮成功过"或"曾经同步过"才再提交。看起来是
 * 为了避免无意义重试，实际效果却是：队列的第一次 apply 失败之后（典型形态是
 * "Host View 正在被关闭 / 刚刚被归还"，见 R4 的 C 项），`lastSynced` 永远是 null，
 * 于是**保存时永远不再尝试**。用户草稿明明还在编辑器里，点保存只会得到"尚未同步"，
 * 只有再敲一个字符才会产生一条新的排队项——那是让用户替代码绕过缺陷。
 *
 * 重试是有界的（最多两轮），失败也仍然返回 `ok: false`：真正坏的队列还是会被挡住。
 */
export async function flushLatest<Source>(queue: EditQueue<Source>, latest: string, source?: Source): Promise<EditFlushResult> {
  const first = await queue.flush();
  if (first.ok && first.lastSynced === latest) return first;

  if (queue.retry) queue.retry(latest, source);
  else queue.schedule(latest, source);
  const second = await queue.flush();
  if (second.ok && second.lastSynced === latest) return second;
  return {
    ok: false,
    error: second.ok ? new Error('最终缓冲尚未同步到 Core') : second.error,
    lastSynced: queue.lastSynced(),
  };
}
