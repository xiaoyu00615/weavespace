/**
 * 项目移除编排（UX-02B-04B）。
 *
 * 只做"界面 ↔ Host"之间的一次移除与结果确认；真正的事务、屏障、复检、墓碑、
 * 配置写入全在 `ProjectRuntime`（Host 侧），这里**不复制**任何事务逻辑。
 *
 * 纪律：
 * - 只解除注册与授权，**不触碰磁盘文件**：本模块不 import 任何删除/移动 API；
 * - `opId` 在**提交前**生成并持有：网络超时 / 5xx 后用它查询持久事务证据，
 *   而不是凭"项目还在不在"猜测结果（ADR-022 §7.1）；
 * - **绝不自动重试 remove**：结果不确定时只做"按 opId 查询 + 只读刷新列表 + 提示人工核对"；
 * - 每个 await 之后核对加载代次：切模式 / 重连 / 换工作区后，迟到的结果一律不回填。
 */
import type {
  ProjectSummary,
  RemoveBlockerCode,
  RemoveProjectOutcome,
  RemovalOpOutcome,
  RemovalPrecheckOutcome,
} from '../client/client-api.ts';
import type { IdentitySyncOutcome } from './workspace-identity-sync.ts';

/** 移除编排所需的窄端口：便于用 deferred 精确驱动超时/未知分支。 */
export interface RemoveProjectPort {
  removalPrecheck(projectId: string): Promise<RemovalPrecheckOutcome>;
  removeProject(projectId: string, opId: string): Promise<RemoveProjectOutcome>;
  queryRemovalOp(opId: string): Promise<RemovalOpOutcome>;
  listProjects(): Promise<ProjectSummary[]>;
}

export type RemoveUiResult =
  /**
   * Host 明确撤销（或在 op 证据里命中本次 opId）：项目已从工作台移除。
   *
   * `configPersisted` 为 `null` 表示**只拿到了墓碑证据**（响应在网络上丢了）：
   * 撤销已生效，但配置文件是否补齐无法从证据里读出，因此不替 Host 宣称"已保存"。
   */
  | { kind: 'removed'; projectId: string; configPersisted: boolean | null }
  /** Host 复检未通过：零变更，附阻断原因。 */
  | { kind: 'blocked'; projectId: string; blockedBy: RemoveBlockerCode[]; state: string }
  /** 当前运行模式不支持（Demo / 静态 / Legacy）。 */
  | { kind: 'unsupported'; message: string }
  /** 结果不可确认：已按 opId 尽力查询 / 只读刷新列表，但**不**断言成功，也不自动重试。 */
  | { kind: 'unknown'; projectId: string; message: string }
  | { kind: 'failed'; message: string };

export interface RemoveProjectHost<Handle = unknown> {
  readonly port: RemoveProjectPort;
  /** 生成一次移除的幂等键（提交前落定）。测试可注入固定值。 */
  newOpId(): string;
  /** 工作区身份与代次（切模式 / 重连会推进 epoch）。 */
  identity(): { mode: 'demo' | 'live'; epoch: number };
  /** 给定代次是否仍是当前代。 */
  isCurrent(epoch: number): boolean;
  /**
   * Shell 侧的本地危险状态（R2-02）。
   *
   * Host 的 `ACTIVE_VIEWS` 只反映**服务端还活着的 View**：Host 重启之后旧 View
   * 全部消失，`activeViews = 0`，而界面里可能还挂着一份**从未保存到磁盘**的 buffer。
   * 这时候放行移除就等于替用户丢草稿。因此 Shell 必须自己再判一次。
   *
   * 缺省（不注入）视为"本地没有阻断"——Host 门禁不受影响。
   */
  localBlockers?(projectId: string): readonly RemoveBlockerCode[];
  /** 确认已移除：从列表移除 + 清理该项目的树缓存与展开/选中/加载状态。 */
  onRemoved(projectId: string): void;
  /** 重拉之后的项目列表回填（结果不确定时的只读刷新）。 */
  onProjects(projects: ProjectSummary[]): void;
  /**
   * 真实 `removeProject` 请求发出**之前**（同步）：领票并交回。
   *
   * 调用点固定在"本地阻断检查与 opId 落定之后、端口调用之前"：本地危险状态拦截、
   * Demo 模式等**零提交**路径都在此之前返回，因此不会制造无意义的失效。
   */
  beforeRemove?(projectId: string): Handle;
  /** 一次移除收敛（含身份同步）后，带着**自己的**票据报告事实。 */
  afterRemove?(handle: Handle | undefined, report: RemoveMutationReport): void;
}

/**
 * 一次移除的收敛报告（TASK-3E-4）。
 *
 * `result === null` 表示编排层抛异常（正常情况下不会：所有端口异常都被收敛成
 * `unknown`，这里只是防御性地保证计数一定被释放）。
 */
export interface RemoveMutationReport {
  projectId: string;
  result: RemoveUiResult | null;
  /** 身份同步是否已经落定（`updated` / `unchanged`）；`pending` / `stale` 都不算。 */
  identitySynced: boolean;
}

export interface ProjectRemover<Handle = unknown> {
  /** 只读前置检查（打开确认框时调用）。结果不是放行凭据。 */
  precheck(projectId: string): Promise<RemovalPrecheckOutcome | { status: 'REJECTED'; errorCode: string | null; message: string; httpStatus: number }>;
  /**
   * 执行一次移除。**一次调用只提交一次 remove**，不自动重试。
   *
   * `onMutate` 是这次提交**自己的**票据出口（DR02）：票据在真实请求之前领取，
   * 由外层编排（`createRemoveProjectAction`）在整笔操作（含身份同步）收尾时
   * 带着它结算。中间层不保存任何"当前票据"。
   */
  remove(
    projectId: string,
    onMutate?: (handle: Handle | undefined) => void,
  ): Promise<RemoveUiResult>;
}

/** 本地阻断判定所需的最少标签信息（只读，不依赖 React 类型）。 */
export interface LocalDraftTab {
  readonly projectId: string | null;
  readonly dirty: boolean;
  readonly saving: boolean;
  /** CLEAN | EDITING_DIRTY | SAVING | CONFLICT | FAILED | OUTCOME_UNKNOWN … */
  readonly documentState: string;
  readonly lastStatus?: string | null;
}

/**
 * Shell 侧的移除阻断（R2-02，纯函数）。
 *
 * 规则（顺序即 UI 展示顺序，已去重）：
 * - 该项目下还有标签 → `ACTIVE_VIEWS`（不默默关闭用户打开的文件）；
 * - 有未保存修改 → `DIRTY`；
 * - 正在保存 → `SAVING`；
 * - 保存结果未确认 → `OUTCOME_UNKNOWN`；
 * - 有冲突 → `CONFLICT`。
 *
 * **只判不救**：这里绝不触发保存、绝不丢弃草稿、绝不关闭标签。真正放行仍由 Host
 * 在屏障内按自身状态复检；本函数只是"不替用户丢东西"的第二道门。
 */
export function localRemovalBlockers(
  tabs: readonly LocalDraftTab[],
  projectId: string,
): RemoveBlockerCode[] {
  const own = tabs.filter((tab) => tab.projectId === projectId);
  if (own.length === 0) return [];
  const out: RemoveBlockerCode[] = ['ACTIVE_VIEWS'];
  const push = (code: RemoveBlockerCode): void => {
    if (!out.includes(code)) out.push(code);
  };
  for (const tab of own) {
    if (tab.dirty) push('DIRTY');
    if (tab.saving) push('SAVING');
    if (tab.documentState === 'CONFLICT') push('CONFLICT');
    if (tab.documentState === 'OUTCOME_UNKNOWN' || tab.lastStatus === 'UNKNOWN') push('OUTCOME_UNKNOWN');
  }
  return out;
}

const STALE_MESSAGE = '工作区已切换，本次移除结果未回填';
const UNKNOWN_MESSAGE =
  '无法确认本次移除是否生效：已按操作编号查询并重新读取项目列表，请人工核对（不会自动重试移除）';

/** 用 crypto.randomUUID 生成幂等键；不可用时退回时间戳+随机数（仍是唯一串）。 */
function defaultNewOpId(): string {
  try {
    const c = globalThis.crypto as { randomUUID?: () => string } | undefined;
    if (c?.randomUUID) return `op-${c.randomUUID()}`;
  } catch {
    /* 落到下面的兜底 */
  }
  return `op-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function createProjectRemover<Handle = unknown>(
  host: RemoveProjectHost<Handle>,
): ProjectRemover<Handle> {
  /**
   * 同一次移除只允许一个在途提交。
   *
   * 双重确认（手快点了两次、或模态重新渲染后再点一次）必须复用同一次提交：
   * 既不能并发发出多个 remove，也不能用同一个 opId 提交两次（Host 会按
   * "opId 已被占用"拒绝，界面反而会显示一次莫名的失败）。
   */
  const inflight = new Map<string, Promise<RemoveUiResult>>();

  /**
   * 结果不明（响应丢失 / 断线 / 5xx）时的收敛路径。
   *
   * 只有一个动作序列，**绝不重发 remove**：
   * 1. 用提交前落定的 opId 做**一次**只读证据查询；
   * 2. 证据命中且归属本项目 → 判为已移除（`configPersisted` 记为未知）；
   * 3. 否则只读刷新项目列表，返回 unknown 并提示人工核对。
   */
  const reconcileUnknown = async (
    projectId: string,
    opId: string,
    epoch: number,
  ): Promise<RemoveUiResult> => {
    const op = await host.port.queryRemovalOp(opId).catch(
      (): RemovalOpOutcome => ({
        status: 'REJECTED',
        errorCode: null,
        message: '查询失败',
        httpStatus: 0,
      }),
    );
    if (!host.isCurrent(epoch)) return { kind: 'unknown', projectId, message: STALE_MESSAGE };

    // 归属必须对上：别的项目（甚至上一次事务）的 revoked 不能算成这次移除
    if (op.status === 'APPLIED' && op.outcome === 'revoked' && op.projectId === projectId) {
      host.onRemoved(projectId);
      return { kind: 'removed', projectId, configPersisted: null };
    }

    try {
      const projects = await host.port.listProjects();
      if (host.isCurrent(epoch)) host.onProjects(projects);
    } catch {
      /* 刷新失败也照样返回 unknown：不能因为刷新失败就谎报成功 */
    }
    return { kind: 'unknown', projectId, message: UNKNOWN_MESSAGE };
  };

  const runRemove = async (
    projectId: string,
    onMutate?: (handle: Handle | undefined) => void,
  ): Promise<RemoveUiResult> => {
    const start = host.identity();
    if (start.mode !== 'live') {
      return { kind: 'unsupported', message: '演示模式没有真实项目，无法移除' };
    }
    /**
     * 本地危险状态（R2-02）：**先于**任何请求。
     *
     * Host 的 `activeViews` 在重启后归零，但界面里可能还挂着从未落盘的 buffer。
     * 这里直接拒绝，既不发 remove，也不生成 opId——零副作用，草稿字节原样保留。
     * Host 前检说 `allowed: true` 也不能覆盖这一条。
     */
    const local = host.localBlockers?.(projectId) ?? [];
    if (local.length > 0) {
      return { kind: 'blocked', projectId, blockedBy: [...local], state: 'LOCAL' };
    }
    const epoch = start.epoch;
    // 幂等键在**提交前**落定：这样结果丢失后仍能按它查询持久证据
    const opId = host.newOpId();

    /*
     * 真实提交之前同步作废可信成员证据（TASK-3E-4 §9.1）。
     *
     * 放在这里而不是动作入口：本地阻断、Demo、能力不足等零提交路径都在上面返回了，
     * 那些路径一个请求都没发，界面成员集合也没变，作废它们只会白白丢掉有效证据。
     *
     * 票据就地交给这次调用自己的 `onMutate`（DR02）：它只属于本次事务，
     * 不会被别的（并行的 / 后来的）移除领走，也不会留在任何共享槽位里。
     */
    const handle = host.beforeRemove?.(projectId);
    onMutate?.(handle);

    let result: RemoveProjectOutcome;
    try {
      result = await host.port.removeProject(projectId, opId);
    } catch {
      // 断线 / AbortError / 请求超时：一律按"结果不明"收敛，
      // 绝不把异常抛给界面（否则模态会永久停在"正在移除…"）
      return reconcileUnknown(projectId, opId, epoch);
    }

    // 提交期间用户切走：不把结果写进新工作区（也不清缓存）
    if (!host.isCurrent(epoch)) return { kind: 'unknown', projectId, message: STALE_MESSAGE };

    if (result.status === 'APPLIED') {
      host.onRemoved(result.projectId);
      return { kind: 'removed', projectId: result.projectId, configPersisted: result.configPersisted };
    }
    if (result.status === 'ABORTED') {
      return { kind: 'blocked', projectId, blockedBy: result.blockedBy, state: 'ACTIVE' };
    }

    // ---- REJECTED：可能是超时 / 5xx / 未知；绝不据此断言"已移除"，也绝不自动重试 ----
    if (result.httpStatus === 501) {
      return { kind: 'unsupported', message: result.message || '当前运行模式不支持移除项目' };
    }

    // 提交已被 Host 明确拒绝且**零变更**（opId 冲突 / 项目已不存在等）：
    // 这类结论不需要查证据，也不该刷新列表把界面改成"好像成功过"。
    if (
      result.errorCode === 'ERR_OP_ID_CONFLICT' ||
      result.errorCode === 'ERR_PROJECT_NOT_FOUND' ||
      result.httpStatus === 400 ||
      result.httpStatus === 409
    ) {
      return { kind: 'failed', message: result.message || UNKNOWN_MESSAGE };
    }

    return reconcileUnknown(projectId, opId, epoch);
  };

  return {
    precheck(projectId) {
      return host.port.removalPrecheck(projectId);
    },

    remove(projectId, onMutate) {
      const existing = inflight.get(projectId);
      // 单飞：第二个等待者共享同一次提交，**不**重新领票（DR02 / §9.3）
      if (existing) return existing;
      const task = runRemove(projectId, onMutate).finally(() => {
        // 事务结束后立即摘除：下一次确认是**新**操作，必须重新提交
        // （不能缓存已完成的结果，否则第二次移除会被误判成"仍在执行"）
        inflight.delete(projectId);
      });
      inflight.set(projectId, task);
      return task;
    },
  };
}

/* ------------------------------------------------------------------ */
/* 动作装配：一次装配 = 一个编排器实例（R2-03）                          */
/* ------------------------------------------------------------------ */

/**
 * `actions.removeProject` 的宿主依赖。
 *
 * 比 `RemoveProjectHost` 多两件事——**移除成功之后**的收尾：
 * 摘要同步与用户提示。这两步必须和 remove 属于同一次操作，否则界面会出现
 * "已移除"但恢复记录还挂在旧摘要上的中间态。
 */
export interface RemoveProjectActionHost<Handle = unknown> extends RemoveProjectHost<Handle> {
  /** 按当前工作区身份刷新摘要（R1-03 / R2-01）；`undefined` 表示不做。 */
  syncIdentity?(epoch: number): Promise<IdentitySyncOutcome>;
  /** 给界面的提示（成功 / 待核对）。 */
  notify?(message: string): void;
}

export interface RemoveProjectAction {
  precheck(projectId: string): Promise<RemovalPrecheckOutcome | { status: 'REJECTED'; errorCode: string | null; message: string; httpStatus: number }>;
  /** 本地危险状态（供确认框提前展示；不是放行凭据）。 */
  localBlockers(projectId: string): RemoveBlockerCode[];
  remove(projectId: string): Promise<RemoveUiResult>;
}

/** 成功提示的措辞：不夸大"配置已保存"，也不隐瞒"已撤销"。 */
export function removalNotice(
  result: Extract<RemoveUiResult, { kind: 'removed' }>,
  synced: IdentitySyncOutcome | null,
): string {
  const base =
    result.configPersisted === true
      ? '已从工作台移除该项目（磁盘文件未改动）'
      : result.configPersisted === false
        ? '已移除该项目（撤销已生效，配置补写待完成；磁盘文件未改动）'
        : '已移除该项目（已按操作编号核对：撤销生效；磁盘文件未改动）';
  return synced !== null && synced.status === 'pending' ? `${base}；工作区身份待同步` : base;
}

/**
 * 装配 `actions.removeProject`（Provider 用它，测试也走这条路径）。
 *
 * **生命周期**：一个实例 = 一张在途表。Provider 必须把它放进稳定作用域
 * （`useMemo(() => …, STABLE_DEPS)`），否则每次点击都会新建一个编排器，
 * 单飞形同虚设——并发确认会各自发一次 remove。
 *
 * 在途表放在**最外层**（R2E E-02）：一次移除并不止"发 remove 等响应"，
 * 后面还有**身份同步**（新 `workspaceKey` 的健康检查）。Host 已经 APPLIED、
 * 而健康检查还 pending 的这段窗口仍属于**同一次操作**——此时若再确认一次，
 * 哪怕 remove 本身已经结束，也绝不能重开一次事务（会多一个 opId、多一条
 * 墓碑、多一次状态清理）。因此表覆盖到整笔操作结束为止。
 */
export function createRemoveProjectAction<Handle = unknown>(
  host: RemoveProjectActionHost<Handle>,
): RemoveProjectAction {
  const remover = createProjectRemover<Handle>(host);
  /** 项目 id → **整笔操作**（含身份同步）。完成后立即摘除，不缓存结论。 */
  const inflight = new Map<string, Promise<RemoveUiResult>>();

  const run = async (projectId: string): Promise<RemoveUiResult> => {
    // 代次在**动作开始时**捕获：后面的身份探测据此判断"还是不是同一个工作区"
    const epoch = host.identity().epoch;
    let report: RemoveMutationReport | null = null;
    /**
     * 本次事务**自己的**业务票据（DR02）。
     *
     * 它在真实 remove 请求之前由内层领取（零提交路径不会领），通过本次调用的
     * 闭包交到这里；整笔操作（含身份同步）收尾时带着它结算。全程不经过任何
     * 共享槽位，所以"旧操作完成消费新操作票据"在结构上不可能发生。
     */
    const mine: { value: Handle | undefined } = { value: undefined };
    try {
      const result = await remover.remove(projectId, (handle) => {
        mine.value = handle;
      });

      const synced =
        (result.kind === 'removed' || result.kind === 'unknown') && host.syncIdentity
          ? await host.syncIdentity(epoch)
          : null;

      if (result.kind === 'removed') {
        host.notify?.(removalNotice(result, synced));
      } else if (result.kind === 'unknown') {
        host.notify?.(result.message);
      }
      report = {
        projectId,
        result,
        // 只有真的落定才算同步成功：`pending`（身份待同步）与 `stale`（已换工作区）都不算
        identitySynced: synced !== null && (synced.status === 'updated' || synced.status === 'unchanged'),
      };
      return result;
    } catch (error) {
      report = { projectId, result: null, identitySynced: false };
      throw error;
    } finally {
      // 收敛后一定报告：漏报会让业务计数永久 +1，之后所有核验都被静默跳过
      if (report !== null) host.afterRemove?.(mine.value, report);
    }
  };

  return {
    precheck(projectId) {
      return remover.precheck(projectId);
    },

    localBlockers(projectId) {
      return [...(host.localBlockers?.(projectId) ?? [])];
    },

    remove(projectId) {
      const existing = inflight.get(projectId);
      if (existing) return existing;
      const task = run(projectId);
      inflight.set(projectId, task);
      // 只摘除自己那一条：整笔操作（含身份同步）结束后，下一次确认才是新操作。
      // 用 then 的两个分支而不是 finally，避免派生出未处理的 rejection。
      const settle = (): void => {
        if (inflight.get(projectId) === task) inflight.delete(projectId);
      };
      task.then(settle, settle);
      return task;
    },
  };
}

export { defaultNewOpId };
