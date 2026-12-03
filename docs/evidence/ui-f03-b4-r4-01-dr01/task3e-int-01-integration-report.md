# TASK-3E-INT-01 · HF1 与 Verified Projects 工程线集成报告

> **一句话结论**：两条已验收工程线已在同一份 `client-api.ts` 里共存——HF1 的
> fail-closed 项目列表与 3E-2-R1 的原子快照**各自独立**收场，谁也没有被对方的文件
> 覆盖，`request()` 的 DR01 语义原样保留；Suite 134 里三条描述**已废止旧契约**的断言
> 按任务书 §5.3 定向改写（逐项见 §5），其余快照断言一条未改。
>
> **本轮只建立统一基线**：没有接 Provider，`verified-projects` 状态机仍未被任何
> 生产代码调用，DR01 整体**未**修复。

---

## 1. 基线与共同祖先

| 项 | 值 |
|---|---|
| 主实施基线（父提交） | `14f5c7b4bd82365132fb33206363e84665add932` |
| 来源分支 | `wip/ui-f03-b4-04-01-dr01-task3e-3-r1-review-closure`（远端同 SHA） |
| HF1 修复来源 | `fde02398907cd8d6f08fb39cc20fbdf4d775cc99` |
| HF1 来源分支 | `wip/ui-f03-b4-04-01-dr01-task3e-6-list-fail-closed-r1`（远端同 SHA） |
| 共同祖先 | `5dbf4c56280fe3428d6ce16e2a67f1c596461fb2`（`git merge-base` 实测一致） |
| 新分支 | `wip/ui-f03-b4-04-01-dr01-task3e-int-01-hf1-integration`（本地 `rev-parse --verify` 退出码 1、远端 `ls-remote` 空） |
| 创建方式 | 从 `14f5c7b4` 直接 `git switch -c`；未 amend / rebase / merge / Worktree |
| 起始工作区 | 干净（`git status --porcelain` 0 行） |
| `main` | `79b99e53ed218e06ece85c49af70d4cd2385ac3a` == `origin/main`，未改 |

### 1.1 HF1 工程线的四个提交（`5dbf4c56..fde02398`）

| 提交 | 类型 | 内容 |
|---|---|---|
| `9d143527138cd4487e494641ff1de00cf913e92d` | fix | `listProjects()` fail-closed + Suite 132（23 项）+ Suite 29 UI-01b 契约调整 |
| `cde7a5ca2a5a83b0ba5b32aaf233541c28c550b8` | docs | `task3e-6-list-fail-closed-report.md`（238 行） |
| `0749b5ddffc3a71dabfbd904c7abc4d52dcd9cf1` | fix | 非对象 envelope 拒绝（`isEnvelopeObject` / `errorCodeOf` / `parseProjectList(body: unknown)`）+ 2 项用例（21 → 23） |
| `fde02398907cd8d6f08fb39cc20fbdf4d775cc99` | docs | `task3e-6-hf1-r1-report.md`（209 行） |

两条线自共同祖先起的改动规模：

```
HF1   : 5 files changed, 1269 insertions(+),   5 deletions(-)   (client-api +122 / -4)
3E 线 : 9 files changed, 5030 insertions(+),   4 deletions(-)   (client-api +264 / -4)
```

---

## 2. 集成冲突清单

**判据不是"git 有没有文本冲突"**，而是**语义**是否存在重叠。实测
`git merge-tree --write-tree 14f5c7b4 fde02398` 退出码 1、报 1 处 `CONFLICT`
（`apps/shell/src/client/client-api.ts` 三段 blob），即机械合并**确实会**在这一个
文件上打架；但那只是相邻插入点造成的，真正需要判断的是下面四张表。

### 2.1 文件层面

| 文件 | HF1 侧 | 3E 侧 | 文本冲突 | 处置 |
|---|---|---|---|---|
| `apps/shell/src/client/client-api.ts` | 接口注释、新增 fail-closed 块、`listProjects()` 体 | 快照类型/异常、`request()` 改造、快照解析器、两个方法 | **无重叠区间** | 定向移植（§3） |
| `tests/suites/29-…` | UI-01b 断言改写 | 未触及 | 无 | 原样移植 |
| `tests/suites/134-…` | 未触及 | 新套件（30 项） | **无文本冲突，但有语义冲突** | 定向改写 3 项（§5） |
| `tests/suites/132-…` | 新增（23 项） | 不存在 | 无（`132` 编号在 3E 线未使用） | 原样移植 |
| `docs/…/task3e-6-*.md` | 新增两份 | 不存在 | 无 | 原样移植 |
| `server.ts` / `project-runtime.ts` / `verified-projects.ts` / Suite 133/135 | 未触及 | 已交付 | 无 | **冻结，不进 diff** |

### 2.2 函数与类型层面

| 冲突点 | 事实 | 是否冲突 | 处置 |
|---|---|---|---|
| `request()` | HF1 依赖 `body`；3E-2-R1 依赖 `raw` + `jsonOk`。两者是**同一对象的两种视图**，HF1 只看 `body`，快照只看 `raw` | **不冲突**（正交） | 保留 3E-2-R1 的 `body = raw as ApiEnvelope` + 两个旁路字段 |
| `ProjectListError` vs `WorkspaceSnapshotError` | 两个**互不继承**的类，字段集也不同（`errorCode` vs `reason`） | **潜在冲突**：调用方若只 catch 其中一个，另一个会穿透 | 文档化（§11 风险 2）；本轮不合并成公共基类（会改变已验收契约） |
| `isProjectSummary()`（HF1） vs `parseProjectSummary()`（3E-2） | 两套 `ProjectSummary` 校验器，**严格度不同**：<br>HF1 允许 `name === ''`、不查 `projectId` 重复、坏条目直接抛 `ProjectListError`；<br>3E-2 要求 `name !== ''`、拒绝重复 `projectId`、抛 `WorkspaceSnapshotError('project-entry')` | **已知差异，非缺陷** | 按 §4.4 不统一；差异与"列表不得当作成员证据"写进 `listProjects()` 契约注释 |
| `PROJECT_STATUSES`（HF1） vs 内联 `status !== 'READY' && status !== 'UNAVAILABLE'`（3E-2） | 语义等价、实现重复 | 冗余，不冲突 | 不合并（避免改动已验收的快照解析器字节） |
| `WorkspaceIdentity` 注释 | 3E-2-R1 已修正为"空工作区 / 计算异常 / 旧版 Host"三种 null 来源；HF1 未触及 | 无 | 保留 |
| `listProjects()` 的接口 JSDoc | HF1 写的是"调用方会把列表登记成可信身份"（旧链路）；3E-2 之后可信证据应来自快照 | **语义过时** | 按 §4.5 重写（§4.2） |

### 2.3 测试契约层面（唯一的真冲突）

| 用例 | 描述的契约 | 与 HF1 的关系 | 处置 |
|---|---|---|---|
| Suite 134 `T3E2-T22` | `listProjects()` 在 404 时返回 `[]` | **正面冲突**：HF1 明令 404 必须抛错 | 按 §5.3 改写 |
| Suite 134 `T3E2-R1-01` | 200 + JSON `null` → 抛原生 `TypeError` | **部分冲突**：拒绝是对的，但异常类型已由 HF1 接管 | 改写为 `ProjectListError(200, null)` |
| Suite 134 `T3E2-R1-03` | 数组 / 标量 / 非 JSON / 坏字段 → `[]` | **正面冲突** | 拆成"接受 / 拒绝"两张表 |
| Suite 29 `UI-01b` | Legacy 404 → `[]` | **正面冲突**（HF1 已改） | 原样采用 HF1 的改写 |
| Suite 132 `T3E6-B3/B4` | 用**旧** `VerifiedProjects` 形状（`{workspaceKey, ids}`）直接喂 `aliveForWrite` | 不冲突，但**易被误读** | 保留原断言，在 §5.3 明确标注为"历史链路回归测试" |

### 2.4 已冻结功能可能受影响的位置（逐点核对，均无需改动）

| 位置 | 风险 | 核对结果 |
|---|---|---|
| `workspace-load.ts:232-239` | 列表抛错会不会让加载链崩？ | 已有 `try/catch` → `dispatch(NOTICE)` + `return null`，**无需改动** |
| `DocumentActionsContext.tsx:782,1013` | 把 `listProjects` 当端口传给 add/remove/resync | 三条链路都自行收敛失败（Suite 132 C1–C3 覆盖） |
| `add-project.ts:212,403` / `remove-project.ts:175` | 列表抛错时的语义 | 分别收敛为 `registered-unsynced` / `unknown`（C2 / C3） |
| Provider 的 `verifiedProjects` 登记（旧链路） | 是否被新状态机替换？ | **没有**。本轮不接线，旧链路照旧 |
| Suite 133 / 135 | 是否被 `client-api` 改动波及？ | 不引用 `listProjects`；字节未动，83/83 与 10/10 全绿 |

---

## 3. 定向移植清单

| 来源 | 目标 | 方式 | 结果 |
|---|---|---|---|
| `fde02398:tests/suites/132-…test.ts` | 同名文件 | `git show > 文件`（按字节） | **逐字节一致**：`8215521523d755749ed9a8399dbe7f325d1d6d5ccb0ff5274266b23242d09d48`（与 `git show \| sha256sum` 相同） |
| `fde02398:tests/suites/29-…` 的 UI-01b | 本地 Suite 29 | 手工移植同一断言 | 仅该用例变化（`+14 / −1`） |
| `9d14352`+`0749b5d` 的 `client-api.ts` 增量 | 本地 `client-api.ts` | 手工移植（区域与 3E 侧不重叠） | 代码块与 `fde02398` **逐字一致**（§4.1 校验） |
| `cde7a5c:docs/…/task3e-6-list-fail-closed-report.md` | 同名文件 | `git show > 文件` | 逐字节一致：`20534b01d2b67ce23bac37afa0dd98bcf4a423ce4c4f5f37fa3034e6ef37a080` |
| `fde0239:docs/…/task3e-6-hf1-r1-report.md` | 同名文件 | `git show > 文件` | 逐字节一致：`bcc50b05901271adf276fd8f4aa81344a3947c5bf032c40f1d715286f289dc5b` |

未采用 `git merge` / `cherry-pick`：两条线的 `client-api.ts` 插入点相邻，
机械合并会把 3E-2 的快照块与 HF1 的列表块搅在一起，无法逐段证明"谁也没覆盖谁"。

---

## 4. 生产代码

### 4.1 移植块与 HF1 原文的比对（唯一差异是 2 行注释）

以 `export class ProjectListError` 为起点、以各自块尾为终点切片，做 `diff`：

```diff
@@ -58,6 +58,8 @@
  * `request()` 解析失败时 body 是 `{}`（对象），所以"502 HTML"与"200 非 JSON"
  * 会落到第 2 / 3 条——两种都该拒绝，不需要分别处理。
+ *
+ * 这里**不做**任何 `[]` 兜底：本函数只有"数组"与"抛错"两种返回。
  */
 function parseProjectList(body: unknown, httpStatus: number): ProjectSummary[] {
```

`listProjects()` 的新函数体与 HF1 逐字节相同：

```ts
async listProjects() {
  const { httpStatus, body } = await request(baseUrl, '/api/projects');
  // fail-closed：失败响应**不得**退化成 `[]`（详见 `ProjectListError` 的说明）
  return parseProjectList(body, httpStatus);
},
```

### 4.2 接口注释（§4.5 要求）

`WeaveSpaceClient.listProjects()` 的 JSDoc 重写后明确五件事：

1. Live 是 fail-closed 的：`200 + APPLIED + 合法数组` 之外一律抛 `ProjectListError`；
2. **网络层**失败仍是原生异常（不包装）；
3. `404` 只说明**这一次**没拿到可用端点响应，**不能**判定 Host 处于 Legacy；
4. Demo 保持 `[]`（没有 Host 就没有"读失败"）；
5. 这份列表**不是**可信成员集合的证据来源，身份 + 成员必须来自 `workspaceSnapshot()`
   并经状态机裁决；且状态机**尚未**接入 Provider。

### 4.3 两套能力同时保留的源码证据（区域哈希）

以 `14f5c7b4` 的 `client-api.ts` 为对照，按语义边界切片比对：

| 区域 | 起止标记 | 与 `14f5c7b4` 一致 | SHA-256（前 16） |
|---|---|---|---|
| `WorkspaceSnapshot` / `WorkspaceSnapshotError` / `WorkspaceSnapshotOutcome` | `export interface WorkspaceSnapshot {` … `export interface WeaveSpaceClient {` | **是** | `a7b363104add359b` |
| `workspaceSnapshot()` 接口声明 | `  workspaceSnapshot(): Promise<…>;` … `旧端点` 注释 | **是** | `0e50ba34a53bc3f4` |
| Live `workspaceSnapshot()` 实现 | `    async workspaceSnapshot() {` … `    async listResources(` | **是** | `3fc8f866c5b398be` |
| `seenOf` / `WORKSPACE_KEY_RE` | `/** 错误详情里描述` … `function parseProjectSummary(` | **是** | `2f9ab229312e76dc` |
| 快照解析器（含重复 id 拒绝、白名单、SHA-256 严格校验） | `function parseProjectSummary(raw` … `export function createLiveClient` | **是** | `d88bb32fa7760704` |
| `request()`（DR01 语义） | `async function request(` … `const TRASH_STATES` | **是** | `f2ae3b6d88f98169` |
| Demo `workspaceSnapshot()` | `export function createDemoClient` … `export function createLiveClient` | **是** | `76cac62cf64c1f9b` |

`request()` 的实际字节（DR01 未被回退）：

```ts
raw = await res.json();
body = raw as ApiEnvelope;
jsonOk = true;
```

### 4.4 文件级变更量

| 文件 | 变更 | 前后 SHA-256 |
|---|---|---|
| `apps/shell/src/client/client-api.ts` | `+128 / −4` | `cc0a11d3…f17466ad` → `f3512618c50cccc41ba48e735e1918190547e9d8a31ca2b534ff57e2a4170f45` |
| `tests/suites/29-s11a-g2-client-workflows.test.ts` | `+14 / −1` | `189093075f39…` → `e8ff636518a412cfd95f369f572a63bf9ccffbd689349965f8336311036375ca` |
| `tests/suites/132-…test.ts` | 新增 688 行 / 23 项 | — → `8215521523d7…278d09d48` |
| `tests/suites/134-…test.ts` | `+256 / −14`（30 → 39 项） | `71f0216fcd5c…` → `908997849f2c6bd403564349f3e1df069cd2a61d16c7795ef657c2883e0cda74` |

`−4` 全部是被替换掉的旧行（1 行接口注释 + `listProjects()` 里 3 行）。

---

## 5. Suite 134：旧契约 ↔ 新契约逐项对照

**没有删除任何用例**（30 → 39），三条旧断言按 §5.3 定向改写，其余 27 条一字未动。

### 5.1 授权变更的三项

| 用例 | 旧断言（3E-2-R1 交付） | 新断言（本轮） | 变更理由 |
|---|---|---|---|
| `T3E2-T22` | `assert.deepEqual(await client.listProjects(), [])`（404 → `[]`） | `expectProjectListError(client.listProjects(), 404, 'ERR_COMMAND_UNSUPPORTED')`；`workspaceIdentity()` 的断言与调用序列 `['/api/projects','/api/health']` 原样保留 | HF1 明确废止"404 = 空工作区"；错误码能区分"端点不存在"与其他失败 |
| `T3E2-R1-01` | `assert.rejects(…, TypeError)` | `expectProjectListError(…, 200, null)` | 拒绝责任从"读 `null.projects` 崩"变成"根对象守卫抛 ProjectListError"。DR01 本身仍被钉住（见 5.3） |
| `T3E2-R1-03` | 对象 → 数组；数组/字符串/数字/非 JSON/坏字段 → `[]` | **接受表**：正常对象、合法空列表、白名单（未知字段不透传）；**拒绝表**：JSON 数组 / 字符串标量 / 数字标量 / 非 JSON / `projects` 类型错 / `projects` 缺失 / 坏条目 / 非 APPLIED 共 8 类，全部 `ProjectListError(200, null)` | 旧断言的"半成功"正是缺陷本身；§5.3 要求"合法仍成功、非法统一拒绝" |

### 5.2 明确未削弱的用例

| 用例 | 断言 |
|---|---|
| `T3E2-R1-02` | 200 + JSON `null` 的快照 → `body-shape`（**一字未改**） |
| `T3E2-R1-04` | `workspaceIdentity()` 在 JSON `null` 下抛 `TypeError`、非 JSON 下判 `health not applied`（**一字未改**） |
| `T3E2-R1-05/06/07` | 三种畸形 `revision` → `revision` 分类（**一字未改**） |
| `T3E2-T01`–`T21`、`T23` | 快照字段保留、严格校验、Demo 零请求、`T21` 只打 `/api/workspace/state`（**一字未改**） |
| `T3E2-T19/T20` | Demo `UNSUPPORTED/demo`、不伪造字段（**一字未改**） |

### 5.3 一个必须点明的误读风险

Suite 132 的 `T3E6-B3` / `T3E6-B4` 用**旧**形状
`verified: { workspaceKey, ids }` 直接喂 `aliveForWrite()`：

- `B4` 构造 `{ ids: [] }` 证明"若把失败登记成可信空集，两条项目级标记会被 drop"——
  它证明的是**旧链路的危险性**；
- 它**不**证明 `verified-projects` 状态机已接入 Provider。状态机的正式出口
  `verifiedForWrite()` 至今**没有任何生产调用方**。这两条用例应读作"历史链路回归
  测试"，不是新状态机接线的证据。

---

## 6. 组合验证（Suite 134 · G 组，9 项）

同一个真实 `createLiveClient`、同一份按路径分派的桩，三条读取路径各自收场：

| 用例 | 输入 | `listProjects()` | `workspaceSnapshot()` | `workspaceIdentity()` |
|---|---|---|---|---|
| `G1` | 200 全合法 | 成功（1 项） | 成功（`key=KEY_A`、`revision=7`） | 成功（`multi` + KEY_A） |
| `G2` | 全 404 | `ProjectListError(404, ERR_COMMAND_UNSUPPORTED)` | `http-status` 404 | `/health 404/` |
| `G3` | 全 502 + HTML | `ProjectListError(502, null)` | `http-status` 502（**不是** `not-json`） | `/health 502/` |
| `G4` | 全 200 + JSON `null` | `ProjectListError(200, null)` | `body-shape` | `TypeError`（DR01 语义未回退） |
| `G5` | 全 200 非 JSON | `ProjectListError(200, null)` | `not-json` | `health not applied` |
| `G6` | 200 + 非法条目 | `ProjectListError(200, null)` | `project-entry` | 成功（health 与条目无关） |
| `G7` | 合法空列表 + `key=KEY_B`、`revision=12` | `[]` | `[]`，且 key/revision 是 Host 原值 | 成功 |
| `G8` | 网络失败（fetch 抛） | 原生 `TypeError`（**不**包装成 `ProjectListError`） | 原生 `TypeError`（**不**包装成 `WorkspaceSnapshotError`） | — |
| `G9` | `workspaceKey: null` + `mutating: true` | `[]` | 原样保留 `null` / `true`，不重试、不改写 | — |

`G1` 还断言调用序列恰为 `['/api/projects', '/api/workspace/state', '/api/health']`——
三条路径互不借用对方的端点。

---

## 7. 红绿

### 7.1 红态一：接口缺失（**不是**行为红测，单独标注）

在 `14f5c7b4` 的 `client-api.ts` 字节上运行引入的测试文件：

```
# Suite 132
# SyntaxError: The requested module '../../apps/shell/src/client/client-api.ts'
#   does not provide an export named 'ProjectListError'
not ok 1 - tests\suites\132-dr01-list-projects-fail-closed.test.ts
# tests 1  # pass 0  # fail 1

# Suite 134（集成版）
# 同样的 SyntaxError
not ok 1 - tests\suites\134-dr01-workspace-snapshot-client.test.ts
# tests 1  # pass 0  # fail 1
```

这只能证明"基线没有 `ProjectListError`"，**不能**冒充逐条行为红测。

### 7.2 红态二：行为红测（临时探针，跑完即删）

用基线 `client-api.ts` 直接调 `listProjects()`（探针只 import 公开方法，不引用
`ProjectListError`，因此不受导入失败干扰）：

| 输入 | 基线实际输出 | 目标 |
|---|---|---|
| 404 | `[]` | 抛 `ProjectListError(404, …)` |
| 500 | `[]` | 抛错 |
| 502 + HTML | `[]` | 抛错 |
| 200 JSON `null` | 抛原生 `TypeError` | 抛 `ProjectListError(200, null)` |
| 200 JSON 数组 | `[]` | 抛错 |
| 200 非 JSON | `[]` | 抛错 |
| 200 缺 `projects` | `[]` | 抛错 |
| 200 坏条目 | `[{projectId:"",name:"x",status:"BROKEN"}]`（**原样透传**） | 抛错 |
| 200 `status=REJECTED` | `[]` | 抛错 |
| 网络失败 | 抛原生 `TypeError` | 保持原生 |

十个输入里，**七个返回 `[]`、一个把坏条目原样透传、两个抛原生 `TypeError`**——
没有一条是"明确拒绝"，这就是 HF1 要修的 fail-open。

### 7.3 绿态（最终字节）

| 套件 | tests | pass | fail | skip | todo |
|---|---|---|---|---|---|
| Suite 29 | 8 | 8 | 0 | 0 | 0 |
| Suite 132 | 23 | 23 | 0 | 0 | 0 |
| Suite 133 | 10 | 10 | 0 | 0 | 0 |
| Suite 134 | 39 | 39 | 0 | 0 | 0 |
| Suite 135 | 83 | 83 | 0 | 0 | 0 |

---

## 8. 变异（M1–M8，全部 BITTEN，无 SURVIVED）

每次只改一处 → 跑目标套件 → 按字节还原 → 核对 SHA-256（`client-api.ts` 回到
`f3512618…`、`verified-projects.ts` 回到 `b9c0284c…`，脚本末尾自检 `final bytes restored: true`）。

| 探针 | 变异 | 目标套件 | 结果 | 咬住的用例 |
|---|---|---|---|---|
| M1 | HF1：`listProjects()` 404 重新 `return []` | 132 | **BITTEN** | `T3E6-A3` |
| M2 | HF1：`projects` 非数组时 `return []` | 132 | **BITTEN** | `T3E6-A7`、`A8` |
| M3 | HF1：移除根对象校验（`isEnvelopeObject`） | 132 | **BITTEN** | `T3E6-A13` |
| M4 | HF1：坏条目静默 `continue` | 132 | **BITTEN** | `T3E6-A9` |
| M5 | Client：`request()` 重新把 JSON `null` 归一成 `{}` | 134 | **BITTEN** | `T3E2-R1-04`、`T3E2-INT-G4` |
| M6 | Client：快照非 200 时伪造空快照 | 134 | **BITTEN** | `T07`、`T08`、`G2`、`G3` |
| M7 | Client：快照 `workspaceKey` 校验放宽为 16–128 位 | 134 | **BITTEN** | `T14` |
| M8 | Verified Projects：观察到失效时只回 `null`、不清证据 | 135 | **BITTEN** | `R1`–`R7` 共 8 项 |

### 8.1 M5 的保护链变了（§7 的预判被实测确认）

HF1 并入后，`200 + JSON null` 在 `listProjects()` 里**先**被根对象守卫拦下
（`ProjectListError`），所以 `R1-01` 在 M5 下**仍然是绿的**——它不再咬住 DR01。
真正咬住的是走 `body` 的两条：`workspaceIdentity()`（`R1-04`）与组合用例 `G4`。
这不是"测试变弱"，而是拒绝责任从"旧方法的崩溃副作用"转移到了"显式守卫"，
DR01 的语义（`request()` 不得归一 `null`）仍有人管。

---

## 9. 全量门禁与失败追踪

### 9.1 结果

| 检查 | 结果 |
|---|---|
| Suite 29 / 132 / 133 / 134 / 135 | 8/8 · 23/23 · 10/10 · 39/39 · 83/83，全 0 fail |
| `npm run test:p0`（6 次） | **5 次 2308 / 2305 pass / 0 fail / 2 skip / 1 todo**；**第 2 次 2308 / 2304 / 1 fail** |
| `npm run typecheck` | 通过（`exit=0`） |
| `npm run typecheck:apps` | 通过（`exit=0`） |
| `npm run build:shell` | 通过（`exit=0`） |
| `git diff --check` | 通过（`exit=0`，无输出） |

数量核对：`2305 = 2273 + 23（Suite 132）+ 9（G 组）`；`2308 = 2305 + 2 skip + 1 todo`。
既有 skip / todo 未增加（仍 2 / 1），没有用 skip / todo 规避任何失败。

口径说明：第 1–3 次 p0 跑在 Suite 134 的**类型收窄补丁之前**（当时 `npm run typecheck`
报 6 条 `TS2339`：组合用例没有把 `WorkspaceSnapshotOutcome` 收窄成 `APPLIED`），
测试集合与最终版本相同（2308 项）；第 4–6 次跑在**最终提交字节**上，3 次全绿。

### 9.2 完整日志位置

```
D:\Workspace\projects\weavespace\docs\evidence\ui-f03-b4-r4-01-dr01\logs-int01\
  manifest.md                     环境（node v22.22.2 / npm 10.9.7）、命令、退出码、
                                  每份日志的字节数与 SHA-256、p0 的 runId
  p0-run1..6.log                  六次全量运行的**完整 stdout + stderr**（各约 521 KB）
  suite-29/132/133/134/135.log    五个套件的完整输出
  typecheck.log / typecheck-apps.log / build-shell.log / diff-check.log
  p0-run2-failure-excerpt.txt     唯一失败用例的完整 TAP 块（含调用栈），可提交
```

`.gitignore:27` 全局忽略 `*.log`，因此完整日志留在开发机（绝对路径见上），
提交进仓库的是 `manifest.md`（含每份日志的 SHA-256）与失败片段 `.txt`。
**没有**只保留 `tail -9`：所有统计都从完整日志里 `grep` 得出。

### 9.3 本轮 fail 1：Suite 89 `P2-01t`（已定位到机制，非本轮回归）

```
not ok 2066 - P2-01t 删除前源对象被替换：Provider 按 expectedIdentity 拒绝，替换对象毫发无损
  location: 'D:\\Workspace\\projects\\weavespace\\tests\\suites\\89-s11ux02c03p2-trash-crash.test.ts:330:1'
  error: |-
    Expected values to be strictly equal:
    + actual - expected
    + 'MOVED'
    - 'REJECTED'
```

**判定证据（四条）**：

1. **代码零交集**：`git diff 14f5c7b4 -- tests/suites/89-… packages/storage apps/server/src apps/shell/src/state`
   输出为空——该用例读写的每一个字节都与父基线相同。
2. **无法稳定复现**：Suite 89 单独连续跑 5 次全绿；用真实 `createLocalProvider`
   按同样步骤（写 → 取身份 → 删 → 重建 → `trashEntry`）直跑 30 轮，0 次拿到非
   `REJECTED`；`dev:ino` 复用探针 40 轮，0 次复用。
3. **机制唯一**：`trashEntry()` 的拒绝条件是
   `${sourceStats.dev}:${sourceStats.ino} !== expectedIdentity`。要让结果为 `MOVED`，
   重建后的同名文件必须拿到**同一个** `dev:ino`。NTFS 在新文件立即占用刚释放的
   文件记录时会出现这种情况（`identityOf` 与 `lstat` 的格式化都是 `String(dev):String(ino)`，
   不存在精度差异导致的反向误判）。
4. **只在全量环境出现**：该失败出现在 6 次 p0 中的第 2 次，其余 5 次（含最终字节上
   的 3 次）全绿。

**结论**：这是**既有的、Windows 文件身份假设导致的不确定性**，不是本轮引入的回归，
本轮**没有**修它（也不在本轮授权范围内），保留为已知风险（§11 风险 3）。

### 9.4 上一轮 `fail 2` 的追踪结果

- 3E-3-R1 报告 §19.10 记录：首次 p0 报 `fail 2`，但输出被 `tail -9` 截断，未留用例名。
- 本轮检索了上一轮保留在开发机的四份完整日志
  （`%TEMP%/r3e3r1/p0.log`、`p0-1.log`、`p0-2.log`、`p0-3.log`）：
  **四份都不含任何 `not ok`**，即当时后续运行全部通过，失败用例名无法追回。
- 因此按任务书要求记录：**历史失败未定位，本轮未复现**。不宣布它已被修复；
  也不把它与本轮 §9.3 的 Suite 89 失败强行归为同一件事（两者都发生在"全量单进程”
  环境下，但没有证据表明是同一个用例）。

---

## 10. 冻结文件核验（逐项 sha256）

| 文件 | SHA-256 | 状态 |
|---|---|---|
| `apps/shell/src/state/verified-projects.ts` | `b9c0284c3283566da64120f4733bda6bae4e9cdf6dca34d2669362552a4fda37` | **未变**（= 3E-3-R1 交付值） |
| `tests/suites/133-dr01-workspace-state-endpoint.test.ts` | `f126d673e994ba2a5230d84b3fce38b8addb73bf2750fcd7c9fae00312336ac0` | **未变** |
| `tests/suites/135-dr01-verified-projects.test.ts` | `8c697e7c269ec48efe0314d5b7307b2c238bb9370bc7c62f430c5326947eec97` | **未变** |
| `apps/server/src/server.ts` | `71c8d6d74950ed3c6df4f2994e799911b92eb6007398e6fb9dfc3a8d016aa96b` | **未变** |
| `apps/server/src/project-runtime.ts` | `3f7025122d016c29d06f723f82d6a5978b249ace5e2543f89d7d1bb1624ac93d` | **未变** |
| `apps/shell/src/state/unsaved-mark-runtime.ts` | `1ebe6590d4e41fe95f7ddb7946722f038a1eec17c82fe6efb1fe728e3e3073f3` | **未变** |
| `apps/shell/src/state/workspace-load.ts` | `164ed601accd353f42cf417b997b651bd8db168bc98207e3127be3b967055a0e` | **未变** |
| `apps/shell/src/state/DocumentActionsContext.tsx` | `e33aeec9447227c79e7e41cd8dcceb24e57a7f4943d9b922fe2cb2a124715a43` | **未变** |

`git status --porcelain` 只出现本轮授权的 6 个路径（3 改 + 3 新增），
`unsaved-mark-*`、`unsaved-marks.ts`、`workspace-restore.ts`、`workspace-write-gate.ts`、
`workspace-persistence.ts`、`workspace-identity-sync.ts`、Host 生产代码、Suite 126–131/133/135
全部未进入 diff。

---

## 11. 统一基线仍存在的已知风险

1. **两套 `ProjectSummary` 校验器严格度不同**：列表路径允许 `name === ''`、不查
   `projectId` 重复；快照路径两者都拒。**只要没人把列表当成员证据就没问题**，
   而"没人"目前只靠注释与流程约束，没有类型层面的强制。
2. **两个错误类互不继承**：`ProjectListError` 与 `WorkspaceSnapshotError` 是并列的
   两个 `Error` 子类，`catch (e) { if (e instanceof X) }` 必须分别写；漏一个就会
   把"另一条路径的失败"当成未知异常。合并成公共基类会改变已验收契约，本轮不做。
3. **Suite 89 `P2-01t` 的 Windows 文件身份抖动**（§9.3）：未修，与本轮无关，
   但它会让"全量门禁必须 0 fail"这条纪律偶发失效。重跑可以过，重跑不是修复。
4. **`request()` 仍把 `body` 原样交给旧调用方**：`workspaceIdentity()` 在 JSON
   `null` 上仍抛原生 `TypeError`（那是 3E-2-R1 明确保留的行为）。这是**有意的**，
   但也意味着"旧方法的失败形态"在异常类型上并不统一。
5. **`listProjects()` 不拒绝重复 `projectId`**：它服务于展示，不是集合语义。
   任何把它的返回值转成 id 集合的新代码都会引入重复成员问题（`strictSetEquals`
   只保护快照路径）。
6. **旧链路仍在跑**：`loadWorkspace()` 依旧把 `listProjects()` 的成功结果登记为
   Provider 的 `verifiedProjects`（旧形状），`aliveForWrite()` 也仍从那里取
   `trusted`。新状态机与之**并存但不接管**，因此"可信度不足 ≠ 项目不存在"这条
   新纪律目前**只在状态机内部成立**，生产写入路径尚未受它保护。
7. **未被观察到的 Host 变化无法检测**（3E-3-R1 §5.4 的边界，本轮不变）：协议没有
   Host 实例 ID，Host 重启后 `revision` 可能从更小的值开始。

---

## 12. 3E-4 接线必须遵守的纪律（本轮只登记，不实施）

1. 可信成员集合**只能**来自 `machine.verifiedForWrite()`；不得用
   `listProjects()` 或 `machine.state()` 的缓存代替。
2. 每次核验 `begin()` → `settle(t, await client.workspaceSnapshot())` 或
   `reject(t, error)`，必须成对；票据不要复制/序列化（复制品没有私有记录，会被忽略）。
3. 五类失效点必须显式 `invalidate(...)`：切工作区 / 切模式 / 重连 / 成员变更开始 /
   身份进入待同步。
4. 两个错误类分别处理：`WorkspaceSnapshotError.httpStatus === 404` → `host-unsupported`；
   其他非 200 / 网络异常 → `request-failed`；**不得**据此自动切换模式。
5. `verifiedForWrite()` 有副作用（可能当场作废证据），不要在渲染路径反复调用。

---

## 13. Git

| 项 | 值 |
|---|---|
| 分支 | `wip/ui-f03-b4-04-01-dr01-task3e-int-01-hf1-integration` |
| 父提交 | `14f5c7b4bd82365132fb33206363e84665add932` |
| 提交信息 | `feat(ui-f03-b4-dr01): integrate hf1 fail-closed list with verified projects baseline` |
| 合并 | 无（未合并 `main`，未动 3E-3-R1 / 3E-3 / 3E-2-R1 / HF1 任一条来源分支） |
| `main` | 仍 `79b99e5`，未改 |
| 工作区 | 干净（`git status --porcelain` 0 行） |

> 结束状态：HEAD == `origin/wip/…-task3e-int-01-hf1-integration`；未启动 TASK-3E-4；
> 未接 Provider；未声称 Verified Projects 已接入真实业务；未声称 DR01 整体修复完成。
