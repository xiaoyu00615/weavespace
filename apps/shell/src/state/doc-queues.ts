/**
 * 文档编辑队列的**归属登记**（UI-F03-B3-R4 / A 项）：纯 TS，不依赖 React / DOM。
 *
 * 队列本身（`client/edit-queue.ts`）只负责"把最新缓冲串行送到 Core"。它不知道
 * 自己在为**哪一条文档记录**工作——而"关闭之后再打开同一个文件"恰好会产生一条
 * 同名但全新的记录（新 sessionId、新草稿、可能还是同一个 `docId`）。
 *
 * R3 的清理判据是"关闭成功时，当前 `docLifecycle` 是否等于事务开始时的值"。
 * 它一定是假的：关闭成功意味着记录已被删除，`docLifecycle[docId]` 那时**不存在**，
 * `?? 0` 得到 0，与事务开始时的序号（≥1）永不相等。于是原队列永远不被清理，
 * 而 `queueFor` 又无条件复用它——用户在重新打开的文件里敲的第一个字符，会被
 * 排进一条**属于上一份文档**的队列：它带着旧 sessionId、旧生命周期，要么被 Core
 * 拒绝，要么（更糟）写进一个还活着的旧会话。
 *
 * 所以这里做三件事，都用同一条判据：
 *
 * 1. `ensure(docId, lifecycle, create)`：队列**按生命周期**登记。生命周期换了就是
 *    另一条记录，必须换一条新队列——旧队列里排着的输入不属于这份文档。
 * 2. `settleClosedDocument(...)`：关闭真的完成时，只清理**属于被关掉的那个生命周期**
 *    的队列；迟到到达的清理不会碰到新记录的队列；已经重开的文档也不该被
 *    `forget` 掉编辑代次（那会让在途读取重新变成"期间没有编辑"）。
 * 3. `syncDraftForSave(...)`（R4.1）：保存前的同步门禁。**脏文档必须有队列**，
 *    没有就按当前生命周期新建一条，并把完整缓冲真的发到 Core。R4 在 `saveTab` 里
 *    对"没有队列"直接回了一个 `ok:true` 的假结论——而关闭事务期间 `editDoc`
 *    只更新缓冲不排队列，关闭中止之后就没有人补建，于是那次保存会把 Core 里的
 *    **旧内容**当成新草稿写盘，还把标签标成干净。
 */
import { flushLatest, type EditFlushResult, type EditQueue } from '../client/edit-queue.ts';

/** 一条被登记的队列，以及它所属的文档记录代次。 */
export interface QueueEntry<Source = never> {
  readonly lifecycle: number;
  readonly queue: EditQueue<Source>;
}

export interface DocumentQueues<Source = never> {
  /**
   * 取（必要时创建）**属于这个生命周期**的队列。
   *
   * 已登记的是上一代就整条换掉：复用等于让旧会话的输入混进新记录。
   */
  ensure(docId: string, lifecycle: number, create: () => EditQueue<Source>): EditQueue<Source>;
  /** 这份文档此刻登记的队列（不关心它属于哪一代；保存/刷新要用它把草稿推上去）。 */
  get(docId: string): EditQueue<Source> | null;
  /** 连生命周期一起读（诊断与断言用）。 */
  entryOf(docId: string): QueueEntry<Source> | null;
  /**
   * 只在条目**仍属于** `lifecycle` 时删除。
   *
   * 返回是否真的删掉了——调用方据此区分"清理了自己那一代"与"什么都没做"。
   */
  dropIfLifecycle(docId: string, lifecycle: number): boolean;
  /** 无条件删除：仅当调用方已经确认这条队列不再代表任何草稿（如磁盘重载覆盖缓冲）。 */
  drop(docId: string): void;
  /** 换工作区：全部丢弃。 */
  clear(): void;
  /** 已登记条数（测试与诊断用）。 */
  size(): number;
}

export function createDocumentQueues<Source = never>(): DocumentQueues<Source> {
  const entries = new Map<string, QueueEntry<Source>>();
  return {
    ensure(docId, lifecycle, create) {
      const existing = entries.get(docId);
      if (existing !== undefined && existing.lifecycle === lifecycle) return existing.queue;
      const queue = create();
      entries.set(docId, { lifecycle, queue });
      return queue;
    },

    get(docId) {
      return entries.get(docId)?.queue ?? null;
    },

    entryOf(docId) {
      return entries.get(docId) ?? null;
    },

    dropIfLifecycle(docId, lifecycle) {
      const existing = entries.get(docId);
      if (existing === undefined || existing.lifecycle !== lifecycle) return false;
      entries.delete(docId);
      return true;
    },

    drop(docId) {
      entries.delete(docId);
    },

    clear() {
      entries.clear();
    },

    size() {
      return entries.size;
    },
  };
}

/** 关闭清理的结论（如实报告这两件事各自有没有发生）。 */
export interface CloseSettlement {
  /** 被关掉那一代的队列是否真的被清理。 */
  readonly queueDropped: boolean;
  /** 是否允许归还打开器的编辑代次。 */
  readonly forgotten: boolean;
}

export interface CloseSettlementInput<Source = never> {
  queues: DocumentQueues<Source>;
  docId: string;
  /** 关闭事务**开始前**这条记录的生命周期（没有记录时传 0）。 */
  lifecycleAtStart: number;
  /**
   * 此刻状态里这条记录的生命周期；`undefined` = 记录已经不在。
   *
   * 关闭成功时它必然是 `undefined`（记录已删）；关闭期间被别的入口重开时会是
   * 一个**新**号——那正是"迟到清理不得动新记录"的判据。
   */
  lifecycleNow(): number | undefined;
  /** 归还打开器的编辑代次（`DocumentOpener.forget`）。 */
  forget(): void;
}

/**
 * 关闭完成（或发现记录已经不在）时的本地收尾。
 *
 * 两条判据都只看**被关掉的那一代**，不看"现在还在不在"：
 * - 队列：条目仍属于 `lifecycleAtStart` 才删。新记录若已经建了自己的队列，
 *   条目号是新的，这里一个字节都不动。
 * - 编辑代次：只在"记录确实没了"或"还是同一条记录"时归还。已经重开时归还，
 *   会让新记录上在途的磁盘读取失去"期间被编辑过"的证据。
 */
export function settleClosedDocument<Source>(input: CloseSettlementInput<Source>): CloseSettlement {
  const queueDropped = input.queues.dropIfLifecycle(input.docId, input.lifecycleAtStart);
  const current = input.lifecycleNow();
  const forgotten = current === undefined || current === input.lifecycleAtStart;
  if (forgotten) input.forget();
  return { queueDropped, forgotten };
}

/* ------------------------------------------------------------------ */
/* 保存前的同步门禁（R4.1）                                            */
/* ------------------------------------------------------------------ */

export interface SaveAdmissionInput<Source = never> {
  queues: DocumentQueues<Source>;
  docId: string;
  /** 保存发起时这条记录的生命周期（新队列必须登记在它名下）。 */
  lifecycle: number;
  /** 标签此刻是否还有**没有同步到 Core** 的编辑。 */
  dirty: boolean;
  /** 编辑器当前的完整缓冲（保存要写的就是它）。 */
  buffer: string;
  /** 建立一条属于 `lifecycle` 的新队列（生产传 Provider 的队列工厂）。 */
  create(): EditQueue<Source>;
  /** Explicit Save may retry in its own validated instance. */
  source?: Source;
}

export interface SaveAdmission<Source = never> {
  /** 真正来自 `EditQueue` 的同步结论——保存流程只认它。 */
  readonly result: EditFlushResult;
  /** 这次保存使用的队列；`null` = 干净标签且从未建过队列。 */
  readonly queue: EditQueue<Source> | null;
  /** 是否在**这次保存里**新建了队列（D08 的证据点）。 */
  readonly created: boolean;
}

/**
 * 保存前的同步门禁：把"当前草稿"真的送到 Core，并如实报告结论。
 *
 * 三条判据：
 *
 * 1. **已有队列** → `flushLatest`（它自己会核对 `lastSynced === buffer`）；
 * 2. **没有队列但标签脏** → 按当前生命周期**新建**一条队列，再把完整缓冲发上去。
 *    这条路径就是 R4 漏掉的：关闭事务期间 `editDoc` 只更新缓冲不排队列，关闭中止
 *    之后没有队列也存在，保存不能用"没有队列"推出"已经同步"；
 * 3. **没有队列且标签干净** → 缓冲就是 Core 返回的那一份，没有未同步的编辑。
 *    这是**事实**，不是伪造：`dirty` 为真时永远走不到这一支。
 *
 * 失败（抛错 / `ok:false` / `lastSynced` 与草稿不一致）原样返回，由 `runSaveFlow`
 * 挡住 `saveDocument`——这里不编提示文案、也不判断能否保存。
 */
export async function syncDraftForSave<Source>(input: SaveAdmissionInput<Source>): Promise<SaveAdmission<Source>> {
  const entry = input.queues.entryOf(input.docId);
  const existing = entry?.lifecycle === input.lifecycle ? entry.queue : null;
  if (existing !== null) {
    return { result: await flushLatest(existing, input.buffer, input.source), queue: existing, created: false };
  }
  if (!input.dirty) {
    return { result: { ok: true, lastSynced: input.buffer }, queue: null, created: false };
  }
  const queue = input.queues.ensure(input.docId, input.lifecycle, input.create);
  return { result: await flushLatest(queue, input.buffer, input.source), queue, created: true };
}
