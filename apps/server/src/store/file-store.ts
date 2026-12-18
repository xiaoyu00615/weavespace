import {bindOwnedBootstrapReader,captureOwnedReadRoot,type ReadWithOwnedStore} from './owned-bootstrap-reader.ts';
/**
 * 真实 ProjectStore v2（UX-02B-02）。
 *
 * 磁盘权威 = **墓碑日志 ∪ 配置**（ADR-022 §3.2）。内存只是它的一次投影。
 *
 * 两种提交点刻意不同（ADR-022 §4.0）：
 * - 添加/重命名：配置 `rename` 成功即提交 → 失败零变更；
 * - 移除：墓碑 `fsync` 成功即提交 → 之后配置补写失败只降级为
 *   `REVOKED_PENDING_CONFIG`，**不回滚、不重新授权**。
 *
 * 明确的能力边界（不得宣称超出以下范围）：
 * - Windows 上 `fsync(文件)` + `rename` 是"尽可能原子"的落盘，不是事务性文件系统语义；
 *   目录项本身无法 fsync，因此**不保证断电后 rename 一定可见**。这属于已知限制，
 *   而不是"已保证原子性"；
 * - 单实例锁只防同机双写（`workspace.lock`），不是分布式锁；
 * - 本模块不删除/移动任何项目目录内容。
 */
import { randomUUID } from 'node:crypto';
import {openOwnedDiagnosticHistory} from '../diagnostic-history-native.ts';
import type {DiagnosticHistoryPort} from '../../../../packages/observability/diagnostic-history-store.ts';
import { hostname } from 'node:os';
import { join, resolve } from 'node:path';
import { ERROR_CODES } from '../../../../packages/contracts/index.ts';
import { sameEntryPath } from '../../../../packages/storage/entry-name.ts';
import { matchRecord, parseStoredIdentity } from '../../../../packages/storage/exact-identity.ts';
import {
  BACKUP_FILE,
  CONFIG_FILE,
  LOCK_FILE,
  LOG_FILE,
  StoreIoError,
  createNodeStoreIo,
  type StoreIo,
} from './io.ts';
import {
  MAX_HIDDEN_ENTRIES,
  MAX_METADATA_ENTRIES,
  MAX_TRASH_RECORDS,
  MAX_TRASH_UNRESOLVED,
  TRASH_UNRESOLVED_STATES,
  parseConfig,
  serializeConfig,
  type ConfigHiddenEntry,
  type ConfigMetadataEntry,
  type ConfigRevokedEntry,
  type ConfigState,
  type ConfigTrashEntry,
  type ParsedConfig,
  type TrashState,
} from './config.ts';
import { appendRevocation, headerLine, readLog, type LogReadResult } from './revocation-log.ts';
import type {
  ConfigSource,
  OpEvidence,
  OpOutcome,
  StoreIntegrity,
  StoreLoadState,
  StoreRevokeReceipt,
  StoredProjectRecord,
} from './types.ts';

export interface FileStoreOptions {
  /** 托管存储目录（`--workspace-store` 指向的目录）。 */
  readonly dir: string;
  /** 仅测试注入：替换 I/O 层以复现崩溃点。 */
  readonly io?: StoreIo;
  readonly clock?: () => Date;
  /** Trusted internal opt-in; not a CLI flag or exposed Host API. */
  readonly enableOwnedReadAuthority?: boolean;
}

/**
 * 允许落盘的授权来源；只有 `os-dialog`（本机选择器）会被 Runtime 当作可信凭据。
 * 未知来源一律拒绝写入，避免"某种字符串"被误读成授权。
 */
const KNOWN_GRANT_SOURCES: readonly string[] = ['os-dialog', 'unspecified'];
/** Parse historical raw keys without normalizing or rewriting them. */
function matchStoredIdentity(stored: unknown, current: unknown) {
  const currentParsed = parseStoredIdentity(current);
  if (currentParsed.kind !== 'exact' && currentParsed.kind !== 'legacy-safe') {
    return { kind: 'unprovable' as const, reason: 'current-identity-unusable' as const };
  }
  return matchRecord(parseStoredIdentity(stored), { dev: currentParsed.dev, ino: currentParsed.ino });
}

function isUsableStoredIdentity(value: unknown): boolean {
  const parsed = parseStoredIdentity(value);
  return parsed.kind === 'exact' || parsed.kind === 'legacy-safe';
}

function isExactCurrentIdentity(value: unknown): boolean {
  return parseStoredIdentity(value).kind === 'exact';
}

function requireExactCurrentIdentity(value: unknown, message: string): void {
  if (!isExactCurrentIdentity(value)) {
    throw domainError(ERROR_CODES.ERR_ENTRY_IDENTITY_UNVERIFIED, message);
  }
}

export interface FileProjectStore {
  readonly durability: 'durable';
  /** Internal-only diagnostic capability derived from this Store's actual lock. */
  openDiagnosticHistory?(): DiagnosticHistoryPort|undefined;
  readWithOwnedStore?: ReadWithOwnedStore;
  load(): readonly StoredProjectRecord[];
  loadState(): StoreLoadState;
  /** 历史签发集合（含已撤销）：Runtime 重启时继承，保证 id 不复用。 */
  issuedIds(): readonly string[];
  commitAdd(entry: StoredProjectRecord & { readonly opId: string }): Promise<void>;
  commitRename(input: { projectId: string; name: string; opId: string }): Promise<void>;
  commitRevoke(input: { projectId: string; opId: string }): Promise<StoreRevokeReceipt>;
  /**
   * 该项目的隐藏记录（只读内存投影，按路径升序）。
   *
   * 只返回属于**现存项目**的记录：项目被撤销后其记录不再对外可见
   * （撤销时也会从配置里清掉，这里兜住"墓碑已生效、配置尚未补写"的中间态）。
   */
  hiddenOf(projectId: string): readonly ConfigHiddenEntry[];
  /**
   * 写入 / 删除一条隐藏记录（UX-02C-03-P1）。
   *
   * 语义：
   * - `hidden: true` → 新记录写精确身份；唯一匹配的 safe 历史记录保留原始 raw key；
   *   unsafe/invalid 历史不可自动接管；已证明不同对象时遵循显式 hide 操作替换；
   * - `hidden: false` → 显式删除该路径记录，不要求对象仍存在或身份可读；
   * - 幂等时**不写盘、不推进 `commitSeq`**，返回 `changed: false`。
   *
   * 失败语义：配置写入是唯一的提交点，写不进去就抛 `ERR_PERSIST_FAILED`，
   * 内存投影保持原样 —— 绝不出现"接口说成功、重启后记录没了"。
   */
  commitHidden(input: {
    projectId: string;
    path: string;
    rootToken?: string;
    identity?: string;
    hidden: boolean;
    at?: string;
  }): Promise<{ changed: boolean }>;
  /**
   * **只更新**已存在记录的对象身份（UX-02C-03-P1-R1）。
   *
   * 为什么不能复用 `commitHidden({hidden:true})`：那条路径在"记录已不存在"时
   * 会**追加**一条新记录。保存后的身份刷新如果走它，用户在刷新等待期间点了
   * "取消隐藏"，就会被这次迟到的刷新重新创建出来（复审 R1-03）。
   *
   * 因此这里是一个条件提交（CAS）：
   * - 记录不存在 → `skipped-missing`，**绝不创建**；
   * - `expectIdentity` 按原始 raw key 做 CAS；unsafe/invalid 旧身份返回 `skipped-conflict`；
   * - 新身份必须是本次保存产生的精确身份；
   * - 旧身份与新身份逻辑匹配时 `unchanged`，保留旧 raw key，不因编码升级而重写；
   * - 只有已证明 mismatch 时才原子写入新身份，`commitSeq + 1`。
   *
   * 写盘失败抛 `ERR_PERSIST_FAILED`，内存投影保持原样。
   */
  commitHiddenUpdate(input: {
    projectId: string;
    path: string;
    rootToken: string;
    identity: string;
    /** 调用方读取记录时看到的身份；用于拒绝"针对旧记录的迟到刷新"。 */
    expectIdentity: string;
  }): Promise<{
    changed: boolean;
    outcome: 'updated' | 'unchanged' | 'skipped-missing' | 'skipped-conflict';
  }>;
  /**
   * 该项目的资源元数据（只读内存投影，按 `path` 升序）。
   *
   * 只返回属于**现存项目**的记录：项目撤销后其元数据不再对外可见
   * （撤销时也会从配置里清掉，这里兜住"墓碑已生效、配置尚未补写"的中间态）。
   */
  metadataOf(projectId: string): readonly ConfigMetadataEntry[];
  /**
   * 写入一条资源元数据（UX-02C-04 / R1-01）。**三态**语义，每个字段独立：
   * - `undefined` → 保持原值（本次不改这一项）；
   * - `null`（`tags` 为 `[]`）→ 清除这一项；
   * - 其它值 → 设置为该值（调用方已做过规范化与校验）。
   *
   * 增量合并的**前置条件**是完整项目/根/路径范围内恰有一条可证明的逻辑身份匹配：
   * 匹配时保留该行原始 raw identity key；不匹配或不可证的历史行不参与字段合并，也不会被覆盖。
   * 多条逻辑匹配候选是冲突，不选择首条、不自动合并。
   *
   * 写入后三个字段全空的记录会被**删除**，不保留空壳：
   * "没有标注"只有一种表示，否则界面与配置会出现两种等价的空状态。
   *
   * `path === ''` 只用于项目根展示项，此时 `identity` 必须等于 `rootToken`
   * （根没有 `dev:ino` 意义上的对象身份，根令牌就是它的身份）。
   *
   * 内容没有变化时不写盘、不推进 `commitSeq`，返回 `changed: false`。
   * 写不进去抛 `ERR_PERSIST_FAILED`，内存投影保持原样。
   */
  commitMetadata(input: {
    projectId: string;
    path: string;
    rootToken: string;
    identity: string;
    alias?: string | null;
    tags?: readonly string[];
    color?: string | null;
    at?: string;
  }): Promise<{ changed: boolean; entry: ConfigMetadataEntry | null }>;
  /**
   * 删除**某一个对象**的元数据记录（幂等）。
   *
   * 与 `commitMetadata` 的"清除某一项"不同：它把整条记录删掉，
   * 因此**不要求对象仍然存在**（外部删掉文件后仍要能把标注清干净）。
   *
   * 必须给 `rootToken` 与当前精确身份。只删除完整范围内唯一可证明匹配的原始记录；
   * 其它历史行保留，多条匹配或当前身份不可证时安全 no-op。根路径仍按 rootToken 比较。
   */
  commitMetadataClear(input: {
    projectId: string;
    path: string;
    rootToken: string;
    identity: string;
  }): Promise<{ changed: boolean }>;
  /**
   * 清理一条路径上**已失效**的记录（幂等）。
   *
   * `currentIdentity` 是 Host 刚刚核验出的精确当前身份（明确不存在时为 `null`）。
   * 只删可证明 mismatch 的历史行；明确 missing 时只删可用 exact/legacy-safe 行。
   * unsafe/invalid 历史及不可证的当前身份均不得被折叠成 mismatch。其它路径完全不动。
   */
  commitMetadataClearStale(input: {
    projectId: string;
    path: string;
    rootToken: string;
    currentIdentity: string | null;
  }): Promise<{ changed: boolean; removed: number }>;
  /**
   * 真实改名 / 移动成功后迁移元数据路径（UX-02C-04 / 契约 C3，R1-02 重写）。
   *
   * 调用方**必须**已经逐条核验过目标位置的对象身份：`moves` 里每一项都是
   * "这个身份的记录从 `from` 搬到 `to`"。因此这里不再按路径前缀猜任何东西。
   *
   * 语义：
   * - 只改 `path`，`rootToken` / `identity` 原样保留（对象没变，只是换了位置）；
   * - 不碰 `moves` 之外的任何记录——包括目标路径上另一身份的历史记录；
   * - 目标路径存在逻辑匹配或不可证候选时，源与目标双方都保留并跳过迁移；
   * - 不自动合并、去重或删除不同 raw key 的历史；
   * - 没有唯一可证源记录或没有可安全迁移的记录时 `changed: false`（不写盘）。
   */
  commitMetadataRelocate(input: {
    projectId: string;
    rootToken: string;
    moves: readonly { readonly from: string; readonly to: string; readonly identity: string }[];
  }): Promise<{ changed: boolean; moved: number }>;
  /**
   * 内容保存成功后把一条记录的对象身份换成**本次提交写入的那个对象**（R1-01）。
   *
   * 为什么必须有：工作区的保存是"临时文件 + rename"，**必然换 inode**。
   * 不刷新的话，用户标注一个文件、编辑并保存，记录立刻被判成 `rebound`，
   * 标注就从界面上消失了——而文件其实还是同一个文件。
   *
   * 与 `commitHiddenUpdate` 完全同构的 **update-only CAS**：
   * - 只更新已存在的记录，绝不创建；
   * - `expectIdentity` 是调用方读到的旧 raw key，用于原样 CAS，绝不规范化历史键；
   * - 新身份必须是本次保存产生的精确身份；
   * - 目标存在逻辑匹配或不可证记录 → `skipped-conflict`，双方均保留。
   */
  commitMetadataUpdateIdentity(input: {
    projectId: string;
    path: string;
    rootToken: string;
    identity: string;
    /** 调用方判定时看到的身份；用于拒绝迟到或被别人改过的刷新。 */
    expectIdentity: string;
  }): Promise<{
    changed: boolean;
    outcome: 'updated' | 'unchanged' | 'skipped-missing' | 'skipped-conflict';
  }>;
  /**
   * 该项目的回收记录（只读内存投影，按 `deletedAt` 倒序）。
   *
   * **不过滤已撤销项目**：撤销时清理记录等于让用户静默失去"文件还在回收区"这一
   * 事实（UX-02C-03-P2-01 §二.6）。调用方按需自行判断项目是否还活着。
   */
  trashOf(projectId: string): readonly ConfigTrashEntry[];
  /** 全部回收记录（含已撤销项目）：启动对账与体积统计用。 */
  trashAll(): readonly ConfigTrashEntry[];
  /** 按 opId 精确查询（跨项目唯一）。 */
  trashByOp(opId: string): ConfigTrashEntry | undefined;
  /**
   * 写入一条 **pending 意图**（UX-02C-03-P2-01）。
   *
   * 必须在磁盘移动**之前**提交：这是"移动成功但状态没提交"能被对账收敛的唯一依据。
   *
   * `opId` 是**全局**事务身份（不同项目共用一张表），因此重放必须核对完整归属：
   * `opId + projectId + rootToken + originalPath + identity` 全部相同才算同一次事务。
   * 任一项不符 → 抛 `ERR_OP_ID_CONFLICT`（绝不能"重放"成别人的那一次，
   * 否则 A 项目的记录会被 B 项目的移动结果覆盖）。
   *
   * 返回值必须带 `record`：调用方只有拿到已有记录才能核对归属，也才能按真实状态
   * 回应重试（pending ≠ 已回收）。
   */
  beginTrash(entry: ConfigTrashEntry): Promise<{
    changed: boolean;
    replayed: boolean;
    record: ConfigTrashEntry;
  }>;
  /**
   * 回收记录状态迁移（CAS）：只有**完整身份**匹配且当前状态 ∈ `expect` 时才写。
   *
   * 单凭 `opId` 更新是不够的：`opId` 在全局唯一但记录可能属于另一个项目、
   * 另一个根令牌或另一次同名文件操作。四条条件缺一不可，任一不符 → `skipped-conflict`
   * 且零写入（绝不"顺手"改掉别人的记录）。
   */
  commitTrashState(input: {
    opId: string;
    projectId: string;
    rootToken: string;
    originalPath: string;
    /** 记录当前应有的对象身份；用于拦住"读到旧身份、写回新对象"的错配。 */
    expectIdentity: string;
    expect: readonly TrashState[];
    next: TrashState;
    identity?: string;
    size?: number;
    restoredAt?: string;
    restoredTo?: string;
  }): Promise<{ changed: boolean; outcome: 'updated' | 'skipped-missing' | 'skipped-conflict' }>;
  queryOp(opId: string): OpOutcome;
  /** 证据 + 归属（只读磁盘）：`unknown` 时归属恒为 `null`。 */
  opEvidence(opId: string): OpEvidence;
  /**
   * 该 `opId` 是否已被持久证据占用（添加的 `createdByOp` 或撤销墓碑）。
   *
   * `opId` 是事务身份，不是可复用的关联字段：同一个编号不得代表两次变更。
   */
  opIdUsed(opId: string): boolean;
  /** 供 Runtime 在"持久化成功但内存提交失败"时降级（ADR-022 §4.4）。 */
  markDegraded(reason: string): void;
  close(): void;
}

function domainError(errorCode: string, message: string, extra?: Record<string, unknown>): Error {
  return Object.assign(new Error(message), { errorCode, ...extra });
}

/**
 * 配置里每一条撤销都必须在日志里有**同一行**的证据（projectId + opId + seq）。
 *
 * 只比较"日志最大序号"是不够的：日志被截断成"表头 + 较早的几条墓碑"时，
 * 最大序号可能仍然覆盖配置声明的最晚撤销，但中间/末尾的证据已经没了。
 * 反方向不做要求——墓碑允许领先配置一个序号（配置补写失败时的合法滞后）。
 */
function unmatchedRevocations(
  revoked: readonly ConfigRevokedEntry[],
  log: LogReadResult,
): ConfigRevokedEntry[] {
  if (revoked.length === 0) return [];
  if (log.status !== 'ok') return [...revoked];
  const present = new Set(log.entries.map((entry) => `${entry.seq}\u0000${entry.projectId}\u0000${entry.opId}`));
  return revoked.filter((entry) => !present.has(`${entry.revokedAtSeq}\u0000${entry.projectId}\u0000${entry.opId}`));
}

function commitError(commitState: 'not-committed' | 'unknown', cause: unknown): Error {
  return Object.assign(
    new Error(commitState === 'not-committed' ? '撤销未被持久化（确认未写入）' : '撤销写入结果不确定'),
    {
      errorCode: commitState === 'not-committed' ? ERROR_CODES.ERR_PERSIST_FAILED : ERROR_CODES.ERR_PROJECT_REVOKE_UNKNOWN,
      commitState,
      cause,
    },
  );
}

export function createFileProjectStore(options: FileStoreOptions): FileProjectStore {
  const io = options.io ?? createNodeStoreIo();
  const clock = options.clock ?? (() => new Date());
  const dir = resolve(options.dir);

  const CONFIG_PATH = join(dir, CONFIG_FILE);
  const BACKUP_PATH = join(dir, BACKUP_FILE);
  const LOG_PATH = join(dir, LOG_FILE);
  const LOCK_PATH = join(dir, LOCK_FILE);

  io.mkdirp(dir);

  // ---- 单实例锁（先于任何读写，避免两个写者交错）----
  const optInOwnedRead=options.enableOwnedReadAuthority===true&&!options.io;
  const ownedReadRoot=optInOwnedRead?captureOwnedReadRoot(dir):undefined;
  let closed = false;
  const lockReceipt = acquireLock();
  const ownedRead=optInOwnedRead?bindOwnedBootstrapReader(dir,LOCK_PATH,lockReceipt.payload,ownedReadRoot,()=>!closed):undefined;
  const lockToken=lockReceipt.token;
  let diagnosticPort:DiagnosticHistoryPort|undefined;

  let state: StoreLoadState;
  let current: ConfigState;
  let projects: readonly StoredProjectRecord[];

  function acquireLock(): {token:string;payload:string} {
    const token = randomUUID();
    const payload = JSON.stringify({
      pid: process.pid,
      host: hostname(),
      startedAt: clock().toISOString(),
      token,
    });
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        io.createExclusive(LOCK_PATH, payload);
        return {token,payload};
      } catch {
        const existing = io.readText(LOCK_PATH);
        if (!isStaleLock(existing)) {
          throw domainError(ERROR_CODES.ERR_STORE_LOCKED, '另一个 Host 正在写同一份工作区存储');
        }
        // 陈旧锁（持有进程已不存在 / 内容不可解析 / 文件刚被删除）→ 接管
        io.remove(LOCK_PATH);
      }
    }
    throw domainError(ERROR_CODES.ERR_STORE_LOCKED, '无法获取工作区存储锁');
  }

  function isStaleLock(text: string | undefined): boolean {
    if (text === undefined) return true;
    try {
      const parsed = JSON.parse(text) as { pid?: unknown };
      const pid = parsed.pid;
      if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) return true;
      if (pid === process.pid) return false;
      try {
        process.kill(pid, 0);
        return false;
      } catch (err) {
        return (err as NodeJS.ErrnoException).code === 'ESRCH';
      }
    } catch {
      return true;
    }
  }

  function releaseLock(): void {
    const text = io.readText(LOCK_PATH);
    if (text === undefined) return;
    try {
      const parsed = JSON.parse(text) as { token?: unknown };
      if (parsed.token === lockToken) io.remove(LOCK_PATH);
    } catch {
      io.remove(LOCK_PATH);
    }
  }

  // ---- 配置读写 ----

  function readPrimary(): ParsedConfig | undefined {
    const text = io.readText(CONFIG_PATH);
    return text === undefined ? undefined : parseConfig(text);
  }

  function readBackup(): ParsedConfig | undefined {
    const text = io.readText(BACKUP_PATH);
    return text === undefined ? undefined : parseConfig(text);
  }

  /**
   * 配置体积护栏：超过 `MAX_TRASH_RECORDS` 时，按时间淘汰**不再占用回收区文件**的
   * 终态记录（restored / aborted / missing）。仍在占用文件的记录（pending / stored /
   * restoring / conflicted）**永不**被淘汰——那等于静默丢掉用户的恢复能力。
   */
  function trimTrashHistory(trash: readonly ConfigTrashEntry[]): ConfigTrashEntry[] {
    if (trash.length <= MAX_TRASH_RECORDS) return [...trash];
    const freelist = new Set(['restored', 'aborted', 'missing']);
    const excess = trash.length - MAX_TRASH_RECORDS;
    const removable = trash
      .filter((entry) => freelist.has(entry.state))
      .slice()
      .sort((a, b) => (a.deletedAt < b.deletedAt ? -1 : a.deletedAt > b.deletedAt ? 1 : 0))
      .slice(0, excess);
    if (removable.length === 0) return [...trash];
    const drop = new Set(removable.map((entry) => entry.opId));
    return trash.filter((entry) => !drop.has(entry.opId));
  }

  /**
   * 原子写：tmp → fsync(tmp) → 备份当前主文件 → rename。
   *
   * 顺序按 ADR-022 §3.1 step 3：备份在 rename 之前，所以 `.bak` 永远是**上一份**
   * 已被替换的配置，而不是"新配置的副本"。
   */
  function writeConfigAtomic(next: ConfigState): void {
    const tmp = `${CONFIG_PATH}.tmp.${process.pid}.${randomUUID().slice(0, 8)}`;
    try {
      io.writeText(tmp, serializeConfig(next));
      io.fsyncPath(tmp);
      if (io.exists(CONFIG_PATH)) io.copyFile(CONFIG_PATH, BACKUP_PATH);
      io.rename(tmp, CONFIG_PATH);
    } catch (err) {
      io.remove(tmp);
      throw err;
    }
  }

  function materializeLogHeader(): void {
    io.appendText(LOG_PATH, headerLine());
    io.fsyncPath(LOG_PATH);
  }

  function toRecord(project: ConfigState['projects'][number]): StoredProjectRecord {    return {
      projectId: project.projectId,
      name: project.name,
      rootDir: project.rootDir,
      ...(project.canonicalRoot ? { canonicalRoot: project.canonicalRoot } : {}),
      ...(project.rootToken ? { rootToken: project.rootToken } : {}),
      ...(project.grantedAt ? { grantedAt: project.grantedAt } : {}),
      ...(project.grantSource ? { grantSource: project.grantSource } : {}),
      ...(project.createdByOp ? { createdByOp: project.createdByOp } : {}),
    };
  }

  /**
   * 加载与恢复（ADR-022 §3.2 的完整判定矩阵）。
   *
   * 顺序不可调换：先判配置来源，再判日志可证性，最后才决定"能不能授权"。
   * **配置 checksum 通过不足以授权**——它无法证明撤销集合完整。
   */
  function loadFromDisk(): {
    projects: readonly StoredProjectRecord[];
    config: ConfigState;
    state: StoreLoadState;
    logLastSeq: number;
  } {
    const primaryText = io.readText(CONFIG_PATH);
    const backupText = io.readText(BACKUP_PATH);
    const logText = io.readText(LOG_PATH);

    const primary = primaryText === undefined ? undefined : parseConfig(primaryText);
    const backup = primary === undefined && backupText !== undefined ? parseConfig(backupText) : undefined;
    const parsed = primary ?? backup;
    const configSource: ConfigSource = primary ? 'primary' : backup ? 'backup' : 'none';
    const notes: string[] = [];

    // ---- 首次初始化：配置与日志都不存在（该判定独立于其它分支）----
    if (primaryText === undefined && backupText === undefined && logText === undefined) {
      const initial: ConfigState = {
        version: 5,
        commitSeq: 0,
        issuedIds: [],
        revoked: [],
        projects: [],
        hidden: [],
        trash: [],
        metadata: [],
      };
      writeConfigAtomic(initial);
      materializeLogHeader();
      return {
        projects: [],
        config: initial,
        state: {
          integrity: 'OK',
          diskTrusted: true,
          mutationsAllowed: true,
          log: 'created',
          configSource: 'primary',
          commitSeq: 0,
          notes: ['首次初始化：已写入空配置与日志头'],
        },
        logLastSeq: 0,
      };
    }

    const log = readLog(logText);
    let logStatus: StoreLoadState['log'] = log.status;
    const commitSeq = parsed?.state.commitSeq ?? 0;
    const configRevoked: readonly ConfigRevokedEntry[] = parsed?.state.revoked ?? [];
    const coldStart = parsed !== undefined && commitSeq === 0 && configRevoked.length === 0;

    // 存在但为空的日志文件：内容已丢失，只有冷启动可以安全补头
    const logIsEmptyFile = log.status === 'ok' && !log.hasHeader;
    if (logIsEmptyFile && !coldStart) {
      logStatus = 'broken';
      notes.push('撤销日志文件存在但内容为空（内容丢失）');
    }

    let integrity: StoreIntegrity = 'RECOVERY_RESTRICTED';
    let diskTrusted = false;
    let mutationsAllowed = false;

    if (!parsed) {
      notes.push('配置不可用：主文件与备份均无法校验');
    } else if (logStatus === 'missing') {
      if (coldStart) {
        materializeLogHeader();
        logStatus = 'created';
        diskTrusted = true;
        mutationsAllowed = true;
        integrity = 'OK';
        notes.push('冷启动：无撤销历史，已重建日志头');
      } else {
        notes.push('撤销日志缺失，且配置声称存在变更历史：撤销集合不可证');
      }
    } else if (logStatus === 'broken') {
      notes.push(`撤销日志不可信：${log.reason ?? '未知原因'}`);
    } else {
      // 日志可读：逐条核对配置声明的撤销是否都有对应墓碑（projectId + opId + seq）
      const unmatched = unmatchedRevocations(configRevoked, log);
      if (unmatched.length > 0) {
        notes.push(
          `配置声明的 ${unmatched.length} 条撤销在日志中缺少对应墓碑（projectId/opId/seq 不匹配）：撤销集合不可证`,
        );
      } else if (log.lastSeq > commitSeq + 1) {
        notes.push(`日志序号(${log.lastSeq})领先配置(${commitSeq})超过一个，无法解释`);
      } else {
        diskTrusted = true;
        if (logIsEmptyFile) {
          materializeLogHeader();
          logStatus = 'created';
        }
        if (configSource === 'backup') {
          integrity = 'RECOVERY_RESTRICTED';
          mutationsAllowed = false;
          notes.push('主配置损坏，已回落备份：按日志并集恢复读写，禁止变更');
        } else {
          integrity = 'OK';
          mutationsAllowed = true;
          if (log.lastSeq === commitSeq + 1) notes.push('墓碑领先配置一个序号（REVOKED_PENDING_CONFIG），按墓碑补齐');
        }
      }
    }

    // ---- 撤销集合 = 日志前缀 ∪ config.revoked[]（墓碑压倒一切）----
    const revokedIds = new Set<string>();
    for (const entry of configRevoked) revokedIds.add(entry.projectId);
    for (const entry of log.entries) revokedIds.add(entry.projectId);

    const sourceProjects = parsed?.state.projects ?? [];
    const visible = sourceProjects
      .filter((project) => !revokedIds.has(project.projectId))
      .map((project) => toRecord(project));

    const issuedIds = new Set<string>(parsed?.state.issuedIds ?? []);
    for (const id of revokedIds) issuedIds.add(id);
    for (const project of visible) issuedIds.add(project.projectId);

    // 隐藏记录只保留"仍然存在的项目"：已撤销项目的记录在投影里直接丢弃，
    // 既不会让旧项目复活，也不会让配置在下次写入前一直带着无效条目。
    const hidden = (parsed?.state.hidden ?? []).filter(
      (entry) => !revokedIds.has(entry.projectId) && visible.some((project) => project.projectId === entry.projectId),
    );

    /**
     * 元数据与隐藏记录**同向**：它指向"当前根里某个路径上的某个对象"，
     * 项目没了既无法核验也无法展示，因此在加载期就按已撤销项目过滤。
     * （撤销提交时也会从配置里删掉，这里是"墓碑已生效、配置尚未补写"的兜底。）
     */
    const metadata = (parsed?.state.metadata ?? []).filter(
      (entry) => !revokedIds.has(entry.projectId) && visible.some((project) => project.projectId === entry.projectId),
    );

    /**
     * 回收记录**不过滤**已撤销项目（UX-02C-03-P2-01 §二.6）。
     *
     * 理由与隐藏记录正好相反：隐藏记录指向的是"当前根里的某个路径"，项目没了就毫无
     * 意义；回收记录指向的是".weavespace/trash 里还躺着一个文件"，文件没有随撤销消失。
     * 丢掉这条索引，用户就再也不知道自己删过什么、还能不能救回来。
     */
    const trash = parsed?.state.trash ?? [];

    const config: ConfigState = {
      version: 5,
      commitSeq,
      issuedIds: [...issuedIds],
      revoked: configRevoked,
      projects: visible.map((project) => ({
        projectId: project.projectId,
        name: project.name,
        rootDir: project.rootDir,
        ...(project.canonicalRoot ? { canonicalRoot: project.canonicalRoot } : {}),
        ...(project.rootToken ? { rootToken: project.rootToken } : {}),
        ...(project.grantedAt ? { grantedAt: project.grantedAt } : {}),
        ...(project.grantSource ? { grantSource: project.grantSource } : {}),
        ...(project.createdByOp ? { createdByOp: project.createdByOp } : {}),
      })),
      hidden,
      // 加载期的回收记录同样要"按已撤销项目过滤"吗？不。文件还在磁盘上，
      // 记录本身就是唯一的索引；撤销不清索引（见 commitRevoke 的说明）。
      trash,
      metadata,
    };

    return {
      projects: visible,
      config,
      state: { integrity, diskTrusted, mutationsAllowed, log: logStatus, configSource, commitSeq, notes },
      // 已验证的日志前缀（加载期看到的最后一行），运行期只允许往前走
      logLastSeq: log.status === 'ok' ? log.lastSeq : 0,
    };
  }

  const loaded = loadFromDisk();
  state = loaded.state;
  current = loaded.config;
  projects = loaded.projects;
  /**
   * 运行期已确认过的日志前缀上界：日志只允许增长，任何回退都是证据丢失。
   * 仅靠"日志最大序号与配置对账"抓不到这种情况（截断后配置仍可能自洽）。
   */
  let verifiedLastSeq = loaded.logLastSeq;

  function assertOpen(): void {
    if (closed) throw domainError(ERROR_CODES.ERR_COMMAND_INVALID, 'Store 已关闭');
  }

  /** 进入不可证状态：全局拒盘 + 禁止变更（不重建日志、不覆盖任何证据）。 */
  function enterRestricted(reason: string): void {
    state = {
      ...state,
      integrity: 'RECOVERY_RESTRICTED',
      diskTrusted: false,
      mutationsAllowed: false,
      notes: [...state.notes, reason],
    };
  }

  function restrict(reason: string): never {
    enterRestricted(reason);
    throw domainError(ERROR_CODES.ERR_STORE_RESTRICTED, reason);
  }

  /**
   * 读取撤销日志；I/O 不可完成时返回 `undefined`。
   *
   * **读取失败不等价于"没有日志"或"没有撤销"**：把它当成空结果，正是
   * "证据已经读不到、却继续往后追加"的入口。调用方必须据此进入不可证状态。
   * 注意错误信息里不带本机路径（StoreIoError 只记录阶段与错误码）。
   */
  function readLogSafe(): LogReadResult | undefined {
    let text: string | undefined;
    try {
      text = io.readText(LOG_PATH);
    } catch {
      return undefined;
    }
    return readLog(text);
  }

  /**
   * 写入前的日志可信性复核（P0-03 / R2 / R3）。
   *
   * 加载时可信不代表写入时仍可信：进程运行期间日志可能被删除、截断或改写。
   * 先复核再提交，避免"用一条伪造的完整链"覆盖掉丢失的撤销历史。
   *
   * 四条独立的证据检查（缺一不可）：
   * 1. 日志**能被读到**（读取抛错 → 不可证，不得当成空日志）；
   * 2. 日志本身可读（缺失/空文件/断裂 → 不可证）；
   * 3. 日志前缀不得回退到运行期已确认的位置之下；
   * 4. `config.revoked[]` 的每一条都要在日志里有 projectId + opId + seq 完全对应的墓碑。
   *
   * 只有**从未发生过事务**（`commitSeq === 0` 且无撤销）时，日志缺失/空文件才等价于
   * 首次初始化，允许补写日志头；一旦有历史，缺失/断裂/截断一律 fail-closed。
   */
  function revalidateLog(): LogReadResult {
    const log = readLogSafe();
    if (!log) restrict('写入前复核失败：撤销日志无法读取，拒绝继续提交');
    const hasHistory = current.commitSeq > 0 || current.revoked.length > 0;
    const emptyFile = log.status === 'ok' && !log.hasHeader;
    const lost = log.status === 'missing' && hasHistory;
    const corrupt = log.status === 'broken' || (emptyFile && hasHistory);

    if (lost || corrupt) restrict('写入前复核失败：撤销日志缺失或不可信，拒绝继续提交');

    // 前缀回退：日志只能增长。截断到表头（或丢掉尾部）都没有证据支持
    if (log.lastSeq < verifiedLastSeq) {
      restrict(
        `写入前复核失败：撤销日志前缀回退（已确认到 ${verifiedLastSeq}，当前只有 ${log.lastSeq}），拒绝继续提交`,
      );
    }

    // 逐条对账：截断成"表头 + 较早的墓碑"时，最大序号仍可能自洽，但证据已缺失
    const unmatched = unmatchedRevocations(current.revoked, log);
    if (unmatched.length > 0) {
      restrict(
        `写入前复核失败：配置声明的 ${unmatched.length} 条撤销在日志中缺少对应墓碑，拒绝继续提交`,
      );
    }

    // 日志领先配置超过一个序号：无法解释为"上一次移除的已知滞后"，按不一致处理
    if (log.lastSeq > current.commitSeq + 1) {
      restrict('写入前复核失败：撤销日志与配置序号不一致，拒绝写入');
    }

    if (log.status === 'missing' || emptyFile) {
      // 仅无历史事务的冷启动会走到这里：重建日志头不等于伪造证据
      materializeLogHeader();
      return { ...log, status: 'ok', hasHeader: true };
    }
    return log;
  }

  function assertMutationsAllowed(): LogReadResult {
    if (!state.mutationsAllowed || !state.diskTrusted) {
      throw domainError(ERROR_CODES.ERR_STORE_RESTRICTED, '存储处于受限状态，禁止变更（需重启或人工修复）');
    }
    return revalidateLog();
  }

  function assertProjectKnown(projectId: string): ConfigState['projects'][number] {
    const project = current.projects.find((entry) => entry.projectId === projectId);
    if (!project) throw domainError(ERROR_CODES.ERR_PROJECT_NOT_FOUND, `未注册的项目: ${projectId}`);
    return project;
  }

  /**
   * `opId` 的唯一归属（R1-02）。
   *
   * 依次在"配置里已登记的添加事务"、"配置里已声明的撤销"、"日志里的墓碑"里找。
   * 三处都要查：配置补写失败时墓碑只存在于日志，重启后仍必须认出这个编号被用过。
   */
  function opClaimant(
    opId: string,
    logNow?: LogReadResult,
  ): { projectId: string; kind: 'created' | 'revoked' } | null {
    const created = current.projects.find((project) => project.createdByOp === opId);
    if (created) return { projectId: created.projectId, kind: 'created' };
    const revoked = current.revoked.find((entry) => entry.opId === opId);
    if (revoked) return { projectId: revoked.projectId, kind: 'revoked' };
    const log = logNow ?? readLogSafe();
    if (log && log.status === 'ok') {
      const tomb = log.entries.find((entry) => entry.opId === opId);
      if (tomb) return { projectId: tomb.projectId, kind: 'revoked' };
    }
    return null;
  }

  /** `opId` 已被占用：明确拒绝（零变更），绝不能被当成"可重试的持久化失败"。 */
  function opConflictError(
    opId: string,
    claimant: { projectId: string; kind: 'created' | 'revoked' },
  ): Error {
    return Object.assign(
      new Error(
        `操作编号 ${opId} 已被项目 ${claimant.projectId} 的${claimant.kind === 'created' ? '添加' : '撤销'}事务占用`,
      ),
      { errorCode: ERROR_CODES.ERR_OP_ID_CONFLICT, opConflict: true },
    );
  }

  /**
   * 只读磁盘上的 `opId` 证据 + 归属（ADR-022 §7.1 / R1-02）。
   *
   * 结论必须**跨进程一致**：因此只看磁盘（配置主副 + 撤销日志），不看任何内存态。
   * 没有证据时归属恒为 `null`——绝不按"项目现在还在不在"猜归属或猜结果。
   *
   * 读不到磁盘时同样返回 `unknown`（"没有可核对的证据"），**不抛**：这个方法
   * 也会被撤销前的预检调用，抛出去会把"存储受限"变成一次莫名其妙的 I/O 异常。
   * 真正的 fail-closed 仍然发生在提交点——`commitRevoke` 在写盘前会重新做
   * `assertMutationsAllowed()`，那一步才把 `ERR_STORE_RESTRICTED` 交给调用方。
   */
  function opEvidenceOf(opId: string): OpEvidence {
    try {
      const primary = readPrimary();
      const parsed = primary ?? readBackup();
      if (parsed) {
        const created = parsed.state.projects.find((project) => project.createdByOp === opId);
        if (created) return { outcome: 'created', projectId: created.projectId };
        const revoked = parsed.state.revoked.find((entry) => entry.opId === opId);
        if (revoked) return { outcome: 'revoked', projectId: revoked.projectId };
      }
      const log = readLog(io.readText(LOG_PATH));
      if (log.status === 'ok') {
        const tomb = log.entries.find((entry) => entry.opId === opId);
        if (tomb) return { outcome: 'revoked', projectId: tomb.projectId };
      }
    } catch {
      // 磁盘暂时读不到：没有可核对的证据。提交点会按存储状态单独把关。
      return { outcome: 'unknown', projectId: null };
    }
    return { outcome: 'unknown', projectId: null };
  }

  function applyConfig(next: ConfigState): void {
    current = next;
    projects = next.projects.map((project) => toRecord(project));
  }

  return {
    durability: 'durable',
    ...(ownedRead?{readWithOwnedStore:ownedRead}:{}),
    openDiagnosticHistory(){
      if(closed||options.io)return undefined;
      if(!diagnosticPort)diagnosticPort=openOwnedDiagnosticHistory(dir,lockReceipt.payload);
      return diagnosticPort;
    },

    load() {
      assertOpen();
      return projects;
    },

    loadState() {
      return state;
    },

    async commitAdd(entry) {
      assertOpen();
      assertMutationsAllowed();
      if (entry.grantSource !== undefined && !KNOWN_GRANT_SOURCES.includes(entry.grantSource)) {
        // 非法来源不得落盘：它能被误读成"某种授权"，却永远不该换来权限
        throw domainError(ERROR_CODES.ERR_COMMAND_INVALID, `非法的授权来源: ${entry.grantSource}`);
      }
      if (current.issuedIds.includes(entry.projectId) || current.projects.some((p) => p.projectId === entry.projectId)) {
        // id 一旦签发（含已撤销）就永不复用；调用方必须重新签发
        throw domainError(ERROR_CODES.ERR_STORE_ID_REUSED, `projectId 已签发过，不得复用: ${entry.projectId}`);
      }
      const next: ConfigState = {
        version: 5,
        commitSeq: current.commitSeq + 1,
        issuedIds: [...current.issuedIds, entry.projectId],
        revoked: current.revoked,
        projects: [
          ...current.projects,
          {
            projectId: entry.projectId,
            name: entry.name,
            rootDir: entry.rootDir,
            ...(entry.canonicalRoot ? { canonicalRoot: entry.canonicalRoot } : {}),
            ...(entry.rootToken ? { rootToken: entry.rootToken } : {}),
            grantedAt: entry.grantedAt ?? clock().toISOString(),
            // 02B-03 起由本机选择器提供真实来源；本轮只有内部测试接线
            grantSource: entry.grantSource ?? 'unspecified',
            createdByOp: entry.opId,
          },
        ],
        hidden: current.hidden,
        trash: current.trash,
        metadata: current.metadata,
      };
      writeConfigAtomic(next);
      applyConfig(next);
      state = { ...state, commitSeq: next.commitSeq };
    },

    async commitRename(input) {
      assertOpen();
      assertMutationsAllowed();
      const project = assertProjectKnown(input.projectId);
      const next: ConfigState = {
        version: 5,
        commitSeq: current.commitSeq + 1,
        issuedIds: current.issuedIds,
        revoked: current.revoked,
        projects: current.projects.map((entry) =>
          entry.projectId === input.projectId ? { ...project, name: input.name } : entry,
        ),
        hidden: current.hidden,
        trash: current.trash,
        metadata: current.metadata,
      };
      writeConfigAtomic(next);
      applyConfig(next);
      state = { ...state, commitSeq: next.commitSeq };
    },

    async commitRevoke(input) {
      assertOpen();
      const logNow = assertMutationsAllowed();
      assertProjectKnown(input.projectId);

      // ---- opId 唯一归属：写任何字节之前就拒绝（R1-02）----
      // 同一个编号代表两次事务会让证据产生歧义：A 的撤销证据会被 B 认领。
      // 这里必须零变更——既不追加第二条墓碑，也不改动配置。
      const claimant = opClaimant(input.opId, logNow);
      if (claimant) throw opConflictError(input.opId, claimant);

      const seq = Math.max(current.commitSeq, logNow.lastSeq) + 1;
      const at = clock().toISOString();

      // ---- step 1：墓碑 + fsync（提交点）----
      //
      // 失败语义（ADR-022 §3.1.1 / §4.0）：
      // - 确认零字节写入 → `not-committed`，零变更、可重试；
      // - 行已完整可读但 fsync 未确认 → **重新 fsync 同一文件**（绝不重复追加墓碑）：
      //   成功才视为提交；仍失败 → `unknown`（目标项目拒盘，不恢复 ACTIVE）；
      // - 日志尾部损坏/消失 → 日志不可证 → 全局 fail-closed + `unknown`。
      try {
        appendRevocation(io, {
          dir,
          seq,
          projectId: input.projectId,
          opId: input.opId,
          at,
          prevHash: logNow.lastHash,
          needsHeader: !logNow.hasHeader,
        });
      } catch (err) {
        if (err instanceof StoreIoError && err.committedBytes === 0) {
          // 打开失败 / 0 字节写入：这是唯一能断言"没有落盘"的证据
          throw commitError('not-committed', err);
        }

        // 读取不到日志就无法核对：既不能判"未写入"，也不能判"已写入"
        const verify = readLogSafe();
        if (!verify) {
          // 撤销可能已经发生 → 保留 UNKNOWN；同时全局拒盘（不重建日志、不重复追加）
          enterRestricted('撤销写入结果不可判定：撤销日志无法读取，禁止全部磁盘访问');
          throw commitError('unknown', err);
        }
        if (verify.status !== 'ok') {
          // 尾部损坏或日志消失：撤销集合不再可证 —— 全局拒盘，且不得抛"未写入"
          enterRestricted('撤销写入结果不可判定：撤销日志无法核对，禁止全部磁盘访问');
          throw commitError('unknown', err);
        }

        const own = verify.entries.find(
          (entry) => entry.opId === input.opId && entry.projectId === input.projectId,
        );
        if (!own) {
          // 这一行确实没有出现（整行未写入）：可以按"未提交"处理
          throw commitError('not-committed', err);
        }

        // 行完整可读 ≠ 持久化已确认：只补 fsync，不重写、不追加
        try {
          io.fsyncPath(LOG_PATH);
        } catch (syncErr) {
          // 无法同步确认：保持 UNKNOWN。目标项目由 Runtime 拒盘，这里不恢复任何权限。
          state = {
            ...state,
            integrity: 'DEGRADED',
            mutationsAllowed: false,
            notes: [...state.notes, '撤销墓碑已写入但重新同步失败：持久化结论未知，拒绝后续变更'],
          };
          throw commitError('unknown', syncErr);
        }
      }

      verifiedLastSeq = Math.max(verifiedLastSeq, seq);

      // ---- step 3：补写配置（失败不回滚）----
      const next: ConfigState = {
        version: 5,
        commitSeq: seq,
        issuedIds: current.issuedIds,
        revoked: [...current.revoked, { projectId: input.projectId, revokedAtSeq: seq, opId: input.opId }],
        projects: current.projects.filter((project) => project.projectId !== input.projectId),
        // 项目已被撤销：它的隐藏记录随之作废（不删除任何磁盘文件，只是不再登记）
        hidden: current.hidden.filter((entry) => entry.projectId !== input.projectId),
        // 回收记录**故意保留**（UX-02C-03-P2-01 §二.6）：文件仍在 .weavespace/trash 里，
        // 删掉索引等于让用户静默失去"还能救回来"这一事实。入口由项目状态决定。
        trash: current.trash,
        metadata: current.metadata,
      };
      try {
        writeConfigAtomic(next);
        applyConfig(next);
        state = { ...state, commitSeq: seq };
        return { configPersisted: true };
      } catch {
        // 墓碑已生效：内存按已撤销推进，磁盘留给下次启动按墓碑补齐
        applyConfig(next);
        state = {
          ...state,
          integrity: 'DEGRADED',
          mutationsAllowed: false,
          notes: [...state.notes, '撤销已生效但配置补写失败（REVOKED_PENDING_CONFIG）'],
        };
        return { configPersisted: false };
      }
    },

    issuedIds() {
      return current.issuedIds;
    },

    hiddenOf(projectId) {
      if (!current.projects.some((project) => project.projectId === projectId)) return [];
      return current.hidden
        .filter((entry) => entry.projectId === projectId)
        .slice()
        .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    },

    async commitHidden(input) {
      assertOpen();
      assertMutationsAllowed();
      assertProjectKnown(input.projectId);
      if (typeof input.hidden !== 'boolean') {
        // 缺省绝不能默认成"取消隐藏"：那会让一次写错的调用悄悄清掉记录
        throw domainError(ERROR_CODES.ERR_COMMAND_INVALID, '必须显式声明 hidden');
      }

      const existing = current.hidden.find(
        (entry) => entry.projectId === input.projectId && sameEntryPath(entry.path, input.path),
      );

      if (!input.hidden) {
        // 显式取消隐藏是独立用户操作，不要求文件仍存在或身份仍可读。
        if (!existing) return { changed: false };
        const next: ConfigState = {
          version: 5,
          commitSeq: current.commitSeq + 1,
          issuedIds: current.issuedIds,
          revoked: current.revoked,
          projects: current.projects,
          hidden: current.hidden.filter((entry) => entry !== existing),
          trash: current.trash,
          metadata: current.metadata,
        };
        try {
          writeConfigAtomic(next);
        } catch (err) {
          throw Object.assign(new Error('取消隐藏未能写入工作区配置'), {
            errorCode: ERROR_CODES.ERR_PERSIST_FAILED,
            cause: err,
          });
        }
        applyConfig(next);
        state = { ...state, commitSeq: next.commitSeq };
        return { changed: true };
      }

      const rootToken = input.rootToken ?? '';
      const identity = input.identity ?? '';
      if (rootToken === '' || identity === '') {
        throw domainError(ERROR_CODES.ERR_COMMAND_INVALID, '缺少根令牌或对象身份，不能登记隐藏记录');
      }
      requireExactCurrentIdentity(identity, '当前 Provider 未提供可用的精确对象身份，不能登记隐藏记录');

      if (existing) {
        // An explicit hide may replace a proven-different old object at this path,
        // but it must not take over an unsafe/invalid historical record.
        if (!isUsableStoredIdentity(existing.identity)) {
          throw domainError(
            ERROR_CODES.ERR_ENTRY_IDENTITY_UNVERIFIED,
            '已有隐藏记录的历史身份不可证明；为保护原记录，本次隐藏未覆盖它',
          );
        }
        if (existing.rootToken === rootToken) {
          const comparison = matchStoredIdentity(existing.identity, identity);
          if (comparison.kind === 'match') {
            // Keep the original raw key; a safe legacy key is not rewritten just
            // because the current Provider now emits wsid1.
            return { changed: false };
          }
          if (comparison.kind === 'unprovable') {
            throw domainError(
              ERROR_CODES.ERR_ENTRY_IDENTITY_UNVERIFIED,
              '已有隐藏记录无法与当前对象建立可靠关系；本次隐藏未覆盖它',
            );
          }
        }
      }

      if (!existing && current.hidden.length >= MAX_HIDDEN_ENTRIES) {
        throw domainError(ERROR_CODES.ERR_COMMAND_INVALID, `隐藏记录已达上限（${MAX_HIDDEN_ENTRIES} 条）`);
      }

      const record: ConfigHiddenEntry = {
        projectId: input.projectId,
        path: input.path,
        rootToken,
        identity,
        hiddenAt: input.at ?? clock().toISOString(),
      };
      const next: ConfigState = {
        version: 5,
        commitSeq: current.commitSeq + 1,
        issuedIds: current.issuedIds,
        revoked: current.revoked,
        projects: current.projects,
        hidden: existing
          ? current.hidden.map((entry) => (entry === existing ? record : entry))
          : [...current.hidden, record],
        trash: current.trash,
        metadata: current.metadata,
      };
      try {
        writeConfigAtomic(next);
      } catch (err) {
        throw Object.assign(new Error('隐藏记录未能写入工作区配置'), {
          errorCode: ERROR_CODES.ERR_PERSIST_FAILED,
          cause: err,
        });
      }
      applyConfig(next);
      state = { ...state, commitSeq: next.commitSeq };
      return { changed: true };
    },

    /**
     * 只更新身份的 CAS 提交（UX-02C-03-P1-R1）。语义见接口注释：
     * 记录不存在 → 跳过而不是创建；预期身份不匹配 → 冲突而不是覆盖。
     *
     * 全程同步（`writeConfigAtomic` 内部无 await），因此与其它配置提交之间
     * 不存在"读旧值—写新值"的交错：要么这次提交先完成，要么后一次看到它的结果。
     */
    async commitHiddenUpdate(input) {
      assertOpen();
      assertMutationsAllowed();
      if (input.identity === '' || input.expectIdentity === '') {
        throw domainError(ERROR_CODES.ERR_COMMAND_INVALID, '缺少对象身份，不能刷新隐藏记录');
      }
      // 项目已经不在（撤销/移除）：记录在撤销时已被清理，这里同样是"没有可更新的记录"
      if (!current.projects.some((project) => project.projectId === input.projectId)) {
        return { changed: false, outcome: 'skipped-missing' as const };
      }
      const existing = current.hidden.find(
        (entry) => entry.projectId === input.projectId && sameEntryPath(entry.path, input.path),
      );
      if (!existing) return { changed: false, outcome: 'skipped-missing' as const };
      // 记录已经被换成另一次隐藏（根不同 / 身份不同）：这是"另一条记录"，不得覆盖
      if (existing.rootToken !== input.rootToken || existing.identity !== input.expectIdentity) {
        return { changed: false, outcome: 'skipped-conflict' as const };
      }
      if (!isUsableStoredIdentity(existing.identity) || !isExactCurrentIdentity(input.identity)) {
        return { changed: false, outcome: 'skipped-conflict' as const };
      }
      const identityComparison = matchStoredIdentity(existing.identity, input.identity);
      if (identityComparison.kind === 'match') {
        return { changed: false, outcome: 'unchanged' as const };
      }
      if (identityComparison.kind === 'unprovable') {
        return { changed: false, outcome: 'skipped-conflict' as const };
      }

      const record: ConfigHiddenEntry = { ...existing, identity: input.identity };
      const next: ConfigState = {
        version: 5,
        commitSeq: current.commitSeq + 1,
        issuedIds: current.issuedIds,
        revoked: current.revoked,
        projects: current.projects,
        hidden: current.hidden.map((entry) => (entry === existing ? record : entry)),
        trash: current.trash,
        metadata: current.metadata,
      };
      try {
        writeConfigAtomic(next);
      } catch (err) {
        // 写不进去 = 没生效：内存投影保持旧身份，调用方按"刷新失败"处理
        throw Object.assign(new Error('隐藏记录身份未能写入工作区配置'), {
          errorCode: ERROR_CODES.ERR_PERSIST_FAILED,
          cause: err,
        });
      }
      applyConfig(next);
      state = { ...state, commitSeq: next.commitSeq };
      return { changed: true, outcome: 'updated' as const };
    },

    metadataOf(projectId) {
      if (!current.projects.some((project) => project.projectId === projectId)) return [];
      return current.metadata
        .filter((entry) => entry.projectId === projectId)
        .slice()
        .sort((a, b) =>
          a.path === b.path
            ? a.identity === b.identity
              ? a.rootToken < b.rootToken
                ? -1
                : a.rootToken > b.rootToken
                  ? 1
                  : 0
              : a.identity < b.identity
                ? -1
                : 1
            : a.path < b.path
              ? -1
              : 1,
        );
    },

    /**
     * 写入一条资源元数据（UX-02C-04 / R1-01）。
     *
     * 三个字段各自三态（`undefined` 不改 / `null` 清除 / 值 设置），合并后的**整条**
     * 记录才是这次提交的结果。这样"只改颜色"不会把别的窗口刚写的标签覆盖回旧值——
     * 因为没传的字段根本不参与写入。
     *
     * D8：先在完整项目/根/路径范围内寻找唯一可证明的逻辑身份匹配。
     * - 唯一匹配时只更新该行，且保留原始 raw identity key；
     * - mismatch 与 unprovable 历史不参与字段合并，也不被覆盖；
     * - 多条逻辑匹配候选直接冲突，不能选择首条或自动合并。
     *
     * 全程同步：`writeConfigAtomic` 内部无 await，因此与其它配置提交之间不存在
     * "读旧值—写新值"的交错。
     */
    async commitMetadata(input) {
      assertOpen();
      assertMutationsAllowed();
      assertProjectKnown(input.projectId);
      if (input.rootToken === '' || input.identity === '') {
        throw domainError(ERROR_CODES.ERR_COMMAND_INVALID, '缺少根令牌或对象身份，不能登记资源元数据');
      }
      if (input.path === '' && input.identity !== input.rootToken) {
        throw domainError(ERROR_CODES.ERR_COMMAND_INVALID, '项目根元数据的身份必须是根令牌本身');
      }
      if (input.path !== '') {
        requireExactCurrentIdentity(input.identity, '当前 Provider 未提供精确对象身份，不能登记资源元数据');
      }

      const scoped = current.metadata.filter(
        (entry) =>
          entry.projectId === input.projectId &&
          sameEntryPath(entry.path, input.path) &&
          entry.rootToken === input.rootToken,
      );
      let existing: ConfigMetadataEntry | undefined;
      if (input.path === '') {
        existing = scoped.find((entry) => entry.identity === input.identity);
      } else {
        const matches = scoped.filter((entry) => matchStoredIdentity(entry.identity, input.identity).kind === 'match');
        if (matches.length > 1) {
          throw domainError(
            ERROR_CODES.ERR_METADATA_TARGET_CHANGED,
            '同一路径存在多条可证明属于当前对象的历史标注；为避免自动合并，本次编辑未写入',
          );
        }
        existing = matches[0];
      }

      // A unique logical match updates the original raw key. No match creates a
      // separate exact record; unrelated and unprovable history is never merged.
      const rawIdentity = existing?.identity ?? input.identity;
      const alias = input.alias === undefined ? existing?.alias : input.alias === null ? undefined : input.alias;
      const tags = input.tags === undefined ? (existing?.tags ?? []) : input.tags;
      const color =
        input.color === undefined
          ? existing?.color
          : input.color === null
            ? undefined
            : (input.color as ConfigMetadataEntry['color']);

      const empty = alias === undefined && tags.length === 0 && color === undefined;
      if (empty && !existing) return { changed: false, entry: null };

      const others = current.metadata.filter((entry) => entry !== existing);
      if (empty) {
        const next: ConfigState = {
          version: 5,
          commitSeq: current.commitSeq + 1,
          issuedIds: current.issuedIds,
          revoked: current.revoked,
          projects: current.projects,
          hidden: current.hidden,
          trash: current.trash,
          metadata: others,
        };
        try {
          writeConfigAtomic(next);
        } catch (err) {
          throw Object.assign(new Error('资源元数据未能写入工作区配置'), {
            errorCode: ERROR_CODES.ERR_PERSIST_FAILED,
            cause: err,
          });
        }
        applyConfig(next);
        state = { ...state, commitSeq: next.commitSeq };
        return { changed: true, entry: null };
      }

      if (!existing && current.metadata.length >= MAX_METADATA_ENTRIES) {
        throw domainError(ERROR_CODES.ERR_METADATA_LIMIT, `资源元数据已达上限（${MAX_METADATA_ENTRIES} 条）`);
      }

      const record: ConfigMetadataEntry = {
        projectId: input.projectId,
        path: input.path,
        rootToken: input.rootToken,
        identity: rawIdentity,
        ...(alias !== undefined ? { alias } : {}),
        tags: [...tags],
        ...(color !== undefined ? { color } : {}),
        updatedAt: input.at ?? clock().toISOString(),
      };

      if (
        existing &&
        existing.rootToken === record.rootToken &&
        existing.identity === record.identity &&
        existing.alias === record.alias &&
        existing.color === record.color &&
        existing.tags.length === record.tags.length &&
        existing.tags.every((tag, index) => tag === record.tags[index])
      ) {
        return { changed: false, entry: existing };
      }

      const next: ConfigState = {
        version: 5,
        commitSeq: current.commitSeq + 1,
        issuedIds: current.issuedIds,
        revoked: current.revoked,
        projects: current.projects,
        hidden: current.hidden,
        trash: current.trash,
        metadata: [...others, record],
      };
      try {
        writeConfigAtomic(next);
      } catch (err) {
        throw Object.assign(new Error('资源元数据未能写入工作区配置'), {
          errorCode: ERROR_CODES.ERR_PERSIST_FAILED,
          cause: err,
        });
      }
      applyConfig(next);
      state = { ...state, commitSeq: next.commitSeq };
      return { changed: true, entry: record };
    },

    /**
     * 删除**某一个对象**的元数据记录（R1-01）。
     *
     * 只按路径找记录是不够的：同一路径可能还留着别的对象的历史记录，
     * 按路径删除会把它们一起抹掉——那正是"清除当前对象"最不该发生的事。
     */
    async commitMetadataClear(input) {
      assertOpen();
      assertMutationsAllowed();
      const scoped = current.metadata.filter(
        (entry) =>
          entry.projectId === input.projectId &&
          sameEntryPath(entry.path, input.path) &&
          entry.rootToken === input.rootToken,
      );
      let matches: ConfigMetadataEntry[];
      if (input.path === '') {
        // Root metadata is keyed by rootToken, not an entry identity. A malformed
        // historical identity at this path is unprovable, not a stale mismatch.
        if (input.identity !== input.rootToken) return { changed: false };
        matches = scoped.filter((entry) => entry.identity === input.rootToken);
      } else {
        if (!isExactCurrentIdentity(input.identity)) return { changed: false };
        matches = scoped.filter((entry) => matchStoredIdentity(entry.identity, input.identity).kind === 'match');
      }
      // Clear exactly one proven raw record. Ambiguity is a safe no-op.
      if (matches.length !== 1) return { changed: false };
      const existing = matches[0]!;
      const next: ConfigState = {
        version: 5,
        commitSeq: current.commitSeq + 1,
        issuedIds: current.issuedIds,
        revoked: current.revoked,
        projects: current.projects,
        hidden: current.hidden,
        trash: current.trash,
        metadata: current.metadata.filter((entry) => entry !== existing),
      };
      try {
        writeConfigAtomic(next);
      } catch (err) {
        throw Object.assign(new Error('资源元数据未能从工作区配置中删除'), {
          errorCode: ERROR_CODES.ERR_PERSIST_FAILED,
          cause: err,
        });
      }
      applyConfig(next);
      state = { ...state, commitSeq: next.commitSeq };
      return { changed: true };
    },

    /**
     * 清理一条路径上的**失效记录**（R1-01 / R1-03）。
     *
     * 与 `commitMetadataClear` 的分工：那里删的是"当前对象那一条"，
     * 这里删的是"不再是当前对象的那些"。两者都只动给定路径，互不代劳。
     */
    async commitMetadataClearStale(input) {
      assertOpen();
      assertMutationsAllowed();
      const scoped = current.metadata.filter(
        (entry) =>
          entry.projectId === input.projectId &&
          entry.rootToken === input.rootToken &&
          sameEntryPath(entry.path, input.path),
      );

      let doomed: ConfigMetadataEntry[] = [];
      if (input.path === '') {
        // Root records use rootToken as a separate identity namespace. The
        // scoped rows already carry this rootToken; a different identity string
        // is malformed/unprovable history, not a proven mismatch. Never stale-
        // clear root metadata here; preserve it for explicit/manual resolution.
        return { changed: false, removed: 0 };
      } else if (input.currentIdentity === null) {
        // Only an explicit, confirmed absence can stale-clear usable history.
        // Unsafe/invalid legacy keys remain untouched because their ownership
        // cannot be reconstructed or safely declared obsolete.
        doomed = scoped.filter((entry) => isUsableStoredIdentity(entry.identity));
      } else {
        // Unsupported, opaque, unsafe, or malformed current values are not
        // evidence that any historical row is stale.
        if (!isExactCurrentIdentity(input.currentIdentity)) return { changed: false, removed: 0 };
        doomed = scoped.filter(
          (entry) => matchStoredIdentity(entry.identity, input.currentIdentity).kind === 'mismatch',
        );
      }

      if (doomed.length === 0) return { changed: false, removed: 0 };
      const drop = new Set(doomed);
      const next: ConfigState = {
        version: 5,
        commitSeq: current.commitSeq + 1,
        issuedIds: current.issuedIds,
        revoked: current.revoked,
        projects: current.projects,
        hidden: current.hidden,
        trash: current.trash,
        metadata: current.metadata.filter((entry) => !drop.has(entry)),
      };
      try {
        writeConfigAtomic(next);
      } catch (err) {
        throw Object.assign(new Error('失效的资源元数据未能从工作区配置中删除'), {
          errorCode: ERROR_CODES.ERR_PERSIST_FAILED,
          cause: err,
        });
      }
      applyConfig(next);
      state = { ...state, commitSeq: next.commitSeq };
      return { changed: true, removed: doomed.length };
    },

    /**
     * 结构变更成功后的路径迁移（UX-02C-04 / 契约 C3，R1-02 重写）。
     *
     * 这里**不再按路径前缀推断任何东西**：`moves` 是调用方逐条核验对象身份之后
     * 给出的"这个身份从哪搬到哪"。因此"旧对象的记录跟着新对象走"这类错误
     * 在类型上就表达不出来。
     *
     * 只改 `path`，`rootToken` / `identity` 原样保留——对象没变，只是换了位置。
     */
    async commitMetadataRelocate(input) {
      assertOpen();
      assertMutationsAllowed();

      const pathKey = (path: string): string => (process.platform === 'win32' ? path.toLowerCase() : path);
      const keyOf = (projectId: string, rootToken: string, path: string, identity: string): string =>
        `${projectId}\\u0000${rootToken}\\u0000${pathKey(path)}\\u0000${identity}`;

      // Moves identify the original raw record key. A logically equivalent
      // duplicate at the source makes the candidate ambiguous; do not pick one.
      const candidates: Array<{ readonly key: string; readonly move: (typeof input.moves)[number] }> = [];
      for (const move of input.moves) {
        if (move.from === '' || move.to === '' || sameEntryPath(move.from, move.to)) continue;
        if (!isUsableStoredIdentity(move.identity)) continue;

        const sourceRows = current.metadata.filter(
          (entry) =>
            entry.projectId === input.projectId &&
            entry.rootToken === input.rootToken &&
            sameEntryPath(entry.path, move.from) &&
            matchStoredIdentity(entry.identity, move.identity).kind === 'match',
        );
        if (sourceRows.length !== 1 || sourceRows[0]?.identity !== move.identity) continue;

        const destinationRows = current.metadata.filter(
          (entry) =>
            entry.projectId === input.projectId &&
            entry.rootToken === input.rootToken &&
            sameEntryPath(entry.path, move.to),
        );
        // A proven logical match or an unprovable row at the destination blocks
        // migration. Both raw records remain; Store never auto-merges history.
        const destinationBlocked = destinationRows.some(
          (entry) => matchStoredIdentity(entry.identity, move.identity).kind !== 'mismatch',
        );
        if (destinationBlocked) continue;

        candidates.push({ key: keyOf(input.projectId, input.rootToken, move.from, move.identity), move });
      }

      // Two requested source records may converge on one target path. If their
      // historical identities are equal or unprovable, neither is selected.
      const accepted = candidates.filter((candidate, index) => {
        const collisions = candidates.filter(
          (other, otherIndex) =>
            otherIndex !== index &&
            sameEntryPath(other.move.to, candidate.move.to) &&
            matchStoredIdentity(other.move.identity, candidate.move.identity).kind !== 'mismatch',
        );
        return collisions.length === 0;
      });
      const moveByKey = new Map(accepted.map(({ key, move }) => [key, move] as const));
      if (moveByKey.size === 0) return { changed: false, moved: 0 };

      const relocated: ConfigMetadataEntry[] = [];
      const kept: ConfigMetadataEntry[] = [];
      for (const entry of current.metadata) {
        const move =
          entry.projectId === input.projectId && entry.rootToken === input.rootToken
            ? moveByKey.get(keyOf(entry.projectId, entry.rootToken, entry.path, entry.identity))
            : undefined;
        if (!move) {
          kept.push(entry);
          continue;
        }
        relocated.push({ ...entry, path: move.to });
      }
      if (relocated.length === 0) return { changed: false, moved: 0 };

      const next: ConfigState = {
        version: 5,
        commitSeq: current.commitSeq + 1,
        issuedIds: current.issuedIds,
        revoked: current.revoked,
        projects: current.projects,
        hidden: current.hidden,
        trash: current.trash,
        metadata: [...kept, ...relocated],
      };
      try {
        writeConfigAtomic(next);
      } catch (err) {
        throw Object.assign(new Error('资源元数据路径未能随结构变更写入工作区配置'), {
          errorCode: ERROR_CODES.ERR_PERSIST_FAILED,
          cause: err,
        });
      }
      applyConfig(next);
      state = { ...state, commitSeq: next.commitSeq };
      return { changed: true, moved: relocated.length };
    },

    /**
     * 内容保存后的身份再绑定（R1-01）。与 `commitHiddenUpdate` 同一套 CAS 语义：
     * 只更新、不创建，任何一项对不上就如实回报 `skipped-*`。
     */
    async commitMetadataUpdateIdentity(input) {
      assertOpen();
      assertMutationsAllowed();
      if (input.identity === '' || input.expectIdentity === '') {
        throw domainError(ERROR_CODES.ERR_COMMAND_INVALID, '缺少对象身份，不能刷新资源标注');
      }
      // 项目已不在（撤销/移除）：记录随撤销被清理，这里同样是"没有可更新的记录"
      if (!current.projects.some((project) => project.projectId === input.projectId)) {
        return { changed: false, outcome: 'skipped-missing' as const };
      }
      if (input.path === '') return { changed: false, outcome: 'skipped-conflict' as const };
      const existing = current.metadata.find(
        (entry) =>
          entry.projectId === input.projectId &&
          sameEntryPath(entry.path, input.path) &&
          entry.rootToken === input.rootToken &&
          entry.identity === input.expectIdentity,
      );
      if (!existing) {
        // 没有"这一身份"的记录：可能是别人正在清理、或是另一条历史记录，一律不动
        return { changed: false, outcome: 'skipped-missing' as const };
      }
      if (!isUsableStoredIdentity(existing.identity) || !isExactCurrentIdentity(input.identity)) {
        return { changed: false, outcome: 'skipped-conflict' as const };
      }
      const identityComparison = matchStoredIdentity(existing.identity, input.identity);
      if (identityComparison.kind === 'match') return { changed: false, outcome: 'unchanged' as const };
      if (identityComparison.kind === 'unprovable') return { changed: false, outcome: 'skipped-conflict' as const };

      /*
       * 旧 raw key 与新精确身份逻辑匹配时，直接返回 `unchanged`，不得只因编码不同而重写历史键。
       * 目标路径出现逻辑匹配或不可证的另一条历史记录时，不能自动重绑。
       * 保守处理：不覆盖目标记录、不删除旧记录，返回 `skipped-conflict`。
       * 不抛错：调用方是**已经成功的正文保存**，刷新冲突绝不能反过来把正文保存说成失败。
       */
      const collision = current.metadata.some(
        (entry) =>
          entry !== existing &&
          entry.projectId === input.projectId &&
          sameEntryPath(entry.path, input.path) &&
          entry.rootToken === input.rootToken &&
          matchStoredIdentity(entry.identity, input.identity).kind !== 'mismatch',
      );
      if (collision) return { changed: false, outcome: 'skipped-conflict' as const };

      const record: ConfigMetadataEntry = { ...existing, identity: input.identity };
      const next: ConfigState = {
        version: 5,
        commitSeq: current.commitSeq + 1,
        issuedIds: current.issuedIds,
        revoked: current.revoked,
        projects: current.projects,
        hidden: current.hidden,
        trash: current.trash,
        metadata: current.metadata.map((entry) => (entry === existing ? record : entry)),
      };
      try {
        writeConfigAtomic(next);
      } catch (err) {
        throw Object.assign(new Error('资源标注的对象身份未能写入工作区配置'), {
          errorCode: ERROR_CODES.ERR_PERSIST_FAILED,
          cause: err,
        });
      }
      applyConfig(next);
      state = { ...state, commitSeq: next.commitSeq };
      return { changed: true, outcome: 'updated' as const };
    },

    trashOf(projectId) {
      return current.trash
        .filter((entry) => entry.projectId === projectId)
        .slice()
        .sort((a, b) => (a.deletedAt === b.deletedAt ? (a.opId < b.opId ? -1 : 1) : a.deletedAt < b.deletedAt ? 1 : -1));
    },

    trashAll() {
      return current.trash.slice();
    },

    trashByOp(opId) {
      return current.trash.find((entry) => entry.opId === opId);
    },

    /**
     * 写入 pending 意图（UX-02C-03-P2-01）。
     *
     * 顺序纪律：容量判定 → 同路径冲突判定 → 追加 → 原子落盘。任何一步失败都
     * **零变更**（内存投影与磁盘都不动），调用方据此可以安全地不做磁盘移动。
     */
    async beginTrash(entry) {
      assertOpen();
      assertMutationsAllowed();

      const existing = current.trash.find((row) => row.opId === entry.opId);
      if (existing) {
        // 幂等重放：必须核对**完整归属**。同一个 opId 被两个项目同时使用时，
        // 先到的项目写下记录，后到的项目绝不能"重放"成别人的事务。
        const sameDeed =
          existing.projectId === entry.projectId &&
          existing.rootToken === entry.rootToken &&
          sameEntryPath(existing.originalPath, entry.originalPath) &&
          existing.identity === entry.identity;
        if (!sameDeed) {
          throw domainError(
            ERROR_CODES.ERR_OP_ID_CONFLICT,
            '该操作编号已用于另一次回收事务（项目/路径/身份不一致），请重新发起',
          );
        }
        // 编号已被占用就不再写盘（调用方按"已存在"回应，而不是再删一次）
        return { changed: false, replayed: true, record: existing };
      }

      const unresolved = current.trash.filter((row) =>
        (TRASH_UNRESOLVED_STATES as readonly string[]).includes(row.state),
      ).length;
      if (unresolved >= MAX_TRASH_UNRESOLVED) {
        throw domainError(
          ERROR_CODES.ERR_TRASH_FULL,
          `回收区已达上限（${MAX_TRASH_UNRESOLVED} 个待处理项目），请先恢复`,
        );
      }

      // 同一路径同时只能有一条未解决记录：否则"这个路径到底在不在回收区"无法回答
      const samePath = current.trash.find(
        (row) =>
          row.projectId === entry.projectId &&
          sameEntryPath(row.originalPath, entry.originalPath) &&
          (TRASH_UNRESOLVED_STATES as readonly string[]).includes(row.state),
      );
      if (samePath) {
        throw domainError(ERROR_CODES.ERR_TRASH_STATE_CONFLICT, '该路径已有一条未结束的回收记录');
      }

      const appended = [...current.trash, entry];
      // 配置体积护栏：只淘汰**不再占用文件**的终态记录（不损失任何恢复能力）
      const trimmed = trimTrashHistory(appended);
      const next: ConfigState = {
        version: 5,
        commitSeq: current.commitSeq + 1,
        issuedIds: current.issuedIds,
        revoked: current.revoked,
        projects: current.projects,
        hidden: current.hidden,
        trash: trimmed,
        metadata: current.metadata,
      };
      try {
        writeConfigAtomic(next);
      } catch (err) {
        // 意图没落盘 = 磁盘什么都不该动：向调用方明确"未持久化、可重试"
        throw Object.assign(new Error('回收意图未能写入工作区配置'), {
          errorCode: ERROR_CODES.ERR_PERSIST_FAILED,
          cause: err,
        });
      }
      applyConfig(next);
      state = { ...state, commitSeq: next.commitSeq };
      return { changed: true, replayed: false, record: next.trash.find((row) => row.opId === entry.opId) ?? entry };
    },

    async commitTrashState(input) {
      assertOpen();
      assertMutationsAllowed();
      const existing = current.trash.find((row) => row.opId === input.opId);
      if (!existing) return { changed: false, outcome: 'skipped-missing' as const };

      // 完整身份核对：opId 只是索引，不能当成"这条记录就是你要改的那一条"
      const sameDeed =
        existing.projectId === input.projectId &&
        existing.rootToken === input.rootToken &&
        sameEntryPath(existing.originalPath, input.originalPath) &&
        existing.identity === input.expectIdentity;
      if (!sameDeed) return { changed: false, outcome: 'skipped-conflict' as const };
      if (!(input.expect as readonly string[]).includes(existing.state)) {
        return { changed: false, outcome: 'skipped-conflict' as const };
      }

      const record: ConfigTrashEntry = {
        ...existing,
        state: input.next,
        ...(input.identity !== undefined ? { identity: input.identity } : {}),
        ...(input.size !== undefined ? { size: input.size } : {}),
        ...(input.restoredAt !== undefined ? { restoredAt: input.restoredAt } : {}),
        ...(input.restoredTo !== undefined ? { restoredTo: input.restoredTo } : {}),
      };
      const next: ConfigState = {
        version: 5,
        commitSeq: current.commitSeq + 1,
        issuedIds: current.issuedIds,
        revoked: current.revoked,
        projects: current.projects,
        hidden: current.hidden,
        trash: current.trash.map((row) => (row === existing ? record : row)),
        metadata: current.metadata,
      };
      try {
        writeConfigAtomic(next);
      } catch (err) {
        throw Object.assign(new Error('回收状态未能写入工作区配置'), {
          errorCode: ERROR_CODES.ERR_PERSIST_FAILED,
          cause: err,
        });
      }
      applyConfig(next);
      state = { ...state, commitSeq: next.commitSeq };
      return { changed: true, outcome: 'updated' as const };
    },

    queryOp(opId) {
      return opEvidenceOf(opId).outcome;
    },

    opEvidence(opId) {
      return opEvidenceOf(opId);
    },

    opIdUsed(opId) {
      return opEvidenceOf(opId).outcome !== 'unknown';
    },

    markDegraded(reason) {
      state = {
        ...state,
        integrity: 'DEGRADED',
        mutationsAllowed: false,
        notes: [...state.notes, reason],
      };
    },

    close() {
      if (closed) return;
      closed = true;
      try{diagnosticPort?.close();}catch{/* diagnostics never changes Store close */}
      diagnosticPort=undefined;
      releaseLock();
    },
  };
}
