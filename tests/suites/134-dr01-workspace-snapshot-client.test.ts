/**
 * TASK-3E-2 · Client 原子工作区快照读取能力（Suite 134）。
 *
 * 只测**客户端协议层**：`createLiveClient().workspaceSnapshot()` 与
 * `createDemoClient().workspaceSnapshot()`。不接 Provider、不碰恢复流程。
 *
 * 三条纪律（与报告 §3 对应）：
 * 1. 合法但"看起来像失败"的事实（`workspaceKey: null` / `mutating: true` /
 *    `projects: []`）必须**原样保留**，客户端不改写、不重试、不补默认值；
 * 2. 任何不合法响应都**抛错**，绝不降级成 `projects: []`，也绝不回退到
 *    `/api/health` + `/api/projects` 拼快照；
 * 3. Demo 没有 Host：只回 `UNSUPPORTED/demo`，零网络请求。
 *
 * 全部用可控的 Mock Fetch（替换 `globalThis.fetch`），不依赖真实网络与真实 Host。
 */
import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  createDemoClient,
  createLiveClient,
  WorkspaceSnapshotError,
  type ProjectSummary,
} from '../../apps/shell/src/client/client-api.ts';

/* ------------------------------------------------------------------ *
 * Mock Fetch
 * ------------------------------------------------------------------ */

interface MockReply {
  status: number;
  /** JSON 响应体（被 `JSON.stringify`）。 */
  body?: unknown;
  /** 原样返回的文本（用于"非 JSON"）。给值时忽略 `body`。 */
  raw?: string;
  contentType?: string;
}

const realFetch = globalThis.fetch;

/**
 * 换掉全局 fetch，记录每一次请求的 URL。
 *
 * `t.after` 负责恢复：任何一个用例失败都不得把桩留给下一个用例
 * （套件是单进程顺序装载的，漏恢复会污染全部后续测试）。
 */
function installFetch(t: { after: (fn: () => void) => void }, reply: (url: string) => MockReply): string[] {
  const calls: string[] = [];
  globalThis.fetch = (async (input: unknown) => {
    const url = typeof input === 'string' ? input : String(input);
    calls.push(url);
    const spec = reply(url);
    const text = spec.raw ?? JSON.stringify(spec.body ?? {});
    return new Response(text, {
      status: spec.status,
      headers: { 'content-type': spec.contentType ?? 'application/json' },
    });
  }) as typeof fetch;
  t.after(() => {
    globalThis.fetch = realFetch;
  });
  return calls;
}

/** 恒返回同一份响应的便捷写法。 */
function installStaticFetch(
  t: { after: (fn: () => void) => void },
  spec: MockReply,
): string[] {
  return installFetch(t, () => spec);
}

const KEY_A = '0123456789abcdef'.repeat(4); // 64 位小写十六进制
const KEY_B = 'fedcba9876543210'.repeat(4);

/** 一份形状完全合法的快照；用 `over` 覆盖单个字段来制造非法输入。 */
function snapshotBody(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    status: 'APPLIED',
    workspaceMode: 'multi',
    revision: 7,
    mutating: false,
    workspaceKey: KEY_A,
    projects: [{ projectId: 'project-a', name: '项目 A', status: 'READY' }],
    ...over,
  };
}

/** 断言抛的是 `WorkspaceSnapshotError` 且分类正确。 */
async function expectSnapshotError(
  promise: Promise<unknown>,
  reason: string,
  httpStatus = 200,
): Promise<void> {
  await assert.rejects(promise, (error: unknown) => {
    assert.ok(error instanceof WorkspaceSnapshotError, `应抛 WorkspaceSnapshotError，实际：${String(error)}`);
    assert.equal(error.name, 'WorkspaceSnapshotError');
    assert.equal(error.reason, reason, `分类应为 ${reason}，实际 ${error.reason}`);
    assert.equal(error.httpStatus, httpStatus);
    return true;
  });
}

/* ------------------------------------------------------------------ *
 * A. 正常响应
 * ------------------------------------------------------------------ */

test('T3E2-T01 Multi 正常快照：READY / UNAVAILABLE / 带 reason 三种条目原样可取', async (t) => {
  installStaticFetch(t, {
    status: 200,
    body: snapshotBody({
      revision: 12,
      projects: [
        { projectId: 'project-a', name: '项目 A', status: 'READY' },
        { projectId: 'project-b', name: '项目 B', status: 'UNAVAILABLE' },
        { projectId: 'project-c', name: '项目 C', status: 'UNAVAILABLE', reason: 'MISSING' },
      ],
    }),
  });

  const snapshot = await createLiveClient('').workspaceSnapshot();
  assert.equal(snapshot.status, 'APPLIED');
  if (snapshot.status !== 'APPLIED') return;
  assert.equal(snapshot.workspaceMode, 'multi');
  assert.equal(snapshot.revision, 12);
  assert.equal(snapshot.mutating, false);
  assert.equal(snapshot.workspaceKey, KEY_A);
  assert.deepEqual(snapshot.projects, [
    { projectId: 'project-a', name: '项目 A', status: 'READY' },
    { projectId: 'project-b', name: '项目 B', status: 'UNAVAILABLE' },
    { projectId: 'project-c', name: '项目 C', status: 'UNAVAILABLE', reason: 'MISSING' },
  ] satisfies ProjectSummary[]);
});

test('T3E2-T02 空 projects 数组合法：返回空集合，且不因此清掉身份摘要', async (t) => {
  installStaticFetch(t, { status: 200, body: snapshotBody({ projects: [], revision: 0 }) });
  const snapshot = await createLiveClient('').workspaceSnapshot();
  assert.equal(snapshot.status, 'APPLIED');
  if (snapshot.status !== 'APPLIED') return;
  assert.deepEqual(snapshot.projects, []);
  // 断言不是"顺手把 key 置 null"：空集合与"没有身份"是两件事
  assert.equal(snapshot.workspaceKey, KEY_A);
});

test('T3E2-T03 只提取四个允许字段：顶层与条目级的未知字段都不透传', async (t) => {
  installStaticFetch(t, {
    status: 200,
    body: snapshotBody({
      // 顶层多余字段（Host 未来可能加，客户端当前不得透传）
      diagnostics: { projects: [{ projectId: 'project-a', state: 'ACTIVE' }] },
      rootDir: 'C:/secret-root',
      projects: [
        {
          projectId: 'project-a',
          name: '项目 A',
          status: 'UNAVAILABLE',
          reason: 'ROOT_TOKEN_CHANGED',
          rootDir: 'C:/secret-root/a',
          canonicalRoot: '\\\\?\\C:\\secret-root\\a',
          rootToken: 'dev:ino:12345',
          activeDiskOps: 3,
        },
      ],
    }),
  });

  const snapshot = await createLiveClient('').workspaceSnapshot();
  if (snapshot.status !== 'APPLIED') return assert.fail('应为 APPLIED');
  assert.deepEqual(Object.keys(snapshot).sort(), [
    'mutating',
    'projects',
    'revision',
    'status',
    'workspaceKey',
    'workspaceMode',
  ]);
  assert.deepEqual(Object.keys(snapshot.projects[0]!).sort(), ['name', 'projectId', 'reason', 'status']);
  const serialized = JSON.stringify(snapshot);
  for (const leaked of ['secret-root', 'rootToken', 'dev:ino', 'activeDiskOps', 'ACTIVE']) {
    assert.ok(!serialized.includes(leaked), `不得透传 ${leaked}`);
  }
});

/* ------------------------------------------------------------------ *
 * B. 特殊状态（合法事实，不是失败）
 * ------------------------------------------------------------------ */

test('T3E2-T04 workspaceKey 为 null：原样保留，不构造"空工作区身份"', async (t) => {
  installStaticFetch(t, { status: 200, body: snapshotBody({ workspaceKey: null }) });
  const snapshot = await createLiveClient('').workspaceSnapshot();
  if (snapshot.status !== 'APPLIED') return assert.fail('应为 APPLIED');
  assert.equal(snapshot.workspaceKey, null);
  // 不得补空串，也不得补空集合的哈希
  assert.notEqual(snapshot.workspaceKey, '');
});

test('T3E2-T05 mutating 为 true：原样保留，且不自动重试（只发一次请求）', async (t) => {
  const calls = installStaticFetch(t, { status: 200, body: snapshotBody({ mutating: true }) });
  const snapshot = await createLiveClient('').workspaceSnapshot();
  if (snapshot.status !== 'APPLIED') return assert.fail('应为 APPLIED');
  assert.equal(snapshot.mutating, true);
  assert.equal(calls.length, 1, 'mutating=true 不是错误，客户端不得重试');
});

test('T3E2-T06 revision 为 0 合法（不是"缺失"的同义词）', async (t) => {
  installStaticFetch(t, { status: 200, body: snapshotBody({ revision: 0 }) });
  const snapshot = await createLiveClient('').workspaceSnapshot();
  if (snapshot.status !== 'APPLIED') return assert.fail('应为 APPLIED');
  assert.equal(snapshot.revision, 0);
});

/* ------------------------------------------------------------------ *
 * C. 异常响应（全部抛错）
 * ------------------------------------------------------------------ */

test('T3E2-T07 404 抛 http-status，不返回空集合也不返回 UNSUPPORTED', async (t) => {
  installStaticFetch(t, {
    status: 404,
    body: { status: 'REJECTED', errorCode: 'ERR_COMMAND_UNSUPPORTED', message: 'Legacy 模式不提供工作区快照' },
  });
  await expectSnapshotError(createLiveClient('').workspaceSnapshot(), 'http-status', 404);
});

test('T3E2-T08 5xx（500 / 502 / 503）全部抛 http-status', async (t) => {
  for (const status of [500, 502, 503]) {
    const calls = installStaticFetch(t, { status, raw: '<html>bad gateway</html>', contentType: 'text/html' });
    await expectSnapshotError(createLiveClient('').workspaceSnapshot(), 'http-status', status);
    assert.equal(calls.length, 1, `${status} 不得触发重试`);
  }
});

test('T3E2-T09 200 但响应体不是 JSON：抛 not-json', async (t) => {
  installStaticFetch(t, { status: 200, raw: '<!doctype html><p>proxy fallback</p>', contentType: 'text/html' });
  await expectSnapshotError(createLiveClient('').workspaceSnapshot(), 'not-json', 200);
});

test('T3E2-T10 非 APPLIED（REJECTED）：抛 not-applied，绝不返回 projects: []', async (t) => {
  installStaticFetch(t, {
    status: 200,
    body: { status: 'REJECTED', errorCode: 'ERR_STORE_RESTRICTED', message: 'nope' },
  });
  await expectSnapshotError(createLiveClient('').workspaceSnapshot(), 'not-applied');
});

test('T3E2-T11 workspaceMode 不是 multi：抛 workspace-mode', async (t) => {
  for (const mode of ['legacy', 'static', '', null]) {
    installStaticFetch(t, { status: 200, body: snapshotBody({ workspaceMode: mode }) });
    await expectSnapshotError(createLiveClient('').workspaceSnapshot(), 'workspace-mode');
  }
});

test('T3E2-T12 revision 非法：负数 / 小数 / 字符串 / 缺失 / 超出安全整数 全部抛 revision', async (t) => {
  for (const revision of [-1, 1.5, '3', null, undefined, Number.MAX_SAFE_INTEGER + 2]) {
    installStaticFetch(t, { status: 200, body: snapshotBody({ revision }) });
    await expectSnapshotError(createLiveClient('').workspaceSnapshot(), 'revision');
  }
});

test('T3E2-T13 mutating 非 boolean：抛 mutating（"true" 字符串不算）', async (t) => {
  for (const mutating of ['true', 1, null, undefined, {}]) {
    installStaticFetch(t, { status: 200, body: snapshotBody({ mutating }) });
    await expectSnapshotError(createLiveClient('').workspaceSnapshot(), 'mutating');
  }
});

test('T3E2-T14 workspaceKey 格式错误：大写 / 长度不符 / 非十六进制 / 非字符串 全部抛 workspace-key', async (t) => {
  const bad = [
    KEY_A.toUpperCase(),
    KEY_A.slice(0, 63),
    `${KEY_A}0`,
    'z'.repeat(64),
    '',
    12345,
    undefined,
    { key: KEY_A },
  ];
  for (const workspaceKey of bad) {
    installStaticFetch(t, { status: 200, body: snapshotBody({ workspaceKey }) });
    await expectSnapshotError(createLiveClient('').workspaceSnapshot(), 'workspace-key');
  }
});

test('T3E2-T15 projects 缺失 / 非数组：抛 projects', async (t) => {
  for (const projects of [undefined, null, {}, 'project-a', 3]) {
    installStaticFetch(t, { status: 200, body: snapshotBody({ projects }) });
    await expectSnapshotError(createLiveClient('').workspaceSnapshot(), 'projects');
  }
});

test('T3E2-T16 重复 projectId：抛 duplicate-project-id（成员集合必须是集合）', async (t) => {
  installStaticFetch(t, {
    status: 200,
    body: snapshotBody({
      projects: [
        { projectId: 'project-a', name: '项目 A', status: 'READY' },
        { projectId: 'project-a', name: '项目 A（重名）', status: 'UNAVAILABLE' },
      ],
    }),
  });
  await expectSnapshotError(createLiveClient('').workspaceSnapshot(), 'duplicate-project-id');
});

test('T3E2-T17 条目结构不合法：空 projectId / 空 name / 未知 status / reason 非字符串 / 条目非对象', async (t) => {
  const badEntries: unknown[] = [
    { projectId: '', name: '项目 A', status: 'READY' },
    { projectId: 'project-a', name: '', status: 'READY' },
    { projectId: 'project-a', name: '项目 A', status: 'ACTIVE' },
    { projectId: 'project-a', name: '项目 A', status: 'READY', reason: 42 },
    { projectId: 'project-a', name: '项目 A', status: 'READY', reason: null },
    { projectId: 'project-a', name: '项目 A' },
    null,
    'project-a',
  ];
  for (const entry of badEntries) {
    installStaticFetch(t, { status: 200, body: snapshotBody({ projects: [entry] }) });
    await expectSnapshotError(createLiveClient('').workspaceSnapshot(), 'project-entry');
  }
});

test('T3E2-T18 响应体不是对象（数组 / null / 字符串）：抛 body-shape', async (t) => {
  for (const raw of ['[]', 'null', '"APPLIED"', '42']) {
    installStaticFetch(t, { status: 200, raw });
    await expectSnapshotError(createLiveClient('').workspaceSnapshot(), 'body-shape');
  }
});

/* ------------------------------------------------------------------ *
 * D. Demo
 * ------------------------------------------------------------------ */

test('T3E2-T19 Demo 返回 UNSUPPORTED/demo，且不发起任何网络请求', async (t) => {
  let touched = 0;
  globalThis.fetch = (async () => {
    touched += 1;
    throw new Error('demo 不得访问网络');
  }) as typeof fetch;
  t.after(() => {
    globalThis.fetch = realFetch;
  });

  const outcome = await createDemoClient([], {}).workspaceSnapshot();
  assert.deepEqual(outcome, { status: 'UNSUPPORTED', reason: 'demo' });
  assert.equal(touched, 0, 'Demo 必须零请求');
});

test('T3E2-T20 Demo 不伪造快照字段（没有 projects / workspaceKey / revision）', async () => {
  const outcome = await createDemoClient([], {}).workspaceSnapshot();
  assert.deepEqual(Object.keys(outcome).sort(), ['reason', 'status']);
});

/* ------------------------------------------------------------------ *
 * E. 隔离性
 * ------------------------------------------------------------------ */

test('T3E2-T21 只请求 /api/workspace/state：不碰 /api/health 与 /api/projects', async (t) => {
  const calls = installStaticFetch(t, { status: 200, body: snapshotBody() });
  await createLiveClient('').workspaceSnapshot();
  assert.deepEqual(calls, ['/api/workspace/state']);
});

test('T3E2-T22 旧方法行为不变：listProjects 在 404 时仍返回 []，workspaceIdentity 仍读 /api/health', async (t) => {
  const calls = installFetch(t, (url) => {
    if (url.endsWith('/api/projects')) {
      return { status: 404, body: { status: 'REJECTED', errorCode: 'ERR_COMMAND_UNSUPPORTED' } };
    }
    if (url.endsWith('/api/health')) {
      return {
        status: 200,
        body: { status: 'APPLIED', workspaceMode: 'multi', workspaceKey: KEY_B },
      };
    }
    return { status: 500, raw: 'unexpected' };
  });

  const client = createLiveClient('');
  assert.deepEqual(await client.listProjects(), []);
  assert.deepEqual(await client.workspaceIdentity(), { workspaceMode: 'multi', workspaceKey: KEY_B });
  assert.deepEqual(calls, ['/api/projects', '/api/health']);
});

test('T3E2-T23 workspaceIdentity 的 null 语义未变：缺少摘要字段仍返回 null（只改了注释）', async (t) => {
  installStaticFetch(t, { status: 200, body: { status: 'APPLIED', workspaceMode: 'multi' } });
  const identity = await createLiveClient('').workspaceIdentity();
  assert.equal(identity.workspaceKey, null);
});

/* ------------------------------------------------------------------ *
 * F. TASK-3E-2-R1 复审回归（DR01 / DR02）
 *
 * DR01：共享 `request()` 曾把 JSON `null` 归一成 `{}`，等于**悄悄改变**旧调用方
 * 的异常行为（旧代码在 `null.projects` 上直接抛 TypeError，新代码返回 `[]`）。
 * 这里把两条路径的既有语义钉住：旧方法维持原样，新快照解析器独立拒绝。
 * ------------------------------------------------------------------ */

test('T3E2-R1-01 DR01：HTTP 200 + JSON null 时 listProjects 必须拒绝（不得返回 []）', async (t) => {
  installStaticFetch(t, { status: 200, raw: 'null' });
  // 基线语义：body 就是 null，读 `.projects` 抛 TypeError。返回 [] 会被上层
  // 当成"可信空项目集合"—— 那正是 DR01 指出的越权行为变化。
  await assert.rejects(createLiveClient('').listProjects(), TypeError);
});

test('T3E2-R1-02 DR01：HTTP 200 + JSON null 时 workspaceSnapshot 抛 body-shape', async (t) => {
  installStaticFetch(t, { status: 200, raw: 'null' });
  await expectSnapshotError(createLiveClient('').workspaceSnapshot(), 'body-shape', 200);
});

test('T3E2-R1-03 DR01 基线对照：listProjects 在对象 / 数组 / 标量 / 非 JSON 下行为不变', async (t) => {
  const cases: Array<{ name: string; spec: MockReply; expected: ProjectSummary[] }> = [
    {
      name: '正常对象',
      spec: {
        status: 200,
        body: { status: 'APPLIED', projects: [{ projectId: 'project-a', name: '项目 A', status: 'READY' }] },
      },
      expected: [{ projectId: 'project-a', name: '项目 A', status: 'READY' }],
    },
    { name: 'JSON 数组', spec: { status: 200, raw: '[]' }, expected: [] },
    { name: 'JSON 字符串标量', spec: { status: 200, raw: '"APPLIED"' }, expected: [] },
    { name: 'JSON 数字标量', spec: { status: 200, raw: '42' }, expected: [] },
    { name: '非 JSON（HTML 错误页）', spec: { status: 200, raw: '<html>oops</html>', contentType: 'text/html' }, expected: [] },
    { name: 'projects 字段类型不对', spec: { status: 200, body: { projects: 'nope' } }, expected: [] },
  ];
  for (const item of cases) {
    installStaticFetch(t, item.spec);
    assert.deepEqual(await createLiveClient('').listProjects(), item.expected, item.name);
  }
});

test('T3E2-R1-04 DR01 基线对照：workspaceIdentity 在 JSON null / 非 JSON 下行为不变', async (t) => {
  // JSON null：基线读 `(null).status` 直接抛 TypeError（不是"降级成 legacy"）
  installStaticFetch(t, { status: 200, raw: 'null' });
  await assert.rejects(createLiveClient('').workspaceIdentity(), TypeError);

  // 非 JSON：基线降级成空 body，于是判"health not applied"
  installStaticFetch(t, { status: 200, raw: '<html>oops</html>', contentType: 'text/html' });
  await assert.rejects(createLiveClient('').workspaceIdentity(), /health not applied/);
});

/* DR02：非法 revision 的错误构造本身不能再抛原生异常。 */

test('T3E2-R1-05 DR02：revision 为 {toString:null} 抛 revision（不得抛 TypeError）', async (t) => {
  installStaticFetch(t, { status: 200, body: snapshotBody({ revision: { toString: null } }) });
  await expectSnapshotError(createLiveClient('').workspaceSnapshot(), 'revision', 200);
});

test('T3E2-R1-06 DR02：revision 为 {toString:{}, valueOf:null} 抛 revision', async (t) => {
  installStaticFetch(t, { status: 200, body: snapshotBody({ revision: { toString: {}, valueOf: null } }) });
  await expectSnapshotError(createLiveClient('').workspaceSnapshot(), 'revision', 200);
});

test('T3E2-R1-07 DR02：revision 为包含非法对象的数组，抛 revision', async (t) => {
  installStaticFetch(t, { status: 200, body: snapshotBody({ revision: [{ toString: null }] }) });
  await expectSnapshotError(createLiveClient('').workspaceSnapshot(), 'revision', 200);
});
