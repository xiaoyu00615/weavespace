/**
 * DR01 / TASK-3D §D1：Autosave 结果可见性。
 *
 * 覆盖三件事：
 * 1. `createWorkspaceAutosave` 把**每一次**真实 `WriteOutcome` 回传（含定时器路径）；
 * 2. V1 布局写入失败（quota / unavailable）有独立文案、按 key+状态去重、成功写入后清账；
 * 3. 同一次写入里，标记通道的重要失败提示**不被**布局提示覆盖（协调器唯一实现）。
 *
 * 用真实 autosave / store / writer / NOTICE 去重，只替换存储与 Host 端口。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { ClientMode, WorkspaceState } from '../../apps/shell/src/state/types.ts';
import type { PersistedWorkspaceV1, StorageLike, WriteOutcome } from '../../apps/shell/src/state/workspace-persistence.ts';
import {
  LAST_KEY,
  createWorkspaceAutosave,
  createWorkspaceStore,
  storageKeyFor,
} from '../../apps/shell/src/state/workspace-persistence.ts';
import { INITIAL_STATE } from '../../apps/shell/src/state/workspace-reducer.ts';
import { createWorkspaceWriteGate } from '../../apps/shell/src/state/workspace-write-gate.ts';
import { unsavedMarkKey } from '../../apps/shell/src/state/unsaved-marks.ts';
import { writeMarksIfAllowed } from '../../apps/shell/src/state/unsaved-mark-writer.ts';
import {
  createMarkRuntimePort,
  createNoticeGate,
} from '../../apps/shell/src/state/unsaved-mark-runtime.ts';
import type { PlanTabLike } from '../../apps/shell/src/state/unsaved-mark-plan.ts';
import {
  createAutosaveNoticeGate,
  createWriteNoticeCoordinator,
  noticeTextForOutcome,
} from '../../apps/shell/src/state/autosave-notice.ts';

const K = 'a'.repeat(64);
const K2 = 'b'.repeat(64);
const NOW = '2026-12-02T00:00:00.000Z';

class MemStorage implements StorageLike {
  readonly map = new Map<string, string>();
  writes = 0;
  /** 每次 `setItem` 的键，按调用顺序（含被配额拒绝的那一次）。 */
  readonly setAttempts: string[] = [];
  readonly throwQuota = new Set<string>();

  constructor(seed: Record<string, string> = {}) {
    for (const [key, value] of Object.entries(seed)) this.map.set(key, value);
  }
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.writes += 1;
    this.setAttempts.push(key);
    if (this.throwQuota.has(key)) {
      const err = new Error(`quota ${key}`);
      err.name = 'QuotaExceededError';
      throw err;
    }
    this.map.set(key, value);
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
}

function snapshotOf(key: string): PersistedWorkspaceV1 {
  return {
    version: 1,
    workspaceKey: key,
    savedAt: NOW,
    ui: {
      navCollapsed: false,
      navKey: 'projects',
      treeCollapsed: false,
      auxCollapsed: false,
      auxTab: 'ai',
      layout: 'single',
      splitRatio: 50,
      focusedPane: 'primary',
    },
    activeProjectId: null,
    expandedByProject: {},
    tabs: [],
    panes: {
      primary: { tabIndex: null, mode: 'editor' },
      secondary: { tabIndex: null, mode: 'preview' },
    },
  };
}

function makeClock(): { setTimer: (fn: () => void, ms: number) => unknown; clearTimer: (h: unknown) => void; run(): void; pending(): number } {
  const timers = new Map<number, () => void>();
  let next = 1;
  return {
    setTimer: (fn) => { const id = next; next += 1; timers.set(id, fn); return id; },
    clearTimer: (handle) => { timers.delete(handle as number); },
    run: () => { const fns = [...timers.values()]; timers.clear(); for (const fn of fns) fn(); },
    pending: () => timers.size,
  };
}

function countingStore(outcome: WriteOutcome = 'written'): { outcomes: PersistedWorkspaceV1[]; store: ReturnType<typeof createWorkspaceStore> } {
  const outcomes: PersistedWorkspaceV1[] = [];
  return {
    outcomes,
    store: {
      write: (snap) => { outcomes.push(snap); return outcome; },
      read: () => null,
      readLast: () => null,
      clear: () => undefined,
    },
  };
}

function tab(path: string, over: { dirty?: boolean } = {}): PlanTabLike {
  return {
    mode: 'live' as ClientMode,
    projectId: null,
    path,
    dirty: over.dirty ?? false,
    saving: false,
    documentState: 'CLEAN',
  };
}

function stateFor(tabs: PlanTabLike[], over: { mode?: ClientMode; key?: string | null } = {}): WorkspaceState {
  return {
    ...INITIAL_STATE,
    mode: over.mode ?? 'live',
    workspaceKey: over.key === undefined ? K : over.key,
    workspaceMode: 'legacy',
    tabs: tabs as unknown as WorkspaceState['tabs'],
  };
}

const livePort = (key: string | null) => (): string | null => key;

// ---------------------------------------------------------------------------
// A. Autosave 结果回传
// ---------------------------------------------------------------------------

test('T3D-A1 定时写入的真实结果被回传（定时器与 flush 各一次）', () => {
  const clock = makeClock();
  const { store, outcomes } = countingStore();
  const seen: WriteOutcome[] = [];
  const autosave = createWorkspaceAutosave({
    store,
    snapshot: () => snapshotOf(K),
    onOutcome: (outcome) => { seen.push(outcome); },
    marks: () => undefined,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
  });

  autosave.schedule();
  clock.run();
  assert.deepEqual(seen, ['written'], '定时器路径原本会把结果丢掉');

  assert.equal(autosave.flush(), 'written');
  assert.deepEqual(seen, ['written', 'written']);
  assert.equal(outcomes.length, 2);
});

test('T3D-A2 门禁拦截：不排定时器，flush 回传 held 且零写入', () => {
  const clock = makeClock();
  const { store, outcomes } = countingStore();
  const gate = createWorkspaceWriteGate();
  gate.hold();
  const seen: WriteOutcome[] = [];
  let marksCalls = 0;
  const autosave = createWorkspaceAutosave({
    store,
    gate,
    snapshot: () => snapshotOf(K),
    onOutcome: (outcome) => { seen.push(outcome); },
    marks: () => { marksCalls += 1; },
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
  });

  autosave.schedule();
  assert.equal(clock.pending(), 0);
  assert.equal(autosave.flush(), 'held');
  assert.deepEqual(seen, ['held']);
  assert.equal(marksCalls, 0);
  assert.equal(outcomes.length, 0);
});

test('T3D-A3 布局写不下（skipped）：结果照实回传，标记仍已执行', () => {
  const { store, outcomes } = countingStore();
  const seen: WriteOutcome[] = [];
  let marksCalls = 0;
  const autosave = createWorkspaceAutosave({
    store,
    snapshot: () => null,
    onOutcome: (outcome) => { seen.push(outcome); },
    marks: () => { marksCalls += 1; },
    setTimer: makeClock().setTimer,
    clearTimer: makeClock().clearTimer,
  });
  assert.equal(autosave.flush(), 'skipped');
  assert.deepEqual(seen, ['skipped']);
  assert.equal(marksCalls, 1);
  assert.equal(outcomes.length, 0);
});

test('T3D-A4 onOutcome 抛异常：写入结果与 V1 写入都不受影响', () => {
  const { store, outcomes } = countingStore('quota');
  const autosave = createWorkspaceAutosave({
    store,
    snapshot: () => snapshotOf(K),
    onOutcome: () => { throw new Error('notice exploded'); },
    setTimer: makeClock().setTimer,
    clearTimer: makeClock().clearTimer,
  });
  assert.equal(autosave.flush(), 'quota', '提示层失败不得改写写入结果');
  assert.equal(outcomes.length, 1, '存储已经真的被调用过');
});

test('T3D-A5 真实 store 的配额失败原样回传', () => {
  const storage = new MemStorage();
  storage.throwQuota.add(storageKeyFor(K));
  const seen: WriteOutcome[] = [];
  const autosave = createWorkspaceAutosave({
    store: createWorkspaceStore(storage),
    snapshot: () => snapshotOf(K),
    onOutcome: (outcome) => { seen.push(outcome); },
    setTimer: makeClock().setTimer,
    clearTimer: makeClock().clearTimer,
  });
  assert.equal(autosave.flush(), 'quota');
  assert.deepEqual(seen, ['quota']);
});

// ---------------------------------------------------------------------------
// B. 纯提示策略
// ---------------------------------------------------------------------------

const MISLEADING = /已保存|已恢复|草稿已/;

test('T3D-B1 quota / unavailable 有文案，且只说布局不提正文', () => {
  const quota = noticeTextForOutcome('quota');
  const unavailable = noticeTextForOutcome('unavailable');
  assert.ok(quota && unavailable);
  for (const [outcome, text] of [['quota', quota!], ['unavailable', unavailable!]] as const) {
    assert.ok(text.includes('布局'), `${outcome} 必须点明是布局`);
    assert.equal(MISLEADING.test(text), false, `${outcome} 文案不得暗示正文已保存：${text}`);
  }
  for (const silent of ['written', 'skipped', 'held'] as const) {
    assert.equal(noticeTextForOutcome(silent), null, `${silent} 不该有提示`);
  }
});

test('T3D-B2 按 key + 状态去重；换 key 可以再提示；written 后同因失败重新提示', () => {
  const gate = createAutosaveNoticeGate();
  const at = (outcome: WriteOutcome, workspaceKey: string | null = K) =>
    gate.take({ outcome, workspaceKey, marksNotified: false });

  assert.ok(at('quota'), '首次必须提示');
  assert.equal(at('quota'), null, '同 key 同状态只提示一次');
  assert.ok(at('unavailable'), '状态变化可以再提示');
  assert.ok(at('quota', K2), '换工作区可以再提示');
  assert.equal(at('written'), null, '成功写入不提示');
  assert.ok(at('quota'), '成功写入后同一失败必须重新提示');
});

test('T3D-B3 skipped / held 既不提示也不清掉失败记账', () => {
  const gate = createAutosaveNoticeGate();
  const at = (outcome: WriteOutcome) => gate.take({ outcome, workspaceKey: K, marksNotified: false });
  assert.ok(at('quota'));
  assert.equal(at('skipped'), null);
  assert.equal(at('held'), null);
  assert.equal(at('quota'), null, 'skip/held 不代表存储恢复，不得清账');
});

test('T3D-B4 标记通道刚提示过：布局提示让位，且不记账（下次仍会提示）', () => {
  const gate = createAutosaveNoticeGate();
  assert.equal(gate.take({ outcome: 'quota', workspaceKey: K, marksNotified: true }), null, '不得覆盖标记提示');
  assert.ok(gate.take({ outcome: 'quota', workspaceKey: K, marksNotified: false }), '让位不等于丢弃：下一次仍要提示');
});

test('T3D-B5 协调器：beginWrite / recordMarksNotice / settle 的一次性语义', () => {
  const coordinator = createWriteNoticeCoordinator();

  coordinator.beginWrite();
  coordinator.recordMarksNotice('标记通道的提示');
  assert.equal(coordinator.settle('quota', K), null, '同一次写入里让位');

  // 标志已清空：即使没有下一次 beginWrite，也不会继续压制
  assert.ok(coordinator.settle('quota', K), '上一次的标记提示不得影响这一次');

  coordinator.beginWrite();
  coordinator.recordMarksNotice(null);
  assert.equal(coordinator.settle('quota', K), null, '同 key 同状态去重');
});

// ---------------------------------------------------------------------------
// C. 真实 autosave + 真实 writer 的组合
// ---------------------------------------------------------------------------

interface Harness {
  storage: MemStorage;
  notices: string[];
  autosave: ReturnType<typeof createWorkspaceAutosave>;
  clock: ReturnType<typeof makeClock>;
  setState(tabs: PlanTabLike[]): void;
}

/**
 * 按 Provider 的真实接线方式组装：真实 store + 真实 writer + 真实 NOTICE 去重 +
 * 真实协调器。只把"状态来源"换成一个可变的局部对象。
 */
function makeHarness(): Harness {
  const storage = new MemStorage();
  const store = createWorkspaceStore(storage);
  const notices: string[] = [];
  const clock = makeClock();
  const writeNotice = createWriteNoticeCoordinator();
  const marksGate = createNoticeGate();
  let state = stateFor([]);

  const autosave = createWorkspaceAutosave({
    store,
    marks: () => {
      writeNotice.beginWrite();
      const report = writeMarksIfAllowed(
        {
          mode: state.mode,
          workspaceKey: state.workspaceKey,
          workspaceMode: state.workspaceMode,
          tabs: state.tabs,
        },
        createMarkRuntimePort({
          hintBatches: () => [],
          unclaimedBatch: () => ({ workspaceKey: state.workspaceKey, tabs: [] }),
          pendingBatch: () => ({ workspaceKey: state.workspaceKey, tabs: [] }),
          adoptedCarry: () => [],
          replaceMarkState: () => undefined,
        }, livePort(state.workspaceKey)),
        { storage, alive: { kind: 'unknown', reason: 'incomplete' } },
      );
      const text = marksGate.take(state.workspaceKey, report);
      writeNotice.recordMarksNotice(text);
      if (text !== null) notices.push(text);
    },
    snapshot: () => snapshotOf(state.workspaceKey ?? K),
    onOutcome: (outcome) => {
      const text = writeNotice.settle(outcome, state.workspaceKey);
      if (text !== null) notices.push(text);
    },
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
  });

  return {
    storage,
    notices,
    autosave,
    clock,
    setState(tabs) {
      state = stateFor(tabs);
    },
  };
}

test('T3D-C1 同一次写入双失败：只派发标记通道的提示，布局提示不覆盖它', () => {
  const h = makeHarness();
  h.storage.throwQuota.add(unsavedMarkKey(K)!);
  h.storage.throwQuota.add(storageKeyFor(K));
  h.setState([tab('dirty.md', { dirty: true })]);

  assert.equal(h.autosave.flush(), 'quota');
  assert.equal(h.notices.length, 1, `同一次操作只留一条提示：${JSON.stringify(h.notices)}`);
  assert.ok(h.notices[0]!.includes('未保存标记'), `必须是标记通道的提示：${h.notices[0]}`);
  assert.equal(
    h.notices.some((text) => text.includes('界面布局')),
    false,
    '布局提示不得把标记的失败顶掉',
  );
});

test('T3D-C2 下一次写入（标记已安静）：布局配额提示补上，不被永久吞掉', () => {
  const h = makeHarness();
  h.storage.throwQuota.add(unsavedMarkKey(K)!);
  h.storage.throwQuota.add(storageKeyFor(K));
  h.setState([tab('dirty.md', { dirty: true })]);
  h.autosave.flush();
  assert.equal(h.notices.length, 1);

  // 标记恢复（不再配额失败），布局仍然失败
  h.storage.throwQuota.delete(unsavedMarkKey(K)!);
  h.setState([]);
  assert.equal(h.autosave.flush(), 'quota');
  assert.equal(h.notices.length, 2);
  assert.ok(h.notices[1]!.includes('界面布局'), `这次该轮到布局提示：${h.notices[1]}`);

  // 同因连续失败：去重
  h.autosave.flush();
  assert.equal(h.notices.length, 2, '同 key 同状态不重复提示');

  // 换工作区：可以再提示
  h.setState([]);
  h.storage.throwQuota.clear();
  assert.equal(h.autosave.flush(), 'written');
  h.storage.throwQuota.add(storageKeyFor(K));
  assert.equal(h.autosave.flush(), 'quota');
  assert.equal(h.notices.length, 3, '成功写入后同一失败必须重新提示');
});

test('T3D-C3 布局写成功、标记失败：只派发标记提示，不产生布局提示', () => {
  const h = makeHarness();
  h.storage.throwQuota.add(unsavedMarkKey(K)!);
  h.setState([tab('dirty.md', { dirty: true })]);
  assert.equal(h.autosave.flush(), 'written');
  assert.equal(h.notices.length, 1);
  assert.ok(h.notices[0]!.includes('未保存标记'));
});

/**
 * TASK-3D-R1：`createWorkspaceStore().write()` 是**两次** `setItem`（record → LAST_KEY），
 * 共用一个 `try/catch`，没有任何事务或回滚。C4 / C5 / C6 把两种失败分别钉住：
 *
 * | 用例 | 失败点 | record | LAST_KEY | readLast() |
 * |---|---|---|---|---|
 * | C4 | ① record | 旧字节不变 | 不变 | 旧记录 |
 * | C5 | ② LAST_KEY | **已更新** | 旧值（指向别的工作区） | 仍是那个工作区 |
 * | C6 | ② LAST_KEY | **已更新** | 旧值（指向本工作区） | 读到**新** record |
 */
test('T3D-C4 record 键写入失败：旧 record 与 LAST_KEY 逐字节不变', () => {
  const storage = new MemStorage();
  const oldSnapshot = { ...snapshotOf(K), savedAt: '2026-01-01T00:00:00.000Z' };
  storage.map.set(storageKeyFor(K), JSON.stringify(oldSnapshot));
  storage.map.set(LAST_KEY, JSON.stringify({ version: 1, workspaceKey: K, savedAt: oldSnapshot.savedAt }));
  const oldRaw = storage.map.get(storageKeyFor(K))!;
  const oldLast = storage.map.get(LAST_KEY)!;
  // 只让 ① record 键失败
  storage.throwQuota.add(storageKeyFor(K));

  const notices: string[] = [];
  const autosave = createWorkspaceAutosave({
    store: createWorkspaceStore(storage),
    snapshot: () => snapshotOf(K),
    onOutcome: (outcome) => {
      const text = noticeTextForOutcome(outcome);
      if (text !== null) notices.push(text);
    },
    setTimer: makeClock().setTimer,
    clearTimer: makeClock().clearTimer,
  });

  assert.equal(autosave.flush(), 'quota');
  assert.deepEqual(storage.setAttempts, [storageKeyFor(K)], '故障必须发生在第一次 setItem（record）');
  assert.equal(storage.map.get(storageKeyFor(K)), oldRaw, '旧 record 逐字节不变');
  assert.equal(storage.map.get(LAST_KEY), oldLast, 'LAST_KEY 逐字节不变');
  assert.equal(
    createWorkspaceStore(storage).readLast()?.savedAt,
    oldSnapshot.savedAt,
    '启动仍然读到旧记录',
  );
  assert.equal(notices.length, 1);
  assert.equal(MISLEADING.test(notices[0]!), false, '提示不得暗示正文已保存');
});

test('T3D-C5 LAST_KEY 配额失败：record 已更新、指针不变、readLast 仍指向原工作区', () => {
  const storage = new MemStorage();
  const oldK = { ...snapshotOf(K), savedAt: '2026-01-01T00:00:00.000Z' };
  const recordK2 = { ...snapshotOf(K2), savedAt: '2026-01-02T00:00:00.000Z' };
  storage.map.set(storageKeyFor(K), JSON.stringify(oldK));
  storage.map.set(storageKeyFor(K2), JSON.stringify(recordK2));
  const oldLast = JSON.stringify({ version: 1, workspaceKey: K2, savedAt: recordK2.savedAt });
  storage.map.set(LAST_KEY, oldLast);
  const oldRaw = storage.map.get(storageKeyFor(K))!;
  // ① record 成功，② LAST_KEY 配额失败
  storage.throwQuota.add(LAST_KEY);

  const outcomes: WriteOutcome[] = [];
  const notices: string[] = [];
  const store = createWorkspaceStore(storage);
  const autosave = createWorkspaceAutosave({
    store,
    snapshot: () => snapshotOf(K),
    onOutcome: (outcome) => {
      outcomes.push(outcome);
      const text = noticeTextForOutcome(outcome);
      if (text !== null) notices.push(text);
    },
    setTimer: makeClock().setTimer,
    clearTimer: makeClock().clearTimer,
  });

  assert.equal(autosave.flush(), 'quota');
  assert.deepEqual(outcomes, ['quota'], '恰好回传一次 quota');
  assert.deepEqual(storage.setAttempts, [storageKeyFor(K), LAST_KEY], '两次写入都尝试过');

  // record 已经真的更新：这里明确**不**回滚，也不得被任何代码事后删除
  const newRaw = storage.map.get(storageKeyFor(K))!;
  assert.notEqual(newRaw, oldRaw, 'record 必须与旧字节不同');
  assert.equal(JSON.parse(newRaw).savedAt, NOW, '写入的是本次快照');
  assert.equal(storage.map.has(storageKeyFor(K)), true, '不得删除已成功的 record');

  assert.equal(storage.map.get(LAST_KEY), oldLast, 'LAST_KEY 逐字节不变');

  const last = store.readLast();
  assert.equal(last?.workspaceKey, K2, '启动仍选择原来的工作区');
  assert.equal(last?.savedAt, recordK2.savedAt, '读到的是 K2 的旧记录，不是 K 的新记录');

  assert.equal(notices.length, 1, '用户必须收到布局写入失败提示');
  assert.ok(notices[0]!.includes('界面布局'));
  assert.equal(/回滚|已恢复|已保存/.test(notices[0]!), false, '提示不得声称已回滚或正文已保存');
});

test('T3D-C6 LAST_KEY 仍指向当前工作区：readLast 读到新 record，旧 savedAt 不参与选择', () => {
  const storage = new MemStorage();
  const oldK = { ...snapshotOf(K), savedAt: '2026-01-01T00:00:00.000Z' };
  storage.map.set(storageKeyFor(K), JSON.stringify(oldK));
  const oldLast = JSON.stringify({ version: 1, workspaceKey: K, savedAt: oldK.savedAt });
  storage.map.set(LAST_KEY, oldLast);
  const oldRaw = storage.map.get(storageKeyFor(K))!;
  storage.throwQuota.add(LAST_KEY);

  const store = createWorkspaceStore(storage);
  const autosave = createWorkspaceAutosave({
    store,
    snapshot: () => snapshotOf(K),
    onOutcome: () => undefined,
    setTimer: makeClock().setTimer,
    clearTimer: makeClock().clearTimer,
  });

  assert.equal(autosave.flush(), 'quota');
  const newRaw = storage.map.get(storageKeyFor(K))!;
  assert.notEqual(newRaw, oldRaw, 'record 已更新');
  assert.equal(JSON.parse(newRaw).savedAt, NOW);
  assert.equal(storage.map.get(LAST_KEY), oldLast, 'LAST_KEY 原始字节不变');

  const last = store.readLast();
  assert.equal(last?.workspaceKey, K);
  assert.equal(
    last?.savedAt,
    NOW,
    '指针里的旧 savedAt 只用于展示，不参与选择 record（readLastSnapshot 只用 workspaceKey）',
  );
  assert.deepEqual(last?.tabs, [], '读到的就是本次写入的 record');
});
