# TASK-3E-2 · Client 原子工作区快照读取能力

> 交付 **客户端协议层**：在 `WeaveSpaceClient` 上新增 `workspaceSnapshot()`，
> Live 走 `GET /api/workspace/state` 并做严格校验，Demo 明确回 `UNSUPPORTED`。
> **不接 Provider、不实现 verified-projects 状态机、不改恢复流程**（那些属于 TASK-3E-3 及之后）。
>
> 一句话结论：客户端现在能拿到一份"身份 + 成员集合同源"的快照，并且**拿不到时
> 一定抛错**——不会用 `projects: []` 或 `/api/health` + `/api/projects` 拼接来伪造结论。
>
> **TASK-3E-2-R1 追加 §13**：修 DR01（共享 `request()` 把 JSON `null` 归一成 `{}`，
> 悄悄把旧调用方从"抛错"变成"返回空集合"）、DR02（非法 `revision` 在错误构造里抛
> 原生 `TypeError`）、DR03（快照注释把"Host 内部事务不插入"说成"必然同源可信"）。
> 前三节（§1–§12）保持 3E-2 交付时的原文，未删改。

---

## 1. 基线与分支核验

| 项 | 值 |
|---|---|
| 仓库 | `xiaoyu00615/weavespace` |
| 指定基线 / 父提交 | `ad1f64ffa9f3ac04a21f6a355999ef89cbf23c87` |
| 本地 HEAD | 同一 SHA（`git rev-parse HEAD` 比对通过） |
| 来源分支 | `wip/ui-f03-b4-04-01-dr01-task3e-1-r2-comment-contract-sync`，远端同 SHA |
| 新分支 | `wip/ui-f03-b4-04-01-dr01-task3e-2-client-workspace-snapshot` |
| 新分支是否已存在 | 本地 `rev-parse --verify`（退出码 1）与远端 `ls-remote`（空）均确认不存在 |
| 创建方式 | 从指定 SHA 直接 `git switch -c`；未 amend / rebase / merge，未建 Worktree |
| 起始工作区 / 暂存区 | 干净（`git status --porcelain` 无输出） |
| `main` | `79b99e53ed218e06ece85c49af70d4cd2385ac3a`（`main == origin/main`），未改 |
| R1 / R2 / 3E-1 分支 | 全部未动 |

起始文件 SHA-256：

```
3dfd24a603937a1215f5822e3254d9b709165758dab40b216702f5cb721fddbd  apps/shell/src/client/client-api.ts
73155338b430c6822478a3eb4b015d4e65f4b8d19924dd17ee606efd99e8074c  apps/server/src/server.ts      （本轮未改）
3f7025122d016c29d06f723f82d6a5978b249ace5e2543f89d7d1bb1624ac93d  apps/server/src/project-runtime.ts（本轮未改）
```

## 2. 修改文件清单

| 文件 | 操作 | 变更量 | 前 SHA-256 | 后 SHA-256 |
|---|---|---|---|---|
| `apps/shell/src/client/client-api.ts` | 修改（新增类型 / 客户端方法 / 严格校验；修正一处注释） | +236 / −4 | `3dfd24a6…fddbd` | `0e126754bda1b2cb449a32605b30ba21695a942e1a6d78b65dfb59dfd17466ad` |
| `tests/suites/134-dr01-workspace-snapshot-client.test.ts` | **新增** | 384 行 / 23 项 | — | `28b28337ee5afa2df7d6a20d0c93afc706ee098557a6506005f983df2339f19b` |
| `docs/evidence/ui-f03-b4-r4-01-dr01/task3e-2-client-snapshot-report.md` | **新增** | — | — | 本文件 |

被删除的 4 行**全部是被替换的旧行**（不是功能删除）：

```
-  /** 摘要；Host 无法可靠确认身份（旧版服务端、根缺失）时为 `null`。 */   ← §4 注释修正
-): Promise<{ httpStatus: number; body: ApiEnvelope }> {                    ← 返回值多两个字段
-    body = (await res.json()) as ApiEnvelope;                             ← 改为保留原始解析值
-  return { httpStatus: res.status, body };                                ← 同上
```

**未修改**（逐项核验，见 `git diff --name-only`）：`server.ts`、`project-runtime.ts`、
`DocumentActionsContext.tsx`、`workspace-load.ts`、`workspace-restore.ts`、
`unsaved-mark-*.ts`、`unsaved-marks.ts`、Suite 126–133。

## 3. 新增接口与类型契约

### 3.1 类型（`client-api.ts:596-650`）

```ts
export interface WorkspaceSnapshot {
  status: 'APPLIED';
  workspaceMode: 'multi';
  revision: number;
  mutating: boolean;
  workspaceKey: string | null;
  projects: ProjectSummary[];
}

export type WorkspaceSnapshotOutcome =
  | WorkspaceSnapshot
  | { status: 'UNSUPPORTED'; reason: 'demo' };

export type WorkspaceSnapshotErrorReason =
  | 'http-status' | 'not-json' | 'body-shape' | 'not-applied'
  | 'workspace-mode' | 'revision' | 'mutating' | 'workspace-key'
  | 'projects' | 'project-entry' | 'duplicate-project-id';

export class WorkspaceSnapshotError extends Error {
  readonly reason: WorkspaceSnapshotErrorReason;
  readonly httpStatus: number;
}
```

`ProjectSummary` 复用既有定义（`projectId` / `name` / `status: 'READY' | 'UNAVAILABLE'` /
可选 `reason`），**没有**为快照另造一套并行类型——否则 3E-3 要面对两种"项目摘要"。

### 3.2 客户端方法

```ts
export interface WeaveSpaceClient {
  // …
  workspaceSnapshot(): Promise<WorkspaceSnapshotOutcome>;
}
```

### 3.3 为什么错误要带 `reason` 分类

`404`（Host 没有这个端点：Legacy / 静态 / 旧版）与 `200 + 坏数据`（本机 Host 有 bug）
在业务上的处置完全不同：前者降级、后者是缺陷。用一个 `Error('bad response')` 把两者
糊在一起，3E-3 就没法在不解析错误文案的前提下分流。因此 `reason` 是**协议的一部分**，
不是日志细节。

## 4. Live / Demo 两种实现

### 4.1 Live（`client-api.ts:1576-1587`）

```ts
async workspaceSnapshot() {
  const { httpStatus, jsonOk, raw } = await request(baseUrl, '/api/workspace/state');
  if (httpStatus !== 200) throw new WorkspaceSnapshotError('http-status', httpStatus);
  return parseWorkspaceSnapshot(raw, httpStatus, jsonOk);
}
```

- **只发一次请求**，不重试、不带令牌（与 `/api/projects` 一样是只读 GET）；
- 先判状态码：`404 / 500 / 502 / 503` 都抛 `http-status`，错误对象保留原始状态码；
- 再判"是不是 JSON"，最后逐字段校验（§5）；
- 校验通过后**重新构造**返回对象（不是把 `body` 透传出去）。

### 4.2 Demo（`client-api.ts:2832-2834`）

```ts
async workspaceSnapshot() {
  return { status: 'UNSUPPORTED', reason: 'demo' } as const;
}
```

Demo 没有 Host：既不访问网络，也不返回"空工作区"（那等于声称"我确认过没有项目"）。
`reason` 固定 `'demo'`，把"不支持"和"失败"在类型层面分开。

### 4.3 `request()` 的兼容性改动（唯一被动改动的既有函数）

`request()` 只多了两个返回字段，**既有调用方全部不看它们**：

| 字段 | 用途 |
|---|---|
| `jsonOk` | 响应体是否解析成功。既有调用方把解析失败降级成 `{}`（旧版 Host 会返回 HTML 错误页，只要状态码对就继续走），新端点必须区分"空对象"与"没解析出来" |
| `raw` | 原始解析值（`unknown`）。`body` 仍是 `ApiEnvelope`，因此既有调用方一行都不用改 |

`T3E2-T22` / `T3E2-T23` 专门钉住"旧方法行为不变"：`listProjects()` 在 404 时仍返回 `[]`，
`workspaceIdentity()` 仍从 `/api/health` 取摘要、缺字段仍返回 `null`。

## 5. 响应校验矩阵

`parseWorkspaceSnapshot(raw, httpStatus, jsonOk)`（`client-api.ts:1467-1524`）逐项校验；
任一失败**抛错**，没有任何"降级成空集合"的分支。

| # | 字段 / 条件 | 规则 | 失败 `reason` | 用例 |
|---|---|---|---|---|
| 1 | HTTP | 必须 `200` | `http-status` | T07 / T08 |
| 2 | 响应体 | 必须能解析成 JSON | `not-json` | T09 |
| 3 | 响应体 | 必须是 JSON 对象（非 `null` / 数组 / 标量） | `body-shape` | T18 |
| 4 | `status` | 必须 `'APPLIED'` | `not-applied` | T10 |
| 5 | `workspaceMode` | 必须 `'multi'` | `workspace-mode` | T11 |
| 6 | `revision` | `number` 且 `Number.isSafeInteger` 且 `>= 0` | `revision` | T06（0 合法）/ T12 |
| 7 | `mutating` | 必须 `boolean`（`"true"` 不算） | `mutating` | T05 / T13 |
| 8 | `workspaceKey` | `null`，或 64 位**小写**十六进制 | `workspace-key` | T04 / T14 |
| 9 | `projects` | 必须是数组 | `projects` | T02 / T15 |
| 10 | `projects[i].projectId` | 非空字符串 | `project-entry` | T17 |
| 11 | `projects[i].name` | 非空字符串 | `project-entry` | T17 |
| 12 | `projects[i].status` | `'READY' \| 'UNAVAILABLE'` | `project-entry` | T17 |
| 13 | `projects[i].reason` | 可选；给了必须是字符串（`null` / 数字都不算） | `project-entry` | T17 |
| 14 | 条目唯一性 | `projectId` 不得重复 | `duplicate-project-id` | T16 |
| 15 | 字段白名单 | 只输出 `workspaceMode` / `revision` / `mutating` / `workspaceKey` / `projects` / `status`；条目只输出四个字段 | —（构造新对象，天然不透传） | T03 |

**为什么项目条目坏一条就整份拒绝**：快照是拿来判"某个项目还在不在集合里"的。
悄悄丢掉一条读不懂的条目，等价于告诉调用方"Host 说没有这个项目"，进而丢掉它的
未保存标记——这正是 TASK-3E 要防的那类错误。所以这里是 fail-closed，而不是
`metadataFieldsOf` 那种"形状不对就当没有"。

## 6. 必须保留的特殊语义

| 事实 | 客户端行为 | 用例 |
|---|---|---|
| `workspaceKey === null` | 原样返回 `null`。**不**补空串、**不**补"空集合哈希"、**不**据此构造身份 | T04 |
| `mutating === true` | 原样返回 `true`；**不**重试（请求数恒为 1）、**不**改成 `false` | T05 |
| `projects.length === 0` | 原样返回 `[]`；**不**因此把 `workspaceKey` 置 `null`（两件事） | T02 |

这三种状态的**业务判定属于 TASK-3E-3**：协议层只负责"不撒谎地搬运事实"。
例如 `mutating === true` 时该不该把这次结果判成 `unknown`，是状态机的决定，不是这里的。

## 7. 失败语义（明确不做的事）

| 禁止项 | 本轮实现 |
|---|---|
| 把失败转成 `projects: []` | 没有任何"失败→空集合"的分支；`T07/T10/T15` 都以抛错结束 |
| 回退到 `/api/health` + `/api/projects` 拼快照 | `T21` 断言请求序列**只有** `/api/workspace/state` |
| 自动重试 | `T05` / `T08` 断言失败或 `mutating` 时请求数恒为 1 |
| Live 用 `UNSUPPORTED` 包装失败 | `UNSUPPORTED` 只由 Demo 产生（`T19`）；`T07` 断言 404 抛 `http-status` |
| 透传未知字段 | 返回对象是新建的；`T03` 断言键集合并扫描泄漏词 |

## 8. Suite 134 结果

`tests/suites/134-dr01-workspace-snapshot-client.test.ts`，23 项，全部使用可控
Mock Fetch（替换 `globalThis.fetch`，`t.after` 恢复），不依赖真实网络与真实 Host。

```
# tests 23   # pass 23   # fail 0   # skipped 0   # todo 0
```

| 组 | 用例 |
|---|---|
| A 正常响应 | T01 三类条目原样可取；T02 空集合；T03 只提取允许字段 |
| B 特殊状态 | T04 `workspaceKey: null`；T05 `mutating: true` 且不重试；T06 `revision: 0` |
| C 异常响应 | T07 404；T08 500/502/503；T09 非 JSON；T10 非 APPLIED；T11 错误 mode；T12 revision；T13 mutating；T14 key；T15 projects；T16 重复 id；T17 条目结构；T18 body 非对象 |
| D Demo | T19 返回 `UNSUPPORTED/demo` 且零请求；T20 不伪造字段 |
| E 隔离性 | T21 不碰 `/api/health` 与 `/api/projects`；T22 旧方法行为不变；T23 `workspaceIdentity` 的 `null` 语义未变 |

### 8.1 红态（如实记录：不是"先红后绿"的常规节奏）

本轮是**新增功能**，实现与测试一并写就，第一次运行就是 23/23 全绿。
为了证明这套测试不是空转，做了两件事：

1. **基线红态**：把 `client-api.ts` 还原成父提交字节（`3dfd24a6…`）再跑 Suite 134 ——
   导入阶段即失败（`WorkspaceSnapshotError` 不存在），结果为
   `# tests 1 / # pass 0 / # fail 1`。也就是说这套用例在"没有本轮实现"时确实不通过。
2. **变异探针**：见 §8.2。

### 8.2 变异结果（11 项，全部 BITTEN）

每一次都只改 `client-api.ts` 的一处，跑 Suite 134，然后按字节还原（还原后 SHA 回到
`0e126754…`，复跑 23/23 全绿）。

| 变异 | 结果 | 咬住的用例 |
|---|---|---|
| M1 `workspaceKey` 只校验"是字符串"（去掉 64 位小写十六进制正则） | **BITTEN** | T14 |
| M2 不检查 `projectId` 重复 | **BITTEN** | T16 |
| M3 `projects` 非数组时返回空集合 | **BITTEN** | T15 |
| M4 404 时返回 `UNSUPPORTED` 而不是抛错 | **BITTEN** | T07 |
| M5 `revision` 只校验 `number`（放过负数 / 小数 / 超安全整数） | **BITTEN** | T12 |
| M6 项目条目整体透传（不做四字段窄化） | **BITTEN** | T03 |
| M7 `mutating` 强转 `boolean` | **BITTEN** | T13 |
| M8 Demo 也去请求 Host | **BITTEN** | T19、T20 |
| M9 非 JSON 归入 `not-applied`（不区分解析失败） | **BITTEN** | T09 |
| M10 不校验 `workspaceMode` | **BITTEN** | T11 |
| M11 `projectId` 允许空串 | **BITTEN** | T17 |

**没有 SURVIVED**。除 M8 外，每个变异只咬住自己针对的用例。M8 额外咬住 T20：
T20 没有安装 fetch 桩（它本来就不需要网络），变异后的 Demo 会真的去 `fetch` 相对 URL，
在 Node 里直接抛错，于是该用例也红——这是"Demo 零请求"这条约束的连带证明，如实记录。

## 9. 全量门禁（本轮实际执行）

| 检查 | 结果 |
|---|---|
| Suite 134 | **23 tests / 23 pass / 0 fail / 0 skip / 0 todo** |
| `npm run test:p0` | **2186 tests / 2183 pass / 0 fail / 2 skipped / 1 todo** |
| `npm run typecheck` | 通过 |
| `npm run typecheck:apps` | 通过（shell + server） |
| `npm run build:shell` | 通过（退出码 0，`✓ built in 880ms`） |
| `git diff --check` | 通过 |

`2183 = 2160 + 23`，与上一轮 R2 的 `2160 pass` 相比正好是新增的 23 项；skip / todo 数量未变。

## 10. 未做 / 未解决风险

| 级别 | 项 | 说明 |
|---|---|---|
| P1 | **未接入 Provider** | 本轮只交付协议层，`workspaceSnapshot()` 目前没有调用方。接入与"verified 集合"的维护属于 TASK-3E-3 |
| P1 | 与 `listProjects()` 的校验强度不一致 | 旧方法仍是宽松实现（404 → `[]`、条目不过滤）。本轮按要求**不改旧方法行为**；3E-3 接入后应统一到快照路径，届时可安全收敛 |
| P2 | 快照与文件系统之间仍有真实时间窗 | `list()` 与 `workspaceKey()` 是两次 `stat`，外部进程此刻改盘可能让"状态"与"摘要"短暂错位（Host 报告 §4.1）。客户端只能靠 `mutating` / `revision` / `workspaceKey` 三者判失效，不能靠这次请求本身 |
| P2 | 错误只分 `reason`，不带业务处置 | 例如 `not-json` 究竟是代理返回了 HTML 还是 Host 崩了，协议层无从区分；3E-3 若需要更细的降级策略再补 |
| P2 | `revision` 不覆盖根身份变化 | Host 侧 `downgrade()` 不递增 `revision`（Host 报告 §10）。客户端必须同时看 `workspaceKey` |

## 11. Git

| 项 | 值 |
|---|---|
| 分支 | `wip/ui-f03-b4-04-01-dr01-task3e-2-client-workspace-snapshot` |
| 父提交 | `ad1f64ffa9f3ac04a21f6a355999ef89cbf23c87` |
| 实施提交 | 见 §12 |
| 合并 | 无（未合并 `main`，未动任何既有分支） |
| `main` | `79b99e5`，未改 |

## 12. 提交与文件 SHA

| 项 | 值 |
|---|---|
| 提交信息 | `feat(ui-f03-b4-dr01): add client workspace snapshot protocol` |
| `client-api.ts` | `0e126754bda1b2cb449a32605b30ba21695a942e1a6d78b65dfb59dfd17466ad` |
| Suite 134 | `28b28337ee5afa2df7d6a20d0c93afc706ee098557a6506005f983df2339f19b` |
| 本报告 | 提交后由 `git show HEAD:…` 复核（本文件在提交后不再改动） |
| 未改文件 | `server.ts` `73155338…e8074c`、`project-runtime.ts` `3f702512…24ac93d`、Suite 133 `f126d673…336ac0` |

> 结束状态：HEAD 与 `origin/wip/…-task3e-2-client-workspace-snapshot` 一致；
> 工作区干净；`main` 仍 `79b99e5`；R1（`a16e6f3`）、R2（`ad1f64f`）与 3E-1（`69d7e72`）分支均未动。

---

## 13. TASK-3E-2-R1 · 复审收口（DR01 / DR02 / DR03）

> 三项复审问题各有一条事实依据：DR01 是**未经授权的旧行为变化**，DR02 是**错误构造
> 路径自身崩溃**，DR03 是**注释把 Host 的保证说大了**。本轮只修这三项，不改功能面。

### 13.1 基线与分支

| 项 | 值 |
|---|---|
| 指定基线 / 父提交 | `3125011b36015cbf7ea9a54faa08208851994534`（本地 HEAD 与 `origin/…-task3e-2-client-workspace-snapshot` 一致） |
| 新分支 | `wip/ui-f03-b4-04-01-dr01-task3e-2-r1-review-closure`（创建前本地 `rev-parse --verify` 退出码 1、远端 `ls-remote` 空） |
| 创建方式 | 从指定 SHA 直接 `git switch -c`；未 amend / rebase / merge / Worktree |
| 起始工作区 | 干净 |
| `main` | `79b99e53ed218e06ece85c49af70d4cd2385ac3a` == `origin/main`，未改 |
| 3E-2 原分支 | 仍 `3125011`，未动 |

起始文件 SHA-256：

```
0e126754bda1b2cb449a32605b30ba21695a942e1a6d78b65dfb59dfd17466ad  apps/shell/src/client/client-api.ts
28b28337ee5afa2df7d6a20d0c93afc706ee098557a6506005f983df2339f19b  tests/suites/134-dr01-workspace-snapshot-client.test.ts
e22c08ff124726b1ff1e12f6419c1e7d7ce6259278512f4afb3ad055f07688f6  docs/evidence/ui-f03-b4-r4-01-dr01/task3e-2-client-snapshot-report.md
```

### 13.2 DR01：共享 `request()` 改变了旧接口的异常行为

**代码事实（3E-2 提交 `3125011` 的状态）**：

```ts
try {
  raw = await res.json();
  jsonOk = true;
  if (typeof raw === 'object' && raw !== null) body = raw as ApiEnvelope;  // ← 问题
} catch { … }
```

父提交（`ad1f64f`，即 3E-2 之前的基线）里这一行是 `body = raw as ApiEnvelope;`。
两者在 **JSON `null`** 上分道扬镳：

| 响应 | 基线 `body` | 3E-2 `body` | `listProjects()` 结果 |
|---|---|---|---|
| `null` | `null` | `{}` | 基线 **抛 `TypeError`**；3E-2 **返回 `[]`** |
| `{}` / 数组 / 标量 / 非 JSON | 同左 | 同左 | 行为一致（见 §13.5 的对照用例） |

后果不是"少一个字段"，而是**语义翻转**：`[]` 会被 `loadWorkspace` 当成
"可信的空项目集合"继续执行，把一次读取失败伪装成"确实没有项目"。
`workspaceIdentity()` 同样受害：基线在 `null.status` 上抛 `TypeError`，3E-2 变成
`Error('health not applied')`——两者都不是"连上了"，但异常类型属于外部可观察行为。

**修复**：恢复无条件赋值，只保留新增的 `jsonOk` / `raw` 两个旁路字段。

```ts
try {
  raw = await res.json();
  body = raw as ApiEnvelope;   // 类型断言保持原状：不代表信任，也不豁免快照解析器的运行时校验
  jsonOk = true;
} catch { body = {}; raw = undefined; jsonOk = false; }
```

**未做的事**：没有顺手把 `listProjects()` 改成 fail-closed。它现存的其它宽松行为
（404 → `[]`、条目不过滤）属于 3E-6 / HF1 工程线，本轮**不碰**——否则又是一次
未经授权的行为变化。

### 13.3 DR02：非法 `revision` 可能绕过结构化异常分类

**代码事实**：`throw new WorkspaceSnapshotError('revision', httpStatus, String(revision));`

`String()` 对未经验证的值做 `ToPrimitive(hint: string)`。当 `revision` 是
`{"toString": null}` 时，`toString` 不可调用 → 退化到 `valueOf`（`Object.prototype.valueOf`
返回对象本身，不是原始值）→ 抛 **`TypeError: Cannot convert object to primitive value`**。
于是"Host 给了坏数据"变成"客户端崩溃"，`reason` 分类彻底丢失。
数组形式 `[{ "toString": null }]` 同样在 `Array.prototype.join` 里触发。

**修复**：改用已有的 `seenOf()`（字符串原样、空串标注 `<空串>`、数组报 `array`、其余报
`typeof`），**不对未验证的值做任何转换**：

```ts
throw new WorkspaceSnapshotError('revision', httpStatus, seenOf(revision));
```

**接受范围没有变化**：仍然是 `number` + `Number.isSafeInteger` + `>= 0`；
`T3E2-T12` 的六个非法值（`-1` / `1.5` / `'3'` / `null` / `undefined` / `MAX_SAFE_INTEGER+2`）
与 `T3E2-T06` 的 `0` 全部保持原判。

**网络层不变**：`fetch` 自身失败仍抛原生异常（`request()` 不 catch 它），
本轮没有把网络错误改写成 `WorkspaceSnapshotError`。

### 13.4 DR03：注释把 Host 的原子性保证说大了

原文（3E-2）：

```
四个字段来自**同一个同步执行块**，因此"身份"与"成员集合"必然属于同一个状态，
调用方可以把它当一份可信集合使用。这是它与 /api/health + /api/projects
两次请求拼出来的组合的**唯一实质区别**
```

三个问题：把"Host 内部事务不插入"说成"必然同源可信"；"唯一实质区别"忽略了
外部文件系统变化；"可信集合"直接跳过了"校验成功 ≠ 可以登记"这一步。

**修订后的注释**（`WorkspaceSnapshot` 的 JSDoc）明确六件事：

1. Host 内部的**项目事务**（添加 / 重命名 / 移除）不会插进快照的同步读取块；
2. **不保证**外部文件系统变化下的绝对原子性（`list()` 与 `workspaceKey()` 是两次 `stat`）；
3. **协议校验成功 ≠ 成员集合可以立即登记为可信**（200 + 合法字段只证明"自洽"）；
4. 后续有效性由 `mutating`、`workspaceKey`、`revision` 与**当前客户端自己的归属**共同决定；
5. `downgrade()` 不递增 `revision`，所以 **`revision` 不覆盖根身份降级**；
6. 可信度判定属于 **TASK-3E-3**，协议层只负责搬运事实。

另改两处措辞：

| 原文 | 修订 |
|---|---|
| `64 位小写十六进制 SHA-256` | `64 个小写十六进制字符的 SHA-256 摘要（256 bit）`（"64 位"会被读成 64 bit） |
| 「404 的含义是"这个 Host 没有该端点（Legacy / 静态 / 旧版）"」 | 「404 只说明**这一次快照请求没有拿到可用端点响应**（Legacy / 静态 / 旧版 Host / 代理拦截都可能），**不能**据此证明 Host 的实际运行模式；要判模式请走 `/api/health`」 |

`WorkspaceSnapshotErrorReason` 的说明同步弱化（"这一次没拿到可用端点响应" ≠ "Host 说没有这个端点"）。
**Host 侧注释与执行代码一个字节都没动**（见 §13.7）。

### 13.5 修改前后对照

| 位置 | 前 | 后 |
|---|---|---|
| `request()` 的 `body` 赋值 | 仅 `object && !== null` 才赋值 | 无条件 `body = raw as ApiEnvelope` |
| `request()` 的 JSDoc | "jsonOk 记录响应体是否真的是 JSON" | 写明"`body` 保持旧语义、`null` 不得归一"及其后果 |
| `parseWorkspaceSnapshot` revision 分支 | `String(revision)` | `seenOf(revision)` + 说明为何不能转换 |
| `WorkspaceSnapshot` JSDoc | 四点（含"可信集合""唯一实质区别"） | 边界六条 + 三条"看似失败其实是事实" |
| `workspaceKey` 字段注释 | "64 位小写十六进制 SHA-256" | "64 个小写十六进制字符的 SHA-256 摘要（256 bit）" |
| `revision` 字段注释 | "不覆盖根身份变化" | "不覆盖根身份**降级**" |
| `WorkspaceSnapshotOutcome` | 未提 404 的界限 | 增补"404 不能证明运行模式" |
| Live 实现内的注释 | "404 的含义是 Host 没有该端点" | 同 §13.4 的弱化表述 |

唯一非注释改动是 `request()` 与 revision 分支各一处（见上表前两行）。

### 13.6 新增回归测试与真实红绿

新增 7 项（Suite 134：23 → **30**）：

| 用例 | 覆盖 |
|---|---|
| `T3E2-R1-01` | JSON `null` 时 `listProjects()` **必须拒绝**（不得返回 `[]`） |
| `T3E2-R1-02` | JSON `null` 时 `workspaceSnapshot()` 抛 `body-shape` |
| `T3E2-R1-03` | 基线对照：`listProjects()` 在对象 / 数组 / 字符串标量 / 数字标量 / 非 JSON / 错误字段类型下的行为不变 |
| `T3E2-R1-04` | 基线对照：`workspaceIdentity()` 在 JSON `null` 下抛 `TypeError`、非 JSON 下判 `health not applied` |
| `T3E2-R1-05` | DR02：`revision = {toString: null}` → `revision` 分类 |
| `T3E2-R1-06` | DR02：`revision = {toString: {}, valueOf: null}` → `revision` 分类 |
| `T3E2-R1-07` | DR02：`revision = [{toString: null}]` → `revision` 分类 |

**红态（先跑，后改）**：在 `3125011` 基线上执行同一套件（30 项）：

```
not ok 24 - T3E2-R1-01 … listProjects 必须拒绝（不得返回 []）
ok     25 - T3E2-R1-02 … 抛 body-shape
ok     26 - T3E2-R1-03 … listProjects 基线对照
not ok 27 - T3E2-R1-04 … workspaceIdentity 基线对照
not ok 28 - T3E2-R1-05 … {toString:null}
not ok 29 - T3E2-R1-06 … {toString:{}, valueOf:null}
not ok 30 - T3E2-R1-07 … 包含非法对象的数组
# tests 30   # pass 25   # fail 5
```

失败明细（原样摘录）：

| 用例 | 实际失败 |
|---|---|
| R1-01 | `Missing expected rejection (TypeError).` —— 实际返回了 `[]` |
| R1-04 | `The error is expected to be an instance of "TypeError". Received "Error"` —— 实际是 `health not applied` |
| R1-05/06/07 | `应抛 WorkspaceSnapshotError，实际：TypeError: Cannot convert object to primitive value` |

**如实说明**：`R1-02` 在基线上**已经是绿的**——3E-2 的快照路径本来就用 `raw`
（而非 `body`）做校验，所以 `null` 早就被判 `body-shape`。DR01 的真实受害面是
**旧调用方**，不是快照自身。`R1-03` 全绿同理：非 `null` 的响应在两种实现下完全一致。
这两项是**护栏**（防止修 DR01 时把 JSON `null` 的处理改坏），不是"我改绿"的。

**绿态（修复后）**：

```
# tests 30   # pass 30   # fail 0   # skipped 0   # todo 0
```

原 `T01`–`T23` 一条未改、一条未删（`T22` / `T23` 保留原断言）。

### 13.7 变异结果（M1–M13）

每次只改一处 → 跑 Suite 134 → 按字节还原（还原后 `client-api.ts` SHA 回到
`cc0a11d3…`，复跑 30/30 全绿）。

| 变异 | 结果 | 咬住的用例 |
|---|---|---|
| M1 `workspaceKey` 只校验字符串 | **BITTEN** | T14 |
| M2 不检查 `projectId` 重复 | **BITTEN** | T16 |
| M3 `projects` 非数组回空集合 | **BITTEN** | T15 |
| M4 404 返回 `UNSUPPORTED` | **BITTEN** | T07 |
| M5 `revision` 只校验 `number` | **BITTEN** | T12 |
| M6 条目整体透传 | **BITTEN** | T03 |
| M7 `mutating` 强转 boolean | **BITTEN** | T13 |
| M8 Demo 也发请求 | **BITTEN** | T19、T20 |
| M9 非 JSON 归入 `not-applied` | **BITTEN** | T09 |
| M10 不校验 `workspaceMode` | **BITTEN** | T11 |
| M11 `projectId` 允许空串 | **BITTEN** | T17 |
| **M12** 恢复"仅 object 且非 null 才赋值 body" | **BITTEN** | **R1-01、R1-04** |
| **M13** 非法 revision 描述改回 `String(revision)` | **BITTEN** | **R1-05、R1-06、R1-07** |

**13/13 BITTEN，无 SURVIVED。** M12 恰好咬住 DR01 的两条回归（旧方法 + 旧身份），
M13 恰好咬住 DR02 的三条——说明新用例确实是针对缺陷写的，不是对实现的复述。
M1–M11 全部仍咬原目标，既有契约没有被本轮修复削弱。

### 13.8 门禁（最终字节上实际执行）

| 检查 | 结果 |
|---|---|
| Suite 134 | **30 tests / 30 pass / 0 fail / 0 skip / 0 todo** |
| `npm run test:p0` | **2193 tests / 2190 pass / 0 fail / 2 skipped / 1 todo** |
| `npm run typecheck` | 通过 |
| `npm run typecheck:apps` | 通过（shell + server） |
| `npm run build:shell` | 通过（退出码 0） |
| `git diff --check` | 通过 |

`2190 = 2183 + 7`（新增 7 项），skip / todo 数量未变（没有用 skip / todo 规避）。

### 13.9 修改范围与冻结文件核验

| 文件 | 操作 | 变更量 | 前 SHA-256 | 后 SHA-256 |
|---|---|---|---|---|
| `apps/shell/src/client/client-api.ts` | 修改 | +48 / −20 | `0e126754…f17466ad` | `cc0a11d30dff2467cfb0562be4464474e8966a586c5994f55867d09ae66496d1` |
| `tests/suites/134-…test.ts` | 修改（追加 7 项） | +69 / −0 | `28b28337…2339f19b` | `71f0216fcd5c3af6c39a156b168e4120ddbb0d30b2d288ba50e59f0d694d9031` |
| 本报告 | 修改（追加 §13） | — | `e22c08ff…07688f6` | 提交后由 `git show HEAD:…` 复核 |

未改动（逐项 sha256 核验）：

| 文件 | SHA-256 |
|---|---|
| `apps/server/src/server.ts` | `71c8d6d74950ed3c6df4f2994e799911b92eb6007398e6fb9dfc3a8d016aa96b`（= TASK-3E-1-R2 交付值） |
| `apps/server/src/project-runtime.ts` | `3f7025122d016c29d06f723f82d6a5978b249ace5e2543f89d7d1bb1624ac93d` |
| `tests/suites/133-…test.ts` | `f126d673e994ba2a5230d84b3fce38b8addb73bf2750fcd7c9fae00312336ac0` |

`git diff --name-only` 只有 `client-api.ts` 与 Suite 134（本报告为新增文件时同列）。
Provider / `DocumentActionsContext` / `workspace-load` / `workspace-restore` /
`workspace-write-gate` / `unsaved-mark-*` / Suite 126–133 / V1 存储协议 全部未进入 diff。

### 13.10 Git

| 项 | 值 |
|---|---|
| 分支 | `wip/ui-f03-b4-04-01-dr01-task3e-2-r1-review-closure` |
| 父提交 | `3125011b36015cbf7ea9a54faa08208851994534` |
| 提交信息 | `fix(ui-f03-b4-dr01): restore request() body semantics and harden snapshot errors` |
| 合并 | 无（未合并 `main`，未动 3E-2 / R2 / R1 / 3E-1 分支） |

> 结束状态：HEAD 与 `origin/wip/…-task3e-2-r1-review-closure` 一致；工作区干净；
> `main` 仍 `79b99e5`；3E-2 分支仍 `3125011`。
