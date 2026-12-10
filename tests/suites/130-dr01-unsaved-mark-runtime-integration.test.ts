/**
 * DR01 / TASK-3C：Writer 运行时接入（Autosave / Restorer / Provider 适配）。
 *
 * 使用**真实**的 autosave / writer / restorer / store 与真实端口适配器；
 * 只替换存储（MemStorage）与 Host 连接（纯数据 Promise），不复制任何生产实现。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { captureMarkReceipt, consumeConfirmedMark } from '../../apps/shell/src/state/unsaved-mark-consumption.ts';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createHarness, writeProjectFile } from '../helpers.ts';

import type { WorkspaceMode } from '../../apps/shell/src/client/client-api.ts';
import type { ClientMode, DocTab, WorkspaceAction, WorkspaceState } from '../../apps/shell/src/state/types.ts';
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
  MARKS_LAST_KEY,
  MARKS_MOVING_KEY,
  MARKS_MOVING_CORRUPT_KEY,
  readMoving,
  readQuarantine,
  repairJournal,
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
  ALL_MARK_WRITER_STATUSES,
  aliveForWrite,
  createMarkRuntimePort,
  createNoticeGate,
  noticeTextFor,
} from '../../apps/shell/src/state/unsaved-mark-runtime.ts';

const K = 'a'.repeat(64);
const K2 = 'b'.repeat(64);
const NOW = '2026-12-02T00:00:00.000Z';
const m = (projectId: string | null, path: string): UnsavedMark => ({ projectId, path });

class MemStorage implements StorageLike {
  readonly map = new Map<string, string>();
  writes = 0;
  removes = 0;
  /** 写/删调用的真实顺序（`quota:<key>` 表示该键的写入被配额拒绝）。 */
  readonly order: string[] = [];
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
      this.order.push(`quota:${key}`);
      const err = new Error(`quota ${key}`);
      err.name = 'QuotaExceededError';
      throw err;
    }
    this.order.push(key);
    this.map.set(key, value);
  }
  removeItem(key: string): void {
    this.removes += 1;
    this.order.push(`remove:${key}`);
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
  dispatch(action: WorkspaceAction): void;
}

function makeRestorer(opts: {
  snapshot?: PersistedWorkspaceV1;
  independentMarks?: boolean;
  probeIdentity?: () => Promise<{workspaceKey: string | null; workspaceMode: WorkspaceMode} | null>;
  initialMode?: ClientMode;
  reclaim?: (tabs: readonly PersistedTab[]) => Promise<{ closed: number; blocked: number; failed: number }>;
  connect?: () => Promise<{ workspaceKey: string | null; workspaceMode: WorkspaceMode } | null>;
  /** 恢复前 state 里已有的项目（决定 `resolveRestorableNode` 能否合成候选节点）。 */
  projects?: WorkspaceState['projects'];
  /** 恢复期间界面停在哪个工作区；默认与快照无关，用来证明批次身份**不**取自它。 */
  currentKey?: string | null;
  /** 替换后台打开实现（可用来暂停 / 登记标签）。 */
  open?: (
    node: { id: string; path?: string },
    projectId: string | null,
  ) => Promise<{ ok: true; docId: string } | { ok: false; errorCode?: string }>;
}): RestoreHarness {
  let state: WorkspaceState = {
    ...INITIAL_STATE,
    mode: opts.initialMode ?? 'live',
    workspaceMode: 'multi',
    workspaceKey: opts.currentKey === undefined ? INITIAL_STATE.workspaceKey : opts.currentKey,
    projects: opts.projects ?? [],
    tabs: [] as unknown as WorkspaceState['tabs'],
  };
  const dispatch = (action: WorkspaceAction): void => { state = workspaceReducer(state, action); };
  const storage = new MemStorage();
  if (opts.snapshot) seedSnapshot(storage, opts.snapshot);
  const gate = createWorkspaceWriteGate();
  const restorer = createWorkspaceRestorer({
    getState: () => state,
    getMode: () => state.mode,
    dispatch,
    store: createWorkspaceStore(storage),
    ...(opts.independentMarks ? { marksStorage: storage } : {}),
    probeIdentity: opts.probeIdentity,
    reclaimStaleViews: opts.reclaim,
    gate,
    connectLive: async () => (opts.connect ? opts.connect() : { workspaceKey: K, workspaceMode: 'multi' }),
    openInBackground: async (node, projectId) => {
      if (opts.open) return (await opts.open(node, projectId)) as never;
      return { ok: true, docId: 'doc-x' } as never;
    },
    onSettled: () => undefined,
  });
  return { restorer, storage, state: () => state, gate, dispatch };
}

const hintTab = (path: string, projectId: string | null = null): PersistedTab =>
  ({ projectId, path, mode: 'live', hadUnsavedChanges: true });

const liveTab = (path: string, projectId: string | null = null): PersistedTab =>
  ({ projectId, path, mode: 'live', hadUnsavedChanges: false });

/** 后台打开成功后真实登记一个标签（与 Provider 的 openInBackground 一致的效果）。 */
function docTabOf(docId: string, path: string, projectId: string | null): DocTab {
  return {
    docId,
    projectId,
    path,
    title: path,
    extension: '.md',
    buffer: '',
    dirty: false,
    mode: 'live',
    sessionId: `s-${docId}`,
    viewId: `v-${docId}`,
    baseVersion: 'sha256:aaa',
    revision: 0,
    documentState: 'CLEAN',
    saving: false,
    lastStatus: null,
    errorCode: null,
  };
}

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
  for (const status of ['capacity', 'too-large', 'quota', 'guarded', 'transaction-conflict', 'written-sync-failed', 'port-failed', 'verify-failed', 'delete-unconfirmed'] as const) {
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

// ---------------------------------------------------------------------------
// R1-A. NOTICE 状态覆盖（TASK-3C-R1 §3）
// ---------------------------------------------------------------------------

/** 不得出现的误导性表达：任何提示都不能说正文已经保存 / 已经恢复。 */
const MISLEADING = /已保存|已恢复|草稿已/;

test('T3C-R1A1 全状态显式归类：17 种状态无一遗漏，静默项必须有理由', () => {
  assert.equal(ALL_MARK_WRITER_STATUSES.length, 17, '状态联合新增成员必须同步归类');
  assert.equal(new Set(ALL_MARK_WRITER_STATUSES).size, 17, '不得重复');

  const silent = ALL_MARK_WRITER_STATUSES.filter((status) => noticeTextFor(status) === null);
  // 静默集合是**显式策略**，不是漏配：成功项 + 不该写的路径 + 无可执行动作的暂缓
  assert.deepEqual(
    [...silent].sort(),
    ['alive-unknown', 'invalid-mode', 'skipped-demo', 'skipped-invalid-key', 'written', 'written-pointer-failed'].sort(),
  );

  const spoken = ALL_MARK_WRITER_STATUSES.filter((status) => noticeTextFor(status) !== null);
  assert.equal(spoken.length, 11);
  for (const status of spoken) {
    const text = noticeTextFor(status);
    assert.ok(text && text.length > 0, `${status} 文案不得为空串`);
    assert.equal(MISLEADING.test(text!), false, `${status} 文案不得暗示正文已保存或给出确定性写入结论：${text}`);
  }
});

test('T3C-R1A2 verify-failed：结果未确认，既不能说"未写入"也不能说"已写入"', () => {
  const text = noticeTextFor('verify-failed');
  assert.ok(text, 'verify-failed 必须提示');
  assert.ok(/校验|确认/.test(text!), `必须描述"未能确认"：${text}`);
  assert.equal(/未写入|没有写入|已写入|写入成功/.test(text!), false, `不得给出确定性写入结论：${text}`);
  // 语义依据：writeMarksRecord 的 wroteRecord 在 verify-failed 时可能为 true
  assert.equal(/已保存|已恢复|草稿已/.test(text!), false);
});

test('T3C-R1A3 delete-unconfirmed：删除未被确认，不宣称已删除也不宣称已保留', () => {
  const text = noticeTextFor('delete-unconfirmed');
  assert.ok(text, 'delete-unconfirmed 必须提示');
  assert.ok(/未.*确认|未能确认/.test(text!), `必须描述"未能确认"：${text}`);
  assert.equal(/已删除|已保留|已清空/.test(text!), false, `不得给出确定性删除/保留结论：${text}`);
});

test('T3C-R1A4 去重与重提示：失败 → 成功 → 同一失败必须重新提示', () => {
  const gate = createNoticeGate();
  const verify = { status: 'verify-failed' } as MarkWriterReport;
  const unconfirmed = { status: 'delete-unconfirmed' } as MarkWriterReport;
  assert.ok(gate.take(K, verify));
  assert.equal(gate.take(K, verify), null, '同 key 同状态只提示一次');
  assert.ok(gate.take(K, unconfirmed), '状态变化可以再提示');
  assert.equal(gate.take(K, { status: 'written' } as MarkWriterReport), null);
  assert.ok(gate.take(K, verify), '成功之后同类失败允许重新提示');
  assert.ok(gate.take(K2, verify), '换 key 后必须重新提示（去重键含 workspaceKey）');
});

test('T3C-R1A5 written-pointer-failed 静默，但原因必须可解释（指针会自愈）', () => {
  assert.equal(noticeTextFor('written-pointer-failed'), null);
  assert.equal(noticeTextFor('written'), null);
  assert.ok(noticeTextFor('written-sync-failed'), '内存未同步属于需要用户知道的降级');
});

// ---------------------------------------------------------------------------
// R1-B. Restorer 用户接管 / 中断（真实 createWorkspaceRestorer）
// ---------------------------------------------------------------------------

test('T3C-R1B1 connectLive 等待期间被接管：中断 + unclaimed 保留原始批次与原始 key', async () => {
  type Connected = { workspaceKey: string | null; workspaceMode: WorkspaceMode };
  let releaseConnect!: (value: Connected) => void;
  const connecting = new Promise<Connected>((resolve) => { releaseConnect = resolve; });

  const h = makeRestorer({
    snapshot: snapshotOf(K, [hintTab('a.md'), hintTab('b.md')]),
    connect: () => connecting,
    // 界面此刻停在**另一个**工作区：批次身份绝不能取自它
    currentKey: K2,
  });

  const running = h.restorer.restore();
  // 连接还没返回，用户已经开始操作（打开别的文件 / 切模式）
  h.restorer.noteInteraction();
  releaseConnect({ workspaceKey: K, workspaceMode: 'multi' });
  const report = await running;

  assert.equal(report.status, 'interrupted');
  assert.equal(report.reason, 'superseded');

  const unclaimed = h.restorer.unclaimedBatch();
  assert.equal(unclaimed.workspaceKey, K, '来源身份只能是原始快照的 key');
  assert.deepEqual(unclaimed.tabs.map((item) => item.path), ['a.md', 'b.md']);

  const pending = h.restorer.pendingBatch();
  assert.equal(pending.workspaceKey, K);
  assert.deepEqual(pending.tabs.map((item) => item.path), ['a.md', 'b.md'], '一个都没处理 → 全部结转');

  assert.deepEqual(h.restorer.hintBatches(), [], '中断发生在 restoreTabs 之前，还没识别出任何提示');
  assert.equal(h.state().workspaceKey, K2, '当前工作区仍是 K2；批次不得跟着它走');
});

test('T3C-R1B2 restoreTabs 执行期间被接管：已登记不重复、未完成进 pending、unclaimed 保留到返回', async () => {
  let harness!: RestoreHarness;
  let releaseOpen!: () => void;
  let reachedOpen!: () => void;
  const opening = new Promise<void>((resolve) => { reachedOpen = resolve; });
  // 用可变容器承接闭包里的赋值：`let` 在断言后会被 TS 收窄成 null
  const seen: { midFlight: { key: string | null; tabs: string[] } | null } = { midFlight: null };

  harness = makeRestorer({
    snapshot: snapshotOf(K, [
      liveTab('a.md', 'p1'),
      hintTab('hint.md', 'p1'),
      liveTab('b.md', 'p1'),
    ]),
    projects: [{ projectId: 'p1', name: 'P1', status: 'READY' }],
    currentKey: K2,
    open: async (node) => {
      if (node.path === 'b.md') {
        const batch = harness.restorer.unclaimedBatch();
        seen.midFlight = { key: batch.workspaceKey, tabs: batch.tabs.map((item) => item.path) };
        reachedOpen();
        await new Promise<void>((resolve) => { releaseOpen = resolve; });
        // 接管后这次打开没有登记成标签（模拟被用户的打开操作抢先）
        return { ok: true, docId: 'doc-b-unregistered' };
      }
      harness.dispatch({ type: 'OPEN_TAB_BACKGROUND', tab: docTabOf(node.id, node.path ?? '', 'p1') });
      return { ok: true, docId: node.id };
    },
  });

  const running = harness.restorer.restore();
  await opening;
  // 打开等待期间用户接管（打开别的文件 → Provider 会 noteInteraction）
  harness.restorer.noteInteraction();
  releaseOpen();
  const report = await running;

  assert.equal(report.status, 'interrupted');
  assert.equal(report.tabsRestored, 1, 'a.md 已经登记成标签');
  assert.equal(report.draftsPending, 1);

  assert.ok(seen.midFlight, '必须真的走到 openInBackground');
  assert.equal(seen.midFlight.key, K, 'restoreTabs 执行期间 unclaimed 仍用快照 key');
  assert.deepEqual(
    seen.midFlight.tabs,
    ['a.md', 'hint.md', 'b.md'],
    'unclaimed 在 restoreTabs 返回前不得清空',
  );

  const pending = harness.restorer.pendingBatch();
  assert.equal(pending.workspaceKey, K);
  assert.deepEqual(pending.tabs.map((item) => item.path), ['b.md'], '未完成的标签进 pending');
  assert.equal(
    pending.tabs.some((item) => item.path === 'a.md'),
    false,
    '已经登记成标签的条目不得重复进入 pending',
  );

  const hints = harness.restorer.hintBatches();
  assert.equal(hints.length, 1);
  assert.equal(hints[0]?.workspaceKey, K);
  assert.deepEqual(hints[0]?.tabs.map((item) => item.path), ['hint.md'], '已识别的未保存提示必须保留');

  assert.deepEqual(harness.restorer.unclaimedBatch(), { workspaceKey: K, tabs: [] }, '只有 restoreTabs 返回后才清空');
  assert.equal(harness.state().workspaceKey, K2, '批次身份不得跨工作区借用');
});

// ---------------------------------------------------------------------------
// R1-C. identity pending × 真实 Autosave 门禁
// ---------------------------------------------------------------------------

test('T3C-R1C1 identity pending：真实 Gate 同时拦住 marks 与 V1，放行后按原顺序恢复', () => {
  const storage = new MemStorage();
  const inner = createWorkspaceStore(storage);
  /** marks 与 V1 的真实调用顺序（marks 只计数，不落盘）。 */
  const events: string[] = [];
  let v1Writes = 0;
  const store = {
    ...inner,
    write: (snap: PersistedWorkspaceV1) => {
      v1Writes += 1;
      events.push('v1');
      return inner.write(snap);
    },
  };
  const gate = createWorkspaceWriteGate();
  const clock = makeClock();
  let marksCalls = 0;
  const autosave = createWorkspaceAutosave({
    store,
    gate,
    snapshot: () => snapshotOf(K, []),
    marks: () => { marksCalls += 1; events.push('marks'); },
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
  });

  gate.holdIdentity();
  assert.equal(gate.identityPending(), true);

  autosave.schedule();
  assert.equal(clock.pending(), 0, '身份待同步期间不排有效写入定时器');
  assert.equal(autosave.flush(), 'held');
  assert.equal(marksCalls, 0, 'marks 一次都不得调用');
  assert.equal(v1Writes, 0, 'V1 store.write 一次都不得调用');
  assert.deepEqual(events, [], '没有任何一次写入尝试');
  assert.equal(storage.writes, 0, '底层存储一次都没被调用');
  assert.equal(storage.map.size, 0, '存储没有任何修改');

  gate.releaseIdentity();
  autosave.schedule();
  assert.equal(clock.pending(), 1, '身份恢复后定时器正常排上');
  clock.run();
  assert.equal(marksCalls, 1);
  assert.equal(v1Writes, 1);
  assert.equal(autosave.flush(), 'written');
  assert.equal(marksCalls, 2);
  assert.equal(v1Writes, 2);
  assert.ok(storage.map.has(storageKeyFor(K)), 'V1 已写入');

  // 每次写入都是 marks 在前、V1 在后；V1 内部又是记录在前、LAST 在后
  assert.deepEqual(events, ['marks', 'v1', 'marks', 'v1'], 'marks 必须先于 V1');
  assert.deepEqual(storage.order, [storageKeyFor(K), LAST_KEY, storageKeyFor(K), LAST_KEY], 'V1 先记录后 LAST');
});

test('T3C-R1C2 identity pending 与恢复门禁是两个独立轴：held 期间同样零写入', () => {
  const storage = new MemStorage();
  const gate = createWorkspaceWriteGate();
  let marksCalls = 0;
  const autosave = createWorkspaceAutosave({
    store: createWorkspaceStore(storage),
    gate,
    snapshot: () => snapshotOf(K, []),
    marks: () => { marksCalls += 1; },
    setTimer: makeClock().setTimer,
    clearTimer: makeClock().clearTimer,
  });
  gate.holdIdentity();
  gate.hold();
  gate.releaseIdentity();
  assert.equal(gate.allowsWrite(), false, '身份放行不等于恢复放行');
  assert.equal(autosave.flush(), 'held');
  assert.equal(marksCalls, 0);
  assert.equal(storage.writes, 0);
});

// ---------------------------------------------------------------------------
// R1-D. 配额顺序风险验证（marks-before-snapshot，策略不改）
// ---------------------------------------------------------------------------

test('T3C-R1D1 marks 先写成功、V1 配额失败：旧快照与 LAST_KEY 逐字节不变，标记不回滚', () => {
  const storage = new MemStorage();
  const oldSnapshot = snapshotOf(K, [liveTab('old.md')]);
  seedSnapshot(storage, oldSnapshot);
  const oldRaw = storage.map.get(storageKeyFor(K))!;
  const oldLast = storage.map.get(LAST_KEY)!;
  // 只让 V1 记录键耗尽配额
  storage.throwQuota.add(storageKeyFor(K));

  let report: MarkWriterReport | null = null;
  const autosave = createWorkspaceAutosave({
    store: createWorkspaceStore(storage),
    snapshot: () => snapshotOf(K, [liveTab('new.md')]),
    marks: () => {
      report = writeMarksIfAllowed(
        stateFor([tab('dirty.md', { dirty: true })]),
        createMarkRuntimePort({
          hintBatches: () => [],
          unclaimedBatch: () => ({ workspaceKey: null, tabs: [] }),
          pendingBatch: () => ({ workspaceKey: null, tabs: [] }),
          adoptedCarry: () => [],
          replaceMarkState: () => undefined,
        }, livePort(K)),
        { storage, alive: { kind: 'unknown', reason: 'incomplete' } },
      );
    },
    setTimer: makeClock().setTimer,
    clearTimer: makeClock().clearTimer,
  });

  assert.equal(autosave.flush(), 'quota', '布局保存必须如实报告失败');
  assert.equal((report as MarkWriterReport | null)?.status, 'written', '标记记录先写成功');

  assert.equal(storage.map.get(storageKeyFor(K)), oldRaw, '旧 V1 快照逐字节不变');
  assert.equal(storage.map.get(LAST_KEY), oldLast, 'LAST_KEY 不得被错误更新');
  assert.deepEqual(
    readUnsavedMarks(storage, K).marks,
    [m(null, 'dirty.md')],
    '已经验证成功的标记不得因 V1 失败而回滚',
  );

  // 顺序证据：标记记录写入发生在 V1 记录键被配额拒绝之前
  const marksAt = storage.order.indexOf(unsavedMarkKey(K)!);
  const quotaAt = storage.order.indexOf(`quota:${storageKeyFor(K)}`);
  assert.ok(marksAt >= 0, '标记记录必须真的写过');
  assert.ok(quotaAt > marksAt, `marks-before-snapshot 顺序必须保持：${storage.order.join(' → ')}`);
});


// REL-FINAL-04C: preserve the frozen D4 all-refusal contract until the full
// R7 0c + migration/recovery protocol is implemented and independently reviewed.
function isolationFixture() {
  const storage = new MemStorage();
  const old = [m(null, 'old.md')];
  const key = unsavedMarkKey(K)!;
  storage.map.set(key, JSON.stringify({
    version: 1, workspaceKey: K, savedAt: NOW, marks: old, carry: [],
    degraded: false, commit: { txn: null, digest: digestOf(old, [], false) },
  }));
  storage.map.set(MARKS_LAST_KEY, JSON.stringify({
    version: 1, workspaceKey: K, savedAt: NOW, digest: digestOf(old, [], false),
    mode: 'legacy', projects: [],
  }));
  const broken = '{"entries":';
  storage.map.set(MARKS_MOVING_KEY, broken);
  let replacements = 0;
  const port = createMarkRuntimePort({
    hintBatches: () => [],
    unclaimedBatch: () => ({ workspaceKey: null, tabs: [] }),
    pendingBatch: () => ({ workspaceKey: null, tabs: [] }),
    adoptedCarry: () => [],
    replaceMarkState: () => { replacements += 1; },
  }, livePort(K));
  const write = () => writeMarksIfAllowed(
    stateFor([tab('new.md', { dirty: true })]), port,
    { storage, alive: { kind: 'unknown', reason: 'incomplete' } },
  );
  return { storage, key, broken, write, replacements: () => replacements };
}

test('Q04C-01 actual corrupt journal blocks production writer without any mark/pointer/log mutation', () => {
  const f = isolationFixture();
  assert.equal(readMoving(f.storage).kind, 'invalid');
  assert.equal(readQuarantine(f.storage).kind, 'unset');
  const before = new Map(f.storage.map);
  const report = f.write();
  assert.equal(report.status, 'guarded');
  assert.equal(report.replaced, false);
  assert.equal(f.replacements(), 0);
  assert.equal(f.storage.writes, 0);
  assert.equal(f.storage.removes, 0);
  assert.deepEqual(f.storage.map, before);
  assert.deepEqual(readUnsavedMarks(f.storage, K).marks, [m(null, 'old.md')]);
});

test('Q04C-02 real repair primitive retains raw damage, rebuilds journal but never silently lifts quarantine', () => {
  const f = isolationFixture();
  const oldRecord = f.storage.map.get(f.key);
  const oldPointer = f.storage.map.get(MARKS_LAST_KEY);
  assert.deepEqual(repairJournal(f.storage, f.broken), { ok: true, quarantined: true });
  assert.equal(readQuarantine(f.storage).kind, 'present');
  assert.equal(f.storage.map.get(MARKS_MOVING_CORRUPT_KEY), f.broken);
  const moving = readMoving(f.storage);
  assert.equal(moving.kind, 'present');
  if (moving.kind === 'present') assert.deepEqual(moving.entries, []);
  assert.equal(f.storage.map.get(f.key), oldRecord);
  assert.equal(f.storage.map.get(MARKS_LAST_KEY), oldPointer);
  const before = new Map(f.storage.map), writes = f.storage.writes, removes = f.storage.removes;
  assert.equal(f.write().status, 'guarded');
  assert.deepEqual(f.storage.map, before);
  assert.equal(f.storage.writes, writes);
  assert.equal(f.storage.removes, removes);
  assert.equal(f.replacements(), 0);
  assert.equal(repairJournal(f.storage, f.broken).ok, false, 'cannot replay stale damage against rebuilt log');
  assert.deepEqual(f.storage.map, before);
});

test('Q04C-03 actual autosave executes guarded mark path even when V1 cannot be written; visible notice and old bytes preserved', () => {
  const f = isolationFixture();
  assert.deepEqual(repairJournal(f.storage, f.broken), { ok: true, quarantined: true });
  seedSnapshot(f.storage, snapshotOf(K, [hintTab('old.md')]));
  const before = new Map(f.storage.map), writes = f.storage.writes, removes = f.storage.removes;
  const gate = createNoticeGate();
  const clock = makeClock();
  const notices: string[] = [];
  let markCalls = 0;
  const autosave = createWorkspaceAutosave({
    store: createWorkspaceStore(f.storage),
    // Explicitly represents the existing strict V1 non-writable outcome.
    snapshot: () => null,
    marks: () => {
      markCalls += 1;
      const report = f.write();
      assert.equal(report.status, 'guarded');
      const text = gate.take(K, report);
      if (text !== null) notices.push(text);
    },
    setTimer: clock.setTimer, clearTimer: clock.clearTimer,
  });
  autosave.schedule(); clock.run();
  assert.equal(autosave.flush(), 'skipped');
  assert.equal(markCalls, 2);
  assert.equal(notices.length, 1, 'same-key same-status dedup remains intact');
  assert.match(notices[0], /未保存提示可能不完整/);
  assert.match(notices[0], /请先保存正文/);
  assert.equal(MISLEADING.test(notices[0]), false);
  assert.deepEqual(f.storage.map, before);
  assert.equal(f.storage.writes, writes);
  assert.equal(f.storage.removes, removes);
  assert.equal(f.replacements(), 0);
  assert.equal(createWorkspaceStore(f.storage).readLast()?.tabs[0].hadUnsavedChanges, true);
});

test('Q04C-04 valid V1 save and subsequent read remain independent of quarantined marks', () => {
  const f = isolationFixture();
  assert.deepEqual(repairJournal(f.storage, f.broken), { ok: true, quarantined: true });
  const before = new Map(f.storage.map);
  const state = stateFor([tab('new.md', { dirty: true })]);
  const snap = serializeWorkspace(state, { workspaceKey: K });
  assert.ok(snap);
  assert.equal(snap!.tabs[0].hadUnsavedChanges, true);
  let status = '';
  const autosave = createWorkspaceAutosave({
    store: createWorkspaceStore(f.storage),
    snapshot: () => snap,
    marks: () => { status = f.write().status; },
  });
  assert.equal(autosave.flush(), 'written');
  assert.equal(status, 'guarded');
  for (const [key, raw] of before) assert.equal(f.storage.map.get(key), raw);
  assert.equal(createWorkspaceStore(f.storage).readLast()?.tabs[0].hadUnsavedChanges, true);
  assert.equal(f.replacements(), 0);
});

test('Q04C-05 real document service disk commit works with guarded marker storage; no claim of draft recovery', async () => {
  const f = isolationFixture();
  assert.deepEqual(repairJournal(f.storage, f.broken), { ok: true, quarantined: true });
  const before = new Map(f.storage.map);
  const h = await createHarness();
  try {
    await writeProjectFile(h.root, 'new.md', 'original\n');
    const opened = await h.document.openSession({ resourceId: 'q04c-doc', path: 'new.md', provider: h.provider });
    h.document.applyEdit(opened.sessionId, 'confirmed new text\n');
    assert.equal(f.write().status, 'guarded');
    const result = await h.document.save(opened.sessionId, (b) => b);
    assert.equal(result.status, 'COMMITTED');
    assert.equal(await readFile(join(h.root, 'new.md'), 'utf8'), 'confirmed new text\n');
    assert.equal(h.document.getSession(opened.sessionId)?.dirty, false);
    assert.deepEqual(f.storage.map, before);
  } finally { await h.cleanup(); }
});

test('Q04C-06 healthy fresh storage still writes, and same-key V1 reader does not invent independent mark recovery', () => {
  const f = isolationFixture();
  // A separate healthy storage is a control, not a production quarantine-clear operation.
  const healthy = new MemStorage();
  const report = writeMarksIfAllowed(stateFor([tab('new.md', { dirty: true })]),
    createMarkRuntimePort({
      hintBatches: () => [], unclaimedBatch: () => ({ workspaceKey: null, tabs: [] }),
      pendingBatch: () => ({ workspaceKey: null, tabs: [] }),
      adoptedCarry: () => [], replaceMarkState: () => undefined,
    }, livePort(K)), { storage: healthy, alive: { kind: 'unknown', reason: 'incomplete' } });
  assert.equal(report.status, 'written');
  assert.deepEqual(readUnsavedMarks(healthy, K).marks, [m(null, 'new.md')]);
  // Current V1 reader consumes V1 snapshots only; this evidence explicitly
  // records the missing integration, not a completed restoration guarantee.
  seedSnapshot(f.storage, snapshotOf(K, []));
  assert.deepEqual(createWorkspaceStore(f.storage).readLast()?.tabs, []);
  assert.deepEqual(readUnsavedMarks(f.storage, K).marks, [m(null, 'old.md')]);
});


// REL-FINAL-04C-R1: real restorer + same-key mark storage. Keep old Q04C-06
// V1 reader boundary assertion: readLast is still a V1-only metadata reader.
function seedIndependent(storage: MemStorage, key: string, marks: UnsavedMark[], carry: UnsavedMark[] = [], degraded = false) {
  storage.map.set(unsavedMarkKey(key)!, JSON.stringify({
    version: 1, workspaceKey: key, savedAt: NOW, marks, carry, degraded,
    commit: { txn: null, digest: digestOf(marks, carry, degraded) },
  }));
}

test('MR1-01 same-key restore merges old clean flag and marker-only hints without opening or reclaiming marker-only files', async () => {
  const opened: string[] = [], reclaimed: string[] = [];
  const h = makeRestorer({
    snapshot: snapshotOf(K, [liveTab('stale-clean.md'), hintTab('v1-dirty.md')]),
    independentMarks: true,
    connect: async () => ({ workspaceKey: K, workspaceMode: 'legacy' }),
    open: async node => { opened.push(node.path ?? node.id); return { ok: false }; },
    reclaim: async tabs => { reclaimed.push(...tabs.map(t => t.path)); return { closed: 0, blocked: 0, failed: 0 }; },
  });
  seedIndependent(h.storage, K, [m(null, 'stale-clean.md'), m(null, 'new-only.md'), m(null, 'new-only.md')], [m('other', 'carry.md')]);
  const before = new Map(h.storage.map);
  const report = await h.restorer.restore();
  assert.equal(report.status, 'restored');
  assert.equal(report.tabsRequested, 3);
  assert.equal(report.draftsPending, 3);
  assert.equal(report.tabsRestored, 0);
  assert.deepEqual(opened, []);
  assert.deepEqual(reclaimed.sort(), ['stale-clean.md', 'v1-dirty.md']);
  assert.deepEqual(h.restorer.unsavedHints().map(t => t.path).sort(), ['new-only.md', 'stale-clean.md', 'v1-dirty.md']);
  assert.deepEqual(h.restorer.adoptedCarry(K), [m('other', 'carry.md')]);
  assert.match(report.notice, /正文未持久化/);
  assert.deepEqual(h.storage.map, before);
  assert.equal(h.storage.writes, 0);
  assert.equal(h.storage.removes, 0);
  const next = writeMarksIfAllowed(stateFor([]), createMarkRuntimePort(h.restorer, livePort(K)), {
    storage: h.storage, alive: { kind: 'unknown', reason: 'incomplete' },
  });
  assert.equal(next.status, 'written');
  assert.deepEqual(readUnsavedMarks(h.storage, K).marks.map(x=>x.path).sort(), ['new-only.md','stale-clean.md','v1-dirty.md']);
  assert.deepEqual(readUnsavedMarks(h.storage, K).carry, [m('other','carry.md')]);
});

test('MR1-02 mismatched V1 adopts current Host key only, does not merge or open old files', async () => {
  let opens = 0;
  const h = makeRestorer({
    snapshot: snapshotOf(K, [hintTab('old-v1.md')]), independentMarks: true,
    connect: async () => ({ workspaceKey: K2, workspaceMode: 'legacy' }),
    open: async () => { opens += 1; return { ok: false }; },
  });
  seedIndependent(h.storage, K, [m(null,'old-mark.md')]);
  seedIndependent(h.storage, K2, [m(null,'current-mark.md')]);
  const before = new Map(h.storage.map);
  const report = await h.restorer.restore();
  assert.equal(report.reason,'workspace-mismatch');
  assert.equal(report.draftsPending,0);
  assert.equal(opens,0);
  assert.match(report.notice,/当前工作区另有 1 个文件/);
  assert.deepEqual(h.restorer.hintBatches(), [{workspaceKey:K2,tabs:[hintTab('current-mark.md')]}]);
  assert.equal(h.restorer.unclaimedBatch().workspaceKey,K);
  assert.deepEqual(h.storage.map,before);
  const next=writeMarksIfAllowed(stateFor([],{key:K2}),createMarkRuntimePort(h.restorer,livePort(K2)),{
    storage:h.storage,alive:{kind:'unknown',reason:'incomplete'},
  });
  assert.equal(next.status,'written');
  assert.deepEqual(readUnsavedMarks(h.storage,K2).marks,[m(null,'current-mark.md')]);
  assert.equal(h.storage.map.get(unsavedMarkKey(K)!),before.get(unsavedMarkKey(K)!));
});

test('MR1-03 wrong-key/corrupt mark record cannot suppress existing V1 dirty warning or inject hints', async () => {
  const h=makeRestorer({snapshot:snapshotOf(K,[hintTab('known.md')]),independentMarks:true,
    connect:async()=>({workspaceKey:K,workspaceMode:'legacy'})});
  seedIndependent(h.storage,K2,[m(null,'foreign.md')]);
  h.storage.map.set(unsavedMarkKey(K)!,h.storage.map.get(unsavedMarkKey(K2)!)!);
  const before=new Map(h.storage.map);
  const report=await h.restorer.restore();
  assert.equal(report.draftsPending,1);
  assert.deepEqual(h.restorer.unsavedHints().map(t=>t.path),['known.md']);
  assert.match(report.notice,/独立未保存标记无法确认/);
  assert.deepEqual(h.storage.map,before);
});

test('MR1-04 unavailable Host does not claim independent marks or use pointer as identity', async () => {
  const h=makeRestorer({snapshot:snapshotOf(K,[]),independentMarks:true,connect:async()=>null});
  seedIndependent(h.storage,K,[m(null,'not-confirmed.md')]);
  const before=new Map(h.storage.map);
  const report=await h.restorer.restore();
  assert.equal(report.reason,'host-unavailable');
  assert.deepEqual(h.restorer.hintBatches(),[]);
  assert.deepEqual(h.storage.map,before);
});

test('MR1-05 mark-only seed remains in memory under actual quarantine and cannot change existing storage', async () => {
  const h=makeRestorer({snapshot:snapshotOf(K,[]),independentMarks:true,
    connect:async()=>({workspaceKey:K,workspaceMode:'legacy'})});
  seedIndependent(h.storage,K,[m(null,'guarded.md')]);
  h.storage.map.set(MARKS_MOVING_CORRUPT_KEY,'{"broken":');
  const before=new Map(h.storage.map);
  const report=await h.restorer.restore();
  assert.equal(report.draftsPending,1);
  assert.deepEqual(h.restorer.unsavedHints().map(t=>t.path),['guarded.md']);
  const write=writeMarksIfAllowed(stateFor([]),createMarkRuntimePort(h.restorer,livePort(K)),{
    storage:h.storage,alive:{kind:'unknown',reason:'incomplete'},
  });
  assert.equal(write.status,'guarded');
  assert.equal(write.replaced,false);
  assert.deepEqual(h.storage.map,before);
});


// REL-FINAL-04C-R2: no-V1 boot and conservative confirmed consumption.
function seedMarkPointer(storage: MemStorage, key: string, marks: UnsavedMark[], carry: UnsavedMark[] = []) {
  seedIndependent(storage,key,marks,carry);
  storage.map.set(MARKS_LAST_KEY,JSON.stringify({
    version:1,workspaceKey:key,savedAt:NOW,digest:digestOf(marks,carry,false),mode:'legacy',projects:[],
  }));
}
test('MR2-01 no V1, pointer plus current Host key: read-only notice, no connect or open, retain Demo',async()=>{
  let probes=0,connects=0,opens=0;
  const h=makeRestorer({independentMarks:true,initialMode:'demo',
    probeIdentity:async()=>{probes++;return {workspaceKey:K,workspaceMode:'legacy'};},
    connect:async()=>{connects++;return null;},
    open:async()=>{opens++;return {ok:false};}});
  seedMarkPointer(h.storage,K,[m(null,'only.md')],[m('p','carry.md')]);
  const before=new Map(h.storage.map);
  const report=await h.restorer.restore();
  assert.equal(report.status,'empty');
  assert.equal(report.reason,'no-snapshot');
  assert.match(report.notice,/1 个文件曾有未保存修改/);
  assert.match(report.notice,/正文未持久化/);
  assert.equal(h.state().mode,'demo');
  assert.equal(probes,1);assert.equal(connects,0);assert.equal(opens,0);
  assert.deepEqual(h.restorer.hintBatches(),[{workspaceKey:K,tabs:[hintTab('only.md')]}]);
  assert.deepEqual(h.restorer.adoptedCarry(K),[m('p','carry.md')]);
  assert.deepEqual(h.storage.map,before);assert.equal(h.storage.writes,0);assert.equal(h.storage.removes,0);
});
test('MR2-02 no pointer, wrong key, or changed pointer: never adopt foreign data',async()=>{
  for(const variant of ['absent','mismatch','changed'] as const){
    let probes=0;
    let h: RestoreHarness;
    h=makeRestorer({independentMarks:true,initialMode:'demo',probeIdentity:async()=>{
      probes++;
      if(variant==='changed')h.storage.map.delete(MARKS_LAST_KEY);
      return {workspaceKey:variant==='mismatch'?K2:K,workspaceMode:'legacy'};
    }});
    seedMarkPointer(h.storage,K,[m(null,'foreign.md')]);
    if(variant==='absent')h.storage.map.delete(MARKS_LAST_KEY);
    const report=await h.restorer.restore();
    assert.equal(report.notice,'');
    assert.equal(probes,variant==='absent'?0:1);
    assert.deepEqual(h.restorer.hintBatches(),[]);
    assert.equal(h.storage.writes,0);assert.equal(h.storage.removes,0);
  }
});
test('MR2-03 first production writer retains unadopted disk marks and foreign workspace bytes',()=>{
  const f=isolationFixture();
  f.storage.map.delete(MARKS_MOVING_KEY);
  seedIndependent(f.storage,K2,[m(null,'foreign.md')]);
  const foreign=f.storage.map.get(unsavedMarkKey(K2)!);
  const port=createMarkRuntimePort({
    hintBatches:()=>[],unclaimedBatch:()=>({workspaceKey:null,tabs:[]}),pendingBatch:()=>({workspaceKey:null,tabs:[]}),
    adoptedCarry:()=>[],replaceMarkState:()=>undefined,
  },livePort(K));
  const result=writeMarksIfAllowed(stateFor([tab('new.md',{dirty:true})]),port,{
    storage:f.storage,alive:{kind:'unknown',reason:'incomplete'},retainStoredMarks:true,
  });
  assert.equal(result.status,'written');
  assert.deepEqual(readUnsavedMarks(f.storage,K).marks.map(x=>x.path).sort(),['new.md','old.md']);
  assert.equal(f.storage.map.get(unsavedMarkKey(K2)!),foreign);
});
test('MR2-04 consume exact identity only, keep same path other project and carry; no resurrection on next production write',async()=>{
  const h=makeRestorer({snapshot:snapshotOf(K,[]),independentMarks:true,
    connect:async()=>({workspaceKey:K,workspaceMode:'legacy'})});
  seedMarkPointer(h.storage,K,[m(null,'same.md'),m(null,'remain.md')],[m('p','same.md')]);
  await h.restorer.restore();
  const receipt=captureMarkReceipt(h.storage,K);
  assert.ok(receipt);
  assert.equal(consumeConfirmedMark(h.storage,receipt,m(null,'same.md')),true);
  h.restorer.forgetConsumedMark(K,m(null,'same.md'));
  assert.deepEqual(readUnsavedMarks(h.storage,K).marks,[m(null,'remain.md')]);
  assert.deepEqual(readUnsavedMarks(h.storage,K).carry,[m('p','same.md')]);
  assert.deepEqual(h.restorer.unsavedHints().map(t=>t.path),['remain.md']);
  const next=writeMarksIfAllowed(stateFor([]),createMarkRuntimePort(h.restorer,livePort(K)),{
    storage:h.storage,alive:{kind:'unknown',reason:'incomplete'},retainStoredMarks:true,
  });
  assert.equal(next.status,'written');
  assert.deepEqual(readUnsavedMarks(h.storage,K).marks,[m(null,'remain.md')]);
});
test('MR2-05 quarantine, active migration, stale receipt, and txn-owned record refuse all consumption writes',()=>{
  for(const variant of ['quarantine','moving','stale','txn'] as const){
    const s=new MemStorage();seedMarkPointer(s,K,[m(null,'a.md')]);
    const receipt=captureMarkReceipt(s,K);
    if(variant==='quarantine')s.map.set(MARKS_MOVING_CORRUPT_KEY,'bad');
    if(variant==='moving')s.map.set(MARKS_MOVING_KEY,JSON.stringify({version:1,savedAt:NOW,entries:[
      {txn:'t9',kind:'move',from:K,to:K2,ts:NOW,digest:digestOf([],[],false),attempts:0,phase:'planned',degraded:false}
    ]}));
    if(variant==='stale')seedIndependent(s,K,[m(null,'a.md'),m(null,'new.md')]);
    if(variant==='txn'){
      const raw=JSON.parse(s.map.get(unsavedMarkKey(K)!)!);raw.commit.txn='t9';
      s.map.set(unsavedMarkKey(K)!,JSON.stringify(raw));
      assert.equal(captureMarkReceipt(s,K),null);
    }
    const before=new Map(s.map);
    assert.equal(consumeConfirmedMark(s,receipt,m(null,'a.md')),false);
    assert.deepEqual(s.map,before);assert.equal(s.writes,0);assert.equal(s.removes,0);
  }
});
test('MR2-06 final mark consumption clears only own record and own pointer; foreign pointer remains',()=>{
  for(const foreign of [false,true]){
    const s=new MemStorage();seedMarkPointer(s,K,[m(null,'last.md')]);
    if(foreign)seedMarkPointer(s,K2,[m(null,'other.md')]);
    const pointer=s.map.get(MARKS_LAST_KEY),other=s.map.get(unsavedMarkKey(K2)!);
    assert.equal(consumeConfirmedMark(s,captureMarkReceipt(s,K),m(null,'last.md')),true);
    assert.equal(readUnsavedMarks(s,K).kind,'absent');
    assert.equal(s.map.get(MARKS_LAST_KEY),foreign?pointer:undefined);
    assert.equal(s.map.get(unsavedMarkKey(K2)!),other);
  }
});


// REL-FINAL-04C-R3-FIX: replay the real two-page RED through production
// restorer/writer/consumer with one shared storage, retaining independent origins.
test('MR3F-01 confirmed foreign-page consumption is not replayed from old durable hints; V1-only hints remain',async()=>{
  const h=makeRestorer({snapshot:snapshotOf(K,[hintTab('v1-only.md')]),independentMarks:true,
    connect:async()=>({workspaceKey:K,workspaceMode:'legacy'})});
  seedMarkPointer(h.storage,K,[m(null,'old.md'),m(null,'keep.md')],[m('p','old-carry.md')]);
  await h.restorer.restore();
  assert.equal(consumeConfirmedMark(h.storage,captureMarkReceipt(h.storage,K),m(null,'old.md')),true);
  assert.equal(consumeConfirmedMark(h.storage,captureMarkReceipt(h.storage,K),m('p','old-carry.md')),true);
  const result=writeMarksIfAllowed(stateFor([tab('new.md',{dirty:true})]),createMarkRuntimePort(h.restorer,livePort(K)),{
    storage:h.storage,alive:{kind:'unknown',reason:'incomplete'},retainStoredMarks:true,
  });
  assert.equal(result.status,'written');
  assert.deepEqual(readUnsavedMarks(h.storage,K).marks.map(x=>x.path).sort(),['keep.md','new.md','v1-only.md']);
  assert.deepEqual(readUnsavedMarks(h.storage,K).carry,[]);
  assert.deepEqual(h.restorer.unsavedHints().map(x=>x.path).sort(),['keep.md','new.md','v1-only.md']);
});
test('MR3F-02 actual current dirty identity is independent evidence, even after foreign consumption',async()=>{
  const h=makeRestorer({snapshot:snapshotOf(K,[]),independentMarks:true,
    connect:async()=>({workspaceKey:K,workspaceMode:'legacy'})});
  seedMarkPointer(h.storage,K,[m(null,'again.md'),m(null,'keep.md')]);
  await h.restorer.restore();
  assert.equal(consumeConfirmedMark(h.storage,captureMarkReceipt(h.storage,K),m(null,'again.md')),true);
  const result=writeMarksIfAllowed(stateFor([tab('again.md',{dirty:true})]),createMarkRuntimePort(h.restorer,livePort(K)),{
    storage:h.storage,alive:{kind:'unknown',reason:'incomplete'},retainStoredMarks:true,
  });
  assert.equal(result.status,'written');
  assert.deepEqual(readUnsavedMarks(h.storage,K).marks.map(x=>x.path).sort(),['again.md','keep.md']);
});
test('MR3F-03 invalid or quarantined newer storage never retires historical hints or mutates bytes',async()=>{
  for(const variant of ['invalid','quarantine'] as const){
    const h=makeRestorer({snapshot:snapshotOf(K,[]),independentMarks:true,
      connect:async()=>({workspaceKey:K,workspaceMode:'legacy'})});
    seedMarkPointer(h.storage,K,[m(null,'old.md'),m(null,'keep.md')]);await h.restorer.restore();
    if(variant==='invalid')h.storage.map.set(unsavedMarkKey(K)!,'bad');
    else {seedIndependent(h.storage,K,[m(null,'keep.md')]);h.storage.map.set(MARKS_MOVING_CORRUPT_KEY,'bad');}
    const before=new Map(h.storage.map),memory=h.restorer.unsavedHints(),baseline=h.restorer.knownPersistedMarks(K);
    const result=writeMarksIfAllowed(stateFor([]),createMarkRuntimePort(h.restorer,livePort(K)),{
      storage:h.storage,alive:{kind:'unknown',reason:'incomplete'},retainStoredMarks:true,
    });
    assert.equal(result.status,variant==='invalid'?'unreadable':'guarded');
    assert.equal(result.replaced,false);assert.deepEqual(h.storage.map,before);
    assert.deepEqual(h.restorer.unsavedHints(),memory);assert.deepEqual(h.restorer.knownPersistedMarks(K),baseline);
  }
});
test('MR3F-04 ambiguous full-record disappearance retains old metadata, never assumes confirmed consumption',async()=>{
  const h=makeRestorer({snapshot:snapshotOf(K,[]),independentMarks:true,
    connect:async()=>({workspaceKey:K,workspaceMode:'legacy'})});
  seedMarkPointer(h.storage,K,[m(null,'old.md')]);await h.restorer.restore();
  h.storage.map.delete(unsavedMarkKey(K)!);
  const result=writeMarksIfAllowed(stateFor([]),createMarkRuntimePort(h.restorer,livePort(K)),{
    storage:h.storage,alive:{kind:'unknown',reason:'incomplete'},retainStoredMarks:true,
  });
  assert.equal(result.status,'written');assert.deepEqual(readUnsavedMarks(h.storage,K).marks,[m(null,'old.md')]);
});
test('MR3F-05 failed write does not retire previously durable memory; next successful write converges',async()=>{
  const h=makeRestorer({snapshot:snapshotOf(K,[]),independentMarks:true,
    connect:async()=>({workspaceKey:K,workspaceMode:'legacy'})});
  seedMarkPointer(h.storage,K,[m(null,'old.md'),m(null,'keep.md')]);await h.restorer.restore();
  assert.equal(consumeConfirmedMark(h.storage,captureMarkReceipt(h.storage,K),m(null,'old.md')),true);
  h.storage.throwQuota.add(unsavedMarkKey(K)!);
  const run=()=>writeMarksIfAllowed(stateFor([tab('new.md',{dirty:true})]),createMarkRuntimePort(h.restorer,livePort(K)),{
    storage:h.storage,alive:{kind:'unknown',reason:'incomplete'},retainStoredMarks:true,
  });
  const failed=run();assert.equal(failed.status,'quota');assert.equal(failed.replaced,false);
  assert.ok(h.restorer.unsavedHints().some(t=>t.path==='old.md'));
  h.storage.throwQuota.clear();
  assert.equal(run().status,'written');
  assert.deepEqual(readUnsavedMarks(h.storage,K).marks.map(t=>t.path).sort(),['keep.md','new.md']);
  assert.ok(!h.restorer.unsavedHints().some(t=>t.path==='old.md'));
});
