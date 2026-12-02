/**
 * DR01 / TASK-3C：Writer 运行时接入（Autosave / Restorer / Provider 适配）。
 *
 * 使用**真实**的 autosave / writer / restorer / store 与真实端口适配器；
 * 只替换存储（MemStorage）与 Host 连接（纯数据 Promise），不复制任何生产实现。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';

import type { WorkspaceMode } from '../../apps/shell/src/client/client-api.ts';
import type { ClientMode, WorkspaceAction, WorkspaceState } from '../../apps/shell/src/state/types.ts';
import type { PersistedTab, PersistedWorkspaceV1, StorageLike } from '../../apps/shell/src/state/workspace-persistence.ts';
import {
  LAST_KEY,
  createWorkspaceAutosave,
  createWorkspaceStore,
  serializeWorkspace,
  storageKeyFor,
} from '../../apps/shell/src/state/workspace-persistence.ts';
import { INITIAL_STATE, workspaceReducer } from '../../apps/shell/src/state/workspace-reducer.ts';
import { createWorkspaceRestorer } from '../../apps/shell/src/state/workspace-restore.ts';
import { createWorkspaceWriteGate } from '../../apps/shell/src/state/workspace-write-gate.ts';
import {
  digestOf,
  readUnsavedMarks,
  unsavedMarkKey,
  type UnsavedMark,
} from '../../apps/shell/src/state/unsaved-marks.ts';
import {
  writeMarksIfAllowed,
  type MarkWriterReport,
} from '../../apps/shell/src/state/unsaved-mark-writer.ts';
import type { PlanTabLike } from '../../apps/shell/src/state/unsaved-mark-plan.ts';
import {
  aliveForWrite,
  createMarkRuntimePort,
  createNoticeGate,
} from '../../apps/shell/src/state/unsaved-mark-runtime.ts';

const K = 'a'.repeat(64);
const K2 = 'b'.repeat(64);
const NOW = '2026-12-02T00:00:00.000Z';
const m = (projectId: string | null, path: string): UnsavedMark => ({ projectId, path });

class MemStorage implements StorageLike {
  readonly map = new Map<string, string>();
  writes = 0;
  removes = 0;
  readonly throwQuota = new Set<string>();

  constructor(seed: Record<string, string> = {}) {
    for (const [key, value] of Object.entries(seed)) this.map.set(key, value);
  }
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.writes += 1;
    if (this.throwQuota.has(key)) {
      const err = new Error(`quota ${key}`);
      err.name = 'QuotaExceededError';
      throw err;
    }
    this.map.set(key, value);
  }
  removeItem(key: string): void {
    this.removes += 1;
    this.map.delete(key);
  }
}

function tab(
  path: string,
  over: { projectId?: string | null; dirty?: boolean; mode?: ClientMode; hadUnsavedChanges?: boolean } = {},
): PlanTabLike {
  return {
    mode: over.mode ?? 'live',
    projectId: over.projectId ?? null,
    path,
    dirty: over.dirty ?? false,
    saving: false,
    documentState: 'CLEAN',
    hadUnsavedChanges: over.hadUnsavedChanges,
  };
}

function snapshotOf(key: string, tabs: PersistedTab[]): PersistedWorkspaceV1 {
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
    tabs,
    panes: {
      primary: { tabIndex: null, mode: 'editor' },
      secondary: { tabIndex: null, mode: 'preview' },
    },
  };
}

function seedSnapshot(storage: MemStorage, snap: PersistedWorkspaceV1): void {
  storage.map.set(storageKeyFor(snap.workspaceKey), JSON.stringify(snap));
  storage.map.set(LAST_KEY, JSON.stringify({ version: 1, workspaceKey: snap.workspaceKey, savedAt: snap.savedAt }));
}

function stateFor(tabs: PlanTabLike[], over: { mode?: ClientMode; key?: string | null; workspaceMode?: WorkspaceMode } = {}): WorkspaceState {
  return {
    ...INITIAL_STATE,
    mode: over.mode ?? 'live',
    workspaceKey: over.key === undefined ? K : over.key,
    workspaceMode: over.workspaceMode ?? 'legacy',
    tabs: tabs as unknown as WorkspaceState['tabs'],
  };
}

const livePort = (key: string | null) => (): string | null => key;

// ---------------------------------------------------------------------------
// A. Autosave 接入
// ---------------------------------------------------------------------------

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

function countingStore(): { writes: PersistedWorkspaceV1[]; store: ReturnType<typeof createWorkspaceStore> } {
  const writes: PersistedWorkspaceV1[] = [];
  return {
    writes,
    store: {
      write: (snap) => { writes.push(snap); return 'written'; },
      read: () => null,
      readLast: () => null,
      clear: () => undefined,
    },
  };
}

test('T3C-A1 gate held：marks 零调用，返回 held', () => {
  const gate = createWorkspaceWriteGate();
  gate.hold();
  const clock = makeClock();
  const { store } = countingStore();
  let marksCalls = 0;
  const autosave = createWorkspaceAutosave({
    store,
    gate,
    snapshot: () => snapshotOf(K, []),
    marks: () => { marksCalls += 1; },
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
  });
  autosave.schedule();
  assert.equal(clock.pending(), 0, '被门禁拦住时不排定时器');
  assert.equal(autosave.flush(), 'held');
  assert.equal(marksCalls, 0);
});

test('T3C-A2 snapshot 为 null：marks 仍然执行，返回 skipped', () => {
  const { store, writes } = countingStore();
  let marksCalls = 0;
  const autosave = createWorkspaceAutosave({
    store,
    snapshot: () => null,
    marks: () => { marksCalls += 1; },
    setTimer: makeClock().setTimer,
    clearTimer: makeClock().clearTimer,
  });
  assert.equal(autosave.flush(), 'skipped');
  assert.equal(marksCalls, 1, '布局写不下不得连带停掉标记');
  assert.equal(writes.length, 0);
});

test('T3C-A3 marks 抛异常：V1 仍然正常保存，WriteOutcome 不变', () => {
  const { store, writes } = countingStore();
  const autosave = createWorkspaceAutosave({
    store,
    snapshot: () => snapshotOf(K, []),
    marks: () => { throw new Error('marks exploded'); },
    setTimer: makeClock().setTimer,
    clearTimer: makeClock().clearTimer,
  });
  assert.equal(autosave.flush(), 'written');
  assert.equal(writes.length, 1);
});

test('T3C-A4 schedule 与 flush 走同一条写入路径', () => {
  const gate = createWorkspaceWriteGate();
  const clock = makeClock();
  const { store, writes } = countingStore();
  let marksCalls = 0;
  const autosave = createWorkspaceAutosave({
    store, gate, setTimer: clock.setTimer, clearTimer: clock.clearTimer,
    snapshot: () => snapshotOf(K, []),
    marks: () => { marksCalls += 1; },
  });
  autosave.schedule();
  assert.equal(clock.pending(), 1);
  clock.run();
  assert.equal(marksCalls, 1);
  assert.equal(writes.length, 1);
  autosave.flush();
  assert.equal(marksCalls, 2);
  assert.equal(writes.length, 2);
});

test('T3C-A5 flush 同步完成 marks 写入（pagehide 语义）', () => {
  const { store } = countingStore();
  let marksCalls = 0;
  const autosave = createWorkspaceAutosave({
    store,
    snapshot: () => snapshotOf(K, []),
    marks: () => { marksCalls += 1; },
    setTimer: makeClock().setTimer,
    clearTimer: makeClock().clearTimer,
  });
  autosave.flush();
  assert.equal(marksCalls, 1, 'flush 返回时 marks 必须已经跑完，不依赖定时器');
});

// ---------------------------------------------------------------------------
// B. Restorer：KeyedBatch 身份与 unclaimed 生命周期
// ---------------------------------------------------------------------------

interface RestoreHarness {
  restorer: ReturnType<typeof createWorkspaceRestorer>;
  storage: MemStorage;
  state(): WorkspaceState;
  gate: ReturnType<typeof createWorkspaceWriteGate>;
}

function makeRestorer(opts: {
  snapshot?: PersistedWorkspaceV1;
  connect?: () => Promise<{ workspaceKey: string | null; workspaceMode: WorkspaceMode } | null>;
}): RestoreHarness {
  let state: WorkspaceState = {
    ...INITIAL_STATE,
    mode: 'live',
    workspaceMode: 'multi',
    tabs: [] as unknown as WorkspaceState['tabs'],
  };
  const dispatch = (action: WorkspaceAction): void => { state = workspaceReducer(state, action); };
  const storage = new MemStorage();
  if (opts.snapshot) seedSnapshot(storage, opts.snapshot);
  const gate = createWorkspaceWriteGate();
  const restorer = createWorkspaceRestorer({
    getState: () => state,
    getMode: () => 'live',
    dispatch,
    store: createWorkspaceStore(storage),
    gate,
    connectLive: async () => (opts.connect ? opts.connect() : { workspaceKey: K, workspaceMode: 'multi' }),
    openInBackground: async () => ({ ok: true, docId: 'doc-x' }) as never,
    onSettled: () => undefined,
  });
  return { restorer, storage, state: () => state, gate };
}

const hintTab = (path: string): PersistedTab => ({ projectId: null, path, mode: 'live', hadUnsavedChanges: true });

test('T3C-B1 Host 不可用：restoreTabs 之前中断，unclaimed 保留原始批次与 key', async () => {
  const { restorer } = makeRestorer({ snapshot: snapshotOf(K, [hintTab('a.md'), hintTab('b.md')]), connect: async () => null });
  await restorer.restore();
  const batch = restorer.unclaimedBatch();
  assert.equal(batch.workspaceKey, K, '身份必须来自原始快照');
  assert.deepEqual(batch.tabs.map((item) => item.path), ['a.md', 'b.md']);
  assert.deepEqual(restorer.hintBatches(), []);
});

test('T3C-B2 workspace mismatch：unclaimed 同样保留', async () => {
  const { restorer } = makeRestorer({ snapshot: snapshotOf(K, [hintTab('a.md')]), connect: async () => ({ workspaceKey: K2, workspaceMode: 'multi' }) });
  await restorer.restore();
  const batch = restorer.unclaimedBatch();
  assert.equal(batch.workspaceKey, K);
  assert.deepEqual(batch.tabs.map((item) => item.path), ['a.md']);
  assert.deepEqual(restorer.hintBatches(), []);
});

test('T3C-B3 restoreTabs 完成：剩余条目转入 hints / pending，unclaimed 清空', async () => {
  const { restorer } = makeRestorer({ snapshot: snapshotOf(K, [hintTab('a.md')]) });
  const report = await restorer.restore();
  assert.equal(report.status, 'restored');
  assert.deepEqual(restorer.unclaimedBatch(), { workspaceKey: K, tabs: [] }, '处理完才能清空');
  const batches = restorer.hintBatches();
  assert.equal(batches.length, 1);
  assert.equal(batches[0].workspaceKey, K, 'hints 的身份同样来自快照');
  assert.deepEqual(batches[0].tabs.map((item) => item.path), ['a.md']);
  assert.deepEqual(restorer.pendingBatch(), { workspaceKey: K, tabs: [] });
  // 兼容接口保持原样
  assert.deepEqual(restorer.unsavedHints().map((item) => item.path), ['a.md']);
  assert.deepEqual(restorer.pendingTabs(), []);
});

test('T3C-B4 不同 workspaceKey 的批次不能相互认领', async () => {
  const { restorer } = makeRestorer({ snapshot: snapshotOf(K, [hintTab('a.md')]) });
  await restorer.restore();
  const storage = new MemStorage();
  const port = createMarkRuntimePort(restorer, livePort(K2));
  const report = writeMarksIfAllowed(
    stateFor([tab('dirty.md', { dirty: true })], { key: K2 }),
    port,
    { storage, alive: { kind: 'unknown', reason: 'incomplete' } },
  );
  assert.equal(report.status, 'written');
  assert.deepEqual(readUnsavedMarks(storage, K2).marks, [m(null, 'dirty.md')]);
  assert.equal(readUnsavedMarks(storage, K).kind, 'absent', '不得写到别的 key 上');
});

// ---------------------------------------------------------------------------
// C. 原子内存收敛（真实 Restorer 适配器）
// ---------------------------------------------------------------------------

test('T3C-C1 真实适配器原子替换两份状态，其他 key 不受影响', async () => {
  const { restorer } = makeRestorer({ snapshot: snapshotOf(K, [hintTab('a.md')]) });
  await restorer.restore();
  restorer.replaceMarkState(K2, { hints: [m(null, 'other.md')], adoptedCarry: [] });

  restorer.replaceMarkState(K, { hints: [m(null, 'x.md')], adoptedCarry: [m('p1', 'c.md')] });
  assert.deepEqual(restorer.unsavedHints().map((item) => item.path), ['x.md']);
  assert.deepEqual(restorer.adoptedCarry(K), [m('p1', 'c.md')]);
  assert.deepEqual(restorer.adoptedCarry(K2), [], '别的 key 的批次不得被清掉或串味');
  assert.deepEqual(restorer.hintBatches().map((batch) => batch.workspaceKey).sort(), [K, K2].sort());
});

test('T3C-C2 原子替换失败：两份状态均保持原样', async () => {
  const { restorer } = makeRestorer({ snapshot: snapshotOf(K, [hintTab('a.md')]) });
  await restorer.restore();
  restorer.replaceMarkState(K, { hints: [m(null, 'x.md')], adoptedCarry: [m(null, 'c.md')] });

  // (a) hints 自身非法：连 hints 都不能换
  assert.throws(() => {
    restorer.replaceMarkState(K, {
      hints: [m(null, 'ok.md'), m(null, '../escape.md')],
      adoptedCarry: [m(null, 'new-carry.md')],
    });
  });
  assert.deepEqual(restorer.unsavedHints().map((item) => item.path), ['x.md'], 'hints 不得被半替换');
  assert.deepEqual(restorer.adoptedCarry(K), [m(null, 'c.md')], 'carry 不得被半替换');

  // (b) hints 合法但 carry 非法：hints 也不许先落进去（原子性关键）
  assert.throws(() => {
    restorer.replaceMarkState(K, {
      hints: [m(null, 'ok.md')],
      adoptedCarry: [m(null, 'bad\\carry.md')],
    });
  });
  assert.deepEqual(restorer.unsavedHints().map((item) => item.path), ['x.md'], 'carry 校验失败时 hints 必须原样');
  assert.deepEqual(restorer.adoptedCarry(K), [m(null, 'c.md')]);
});

test('T3C-C3 写入成功后，真实 restorer 的内存与落盘记录一致', async () => {
  const { restorer } = makeRestorer({ snapshot: snapshotOf(K, [hintTab('a.md')]) });
  await restorer.restore();
  const storage = new MemStorage();
  const port = createMarkRuntimePort(restorer, livePort(K));
  const report = writeMarksIfAllowed(
    stateFor([tab('dirty.md', { dirty: true })]),
    port,
    { storage, alive: { kind: 'unknown', reason: 'incomplete' } },
  );
  assert.equal(report.status, 'written');
  assert.equal(report.replaced, true);
  const read = readUnsavedMarks(storage, K);
  assert.deepEqual(restorer.unsavedHints().map((item) => item.path), read.marks.map((item) => item.path));
  assert.deepEqual(restorer.adoptedCarry(K), read.carry);
});

// ---------------------------------------------------------------------------
// D. alive 可信度
// ---------------------------------------------------------------------------

test('T3C-D1 Multi 成功拉到的完整项目列表 → trusted', () => {
  const alive = aliveForWrite({
    mode: 'live', workspaceMode: 'multi', workspaceKey: K,
    projects: [{ projectId: 'p1' }, { projectId: 'p2' }],
    verified: { workspaceKey: K, ids: ['p1', 'p2'] },
    identityPending: false,
  });
  assert.equal(alive.kind, 'trusted');
  assert.deepEqual([...(alive.kind === 'trusted' ? alive.ids : [])].sort(), ['p1', 'p2']);
});

test('T3C-D2 成功空列表是可信空集，未验证必须 unknown', () => {
  const emptyTrusted = aliveForWrite({
    mode: 'live', workspaceMode: 'multi', workspaceKey: K, projects: [],
    verified: { workspaceKey: K, ids: [] }, identityPending: false,
  });
  assert.equal(emptyTrusted.kind, 'trusted');
  assert.equal(emptyTrusted.kind === 'trusted' ? emptyTrusted.ids.size : -1, 0);

  const unknown = aliveForWrite({
    mode: 'live', workspaceMode: 'multi', workspaceKey: K, projects: [],
    verified: null, identityPending: false,
  });
  assert.equal(unknown.kind, 'unknown');
});

test('T3C-D3 identity pending / key 不匹配 / 列表已变 → unknown', () => {
  const base = {
    mode: 'live' as const, workspaceMode: 'multi' as const, workspaceKey: K,
    projects: [{ projectId: 'p1' }], verified: { workspaceKey: K, ids: ['p1'] },
    identityPending: false,
  };
  assert.equal(aliveForWrite({ ...base, identityPending: true }).kind, 'unknown');
  assert.equal(aliveForWrite({ ...base, verified: { workspaceKey: K2, ids: ['p1'] } }).kind, 'unknown');
  assert.equal(
    aliveForWrite({ ...base, projects: [{ projectId: 'p1' }, { projectId: 'p9' }] }).kind,
    'unknown',
    '项目表变了但还没有新的完整拉取 → 不得沿用旧集合',
  );
});

test('T3C-D4 Legacy 不使用成员集合丢弃项目条目', () => {
  const alive = aliveForWrite({
    mode: 'live', workspaceMode: 'legacy', workspaceKey: K, projects: [],
    verified: { workspaceKey: K, ids: [] }, identityPending: false,
  });
  assert.equal(alive.kind, 'unknown', 'legacy 下项目条目应进 carry，而不是按"已移除"丢弃');
});

// ---------------------------------------------------------------------------
// E. 失败语义 / 配额 / NOTICE
// ---------------------------------------------------------------------------

test('T3C-E1 标记写入 QuotaExceededError：旧标记不破坏，V1 照常写入', () => {
  const storage = new MemStorage();
  const oldMarks = JSON.stringify({
    version: 1, workspaceKey: K, savedAt: NOW, marks: [m(null, 'old.md')], carry: [],
    degraded: false, commit: { txn: null, digest: digestOf([m(null, 'old.md')], [], false) },
  });
  storage.map.set(unsavedMarkKey(K)!, oldMarks);
  storage.throwQuota.add(unsavedMarkKey(K)!);

  const store = createWorkspaceStore(storage);
  let report: MarkWriterReport | null = null;
  const autosave = createWorkspaceAutosave({
    store,
    snapshot: () => snapshotOf(K, []),
    marks: () => {
      report = writeMarksIfAllowed(
        stateFor([tab('dirty.md', { dirty: true })]),
        createMarkRuntimePort({
          hintBatches: () => [], unclaimedBatch: () => ({ workspaceKey: null, tabs: [] }),
          pendingBatch: () => ({ workspaceKey: null, tabs: [] }),
          adoptedCarry: () => [], replaceMarkState: () => undefined,
        }, livePort(K)),
        { storage, alive: { kind: 'unknown', reason: 'incomplete' } },
      );
    },
    setTimer: makeClock().setTimer,
    clearTimer: makeClock().clearTimer,
  });
  assert.equal(autosave.flush(), 'written', 'V1 返回语义不变');
  assert.equal((report as MarkWriterReport | null)?.status, 'quota');
  assert.equal(storage.map.get(unsavedMarkKey(K)!), oldMarks, '旧标记逐字节不变');
  assert.equal(storage.map.has(storageKeyFor(K)), true, 'V1 仍然写入');
});

test('T3C-E4 guarded / transaction-conflict 不改变 V1 原有返回语义', () => {
  for (const mode of ['guarded', 'conflict'] as const) {
    const storage = new MemStorage();
    storage.map.set(unsavedMarkKey(K)!, JSON.stringify({
      version: 1, workspaceKey: K, savedAt: NOW, marks: [m(null, 'old.md')], carry: [],
      degraded: false, commit: { txn: null, digest: digestOf([m(null, 'old.md')], [], false) },
    }));
    if (mode === 'guarded') storage.map.set('ws:workspace:v1:unsaved:moving:corrupt', '{"broken":');
    else storage.map.set('ws:workspace:v1:unsaved:moving', JSON.stringify({
      version: 1, savedAt: NOW,
      entries: [{ txn: 't9', kind: 'move', from: K, to: K2, ts: NOW, digest: digestOf([], [], false), attempts: 0, phase: 'planned', degraded: false }],
    }));
    const before = storage.map.get(unsavedMarkKey(K)!);

    let report: MarkWriterReport | null = null;
    const autosave = createWorkspaceAutosave({
      store: createWorkspaceStore(storage),
      snapshot: () => snapshotOf(K, []),
      marks: () => {
        report = writeMarksIfAllowed(
          stateFor([tab('dirty.md', { dirty: true })]),
          createMarkRuntimePort({
            hintBatches: () => [], unclaimedBatch: () => ({ workspaceKey: null, tabs: [] }),
            pendingBatch: () => ({ workspaceKey: null, tabs: [] }),
            adoptedCarry: () => [], replaceMarkState: () => undefined,
          }, livePort(K)),
          { storage, alive: { kind: 'unknown', reason: 'incomplete' } },
        );
      },
      setTimer: makeClock().setTimer,
      clearTimer: makeClock().clearTimer,
    });
    assert.equal(autosave.flush(), 'written', `${mode}: V1 返回语义不变`);
    assert.equal((report as MarkWriterReport | null)?.status, mode === 'guarded' ? 'guarded' : 'transaction-conflict');
    assert.equal(storage.map.get(unsavedMarkKey(K)!), before, `${mode}: 旧标记不变`);
    assert.equal(storage.map.has(storageKeyFor(K)), true, `${mode}: V1 仍然写入`);
  }
});

test('T3C-E2 NOTICE 按 key + 状态去重，写入成功不提示', () => {
  const gate = createNoticeGate();
  const quota = { status: 'quota' } as MarkWriterReport;
  const written = { status: 'written' } as MarkWriterReport;
  const first = gate.take(K, quota);
  assert.ok(first && first.includes('未写入'));
  assert.equal(gate.take(K, quota), null, '同一 key 同一状态只提示一次');
  assert.ok(gate.take(K2, quota), '换工作区可以再提示');
  assert.equal(gate.take(K2, written), null, 'written 不提示');
  assert.ok(gate.take(K2, quota), '状态变化后允许再次提示');
});

test('T3C-E3 NOTICE 文案不暗示正文已保存', () => {
  const gate = createNoticeGate();
  for (const status of ['capacity', 'too-large', 'quota', 'guarded', 'transaction-conflict', 'written-sync-failed', 'port-failed'] as const) {
    const text = gate.take(K, { status } as MarkWriterReport);
    assert.ok(text, `${status} 必须有文案`);
    assert.equal(/已保存|已恢复|草稿已/.test(text!), false, `${status} 文案不得暗示正文已保存：${text}`);
  }
});

// ---------------------------------------------------------------------------
// F. 序列化器仍可独立工作（V1 不被标记通道改变）
// ---------------------------------------------------------------------------

test('T3C-F1 标记接入不改变 V1 序列化结果', () => {
  const state = stateFor([tab('a.md', { dirty: true })]);
  const snap = serializeWorkspace(state, { workspaceKey: K });
  assert.ok(snap);
  assert.deepEqual(snap!.tabs.map((item) => item.path), ['a.md']);
  assert.equal(snap!.version, 1);
});
