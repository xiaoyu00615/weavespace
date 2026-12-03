# TASK-3E-6-HF1-R1 · `ProjectListError` 的 JSON 非对象响应契约

> 一句话：`request()` 只把**解析失败**降级成 `{}`，合法 JSON 的 `null` 会原样返回。
> HF1 的 `parseProjectList(body: ApiEnvelope, …)` 用接口类型掩盖了运行时形状，于是
> `200 + null` 读 `body.status`、`500 + null` 读 `body.errorCode` 各抛一个原生
> `TypeError` —— 仍然是失败，但**脱离了 `ProjectListError` 契约**。本轮补上根对象
> 校验，让所有失败路径都收敛到同一个错误类型。

---

## 1. Git 基线

| 项 | 值 |
|---|---|
| 仓库 | `xiaoyu00615/weavespace` |
| 指定起始分支 | `wip/ui-f03-b4-04-01-dr01-task3e-6-list-fail-closed` |
| 指定起始 HEAD / 父提交 | `cde7a5ca2a5a83b0ba5b32aaf233541c28c550b8`（`git rev-parse HEAD` 与 `origin/<起始分支>` 输出相同） |
| 新分支 | `wip/ui-f03-b4-04-01-dr01-task3e-6-list-fail-closed-r1`（创建前 `rev-parse --verify` 确认不存在） |
| 起始工作区 | 干净（`git status --porcelain` 无输出） |
| `main` | `79b99e53ed218e06ece85c49af70d4cd2385ac3a`（`main == origin/main`，未改） |
| 是否改写已有提交 | 否（纯新增提交，未 amend / 未 rebase / 未 force） |

起始文件 SHA-256：

```
64665498f0a0fd3c3671f9f29c1228c7048c59b689a37704c54b739690952816  apps/shell/src/client/client-api.ts
9cb807d84e67b50efd2b719d5344bc8d1547cace5bb7d1199ebedf656677cd54  tests/suites/132-dr01-list-projects-fail-closed.test.ts
7d2e6aa038accdccb31a6f1ffe436389993272e60b11568e3dcd8f39283a2936  tests/suites/29-s11a-g2-client-workflows.test.ts
```

## 2. 修改文件清单

| 文件 | 操作 | 变更量 | 前 SHA-256 | 后 SHA-256 |
|---|---|---|---|---|
| `apps/shell/src/client/client-api.ts` | 修改 | +40 / −7 | `64665498…52816` | `257f02c92d2b0eaa2585d5da9aeae0b460f6985bb0a6cc3d5d928d83b1e4c3cb` |
| `tests/suites/132-dr01-list-projects-fail-closed.test.ts` | 修改（+38：两个用例 + 一段说明） | +38 / −0 | `9cb807d8…7cd54` | `8215521523d755749ed9a8399dbe7f325d1d6d5ccb0ff5274266b23242d09d48` |
| `docs/evidence/ui-f03-b4-r4-01-dr01/task3e-6-hf1-r1-report.md` | **新增** | — | — | 本文件 |

**没有第三个代码文件被碰。** `request()`、`listResources()`、`server.ts`、Provider、
`verifiedProjects`、`unsaved-marks.ts`、V1 持久化、其它业务调用点、Suite 29 —— 全部未改
（§8 给了逐项 SHA 对照）。

## 3. 生产代码改了什么

### 3.1 新增根对象判定

```ts
function isEnvelopeObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
```

- `null` → 非法（`typeof null === 'object'`，必须单独拦）
- 数组 → 非法（数组上的 `status` / `errorCode` / `projects` 恒为 `undefined`，没有语义）
- 字符串 / 数字 / 布尔 / `undefined` → 非法
- 普通对象 → 继续后续契约校验

### 3.2 `parseProjectList` 的入参改成 `unknown`

签名从 `body: ApiEnvelope` 改为 `body: unknown`。这不是风格调整：入参是网络来的
运行时数据，用接口类型标注等于**用断言掩盖形状**，正是这两个 TypeError 的成因。

判定顺序（新的第 0 步在最前）：

| 步 | 条件 | 不满足时 |
|---|---|---|
| **0** | 根节点是普通对象 | `ProjectListError('项目列表响应不是对象（HTTP n）', httpStatus, null)` |
| 1 | `httpStatus === 200` | `ProjectListError('项目列表请求失败（HTTP n）', httpStatus, errorCodeOf(body))` |
| 2 | `body.status === 'APPLIED'` | `ProjectListError('项目列表响应未被 Host 确认', 200, errorCodeOf(body))` |
| 3 | `body.projects` 是数组 | `ProjectListError('项目列表响应缺少 projects 数组', 200, null)` |
| 4 | 每条通过 `isProjectSummary` | `ProjectListError('项目列表第 n 项结构非法', 200, null)` |

第 0 步放在最前是刻意的：**任何字段读取都必须发生在它之后**。因此它必须自己只依赖
`httpStatus` 与 `typeof`，不得调用 `errorCodeOf(body)` —— 那会在 `null` 上再炸一次。
错误码在这一步固定为 `null`（没有可信的 envelope 就没有可信的 errorCode）。

### 3.3 `errorCodeOf` 接受未知类型

```ts
function errorCodeOf(body: unknown): string | null {
  if (!isEnvelopeObject(body)) return null;
  const code = body.errorCode;
  return typeof code === 'string' && code !== '' ? code : null;
}
```

- `null` / 数组 / 原始类型 / 缺字段 / 非字符串 → 一律 `null`，**不抛错**
- 只读 `errorCode`，**不读、不返回 `body.message`**（服务器原文可能含本机绝对路径）

### 3.4 fail-closed 语义未变

四条老条件（200 / APPLIED / projects 是数组 / 逐条校验）完全保留，判据与错误文案一字未改；
只在其前面加了一步根对象校验。`ProjectListError` 仍然只暴露 `httpStatus` 与 `errorCode`。

## 4. 红测（先写测试，用父实现跑）

新增两个用例后，用**未修复的父实现**运行：

```
node --test --test-reporter=spec --test-name-pattern="T3E6-A1[34]" tests/suites/132-…
ℹ tests 2   ℹ pass 0   ℹ fail 2

✖ T3E6-A13 200 + JSON null → 抛 ProjectListError（httpStatus 200 / errorCode null）
  AssertionError: 不得是原生 TypeError：TypeError: Cannot read properties of null (reading 'status')

✖ T3E6-A14 500 + JSON null → 抛 ProjectListError（httpStatus 500 / errorCode null）
  AssertionError: 不得是原生 TypeError：TypeError: Cannot read properties of null (reading 'errorCode')
```

**失败原因就是独立复审描述的两个原生 TypeError**，不是"断言写错导致的红"：

- A13 打在 `parseProjectList` 的 `body.status`（旧 `:1374`）；
- A14 打在 `errorCodeOf` 的 `body.errorCode`（旧 `:1349`）。

两个用例都不是只断言"抛了任意异常"：它们显式排除 `TypeError`、要求
`instanceof ProjectListError`、并逐项校验 `httpStatus` 与 `errorCode`。所以"随便抛个错"
不能通过。

## 5. 绿测

```
node --test tests/suites/132-…
# tests 23   # pass 23   # fail 0
```

（`21` 个 HF1 原用例 + `2` 个新增，全部通过，无 skip / todo。）

## 6. 变异测试（3 个探针，如实记录一个 SURVIVED）

脚本：`run_3e6_r1_mutations.py`；每个探针前用**原始字节**还原 `client-api.ts`，跑完立即还原
并按 SHA-256 校验（`restored=True`，收尾 `final sha … match=True`）。

| 探针 | 变异 | 结果 | 说明 |
|---|---|---|---|
| P1 | 只删 `parseProjectList` 的根对象守卫 | **BITTEN**（A13 红） | 200 + null 重新变成 `TypeError`；A14 仍绿，因为 `errorCodeOf` 自己守着 |
| P2 | 只删 `errorCodeOf` 的根对象守卫 | **SURVIVED** | 根守卫仍在，`errorCodeOf` 永远拿不到非对象 → 这道守卫当前不可达。**如实记录为存活，不包装成通过** |
| P3 | 两道守卫全删 | **BITTEN**（A13 + A14 红） | 两条崩溃各自复现 |

这组结果说明的是**两个 bug 有两个不同的根因**：
`200 + null` 死于读 `body.status`，`500 + null` 死于读 `body.errorCode`。
只修一处不足以覆盖另一处（P1 仍然漏 A14 就是证据），所以 3.1 与 3.2 两处都必须有。

P2 的存活不代表 `errorCodeOf` 改得多余：它是 P1 之后的第二道防线（纵深防御）。
一旦将来有人在 `parseProjectList` 里挪动/删除第 0 步，`errorCodeOf` 不会跟着炸。
本轮不为凑"零存活"而删掉它。

## 7. 回归验证（本轮实际执行）

| 检查 | 结果 |
|---|---|
| Suite 132 | **23 tests / 23 pass / 0 fail** |
| Suite 29 | **8 tests / 8 pass / 0 fail** |
| `npm run test:p0` | **2176 tests / 2173 pass / 0 fail / 2 skip / 1 todo**（较 HF1 的 2174 增加 2） |
| `npm run typecheck` | 通过（`TYPECHECK_OK`） |
| `npm run typecheck:apps` | 通过（shell + server） |
| `npm run build:shell` | 通过（`BUILD_OK`） |
| `git diff --check` | 通过（`DIFF_CHECK_OK`） |

以上是**本轮重新执行**的结果，不是 HF1 的数字。

## 8. 冻结文件 / 未改文件 SHA 对照

| 文件 | SHA-256 | 与父提交 |
|---|---|---|
| `apps/shell/src/state/unsaved-marks.ts` | `c965f42f…cbd515` | 一致 |
| `apps/shell/src/state/unsaved-mark-plan.ts` | `b3d9b300…7cf9e6` | 一致 |
| `apps/shell/src/state/unsaved-mark-writer.ts` | `4cefe3de…92cfe3` | 一致 |
| `apps/shell/src/state/unsaved-mark-runtime.ts` | `1ebe6590…3073f3` | 一致 |
| `apps/shell/src/state/workspace-write-gate.ts` | `317523cf…766891` | 一致 |
| `apps/shell/src/state/workspace-persistence.ts` | `3f876ce1…c0c553` | 一致 |
| `apps/shell/src/state/workspace-restore.ts` | `a6254b4c…1cfca3` | 一致 |
| `apps/shell/src/state/autosave-notice.ts` | `02a5d241…1bbdec` | 一致 |
| `apps/server/src/server.ts` | `360d33a9…6cccc2` | 一致 |
| `apps/server/src/project-runtime.ts` | `3f702512…24ac93d` | 一致 |
| `tests/suites/29-s11a-g2-client-workflows.test.ts` | `7d2e6aa0…3a2936` | 一致（本轮未碰） |
| Suite 126–131 | — | 未改（`test:p0` 全绿即为旁证） |

`git status --porcelain` 在实施提交前只有两行（`M` `client-api.ts`、`M` Suite 132）。

## 9. 未做 / 已知边界

- **只修 envelope 形状契约**：`workspaceKey` 与项目列表仍是两次独立请求，原子一致性属
  TASK-3E-1～3E-3；`listResources()` 的同类降级未改；`verifiedProjects` 仍只
  `connectWorkspace` 一处登记。均按任务书不扩范围。
- **根对象判定的覆盖边界**：A13/A14 只覆盖 `null`。数组 / 字符串 / 数字 / 布尔走的是
  同一个 `isEnvelopeObject`，但没有独立用例——由于任务书把本轮测试限定为两个用例，
  这里如实标注为**已知的有限覆盖**，不声称"全部非对象形状都有测试"。
- 未做浏览器验证：本轮是纯客户端返回值判定，无 UI 可观察变化。
- 未新增依赖、未重构无关代码、未做额外清理。

## 10. Git 交付

| 项 | 值 |
|---|---|
| 实施提交 | `0749b5ddffc3a71dabfbd904c7abc4d52dcd9cf1`（`fix(ui-f03-b4-dr01): reject non-object project list envelopes`） |
| 证据提交 | 本文件所在提交（`docs(ui-f03-b4-dr01): add task3e-6-hf1-r1 evidence`） |
| 分支 | `wip/ui-f03-b4-04-01-dr01-task3e-6-list-fail-closed-r1` |
| 结束 HEAD | 推送后与 `origin/wip/ui-f03-b4-04-01-dr01-task3e-6-list-fail-closed-r1` 一致 |
| 工作区 | 干净 |
| `main` | `79b99e5`，未改 |
| HF1 原分支 | `wip/ui-f03-b4-04-01-dr01-task3e-6-list-fail-closed` 仍为 `cde7a5c`，未改 |
| 合并 | 无 |

## 11. 提交链

| 用途 | 提交 |
|---|---|
| 实施（生产修复 + 两个用例） | `0749b5ddffc3a71dabfbd904c7abc4d52dcd9cf1` |
| 证据（本报告） | 本文件所在提交（`docs(ui-f03-b4-dr01): add task3e-6-hf1-r1 evidence`） |
