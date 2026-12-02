/**
 * Autosave 结果可见性（TASK-3D §D1）
 *
 * 背景：`WriteOutcome` 里有 `'quota'` / `'unavailable'` 两种**真实失败**，但定时
 * 自动保存的返回值原先被 `setTimeout` 回调丢弃，用户只会看到"布局没恢复成上次的样子"，
 * 没有任何解释。本模块只做两件事：
 *
 * 1. 把 V1 布局写入的失败翻译成一句**不涉及正文**的提示；
 * 2. 按 `workspaceKey + 状态` 去重，并在真正写入成功后允许同一失败重新提示。
 *
 * 三条不能越界的纪律：
 * - 这里的"保存"**只指界面布局**（标签列表、分栏、展开状态），不是文档正文；
 *   文案不得出现"已保存 / 已恢复 / 草稿已"，否则等于借旁路暗示正文落盘。
 * - `'written'` / `'skipped'` / `'held'` 不提示：前两者不是失败，后者是恢复期
 *   门禁的**预期**状态（自动保存被主动拦下，不是错误）。
 * - 同一次写入里标记通道已经提示过更重要的事（例如"旧标记可能已被改写"），
 *   布局提示**不得**把它顶掉：`notice` 在 reducer 里是单值，后写即覆盖。
 *   这种情况下本模块**不提示、也不记账**——下一次写入若仍是失败且标记安静，
 *   用户仍会看到布局提示，不会被永久吞掉。
 */
import type { WriteOutcome } from './workspace-persistence.ts';

/** 需要用户知道的 V1 写入失败。 */
export type AutosaveNoticeStatus = 'quota' | 'unavailable';

/**
 * 失败 → 文案。只描述"界面布局没写进本地存储"，绝不提正文。
 *
 * `quota`：同源存储配额被占满（可能是别的键、也可能是本通道自己的记录）。旧快照
 * **没有被破坏**（写入失败不改旧值），但本次布局没有更新——下次启动会回到更早的布局。
 */
const NOTICE_TEXT: Record<AutosaveNoticeStatus, string> = {
  quota: '界面布局未能写入本地存储：本地空间不足，本次改动可能在下次启动时回退',
  unavailable: '界面布局未能写入本地存储：本地存储暂不可用，本次改动可能在下次启动时回退',
};

export function noticeTextForOutcome(outcome: WriteOutcome): string | null {
  if (outcome === 'quota' || outcome === 'unavailable') return NOTICE_TEXT[outcome];
  return null;
}

export interface AutosaveNoticeInput {
  outcome: WriteOutcome;
  /** 去重键的一部分：不同工作区各自记账。 */
  workspaceKey: string | null;
  /** 同一次写入里，标记通道是否**已经派发**了提示。 */
  marksNotified: boolean;
}

export interface AutosaveNoticeGate {
  /** 需要提示时返回文案；同一 key 同一状态只提示一次。 */
  take(input: AutosaveNoticeInput): string | null;
}

export function createAutosaveNoticeGate(): AutosaveNoticeGate {
  let lastKey: string | null = null;
  let lastStatus: AutosaveNoticeStatus | null = null;
  return {
    take({ outcome, workspaceKey, marksNotified }) {
      // 真正写成功 = 上一次失败已经被覆盖：清掉记账，下次同因失败要重新提示
      if (outcome === 'written') {
        lastKey = workspaceKey;
        lastStatus = null;
        return null;
      }
      const status: AutosaveNoticeStatus | null =
        outcome === 'quota' || outcome === 'unavailable' ? outcome : null;
      // 'skipped' / 'held' 不携带"存储是否健康"的信息：既不提示，也不改动记账
      if (status === null) return null;
      const text = NOTICE_TEXT[status];
      /*
       * 标记通道在同一次写入里已经提示过：让它的提示留在界面上。
       * 这里**不记账**，因为这条布局失败还没被用户看到。
       */
      if (marksNotified) return null;
      if (workspaceKey === lastKey && status === lastStatus) return null;
      lastKey = workspaceKey;
      lastStatus = status;
      return text;
    },
  };
}

/**
 * 一次 `write()` 内的提示协调器。
 *
 * 把"标记通道是否已经提示"这件事从调用方的临时变量收进一个可测对象：
 * `write()` 的起点调 `beginWrite()`，标记回调在真正派发后调 `recordMarksNotice()`，
 * 写完后用 `settle()` 拿布局提示。这样"同一次操作只留最重要的一条"这条规则
 * 有唯一实现，Provider 与测试用的是同一份代码。
 */
export interface WriteNoticeCoordinator {
  /** 一次写入开始：清掉上一次的标记提示记录。 */
  beginWrite(): void;
  /** 标记通道**实际派发**了提示时调用；`null` 表示没有提示。 */
  recordMarksNotice(text: string | null): void;
  /** 写入结束：返回本次应当派发的布局提示（或 null）。清空内部记录。 */
  settle(outcome: WriteOutcome, workspaceKey: string | null): string | null;
}

export function createWriteNoticeCoordinator(): WriteNoticeCoordinator {
  const gate = createAutosaveNoticeGate();
  let marksNotice: string | null = null;
  return {
    beginWrite() {
      marksNotice = null;
    },
    recordMarksNotice(text) {
      marksNotice = text;
    },
    settle(outcome, workspaceKey) {
      const text = gate.take({ outcome, workspaceKey, marksNotified: marksNotice !== null });
      // 一次写入只用一次：不把标志留给下一次（尤其是没有 marks 阶段的门禁拦截）
      marksNotice = null;
      return text;
    },
  };
}
