/**
 * 视图实例的生命周期动作（UI-F03-B3 / R1）：**纯 TS**，不依赖 React / DOM。
 *
 * 为什么单独成模块：`DocumentActionsContext` 是 `.tsx`，`node:test` 无法直接 import
 * （没有 JSX 变换）。而"关闭一格不能误伤另一格""最后一个脏视图必须服从 Host 拒绝"
 * "迟到的响应不能绑到已经重开的文档上"这些恰恰是**最容易写错、也最必须被确定性
 * 测试钉住**的时序逻辑。于是把它们放在这里，Context 只负责转发。
 *
 * R1 补齐的四件事：
 *
 * 1. **绑定必须真的发生**。B3 允许"第二格有了实例但没有 Host View"（pending）却
 *    没有任何路径把它补上——Live 下那就是假成功：界面显示着两份，Host 只有一份。
 *    现在 `openInGroup` 负责补绑定，并且同一 (文档, 组) 的并发只发一次请求。
 * 2. **归属必须核对**。响应的 `sessionId` 与发起时不一致、文档已被关闭重开、
 *    工作区或模式已经换掉——任何一种都不许写进状态；响应建出来的 View 按**它自己**
 *    的身份释放，释放不掉就留痕。
 * 3. **关闭必须仲裁**。关闭整份文档期间不许再绑新实例（明确拒绝，而不是悄悄漏掉）；
 *    单格关闭先捕获身份，响应回来再核一次——旧响应绝不摘除被替换的新实例。
 * 4. **不得假装释放**。任何"状态里摘掉了、Host 里还在"的 View 都会进 `orphanViews`
 *    （`legacy-close-tab` 也走这条），下次改名/移动被拦住时至少有据可查。
 *
 * 三条不变量（与 reducer 共同维持）：
 *
 * - 一次只关一个 Host View；关成功一个才摘它的**绑定**（整份关闭摘成 pending，
 *   单格关闭摘掉实例——见 B4-R1 的 A/D 契约）；
 * - Host 的拒绝就是结论（`ERR_DOCUMENT_DIRTY` 不许被忽略）；
 * - 每个新建 Host View 最终都有归属、有释放结论、或有一条可追踪的待清理记录。
 */
import type { DocumentSnapshot, WeaveSpaceClient } from '../client/client-api.ts';
import type { ClientMode, DocTab, OrphanViewState, WorkspaceAction, WorkspaceState } from './types.ts';
import {
  captureOwnership,
  docLifecycleOf,
  ownershipErrorCode,
  releaseViewOrRecord,
  verifyOwnership,
} from './view-lifecycle.ts';
import {
  hostViewIdForDoc,
  instanceFor,
  instanceOf,
  instancesOfDoc,
  ungroupedInstanceOfDoc,
  type HostViewUsability,
  allocateViewInstanceId,
} from './workspace-view-instances.ts';
import { workspaceReducer } from './workspace-reducer.ts';
import type { CloseTransaction, DocArbiter } from './doc-arbiter.ts';

export interface ViewInstanceActionsDeps {
  getState(): WorkspaceState;
  getMode(): ClientMode;
  dispatch(action: WorkspaceAction): void;
  clientFor(mode: ClientMode): WeaveSpaceClient;
  /** 本地编辑代次（可选）：用于拒绝"第二个视图的旧响应覆盖草稿"。 */
  editEpochs?: { of(docId: string): number };
  /**
   * 同步仲裁器（R2）：关闭事务、保存锁、模式代次都在这里。
   *
   * 必须是**同步可见**的：Provider 的状态要等 React 提交，而"关闭已经开始"
   * 这件事必须在任何 await 之前就对所有入口生效，否则窗口期内发起的绑定
   * 会在关闭事务的最后一步之后落地，变成没人认领的 View。
   */
  arbiter: DocArbiter;
}

/**
 * 关闭结论。
 *
 * `stale` 是 R1 新增的一档：请求发出时那一格还在，回来时**身份已经换了**
 * （关闭 → 重开 → 同组同文档的新实例）。此时"没有关闭它"才是正确答案，
 * 所以它既不算成功也不算失败——是一个必须被如实报告的状态。
 */
export type CloseStatus = 'closed' | 'missing' | 'stale' | 'blocked' | 'failed';

export interface CloseInstanceOutcome {
  status: CloseStatus;
  errorCode: string | null;
}

export interface CloseDocOutcome {
  status: CloseStatus;
  closed: number;
  errorCode: string | null;
}

export interface OpenInGroupOutcome {
  status: 'activated' | 'created' | 'rejected' | 'failed';
  hostViewId: string | null;
  errorCode: string | null;
}

export interface OpenInGroupOptions {
  /**
   * 恢复流程传进来的"这次恢复还是当前那一次吗"。
   *
   * 检查点在**响应回来之后、写状态之前**：token 已经失效时，这次响应建出来的
   * Host View 没人会再认领，只能释放（释放失败则留痕）。
   */
  isCurrent?: () => boolean;
  /**
   * 绑定完成后要不要把这一格设为该组的活动实例（缺省 `true`）。
   *
   * 迟到 / 合并的打开传 `false`：View 必须有主人，但**显示**不能被抢走。
   * 这两件事在 B3 被混成一个"activate"，于是"不抢焦点"只能靠不绑定来实现——
   * 那正好留下了 pending 实例。
   */
  activate?: boolean;
  /**
   * 响应回来时**重新**判断"这一格还应不应该被激活"（R2 / A 项）。
   *
   * `activate` 是发起时算好的一个布尔值；从发起到响应之间用户可能已经把焦点
   * 挪走、切了组、甚至关掉了那一格。拿发起时的结论当整个请求期间的有效授权，
   * 结果就是"迟到的响应把用户新选的东西顶掉"。
   *
   * 给了它就以它为准（在**派发之前**求值），否则退回 `activate`。
   */
  activateWhen?: () => boolean;
}

export interface ViewInstanceActions {
  /** 关闭**一格**：只关它自己的 Host View，其他格与共享文档记录不受影响。 */
  closeInstance(viewInstanceId: string): Promise<CloseInstanceOutcome>;
  /**
   * 关闭整份文档 = 释放它的**全部** Host View（全局标签栏的语义）。
   *
   * B4-R1 起分两段：先逐个释放，每个成功释放的实例**留成 pending**（`hostViewId`
   * 置空、实例与组引用都在）；只有等到"一个还握着 Host View 的实例都没有"时，才把
   * 这些 pending 实例整份摘掉并删除文档记录。这样中途被一次新输入打断时，窗格仍然
   * 显示这份文档，用户不需要先点回标签才能保存。
   *
   * 还没绑定 Host View 的实例不需要问 Host，最后统一摘除。
   */
  closeDoc(
    docId: string,
    options?: {
      /**
       * 调用方（`closeTab`）已经**同步**立起的事务。
       *
       * 为什么由调用方立：关闭的第一步是刷新编辑队列（await），而事务必须从
       * 第一个 await 之前就开始，否则刷新期间还能发起新绑定/新编辑。
       */
      transaction?: CloseTransaction;
    },
  ): Promise<CloseDocOutcome>;
  /**
   * 把一份**已经打开**的文档放进某个组，必要时为它开第二个 Host View。
   *
   * 同一 (文档, 组) 的并发调用合并成一次请求：不会各自在服务端造一个 View，
   * 也就不会留下"没有实例认领"的孤儿。
   */
  openInGroup(docId: string, groupId: string, options?: OpenInGroupOptions): Promise<OpenInGroupOutcome>;
  /** 文档级操作要用哪个 Host View（属于这个会话的、**已经绑定且可用**的实例）。 */
  hostViewIdOf(docId: string): string | null;
  /**
   * 这个 Host View 此刻能不能被用来发请求（R2 / A 项）。
   *
   * 四条否据：不属于这份文档 / 正在被关闭 / 已被确认释放 / 已经退役。
   * 编辑与保存都在**发送前**用它复核，避免"选完到发出去之间被关掉"。
   */
  isHostViewUsable(docId: string, hostViewId: string): boolean;
  /**
   * 保证这份文档有一个可用的 Host View：已绑定就直接返回，pending 就补绑。
   *
   * 供编辑 / 保存 / 读盘在"实例还没绑上"时自救用。没有会话（demo）或无实例时返回
   * `null`，调用方必须按"无法发送需要 viewId 的请求"处理，**不得**回退到兼容字段。
   */
  ensureHostView(docId: string): Promise<string | null>;
  /** 这份文档是否正在整份关闭（打开方据此明确拒绝，而不是抢在关闭中间插一脚）。 */
  isClosing(docId: string): boolean;
  /** 当前未释放成功的 Host View（只读快照）。 */
  orphanViews(): readonly OrphanViewState[];
}

export function createViewInstanceActions(deps: ViewInstanceActionsDeps): ViewInstanceActions {
  const tabOf = (docId: string): DocTab | undefined =>
    deps.getState().tabs.find((tab) => tab.docId === docId);

  /** 激活资格：优先在**此刻**重新求值，而不是沿用发起时的结论。 */
  const activationOf = (options?: OpenInGroupOptions): boolean => {
    if (options?.activateWhen) return options.activateWhen();
    return options?.activate !== false;
  };

  /*
   * 关闭状态不再放在本地 `Set` 里，而是走 `deps.arbiter`：
   * 它必须与 `editDoc` / `saveTab` / `switchMode` 共享同一份同步标记，
   * 否则"关闭已经开始"这件事只在动作层可见，编辑照样进来（B 项）。
   */
  /** `docId::groupId → 在途绑定`：同组同文档单飞（两个并发请求只该建一个 View）。 */
  const binding = new Map<string, Promise<OpenInGroupOutcome>>();
  /** `viewInstanceId → 在途关闭`：重复点关闭不会发两次 close。 */
  const closingInstances = new Map<string, Promise<CloseInstanceOutcome>>();

  /**
   * 可用性判据（R2 / A 项）：一个 Host View 只有在**没有**被关闭、没有被确认释放、
   * 也不在退役表里时才能被拿去发请求。三个事实来源都不在实例表里，所以必须注入。
   */
  const usabilityOf = (): HostViewUsability => ({
    isReleased: (hostViewId) => deps.arbiter.isReleased(hostViewId),
    isInstanceClosing: (viewInstanceId) => deps.arbiter.isInstanceClosing(viewInstanceId),
    isRetired: (hostViewId) => deps.getState().retiredViewIds.includes(hostViewId),
    /*
     * 文档记录还在，实例才算"当前记录"的。关闭 → 重开会产生另一条记录并换掉
     * 实例表；这里用"记录是否存在"作为最保守的判据（实例本身不带生命周期）。
     */
    isInstanceCurrent: (instance) =>
      deps.getState().tabs.some((tab) => tab.docId === instance.docId),
  });

  /** 这份文档此刻可用的 Host View（`hostViewIdOf` 与 `ensureHostView` 共用）。 */
  const selectHostView = (docId: string): string | null =>
    hostViewIdForDoc(deps.getState().viewInstances, docId, usabilityOf());

  const recordOrphan = (orphan: OrphanViewState): void => {
    deps.dispatch({ type: 'RECORD_ORPHAN_VIEW', orphan });
  };

  /** 释放一个不属于任何实例的 View；失败则留痕。返回"是否确定已释放"。 */
  async function releaseOwned(target: {
    sessionId: string | null;
    viewId: string | null;
    docId: string;
    mode: ClientMode;
    reason: string;
  }): Promise<boolean> {
    const result = await releaseViewOrRecord(
      deps.clientFor(target.mode),
      target,
      recordOrphan,
    );
    return result.released;
  }

  /* ------------------------------------------------------------------ */
  /* 关闭                                                                */
  /* ------------------------------------------------------------------ */

  async function closeOne(
    viewInstanceId: string,
    options?: {
      keepRecord?: boolean;
      transaction?: CloseTransaction | null;
      /**
       * **整份关闭**（B4-R1）：Host 确认释放之后，把实例**留成 pending**，而不是摘掉。
       *
       * 为什么要分开：整份关闭随时可能被一次新输入打断（草稿优先）。打断时
       * "Host 已经关掉那个 View"是既成事实，但用户正在看的这一格不能凭空消失——
       * 否则窗格变空、保存按钮随 `activeTab` 禁用，用户必须先点回标签才能继续。
       * 留成 pending 之后：`viewInstanceId` / `groupId` / 组引用 / 活动实例 /
       * 文档记录 / 草稿全部不变，下一次编辑或保存会通过 `ensureHostView` 重新绑定。
       *
       * 单格关闭（`closeInstance`）**不**走这条路：那一格的语义就是"关掉它"。
       */
      retainInstance?: boolean;
      /**
       * 状态提交出口。整份关闭传自己的 `apply`（预览 + 派发），
       * 保证"投影"与"真实状态"永远来自**同一个**动作，不会重复派发或分叉。
       */
      commit?: (action: WorkspaceAction) => void;
    },
  ): Promise<CloseInstanceOutcome> {
    const commit = options?.commit ?? deps.dispatch;
    const state = deps.getState();
    const instance = instanceOf(state.viewInstances, viewInstanceId);
    if (instance === null) return { status: 'missing', errorCode: null };

    const tab = tabOf(instance.docId);
    /** 发起时的身份：响应回来要按它复核（实例可能已经被替换）。 */
    const captured = {
      viewInstanceId,
      docId: instance.docId,
      hostViewId: instance.hostViewId,
      lifecycle: docLifecycleOf(state, instance.docId),
    };

    /*
     * 只有 live 且真的有 Host View 才需要问 Host。demo 没有真实视图生命周期，
     * pending 实例（还没绑定）也没有可关的东西——强行发请求只会造出"永远失败"。
     */
    /* 已经确认释放过的 View 不再问 Host：提交延迟期间重复关闭会拿到 403。 */
    const alreadyReleased = captured.hostViewId !== null && deps.arbiter.isReleased(captured.hostViewId);

    /*
     * 在途编辑租约（R2 / B 项）：这个 View 上可能正有一次 `applyEdit` 在飞。
     *
     * 直接发 close 会让那次编辑拿到 403（`viewId 与 sessionId 不匹配`）——用户
     * 什么都没做错。所以先等它结束；**有界**等待是死锁防线（编辑可能正在等一次
     * 慢响应，关闭不能无限期挂在它后面）。等不到就明确拒绝，而不是赌一把：
     * 实例与绑定原样保留，用户重试即可。
     */
    if (captured.hostViewId !== null && deps.arbiter.isViewInUse(captured.hostViewId)) {
      const idle = await deps.arbiter.awaitViewIdle(captured.hostViewId);
      if (!idle) return { status: 'blocked', errorCode: 'ERR_EDIT_IN_FLIGHT' };
    }

    if (tab && tab.mode === 'live' && tab.sessionId && captured.hostViewId && !alreadyReleased) {
      let outcome;
      try {
        outcome = await deps.clientFor('live').closeDocument(tab.sessionId, captured.hostViewId);
      } catch {
        // 传输失败：状态一律不动，实例仍然拥有那个 View（下次还能再关）
        return { status: 'failed', errorCode: 'ERR_STORAGE_IO' };
      }
      if (outcome.status !== 'APPLIED') {
        // Host 拒绝（最后一个脏视图）：**不动状态**，让草稿继续被守护
        return { status: 'blocked', errorCode: outcome.errorCode ?? null };
      }
      deps.arbiter.markReleased(captured.hostViewId);
      if (options?.transaction) options.transaction.released += 1;
    }

    /* 身份复核：期间被替换 / 被别的路径关掉 / 文档被重开，都不许动现在这一格。 */
    const now = deps.getState();
    const current = instanceOf(now.viewInstances, viewInstanceId);
    if (current === null) return { status: 'closed', errorCode: null };
    if (
      current.docId !== captured.docId ||
      (current.hostViewId ?? null) !== (captured.hostViewId ?? null) ||
      docLifecycleOf(now, captured.docId) !== captured.lifecycle
    ) {
      return { status: 'stale', errorCode: null };
    }

    /*
     * 整份关闭（B4-R1）：只把 Host View 从实例上摘下来，实例本身留着。
     *
     * 摘绑同时把旧 viewId 记进 `retiredViewIds`（reducer 的 `UNBIND_VIEW_INSTANCE`），
     * 因此它不可能被重新挂回任何实例——重绑一定是**新**的 Host View。
     * 还没有绑定过 Host View 的实例什么也不用做：它已经是 pending。
     */
    if (options?.retainInstance === true) {
      if (captured.hostViewId !== null) {
        commit({
          type: 'UNBIND_VIEW_INSTANCE',
          viewInstanceId,
          expectedHostViewId: captured.hostViewId,
        });
      }
      return { status: 'closed', errorCode: null };
    }

    commit({
      type: 'CLOSE_VIEW_INSTANCE',
      viewInstanceId,
      expectedHostViewId: captured.hostViewId,
      /*
       * 事务内的摘除**不**顺手删文档记录：记录里还有草稿，删不删由事务最后
       * 统一判断（`REMOVE_DOC_RECORD`）。否则"编辑打断了关闭"时会把草稿一起丢。
       */
      keepRecord: options?.keepRecord === true,
    });
    return { status: 'closed', errorCode: null };
  }

  function closeOneFlight(viewInstanceId: string): Promise<CloseInstanceOutcome> {
    const running = closingInstances.get(viewInstanceId);
    if (running !== undefined) return running;
    const task = closeInstanceWithinTransaction(viewInstanceId).finally(() => {
      if (closingInstances.get(viewInstanceId) === task) closingInstances.delete(viewInstanceId);
    });
    closingInstances.set(viewInstanceId, task);
    return task;
  }

  /**
   * 单格关闭：**同步**立一个 `instance` 事务再动手。
   *
   * 单格关闭不因编辑而中止——文档还开着、另一格也不受影响，用户继续写是正常的；
   * 事务只用来挡住"同一格被关两次"以及给入口一个同步可见的"这一格正在关"。
   *
   * 但**最后一个实例**不是"一格"（R2 / C2）：它一关，这份文档就没有任何视图了，
   * 生命周期、草稿保护、Host 的脏拒绝全都要按**整份关闭**来。因此这里直接改走
   * `closeDocInternal`（B4-R1 已验收的两段式契约：先释放、成功才摘实例并删记录，
   * 中途被编辑打断则保留 pending 实例与草稿），而不是用一个"单格"事务把文档悄悄
   * 删掉。
   */
  async function closeInstanceWithinTransaction(viewInstanceId: string): Promise<CloseInstanceOutcome> {
    const state = deps.getState();
    const instance = instanceOf(state.viewInstances, viewInstanceId);
    if (instance === null) return { status: 'missing', errorCode: null };

    if (instancesOfDoc(state.viewInstances, instance.docId).length <= 1) {
      /*
       * 最后一格 = 整份文档的生命周期，因此它也必须守**本地**草稿（B4-R3-PRE）。
       *
       * B4-R2 这里只看 Host 的脏判据，而 Host 只认识 **Core 会话**：用户改了
       * 但还没保存到磁盘时，Core 可能仍是干净的，于是 close 一路通过、记录被
       * 摘掉、缓冲一起消失。入口层（`close-view.ts`）已经拒绝过一次，这里是
       * 底层兜底：还有其他调用方（窗格按钮、恢复/清理路径、测试夹具）直接调
       * `closeInstance`，不能靠"入口一定会先拦"。
       *
       * 只拦 live：demo 的丢弃策略是"用户确认"，确认发生在入口
       * （`confirmDiscard`），底层再拦一次就成了无法越过的死路。
       */
      const tab = tabOf(instance.docId);
      if (tab !== undefined && tab.mode === 'live' && tab.dirty) {
        return { status: 'blocked', errorCode: 'ERR_DRAFT_UNSAVED' };
      }
      const outcome = await closeDocInternal(instance.docId);
      if (outcome.status === 'closed' || outcome.status === 'missing') {
        return { status: 'closed', errorCode: null };
      }
      return {
        status: outcome.status === 'failed' ? 'failed' : 'blocked',
        errorCode: outcome.errorCode,
      };
    }

    const begun = deps.arbiter.beginClose(instance.docId, 'instance', {
      viewInstanceId,
      editEpoch: deps.editEpochs?.of(instance.docId) ?? 0,
    });
    if (!begun.ok) return { status: 'blocked', errorCode: begun.errorCode };
    try {
      /*
       * 单格关闭**永不**顺手删文档记录（B4-R3-PRE / PRE-03）。
       *
       * 入口判定这一刻还有别的格，所以这次关闭的意图就是"关掉这一个视图"。
       * 但如果在这条 close 的在途期间那一格被别的路径关掉了，`closeOne` 停下时
       * 剩下来的"最后一格"正好是**我们自己**：带 `keepRecord: false` 就会把记录
       * （连同里面的草稿）一起删掉——一次单格关闭变成了整份关闭。
       *
       * 保留记录是 fail-safe 的方向：多一条没有窗格的标签，用户仍能保存；
       * 反过来的代价是草稿永久消失。
       */
      return await closeOne(viewInstanceId, { keepRecord: true, transaction: begun.tx });
    } finally {
      deps.arbiter.end(begun.tx);
    }
  }

  async function closeDocInternal(
    docId: string,
    options?: { transaction?: CloseTransaction },
  ): Promise<CloseDocOutcome> {
    if (!deps.getState().tabs.some((tab) => tab.docId === docId)) {
      return { status: 'missing', closed: 0, errorCode: null };
    }

    /*
     * 事务必须**同步**立起来：调用方已经立了就直接用，否则在这里立。
     * 之后所有 await 期间，入口层的 `isDocClosing` 都已经是 true。
     */
    const ownsTransaction = options?.transaction === undefined;
    let tx = options?.transaction ?? null;
    if (tx === null) {
      const begun = deps.arbiter.beginClose(docId, 'doc', {
        editEpoch: deps.editEpochs?.of(docId) ?? 0,
      });
      if (!begun.ok) return { status: 'blocked', closed: 0, errorCode: begun.errorCode };
      tx = begun.tx;
    } else if (tx.docId !== docId) {
      return { status: 'blocked', closed: 0, errorCode: 'ERR_CLOSE_IN_PROGRESS' };
    }
    const transaction = tx;

    let closed = 0;
    /*
     * 已经处理过的实例身份。
     *
     * 不能只靠"再读一次状态"来判断关完了没有：Provider 的 dispatch 要等 React
     * 提交才可见，同一个文档的多格关闭会因此**重复关同一个 View**（真实浏览器
     * 复现：view-2 被关两次，第二次 403 ERR_PERMISSION_DENIED）。按身份记账，
     * 与提交时机无关。
     */
    const handled = new Set<string>();
    /*
     * 事务开始时的文档生命周期。关闭期间这份文档可能被别的入口关掉又重开
     * （`docLifecycle` 会换号）——那是**另一个**文档实例，不属于这次关闭，
     * 再关下去就会把用户刚重开的东西一起关掉。
     */
    const lifecycleAtStart = docLifecycleOf(deps.getState(), docId);
    /** 我们自己派发的动作产生的状态：用于最终判定，不依赖提交时机。 */
    let projected = deps.getState();
    const apply = (action: WorkspaceAction): void => {
      projected = workspaceReducer(projected, action);
      deps.dispatch(action);
    };

    try {
      /*
       * 关于"关闭开始前就已经发出的绑定请求"：
       *
       * 这里**不等待**它们（等会把关闭卡在一次网络请求上，而且调用方可能正
       * 等着这次关闭再去放行那个请求——直接死锁）。它们的处理点是响应后的自检：
       * `bindOnce` 回来时会看到 `isDocClosing`（或文档记录已经不存在），按响应
       * **自己的** sessionId/viewId 释放；释放不掉就留一条待清理记录。
       * 因此无论它们在关闭前还是关闭后落地，都不会变成没人认领的孤儿。
       */

      /*
       * 最多三轮"取快照 → 逐个关"。为什么要循环：关闭期间仍可能有在途绑定落地
       * （发起得更早，我们拦不住），那一格不在第一轮的快照里。
       */
      for (let round = 0; round < 3; round += 1) {
        if (transaction.interruptedByEdit) break;
        if (docLifecycleOf(deps.getState(), docId) !== lifecycleAtStart) {
          /*
           * 文档已经被关掉又重开：这次关闭处理的是**上一份**记录。
           * 新记录与它的实例必须原样保留，结论只能是 blocked。
           */
          return { status: 'blocked', closed, errorCode: 'ERR_DOC_REOPENED' };
        }
        const pending = instancesOfDoc(deps.getState().viewInstances, docId)
          .filter((instance) => !handled.has(instance.viewInstanceId))
          /*
           * 先关**真的绑了 Host View** 的格子，pending（没有 View）的最后处理。
           *
           * 反过来的话：pending 那格会立刻从状态里摘掉，界面先变空；紧接着某一格
           * 被 Host 拒绝、事务中止，用户就看到"文档没了、草稿还在标签里"的中间态。
           * 先问 Host 再动状态，失败时界面原样保留。
           */
          .sort((a, b) => Number(b.hostViewId !== null) - Number(a.hostViewId !== null));
        if (pending.length === 0) break;
        let progressed = false;
        for (const instance of pending) {
          /*
           * 草稿优先：事务期间只要有一次**已被接受**的编辑，就立刻停止关闭。
           * 已经关掉的格子不再回滚（Host 那边确实没了），但绝不再关下一格。
           */
          if (transaction.interruptedByEdit) break;
          const outcome = await closeOne(instance.viewInstanceId, {
            keepRecord: true,
            transaction,
            /*
             * 整份关闭：Host 释放成功后把实例留成 pending（B4-R1）。
             * 提交走 `apply`，投影与真实状态来自同一个动作。
             */
            retainInstance: true,
            commit: apply,
          });
          if (outcome.status === 'closed') {
            handled.add(instance.viewInstanceId);
            closed += 1;
            progressed = true;
            continue;
          }
          if (outcome.status === 'missing' || outcome.status === 'stale') {
            handled.add(instance.viewInstanceId);
            progressed = true;
            continue;
          }
          return {
            status: outcome.status,
            closed,
            errorCode: outcome.errorCode,
          };
        }
        if (!progressed) break;
      }

      if (transaction.interruptedByEdit) {
        /*
         * 被编辑打断（B4-R1 / B）：Host 已经释放的格子留成 **pending**——
         * `viewInstanceId`、`groupId`、组引用、`activeViewInstanceId`、文档记录、
         * 草稿全部保留，因此窗格仍然显示这份文档，用户可以直接点保存。
         * 尚未释放的实例保持原状态；队列一个字都不动。
         */
        return { status: 'blocked', closed, errorCode: 'ERR_EDITED_DURING_CLOSE' };
      }

      /*
       * 结论必须同时看**两处**：
       * - `projected`：我们自己派发的动作产生的结果（与提交时机无关）；
       * - `getState()`：真实状态里有没有别的入口在这期间新绑上来的实例。
       * 只看投影会漏掉"关闭期间被替换成新实例"（E07），只看真实状态会重复关
       * 同一个 View（R1 的 403）。两处都空才算关完。
       *
       * B4-R1 起"空"的含义变成**没有实例还握着 Host View**：整份关闭释放成功后
       * 实例是 pending（还在表里），不能因此判定"没关完"。
       */
      const stillBound = new Set<string>();
      for (const instance of [
        ...instancesOfDoc(projected.viewInstances, docId),
        /*
         * 真实状态里**已经处理过**的实例不再参与判定：`dispatch` 可能还没提交
         * （F22 / E08 的时序），它们看起来仍然绑着，但那个 View 已经确认释放。
         */
        ...instancesOfDoc(deps.getState().viewInstances, docId).filter(
          (instance) => !handled.has(instance.viewInstanceId),
        ),
      ]) {
        if (instance.hostViewId !== null) stillBound.add(instance.viewInstanceId);
      }
      if (stillBound.size > 0) {
        /*
         * 还有活着的 Host View（被替换得太快，或 Host 一直在拒绝）。文档记录必须
         * 保留：删掉记录就等于把它们变成孤儿。
         */
        return { status: 'blocked', closed, errorCode: 'ERR_VIEW_STILL_BOUND' };
      }

      /*
       * 全部 Host View 都已释放（C）：现在才把这份文档名下的实例整份摘掉。
       * 它们此刻都是 pending，摘除不涉及任何 Host 请求，`keepRecord` 让记录留到
       * 下一步单独删除——顺序反了就会出现"记录先没、实例还在"的中间态。
       *
       * 摘之前再核一次文档生命周期（R2 / E 项）：上面每一轮只在**轮次开始**检查，
       * 最后一轮的 await 期间记录仍可能被另一个入口关掉又重开。那时实例表里的
       * 是**新**记录的新实例，按 viewInstanceId 摘掉等于把用户刚打开的东西清空。
       */
      if (docLifecycleOf(deps.getState(), docId) !== lifecycleAtStart) {
        return { status: 'blocked', closed, errorCode: 'ERR_DOC_REOPENED' };
      }

      const toDetach = new Set([
        ...instancesOfDoc(projected.viewInstances, docId).map((instance) => instance.viewInstanceId),
        ...instancesOfDoc(deps.getState().viewInstances, docId).map((instance) => instance.viewInstanceId),
      ]);
      for (const id of toDetach) {
        apply({ type: 'CLOSE_VIEW_INSTANCE', viewInstanceId: id, keepRecord: true });
      }
      if (instancesOfDoc(projected.viewInstances, docId).length > 0) {
        /* 摘不干净就不许删记录（reducer 的门禁会拒绝，结论必须是 blocked）。 */
        return { status: 'blocked', closed, errorCode: 'ERR_VIEW_STILL_BOUND' };
      }

      if (projected.tabs.some((tab) => tab.docId === docId)) {
        /*
         * 只有确认"没有任何实例"之后才允许删记录；reducer 里还有一道同样的门禁，
         * 因此**必须核对删完之后真的没了**——被拒绝时不能宣告关闭成功（C 项）。
         */
        const removeAction = { type: 'REMOVE_DOC_RECORD', docId } as const;
        projected = workspaceReducer(projected, removeAction);
        deps.dispatch(removeAction);
        if (projected.tabs.some((tab) => tab.docId === docId)) {
          return { status: 'blocked', closed, errorCode: 'ERR_DOC_RECORD_KEPT' };
        }
      }

      return { status: 'closed', closed, errorCode: null };
    } finally {
      if (ownsTransaction) deps.arbiter.end(transaction);
    }
  }

  /* ------------------------------------------------------------------ */
  /* 打开（第二格 / 待绑定补齐）                                          */
  /* ------------------------------------------------------------------ */

  async function bindOnce(
    docId: string,
    groupId: string,
    options?: OpenInGroupOptions,
  ): Promise<OpenInGroupOutcome> {
    const tab = tabOf(docId);
    if (!tab) return { status: 'rejected', hostViewId: null, errorCode: 'ERR_DOCUMENT_NOT_FOUND' };
    /*
     * 整份关闭期间的绑定必须**明确拒绝**：放它进来就会在关闭事务的最后一轮之后
     * 落地，文档记录已经删了，那个 View 谁都认领不了（只能变成待清理项）。
     */
    if (deps.arbiter.isDocClosing(docId)) {
      return { status: 'rejected', hostViewId: null, errorCode: 'ERR_CLOSE_IN_PROGRESS' };
    }
    /*
     * 模式切换租约期间不再新建 Host View（R3 / C 项）：切换正在归还视图，
     * 这里再开一个只会在 `SET_MODE` 之后失去归属。与关闭事务同样的处理：明确拒绝。
     */
    if (deps.arbiter.isModeSwitching()) {
      return { status: 'rejected', hostViewId: null, errorCode: 'ERR_MODE_SWITCHING' };
    }
    if (deps.getMode() !== tab.mode) {
      return { status: 'rejected', hostViewId: null, errorCode: 'ERR_MODE_CHANGED' };
    }

    const state = deps.getState();
    const existing = instanceFor(state.viewInstances, groupId, docId);
    const live = tab.mode === 'live' && Boolean(tab.sessionId);

    /*
     * 已经有这一格且**真的可用**（绑定了 Host View，或本来就不需要 Host View）：
     * 只切过去，不发请求。同一组同一文档的重复打开因此永远是零副作用。
     *
     * 但"这一格正在被单独关闭"（R2 / E 项）时连激活都不做：关闭方已经把那个
     * Host View 交还给 Host 了，再把它设成活动实例就是"重新激活用户正在关闭的格"。
     */
    if (existing !== null && deps.arbiter.isInstanceClosing(existing.viewInstanceId)) {
      return { status: 'rejected', hostViewId: null, errorCode: 'ERR_CLOSE_IN_PROGRESS' };
    }

    if (existing !== null && (existing.hostViewId !== null || !live)) {
      if (activationOf(options)) {
        deps.dispatch({ type: 'ACTIVATE_VIEW_INSTANCE', viewInstanceId: existing.viewInstanceId });
      }
      return { status: 'activated', hostViewId: existing.hostViewId, errorCode: null };
    }

    /*
     * 这份文档已经有一个**未分组**实例（迟到的打开 / 恢复留下的）：它对应的 Host View
     * 是真实存在的，直接收养即可——再 open 一次会多出一个没人用的 View。
     * 收养只搬"组归属"，`viewInstanceId` 与 `hostViewId` 都不变。
     */
    const adoptable = ungroupedInstanceOfDoc(state.viewInstances, docId);
    if (adoptable !== null && (adoptable.hostViewId !== null || !live)) {
      deps.dispatch({
        type: 'REGISTER_VIEW_INSTANCE',
        docId,
        groupId,
        viewInstanceId: adoptable.viewInstanceId,
        hostViewId: adoptable.hostViewId,
        activate: activationOf(options),
      });
      return { status: 'created', hostViewId: adoptable.hostViewId, errorCode: null };
    }

    /* demo / 没有会话：不需要（也没有）Host View。建一个 pending 实例即可。 */
    if (!live) {
      deps.dispatch({
        type: 'REGISTER_VIEW_INSTANCE',
        docId,
        groupId,
        viewInstanceId: existing?.viewInstanceId ?? allocateViewInstanceId(state.viewInstances, groupId, docId),
        hostViewId: null,
        activate: activationOf(options),
      });
      return { status: 'created', hostViewId: null, errorCode: null };
    }

    const ownership = captureOwnership(state, docId, groupId);
    if (ownership === null) {
      return { status: 'rejected', hostViewId: null, errorCode: 'ERR_DOCUMENT_NOT_FOUND' };
    }
    /**
     * 这次绑定会落到哪个实例上（现在就要定下来）。
     *
     * 响应回来之后要核"它是不是还在被关闭"：关闭在请求发出后才开始是完全可能的，
     * 那时把新 View 挂回那一格 = 一个已经交还给 Host 的格子上又出现了一个活 View，
     * 而关闭方已经走完收尾。
     */
    const targetInstanceId = existing?.viewInstanceId ?? allocateViewInstanceId(state.viewInstances, groupId, docId);
    /**
     * 这次绑定原本要落进的那一格**当时存在吗**。
     *
     * 存在 = 它可能在这一等的时间里被关掉（`closeInstance` 对 pending 实例不需要
     * 请求 Host，几乎立刻完成）。那时响应再落地就等于"给一个已经关掉的格子重新
     * 挂上一个活 View"——实例表里会凭空长出一条同 id 的新记录，而关闭方早就收尾了。
     * 所以响应回来必须确认这一格还在；不在了就按响应自己的身份释放这个 View。
     */
    const targetExistedAtStart = existing !== null;
    /** 本地编辑代次：请求期间用户敲过字，回填就必须放弃。 */
    const editEpochAtStart = deps.editEpochs?.of(docId) ?? 0;
    /**
     * 模式代次（R2 / D 项）：`SET_MODE` 也要等 React 提交，`getMode()` 一轮内可能
     * 还是旧值。切模式是**同步**动作，代次在 `switchMode` 里立刻推进，这里的
     * 响应回来一比就知道自己是不是上一个工作区的。
     */
    const modeEpochAtStart = deps.arbiter.modeEpoch();

    let outcome;
    try {
      outcome = await deps.clientFor('live').openDocument(tab.path, tab.projectId ?? undefined);
    } catch {
      return { status: 'failed', hostViewId: null, errorCode: 'ERR_STORAGE_IO' };
    }
    if (outcome.status !== 'APPLIED' || !outcome.document) {
      return { status: 'rejected', hostViewId: null, errorCode: outcome.errorCode ?? null };
    }

    const response = outcome.document;
    /*
     * 归属核验（含**响应自己的会话**）：响应不属于当前文档时，它建出来的 View
     * 必须按它自己的 sessionId/viewId 释放，而不是"当成同一份文档的第二个视图"
     * 挂上去——那会把一个外来的 View 变成这条会话的能力凭据。
     */
    const verdict = verifyOwnership(ownership, deps.getState(), response.sessionId);
    const stillCurrent = options?.isCurrent === undefined ? true : options.isCurrent();
    /*
     * 判定顺序：**工作区身份**先于归属。
     *
     * 切模式会清空标签，若先看归属，得到的错误码会是"文档已不在"——虽然结论一样
     * （拒绝），但调用方无法区分"用户切走了"和"文档被关了"。模式代次是同步可见的，
     * 拿它做第一判据最准。
     */
    const modeStale = deps.arbiter.modeEpoch() !== modeEpochAtStart;
    /*
     * 两个"我发出请求之后世界变了"的判定，都必须在写状态**之前**：
     *
     * - 关闭事务已经立起来（包括"请求发出后才开始"的那种）：这个 View 落地就是
     *   没人认领的孤儿，只能按它自己的身份释放；
     * - 模式代次变了（`SET_MODE` 可能还没提交）：它属于上一个工作区。
     */
    const closedMeanwhile = deps.arbiter.isDocClosing(docId);
    /*
     * 单格关闭也会让"这个新 View 没有主人"（R2 / E 项）：它要落进去的那一格正在
     * 被关掉，挂上去就是"把 Host View 挂回正在关闭的实例"。与整份关闭同样处理。
     *
     * 这里还要覆盖"关完了"的那一面：`isInstanceClosing` 只看**在途**事务，等到关
     * 闭事务结束（pending 实例的关闭几乎是同步的）它就为假了，而那一格已经从实例
     * 表里消失。所以再加一条"当时在、现在没了"的身份判据。
     */
    const targetClosing = deps.arbiter.isInstanceClosing(targetInstanceId);
    const targetGone =
      targetExistedAtStart && instanceFor(deps.getState().viewInstances, groupId, docId) === null;
    if (
      !verdict.owned ||
      !stillCurrent ||
      closedMeanwhile ||
      targetClosing ||
      targetGone ||
      modeStale
    ) {
      await releaseOwned({
        sessionId: response.sessionId,
        viewId: response.viewId,
        docId,
        mode: 'live',
        reason: modeStale
          ? 'mode-changed'
          : closedMeanwhile || targetClosing || targetGone
            ? 'closed-during-bind'
            : !verdict.owned
              ? 'ownership-lost'
              : 'restore-cancelled',
      });
      return {
        status: 'rejected',
        hostViewId: null,
        errorCode: modeStale
          ? 'ERR_MODE_CHANGED'
          : closedMeanwhile || targetClosing || targetGone
            ? 'ERR_CLOSE_IN_PROGRESS'
            : !verdict.owned
              ? ownershipErrorCode(verdict.reason ?? 'doc-missing')
              : 'ERR_RESTORE_CANCELLED',
      };
    }

    /*
     * 绑定动作要先算出**它会产生什么状态**，再派发。
     *
     * 为什么不能"派发完再 `getState()` 读回来"：Provider 的状态是 `useReducer`，
     * `dispatch` 只登记更新，`stateRef.current` 要等 React 提交后才变。于是同一次
     * 微任务里读回来仍是派发前的旧状态——实例看起来还是 pending，这里就误判成
     * "绑定被拒"，把刚才那个**真实存在的 View** 释放掉。界面显示正常、Host 里
     * 已经没有它了，之后那次关闭必然 403（真实浏览器复验证实）。
     *
     * 纯 reducer 投影没有这个时序问题：同一个动作、同一个前置状态，结果唯一。
     */
    const bindAction = {
      type: 'REGISTER_VIEW_INSTANCE',
      docId,
      groupId,
      viewInstanceId: targetInstanceId,
      hostViewId: response.viewId,
      // 绑定是"这个 View 有主人"，激活是"这一格显示出来"——迟到时可以只做前者
      activate: activationOf(options),
    } as const;
    const projected = workspaceReducer(deps.getState(), bindAction);
    deps.dispatch(bindAction);

    /*
     * 绑定可能被 reducer 拒绝（viewId 已退役 / 已被别的实例占用）。此时实例仍然是
     * pending，而 Host 里那个 View 没有任何主人——必须释放，不能假装绑定成功。
     */
    const bound = instanceFor(projected.viewInstances, groupId, docId);
    if (bound === null || bound.hostViewId !== response.viewId) {
      await releaseOwned({
        sessionId: response.sessionId,
        viewId: response.viewId,
        docId,
        mode: 'live',
        reason: 'duplicate-bind',
      });
      return { status: 'failed', hostViewId: null, errorCode: 'ERR_VIEW_BIND_REJECTED' };
    }

    /*
     * 共享 Session 回填：第二次打开可能带回**更新**的缓冲/版本（Host 在会话无人编辑
     * 且磁盘变过时会刷新）。只在"期间没有本地编辑、标签仍干净、revision 没有回退"
     * 时套用，否则一律丢弃——绝不让第二格的旧响应覆盖草稿。
     */
    const latest = tabOf(docId);
    if (
      latest !== undefined &&
      !latest.dirty &&
      ownership.lifecycle === docLifecycleOf(deps.getState(), docId) &&
      (deps.editEpochs?.of(docId) ?? 0) === editEpochAtStart &&
      response.revision >= latest.revision
    ) {
      applySnapshot(docId, response);
    }
    return { status: 'created', hostViewId: response.viewId, errorCode: null };
  }

  function openInGroupOf(
    docId: string,
    groupId: string,
    options?: OpenInGroupOptions,
  ): Promise<OpenInGroupOutcome> {
    const running = binding.get(`${docId}::${groupId}`);
    if (running !== undefined) return running;
    const task = bindOnce(docId, groupId, options).finally(() => {
      const key = `${docId}::${groupId}`;
      if (binding.get(key) === task) binding.delete(key);
    });
    binding.set(`${docId}::${groupId}`, task);
    return task;
  }

  /** 把会话快照同步进文档记录（只回写版本与缓冲，不新建记录）。 */
  function applySnapshot(docId: string, document: DocumentSnapshot): void {
    const latest = tabOf(docId);
    if (!latest) return;
    if (
      latest.buffer === document.content &&
      latest.baseVersion === document.baseVersion &&
      latest.revision === document.revision
    ) {
      return;
    }
    deps.dispatch({
      type: 'TAB_PATCH',
      docId,
      patch: {
        buffer: document.content,
        baseVersion: document.baseVersion,
        revision: document.revision,
        dirty: document.dirty,
        documentState: document.documentState,
      },
    });
  }

  return {
    async closeInstance(viewInstanceId) {
      return await closeOneFlight(viewInstanceId);
    },

    async closeDoc(docId, options) {
      return await closeDocInternal(docId, options);
    },

    async openInGroup(docId, groupId, options) {
      return await openInGroupOf(docId, groupId, options);
    },

    hostViewIdOf(docId) {
      if (!deps.getState().tabs.some((tab) => tab.docId === docId)) return null;
      return selectHostView(docId);
    },

    isHostViewUsable(docId, hostViewId) {
      const state = deps.getState();
      if (!state.tabs.some((tab) => tab.docId === docId)) return false;
      /*
       * 仲裁器与退役表都是**同步事实**，不受 React 提交时机影响：
       * "已经交还给 Host"这件事必须在下一拍渲染之前就生效。
       */
      if (deps.arbiter.isReleased(hostViewId)) return false;
      if (state.retiredViewIds.includes(hostViewId)) return false;
      if (deps.arbiter.isDocClosing(docId)) return false;
      const owner = Object.values(state.viewInstances).find(
        (instance) => instance.hostViewId === hostViewId,
      );
      /* 没有主人 / 主人是别的文档 → 不能拿来替这份文档发请求。 */
      if (owner === undefined || owner.docId !== docId) return false;
      if (deps.arbiter.isInstanceClosing(owner.viewInstanceId)) return false;
      return true;
    },

    async ensureHostView(docId) {
      const direct = selectHostView(docId);
      if (direct !== null) return direct;
      const tab = tabOf(docId);
      if (!tab || tab.mode !== 'live' || !tab.sessionId) return null;
      const state = deps.getState();
      /*
       * 补绑必须落在**一个还可以用的格子**上（R2 / C1）：正在被关闭的那一格
       * 已经不是候选了——把 View 挂回去等于复活用户刚关掉的视图。
       */
      const candidates = instancesOfDoc(state.viewInstances, docId).filter(
        (instance) =>
          instance.groupId !== null && !deps.arbiter.isInstanceClosing(instance.viewInstanceId),
      );
      const groupId = candidates[0]?.groupId ?? state.focusedGroupId;
      const outcome = await openInGroupOf(docId, groupId);
      /*
       * 刚绑上的 View 在 `getState()` 里还看不到（`dispatch` 要等 React 提交），
       * 因此优先用它自己的 viewId；只需要排除"真的已经不可用"的两种事实：
       * 已被确认释放、已经进退役表。
       */
      if (
        outcome.hostViewId !== null &&
        !deps.arbiter.isReleased(outcome.hostViewId) &&
        !deps.getState().retiredViewIds.includes(outcome.hostViewId)
      ) {
        return outcome.hostViewId;
      }
      return selectHostView(docId);
    },

    isClosing(docId) {
      return deps.arbiter.isDocClosing(docId);
    },

    orphanViews() {
      return deps.getState().orphanViews;
    },
  };
}
