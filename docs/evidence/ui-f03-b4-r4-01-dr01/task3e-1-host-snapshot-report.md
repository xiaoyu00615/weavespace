# TASK-3E-1 · Host 原子工作区快照端点

> 新增只读 `GET /api/workspace/state`：在**同一个同步执行块**里取
> `projects` / `workspaceKey` / `revision` / `mutating`，为后续 3E-2（客户端快照）
> 与 3E-3（verified-projects 状态机）提供唯一可信数据源。**只做 Host**，
> 未接入客户端、未改 Provider。
>
> **本文件由 TASK-3E-1-R1 修订过**：新增 §1.1 / §2.1 / §4.1 / §6.1 / §7.3 / §7.4 / §13，
> 修正 §3.1 关于 `workspaceKey` 在"根失效"时的错误描述，更新 §7 / §9 / §10 为 R1 的
> 真实执行结果。**生产代码零改动**；3E-1 的原始结论、那次未解释的 `fail 1` 与
> 当时的 `SURVIVED` 记录全部保留（只做标注，不删除）。
>
> **TASK-3E-1-R2 追加 §15**：R1 只改了本报告与测试，`server.ts` 里那条注释仍停留在
> 错误说法（"根不可读 → `null`"），3E-2 的接入方一读代码就会被误导。本轮把注释同步到
> 真实契约。**仍然只改注释与文档，零运行时代码改动。**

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

### 1.1 TASK-3E-1-R1 的基线（本次修订）

| 项 | 值 |
|---|---|
| 指定基线 / 父提交 | `69d7e72e1d1c78587aaa97a7765b8507828ed507`（= 3E-1 的证据提交，本地与 `origin/…-task3e-1-host-workspace-snapshot` 一致） |
| 基线分支 | `wip/ui-f03-b4-04-01-dr01-task3e-1-host-workspace-snapshot` |
| 新分支 | `wip/ui-f03-b4-04-01-dr01-task3e-1-r1-review-closure`（创建前 `rev-parse --verify` 确认不存在） |
| 创建方式 | 从该完整 SHA 直接 `git switch -c`；未 amend、未 rebase、未改历史 |
| 起始工作区 | 干净 |
| `main` | `79b99e53ed218e06ece85c49af70d4cd2385ac3a`，未改 |
| 原 3E-1 分支 | 仍停在 `69d7e72`，本轮未动 |

## 2. 修改文件清单

| 文件 | 操作 | 变更量 | 前 SHA-256 | 后 SHA-256 |
|---|---|---|---|---|
| `apps/server/src/server.ts` | 修改（仅新增一个路由块） | +50 / −0 | `360d33a9…6cccc2` | `73155338b430c6822478a3eb4b015d4e65f4b8d19924dd17ee606efd99e8074c` |
| `tests/suites/133-dr01-workspace-state-endpoint.test.ts` | **新增** | 442 行 / 8 项 | — | `6c265d57b0cc0d6dba1f0830cff2e603bbb19de46ab683a65d8d7923f89028bd` |
| `docs/evidence/ui-f03-b4-r4-01-dr01/task3e-1-host-snapshot-report.md` | **新增** | — | — | 本文件 |

**零删除行**（`git diff --numstat` = `50 0`）：既有端点、`/api/health`、`/api/projects`
的响应契约一个字节都没动。

### 2.1 TASK-3E-1-R1 的改动（本轮）

| 文件 | 操作 | 变更量 | 前 SHA-256 | 后 SHA-256 |
|---|---|---|---|---|
| `tests/suites/133-dr01-workspace-state-endpoint.test.ts` | 修改（追加 T7 / T8） | +2 用例（8 → 10） | `6c265d57…9028bd` | 见 §14 补录 |
| `apps/server/src/server.ts` | **未改** | 0 | `73155338…e8074c` | `73155338…e8074c` |
| `apps/server/src/project-runtime.ts` | **未改** | 0 | `3f702512…24ac93d` | `3f702512…24ac93d` |
| 本报告 | 修改（§2.1 / §3.1 / §4.1 / §5 / §6.1 / §7 / §8 / §9 / §10 / §11.2 / §13） | — | `41946dea…a2588` | 见 §14 补录 |

**生产代码零改动**是本轮最硬的一条约束：`git diff --name-status 69d7e72 HEAD` 只出现
测试与文档两个路径。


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
| `workspaceKey` | `workspaceKey()`，`undefined → null` | **只有空项目集合（或摘要计算抛错）才是 `null`**；项目根失效**不是** `null` |
| `projects` | `list()` | 只有 `projectId` / `name` / `status`（`reason` 仅在不 READY 时出现） |

#### `workspaceKey` 何时为 `null`（TASK-3E-1-R1 修正）

依据 `project-runtime.ts:978-995` 的真实实现：

```ts
workspaceKey() {
  if (entries.size === 0) return undefined;   // ← 唯一正常的 null 来源
  try {
    for (const entry of entries.values()) refreshEntry(entry);
    const lines = [...entries.values()].map((entry) =>
      entry.handle
        ? `multi\0${entry.projectId}\0${entry.handle.canonicalRoot}\0${entry.handle.rootToken}`
        : `multi\0${entry.projectId}\0unavailable`);   // ← 根失效走这条
    return createHash('sha256').update(lines.sort().join('\n')).digest('hex');
  } catch {
    return undefined;                            // ← 摘要算不出来才降级
  }
}
```

因此有三种完全不同的处境，**不能混为一谈**：

| 处境 | `projects` | `workspaceKey` | 含义 |
|---|---|---|---|
| 空工作区 | `[]` | `null` | 没有任何成员，也就没有身份 |
| 非空 + 某个根失效 | 成员**保留**，该条 `UNAVAILABLE` | **有效摘要**（该条以字面量 `unavailable` 参与哈希） | 成员集合仍可信，只是有一个根暂时读不到 |
| 非空 + 根可用性变化 | 成员保留，状态变化 | **摘要必然变化** | 可用性参与身份计算，这是有意的 fail-closed |

**把"根失效"当成"空工作区"是错的**：那会让调用方把仍然存在的项目成员判成"已移除"，
进而丢弃它们的未保存标记——这正是 TASK-3E 要防的那类错误。`T3E1-T8` 专门钉住这一点。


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

### 4.1 原子性的**边界**（TASK-3E-1-R1 补）

这段同步块保证的是：

> **Host 内部的项目事务**（`addProject` / `renameProject` / `removeProject`）
> 不可能落在这四个字段的读取之间 —— 它们的提交点都在 Node 的异步边界之后
> （`await deps.store.commitAdd(...)`），而本处理器在 `list()` 之后到 `sendJson`
> 之前没有任何让出点，事件循环拿不到控制权。

它**不保证**：

- **外部进程修改文件系统**。如果别的进程在两个 `refreshEntry` 之间删掉了某个根目录，
  快照仍可能给出"列表里 READY、摘要却按 `unavailable` 算"的组合 —— 因为这两次复核
  本身是两次 `stat`，中间隔着真实时间。这类不一致只能靠"客户端把 `mutating`/
  根状态变化当作 `unknown`"来兜，不能靠同步块解决。`T3E1-T8` 描述的是这种外部变化
  之后的**稳定结果**（一次请求内两次复核都已看到失效），不是"变化过程中的瞬时值"。
- 多进程 / 多 Host 实例对同一份 `workspace.json` 的并发提交（存储层自己负责锁）。
- `revision` 对根身份变化的覆盖：`downgrade()` / `denyEntry()` **不**递增 `revision`，
  所以"只用 revision 前后夹逼"会漏掉根被替换但项目集合没变的情形。快照同时给了
  `workspaceKey`，调用方应把 **key 变化**也当作失效条件。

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
| **原子性：读取之间不让出执行权** | 在 `list()` 返回后安排一次真实提交，本次响应仍是"旧列表 + 旧摘要 + 旧 revision" | `T3E1-T7`（R1 新增） |
| **非空 + 根目录失效** | 200 / 2 个项目 / project-a `UNAVAILABLE` / project-b `READY` / 摘要仍为 64 位且**不为 null**、且相对失效前已变化 / 无泄漏 | `T3E1-T8`（R1 新增） |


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

### 6.1 R1 新增用例的红态来源（不伪造"先红后绿"）

`T3E1-T7` / `T3E1-T8` 描述的是**当前实现已有的正确行为**，因此在未修改的生产代码上
本来就是绿的 —— 它们是**判别性守卫**，不是"先红后绿"的功能开发。它们的红态由变异产生：

| 用例 | 绿 | 红态由谁产生 | 实测 |
|---|---|---|---|
| `T3E1-T7` 原子性 | 通过 | M5（在 `list()` 与 `workspaceKey()` 之间 `await setImmediate`） | **M5 → T7 红**（唯一被咬住的用例） |
| `T3E1-T8` 根失效 | 通过 | M1（`workspaceKey` 固定 `null`） | **M1 → T8 红** |

没有把「在 3E-1 之前的无端点实现上 404」当作 T7/T8 的红测证据：那只能证明端点不存在，
证明不了这两条纪律。

## 7. 变异结果

脚本：`run_3e1_mutations.py`；每个探针前用**原始字节**还原 `server.ts`，跑完立即还原并按
SHA-256 校验（`restored=True`，收尾 `final sha … match=True`）。

### 7.1 TASK-3E-1 首次结果（历史，保留）

| 探针 | 变异 | 结果 |
|---|---|---|
| M1 | `workspaceKey: null` 固定返回 | BITTEN |
| M2 | `mutating: false` 硬编码 | BITTEN |
| M3 | runtime 缺失时回退 `registry` 拼快照 | BITTEN |
| M4 | 去掉 `revision` 字段 | BITTEN |
| M5 | `list()` 与 `workspaceKey()` 之间插入 `await setImmediate` | **SURVIVED**（当时 8 项套件无法确定性触发） |

### 7.2 TASK-3E-1-R1 复测（本轮真实执行，10 项套件）

| 探针 | 变异 | 结果 | 咬住 |
|---|---|---|---|
| M1 | `workspaceKey: null` 固定返回 | **BITTEN** | T1、T4、T7、**T8** |
| M2 | `mutating: false` 硬编码 | **BITTEN** | T4 |
| M3 | runtime 缺失时回退 `registry` 拼快照 | **BITTEN** | T3b |
| M4 | 去掉 `revision` 字段 | **BITTEN** | T1、T2、T4、T7 |
| M5 | `list()` 与 `workspaceKey()` 之间插入 `await setImmediate` | **BITTEN**（原为 SURVIVED） | **T7（仅此一条）** |

M5 的判别非常干净：只咬 `T3E1-T7`，其余 9 项仍绿 —— 说明它精确命中了"两次读取之间
让出执行权"这一条语义，而不是靠副作用连带打红。恢复后 `server.ts` SHA-256 回到
`73155338b430c6822478a3eb4b015d4e65f4b8d19924dd17ee606efd99e8074c`（与基线一致，
**生产代码零改动**）。

### 7.3 M5 是怎么被确定性咬住的（T3E1-T7 的手法）

不新增生产钩子、不模拟 `workspaceKey` / 项目列表、不做概率性并发爆破：

1. 先取一次基准快照（未包装），记下 `projects` / `workspaceKey` / `revision`；
2. 保存 `runtime.list` 的原始方法，把它替换成一个包装函数（**包装的是真实 Runtime 实例**，
   端点读的就是它）；
3. 包装函数先调用原始 `list()` 拿到列表，然后在**返回之前**安排一次 `setImmediate`，
   回调里执行真实的 `runtime.addProject({ name: '项目 C', rootDir: … })`；
4. 发起真实 HTTP `GET /api/workspace/state`；
5. `await` 那个 `addProject`，确认提交真的完成了；
6. 断言本次响应仍然是"旧列表 + 旧摘要 + 旧 revision"——正确实现在同一次任务里紧接着读
   `workspaceKey()`，提交只能在这份响应之后生效；
7. 对照：再请求一次，断言列表 +1、摘要变化、`revision + 1`（证明上面的相等不是因为
   端点压根不更新）；
8. `finally` 恢复 `runtime.list`，并再请求一次确认端点回到未包装状态。

变异 M5 把第 6 步打破：处理器在 `list()` 之后 `await setImmediate`，而提交用的 immediate
是**先**排进去的，于是它在两次读取之间完成 → 响应变成"旧列表 + 新摘要" → T7 变红。


### 7.4 M5 曾在 3E-1 存活的原因（历史记录，保留）

3E-1 当时的判断与结论，原样保留以便复审对照：

- 变异后语义确实变坏：让出执行权期间可能落进一次提交，快照会拿到"旧列表 + 新摘要"
  这种撕裂组合。
- 当时**无法确定性触发**：要让提交正好落在"`list()` 已返回、`workspaceKey()` 尚未调用"
  的窗口里，需要在那个时刻驱动一次提交。当时只想到"在生产处理器里加让出前/让出后回调"
  这一条路，而任务书禁止为测试增加生产钩子，因此判定为**覆盖缺口**，并如实记为 SURVIVED。
- 当时也明确拒绝了"并发爆破 + 概率断言"（会得到一个时灵时不灵的测试）。

**R1 的更正**：缺口来自测试手法，不是不可解。包装**运行时实例**的 `list()` 就能在
"列表已取到、尚未返回给处理器"这一刻安排提交（§7.3），完全不需要生产钩子。上面的
"建议增加 `stateSnapshotBarrier` 钩子"因此**不再需要**，也不再作为遗留项列出。

## 8. 数据泄漏检查（T3E1-T5 / T3E1-T8）

对 `res.raw`（原始字符串）逐个断言：

- 不含字段名 `rootDir` / `canonicalRoot` / `rootToken` / `grantSource` / `createdByOp`；
- 不含临时根目录的真实路径、不含工作区基路径；
- 不含任何 `X:\` / `X:/` 形态的盘符路径（`/[A-Za-z]:[\\/]/` 不匹配）；
- 不含内部诊断字段 `activeDiskOps` 与生命周期字面量 `ACTIVE`；
- 每个项目条目的键只能是 `projectId` / `name` / `status`（`reason` 除外）。

`T3E1-T8` 在**根已失效**的状态下重跑同一组断言（此时最容易顺手把失效路径或
`ROOT_TOKEN_CHANGED` 之类的内部原因连路径一起带出来）：仍然全部通过，`reason` 只出现
枚举码（如 `MISSING`），不带任何路径。

## 9. 门禁（本轮实际执行）

### 9.1 TASK-3E-1 首次（历史）

| 检查 | 结果 |
|---|---|
| Suite 133 | 8 tests / 8 pass / 0 fail |
| `npm run test:p0` | 2161 tests / 2158 pass / 0 fail / 2 skip / 1 todo |
| typecheck / typecheck:apps / build:shell / diff-check | 全部通过 |

### 9.2 TASK-3E-1-R1（本轮，10 项套件）

| 检查 | 结果 |
|---|---|
| Suite 133 | **10 tests / 10 pass / 0 fail / 0 skip / 0 todo** |
| Suite 133 连续 5 次复跑 | 5 × (10 / 10 / 0)，无抖动 |
| M5 变异探针 | **BITTEN**（只咬 T7），恢复后 SHA 与基线一致 |
| M1–M4 变异探针 | 全部 BITTEN（M1 额外咬住新的 T8） |
| `npm run test:p0`（`node tests/run-all.ts`，退出码 0） | **2163 tests / 2160 pass / 0 fail / 2 skipped / 1 todo** |
| `npm run typecheck` | 通过 |
| `npm run typecheck:apps` | 通过（shell + server） |
| `npm run build:shell` | 通过 |
| `git diff --check` | 通过 |

`2163 = 2161 + 2`（新增 T7 / T8），无新增 skip / todo。

### 9.3 历史异常记录（保留，未删除）

全量门禁在 3E-1 阶段的**第一次**运行曾报告 `fail 1`（`pass 2157`），但那条命令的输出被
`tail -9` 截断，没有记录到具体用例名；随后连续 5 次完整运行均为 `2161 / 2158 pass / 0 fail`。
既不能归因于那次改动（只在 `server.ts` 新增一个只读路由，零删除行），也不能证明是既有抖动——
**原样保留为一次未解释的失败**。本轮 R1 的 6 次全量运行（1 次门禁 + 5 次复核）均为
`2163 / 2160 pass / 0 fail`，没有再出现。

## 10. 未解决风险

| 级别 | 项 | 说明 |
|---|---|---|
| ~~P1~~ → 已闭合 | ~~快照的原子性没有测试钉住~~ | **R1 已闭合**：`T3E1-T7` 用"包装运行时 `list()` + 真实提交"确定性钉住，M5 由 SURVIVED 变 BITTEN（§7.2 / §7.3）。 |
| P1 | 原子性只覆盖 **Host 内部事务** | 外部进程在两次 `refreshEntry` 之间改文件系统，仍可能让"列表状态"与"摘要"短暂不一致（§4.1）。这是同步块**结构上**无法覆盖的，只能由客户端把 `mutating` / key 变化判成 `unknown` 来兜。 |
| P1 | `revision` 不覆盖根身份变化 | `downgrade()` / `denyEntry()` 不递增 `revision`（TASK-3E 设计文档 §5 已记录）。客户端若只用 `revision` 做前后夹逼，会漏掉"根被替换但项目集合没变"。快照里同时给了 `workspaceKey`，3E-2/3E-3 应**两者都用**（key 变化即失效）。 |
| P2 | `mutating` 是全局标志，不区分是哪个项目在变更 | 客户端只能整体判 `unknown`。更细的粒度需要 Host 暴露 per-project 事务，不在本任务范围。 |
| P2 | 空工作区的 `workspaceKey` 为 `null`；根失效时**不是** `null` | 两者必须分开判：`null` → unknown（不得当成可信空集，HF1 的教训）；根失效 → key 有效但状态已变，应据 `status` / key 变化判失效。 |
| P2 | 未接入客户端 | 本任务只交付 Host 端点；`client-api.ts` 仍是基线版本，`/api/workspace/state` 目前没有调用方。 |

## 11. Git

### 11.1 TASK-3E-1（端点交付，历史）

| 项 | 值 |
|---|---|
| 分支 | `wip/ui-f03-b4-04-01-dr01-task3e-1-host-workspace-snapshot` |
| 实施提交 | `7b91814118ef8196ff615317cbcf4d5f60dfd4ad` |
| 证据提交 | `69d7e72e1d1c78587aaa97a7765b8507828ed507` |
| 工作区 | 干净 |
| `main` | `79b99e5`，未改 |
| 其他分支 | TASK-3D-R1（`5dbf4c5`）、TASK-3E 设计（`34998b9`）、HF1（`cde7a5c`）、HF1-R1（`fde0239`）均未动 |
| 合并 | 无 |

### 11.2 TASK-3E-1-R1（本轮，只改测试与本报告）

| 项 | 值 |
|---|---|
| 基线 / 父提交 | `69d7e72e1d1c78587aaa97a7765b8507828ed507` |
| 新分支 | `wip/ui-f03-b4-04-01-dr01-task3e-1-r1-review-closure` |
| 改动 | `tests/suites/133-…`（+2 用例）、本报告；**生产代码零改动** |
| 生产文件 SHA | 前后均为 `73155338b430c6822478a3eb4b015d4e65f4b8d19924dd17ee606efd99e8074c`（`server.ts`）、`3f7025122d016c29d06f723f82d6a5978b249ace5e2543f89d7d1bb1624ac93d`（`project-runtime.ts`） |
| `main` | `79b99e5`，未改 |
| 原 3E-1 分支 | 仍为 `69d7e72`，未改（未 amend / 未 rebase） |
| 合并 | 无 |

## 12. 提交链

| 用途 | 提交 |
|---|---|
| 3E-1 实施（端点 + Suite 133） | `7b91814118ef8196ff615317cbcf4d5f60dfd4ad` |
| 3E-1 证据 | `69d7e72e1d1c78587aaa97a7765b8507828ed507` |
| R1 测试（T7 / T8） | 见 §14 |
| R1 证据（本报告修订） | 见 §14 |

## 13. TASK-3E-1-R1 做了什么

| 复审项 | 处置 |
|---|---|
| **DR01** M5 变异存活 | 新增 `T3E1-T7`：包装真实 `runtime.list()`，在返回前安排一次真实 `addProject`；正确实现下响应仍是"旧列表 + 旧摘要 + 旧 revision"。**M5 由 SURVIVED 变 BITTEN，且只咬 T7**。未加任何生产钩子。 |
| **DR02** 根失效缺测试 | 新增 `T3E1-T8`：删掉 project-a 的根后请求快照 → 200 / 成员保留 2 项 / a 为 `UNAVAILABLE` / b 为 `READY` / 摘要仍是 64 位且**不为 null**、相对失效前已变化 / 无路径与令牌泄漏。 |
| **DR03** 报告描述不准 | 修正 §3.1（原写"根不可读时不伪造"，错）：新增"三种处境"对照表，明确 **只有空项目集合（或摘要计算抛错）才是 `null`**；补 §4.1 原子性边界（Host 内部事务 vs 外部文件系统变更）；行为矩阵加两行；变异与门禁数字更新为本轮真实值；原 `SURVIVED` 记录与那次未解释的 `fail 1` **原样保留**，只标注"R1 已闭合 / 未再出现"。 |

生产代码零改动，`git diff --name-only` 只有测试与本报告两个文件。

## 14. R1 提交与文件 SHA

| 项 | 值 |
|---|---|
| R1 测试提交 | `b9558cc70cc7314fd2742d545cddc68f67b03cfd`（`test(ui-f03-b4-dr01): pin snapshot atomicity and root-failure identity`） |
| R1 证据提交 | 本文件所在提交（`docs(ui-f03-b4-dr01): add task3e-1-r1 closure evidence`） |
| Suite 133 后 SHA-256 | `f126d673e994ba2a5230d84b3fce38b8addb73bf2750fcd7c9fae00312336ac0`（565 行，8 → 10 项） |
| 本报告 SHA-256 | 由复审方用 `sha256sum` 直接核验（本文件在证据提交之后不再修改；提交前为 `b7772ea664f0b8044a7b07e1eed5f4101bcf8c471fc7064b1b4893f8e9e26420`，440 行） |
| `apps/server/src/server.ts` | 未变：`73155338b430c6822478a3eb4b015d4e65f4b8d19924dd17ee606efd99e8074c` |
| `apps/server/src/project-runtime.ts` | 未变：`3f7025122d016c29d06f723f82d6a5978b249ace5e2543f89d7d1bb1624ac93d` |

> 结束 HEAD 与 `origin/wip/ui-f03-b4-04-01-dr01-task3e-1-r1-review-closure` 一致；
> 工作区干净；`main` 仍 `79b99e5`；原 3E-1 分支仍 `69d7e72`。

---

## 15. TASK-3E-1-R2 · 注释同步（契约文字修正）

> 类型：文档准确性修复 / 注释修订（P2）。目标是**为 TASK-3E-2 客户端接入消除错误的
> 接口说明**——R1 已经把本报告 §3.1 改对了，但 `server.ts` 里那段注释还是错的，
> 而写客户端的人读的是代码。

### 15.1 基线与分支

| 项 | 值 |
|---|---|
| 仓库 | `xiaoyu00615/weavespace` |
| 指定基线 / 父提交 | `a16e6f39003ce219975591f6487aed67521aa6f6`（本地与 `origin/…-task3e-1-r1-review-closure` 一致） |
| 基线分支 | `wip/ui-f03-b4-04-01-dr01-task3e-1-r1-review-closure` |
| 新分支 | `wip/ui-f03-b4-04-01-dr01-task3e-1-r2-comment-contract-sync`（创建前本地 `rev-parse --verify` 与远端 `ls-remote` 均确认不存在） |
| 创建方式 | 从指定 SHA 直接 `git switch -c`；未 amend、未 rebase |
| 起始工作区 | 干净（`git status --porcelain` 无输出） |
| `main` | `79b99e53ed218e06ece85c49af70d4cd2385ac3a`（`main == origin/main`），未改 |
| R1 原分支 | 仍停 `a16e6f3`，未动 |

### 15.2 原注释的问题

修订前 `apps/server/src/server.ts:2090` 写的是：

```
* - `workspaceKey` 缺失（空项目集合 / 根不可读）时为 `null`，**不伪造摘要**；
```

三处错：

| # | 问题 | 后果 |
|---|---|---|
| 1 | "**根不可读** … 为 `null`" 与实现相反：根失效的成员仍然在 `entries` 里，摘要照常算 | 3E-2 的调用方会把"某个根暂时读不到"当成"没有身份／空工作区"，进而把仍然存在的成员判成"已移除"，丢掉它们的未保存标记 |
| 2 | "**不伪造摘要**"读起来像"这种情况干脆不算摘要" | 实际上摘要**是**算出来的，只是对没有 `handle` 的条目用字面量 `unavailable` 参与哈希——这是**有意的 fail-closed 身份**，不是"伪造"，也不是"跳过" |
| 3 | 完全没有提**第三种处境**（刷新 / 摘要计算抛异常） | 这一条同样是 `null`，但它是异常路径而非稳定状态；混在"空工作区"里会让客户端把一次瞬时异常当成"可信空集" |

另外，注释只有"同一个同步执行块 ⇒ 四个字段必然同源"这一句，**没有写边界**，
容易被读成"这份快照免疫任何并发变化"。§4.1 已经把边界论证清楚了，但代码里看不到。

### 15.3 修订后的契约

`workspaceKey` 的三种 `null` / 非 `null` 处境，**必须分开判**：

| 处境 | 触发条件 | `entries.size` | `workspaceKey()` | HTTP 字段 |
|---|---|---|---|---|
| **空工作区** | 没有任何注册项目 | `0` | `undefined`（`if (entries.size === 0) return undefined`） | `null` |
| **非空 + 某个根失效** | 至少一个成员；`refreshEntry` 判定根不可读并 `downgrade()` | `> 0` | **64 位有效摘要**（该条以 `multi\0projectId\0unavailable` 参与哈希） | **字符串，不是 `null`** |
| **刷新 / 摘要计算异常** | `refreshEntry` 或 `createHash` 抛错 | 任意 | `undefined`（外层 `try/catch` 兜住） | `null` |

一句话：**`null` 只表示"Host 拿不出身份"，与"根不可读"没有因果关系。**

### 15.4 对照 `project-runtime.ts` 的真实实现

`apps/server/src/project-runtime.ts:978-994`（本轮**未改动**，行号与本轮基线一致）：

```ts
workspaceKey() {
  if (entries.size === 0) return undefined;          // ← 处境 ①：空工作区
  try {
    for (const entry of entries.values()) refreshEntry(entry);
    const lines = [...entries.values()].map((entry) =>
      entry.handle
        ? `multi\u0000${entry.projectId}\u0000${entry.handle.canonicalRoot}\u0000${entry.handle.rootToken}`
        : `multi\u0000${entry.projectId}\u0000unavailable`,   // ← 处境 ②：根失效
    );
    return createHash('sha256').update(lines.sort().join('\n')).digest('hex');
  } catch {
    return undefined;                                // ← 处境 ③：算不出来
  }
}
```

配套证据（同文件，均未改动）：

- `refreshEntry()`（`:509-524`）在 `inspection.status !== 'READY'` 时调 `downgrade()`；
- `downgrade()`（`:533-538`）把 `entry.state` 置 `UNAVAILABLE`、`entry.handle = undefined`，
  但**不** `entries.delete()` —— 所以成员留在集合里，落到 `:988` 的 `unavailable` 分支；
- 启动装载（`:629-644`）在 `diskTrusted === false` 时也可能产出无 `handle` 的条目，
  同样走 `unavailable` 分支；
- 只有 `removeProject`（`:1135` / `:1143`）才真正 `entries.delete()`。

`server.ts` 侧的唯一映射仍然是一行 `workspaceKey: workspaceKey ?? null`（未改）。

### 15.5 修改范围

| 文件 | 改动 |
|---|---|
| `apps/server/src/server.ts` | **仅**该路由的 JSDoc 块注释：契约条目重写（三种处境）+ 新增"原子性的边界"段落 |
| 本报告 | 头部加 R2 说明；追加本 §15 |

未修改（逐项核验）：`project-runtime.ts`、该路由的执行代码、`workspaceKey()` 实现、
`tests/suites/133-…`（含 `T3E1-T7` / `T3E1-T8`）、`client-api.ts`、Provider、
Workspace V1 持久化、`unsaved-marks*` 任何模块。

**可执行代码逐字节未变的证据**（不是"看起来只是注释"）：

以注释块起点 `    /**\n     * 原子工作区快照（TASK-3E-1，只读）。` 与路由行
`if (method === 'GET' && pathname === '/api/workspace/state') {` 为切分点，
把文件拆成 `head` / `comment` / `tail` 三段：

| 段 | 结论 |
|---|---|
| `head`（1…注释前） | 基线版与当前版**逐字节相同**（`sha256 = ddbb303f8d6d7190ef305bc0cc90f554e474476bf46e2734f47cb4b54dcb1d1e`） |
| `tail`（` */` 之后到文件末尾，含整个路由体） | **逐字节相同**（`sha256 = 9d8555a3c5f1357e3593f7ee568c1414654bcffd6e4b7886b4fe06c73e7a7889`） |
| `comment` | 唯一变化：21 行 / 1456 B → 42 行 / 3399 B |

方法的自校验：把基线的 `head + comment + '     */\n' + tail` 重新拼起来，
哈希正好等于基线文件自身的 `73155338…e8074c` —— 说明切分没有漏掉或吞掉任何字节。
因此"只改了注释"是**可验证的字节事实**，不是人工目测。

`git diff --numstat` = `22 1`（+22 / −1，全部落在注释块内）。

### 15.6 文件 SHA-256

| 文件 | 修改前 | 修改后 |
|---|---|---|
| `apps/server/src/server.ts` | `73155338b430c6822478a3eb4b015d4e65f4b8d19924dd17ee606efd99e8074c` | `71c8d6d74950ed3c6df4f2994e799911b92eb6007398e6fb9dfc3a8d016aa96b` |
| `apps/server/src/project-runtime.ts` | `3f7025122d016c29d06f723f82d6a5978b249ace5e2543f89d7d1bb1624ac93d` | 同左（**未变**） |
| `tests/suites/133-dr01-workspace-state-endpoint.test.ts` | `f126d673e994ba2a5230d84b3fce38b8addb73bf2750fcd7c9fae00312336ac0` | 同左（**未变**，`T7` / `T8` 原样） |
| 本报告 | `1c632df098e2aaf7142b6389f8f9bcb9a89c071c6103ed88644eb6cfaf6a50f8` | 提交后由 `git show HEAD:…` 复核（本文件在提交后不再改动） |

### 15.7 Git

| 项 | 值 |
|---|---|
| 分支 | `wip/ui-f03-b4-04-01-dr01-task3e-1-r2-comment-contract-sync` |
| 提交数 | 1（注释 + 本报告同一个提交） |
| 提交信息 | `docs(ui-f03-b4-dr01): sync workspace-state contract comment` |
| 合并 | 无；未合并 `main`，未动 R1 / 3E-1 分支 |

### 15.8 门禁（本轮实际执行）

| 检查 | 结果 |
|---|---|
| Suite 133 | **10 tests / 10 pass / 0 fail / 0 skip / 0 todo** |
| `npm run test:p0` | **2163 tests / 2160 pass / 0 fail / 2 skipped / 1 todo**（与 R1 完全一致：注释不影响行为，数字不该变） |
| `npm run typecheck` | 通过 |
| `npm run typecheck:apps` | 通过（shell + server） |
| `npm run build:shell` | 通过 |
| `git diff --check` | 通过 |
| `git diff --name-only` | 只有 `apps/server/src/server.ts` 与本报告 |

**未重跑变异探针**：本轮不改变任何执行路径，M1–M5 的判别力与 R1 记录（§7.2）一致，
为注释重做变异只会产出与上一轮相同的结论。T7 / T8 的字节未动，可对照 §14 的 SHA 自行确认。
