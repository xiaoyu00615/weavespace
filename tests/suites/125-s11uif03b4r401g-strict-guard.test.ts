/**
 * UI-F03-B4-R4-01-G · V1 写入的**严格保护**（原始任务书第 10 节 G 项，方案 A）。
 *
 * 三个层次必须分开，混在一起就会写出"为了不写而毁掉序列化"的实现：
 *
 * | 层次 | 问题 | 由谁回答 |
 * | --- | --- | --- |
 * | A 序列化能力 | 这份状态能不能产出**合法**的 V1 记录？ | `serializeWorkspace()` |
 * | B 可恢复性 | 这条记录能不能把当前布局**完整**恢复？ | `legacySnapshotGaps()` |
 * | C 写入许可 | 此刻允许用它**覆盖**存储里的有效旧快照吗？ | `isLegacySnapshotWritable()` |
 *
 * 产品负责人批准的严格策略：**B 不成立时 C 必须为 false**——组内标签成员关系或顺序
 * 写不进 V1 时，自动保存返回 `'skipped'`，旧快照逐字节不变。序列化能力（A）不受影响，
 * 真实文档写盘（`/api/save`）与这条判定无关。
 *
 * 本套件用真实 `createWorkspaceAutosave` + `MemoryStorage` / 真实 Host 验证，不复制
 * 生产逻辑当替身。
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';

import { legacySnapshotGaps, planSplitLayout } from '../../apps/shell/src/state/layout-operations.ts';
import { viewInstanceIdOf } from '../../apps/shell/src/state/workspace-view-instances.ts';
import {
  LAST_KEY,
  createWorkspaceAutosave,
  createWorkspaceStore,
  decodeSnapshot,
  encodeSnapshot,
  isLegacySnapshotWritable,
  serializeWorkspace,
  serializeWorkspaceForWrite,
  storageKeyFor,
} from '../../apps/shell/src/state/workspace-persistence.ts';
import { INITIAL_STATE, workspaceReducer } from '../../apps/shell/src/state/workspace-reducer.ts';
import type { DocTab, WorkspaceAction, WorkspaceState } from '../../apps/shell/src/state/types.ts';
import { MemoryStorage, makeHarness, makeRoots, nodeOf, startHost } from '../helpers/s11c-harness.ts';

const PRIMARY = 'legacy-group:primary';
const KEY = 'ws-b4r401g-fixture-key';

const apply = (state: WorkspaceState, action: WorkspaceAction): WorkspaceState =>
  workspaceReducer(state, action);

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

function docTab(overrides: Partial<DocTab> & Pick<DocTab, 'docId' | 'path'>): DocTab {
  return {
    projectId: null,
    title: overrides.path,
    extension: '.md',
    buffer: `# ${overrides.path}\n`,
    dirty: false,
    mode: 'live',
    sessionId: `session-${overrides.docId}`,
    viewId: `view-${overrides.docId}`,
    baseVersion: 'sha256:aaa',
    revision: 0,
    documentState: 'CLEAN',
    saving: false,
    lastStatus: null,
    errorCode: null,
    ...overrides,
  };
}

/** 在某一组里打开一份 live 文档（生产 action：登记记录 + 建实例 + 激活）。 */
function openLive(state: WorkspaceState, groupId: string, docId: string): WorkspaceState {
  return apply(state, {
    type: 'OPEN_VIEW_INSTANCE',
    tab: docTab({ docId, path: `${docId}.md` }),
    groupId,
    viewInstanceId: viewInstanceIdOf(groupId, docId),
    hostViewId: `view-${groupId}-${docId}`,
  });
}

function liveState(workspaceKey = KEY): WorkspaceState {
  return apply(apply(INITIAL_STATE, { type: 'SET_MODE', mode: 'live' }), {
    type: 'SET_WORKSPACE_KEY',
    workspaceKey,
  });
}

/** 单窗格三份文档：形状可表达，成员关系不可表达。 */
function crowdedState(): WorkspaceState {
  let state = openLive(liveState(), PRIMARY, 'a');
  state = openLive(state, PRIMARY, 'b');
  state = openLive(state, PRIMARY, 'c');
  return state;
}

/** 三窗格：形状本身就写不下。 */
function threePaneState(): WorkspaceState {
  const first = planSplitLayout(liveState(), { groupId: PRIMARY, orientation: 'horizontal' });
  assert.equal(first.ok, true);
  if (!first.ok) throw new Error('前提：第一次分屏必须成立');
  let state = apply(liveState(), first.action);

  const second = planSplitLayout(state, { groupId: PRIMARY, orientation: 'horizontal' });
  assert.equal(second.ok, true);
  if (!second.ok) throw new Error('前提：第二次分屏必须成立');
  state = apply(state, second.action);
  return openLive(state, PRIMARY, 'a');
}

/* ================================================================== */
/* G-A 成员关系缺口：旧快照逐字节不变                                   */
/* ================================================================== */

test('G-A 组内标签成员关系写不下时：自动保存 skipped，旧快照逐字节不变', () => {
  const storage = new MemoryStorage();
  const store = createWorkspaceStore(storage);

  /* 1) 先落一份合法旧快照（单窗格、一份文档）。 */
  const valid = openLive(liveState(), PRIMARY, 'a');
  const snapshot = serializeWorkspace(valid, { workspaceKey: KEY });
  assert.ok(snapshot, '前提：单窗格单标签是 V1 可表达的');
  assert.equal(store.write(snapshot), 'written');
  const recordBefore = storage.getItem(storageKeyFor(KEY));
  const pointerBefore = storage.getItem(LAST_KEY);
  assert.ok(recordBefore);
  const shaBefore = sha256(recordBefore);

  /* 2) 同一格里再开两份 → 成员关系不可表达。 */
  const crowded = openLive(openLive(valid, PRIMARY, 'b'), PRIMARY, 'c');
  assert.equal(crowded.tabs.length, 3, '前提：三份文档');
  assert.equal(legacySnapshotGaps(crowded).membership, true);
  assert.equal(legacySnapshotGaps(crowded).shape, false, '前提：形状仍然合法');
  assert.equal(isLegacySnapshotWritable(crowded), false, 'C = 写入许可必须为 false');

  /* 3) 自动保存：明确 skipped，且一个字节都不写。 */
  const autosave = createWorkspaceAutosave({
    store,
    snapshot: () => serializeWorkspaceForWrite(crowded, { workspaceKey: KEY }),
  });
  assert.equal(autosave.flush(), 'skipped', '缺口期间必须返回 skipped，不能伪装成功');
  assert.equal(
    autosave.flush(),
    'skipped',
    '重复 flush 同样 skipped（不是"第一次跳过、第二次偷偷写"）',
  );

  const recordAfter = storage.getItem(storageKeyFor(KEY));
  assert.equal(recordAfter, recordBefore, '旧快照必须逐字节一致');
  assert.equal(sha256(recordAfter as string), shaBefore, 'SHA-256 必须一致');
  assert.equal(storage.getItem(LAST_KEY), pointerBefore, '工作区指针也不得被动');
  assert.equal(decodeSnapshot(recordAfter)?.tabs.length, 1, '旧快照里仍然只有当初那一份文档');
});

/* ================================================================== */
/* G-B 成员关系缺口且没有旧快照：不产生任何记录                          */
/* ================================================================== */

test('G-B 没有旧快照时也不写入半份布局：skipped 且存储保持为空', () => {
  const storage = new MemoryStorage();
  const store = createWorkspaceStore(storage);
  const crowded = crowdedState();

  assert.equal(storage.getItem(storageKeyFor(KEY)), null, '前提：存储里本来没有记录');
  const autosave = createWorkspaceAutosave({
    store,
    snapshot: () => serializeWorkspaceForWrite(crowded, { workspaceKey: KEY }),
  });
  assert.equal(autosave.flush(), 'skipped');
  assert.equal(storage.getItem(storageKeyFor(KEY)), null, '不得写入半份布局');
  assert.equal(storage.getItem(LAST_KEY), null, '也不得写"上次工作区"指针');
  assert.equal(storage.map.size, 0, '存储里一个键都不该多出来');
});

/* ================================================================== */
/* G-C 正常布局：写入行为与恢复行为不变                                 */
/* ================================================================== */

test('G-C 形状与成员关系都可表达时：照常写入，记录可恢复', () => {
  const storage = new MemoryStorage();
  const store = createWorkspaceStore(storage);
  const normal = openLive(liveState(), PRIMARY, 'a');

  assert.equal(isLegacySnapshotWritable(normal), true);
  const autosave = createWorkspaceAutosave({
    store,
    snapshot: () => serializeWorkspaceForWrite(normal, { workspaceKey: KEY }),
  });
  assert.equal(autosave.flush(), 'written');

  const raw = storage.getItem(storageKeyFor(KEY));
  assert.ok(raw);
  const decoded = decodeSnapshot(raw);
  assert.ok(decoded);
  assert.deepEqual(decoded.tabs.map((item) => item.path), ['a.md']);
  assert.equal(decoded.panes.primary.tabIndex, 0, '活动文档照常记录');

  /* 两个窗格各一份文档：V1 完全可表达，也必须照常写。 */
  const split = planSplitLayout(liveState(), { groupId: PRIMARY, orientation: 'horizontal' });
  assert.equal(split.ok, true);
  if (!split.ok) throw new Error('前提：分屏必须成立');
  let two = apply(liveState(), split.action);
  two = openLive(two, PRIMARY, 'a');
  two = openLive(two, split.action.newGroupId, 'b');
  assert.equal(isLegacySnapshotWritable(two), true, '两槽布局没有缺口');
  const store2 = createWorkspaceStore(new MemoryStorage());
  const autosave2 = createWorkspaceAutosave({
    store: store2,
    snapshot: () => serializeWorkspaceForWrite(two, { workspaceKey: KEY }),
  });
  assert.equal(autosave2.flush(), 'written');
});

/* ================================================================== */
/* G-D 形状保护仍然有效（不能被成员关系守卫削弱）                        */
/* ================================================================== */

test('G-D 形状写不下时：原有跳过行为不变，旧快照同样不被覆盖', () => {
  const storage = new MemoryStorage();
  const store = createWorkspaceStore(storage);

  const valid = openLive(liveState(), PRIMARY, 'a');
  const snapshot = serializeWorkspace(valid, { workspaceKey: KEY });
  assert.ok(snapshot);
  store.write(snapshot);
  const before = storage.getItem(storageKeyFor(KEY));
  assert.ok(before);

  const three = threePaneState();
  assert.equal(legacySnapshotGaps(three).shape, true, '前提：三窗格形状不可表达');
  assert.equal(isLegacySnapshotWritable(three), false);
  assert.equal(serializeWorkspace(three, { workspaceKey: KEY }), null, '序列化器对形状仍然拒绝');

  const autosave = createWorkspaceAutosave({
    store,
    snapshot: () => serializeWorkspaceForWrite(three, { workspaceKey: KEY }),
  });
  assert.equal(autosave.flush(), 'skipped');
  assert.equal(storage.getItem(storageKeyFor(KEY)), before, '形状缺口下旧快照同样逐字节不变');
});

/* ================================================================== */
/* G-E 序列化能力不被写入策略影响                                       */
/* ================================================================== */

test('G-E 成员关系缺口不影响序列化能力：记录合法、字段白名单不变、可往返', () => {
  const crowded = crowdedState();
  const written = serializeWorkspace(crowded, { workspaceKey: KEY });
  assert.ok(written, 'A 层：序列化器仍然必须产出合法 V1');

  assert.deepEqual(written.tabs.map((item) => item.path), ['a.md', 'b.md', 'c.md'], '文档列表完整');
  assert.equal(written.panes.primary.tabIndex, 2, '活动文档下标正确');
  assert.equal(written.panes.secondary.tabIndex, null);
  assert.deepEqual(Object.keys(written.panes.primary).sort(), ['mode', 'tabIndex']);
  assert.deepEqual(
    Object.keys(written).sort(),
    ['activeProjectId', 'expandedByProject', 'panes', 'savedAt', 'tabs', 'ui', 'version', 'workspaceKey'],
  );
  assert.equal(JSON.stringify(written).includes('viewInstance'), false, '运行期身份不进存储');
  assert.deepEqual(decodeSnapshot(encodeSnapshot(written)), written, '往返必须幂等');

  /* 同一份状态：A 成立、C 不成立——两者互不牵连。 */
  assert.equal(isLegacySnapshotWritable(crowded), false);
});

/* ================================================================== */
/* G-F 布局被跳过时，真实文档仍然写盘并正常收敛                          */
/* ================================================================== */

test('G-F 布局快照 skipped 时，真实文档仍能保存到磁盘且 dirty 正常收敛', async () => {
  const roots = await makeRoots('ws-b4r401g-real-save-');
  const host = await startHost(roots, 'legacy');
  const storage = new MemoryStorage();
  try {
    const harness = makeHarness(host.url, storage);
    await harness.bootLive();
    await harness.opener.openNode(nodeOf('a.md', null), null);
    const docId = harness.state.tabs.find((item) => item.path === 'a.md')?.docId;
    assert.ok(docId, '前提：a.md 已打开');

    /* 把这一格变成两标签：成员关系不可表达 → 写入许可关闭。 */
    await harness.opener.openNode(nodeOf('n1.md', null), null);
    assert.equal(legacySnapshotGaps(harness.state).membership, true);
    assert.equal(isLegacySnapshotWritable(harness.state), false);
    assert.equal(harness.flush(), 'skipped', '布局不得写入');

    /* 布局被跳过期间，用户修改并保存真实文档：必须照常落盘。 */
    const tab = harness.state.tabs.find((item) => item.docId === docId);
    assert.ok(tab?.sessionId && tab.baseVersion);
    const instance = Object.values(harness.state.viewInstances).find((item) => item.docId === docId);
    assert.ok(instance?.hostViewId, '前提：这一格握着真实 Host View');

    const edited = '# A\n布局跳过期间保存的正文\n';
    /* 与 Provider 的保存流程同序：先在 Shell 落缓冲（dirty=true），再写 Host。 */
    harness.dispatch({ type: 'EDIT_DOC', docId, text: edited });
    const dirtyTab = harness.state.tabs.find((item) => item.docId === docId);
    assert.equal(dirtyTab?.dirty, true, '前提：界面已经认为它有未保存修改');
    assert.equal(harness.flush(), 'skipped', '有未保存修改也不会打开布局写入许可');

    const applied = await harness.inner.applyEdit(
      tab.sessionId as string,
      edited,
      tab.baseVersion,
      instance.hostViewId,
    );
    assert.equal(applied.status, 'APPLIED');
    const saved = await harness.inner.saveDocument(
      tab.sessionId as string,
      tab.baseVersion as string,
      instance.hostViewId,
    );
    assert.equal(saved.status, 'COMMITTED', '真实文档保存不得被布局跳过影响');

    const onDisk = readFileSync(join(roots.rootA, 'a.md'), 'utf8');
    assert.equal(onDisk, edited, '磁盘内容必须是用户刚保存的正文');

    /* 保存结果照常收敛到界面状态（与 Provider 的成功分支同一动作）。 */
    harness.dispatch({
      type: 'SAVE_RESULT',
      docId,
      status: 'COMMITTED',
      errorCode: null,
      dirty: false,
      documentState: 'CLEAN',
      baseVersion: tab.baseVersion,
      revision: null,
      notice: '已保存',
    });
    const after = harness.state.tabs.find((item) => item.docId === docId);
    assert.equal(after?.dirty, false, 'dirty 必须正常收敛');
    assert.equal(after?.buffer, edited, '缓冲不得被布局跳过事件清空');

    /* 布局仍然不可写：文档写盘与布局快照互相独立。 */
    assert.equal(harness.flush(), 'skipped', '文档保存成功不等于布局可以覆盖旧快照');
  } finally {
    await host.close();
    await roots.cleanup();
  }
});
