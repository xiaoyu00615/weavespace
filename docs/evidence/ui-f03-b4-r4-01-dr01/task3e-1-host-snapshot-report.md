# TASK-3E-1 · Host 原子工作区快照端点

> 新增只读 `GET /api/workspace/state`：在**同一个同步执行块**里取
> `projects` / `workspaceKey` / `revision` / `mutating`，为后续 3E-2（客户端快照）
> 与 3E-3（verified-projects 状态机）提供唯一可信数据源。**本轮只做 Host**，
> 未接入客户端、未改 Provider。

---

## 1. 基线核验

| 项 | 值 |
|---|---|
| 仓库 | `xiaoyu00615/weavespace` |
| 指定基线 / 父提交 | `5dbf4c56280fe3428d6ce16e2a67f1c596461fb2` |
| 基线分支 | `wip/ui-f03-b4-04-01-dr01-task3d-r1-pointer-failure`（`origin/` 指向同一 SHA） |
| 新分支 | `wip/ui-f03-b4-04-01-dr01-task3e-1-host-workspace-snapshot`（创建前 `rev-parse --verify` 确认不存在） |
| 创建方式 | 从指定 SHA 直接 `git switch -c`，非 main、非任何其他任务分支 |
| 起始工作区 | 干净（`git status --porcelain` 无输出） |
| `main` | `79b99e53ed218e06ece85c49af70d4cd2385ac3a`（`main == origin/main`），未改 |
| 与 HF1 / HF1-R1 的关系 | **独立**：未合并、未复制 `cde7a5c` / `fde0239` 的任何修改（本分支的 `client-api.ts` 仍是基线版本 `3dfd24a6…`） |

起始文件 SHA-256：

```
360d33a941691a2b4172de799028d0c442a4bd0b486c796daaebb812ef6cccc2  apps/server/src/server.ts
3f7025122d016c29d06f723f82d6a5978b249ace5e2543f89d7d1bb1624ac93d  apps/server/src/project-runtime.ts
3dfd24a603937a1215f5822e3254d9b709165758dab40b216702f5cb721fddbd  apps/shell/src/client/client-api.ts
```

## 2. 修改文件清单

| 文件 | 操作 | 变更量 | 前 SHA-256 | 后 SHA-256 |
|---|---|---|---|---|
| `apps/server/src/server.ts` | 修改（仅新增一个路由块） | +50 / −0 | `360d33a9…6cccc2` | `73155338b430c6822478a3eb4b015d4e65f4b8d19924dd17ee606efd99e8074c` |
| `tests/suites/133-dr01-workspace-state-endpoint.test.ts` | **新增** | 442 行 / 8 项 | — | `6c265d57b0cc0d6dba1f0830cff2e603bbb19de46ab683a65d8d7923f89028bd` |
| `docs/evidence/ui-f03-b4-r4-01-dr01/task3e-1-host-snapshot-report.md` | **新增** | — | — | 本文件 |

**零删除行**（`git diff --numstat` = `50 0`）：既有端点、`/api/health`、`/api/projects`
的响应契约一个字节都没动。

## 3. 接口契约

```
GET /api/workspace/state
```

### 3.1 成功（Multi，`runtime` 存在）

`200`

```json
{
  "status": "APPLIED",
  "workspaceMode": "multi",
  "revision": 3,
  "mutating": false,
  "workspaceKey": "…64 位小写十六进制…",
  "projects": [{ "projectId": "project-a", "name": "项目 A", "status": "READY" }]
}
```

| 字段 | 来源 | 说明 |
|---|---|---|
| `status` | 常量 | 只有成功才有 `APPLIED` |
| `workspaceMode` | 常量 `'multi'` | 能提供快照就一定是 Multi |
| `revision` | `diagnostics().revision` | 结构变更代数（添加/重命名/移除各自 +1） |
| `mutating` | `diagnostics().mutating` | **如实反映**事务在途，不硬编码 |
| `workspaceKey` | `workspaceKey()`，`undefined → null` | 空项目集合 / 根不可读时不伪造 |
| `projects` | `list()` | 只有 `projectId` / `name` / `status`（`reason` 仅在不 READY 时出现） |

### 3.2 失败

| 场景 | HTTP | body |
|---|---|---|
| Legacy（`rootDir`） | 404 | `{status:'REJECTED', errorCode:'ERR_COMMAND_UNSUPPORTED', message:'Legacy 模式不提供工作区快照'}` |
| 静态 Multi（`workspace` 配置，有 registry 无 runtime） | 404 | 同上 |
| `runtime` 不存在（任何其它形态） | 404 | 同上 |

失败响应**不带 `projects` 字段**——"没有快照"不能长得像"空快照"。

### 3.3 明确不做的事

- **不回退 `registry`**：静态 Registry 没有 `revision` / `mutating`，用它拼出来的
  对象是一份"看起来原子、实际缺字段"的数据。宁可 404。
- 不返回 `rootDir` / `canonicalRoot` / `rootToken` / `grantSource` / `createdByOp`。
- 不返回 `diagnostics().projects`（内部生命周期 `state` 与 `activeDiskOps`）。
- 不修改 `/api/health`、`/api/projects` 的任何字节。
- 不新增授权机制：与 `/api/projects` 一样是只读 GET，`GET` 分支本来就不要求令牌。

## 4. 同步执行与原子性

```ts
if (method === 'GET' && pathname === '/api/workspace/state') {
  if (!runtime) { /* 404 */ return; }

  const projects = runtime.list();          // ① 顺带按请求复核每个条目的根身份
  const workspaceKey = runtime.workspaceKey(); // ② 在复核过的条目上重算摘要
  const diagnostics = runtime.diagnostics();   // ③ revision / mutating

  sendJson(res, 200, { ... });
  return;
}
```

三行调用之间**没有任何 `await` / `setImmediate` / 回调让出执行权**，`sendJson` 也紧随其后。
因此在这段同步块内，事件循环不会把控制权交给别的请求：

- `list()` 与 `workspaceKey()` 读的是同一个 `entries` Map；
- 两者都会 `refreshEntry`（复核根身份），没有异步间隙；
- `diagnostics()` 只读 `revision` / `mutating` 两个标量，不触发任何副作用。

**为什么不能靠两个端点拼**：`/api/health` 与 `/api/projects` 之间可以落进一次
`addProject`/`removeProject`，于是"身份"属于状态 N、"成员集合"属于状态 N+1。
调用方拿它当可信集合去判定未保存标记的归属时，会把还活着的项目判成"已移除"。
这正是 TASK-3E 要解决的那个时间差。

`mutating = true` 时仍然返回完整快照（不阻塞、不 503）：读一张正在提交的表不会破坏
任何不变量，客户端据 `mutating` 把这次结果判成 `unknown` 即可。

## 5. 行为矩阵（真实测试覆盖）

| 场景 | 结果 | 用例 |
|---|---|---|
| Multi + 正常项目 | 200 / APPLIED / multi / 64 位摘要 / revision 数字 / mutating false | `T3E1-T1` |
| 与既有端点同源 | 快照的 `workspaceKey` == `/api/health` 的摘要；项目集合 == `/api/projects` | `T3E1-T1` |
| 只读无令牌 | 不带 `x-ws-token` 也能读，且读完身份不变 | `T3E1-T1b` |
| 空 Multi | 200 / `projects: []` / `workspaceKey: null`（`/api/health` 本来就省略该字段） | `T3E1-T2` |
| Legacy | 404 `ERR_COMMAND_UNSUPPORTED`，无 `projects` | `T3E1-T3a` |
| 静态 Multi（有 registry） | 仍然 404；**前提**已证明该模式 `/api/health` 是 multi、`/api/projects` 能列出项目 | `T3E1-T3b` |
| 事务在途 | `mutating: true` + 提交前列表/身份/revision | `T3E1-T4` |
| 事务放行后 | `mutating: false` + 新项目 + 新摘要 + `revision + 1` | `T3E1-T4` |
| 数据泄漏 | 响应无 `rootDir`/`canonicalRoot`/`rootToken`/盘符路径/`activeDiskOps`/`ACTIVE` | `T3E1-T5` |
| 写授权未放宽 | 无令牌改名被拒（401/403）；带令牌改名成功且快照反映新名称 | `T3E1-T6` |

### `mutating` 是怎么被确定性地制造出来的

没有新增任何生产钩子。用的是已有的测试注入点 `ShellServerOptions.managed`
（文档标注"仅用于测试与内部接线"）：

1. `managed.create(deps)` 里用 `FakeStore` 构造真实 `createProjectRuntime`；
2. `FakeStore.commitAdd` 在 `mutating = true` **之后**、`entries.set` **之前**被调用，
   这里挂一个由测试掌握的信号量；
3. 测试 `await gate.entered`（此时事务确实已进入提交点且未生效），再走**真实 HTTP**
   请求快照；
4. 断言 `mutating === true`、列表不含新项目、`workspaceKey`/`revision` 仍是提交前值；
5. `gate.release()` → `await adding` → 再请求一次，断言全部翻到提交后。

因此"事务在途"不是一个模拟的标志位，而是真实 `ProjectRuntime` 的内部状态。

## 6. 红绿

**红测**（把 `apps/server/src/server.ts` 还原为父提交 `5dbf4c5` 的字节，套件不变）：

```
# tests 8   # pass 2   # fail 6
失败：T1、T1b、T2、T4、T5、T6
```

失败原因统一是 `期望 200：{"status":"REJECTED","errorCode":"ERR_COMMAND_UNSUPPORTED","message":"未知接口"}`（`404 !== 200`）。

**如实说明**：`T3a` / `T3b` 在父实现上**也通过**——基线对未知路径的通用兜底恰好就是
`404 + ERR_COMMAND_UNSUPPORTED + 无 projects`。它们不是"红改绿"，而是**契约锁定**：
`T3b` 的真正价值在于它的前提断言（该模式下 `/api/health` 是 multi、`/api/projects`
能列出项目），它证明了"有 registry 也不许拼快照"这条纪律——M3 变异会把它打红。

**绿测**：

```
# tests 8   # pass 8   # fail 0
```

## 7. 变异结果

脚本：`run_3e1_mutations.py`；每个探针前用**原始字节**还原 `server.ts`，跑完立即还原并按
SHA-256 校验（`restored=True`，收尾 `final sha … match=True`）。

| 探针 | 变异 | 结果 | 咬住 |
|---|---|---|---|
| M1 | `workspaceKey: null` 固定返回 | **BITTEN** | T1（摘要必须是 64 位十六进制）、T4（事务前后摘要必须不同） |
| M2 | `mutating: false` 硬编码 | **BITTEN** | T4（事务在途必须为 true） |
| M3 | runtime 缺失时回退 `registry` 拼快照 | **BITTEN** | T3b（有 registry 也必须 404） |
| M4 | 去掉 `revision` 字段 | **BITTEN** | T1、T2、T4（`typeof revision === 'number'`） |
| M5 | `list()` 与 `workspaceKey()` 之间插入 `await setImmediate` | **SURVIVED** | — |

### M5 为什么存活（这是测试缺口，不是等价变异）

- 变异后语义确实变坏：让出执行权期间可能落进一次提交，快照会拿到"旧列表 + 新摘要"
  这种撕裂组合。
- 但**当前无法确定性触发**：要让提交正好落在"`list()` 已返回、`workspaceKey()` 尚未调用"
  的微任务窗口里，必须能在那个时刻驱动 Store 的提交。唯一可靠的做法是在生产处理器里
  加一个"让出前/让出后"的测试专用回调（类似既有的 `managedTrashBarrier`），而任务书
  明确禁止"为了测试随意增加生产钩子"，所以本轮**没有加**。
- 也不采用"并发爆破 + 概率断言"：那会得到一个时灵时不灵的测试，比缺口更糟。
- 结论：**M5 是已知覆盖缺口**。若复审要求钉住，建议在 `ShellServerOptions` 增加一个
  仅测试使用的 `stateSnapshotBarrier?: () => Promise<void>`（在 `list()` 之后、`workspaceKey()`
  之前 await），再配一条"让出期间提交 → 快照自相矛盾 → 测试变红"的用例。这属于独立任务，
  本轮不擅自扩大范围。

其余 4 个探针全部 BITTEN，没有把存活包装成通过。

## 8. 数据泄漏检查（T3E1-T5）

对 `res.raw`（原始字符串）逐个断言：

- 不含字段名 `rootDir` / `canonicalRoot` / `rootToken` / `grantSource` / `createdByOp`；
- 不含临时根目录的真实路径、不含工作区基路径；
- 不含任何 `X:\` / `X:/` 形态的盘符路径（`/[A-Za-z]:[\\/]/` 不匹配）；
- 不含内部诊断字段 `activeDiskOps` 与生命周期字面量 `ACTIVE`；
- 每个项目条目的键只能是 `projectId` / `name` / `status`（`reason` 除外）。

## 9. 门禁（本轮实际执行）

| 检查 | 结果 |
|---|---|
| Suite 133 | **8 tests / 8 pass / 0 fail** |
| `npm run test:p0`（`node tests/run-all.ts`） | **2161 tests / 2158 pass / 0 fail / 2 skip / 1 todo** |
| `npm run typecheck` | 通过 |
| `npm run typecheck:apps` | 通过（shell + server） |
| `npm run build:shell` | 通过 |
| `git diff --check` | 通过 |

**需要如实说明的一次异常**：全量门禁的**第一次**运行报告 `fail 1`（`pass 2157`），
但那条命令的输出被 `tail -9` 截断，没有记录到具体用例名；随后**连续 5 次**
完整运行（含两次单独复跑）均为 `2161 / 2158 pass / 0 fail`，错误码 0。
既不能把它归因到本次改动（本改动只在 `server.ts` 新增一个只读路由，零删除行），
也不能证明它是既有抖动——**如实记录为一次未解释的失败**，供复审判断是否需要在
CI 上重复跑。

## 10. 未解决风险

| 级别 | 项 | 说明 |
|---|---|---|
| P1 | 快照的原子性靠"同步块里不放 await"这一**纪律**，没有测试钉住 | M5 存活，见 §7。需要测试钩子才能确定性验证，本轮未加。 |
| P1 | `revision` 不覆盖根身份变化 | `downgrade()` / `denyEntry()` 不递增 `revision`（TASK-3E 设计文档 §5 已记录）。客户端若只用 `revision` 做前后夹逼，会漏掉"根被替换但项目集合没变"。快照里同时给了 `workspaceKey`，3E-2/3E-3 应**两者都用**（key 变化即失效）。 |
| P2 | `mutating` 是全局标志，不区分是哪个项目在变更 | 客户端只能整体判 `unknown`。更细的粒度需要 Host 暴露 per-project 事务，不在本任务范围。 |
| P2 | 空工作区的 `workspaceKey` 为 `null` | 与 `/api/health` 省略该字段一致；3E-3 必须把 `null` 判成 `unknown`，不得当成"可信空集"（HF1 的教训）。 |
| P2 | 未接入客户端 | 本任务只交付 Host 端点；`client-api.ts` 仍是基线版本，`/api/workspace/state` 目前没有调用方。 |

## 11. Git

| 项 | 值 |
|---|---|
| 分支 | `wip/ui-f03-b4-04-01-dr01-task3e-1-host-workspace-snapshot` |
| 实施提交 | `7b91814118ef8196ff615317cbcf4d5f60dfd4ad`（`feat(ui-f03-b4-dr01): add atomic workspace state snapshot endpoint`） |
| 证据提交 | 本文件所在提交 |
| 结束 HEAD | 推送后与 `origin/…-task3e-1-host-workspace-snapshot` 一致 |
| 工作区 | 干净 |
| `main` | `79b99e5`，未改 |
| 其他分支 | TASK-3D-R1（`5dbf4c5`）、TASK-3E 设计（`34998b9`）、HF1（`cde7a5c`）、HF1-R1（`fde0239`）均未动 |
| 合并 | 无 |

## 12. 提交链

| 用途 | 提交 |
|---|---|
| 实施（端点 + Suite 133） | `7b91814118ef8196ff615317cbcf4d5f60dfd4ad` |
| 证据（本报告） | 本文件所在提交（`docs(ui-f03-b4-dr01): add task3e-1 snapshot evidence`） |
