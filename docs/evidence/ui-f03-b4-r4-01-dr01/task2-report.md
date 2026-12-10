# UI-F03-B4-R4-01-DR01 · TASK-2 交付证据（标记集合规划层）

## 1. Git 基线

| 项 | 值 |
|---|---|
| 起始分支 | `wip/ui-f03-b4-04-01-dr01-task1b-r1` |
| 父提交（指定） | `3fa1750b1c0ef16b76189335a9633a2fd077c2c2` |
| 实施分支 | `wip/ui-f03-b4-04-01-dr01-task2` |
| 实施提交 | `804ade0fec9037ae47eba56afaeb3ce79b9f1c5d` |
| 设计分支（未动） | `bc92a5d7aaaaf62bb7b6badef3681e4f94945b76` |
| `main`（未动） | `79b99e53ed218e06ece85c49af70d4cd2385ac3a` |

核验结果：起始工作区干净、`HEAD == origin/wip/...-task1b-r1`、`main == origin/main`。

## 2. 文件变更

| 文件 | 变更 | 说明 |
|---|---|---|
| `apps/shell/src/state/unsaved-mark-plan.ts` | **新增**（632 行） | 规划层本体，纯函数、零存储写入 |
| `tests/suites/128-dr01-unsaved-mark-plan.test.ts` | **新增**（837 行，45 项） | 计划层 + 与 TASK-1 写入层的纯集成 |
| `apps/shell/src/state/unsaved-marks.ts` | **未改** | `git diff --quiet` 通过，与父提交逐字节相同 |
| `tests/suites/126-*.ts` / `127-*.ts` | **未改** | 同上，70 / 73 项原样保留 |

## 3. 实际接口

```ts
// 来源收集
export interface PlanTabLike { mode: 'live'|'demo'; projectId: string|null; path: string;
  dirty?: boolean; saving?: boolean; documentState?: string; hadUnsavedChanges?: boolean }
export interface PlanHintLike extends UnsavedMark { readonly mode?: 'live'|'demo' }
export interface MarkHintPort {
  unsavedHints(): readonly PlanHintLike[];
  unclaimedBatch(): { workspaceKey: string|null; tabs: readonly PlanTabLike[] };
  pendingTabs(): readonly PlanTabLike[];
}
export function collectMarkSources(state: PlanStateLike, port: MarkHintPort): MarkSources

// 模式分流
export type AliveProjects = { kind: 'trusted'; ids: ReadonlySet<string> }
                            | { kind: 'unknown'; reason: 'loading'|'unavailable'|'incomplete' };
export function partitionMarks(pool, mode: WorkspaceMode, alive: AliveProjects): MarksSplit
// MarksSplit = { eligible, mismatch, drop, deferred }

// 集合规划 / 保留账 / 收缩
export function planMarkSet(args: PlanMarkSetArgs): MarkPlan
export function accountRetention(args: {...}): MarkRetention
export function fitToBudget(plan: MarkPlan, encodeLen: (marks, carry) => number): MarkPlan
export function measureMarksLength(workspaceKey, marks, carry, degraded?): number
export function toMarksPayload(plan: MarkPlan): MarksPayload

// 快照合并
export function mergeUnsavedMarks(snapshot: PersistedWorkspaceV1, marks): MergeResult
```

`MarkPlan` 除 R7 的 `marks / carry / presentationDegraded / retention / retentionInput / counts` 外，新增
`refused`、`tooLarge`，以及四个**进程内**字段 `protectedIds` / `shrinkOrder` / `overflowIds` / `modeMismatchIds`
（供 `fitToBudget` 判断"哪些能收缩、哪些是脏标签、哪些是模式不匹配"）。它们与 `retentionInput` 一样**不序列化**，
`T2-E4` 断言落盘原文不含 `retention` / `retentionInput` / `counts`。

## 4. 七项实施内容与代码位置

| 任务 | 实现 | 位置 |
|---|---|---|
| 2A 来源收集 | `collectMarkSources` | `unsaved-mark-plan.ts:127` |
| 2B 模式分流 | `partitionMarks` + `AliveProjects` | `:185` / `:197` |
| 2C 预算与规划 | `planMarkSet` | `:363` |
| 2D 保留账 | `accountRetention` | `:259` |
| 2D 容量收缩 | `fitToBudget` / `measureMarksLength` | `:462` / `:528` |
| 2C→写入接缝 | `toMarksPayload` | `:547` |
| 2E 快照合并 | `mergeUnsavedMarks` | `:580` |

要点：

- **dirty 全量优先**：`planMarkSet` 先分流再全量放入 `marks`，**没有任何 `slice`**；`histBudget = min(MAX_HINTS, max(0, MAX_MARKS - dirty.length))` 只压历史提示。
- **全局去重**：`marks` 内部、`carry` 内部、`marks` 与 `carry` 之间都按 `identityOf` 去重（`inMarks` 过滤 carry 池）。
- **carry 回流**：`storedCarry ∪ adoptedCarry` 先重新走一次 `partitionMarks`，符合当前模式的回流到 `historical` 尾部，再参与预算。
- **保留账按唯一身份**：`accountRetention` 用 `seen` 去重，`retained + droppedByPolicy + lost === 唯一候选数`。
- **收缩顺序固定**：历史提示尾部 → carry（仍保留）；carry 满且仍超字节 → 从 carry 尾部丢弃（这才是 `lost`）；脏标签与回流条目的身份在 `protectedIds` / `shrinkOrder` 里被排除。
- **收缩后重算**：`fitToBudget` 用 `retentionInput.candidates` 重新跑 `accountRetention`，并重算 `counts` / `presentationDegraded`。

## 5. 与 R7 的必要偏差

| # | R7 | 本轮 | 理由 |
|---|---|---|---|
| 1 | `partitionMarks` 三桶 | 增加 `deferred` 桶 | R7 用 `alive.has(projectId)` 在项目列表**未加载**时会把条目判成"项目已移除"→ drop，等价于生成破坏性空计划。本轮把"成员未知"单独分桶，`planMarkSet` 见到 `deferred` 直接 `refused:'alive-unknown'`（`retention.lost = 候选数`），写入口径为 `capacity` 拒写 |
| 2 | `collectMarkSources` 对 hints 读 `h.mode` | `PlanHintLike.mode?` 显式可选 | R7 的 `MarkHintPort.unsavedHints()` 声明为 `UnsavedMark[]`（没有 `mode`），却在其实现里读 `h.mode`——类型偏差。这里把字段写进输入类型，保持"demo 不参与"的原意 |
| 3 | `alive: ReadonlySet<string>` | `AliveProjects` 可辨识联合 | 同上：把"可信度"变成类型级前置条件，而不是调用方约定 |
| 4 | `MarkPlan` 六字段 | 追加 `refused` / `tooLarge` / 四个进程内字段 | 拒写必须可判定；收缩需要知道脏标签与回流条目 |
| 5 | `fitToBudget` 用真实 `buildRecord` 测长 | `measureMarksLength` 用同形状 JSON（跳过 `digestOf`） | `digestOf` 对每条字节做 BigInt 运算，1MB × 48 轮会把套件拖到 21s；改后 0.75s。长度一致性由 `T2-D9` 用真实写入字节钉住（相等断言） |
| 6 | `accountRetention` 私有 | 导出 | 任务清单要求独立实现 + 独立测试 |
| 7 | `MarkRetention` 仅四字段 | 保持四字段 | 不引入 `notRetained` 别名 |

未实现（按任务禁止范围）：`AutosaveOptions.marks`、`writeMarksIfAllowed`、Provider / restorer / TrashContext、`seedSources`、
迁移调度与事务删除、隔离期单调写、UI NOTICE、V1 结构变更。

## 6. 测试矩阵（R7 分配给 TASK-2 的义务）

| 测试 | TASK-2 覆盖点 | 用例 |
|---|---|---|
| **T4** 同格两份脏 | 两条、顺序 = `state.tabs` 顺序 | `T2-A1` |
| **T5** 只保存其中一份 | 另一份仍在（身份去重后互不影响） | `T2-A2` / `T2-C3` |
| **T28** 24 标签 + 3 标记 | 前 24 并入快照、后 3 进 `overflow`、`tabIndex` 不动 | `T2-F3` / `T2-F1` |
| **T37** 只有 `hadUnsavedChanges` 进集合 | pending 不等于 dirty；unclaimed 绑 key | `T2-A6` / `T2-A5` / `T2-A7` |
| **T42** 预算表与拒写 | marks/carry/lost 逐行、脏标签不裁 | `T2-C6` / `T2-C2` / `T2-C8` |
| **T44** Legacy↔Multi 分流 | null 不进 Multi、mismatch 进 carry | `T2-B1` / `T2-B2` / `T2-B4` / `T2-C4` |
| **T48** 只有 carry 的记录 | 记录仍存在、指针不动 | `T2-C10` |
| **T50** carry 单独变化也要写盘 | 计划侧：carry-only → 非空集合 → 不删记录（**prune 本体留给 TASK-8**） | `T2-C10` |
| **T51** 消费后 carry 不被抹掉 | 计划侧：`marks` 空 + `carry` 非空仍是写入集合 | `T2-C10` |
| **T52** `MAX_HINTS` 五组 | 96/97、24+96/97/120、`notDisplayed`/`notRetained` 分开 | `T2-C1` / `T2-C6` / `T2-C3` |
| **T53** 跨 key 不认领 | `unclaimedBatch.workspaceKey !== 当前 key` → 一条不进 | `T2-A5` / `T2-A7` |
| **T61** 200 脏 + 120 历史 | `histBudget=0`、`carry=48`、`lost=72`、`capacity`、`setItem` 0 次、三键逐字节不变 | `T2-C6` / `T2-C7` / `T2-E3` |
| **T86** 收缩后重算 | 收缩前 `complete:true` → 收缩后 `false`、`capacity` 拒写、`tooLarge` | `T2-D3` / `T2-D4` / `T2-D6` |

需要真实运行时才能证明的部分（NOTICE 次数与文案、`hints` 替换、`openDocument` 计数、prune 端口、消费门禁）
明确留给 TASK-3 / TASK-5 / TASK-6 / TASK-8，本轮不以纯测冒充。

## 7. 保留账样例（八行预算表，`T2-C6` 逐行断言）

| dirty | historical | marks | carry | lost | complete | 备注 |
|---|---|---|---|---|---|---|
| 0 | 96 | 96 | 0 | 0 | true | `histBudget=96` |
| 0 | 97 | 96 | 1 | 0 | true | 第 97 条进 carry |
| 24 | 96 | 120 | 0 | 0 | true | 常态上限 |
| 24 | 97 | 120 | 1 | 0 | true | 溢出 1 |
| 24 | 120 | 120 | 24 | 0 | true | 溢出 24 全进 carry |
| 200 | 0 | 200 | 0 | 0 | true | `MAX_MARKS` 不是脏标签天花板 |
| 200 | 96 | 200 | 48 | 48 | **false** | `capacity` 拒写（`T2-C7` 逐字节验证） |
| 200 | 120 | 200 | 48 | 72 | **false** | 同上 |

`T2-C7` 对最后两行执行真实 `writeMarksForAutosave`：`record.ok === false`、`reason === 'capacity'`、
`storage.writes === 0`、`storage.removes === 0`，记录键 / 指针键 / 日志键的原始字节与写入前**完全相同**。

## 8. 与 TASK-1 写入层的集成验证

| 用例 | 断言 |
|---|---|
| `T2-C8` 512 / 513 | 512 条 → `ok:true`；513 条 → `'too-many'` 且 `writes === 0` |
| `T2-C9` carry 超限 | `notRetained = 56` → `'capacity'`、0 次写 |
| `T2-C10` carry-only | 记录 `present`、`marks=[]`、`carry` 保留、`removeItem` 0 次 |
| `T2-D4` 收缩丢条 | `'capacity'`、0 次写（T86 ②） |
| `T2-D5` 仅脏超限 | `'too-large'`、0 次写（不被误报成 capacity） |
| `T2-E4` 载荷字段 | 落盘原文不含 `retention` / `retentionInput` / `counts` |
| `T2-E5` 拒写计划 | `refused:'alive-unknown'` → 写入口径 `capacity`、0 次写（**不存在可执行的空计划**） |
| `T2-D9` 字节口径 | `measureMarksLength === 真实 setItem 字符串长度` |

## 9. 红绿结果

- **红**：先写 Suite 128（44 项），在无模块状态下运行 → `ERR_MODULE_NOT_FOUND`（导入即失败），确认判据先于实现存在。
- **第一轮绿**：44 tests / 37 pass / 7 fail。7 项失败**全部是测试自身的算术/装配错误**，逐项修正（无一条靠放宽断言）：
  - A3/A5：unclaimed/pending 用例漏写 `hadUnsavedChanges: true`，被"pending 不等于 dirty"判据先挡掉；
  - C3：`shared` 身份在 dirty 与 historical 各出现一次 → 唯一候选是 5 条而非 4 条；
  - C9：`notRetained = 200 - 96 - 48 = 56`（我原本按 `200 - 48` 算）；
  - E3：`multi` 模式下 null 条目属 mismatch，改用 legacy + 一个已移除项目条目；
  - E6：`lost` 需要真的有一条既不保留也不按策略丢弃的条目；
  - F6：legacy 下 `p1` 不在可信集合会被 drop，改为 `trusted('p1')` 才留在 carry。
- **D 组两处测试设计修正**（不改判据强度）：
  - `T2-D1` / `T2-D8`：正常空间内 `marks+carry` 的最大字节（≈78 万）**本来就低于** `MAX_MARKS_LENGTH`，因此"移入 carry"这一步用真实路径不可达。改为注入受控编码器的纯逻辑测试（`marks*8000 + carry*100`），并把真实字节路径留给 `T2-D3`…`T2-D7`。
- **最终绿**：45 tests / 45 pass / 0 fail（0.75s）。Suite 126 = 70/70、Suite 127 = 73/73，两者文件与父提交逐字节相同。

## 10. 变异结果

模块 SHA-256（变异前 = 变异后，每次逐字节还原）：

```
dd83548d274e6ffb49e3d362548ab25a18833dee1a0dc84a9a17542abeb2df52
```

| 探针 | 变异 | 结果 | 咬住的用例 |
|---|---|---|---|
| T2-M1 | 收集阶段 `dirty.slice(0, MAX_MARKS)` | **BITTEN** | T2-A8 |
| T2-M2 | `planMarkSet` 对 marks 做 `slice(0, MAX_MARKS)` | **BITTEN** | T2-C1 / T2-C2 |
| T2-M3 | `histBudget = MAX_HINTS`（丢掉 dirty 压缩） | **BITTEN** | T2-C1 / T2-C6 |
| T2-M4 | 认领时不比较 workspaceKey | **BITTEN** | T2-A5 / T2-A7 |
| T2-M4b | 不校验 key 合法性（`null === null` 认领） | **BITTEN** | T2-A7 |
| T2-M5 | pending 不检查 `hadUnsavedChanges` | **BITTEN** | T2-A6 |
| T2-M6 | Multi 下 null 条目进 eligible | **BITTEN** | T2-B2 / T2-B4 |
| T2-M7 | 模式不匹配直接 drop | **BITTEN** | T2-B2 / T2-B4 |
| T2-M8 | `accountRetention` 去掉唯一身份去重 | **BITTEN** | T2-E6 |
| T2-M9 | `notRetained = 0`（carry 静默丢弃） | **BITTEN** | T2-C9 / T2-E3 |
| T2-M10 | `fitToBudget` 沿用收缩前 `retention` | **BITTEN** | T2-D3 / T2-D4 |
| T2-M11 | 超 `MAX_TABS` 的标记不 push 进 overflow | **BITTEN** | T2-F3 |
| T2-M12 | 项目成员未知时当作已移除（drop） | **BITTEN** | T2-B4 / T2-E5 |

**13 次单项/组合变异，13 次 BITTEN，0 SURVIVED。**

M4 首次运行时 **SURVIVED**：A5 里"其他工作区"的批次条目缺 `hadUnsavedChanges`，被另一层判据先过滤，跨 key 判据失去区分度。
按要求**不机械改装**，而是修装配（给该批次补 `hadUnsavedChanges: true`），使"跨 key"成为唯一判别条件；重跑 M4 → BITTEN，M4b 另行补出 `isWorkspaceKey` 缺失的判据。

历史 36 项探针（TASK-1B 10 + TASK-1A-R1 14 + TASK-1B-R1 12）未重跑：它们全部针对
`unsaved-marks.ts` 与 Suite 126/127，而这三个文件与父提交 `3fa1750` **逐字节相同**（`git diff --quiet` 通过），
判据结构与上次验收时完全一致。

## 11. 全量门禁

| 命令 | 实际结果 |
|---|---|
| Suite 126 | 70 tests / 70 pass / 0 fail |
| Suite 127 | 73 tests / 73 pass / 0 fail |
| Suite 128 | 45 tests / 45 pass / 0 fail |
| `npm run test:p0` | **2054 tests / 2052 pass / 0 fail / 2 skip**（退出码 0） |
| `npm run typecheck` | 退出码 0 |
| `npm run typecheck:apps` | 退出码 0 |
| `npm run build:shell` | 退出码 0 |
| `git diff --check` | 退出码 0 |

## 12. 遗留问题与后续阻断项

| 级别 | 项 | 归属 |
|---|---|---|
| P1 | 跨窗口唯一副本删除安全（读回检查不是原子事务） | TASK-7 |
| P1 | 首次指针失败的启动发现（本轮 `toMarksPayload` 只提供可检测的部分成功状态） | TASK-3 / TASK-4 |
| P1 | 旧 V1 `hadUnsavedChanges=true` 在标记已消费/清理后**不得复活**提示；本轮只做正向合并，**明确不宣称已解决** | TASK-5 / TASK-6 |
| P2 | 隔离期单调写仍停用 | TASK-3 |
| P2 | `superseded` 自动判定与链解析 | TASK-7 |
| P2 | `pruneMarks` 本体（T50 的写盘与 carry 清理） | TASK-8 |
| P2 | NOTICE 次数/文案、`hints` 替换、`openDocument` 计数等端到端断言 | TASK-3 / TASK-4 |

## 13. 运行时零接入证明

- 新模块只被 `tests/suites/128-dr01-unsaved-mark-plan.test.ts` 引用：
  `grep -rn "unsaved-mark-plan" apps/shell/src` 除自身外**无命中**。
- `unsaved-mark-plan.ts` 内无 `localStorage`、无 `setItem` / `removeItem`、无 React / DOM / Provider / Host 导入；
  从 `unsaved-marks.ts` 只引入常量、`MARKS_VERSION`、`identityOf` 与 `MarksPayload` 类型（不引入任何写接口）。
- 未改 V1 键、`PERSIST_VERSION`、`LAST_KEY`；未新增 `AutosaveOptions.marks`、`writeMarksIfAllowed`、
  `seedSources`、迁移调度或任何 UI 入口。

## 14. 停止条件

本轮只完成 TASK-2 计划层。**不启动 TASK-3，不宣布 DR01 整体完成**，等待 GPT 独立复审后停止一切代码修改。
