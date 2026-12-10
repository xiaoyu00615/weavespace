/**
 * TASK-3E-6-HF1 · 项目列表请求失败保护（fail-closed）。
 *
 * `listProjects()` 原来把三种完全不同的结局折叠成同一个值 `[]`：
 *
 *   1. 200 + `APPLIED` + 真的没有项目；
 *   2. 404（Legacy / 端点不存在）；
 *   3. 5xx / 502 HTML / JSON 解析失败 / 形状不对。
 *
 * 于是"Host 明确拒绝"与"Host 说真的没有项目"在 Shell 看来一模一样。而
 * `loadWorkspace()` 会把这份 `[]` 当成可信的项目成员集合登记为 `verifiedProjects`，
 * `aliveForWrite()` 据此给出 `{kind:'trusted', ids:∅}`，`partitionMarks()` 再把
 * 所有带 `projectId` 的未保存标记判成"项目已移除"直接 drop —— 一次 502 就能清空用户的
 * 全部未保存提示。
 *
 * 本套件钉住三件事：
 * - **A**：只有真正成功的响应才返回数组，其余一律抛错（错误里不含本机路径）；
 * - **B**：真实 `loadWorkspace()` 在列表失败时收敛为 null，不派发空项目表，
 *        且不会把失败变成"可信空集"去删标记；合法空列表仍然有效；
 * - **C**：add / resync / remove 三条业务链在列表刷新失败时不产生错误的成功结论。
 */
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { test } from 'node:test';
import {
  createLiveClient,
  ProjectListError,
  type ProjectSummary,
  type WeaveSpaceClient,
} from '../../apps/shell/src/client/client-api.ts';
import { createProjectAdder, createResyncRunner } from '../../apps/shell/src/state/add-project.ts';
import { createProjectRemover } from '../../apps/shell/src/state/remove-project.ts';
import {
  MARKS_LAST_KEY,
  MARKS_MOVING_KEY,
  MARKS_VERSION,
  readUnsavedMarks,
  unsavedMarkKey,
  writeMarksForAutosave,
  type MarksPayload,
  type UnsavedMark,
} from '../../apps/shell/src/state/unsaved-marks.ts';
import type { StorageLike } from '../../apps/shell/src/state/workspace-persistence.ts';
import { aliveForWrite } from '../../apps/shell/src/state/unsaved-mark-runtime.ts';
import { writeMarksIfAllowed, type MarkWriterPort } from '../../apps/shell/src/state/unsaved-mark-writer.ts';
import type { KeyedBatch, PlanHintLike } from '../../apps/shell/src/state/unsaved-mark-plan.ts';
import { loadWorkspace } from '../../apps/shell/src/state/workspace-load.ts';
import { INITIAL_STATE, workspaceReducer } from '../../apps/shell/src/state/workspace-reducer.ts';
import type { WorkspaceAction, WorkspaceState } from '../../apps/shell/src/state/types.ts';

const K = 'wsK-task3e6-hf1-0001';

// ---------------------------------------------------------------------------
// 夹具：可编排的 HTTP 端点
// ---------------------------------------------------------------------------

interface Canned {
  status: number;
  body: string;
  contentType?: string;
}

interface Stub {
  url: string;
  close(): Promise<void>;
  /** 每个路径被请求的次数（用来证明"没有再发第二次"）。 */
  readonly hits: Map<string, number>;
}

async function startStub(handler: (pathname: string) => Canned): Promise<Stub> {
  const hits = new Map<string, number>();
  const server = createServer((req, res) => {
    const pathname = new URL(req.url ?? '/', 'http://127.0.0.1').pathname;
    hits.set(pathname, (hits.get(pathname) ?? 0) + 1);
    const canned = handler(pathname);
    res.writeHead(canned.status, { 'content-type': canned.contentType ?? 'application/json' });
    res.end(canned.body);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 0;
  return {
    url: `http://127.0.0.1:${port}`,
    hits,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

const HEALTH_OK: Canned = {
  status: 200,
  body: JSON.stringify({ status: 'APPLIED', mode: 'live', workspaceMode: 'multi', workspaceKey: K }),
};

const PROJECT_A: ProjectSummary = { projectId: 'project-a', name: '项目 A', status: 'READY' };
const PROJECT_B: ProjectSummary = { projectId: 'project-b', name: '项目 B', status: 'UNAVAILABLE' };
const GOOD_LIST: Canned = {
  status: 200,
  body: JSON.stringify({ status: 'APPLIED', projects: [PROJECT_A, PROJECT_B] }),
};

/** 只回一个固定 `Canned` 的桩：用于 A 组逐个场景。 */
async function listCase(canned: Canned): Promise<Stub> {
  return startStub((pathname) => (pathname === '/api/health' ? HEALTH_OK : canned));
}

/** 断言"抛错"而不是"返回 []"，并给出可读的失败原因。 */
async function rejectsWith(fn: () => Promise<unknown>, label: string): Promise<Error> {
  let returned: unknown;
  try {
    returned = await fn();
  } catch (error) {
    return error as Error;
  }
  assert.fail(`${label}：应当抛错，实际返回了 ${JSON.stringify(returned)}`);
}

// ---------------------------------------------------------------------------
// A. HTTP 响应矩阵：只有成功响应才返回数组
// ---------------------------------------------------------------------------

test('T3E6-A1 200 + APPLIED + 项目数组 → 原样返回（顺序与字段不变）', async () => {
  const stub = await listCase(GOOD_LIST);
  try {
    const projects = await createLiveClient(stub.url).listProjects();
    assert.deepEqual(projects, [PROJECT_A, PROJECT_B]);
  } finally {
    await stub.close();
  }
});

test('T3E6-A2 200 + APPLIED + 空数组 → 合法空列表，返回 []', async () => {
  const stub = await listCase({ status: 200, body: JSON.stringify({ status: 'APPLIED', projects: [] }) });
  try {
    assert.deepEqual(await createLiveClient(stub.url).listProjects(), []);
  } finally {
    await stub.close();
  }
});

test('T3E6-A3 404 → 抛错（不得当成"没有项目"）', async () => {
  const stub = await listCase({
    status: 404,
    body: JSON.stringify({ status: 'REJECTED', errorCode: 'ERR_COMMAND_UNSUPPORTED', message: 'Legacy 模式不提供项目列表' }),
  });
  try {
    await rejectsWith(() => createLiveClient(stub.url).listProjects(), '404');
  } finally {
    await stub.close();
  }
});

test('T3E6-A4 500 + 错误 JSON → 抛错', async () => {
  const stub = await listCase({
    status: 500,
    body: JSON.stringify({ status: 'REJECTED', errorCode: 'ERR_INTERNAL', message: 'boom' }),
  });
  try {
    await rejectsWith(() => createLiveClient(stub.url).listProjects(), '500');
  } finally {
    await stub.close();
  }
});

test('T3E6-A5 502 + HTML（JSON 解析失败）→ 抛错', async () => {
  const stub = await listCase({
    status: 502,
    body: '<html><body>502 Bad Gateway</body></html>',
    contentType: 'text/html',
  });
  try {
    await rejectsWith(() => createLiveClient(stub.url).listProjects(), '502 HTML');
  } finally {
    await stub.close();
  }
});

test('T3E6-A6 200 但响应体不是 JSON → 抛错', async () => {
  const stub = await listCase({ status: 200, body: 'not-json-at-all{', contentType: 'text/plain' });
  try {
    await rejectsWith(() => createLiveClient(stub.url).listProjects(), '200 非 JSON');
  } finally {
    await stub.close();
  }
});

test('T3E6-A7 200 + APPLIED 但缺少 projects 字段 → 抛错', async () => {
  const stub = await listCase({ status: 200, body: JSON.stringify({ status: 'APPLIED' }) });
  try {
    await rejectsWith(() => createLiveClient(stub.url).listProjects(), '缺 projects');
  } finally {
    await stub.close();
  }
});

test('T3E6-A8 200 + APPLIED 但 projects 不是数组 → 抛错', async () => {
  const stub = await listCase({ status: 200, body: JSON.stringify({ status: 'APPLIED', projects: { 0: PROJECT_A } }) });
  try {
    await rejectsWith(() => createLiveClient(stub.url).listProjects(), 'projects 非数组');
  } finally {
    await stub.close();
  }
});

test('T3E6-A9 200 + APPLIED 但条目结构非法 → 抛错', async () => {
  const cases: unknown[] = [
    [{ projectId: 'a' }], // 缺 name / status
    [{ projectId: 'a', name: 'A', status: 'BROKEN' }], // status 不在枚举里
    [{ projectId: '', name: 'A', status: 'READY' }], // projectId 空串
    [null],
    ['project-a'],
  ];
  for (const projects of cases) {
    const stub = await listCase({ status: 200, body: JSON.stringify({ status: 'APPLIED', projects }) });
    try {
      await rejectsWith(
        () => createLiveClient(stub.url).listProjects(),
        `非法条目 ${JSON.stringify(projects)}`,
      );
    } finally {
      await stub.close();
    }
  }
});

test('T3E6-A10 status 不是 APPLIED（200 REJECTED）→ 抛错', async () => {
  const stub = await listCase({
    status: 200,
    body: JSON.stringify({ status: 'REJECTED', errorCode: 'ERR_STORE_LOCKED', projects: [PROJECT_A] }),
  });
  try {
    await rejectsWith(() => createLiveClient(stub.url).listProjects(), 'status REJECTED');
  } finally {
    await stub.close();
  }
});

test('T3E6-A11 网络断开（连接被拒）→ 抛错，不返回 []', async () => {
  const stub = await listCase(GOOD_LIST);
  const url = stub.url;
  await stub.close();
  await rejectsWith(() => createLiveClient(url).listProjects(), '连接被拒');
});

test('T3E6-A12 错误信息不得携带 Host 原始 message（可能含本机绝对路径）', async () => {
  const leaked = 'C:\\Users\\someone\\secret\\workspace\\project-a';
  const stub = await listCase({
    status: 500,
    body: JSON.stringify({ status: 'REJECTED', errorCode: 'ERR_INTERNAL', message: `读取失败：${leaked}` }),
  });
  try {
    const error = await rejectsWith(() => createLiveClient(stub.url).listProjects(), '500 泄漏检查');
    assert.equal(error.message.includes(leaked), false, `错误信息不得回传服务器原文：${error.message}`);
    assert.equal(/[A-Za-z]:[\\/]/.test(error.message), false, `错误信息不得包含盘符路径：${error.message}`);
    assert.equal(error.message.includes('secret'), false);
  } finally {
    await stub.close();
  }
});

// ---------------------------------------------------------------------------
// A2. 非对象 envelope（TASK-3E-6-HF1-R1）
//
// `request()` 对合法 JSON `null` 会原样返回 `null`（它只把"解析失败"降级成 `{}`）。
// 之前 `parseProjectList` 直接把 body 当对象读字段，于是 `null.status` / `null.errorCode`
// 抛的是原生 TypeError —— 仍然是失败，但**不是**统一的 `ProjectListError` 契约，
// 调用方按 `name === 'ProjectListError'` 判断时会漏掉它。
// ---------------------------------------------------------------------------

test('T3E6-A13 200 + JSON null → 抛 ProjectListError（httpStatus 200 / errorCode null）', async () => {
  const stub = await listCase({ status: 200, body: 'null' });
  try {
    const error = await rejectsWith(() => createLiveClient(stub.url).listProjects(), '200 JSON null');
    assert.equal(error instanceof TypeError, false, `不得是原生 TypeError：${error.name}: ${error.message}`);
    assert.equal(error.name, 'ProjectListError');
    assert.ok(error instanceof ProjectListError, '必须是统一的 ProjectListError');
    assert.equal(error.httpStatus, 200);
    assert.equal(error.errorCode, null);
  } finally {
    await stub.close();
  }
});

test('T3E6-A14 500 + JSON null → 抛 ProjectListError（httpStatus 500 / errorCode null）', async () => {
  const stub = await listCase({ status: 500, body: 'null' });
  try {
    const error = await rejectsWith(() => createLiveClient(stub.url).listProjects(), '500 JSON null');
    assert.equal(error instanceof TypeError, false, `不得是原生 TypeError：${error.name}: ${error.message}`);
    assert.equal(error.name, 'ProjectListError');
    assert.ok(error instanceof ProjectListError, '必须是统一的 ProjectListError');
    assert.equal(error.httpStatus, 500);
    assert.equal(error.errorCode, null);
  } finally {
    await stub.close();
  }
});

// ---------------------------------------------------------------------------
// B. 真实业务链：失败收敛、合法空列表、以及"为什么必须失败"
// ---------------------------------------------------------------------------

/** 极简 StorageLike（标记通道用）。 */
class MemStorage implements StorageLike {
  readonly map = new Map<string, string>();
  writes = 0;
  removes = 0;
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.writes += 1;
    this.map.set(key, value);
  }
  removeItem(key: string): void {
    this.removes += 1;
    this.map.delete(key);
  }
  /** 三个标记键的字节快照（用来证明"逐字节不变"）。 */
  marksBytes(): Record<string, string | null> {
    return {
      record: this.map.get(unsavedMarkKey(K) ?? '') ?? null,
      last: this.map.get(MARKS_LAST_KEY) ?? null,
      moving: this.map.get(MARKS_MOVING_KEY) ?? null,
    };
  }
}

interface Harness {
  state(): WorkspaceState;
  dispatch(action: WorkspaceAction): void;
  actions: WorkspaceAction[];
  client: WeaveSpaceClient;
}

function makeLoadHarness(stub: Stub): Harness {
  let state: WorkspaceState = { ...INITIAL_STATE, mode: 'live' };
  const actions: WorkspaceAction[] = [];
  return {
    state: () => state,
    dispatch(action) {
      actions.push(action);
      state = workspaceReducer(state, action);
    },
    actions,
    client: createLiveClient(stub.url),
  };
}

/** 把一个项目级标记写进真实的存储记录（用生产写入函数，保证格式合法）。 */
function seedMarks(storage: MemStorage, marks: UnsavedMark[]): void {
  const payload: MarksPayload = { marks, carry: [], degraded: false };
  const result = writeMarksForAutosave(storage, K, payload, {
    mode: 'multi',
    projects: ['project-a', 'project-b'],
  });
  assert.equal(result.record.ok, true, '夹具：种子记录必须写成功');
  assert.equal(readUnsavedMarks(storage, K).kind, 'present');
}

/** 历史提示：projectId + path + 一种模式（`live` 才有项目身份）。 */
function hint(projectId: string | null, path: string): PlanHintLike {
  return { projectId, path, mode: 'live' };
}

/** 带来源身份的提示端口（身份直接用给定的批次，不补造）。 */
function hintPort(batches: readonly KeyedBatch<PlanHintLike>[]): MarkWriterPort {
  let carry: readonly UnsavedMark[] = [];
  return {
    unsavedHints: () => batches,
    unclaimedBatch: () => ({ workspaceKey: null, tabs: [] }),
    pendingBatch: () => ({ workspaceKey: null, tabs: [] }),
    adoptedCarry: () => carry,
    replaceMarkState: (next) => {
      carry = next.adoptedCarry;
    },
  };
}

/** 最小写端口：来源全空，只提供 carry 与原子收敛。 */
function emptyPort(): MarkWriterPort {
  let hints: readonly UnsavedMark[] = [];
  let carry: readonly UnsavedMark[] = [];
  return {
    unsavedHints: () => [],
    unclaimedBatch: () => ({ workspaceKey: null, tabs: [] }),
    pendingBatch: () => ({ workspaceKey: null, tabs: [] }),
    adoptedCarry: () => carry,
    replaceMarkState: (next) => {
      hints = next.hints;
      carry = next.adoptedCarry;
    },
  };
}

function liveStateOf(tabs: WorkspaceState['tabs'] = []): WorkspaceState {
  return { ...INITIAL_STATE, mode: 'live', workspaceMode: 'multi', workspaceKey: K, tabs };
}

test('T3E6-B1 /api/health 正常但 /api/projects 502：loadWorkspace 收敛为 null', async () => {
  const stub = await listCase({
    status: 502,
    body: '<html>bad gateway</html>',
    contentType: 'text/html',
  });
  try {
    const harness = makeLoadHarness(stub);
    const loaded = await loadWorkspace({
      getState: harness.state,
      dispatch: harness.dispatch,
      clientFor: () => harness.client,
    });
    assert.equal(loaded, null, '列表失败必须让整条加载链失败，而不是返回 projects: []');
    // 只读断言：状态没有被写成"成功加载"
    assert.equal(harness.state().projects.length, 0);
    assert.equal(harness.state().workspaceKey, K, '身份这一步是成功的，只有列表失败');
  } finally {
    await stub.close();
  }
});

test('T3E6-B1b 失败时派发的动作里没有"成功的空项目表"（SET_PROJECTS []）', async () => {
  const stub = await listCase({ status: 502, body: '<html>bad gateway</html>', contentType: 'text/html' });
  try {
    let state: WorkspaceState = { ...INITIAL_STATE, mode: 'live' };
    const actions: WorkspaceAction[] = [];
    const client = createLiveClient(stub.url);
    const loaded = await loadWorkspace({
      getState: () => state,
      dispatch: (action) => {
        actions.push(action);
        state = workspaceReducer(state, action);
      },
      clientFor: () => client,
    });
    assert.equal(loaded, null);
    const projectActions = actions.filter((action) => action.type === 'SET_PROJECTS');
    assert.deepEqual(projectActions, [], `失败路径不得派发 SET_PROJECTS：${JSON.stringify(projectActions)}`);
    assert.deepEqual(state.projects, [], '状态里的项目表保持原样（空，但未被"成功"写过）');
    // 用户能看到失败提示（不是"没有可用的项目"那种成功语气）
    const notices = actions.filter((action) => action.type === 'NOTICE').map((action) => (action as { message: string }).message);
    assert.ok(
      notices.some((message) => message.includes('无法读取项目列表')),
      `应当提示列表读取失败：${JSON.stringify(notices)}`,
    );
    assert.equal(
      notices.some((message) => message.includes('没有可用的项目')),
      false,
      '不得把失败说成"没有可用的项目"',
    );
  } finally {
    await stub.close();
  }
});

test('T3E6-B2 合法空列表：仍然派发 SET_PROJECTS []，加载成功（不得被误伤）', async () => {
  const stub = await listCase({ status: 200, body: JSON.stringify({ status: 'APPLIED', projects: [] }) });
  try {
    let state: WorkspaceState = { ...INITIAL_STATE, mode: 'live' };
    const actions: WorkspaceAction[] = [];
    const client = createLiveClient(stub.url);
    const loaded = await loadWorkspace({
      getState: () => state,
      dispatch: (action) => {
        actions.push(action);
        state = workspaceReducer(state, action);
      },
      clientFor: () => client,
    });
    assert.ok(loaded, '真实的空项目列表是成功结局');
    assert.deepEqual(loaded!.projects, []);
    assert.equal(loaded!.workspaceKey, K);
    const projectActions = actions.filter((action) => action.type === 'SET_PROJECTS');
    assert.equal(projectActions.length, 1, '成功空列表仍然要落到状态里');
    assert.deepEqual((projectActions[0] as { projects: ProjectSummary[] }).projects, []);
  } finally {
    await stub.close();
  }
});

test('T3E6-B3 失败链路不碰标记存储：记录、指针、日志逐字节不变，且拒绝写入', async () => {
  const stub = await listCase({ status: 502, body: '<html>bad gateway</html>', contentType: 'text/html' });
  const storage = new MemStorage();
  seedMarks(storage, [
    { projectId: 'project-a', path: 'a.md' },
    { projectId: 'project-b', path: 'b.md' },
  ]);
  const before = storage.marksBytes();
  try {
    let state: WorkspaceState = { ...INITIAL_STATE, mode: 'live' };
    const client = createLiveClient(stub.url);
    const loaded = await loadWorkspace({
      getState: () => state,
      dispatch: (action) => {
        state = workspaceReducer(state, action);
      },
      clientFor: () => client,
    });
    assert.equal(loaded, null);
    assert.deepEqual(storage.marksBytes(), before, '列表失败不得改写任何标记键');

    // 失败后 provider 不会登记 verified → alive 只能是 unknown → 有项目级来源时必须拒绝写入
    const alive = aliveForWrite({
      mode: 'live',
      workspaceMode: 'multi',
      workspaceKey: K,
      projects: state.projects,
      verified: null,
      identityPending: false,
    });
    assert.equal(alive.kind, 'unknown');
    // 夹具自己的写入（record + 指针）已经发生过，这里只比较"之后有没有再动存储"
    const writesBefore = storage.writes;
    const removesBefore = storage.removes;
    const report = writeMarksIfAllowed(
      liveStateOf(),
      hintPort([{ workspaceKey: K, tabs: [hint('project-a', 'a.md'), hint('project-b', 'b.md')] }]),
      { storage, alive },
    );
    assert.equal(report.status, 'alive-unknown');
    assert.deepEqual(storage.marksBytes(), before, 'alive-unknown 必须零写入');
    assert.equal(storage.writes, writesBefore, '零 setItem');
    assert.equal(storage.removes, removesBefore, '零 removeItem');
  } finally {
    await stub.close();
  }
});

test('T3E6-B4 对照：若把失败登记成"可信空集"，项目级标记会被 drop 掉（这就是必须抛错的原因）', async () => {
  const storage = new MemStorage();
  seedMarks(storage, [
    { projectId: 'project-a', path: 'a.md' },
    { projectId: 'project-b', path: 'b.md' },
  ]);
  const before = storage.marksBytes();
  assert.equal(readUnsavedMarks(storage, K).kind, 'present');

  // 旧行为的产物：{key, ids: []} 被登记为 verified
  const trusting = aliveForWrite({
    mode: 'live',
    workspaceMode: 'multi',
    workspaceKey: K,
    projects: [],
    verified: { workspaceKey: K, ids: [] },
    identityPending: false,
  });
  assert.equal(trusting.kind, 'trusted', '前提：伪造的可信空集确实会拿到 trusted');

  const report = writeMarksIfAllowed(
    liveStateOf(),
    hintPort([{ workspaceKey: K, tabs: [hint('project-a', 'a.md'), hint('project-b', 'b.md')] }]),
    { storage, alive: trusting },
  );
  assert.equal(report.status, 'written', '这正是旧行为：它自称"写成功"');
  assert.equal(report.plan?.retention.droppedByPolicy, 2, '两条项目级标记被当成"项目已移除"丢掉了');
  assert.notDeepEqual(storage.marksBytes(), before, '记录已被改写/删除');
  const after = readUnsavedMarks(storage, K);
  assert.equal(after.kind === 'present' ? after.marks.length : 0, 0, '标记已经被清空');
});

test('T3E6-B5 成功列表下 alive 仍为 trusted，标记按正常路径保留（证明修复没有过度收紧）', async () => {
  const storage = new MemStorage();
  seedMarks(storage, [
    { projectId: 'project-a', path: 'a.md' },
    { projectId: 'project-b', path: 'b.md' },
  ]);
  const alive = aliveForWrite({
    mode: 'live',
    workspaceMode: 'multi',
    workspaceKey: K,
    projects: [PROJECT_A, PROJECT_B],
    verified: { workspaceKey: K, ids: ['project-a', 'project-b'] },
    identityPending: false,
  });
  assert.equal(alive.kind, 'trusted');
  const report = writeMarksIfAllowed(
    liveStateOf(),
    hintPort([{ workspaceKey: K, tabs: [hint('project-a', 'a.md'), hint('project-b', 'b.md')] }]),
    { storage, alive },
  );
  assert.equal(report.status, 'written');
  assert.equal(report.plan?.retention.droppedByPolicy, 0, '项目都活着就不得丢标记');
  const read = readUnsavedMarks(storage, K);
  assert.equal(read.kind, 'present');
  assert.deepEqual(
    read.kind === 'present' ? read.marks.map((mark) => mark.path).sort() : [],
    ['a.md', 'b.md'],
  );
});

// ---------------------------------------------------------------------------
// C. 业务链回归：列表刷新失败不得产生错误的成功结论
// ---------------------------------------------------------------------------

test('T3E6-C1 resync：列表刷新失败 → ok:false，且不回填任何项目表', async () => {
  const onProjects: ProjectSummary[][] = [];
  let keyWrites = 0;
  const resync = createResyncRunner({
    port: {
      bootstrap: async () => ({ token: 't', intentId: 'i' }),
      startPick: async () => ({ status: 'PENDING', httpStatus: 200 }),
      queryPick: async () => ({ status: 'CANCELLED', httpStatus: 200 }),
      listProjects: async () => {
        const error = new Error('项目列表不可用');
        error.name = 'ProjectListError';
        throw error;
      },
      workspaceKey: async () => K,
    },
    identity: () => ({ mode: 'live', workspaceKey: K, epoch: 1 }),
    isCurrent: () => true,
    onProjects: (projects) => onProjects.push(projects),
    onWorkspaceKey: () => {
      keyWrites += 1;
    },
    loadRoot: async () => undefined,
    missingRoots: () => [],
  });

  const outcome = await resync();
  assert.equal(outcome.ok, false, '列表读不到就不是一次成功的重新读取');
  assert.match(outcome.ok === false ? outcome.message : '', /无法连接本地服务/);
  assert.deepEqual(onProjects, [], '失败时一个项目表都不能回填');
  assert.equal(keyWrites, 0, '列表都没拿到，就不得继续同步工作区摘要');
});

test('T3E6-C2 添加：Host 已 APPLIED 但列表刷新失败 → registered-unsynced（不是失败、也不是成功）', async () => {
  const onProjects: ProjectSummary[][] = [];
  let keyWrites = 0;
  let rootLoads = 0;
  const adder = createProjectAdder({
    port: {
      bootstrap: async () => ({ token: 't', intentId: 'i' }),
      startPick: async () => ({ status: 'PENDING', requestId: 'req-1', httpStatus: 200 }),
      queryPick: async () => ({ status: 'APPLIED', requestId: 'req-1', project: PROJECT_A, httpStatus: 200 }),
      listProjects: async () => {
        const error = new Error('项目列表不可用');
        error.name = 'ProjectListError';
        throw error;
      },
      workspaceKey: async () => K,
    },
    identity: () => ({ mode: 'live', workspaceKey: 'ws-old-key-000000', epoch: 1 }),
    onProjects: (projects) => onProjects.push(projects),
    onWorkspaceKey: () => {
      keyWrites += 1;
    },
    loadRoot: async () => {
      rootLoads += 1;
    },
    wait: async () => undefined,
    now: () => 0,
  });

  const result = await adder.add();
  assert.equal(result.kind, 'registered-unsynced', `不得说成添加失败或添加成功：${JSON.stringify(result)}`);
  assert.deepEqual(onProjects, [], '列表刷新失败不得写入任何项目表（尤其是空表）');
  assert.equal(rootLoads, 0, '列表没同步成功就不继续读根层');
  assert.equal(keyWrites, 1, '摘要仍要尝试同步：Host 那边确实已经改了');
});

test('T3E6-C3 移除：结果未知且列表刷新失败 → unknown（不得解释成已移除）', async () => {
  const onProjects: ProjectSummary[][] = [];
  let removed = 0;
  const remover = createProjectRemover({
    port: {
      removalPrecheck: async () => ({ allowed: true, state: 'READY', blockedBy: [], httpStatus: 200 }) as never,
      // 5xx：结果不可确认 → 走 reconcileUnknown
      removeProject: async () => ({ status: 'REJECTED', errorCode: null, message: 'boom', httpStatus: 500 }) as never,
      queryRemovalOp: async () => ({ status: 'REJECTED', errorCode: null, message: '未找到证据', httpStatus: 404 }) as never,
      listProjects: async () => {
        const error = new Error('项目列表不可用');
        error.name = 'ProjectListError';
        throw error;
      },
    },
    newOpId: () => 'op-fixed-1',
    identity: () => ({ mode: 'live', epoch: 1 }),
    isCurrent: () => true,
    onRemoved: () => {
      removed += 1;
    },
    onProjects: (projects) => onProjects.push(projects),
  });

  const result = await remover.remove('project-a');
  assert.equal(result.kind, 'unknown', `结果未知就是未知：${JSON.stringify(result)}`);
  assert.equal(removed, 0, '没有证据就不能宣布"已移除"');
  assert.deepEqual(onProjects, [], '刷新失败不得回填项目表');
});
