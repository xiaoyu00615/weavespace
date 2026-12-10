/**
 * TASK-3E-1 · Host 原子工作区快照端点（`GET /api/workspace/state`）。
 *
 * 为什么需要它：`workspaceKey`（`/api/health`）与项目列表（`/api/projects`）是两个
 * 独立请求，中间可以落进一次添加/移除。客户端一旦把"上一次的身份"与"这一次的成员
 * 集合"拼在一起当可信集合用，就会把还活着的项目判成"已移除"，进而丢掉它们的
 * 未保存标记。快照端点在**同一个同步执行块**里把四个字段一起取出来，因此必然同源。
 *
 * 本套件只验证 Host 侧契约（TASK-3E-1），不接入客户端、不碰 Provider：
 * - T1 Multi 正常；T2 空 Multi；T3 Legacy / 静态（**不回退 registry**）；
 * - T4 事务在途（`mutating` 如实反映，快照对应提交前状态）；
 * - T5 不泄漏路径/令牌；T6 只读，不放宽写请求的授权。
 */
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { createShellServer, type ShellServer } from '../../apps/server/src/server.ts';
import {
  createProjectRuntime,
  type ProjectRuntime,
  type ProjectStore,
  type StoredProject,
} from '../../apps/server/src/project-runtime.ts';
import { inspectProjectRoot } from '../../packages/project-registry/index.ts';

const HEX64 = /^[0-9a-f]{64}$/;

interface ApiResponse {
  status: number;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  body: any;
  raw: string;
}

/** 内存 Store：可选地让 `commitAdd` 挂在闸门上，用来确定性地制造 `mutating`。 */
class FakeStore implements ProjectStore {
  readonly durability = 'memory' as const;
  private projects: StoredProject[];
  /** 事务进入 `commitAdd` 后解决（测试据此知道"已经真的在事务里了"）。 */
  entered: (() => void) | null = null;
  /** 释放闸门；为 null 表示不阻塞。 */
  private gate: Promise<void> | null = null;
  private open: (() => void) | null = null;

  constructor(initial: readonly StoredProject[]) {
    this.projects = initial.map((project) => ({ ...project }));
  }

  /** 安装闸门：下一次 `commitAdd` 会停在这里直到 `release()`。 */
  blockNextAdd(): { entered: Promise<void>; release: () => void } {
    let enter!: () => void;
    const entered = new Promise<void>((resolve) => {
      enter = resolve;
    });
    this.gate = new Promise<void>((resolve) => {
      this.open = resolve;
    });
    this.entered = enter;
    return { entered, release: () => this.open?.() };
  }

  load(): readonly StoredProject[] {
    return this.projects.map((project) => ({ ...project }));
  }

  async commitAdd(entry: StoredProject & { opId: string }): Promise<void> {
    this.entered?.();
    this.entered = null;
    if (this.gate) {
      const gate = this.gate;
      this.gate = null;
      await gate;
    }
    const { opId: _opId, ...rest } = entry;
    this.projects.push(rest);
  }

  async commitRename(input: { projectId: string; name: string; opId: string }): Promise<void> {
    this.projects = this.projects.map((project) =>
      project.projectId === input.projectId ? { ...project, name: input.name } : project,
    );
  }

  async commitRevoke(input: { projectId: string; opId: string }): Promise<void> {
    this.projects = this.projects.filter((project) => project.projectId !== input.projectId);
  }
}

function storedProject(projectId: string, name: string, rootDir: string): StoredProject {
  const inspected = inspectProjectRoot(rootDir);
  assert.equal(inspected.status, 'READY', `夹具根必须 READY：${projectId}`);
  return {
    projectId,
    name,
    rootDir,
    canonicalRoot: inspected.canonicalRoot,
    rootToken: inspected.rootToken,
    grantedAt: new Date().toISOString(),
    grantSource: 'os-dialog',
  };
}

interface Ctx {
  base: string;
  rootA: string;
  rootB: string;
  server: ShellServer;
  runtime: ProjectRuntime;
  store: FakeStore;
  get(path: string, headers?: Record<string, string>): Promise<ApiResponse>;
  post(path: string, body: unknown, headers?: Record<string, string>): Promise<ApiResponse>;
}

interface HarnessOptions {
  /** 初始 Store 内容；缺省 = A + B 两个项目。 */
  projects?: readonly StoredProject[];
}

async function withHost(fn: (ctx: Ctx) => Promise<void>, options: HarnessOptions = {}): Promise<void> {
  const base = await mkdtemp(join(tmpdir(), 'ws-3e1-'));
  const rootA = join(base, 'project-a');
  const rootB = join(base, 'project-b');
  const rootC = join(base, 'project-c');
  for (const dir of [rootA, rootB, rootC]) await mkdir(dir, { recursive: true });

  const store = new FakeStore(
    options.projects ?? [storedProject('project-a', '项目 A', rootA), storedProject('project-b', '项目 B', rootB)],
  );
  let runtimeRef: ProjectRuntime | undefined;
  const server = await createShellServer({
    port: 0,
    managed: {
      create: (deps) => {
        const runtime = createProjectRuntime({
          ...deps,
          store,
          grantSource: 'os-dialog',
          allowEphemeralRevocation: true,
        });
        runtimeRef = runtime;
        return runtime;
      },
    },
  });
  assert.ok(runtimeRef, '夹具必须拿到 Runtime');

  const api = async (path: string, init?: RequestInit): Promise<ApiResponse> => {
    const res = await fetch(`${server.url}${path}`, init);
    const raw = await res.text();
    let body: unknown = null;
    try {
      body = JSON.parse(raw);
    } catch {
      body = null;
    }
    return { status: res.status, body, raw };
  };
  const get = (path: string, headers?: Record<string, string>): Promise<ApiResponse> =>
    api(path, headers ? { headers } : undefined);
  const post = (path: string, body: unknown, headers?: Record<string, string>): Promise<ApiResponse> =>
    api(path, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(headers ?? {}) },
      body: JSON.stringify(body),
    });

  try {
    await fn({ base, rootA, rootB, server, runtime: runtimeRef!, store, get, post });
  } finally {
    await server.close().catch(() => {});
    await rm(base, { recursive: true, force: true }).catch(() => {});
  }
}

const STATE = '/api/workspace/state';

// ---------------------------------------------------------------------------
// T1 Multi 正常项目列表
// ---------------------------------------------------------------------------

test('T3E1-T1 Multi：200 / APPLIED / multi / 合法摘要 / 项目一致 / revision 数字 / mutating false', async () => {
  await withHost(async (ctx) => {
    const res = await ctx.get(STATE);
    assert.equal(res.status, 200, `期望 200：${res.raw}`);
    assert.equal(res.body.status, 'APPLIED');
    assert.equal(res.body.workspaceMode, 'multi');
    assert.match(res.body.workspaceKey, HEX64, `摘要必须是 64 位十六进制：${res.body.workspaceKey}`);
    assert.equal(typeof res.body.revision, 'number');
    assert.ok(Number.isInteger(res.body.revision) && res.body.revision >= 0);
    assert.equal(res.body.mutating, false);

    assert.ok(Array.isArray(res.body.projects));
    const got = (res.body.projects as { projectId: string; name: string; status: string }[])
      .map((project) => [project.projectId, project.name, project.status])
      .sort();
    assert.deepEqual(got, [
      ['project-a', '项目 A', 'READY'],
      ['project-b', '项目 B', 'READY'],
    ]);

    // 与既有端点同源：同一时刻的摘要必须与 /api/health 完全一致
    const health = await ctx.get('/api/health');
    assert.equal(health.body.workspaceKey, res.body.workspaceKey, '快照的摘要必须等于 /api/health 的摘要');

    // 与 /api/projects 的项目集合一致
    const listed = await ctx.get('/api/projects');
    assert.deepEqual(
      (listed.body.projects as { projectId: string }[]).map((project) => project.projectId).sort(),
      ['project-a', 'project-b'],
    );
  });
});

test('T3E1-T1b 快照是只读 GET：不带任何令牌也能读，且不写任何东西', async () => {
  await withHost(async (ctx) => {
    const before = await ctx.get('/api/health');
    const res = await ctx.get(STATE); // 故意不带 x-ws-token
    assert.equal(res.status, 200);
    assert.equal(res.body.status, 'APPLIED');
    const after = await ctx.get('/api/health');
    assert.equal(after.body.workspaceKey, before.body.workspaceKey, '读快照不得改变工作区身份');
  });
});

// ---------------------------------------------------------------------------
// T2 空 Multi 工作区
// ---------------------------------------------------------------------------

test('T3E1-T2 空工作区：200 / projects [] / workspaceKey null（不得伪造摘要）', async () => {
  await withHost(
    async (ctx) => {
      const res = await ctx.get(STATE);
      assert.equal(res.status, 200, `空工作区仍是成功的快照：${res.raw}`);
      assert.equal(res.body.status, 'APPLIED');
      assert.equal(res.body.workspaceMode, 'multi');
      assert.deepEqual(res.body.projects, []);
      assert.equal(res.body.workspaceKey, null, '没有项目就没有身份，绝不允许编一个');
      assert.equal(res.body.mutating, false);
      assert.equal(typeof res.body.revision, 'number');

      // 旁证：Host 自己也不提供摘要（不是我们把它抹成 null）
      const health = await ctx.get('/api/health');
      assert.equal(health.body.workspaceKey, undefined, '/api/health 在空工作区里本来就省略摘要');
    },
    { projects: [] },
  );
});

// ---------------------------------------------------------------------------
// T3 Legacy / 静态：404，且绝不回退 registry
// ---------------------------------------------------------------------------

test('T3E1-T3a Legacy：404 REJECTED / ERR_COMMAND_UNSUPPORTED', async () => {
  const base = await mkdtemp(join(tmpdir(), 'ws-3e1-legacy-'));
  const root = join(base, 'root');
  await mkdir(root, { recursive: true });
  const server = await createShellServer({ rootDir: root, port: 0 });
  try {
    const res = await fetch(`${server.url}${STATE}`);
    const body = (await res.json()) as { status?: string; errorCode?: string; projects?: unknown };
    assert.equal(res.status, 404);
    assert.equal(body.status, 'REJECTED');
    assert.equal(body.errorCode, 'ERR_COMMAND_UNSUPPORTED');
    assert.equal(body.projects, undefined, '失败响应不得携带任何项目数组');
  } finally {
    await server.close().catch(() => {});
    await rm(base, { recursive: true, force: true }).catch(() => {});
  }
});

test('T3E1-T3b 静态 Multi（有 registry、无 runtime）：仍然 404，不得用 registry 拼快照', async () => {
  const base = await mkdtemp(join(tmpdir(), 'ws-3e1-static-'));
  const rootA = join(base, 'project-a');
  await mkdir(rootA, { recursive: true });
  const server = await createShellServer({
    port: 0,
    workspace: {
      version: 1,
      projects: [{ projectId: 'project-a', name: '项目 A', rootDir: rootA }],
    },
  });
  try {
    // 前提：这个模式下 /api/health 是 multi、/api/projects 也能列出项目
    const health = (await (await fetch(`${server.url}/api/health`)).json()) as {
      workspaceMode?: string;
      workspaceKey?: string;
    };
    assert.equal(health.workspaceMode, 'multi');
    const listed = (await (await fetch(`${server.url}/api/projects`)).json()) as {
      projects?: { projectId: string }[];
    };
    assert.deepEqual(
      (listed.projects ?? []).map((project) => project.projectId),
      ['project-a'],
    );

    // 断言：快照端点仍然 404 —— registry 没有 revision / mutating，拼不出真快照
    const res = await fetch(`${server.url}${STATE}`);
    const body = (await res.json()) as { status?: string; errorCode?: string; projects?: unknown };
    assert.equal(res.status, 404, '有 registry 不等于有快照能力');
    assert.equal(body.status, 'REJECTED');
    assert.equal(body.errorCode, 'ERR_COMMAND_UNSUPPORTED');
    assert.equal(body.projects, undefined);
  } finally {
    await server.close().catch(() => {});
    await rm(base, { recursive: true, force: true }).catch(() => {});
  }
});

// ---------------------------------------------------------------------------
// T4 事务在途：mutating 如实反映，快照对应提交前状态
// ---------------------------------------------------------------------------

test('T3E1-T4 添加事务在途：mutating true + 提交前列表；放行后 mutating false + 提交后列表与新摘要', async () => {
  await withHost(async (ctx) => {
    const before = await ctx.get(STATE);
    assert.equal(before.body.mutating, false);
    const keyBefore = before.body.workspaceKey as string;
    const revisionBefore = before.body.revision as number;
    assert.equal((before.body.projects as unknown[]).length, 2);

    // 闸门装在 store.commitAdd 上：`mutating = true` 之后、entries 生效之前
    const gate = ctx.store.blockNextAdd();
    const adding = ctx.runtime.addProject({ name: '项目 C', rootDir: join(ctx.base, 'project-c') });
    await gate.entered;

    const during = await ctx.get(STATE);
    assert.equal(during.status, 200, '事务在途也返回完整快照');
    assert.equal(during.body.mutating, true, 'mutating 必须如实为 true，不得硬编码 false');
    assert.equal(
      (during.body.projects as unknown[]).length,
      2,
      '提交点之前，列表不得包含还没落盘的项目',
    );
    assert.equal(during.body.workspaceKey, keyBefore, '身份必须还是提交前那一个');
    assert.equal(during.body.revision, revisionBefore, '提交前 revision 不变');

    gate.release();
    const added = await adding;

    const after = await ctx.get(STATE);
    assert.equal(after.body.mutating, false, '事务结束后必须回到 false');
    assert.equal((after.body.projects as unknown[]).length, 3);
    assert.ok(
      (after.body.projects as { projectId: string }[]).some(
        (project) => project.projectId === added.projectId,
      ),
      '提交后的列表必须包含新项目',
    );
    assert.notEqual(after.body.workspaceKey, keyBefore, '项目集合变了，摘要必须变');
    assert.match(after.body.workspaceKey, HEX64);
    assert.equal(after.body.revision, revisionBefore + 1, '提交点让 revision +1');

    // 与 /api/health 同源
    const health = await ctx.get('/api/health');
    assert.equal(health.body.workspaceKey, after.body.workspaceKey);
  });
});

// ---------------------------------------------------------------------------
// T5 数据泄漏检查
// ---------------------------------------------------------------------------

test('T3E1-T5 响应不得含 rootDir / canonicalRoot / rootToken / 本机绝对路径', async () => {
  await withHost(async (ctx) => {
    const res = await ctx.get(STATE);
    assert.equal(res.status, 200);
    const raw = res.raw;
    for (const forbidden of ['rootDir', 'canonicalRoot', 'rootToken', 'grantSource', 'createdByOp']) {
      assert.equal(raw.includes(forbidden), false, `响应不得包含字段名 ${forbidden}`);
    }
    // 本机绝对路径：临时根目录与盘符形态都不许出现
    assert.equal(raw.includes(ctx.rootA), false, '不得回传项目根的真实路径');
    assert.equal(raw.includes(ctx.base.replace(/\\/g, '\\\\')), false, '不得回传工作区基路径');
    assert.equal(/[A-Za-z]:[\\/]/.test(raw), false, `不得出现盘符路径：${raw.slice(0, 200)}`);

    // 项目条目只允许这四个字段（reason 仅在不 READY 时出现）
    for (const project of res.body.projects as Record<string, unknown>[]) {
      const keys = Object.keys(project).sort();
      assert.deepEqual(
        keys.filter((key) => !['projectId', 'name', 'status', 'reason'].includes(key)),
        [],
        `项目条目出现多余字段：${keys.join(',')}`,
      );
    }

    // 内部诊断数组（生命周期/活动操作）不得外泄
    assert.equal(raw.includes('activeDiskOps'), false);
    assert.equal(raw.includes('ACTIVE'), false, '不得回传项目生命周期内部状态');
  });
});

// ---------------------------------------------------------------------------
// T6 读取策略（只读，不放宽写授权）
// ---------------------------------------------------------------------------

test('T3E1-T6 只读端点不需要令牌；写请求的授权规则不受影响', async () => {
  await withHost(async (ctx) => {
    // 1) 只读：无令牌可读
    const read = await ctx.get(STATE);
    assert.equal(read.status, 200);

    /*
     * 2) POST 不存在写路径：路由只匹配 GET，因此落到通用 404。
     *    重点不在状态码是 404 还是 405，而在于**不能当成一次成功的读取**。
     */
    const asPost = await ctx.post(STATE, {});
    assert.notEqual(asPost.status, 200, 'POST 不得返回快照');
    assert.equal(asPost.body.status, 'REJECTED');
    assert.equal(asPost.body.projects, undefined, '失败响应不得携带项目数组');

    // 3) 写请求仍然要令牌：拿不到令牌的改名必须被拒
    const noToken = await ctx.post('/api/projects/rename', { projectId: 'project-a', name: '改名' });
    assert.notEqual(noToken.status, 200, '无令牌的写请求不得成功');
    assert.ok(
      noToken.status === 401 || noToken.status === 403,
      `写请求必须被授权层拦住，实际 ${noToken.status}：${noToken.raw}`,
    );

    // 4) 加了令牌的写请求仍然按原规则工作（证明没有被本轮改动影响）
    const tokenRes = await ctx.get('/api/session-token');
    const token = (tokenRes.body as { token?: string }).token ?? '';
    assert.notEqual(token, '');
    const origin = new URL(ctx.server.url).origin;
    const renamed = await ctx.post(
      '/api/projects/rename',
      { projectId: 'project-a', name: '项目 A2' },
      { 'x-ws-token': token, origin },
    );
    assert.equal(renamed.status, 200, `带令牌的改名应成功：${renamed.raw}`);
    const after = await ctx.get(STATE);
    assert.ok(
      (after.body.projects as { projectId: string; name: string }[]).some(
        (project) => project.projectId === 'project-a' && project.name === '项目 A2',
      ),
      '快照必须反映改名后的显示名',
    );
  });
});

// ---------------------------------------------------------------------------
// T7 原子性：`list()` 与 `workspaceKey()` 之间不得让出执行权（TASK-3E-1-R1 DR01）
//
// 这是对 M5 变异（在两次读取之间插入 `await setImmediate`）的确定性判别。
// 手法：包装**真实** Runtime 的 `list()`，在它已经取到列表、即将返回时安排一次
// `setImmediate` 提交（真实 `addProject`）。正确实现在同一次任务里接着调用
// `workspaceKey()`，因此那次提交只能在这份响应之后生效；一旦中间让出执行权，
// 提交就会落在两次读取之间，返回"旧列表 + 新摘要"的撕裂快照。
//
// 没有新增任何生产钩子，也没有模拟 workspaceKey / 项目列表。
// ---------------------------------------------------------------------------

test('T3E1-T7 快照在 list() 与 workspaceKey() 之间不让出执行权（确定性钉住 M5）', async () => {
  await withHost(async (ctx) => {
    const before = await ctx.get(STATE);
    assert.equal(before.status, 200, `前置快照必须成功：${before.raw}`);
    const keyBefore = before.body.workspaceKey as string;
    const revisionBefore = before.body.revision as number;
    const idsBefore = (before.body.projects as { projectId: string }[]).map((p) => p.projectId);
    assert.deepEqual(idsBefore, ['project-a', 'project-b']);

    const originalList = ctx.runtime.list;
    let adding: Promise<{ projectId: string }> | undefined;
    let scheduled = false;
    try {
      ctx.runtime.list = () => {
        const result = originalList.call(ctx.runtime);
        if (!scheduled) {
          scheduled = true;
          /*
           * 列表**已经取到**，此刻安排一次真正的提交。
           * 它在下一个 check 阶段才会执行：正确实现早已在同一任务里读完
           * `workspaceKey()` 并发出响应，只有"中间让出执行权"的实现才会被它穿过去。
           */
          setImmediate(() => {
            adding = ctx.runtime.addProject({ name: '项目 C', rootDir: join(ctx.base, 'project-c') });
          });
        }
        return result;
      };

      const res = await ctx.get(STATE);
      assert.ok(adding, '包装后的 list() 必须安排过一次真实提交');
      await adding;

      assert.equal(res.status, 200);
      const idsDuring = (res.body.projects as { projectId: string }[]).map((p) => p.projectId);
      assert.deepEqual(idsDuring, idsBefore, '快照里的列表必须是提交前的那一个');
      assert.equal(
        res.body.workspaceKey,
        keyBefore,
        `快照里的摘要必须与列表同源（撕裂：列表 ${idsDuring.length} 项，摘要却不是提交前那个）`,
      );
      assert.equal(res.body.revision, revisionBefore, 'revision 也必须停在提交前');

      // 对照：提交真正生效之后，同一个端点确实会给出新状态——证明上面的相等不是因为端点不更新
      const after = await ctx.get(STATE);
      assert.equal((after.body.projects as unknown[]).length, idsBefore.length + 1);
      assert.notEqual(after.body.workspaceKey, keyBefore, '提交生效后摘要必须变');
      assert.equal(after.body.revision, revisionBefore + 1);
    } finally {
      ctx.runtime.list = originalList;
    }

    // 隔离：恢复之后端点仍然工作，且不再是"被包装"的状态
    const restored = await ctx.get(STATE);
    assert.equal(restored.status, 200);
    assert.equal((restored.body.projects as unknown[]).length, 3);
  });
});

// ---------------------------------------------------------------------------
// T8 非空工作区里根目录失效（TASK-3E-1-R1 DR02）
//
// 与空工作区**不是一回事**：成员集合还在，只是状态降级；身份由
// `multi\0projectId\0unavailable` 参与计算，所以摘要**仍然有效**，绝不是 null。
// ---------------------------------------------------------------------------

test('T3E1-T8 根目录失效：成员保留 / 状态降级 / workspaceKey 仍为有效摘要（不得变 null）', async () => {
  await withHost(async (ctx) => {
    const before = await ctx.get(STATE);
    const keyBefore = before.body.workspaceKey as string;
    assert.match(keyBefore, HEX64);

    // 直接删掉 project-a 的根：这是"外部进程修改文件系统"，不是 Host 事务
    await rm(ctx.rootA, { recursive: true, force: true });

    const res = await ctx.get(STATE);
    assert.equal(res.status, 200, `根失效不是快照失败：${res.raw}`);
    assert.equal(res.body.status, 'APPLIED');
    assert.equal(res.body.workspaceMode, 'multi');

    const projects = res.body.projects as { projectId: string; status: string }[];
    assert.equal(projects.length, 2, '根失效不得把项目从成员集合里抹掉');
    const a = projects.find((project) => project.projectId === 'project-a');
    const b = projects.find((project) => project.projectId === 'project-b');
    assert.ok(a && b, '两个项目都必须还在列表里');
    assert.equal(a!.status, 'UNAVAILABLE', '根没了的项目降级为 UNAVAILABLE');
    assert.equal(b!.status, 'READY', '另一个项目不受牵连');

    assert.equal(typeof res.body.workspaceKey, 'string');
    assert.match(res.body.workspaceKey, HEX64, '非空工作区必须有身份');
    assert.notEqual(res.body.workspaceKey, null, '根失效 ≠ 空工作区，摘要不得变 null');
    assert.notEqual(
      res.body.workspaceKey,
      keyBefore,
      '根的可用性参与身份计算（multi\\0projectId\\0unavailable），失效后摘要必须变',
    );

    // 与 /api/health 同源
    const health = await ctx.get('/api/health');
    assert.equal(health.body.workspaceKey, res.body.workspaceKey);

    // 泄漏检查：路径 / 令牌 / 内部诊断一律不许出现（reason 只能是枚举码）
    const raw = res.raw;
    for (const forbidden of ['rootDir', 'canonicalRoot', 'rootToken', 'activeDiskOps', 'ACTIVE']) {
      assert.equal(raw.includes(forbidden), false, `根失效时不得泄漏 ${forbidden}`);
    }
    assert.equal(/[A-Za-z]:[\\/]/.test(raw), false, `不得出现盘符路径：${raw.slice(0, 200)}`);
    assert.equal(raw.includes(ctx.rootA), false, '不得回传失效根的路径');
  });
});
