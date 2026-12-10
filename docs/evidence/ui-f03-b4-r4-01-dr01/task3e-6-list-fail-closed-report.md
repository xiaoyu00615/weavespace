# TASK-3E-6-HF1 · 项目列表请求失败保护（Fail-Closed Hotfix）

> 一句话：`listProjects()` 以前把 **404 / 5xx / 502 HTML / JSON 解析失败 / 形状不对**
> 全部返回 `[]`，调用方无法把"Host 拒绝"与"真的没有项目"区分开。一次 502 因此可以被
> 登记成"可信的空项目集合"，再被 `partitionMarks` 当成"项目已移除"把用户的全部项目级
> 未保存标记丢掉。本轮让**只有真正成功的响应**才返回数组，其余一律抛 `ProjectListError`。

---

## 1. Git 基线

| 项 | 值 |
|---|---|
| 仓库 | `xiaoyu00615/weavespace` |
| 指定起始 SHA | `5dbf4c56280fe3428d6ce16e2a67f1c596461fb2` |
| 父提交 | 同左（`git fetch origin` 后本地 `git cat-file -t` 与远端分支 `origin/wip/ui-f03-b4-04-01-dr01-task3d-r1-pointer-failure` 均为该值） |
| 起始分支（只作参考，未合并、未修改） | `wip/ui-f03-b4-04-01-dr01-task3d-r1-pointer-failure` |
| TASK-3E 设计分支 | `34998b9`，**只读参考**，未合并 |
| 新分支 | `wip/ui-f03-b4-04-01-dr01-task3e-6-list-fail-closed`（创建前 `rev-parse --verify` 确认不存在） |
| `main` | `79b99e53ed218e06ece85c49af70d4cd2385ac3a`（`main == origin/main`，未改） |
| 起始工作区 | 干净（`git status --porcelain` 无输出） |

起始冻结件 SHA-256（与收尾逐项一致，见 §8）：

```
c965f42f28912a74e2e6ae52b4a2ee3b659819490fdcf4650f3b32be15cbd515  unsaved-marks.ts
b3d9b300d68900f14cd26b7670168d6aaeea7ac53913c79bd777c1289b7cf9e6  unsaved-mark-plan.ts
4cefe3ded4539a5e6ae053e636176dacb44ea9ad776b3459390681a9ed92cfe3  unsaved-mark-writer.ts
1ebe6590d4e41fe95f7ddb7946722f038a1eec17c82fe6efb1fe728e3e3073f3  unsaved-mark-runtime.ts
317523cf7b8491100baa27fe4abe390071a91a61fcad4885bcd38439bb766891  workspace-write-gate.ts
3f876ce171ef89f51f5cdd5f648ff3314bc9db0157856d8668bee2c9f5c0c553  workspace-persistence.ts
a6254b4c00e3e0908435f9a699d5b0b933f210ba9fbe02df42b31949371cfca3  workspace-restore.ts
02a5d241280eebe9367e61d6c70d3c55c2fb1406d05c947e43ad187fef1bbdec  autosave-notice.ts
3f7025122d016c29d06f723f82d6a5978b249ace5e2543f89d7d1bb1624ac93d  project-runtime.ts
360d33a941691a2b4172de799028d0c442a4bd0b486c796daaebb812ef6cccc2  server.ts
```

## 2. 变更文件

| 文件 | 变更 | 前 SHA-256 | 后 SHA-256 |
|---|---|---|---|
| `apps/shell/src/client/client-api.ts` | +89 / −4：新增 `ProjectListError`、`isProjectSummary`、`parseProjectList`；`listProjects()` 改为 fail-closed；接口注释重写 | `3dfd24a6…fddb` | `64665498f0a0fd3c3671f9f29c1228c7048c59b689a37704c54b739690952816` |
| `tests/suites/132-dr01-list-projects-fail-closed.test.ts` | **新增**（650 行，21 项） | — | `9cb807d84e67b50efd2b719d5344bc8d1547cace5bb7d1199ebedf656677cd54` |
| `tests/suites/29-s11a-g2-client-workflows.test.ts` | +12 / −1：`UI-01b` 改断言"Legacy 缺端点必须抛错" | `18909307…0c86` | `7d2e6aa038accdccb31a6f1ffe436389993272e60b11568e3dcd8f39283a2936` |

`client-api.ts` 的行数净增 85，但**运行时语义只改了一处**：`listProjects()` 的返回值判定。
其余是新增的校验函数与注释。

### 2.1 Suite 29 为什么必须改

`UI-01b` 原本断言 `assert.deepEqual(await client.listProjects(), [])`（Legacy Host 回 404）。
这条断言**正是被本任务判定为缺陷的行为**：把"端点不存在"与"工作区真的没有项目"折叠成同一个值。
Suite 29 不在冻结清单内，因此按新契约改为：

```ts
await assert.rejects(
  () => client.listProjects(),
  (error) => error.name === 'ProjectListError' && /HTTP 404/.test(error.message),
  'Legacy 缺端点必须抛错，不得返回空数组',
);
```

该用例其余断言（`workspaceMode === 'legacy'`、`openDocument` 的 Legacy 身份格式）一字未改。

## 3. 失败响应矩阵（实现口径）

`request()` 的 JSON 降级策略**未改**（解析失败时 body 为 `{}`）。判定收敛在
`parseProjectList()`（`client-api.ts:1370`）里，顺序即优先级：

| # | HTTP | body | 判定 | 结果 |
|---|---|---|---|---|
| 1 | 200 | `{status:'APPLIED', projects:[…]}` 且条目合法 | 全部通过 | 返回数组（顺序与字段保留，`reason` 仅在存在时补上） |
| 2 | 200 | `{status:'APPLIED', projects:[]}` | 全部通过 | 返回 `[]`（**合法空列表**） |
| 3 | 404 | `{status:'REJECTED', errorCode:'ERR_COMMAND_UNSUPPORTED'}` | `httpStatus !== 200` | 抛 `ProjectListError('项目列表请求失败（HTTP 404）')` |
| 4 | 500 | 错误 JSON | 同上 | 抛（HTTP 500） |
| 5 | 502 | HTML | `request()` 解析失败 → body `{}`；先命中 `httpStatus !== 200` | 抛（HTTP 502） |
| 6 | 200 | 非 JSON | body `{}` → `status !== 'APPLIED'` | 抛「未被 Host 确认」 |
| 7 | 200 | `{status:'APPLIED'}` | 缺 `projects` | 抛「缺少 projects 数组」 |
| 8 | 200 | `projects: {}` | 非数组 | 抛同上 |
| 9 | 200 | 条目缺 `name` / `status` 非枚举 / `projectId` 空串 / `null` / 字符串 | 条目校验 | 抛「第 N 项结构非法」 |
| 10 | 200 | `{status:'REJECTED', projects:[…]}` | `status !== 'APPLIED'` | 抛「未被 Host 确认」 |
| 11 | — | 连接被拒 / 超时 | `fetch` 抛错 | 原样冒泡（**不吞、不转 `[]`**） |

错误对象只携带 `httpStatus` 与 `errorCode`（`ProjectListError`），**从不回传 `body.message`**：
那是服务器原文，可能包含本机绝对路径。`T3E6-A12` 用一个把 `C:\Users\…\secret` 塞进 message
的响应证明这一点（断言错误串里既无该路径、也无盘符形态、也无 `secret`）。

## 4. 调用点审计（四个真实调用处）

| 调用点 | 现状 | 抛错后行为 | 需要改吗 |
|---|---|---|---|
| `workspace-load.ts:234`（`loadWorkspace`） | 已有 `try/catch` → `NOTICE('无法读取项目列表：请检查 --workspace 配置')` + `return null` | 整条加载链失败；**不派发 `SET_PROJECTS`**，因此 `verifiedProjects` 不会拿到空 ids | 否 |
| `workspace-load.ts:367`（`refreshProjectStatuses`） | 已有 `try/catch` → `return null` | 不派发 `SET_PROJECTS`，界面项目表保持原值 | 否 |
| `add-project.ts:212`（`settleApplied`） | 已有 `try/catch` → `unsynced = '项目已注册，但读取项目列表失败'` → 返回 `registered-unsynced` | Host 已 APPLIED 的事实被保留，只是界面未同步 | 否 |
| `add-project.ts:403`（`createResyncRunner`） | 已有 `try/catch` → `{ok:false, message:'仍然无法连接本地服务…'}` | 不 `onProjects`，不继续读根层 | 否 |
| `remove-project.ts:175`（`reconcileUnknown`） | 已有 `try/catch` → 注释写明"刷新失败也照样返回 unknown" | 不 `onProjects`，不回填任何项目表 | 否 |

`DocumentActionsContext.tsx:782` / `:1013` 只是把 `liveClient.listProjects()` 透传给端口，
**没有自己处理返回值**，因此不需要改（抛错由上面的端口消费方接住）。

**结论：生产代码只需要改 `client-api.ts` 一个文件。** 所有调用方本来就把异常当成
"这次读取失败"，只是以前永远拿不到异常。这也是本轮没有扩大改动范围的原因。

- 不会产生未处理的 Promise rejection：四条调用链都在 `try/catch` 内 `await`；
  Provider 侧只在端口实现里透传，不裸调。
- 不会把失败派发为 `SET_PROJECTS([])`：`T3E6-B1b` 直接断言失败路径的 action 列表里
  没有任何 `SET_PROJECTS`。
- 添加成功但刷新失败 → 仍是 `registered-unsynced`（`T3E6-C2`）。
- 移除结果未知 + 刷新失败 → 仍是 `unknown`（`T3E6-C3`），不会变成"已移除"。
- 真实空列表不受影响（`T3E6-A2` / `T3E6-B2`）。

## 5. 为什么这条修复能保住数据（因果链，用真实模块验证）

```
/api/projects 502
  → 旧：listProjects() = []
  → loadWorkspace 成功返回 projects: []
  → Provider 登记 verifiedProjects = { workspaceKey: K, ids: [] }
  → aliveForWrite(...) = { kind:'trusted', ids: ∅ }
  → partitionMarks(multi, trusted): 每个 projectId ∉ ∅ 的标记 → drop
  → 计划 marks: [] → 写空记录 → 用户的未保存提示被清空（且报告 status:'written'）
```

`T3E6-B4` 就是这个链条的可执行版本（**对照组**，用来证明"必须抛错"而不是"抛错更好看"）：
同一份提示来源、同一条真实 `writeMarksIfAllowed` 调用，只把 `alive` 换成 `{trusted, ∅}`，
结果 `droppedByPolicy === 2`、记录被清空。修复后这条路走不到，因为加载链在
`listProjects()` 就断了（`T3E6-B3`：`status === 'alive-unknown'`、零 `setItem`、零 `removeItem`、
三个标记键逐字节不变）。

## 6. 红测 / 绿测（如实区分）

**红测**（把 `client-api.ts` 还原成父提交 `5dbf4c5` 的实现，套件不变）：

```
# tests 21   # pass 9   # fail 12
```

失败的 12 项：`A3 A4 A5 A6 A7 A8 A9 A10 A12`、`B1`、`B1b`、`B3`。
**本来就通过的 9 项**：`A1 A2`（正常/空列表）、`A11`（网络断开本来就抛）、`B2`（合法空列表）、
`B4 B5`（对照组，钉的是 `partitionMarks` / writer 的既有语义）、`C1 C2 C3`（三条调用链本来就
`try/catch`）。这 9 项是**护栏**，不是"我改绿了它们"——报告不做美化。

**绿测**（修复后）：

```
# tests 21   # pass 21   # fail 0
```

## 7. 变异测试（4 个定向探针）

脚本：`run_3e6_mutations.py`；每个探针前用**原始字节**覆盖 `client-api.ts`，跑完立即还原并按
SHA-256 校验（`restored=True`）。收尾 `final sha … match=True`。

| 探针 | 变异 | 结果 | 咬住的用例 |
|---|---|---|---|
| M1 | `if (httpStatus === 502) return [];`（恢复旧行为） | **BITTEN** | A5、B1、B1b、B3 |
| M2 | `if (httpStatus === 404) return [];` | **BITTEN** | A3 |
| M3 | `if (body.status === undefined) return [];`（把解析失败当空列表） | **BITTEN** | A5、A6、B1、B1b、B3 |
| M4 | 删掉 `status !== 'APPLIED'` 守卫 | **BITTEN** | A10 |

没有 SURVIVED。M1/M3 额外咬住 B 组是**预期内的**（B 组正是沿着这条失败链验证数据保护），
不属于"一个探针咬得越多越好"的包装。

## 8. 冻结模块 SHA 对照

| 文件 | 起始 | 收尾 | 一致 |
|---|---|---|---|
| `unsaved-marks.ts` | `c965f42f…cbd515` | 同左 | ✅ |
| `unsaved-mark-plan.ts` | `b3d9b300…7cf9e6` | 同左 | ✅ |
| `unsaved-mark-writer.ts` | `4cefe3de…92cfe3` | 同左 | ✅ |
| `unsaved-mark-runtime.ts` | `1ebe6590…3073f3` | 同左 | ✅ |
| `workspace-write-gate.ts` | `317523cf…766891` | 同左 | ✅ |
| `workspace-persistence.ts` | `3f876ce1…c0c553` | 同左 | ✅ |
| `workspace-restore.ts` | `a6254b4c…1cfca3` | 同左 | ✅ |
| `autosave-notice.ts` | `02a5d241…1bbdec` | 同左 | ✅ |
| `project-runtime.ts` | `3f702512…24ac93d` | 同左 | ✅ |
| `server.ts` | `360d33a9…6cccc2` | 同左 | ✅ |
| Suite 126 / 127 / 128 | `829d3af9…` / `16658435…` / `4b55fb77…` | 同左 | ✅ |
| Suite 129 / 130 / 131 | `1c23a6a8…` / `b9cd31cd…` / `edf87a1a…` | 同左 | ✅ |

本轮**未修改**：Host（`server.ts` / `project-runtime.ts`）、V1 持久化、标记三件套、
autosave、restore、Suite 126–131。未新增 `/api/workspace/state`、未新增
`verified-projects.ts`、未实施 TASK-3E-1～3E-5。

## 9. 门禁

| 检查 | 结果 |
|---|---|
| Suite 126 | 70 / 70 |
| Suite 127 | 75 / 75 |
| Suite 128 | 62 / 62 |
| Suite 129 | 33（32 pass + 1 todo，未改） |
| Suite 130 | 31 / 31 |
| Suite 131 | 16 / 16 |
| **Suite 132（新增）** | **21 / 21** |
| `npm run test:p0` | **2174 tests / 2171 pass / 0 fail / 2 skip / 1 todo**（较 TASK-3D-R1 的 2153 增加 21） |
| `npm run typecheck` | 通过 |
| `npm run typecheck:apps` | 通过（shell + server） |
| `npm run build:shell` | 通过 |
| `git diff --check` | 通过 |

Suite 29 单独复跑：8 / 8。

## 10. 已知遗留问题（本轮不修，如实记录）

| 级别 | 项 | 说明 |
|---|---|---|
| P1 | `workspaceKey` 与项目列表仍来自**两次独立请求** | `/api/health` 先、`/api/projects` 后（`workspace-load.ts:158` / `:234`）。本轮只保证"列表读失败不会伪装成空集合"，**没有**解决"列表成功但 key 已过期"的时间差。真正的原子一致性需要 TASK-3E-1～3E-3（`GET /api/workspace/state`）。 |
| P1 | 其他列表型端点仍有同类降级 | `listResources()`（`client-api.ts:1447` 附近）仍把非数组返回 `[]`；`listTree` 有 `APPLIED` 判定。本轮按任务限定只改 `listProjects()`，不扩大范围。 |
| P2 | `verifiedProjects` 仍只有一处登记 | `DocumentActionsContext.tsx:1085`（`connectWorkspace`）。添加成功 / 移除成功 / resync / `switchMode` 之后仍不登记 → 带 `projectId` 的标记会停写到下一次完整加载（方向安全：`alive-unknown` 拒绝而不是误删）。属 TASK-3E-4。 |
| P2 | `check` 之后新增项目仍可能短暂不一致 | 与本轮无关，属 TASK-3E-5 的跨窗口矩阵。 |
| P2 | `store.write()` 两键非原子 | 属 TASK-3D-R1 已记录项，本轮未碰。 |

## 11. 未验证 / 未宣称

- 未跑浏览器验证：本轮是纯客户端返回值判定 + Node 内真实 HTTP 桩，没有 UI 可观察变化。
- 未验证真实 Host 在 502 场景下的返回（Host 由 Node 自身 `sendJson`，正常路径不会 502；
  502 只会来自前置代理或进程崩溃）。桩服务器刻意模拟的是**代理层**的响应形态。
- 未改 `request()` 的 JSON 降级策略（任务书要求"除非有独立证据证明必须修改"）。
  证据表明不需要：所有需要区分的场景都能靠 `httpStatus` + `status` + 形状判定覆盖。

## 12. Git 交付

| 项 | 值 |
|---|---|
| 实施提交 | `9d14352`（完整哈希见 §13） |
| 证据提交 | 本文件所在提交 |
| 结束 HEAD | 推送后与 `origin/wip/ui-f03-b4-04-01-dr01-task3e-6-list-fail-closed` 一致 |
| 工作区 | 干净 |
| `main` | `79b99e5`，未改 |
| 合并 | 无 |

## 13. 提交链

| 用途 | 提交 |
|---|---|
| 实施（客户端 + 两个套件） | `9d143527138cd4487e494641ff1de00cf913e92d`（`fix(ui-f03-b4-dr01): fail closed on project list read failures`） |
| 证据（本报告） | 本文件所在提交（`docs(ui-f03-b4-dr01): add task3e-6 fail-closed evidence`） |
