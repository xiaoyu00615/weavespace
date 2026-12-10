/**
 * DR01 · 未保存标记通道的运行时适配（TASK-3C）
 *
 * 三件事，全部是纯函数/纯适配，不含 React：
 *
 * 1. `createMarkRuntimePort()`：把 Restorer 的批次与内存收敛接到 Writer 的端口上。
 *    当前工作区 key **在调用时**读取，避免适配器把 key 固化在构造那一刻。
 * 2. `aliveForWrite()`：只有"成功拉到的完整项目列表"才算可信成员集合；
 *    其余一律 `unknown`（宁可拒绝写入，也不误删历史标记）。
 * 3. `createNoticeGate()`：按 `workspaceKey + 状态` 去重，成功不提示，
 *    失败文案不得暗示正文已经保存。
 */
import type { WorkspaceMode } from '../client/client-api.ts';
import { isWorkspaceKey, type PersistedTab } from './workspace-persistence.ts';
import type { UnsavedMark } from './unsaved-marks.ts';
import type { KeyedBatch, AliveProjects } from './unsaved-mark-plan.ts';
import type {
  MarkStateSnapshot,
  MarkWriterPort,
  MarkWriterReport,
  MarkWriterStatus,
} from './unsaved-mark-writer.ts';

/** Restorer 需要提供的最小能力（真实实现见 `workspace-restore.ts`）。 */
export interface MarkBatchSource {
  /** 历史提示：每个批次携带**来源快照**的 workspaceKey。 */
  hintBatches(): readonly KeyedBatch<PersistedTab>[];
  /** 还没处理完的原始批次；`restoreTabs` 完成后清空。 */
  unclaimedBatch(): KeyedBatch<PersistedTab>;
  /** 恢复没走完的条目（与 unclaimed 不同：它由 restoreTabs 的结论产生）。 */
  pendingBatch(): KeyedBatch<PersistedTab>;
  /** 已认领但未落盘的 carry（按工作区）。 */
  adoptedCarry(workspaceKey: string): readonly UnsavedMark[];
  knownPersistedMarks?(workspaceKey: string): readonly UnsavedMark[];
  /** 原子替换某个工作区的两份内存状态。 */
  replaceMarkState(workspaceKey: string, next: MarkStateSnapshot): void;
}

/**
 * Writer 端口适配。
 *
 * `replaceMarkState` 拿不到 key 时**抛异常**：Writer 会把它变成
 * `written-sync-failed`（记录已落盘、内存未同步），而不是静默成功。
 */
export function createMarkRuntimePort(
  source: MarkBatchSource,
  currentKey: () => string | null,
): MarkWriterPort {
  return {
    unsavedHints: () => source.hintBatches(),
    unclaimedBatch: () => source.unclaimedBatch(),
    pendingBatch: () => source.pendingBatch(),
    adoptedCarry: () => {
      const key = currentKey();
      return key === null ? [] : source.adoptedCarry(key);
    },
    knownPersistedMarks: () => {
      const key = currentKey();
      return isWorkspaceKey(key) ? source.knownPersistedMarks?.(key) ?? [] : [];
    },
    replaceMarkState: (next) => {
      const key = currentKey();
      if (!isWorkspaceKey(key)) throw new Error('mark runtime: current workspace key is not valid');
      source.replaceMarkState(key, next);
    },
  };
}

export interface VerifiedProjects {
  /** 这份列表是在哪个工作区摘要下成功拉到的。 */
  workspaceKey: string;
  ids: readonly string[];
}

export interface AliveInput {
  mode: 'live' | 'demo';
  workspaceMode: WorkspaceMode;
  workspaceKey: string | null;
  projects: readonly { projectId: string }[];
  /** 只有 `loadWorkspace` 成功返回的 `projects` 才登记到这里；没拉过就是 null。 */
  verified: VerifiedProjects | null;
  /** 身份同步窗口：摘要正在变，成员集合不可信。 */
  identityPending: boolean;
}

function sameIds(left: readonly string[], right: readonly string[]): boolean {
  if (left.length !== right.length) return false;
  const set = new Set(right);
  return left.every((id) => set.has(id));
}

/**
 * 可信成员集合：
 * - Multi + live + 合法 key + 身份不在同步 + 有成功验证过的列表 + 与当前项目表一致 → `trusted`；
 * - Legacy → `unknown`（Legacy 用不到成员集合；返回 trusted 反而会把项目条目按"已移除"丢掉）；
 * - 其它（没拉过 / 拉失败 / key 变了 / 表变了 / 身份待同步）→ `unknown`。
 *
 * **不**从 `projects.length` 推断"是否加载完成"：空数组既可能是成功空列表，也可能是还没加载。
 */
export function aliveForWrite(input: AliveInput): AliveProjects {
  if (input.mode !== 'live') return { kind: 'unknown', reason: 'unavailable' };
  if (input.workspaceMode === 'legacy') return { kind: 'unknown', reason: 'incomplete' };
  if (!isWorkspaceKey(input.workspaceKey)) return { kind: 'unknown', reason: 'unavailable' };
  if (input.identityPending) return { kind: 'unknown', reason: 'unavailable' };
  const verified = input.verified;
  if (!verified || verified.workspaceKey !== input.workspaceKey) {
    return { kind: 'unknown', reason: 'loading' };
  }
  const current = input.projects.map((project) => project.projectId);
  if (!sameIds(verified.ids, current)) return { kind: 'unknown', reason: 'incomplete' };
  return { kind: 'trusted', ids: new Set(verified.ids) };
}

/**
 * NOTICE 文案表：**全部 17 种状态**逐项显式归类（TASK-3C-R1 §3）。
 *
 * 用 `Record<...>` 而不是 `Partial<...>`：新增一个 `MarkWriterStatus` 而忘了决定
 * "要不要提示"会直接编译失败，而不是悄悄变成静默。
 *
 * 静默（`null`）的分工：
 * - `written` / `written-pointer-failed`：只代表**标记记录**写入成功，不代表文档正文
 *   已经保存；提示它就是借旁路暗示"已保存"（指针会由下一轮自动修复，无需用户动作）。
 * - `skipped-demo` / `skipped-invalid-key`：Demo 与无有效身份属于"这条路本来就不该写"，
 *   不是降级；且 invalid-key 时连用于去重的 key 都没有。
 * - `alive-unknown`：项目列表可信度不足 → 主动暂缓写入（保守方向）。Legacy 工作区
 *   **常态**就是 unknown，提示会变成每次自动保存都响的噪音；用户也没有可执行的补救动作。
 * - `invalid-mode`：工作区模式异常属内部状态，计划层已拒绝写入，暴露给用户没有意义。
 *
 * 有文案的失败必须**只说标记通道这一件事**，不得出现"已保存 / 已恢复 / 草稿已"。
 */
const NOTICE_TEXT: Record<MarkWriterStatus, string | null> = {
  capacity: '未保存标记超出容量，本次未写入新记录（旧标记保持不变）',
  'too-large': '未保存标记体积过大，本次未写入新记录',
  quota: '本地存储空间不足，未保存标记本次未写入',
  guarded: '标记日志需要修复，未保存提示可能不完整；请先保存正文，不要依赖重启恢复未保存内容',
  'transaction-conflict': '有一次未完成的标记迁移，未保存提示可能不完整；请先保存正文，不要依赖重启恢复未保存内容',
  'written-sync-failed': '标记已写入，但界面提示未能同步',
  'port-failed': '无法读取未保存标记的来源，本次未更新',
  unavailable: '本地存储暂不可用，未保存标记未更新',
  unreadable: '旧标记记录无法读取，本次未覆盖',
  /*
   * `verify-failed`：`writeMarksRecord()` 在 setItem 之后读回比对失败（unsaved-marks.ts
   * `:862-866`）。此时 `wroteRecord` **可能为 true**——字节可能已经落盘，只是没能确认。
   * 因此文案只能描述"结果未能确认"，绝不能写成"未写入"（会误导用户以为旧记录还在），
   * 也不能写成"已写入"（无法证明）。
   */
  'verify-failed': '未保存标记写入后校验不一致，本次结果未能确认（可能仍是上一次的内容）',
  /*
   * `delete-unconfirmed`：`removeItem` 之后读回仍能读到记录（`unsaved-marks.ts`
   * `:837-839`，`wroteRecord: true` / `removed: false`）。删除**未被确认**，
   * 既不能说"已删除"，也不能说"已保留"。
   */
  'delete-unconfirmed': '未保存标记的清理未能确认，旧记录可能仍然保留',
  'skipped-demo': null,
  'skipped-invalid-key': null,
  'alive-unknown': null,
  'invalid-mode': null,
  written: null,
  'written-pointer-failed': null,
};

/**
 * NOTICE 文案：只有**需要用户知道的失败/降级**才有文案。
 * 静默项的理由见 `NOTICE_TEXT` 的注释；成功项绝不能借这条通道暗示正文已保存。
 */
export function noticeTextFor(status: MarkWriterStatus): string | null {
  return NOTICE_TEXT[status];
}

/** 全部状态（顺序与 `MarkWriterStatus` 联合一致；供完整性测试遍历）。 */
export const ALL_MARK_WRITER_STATUSES: readonly MarkWriterStatus[] = [
  'skipped-demo',
  'skipped-invalid-key',
  'unavailable',
  'unreadable',
  'alive-unknown',
  'invalid-mode',
  'capacity',
  'too-large',
  'transaction-conflict',
  'guarded',
  'quota',
  'verify-failed',
  'delete-unconfirmed',
  'port-failed',
  'written-sync-failed',
  'written',
  'written-pointer-failed',
];

export interface NoticeGate {
  /** 需要提示时返回文案；同一 key 同一状态只提示一次。 */
  take(workspaceKey: string | null, report: MarkWriterReport): string | null;
}

export function createNoticeGate(): NoticeGate {
  let lastKey: string | null = null;
  let lastStatus: MarkWriterStatus | null = null;
  return {
    take(workspaceKey, report) {
      const text = noticeTextFor(report.status);
      if (text === null) {
        // 成功也要记账：失败 → 成功 → 同一失败应当重新提示
        lastKey = workspaceKey;
        lastStatus = report.status;
        return null;
      }
      if (workspaceKey === lastKey && report.status === lastStatus) return null;
      lastKey = workspaceKey;
      lastStatus = report.status;
      return text;
    },
  };
}
