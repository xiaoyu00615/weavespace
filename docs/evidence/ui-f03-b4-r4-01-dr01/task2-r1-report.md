# UI-F03-B4-R4-01-DR01 · TASK-2-R1 交付证据（规划层四组缺陷收敛）

## 1. Git 基线

| 项 | 值 |
|---|---|
| 起始分支 | `wip/ui-f03-b4-04-01-dr01-task2` |
| 父提交（指定） | `7ee6395cbe0579547d51e040b759d5214087605f` |
| 实施分支 | `wip/ui-f03-b4-04-01-dr01-task2-r1` |
| 实施提交 | 修复 `c8dc240`（模块 + 套件）／证据 `a1255cb`（本报告） |
| 设计分支（未动） | `bc92a5d7aaaaf62bb7b6badef3681e4f94945b76` |
| `main`（未动） | `79b99e53ed218e06ece85c49af70d4cd2385ac3a` |

核验结果：起始 `HEAD == origin/...-task2 == 7ee6395`、工作区干净、`main == origin/main`。

## 2. 四组缺陷：根因 → 修复 → 咬住它的用例

### R1-01 预算前全局去重

**根因**：TASK-2 的 `histBudget` 用 `histSplit.eligible.length` 之前的 dirty 数来算，但
`freshHistorical` 没有排除 dirty 身份。24 条脏标签与 120 条历史的前 24 条是同一身份时，
预算仍按 `120 - 24 = 96` 发放，96 个名额里前 24 个被重复身份占掉，末尾 `marks` 再去重 →
实际只展示 **96** 条，而唯一身份本有 **120** 条。去重发生在预算**之后**，重复身份白吃预算。

**修复**（`unsaved-mark-plan.ts:394` 起）：
1. `dirtyIds` 先按身份占位；
2. `carriedIn` 先排除 `dirtyIds`（纵深防御）；
3. `historicalPool = dedupe([...historical, ...carriedSplit.eligible])` **再排除** `dirtyIds`
   —— 这是唯一权威去重点，位于 `histBudget` 切片之前；
4. 保留账输入改为 `rawCandidates`（四类来源的完整去重集合），不再用被过滤后的池。

**咬住**：`R1-01-A`（24+120 → 120 条全展示）、`R1-01-B`（24+145 → 120 marks + 25 carry，
并真实走一次 `writeMarksForAutosave`）、`R1-01-C`（与 storedCarry / adoptedCarry 重复时同样不挤占预算）。

### R1-02 来源身份独立绑定

**根因**：TASK-2 的 `unsavedHints()` 返回**扁平数组**，没有来源工作区身份，跨工作区的历史
hints 会被无条件认领；`pendingTabs()` 则复用 `unclaimedBatch()` 的 key 做门禁 —— pending
的实际来源与 unclaimed 批次无关，一旦 unclaimed 批次终结（key 变 null 或批次清空），
pending 一并丢失；反过来 unclaimed key 恰好匹配时，又会认领不属于它的 pending。

**修复**（`:113` `KeyedBatch`、`:119` `MarkHintPort`、`:147` `collectMarkSources`）：
- `unsavedHints(): readonly KeyedBatch<PlanHintLike>[]` —— 历史 hints 按来源分组；
- `pendingBatch(): KeyedBatch` —— pending 的**独立**身份；
- 统一 `owns(batch)`：`ownKey` 合法 **且** 批次 key 合法 **且** 相等才认领；`null === null` 永不认领；
- pending 的字段判据（`mode === 'live'`、`hadUnsavedChanges === true`）不因身份独立而放宽。

**咬住**：`R1-02-A`（跨 key 批次一条不进）、`R1-02-B`（unclaimed 终结后 pending 仍可收集）、
`R1-02-C`（pending 不借用 unclaimed 身份）、`R1-02-D`（同一身份跨来源只算一次）、
`R1-02-E`（身份独立不放宽 `hadUnsavedChanges`）。

### R1-03 拒绝计划不得变成可写空集合

**根因**：`toMarksPayload` 无条件返回载荷，是否可写完全交给写入层的 `retention.lost > 0`。
`invalid-mode` + **零候选**时 `lost === 0`、`complete === true`；`alive-unknown` 且候选全部
落在 `deferred` 时 `marks` 为空 —— 两种情况都会产出"`marks: []` + `complete: true`"的
所谓合法空集合，写入层照章删除既有记录：**身份不可判定被翻译成了破坏性删除**。

**修复**（`:602`）：`toMarksPayload` 改为可辨识联合
`{ ok: true; payload } | { ok: false; reason: PlanRefusal }`，合法性**只看 `refused`**，
不靠虚增 `lost`、不伪造候选；`refused` 的计划在类型上就拿不到载荷。同时把 `refusePlan`
的保留账输入从 `dirty + historical` 扩到四类来源，`carry-only` 的拒绝计划也有完整账。

**咬住**：`R1-03-A`（非法模式 + 零候选：`storage.writes === 0`、`removes === 0`，
记录键与指针键原样不变）、`R1-03-B`（carry-only 拒绝计划 `retentionInput` 完整）、
`R1-03-D`（`alive-unknown` 且候选全在 deferred → 拒写）、`T2-E5`（`marks` 为空的拒绝计划
同样拿不到载荷），以及对照组 `R1-03-C`（**合法**空计划仍按 TASK-1 契约删除空记录 ——
拒绝与合法清空必须严格区分）。

### R1-04 收缩计数与长度口径

**根因（两处）**：
1. `fitToBudget` 的 `historicalOverflow` 只数"此刻仍在 carry 里"的溢出身份。收缩把 carry 从
   尾部弹出后，已经发生过的溢出计数**凭空减少**（`lost` 反而变大），违反"溢出按唯一身份记账"。
2. `measureMarksLength(degraded = true)` 的注释称 "true 比 false 多 1 字符" —— 事实相反：
   `"true"` 是 **4** 字符、`"false"` 是 **5** 字符。默认取 true 等于**低估 1 字节**，
   恰好把最需要保守的预算判定放在不保守的一侧。

**修复**（`:499` / `:574`）：
- `historicalOverflow = overflowUniverse.length`（溢出身份集合，与"是否仍被保留"解耦）；
- `fitToBudget` 回写 `overflowIds: overflowUniverse`，使计划自描述，二次收缩不会丢账；
- `carried` 改用 `inCarry.size`、`notDisplayed` 改用 `notDisplayedIds.size`（归一化，见 §6 M8）；
- `measureMarksLength` 默认 `degraded = false`（较长、保守），并在注释里写明适用范围是
  普通 `txn: null` 写入，迁移事务长度由写入层序列化兜底。

**咬住**：`R1-04-A`（200+120 收缩前后计数稳定 + `capacity` 拒写 0 次写）、
`R1-04-B`（移入 carry 又被弹出的条目仍计入溢出）、`R1-04-C`（无需收缩时统计完全不变）、
`R1-04-D`（二次 `fitToBudget` 幂等）、`R1-04-E`（`false` 比 `true` 长 1 字符，默认必须取 `false`）。

## 3. 文件变更

| 文件 | 变更 | 行数 | SHA-256 |
|---|---|---|---|
| `apps/shell/src/state/unsaved-mark-plan.ts` | 修改（+112 / −51） | 693 | `b3d9b300d68900f14cd26b7670168d6aaeea7ac53913c79bd777c1289b7cf9e6` |
| `tests/suites/128-dr01-unsaved-mark-plan.test.ts` | 修改（+396 / −33，62 项） | 1200 | — |
| `apps/shell/src/state/unsaved-marks.ts` | **未改** | 1198 | `27dfc508ce243628e711c4a37adf3d12510ee4ec4a370b9662b1075457ef20c2` |
| `tests/suites/126-dr01-unsaved-marks-storage.test.ts` | **未改** | — | `829d3af9a329ff8890d321d61ef3f9c9e9d9a409cb4e651591dd67c6b58d7873` |
| `tests/suites/127-dr01-unsaved-marks-write.test.ts` | **未改** | — | `e703e055f7929375da6a4c633064d85788266ce701ba3a0c19a60a23d16900c1` |

冻结核验：`git diff 7ee6395 -- <上述三个文件>` 输出为空（逐字节相同）；`unsaved-marks.ts`
的 SHA 与 TASK-1B-R1 验收值 `27dfc508…20c2` 一致。

## 4. 接口变化（仅规划层内部契约）

```ts
export interface KeyedBatch<TTab = PlanTabLike> { workspaceKey: string | null; tabs: readonly TTab[] }

export interface MarkHintPort {
  unsavedHints(): readonly KeyedBatch<PlanHintLike>[];  // 原：readonly PlanHintLike[]
  unclaimedBatch(): KeyedBatch;
  pendingBatch(): KeyedBatch;                          // 原：pendingTabs(): readonly PlanTabLike[]
}

export function toMarksPayload(plan: MarkPlan):
  | { ok: true; payload: MarksPayload }
  | { ok: false; reason: PlanRefusal };                // 原：MarksPayload

export function measureMarksLength(key, marks, carry, degraded = false): number;  // 原默认 true
```

这三个签名都**没有运行时调用方**：`grep -rn "unsaved-mark-plan" apps/shell/src` 除模块自身外零命中。
`workspace-restore.ts` 里的 `unsavedHints() / pendingTabs()` 属于既有 restorer 契约
（`PersistedTab`），与本轮 `MarkHintPort`（`PlanTabLike` / `KeyedBatch`）没有实现或调用关系，
本轮未改动它们（见 §9）。

## 5. 红绿

- **红**（可复现）：把 `unsaved-mark-plan.ts` 还原为父提交 `7ee6395` 版本、保留新套件 →
  **62 tests / 34 pass / 28 fail**。28 条失败中：
  - **15 条**是 R1-01/02/03/04 的新判据本身（唯一的两个例外见下）；
  - **13 条**是 TASK-2 旧用例因端口签名迁移而红（`T2-A3…A6`、`T2-C7…C10`、`T2-D4/D5/D9`、`T2-E4/E5`），
    旧用例里 `pendingTabs` → `pendingBatch`、`payloadOf` 取 `ok:true` 分支，属**预期迁移**，
    不是判据放宽。
  - 两个 R1 用例在旧实现下**本来就绿**，作为对照组保留：`R1-01-C`（旧代码已用 `inMarks` 过滤 carry，
    与 dirty 重复的 carry 不挤占预算）、`R1-03-C`（旧代码"合法空计划照样删记录"，正是必须保住的行为）。
- **绿**：62 tests / **62 pass / 0 fail**（1.09s）；Suite 126 = 70/70、Suite 127 = 73/73。

## 6. 变异（12 探针：9 BITTEN / 3 等价存活）

模块变异前后 SHA 均为 `b3d9b300…7cf9e6`，每次探针后自动逐字节还原（脚本内 `sha_ok True`）。

| 探针 | 变异 | 结果 | 咬住 |
|---|---|---|---|
| R1-M1 | `historicalPool` 不再排除 dirty 身份 | **BITTEN** | R1-01-A / R1-01-B |
| R1-M1b | 回流 carry 不再排除 dirty 身份 | 等价存活 | — |
| R1-M1c | 两处排除同时移除 | **BITTEN** | R1-01-A / R1-01-B |
| R1-M2 | hints 批次不校验来源身份 | **BITTEN** | R1-02-A |
| R1-M3 | pending 借用 unclaimed 批次身份 | **BITTEN** | R1-02-B/C/D/E |
| R1-M4 | 当前 key 不校验合法性 + `owns` 去掉 `isWorkspaceKey` | **BITTEN** | T2-A7 |
| R1-M4c | `owns` 单独去掉 `isWorkspaceKey` | 等价存活 | — |
| R1-M5 | 拒绝计划仍产出载荷（回到 TASK-2 行为） | **BITTEN** | T2-E5 / R1-03-A/B/D |
| R1-M6 | `historicalOverflow` 只数仍在 carry 的条目 | **BITTEN** | R1-04-A / R1-04-B |
| R1-M7 | `fitToBudget` 不回写 `overflowIds` | **BITTEN** | R1-04-D |
| R1-M8 | `notDisplayed` 用求和而非集合大小 | 等价存活 | — |
| R1-M9 | `degraded` 默认 `true` | **BITTEN** | R1-04-E |

**三个存活探针均为可证明的等价变异，不是判据缺口**（按项目惯例如实记录，不夸大判别力）：

1. **M1b**：`historicalPool` 在 `dedupe([...historical, ...carriedSplit.eligible])` 之后**同样**按
   `dirtyIds` 过滤，是唯一权威去重点；`carriedIn` 的过滤只影响 `carriedSplit` 的输入，被前者完全覆盖 →
   删除它不改变任何输出。保留它是纵深防御（分区与预算之间少一次耦合）。
2. **M4c**：`ownKey` 已被 `isWorkspaceKey` 收窄为非空合法 key，因此 `batch.workspaceKey === ownKey`
   成立时批次 key 必然合法 → `isWorkspaceKey(batch.workspaceKey)` 恒真。M4 之所以被咬住，是因为它
   **同时**去掉了 `ownKey` 的合法性收窄（`null === null` 才会认领），由 `T2-A7` 咬住。
3. **M8**：`overflowIds` 只来自 `partitionMarks` 的 `eligible` 桶，`modeMismatchIds` 只来自
   `mismatch` 桶；`partitionMarks` 对每个条目**恰好落一个桶**（`:235` 起），两者在构造上不相交，
   所以 `sum === size` 恒成立。这条改动是归一化，不是缺陷修复 —— 报告不把它算作有效判据。

## 7. 全量门禁

| 命令 | 实际结果 |
|---|---|
| Suite 126 | 70 tests / 70 pass / 0 fail |
| Suite 127 | 73 tests / 73 pass / 0 fail |
| Suite 128 | 62 tests / 62 pass / 0 fail |
| `npm run test:p0` | **2071 tests / 2069 pass / 0 fail / 2 skip**（退出码 0；较 TASK-2 的 2054 增加 17） |
| `npm run typecheck` | 退出码 0 |
| `npm run typecheck:apps` | 退出码 0 |
| `npm run build:shell` | 退出码 0（`dist/assets/index-DeEhJSwU.js` 568.58 kB，仅有既存 chunk 体积警告） |
| `git diff --check` | 退出码 0 |

## 8. 与 TASK-1 写入层的集成（本轮未改写入层，复查仍成立）

| 用例 | 断言 |
|---|---|
| `R1-01-B` | 120 marks + 25 carry 的真实写入 `ok:true`（预算修复后仍可落盘） |
| `R1-03-A/B/D` | 拒绝计划 `writes === 0` / `removes === 0`，记录键（`R1-03-A` 另含指针键）原样不变 |
| `R1-03-C` | 合法空计划仍删除空记录（不被"拒写"误伤） |
| `R1-04-A` | 收缩后 `capacity` 拒写、`setItem` 0 次 |
| `T2-D9`（保留） | `measureMarksLength` 与真实 `setItem` 字符串长度相等 |

## 9. 运行时零接入证明

- `grep -rn "unsaved-mark-plan" apps/shell/src`：除模块自身外**零命中**（退出码 1）。
- 模块内无 `localStorage` / `setItem` / `removeItem` / React / DOM / Provider / Host 调用
  （唯一命中是文件头注释里的"不碰 localStorage"）。
- 未新增 `AutosaveOptions.marks`、`writeMarksIfAllowed`、`seedSources`、`Provider` / `restorer` /
  `TrashContext` 接入，未改 V1 键、`PERSIST_VERSION`、`LAST_KEY`。
- `workspace-restore.ts` / `DocumentActionsContext.tsx` 本轮**零改动**（不在 `git status` 中）。

## 10. 明确未解决（不宣称已解决）

| 级别 | 项 | 归属 |
|---|---|---|
| P1 | 跨窗口唯一副本删除安全（读回检查非原子事务） | TASK-7 |
| P1 | 首次指针失败的启动发现（`toMarksPayload` 只提供可判定状态，未接启动路径） | TASK-3 / TASK-4 |
| P1 | 旧 V1 `hadUnsavedChanges=true` 在标记已消费后**复活**提示；本轮只做正向合并 | TASK-5 / TASK-6 |
| P2 | 隔离期单调写仍停用 | TASK-3 |
| P2 | `superseded` 自动判定与链解析 | TASK-7 |
| P2 | `pruneMarks` 本体（T50 的写盘与 carry 清理） | TASK-8 |
| P2 | `measureMarksLength` 对迁移事务 `txn` / `savedAt` 特殊长度的建模（由写入层序列化兜底） | TASK-7 |
| P2 | NOTICE 次数/文案、`hints` 替换、`openDocument` 计数等端到端断言 | TASK-3 / TASK-4 |

## 11. 与任务书的口径说明

- 任务书 R1-03 要求"拒绝计划不得变成可写空集合"。本轮在**类型层**落实（`ok:false` 联合），
  而不是靠 `lost > 0` 间接阻挡；`refused` 与 `tooLarge` / 写入层 `capacity` 语义分离，
  由 `R1-03-A…D` 分别钉住。
- 任务书 R1-04 提到"收缩计数稳定"。本轮只把 **溢出身份** 与 **保留结果** 解耦，
  `lost` 仍随实际丢弃增长（`R1-04-B`：溢出 48、lost 48 同时成立），两者不是互相抵消的计数。
- 探针数量从 10 提到 12（M1b/M1c/M4c/M8 为组合与等价性验证），结论按实测如实给出，
  未把 3 个等价存活包装成 BITTEN。

## 12. 停止条件

本轮只做 TASK-2-R1 四组缺陷收敛。**不启动 TASK-3，不宣布 DR01 整体完成**，
等待 GPT 独立复审后停止一切代码修改。
