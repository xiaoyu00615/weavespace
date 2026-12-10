# UI-F03-B4-R4-01-DR01 · TASK-3B / TASK-3B-R1 交付证据（Unsaved Mark Writer Core）

> 本轮实现**纯 TS 写入编排**：把 TASK-1 的存储写入与 TASK-2 的集合规划组合成唯一入口
> `writeMarksIfAllowed()`。**未接入 React / Provider / Autosave**，未添加 NOTICE。
> 复审后追加 **TASK-3B-R1**：端口异常安全（`port-failed`）与原子内存收敛（`replaceMarkState`），
> 见 §14。

## 1. Git 基线

| 项 | 值 |
|---|---|
| 起始 SHA（TASK-3B） | `5b5b9abfc4deff9ceaca9e4c9c2c0827f01b6e51` |
| 父提交（TASK-3B-R1） | `477c819c283783512f01929b8041256d042bc3ce` |
| 来源分支（R1） | `wip/ui-f03-b4-04-01-dr01-task3b-writer-core` |
| 实施分支（TASK-3B） | `wip/ui-f03-b4-04-01-dr01-task3b-writer-core` |
| 实施分支（TASK-3B-R1） | `wip/ui-f03-b4-04-01-dr01-task3b-r1-port-safety` |
| 实施提交（TASK-3B） | `c74a93aa235eb46260a89588823f4b28ad8a811a`（模块 + 测试 + 配额修正） |
| 证据提交（TASK-3B） | `07da01d96da0abe8d157c80019ae3cbdadda2040` |
| `main`（未动） | `79b99e53ed218e06ece85c49af70d4cd2385ac3a` |

起始核验：`HEAD` 精确等于指定 SHA；工作区与暂存区干净；`main == origin/main == 79b99e5`。


## 2. 文件 SHA 变化

| 文件 | 变更 | TASK-3B 后 SHA-256 | TASK-3B-R1 后 SHA-256 |
|---|---|---|---|
| `apps/shell/src/state/unsaved-mark-writer.ts` | 新增 → R1 修改（365 行） | `955307e1e289e39a1e9cdf7e38f65085c40607b4eface3a67d6ddf601b591296` | `4cefe3ded4539a5e6ae053e636176dacb44ea9ad776b3459390681a9ed92cfe3` |
| `apps/shell/src/state/unsaved-marks.ts` | 修改（+9 / −2，仅 §8 配额分类；R1 未动） | `c965f42f28912a74e2e6ae52b4a2ee3b659819490fdcf4650f3b32be15cbd515` | 同左 |
| `tests/suites/127-dr01-unsaved-marks-write.test.ts` | 修改（+31，2 项新用例；R1 未动） | `1665843542fa2116c1cfa0fb5d165f87a4a96686e612c37dd058c57be7677c74` | 同左 |
| `tests/suites/129-dr01-unsaved-mark-writer.test.ts` | 新增 → R1 修改（738 行，33 项：32 + 1 todo） | `e13fb4856a4cbe5f6af2024175a2441196f4fef5e1c17d793e1c59efc815060d` | `1c23a6a873f04742a4630a260592e12312336e5b7bff7ab25b079cb15c0ebf25` |
| `apps/shell/src/state/unsaved-mark-plan.ts` | **未改**（冻结） | `b3d9b300d68900f14cd26b7670168d6aaeea7ac53913c79bd777c1289b7cf9e6` | 同左 |
| `tests/suites/126-*.test.ts` | **未改**（冻结） | `829d3af9a329ff8890d321d61ef3f9c9e9d9a409cb4e651591dd67c6b58d7873` | 同左 |
| `tests/suites/128-*.test.ts` | **未改**（冻结） | `4b55fb776b2b193d4306208667c09984014ba0a1b72cb41b22ae26d8211b454b` | 同左 |
| `workspace-persistence.ts` / `workspace-write-gate.ts` | **未改**（冻结） | `939ef1e3…a50` / `317523cf…891` | 同左 |

## 3. 新模块职责

```
apps/shell/src/state/unsaved-mark-writer.ts
  writeMarksIfAllowed(state, port, options) → MarkWriterReport
```

| 导出 | 作用 |
|---|---|
| `MarkWriterState` | 编排所需最小状态投影：`mode` / `workspaceKey` / `workspaceMode` / `tabs`（`WorkspaceState` 结构兼容） |
| `MarkWriterPort extends MarkHintPort` | 复用 TASK-2 的三个来源方法（**不重定义批次协议**），追加 `adoptedCarry()` / `replaceMarkState()`（R1 起为**原子**提交） |
| `MarkStateSnapshot` | `{ hints, adoptedCarry }`：一次提交的两份内存状态 |
| `MarkWriterPortStage` | `hints` / `unclaimed` / `pending` / `adopted-carry`：端口失败阶段 |
| `MarkWriterOptions` | `storage`（`StorageLike \| null`）、`alive`（**显式依赖**）、`pointerProjects`（仅诊断） |
| `MarkWriterReport` | `status` / `reason` / `counts` / `record` / `pointer` / `pointerWrites` / `replaced` / `corrupt` / `plan` / `stage` |
| `writeMarksIfAllowed` | 唯一编排入口；失败一律以报告返回，**不抛异常**（含端口异常与收敛异常） |

设计取舍：

- **不复制任何存储或规划实现**：读旧记录只调 `readUnsavedMarks`，写入只调 `writeMarksForAutosave`，规划只调 `planMarkSet` / `fitToBudget` / `measureMarksLength` / `toMarksPayload`。
- **`alive` 必须显式传入**：编排层不从 `state.projects.length` 推断可信度（空列表既可能"没有项目"，也可能"还没加载"）。
- **`plan` 字段只用于诊断**：`MarkPlan` 的进程内字段（`protectedIds` / `shrinkOrder` / `overflowIds` / `modeMismatchIds`）与 `retentionInput` 一样**绝不序列化**；落盘内容完全由 `toMarksPayload` 决定。

## 4. Writer 调用链

```
writeMarksIfAllowed(state, port, options)
 ① state.mode !== 'live'            → skipped-demo（0 写入、0 内存更新）
 ② !isWorkspaceKey(workspaceKey)     → skipped-invalid-key（0 写入；不生成存储键）
 ③ readUnsavedMarks(storage, key)
      unavailable                     → unavailable（0 写入）
      invalid && !writable            → unreadable（0 写入，旧字节不动）
      invalid && writable             → 继续，但 storedCarry = []（不把无法验证的内容当旧条目）
      present                         → storedCarry = 记录里的 carry
      absent                          → storedCarry = []
 ④ collectMarkSources(state, guardedPort) + adoptedCarry()  ← 端口异常 → port-failed（0 写入、0 收敛）
      KeyedBatch 身份契约由 TASK-2 判定；异常**绝不**当成空集合
 ⑤ planMarkSet({dirty, historical, storedCarry, adoptedCarry, mode, alive})
 ⑥ fitToBudget(plan, (m, c) => measureMarksLength(key, m, c))
 ⑦ toMarksPayload(plan)
      ok=false                        → alive-unknown / invalid-mode（0 写入、不删旧记录、不动内存）
 ⑧ writeMarksForAutosave(storage, key, payload, {mode, projects}, {txn: null})
 ⑨ result.record.ok === true         → port.replaceMarkState({hints, adoptedCarry})  ← 一次原子提交
      收敛抛异常                      → written-sync-failed（磁盘不回滚、不向外抛）
    result.record.ok === false        → 内存一律不动
 ⑩ 报告：written / written-pointer-failed / written-sync-failed / port-failed / capacity /
          too-large / quota / guarded / transaction-conflict / verify-failed / delete-unconfirmed ...
```

关键点：

- **拒绝计划零写入**：`toMarksPayload` 返回 `ok:false` 时直接返回，**不构造载荷**（不会被误当成"空集合删除"）。
- **端口异常 ≠ 空集合**（R1）：任一来源方法或 `adoptedCarry()` 抛异常 → `port-failed`，`stage` 指出 `hints` / `unclaimed` / `pending` / `adopted-carry`；零写入、零内存更新，**不向外抛**。
- **指针失败 ≠ 记录失败**：`record.ok === true` 但 `pointer === 'failed'` 时仍执行原子收敛，报告状态为 `written-pointer-failed`（不是 `written`，也不是失败）。
- **内存收敛原子化**（R1）：`replaceMarkState` 一次提交 `{ hints, adoptedCarry }`；抛异常 → `written-sync-failed`，`record.ok` 仍为 true，**不回滚已落盘记录**。
- **旧记录不可解析但可重建**时（`invalid` + `writable`），不以空集合覆盖前先按正常流程重新规划；此时 `storedCarry` 取空——损坏记录里的 carry 无法验证，不能"装作旧条目"参与保留账（`T3B-I1` 钉住）。

## 5. 测试

### 5.1 Suite 129（33 项：32 pass + 1 todo）

| 组 | 用例 | 覆盖义务 |
|---|---|---|
| A | `T3B-A1` Demo 零写入（Live 记录逐字节不变） | 第 1 项 |
| A | `T3B-A2` 无效 key（null / 空 / 短 / 含空格 / 超长）零写入 | 第 2 项 |
| A | `T3B-A3` getItem 抛异常 → `unavailable` | 第 3 项 |
| A | `T3B-A4` `version:2` 记录 → `unreadable`，字节不变 | 第 4 项 |
| A | `T3B-A5` `storage === null`（隐私模式）→ `unavailable` | 第 3 项 |
| B | `T3B-B1` hints 来源 key 不匹配 → 一条不进 | 第 5 项 |
| B | `T3B-B2` null 来源不认领（不补造当前 key） | 第 6 项 |
| B | `T3B-B3` pending 独立身份：绑本 key 才认领 | 第 7 项 |
| B | `T3B-B4` pending 缺 `hadUnsavedChanges` 不认领 | 第 7 项 |
| C | `T3B-C1` alive unknown（multi）→ `alive-unknown`，记录不变 | 第 8 项 |
| C | `T3B-C2` trusted 空集合可丢弃 vs unknown 必须拒绝 | 第 9 项 |
| C | `T3B-C3` 24 dirty + 120 historical → 前 24 条全是 dirty | 第 10 项 |
| C | `T3B-C4` storedCarry 参与规划（legacy 项目条目留 carry） | 第 11 项 |
| C | `T3B-C5` adoptedCarry 回流 marks，内存 carry = 落盘 carry | 第 19 项 |
| D | `T3B-D1` 200 dirty + 120 historical → `capacity`，0 写、旧记录不变 | 第 12 项 |
| D | `T3B-D2` 拒绝计划零写入、内存不动 | 第 13 项 |
| D | `T3B-D3` moving 未收尾 → `transaction-conflict`，记录与日志不变 | 第 14 项 |
| D | `T3B-D4` `moving:corrupt` → `guarded`，三键逐字节不变 | 第 15 项 |
| D | `T3B-D5` `QuotaExceededError` → `quota`，旧记录不被覆盖 | 第 8 节修正 |
| E | `T3B-E1` 记录写入普通异常 → `unavailable`，hints / carry 不变 | 第 16 项 |
| E | `T3B-E2` 记录成功后才替换 hints，且等于落盘 marks | 第 17 项 |
| E | `T3B-E3` 指针失败但记录成功 → `written-pointer-failed` + 仍收敛 | 第 18 项 |
| E | `T3B-E4` 合法空集合：记录删除、指针清理、hints 收敛为空 | 第 13 项补充 |
| E | `T3B-E5` 指针待修复可观测（`pointerWrites === 1`，第二轮仍如实报告） | 第 18 项补充 |
| G | `T3B-G-hints` / `-unclaimed` / `-pending` / `-adopted-carry`：四路端口分别抛异常 → `port-failed` + `stage`，零写入零收敛 | R1 §2 P1 |
| G | `T3B-G5` 端口异常不向外抛出 | R1 §2 P1 |
| H | `T3B-H1` 一次 `replaceMarkState` 提交两份状态，内容等于落盘记录 | R1 §2 P1 |
| H | `T3B-H2` 收敛失败 → `written-sync-failed`：`record.ok` 保持 true、磁盘不回滚、不抛异常 | R1 §2 P1 |
| I | `T3B-I1` 损坏记录（invalid + writable）：carry 不进计划、按可信来源重写、`corrupt` 可见、收敛完整 | R1 §2 P2 |
| F | `T3B-F1` **todo**：R7 §4.4 步骤 0c 单调写未实现 | 第 20 项 |

测试使用**真实** `readUnsavedMarks` / `writeMarksForAutosave` / `planMarkSet` / `fitToBudget` /
`toMarksPayload`，只注入 `StorageLike` 与纯数据端口，没有测试专用实现。

### 5.2 结果

| 套件 | 结果 |
|---|---|
| Suite 126（未改） | 70 tests / 70 pass / 0 fail |
| Suite 127（+2） | **75 tests / 75 pass / 0 fail** |
| Suite 128（未改） | 62 tests / 62 pass / 0 fail |
| Suite 129（新增） | **33 tests / 32 pass / 0 fail / 1 todo**（R1 后；原 25 + 新 8） |
| `npm run test:p0` | **2106 tests / 2103 pass / 0 fail / 2 skip / 1 todo**（退出码 0；R1 前为 2098 / 2095） |
| `npm run typecheck` | 退出码 0 |
| `npm run typecheck:apps` | 退出码 0 |
| `npm run build:shell` | 退出码 0 |
| `git diff --check` | 退出码 0 |

### 5.3 红测先行

- 先写 Suite 129（25 项）→ 无模块时 `ERR_MODULE_NOT_FOUND`（导入即失败）。
- 实现 writer 后首轮：**21 pass / 3 fail**，失败全部是测试自身的判据问题，逐项修正（无一条靠放宽断言）：
  - `T3B-A4`：我原先把"读旧记录阶段结论"当成了写入层 `reason` —— 实现返回 `reason: null`、`status: 'unreadable'`，改断言以区分阶段；
  - `T3B-C2`：原先用 legacy 验证"unknown 必须拒绝"，但 TASK-2 在 legacy 下把项目条目判为 `mismatch`（进 carry）而不是 `deferred` —— **legacy 不需要成员集合**。改用 multi（这才是需要成员集合的模式）；
  - `T3B-D5`：TASK-1 尚未区分配额，`quota` 断言红——正是 §8 的驱动用例，随后修 TASK-1 转绿。

## 6. §8 配额错误分类修正（TASK-1 唯一授权改动）

`writeMarksRecord()` 的 `setItem` 异常分支：

```diff
-    } catch {
-      return failure('unavailable', false, false, intent.digest);
+    } catch (err) {
+      const name = (err as { name?: string } | null)?.name;
+      return failure(name === 'QuotaExceededError' ? 'quota' : 'unavailable', false, false, intent.digest);
     }
```

保留的不变量：

- 失败仍是 `wroteRecord: false` / `removed: false`（`setItem` 对单键是原子的，旧记录没被改写）；
- 零副作用：记录之外不碰指针、不碰日志；
- 指针写入策略、moving 日志协议、0c 单调写**均未改动**（`git diff` 只有这一个 hunk）。

配套测试（Suite 127）：

- `T1B-B4b` 配额异常 → `quota`，`wroteRecord === false`，旧记录逐字节不变，读回仍是 `old.md`；
- `T1B-B4c` 普通异常仍是 `unavailable`（两种原因互不串味）；
- 原有 `T1B-B4`（普通异常）保留未动。

## 7. 变异探针（10 次，全部 BITTEN）

每次探针前把两个文件都还原为原始内容，探针后逐字节还原（脚本内 `writer_ok / marks_ok = True`）。

| 探针 | 变异 | 结果 | 咬住 |
|---|---|---|---|
| M1 | 不检查 `mode === 'live'` | BITTEN | `T3B-A1` |
| M2 | 不校验 `workspaceKey` 合法性 | BITTEN | `T3B-A2` |
| M3 | 忽略"不可写 invalid" | BITTEN | `T3B-A4` |
| M4 | 用当前 key 给未绑定来源补身份 | BITTEN | `T3B-B2` |
| M5 | pending 借用 unclaimed 批次身份 | BITTEN | `T3B-B3` |
| M6 | 忽略传入的 `alive`（一律可信空集合） | BITTEN | `T3B-C1` / `C2` / `C4` / `D2` |
| M7 | 记录失败也收敛内存 | BITTEN | `T3B-E1` / `E2` + `C5` / `D5` |
| M8 | 指针失败伪装成 `written` | BITTEN | `T3B-E3` / `E5` |
| M9 | 绕过 `toMarksPayload` 的拒绝联合 | BITTEN | `T3B-C1` / `C2` / `D1` / `D2` |
| M10 | 配额异常回退成 `unavailable` | BITTEN | `T3B-D5` + `T1B-B4b` |

首轮运行 M10 时把 M9 的写入端改动带进了同一轮（脚本没有在每个探针前还原两个文件），
导致 M10 的失败列表混入 M9 的用例。修正脚本后重跑，**M10 只咬住 quota 两项** —— 如实记录这次
探针工具的缺陷，不把"混入"当成判别力。

### 7.1 TASK-3B-R1 定向变异（9 次，全部 BITTEN）

R1 脚本在每个探针开始前**独立还原**写入端文件（`writer.ts`），探针后逐字节还原（`RESTORED True`）。

| 探针 | 变异 | 结果 | 咬住 |
|---|---|---|---|
| N1 | `hints` 端口不设防（异常向外抛） | BITTEN | `T3B-G-hints` |
| N2 | `unclaimed` 端口不设防 | BITTEN | `T3B-G-unclaimed` |
| N3 | `pending` 端口不设防 | BITTEN | `T3B-G-pending` |
| N4 | `adoptedCarry` 端口不设防 | BITTEN | `T3B-G-adopted-carry` |
| N5 | 端口异常被当成空集合继续写 | BITTEN | 四个 G 用例 |
| N6 | 原子收敛不设防（异常中断调用方） | BITTEN | `T3B-H2` |
| N7 | 记录失败也收敛内存 | BITTEN | `T3B-E1` / `E2` / `H1` + `C5` / `D5` |
| N8 | 成功路径不再报告 `corrupt` | BITTEN | `T3B-I1` |
| N9 | 收敛拆成两次非原子提交 | BITTEN | `T3B-H1` + `C5` / `E2` / `I1` |

## 8. 与 R7 的差异

| # | R7 | 本轮 | 理由 / 归属 |
|---|---|---|---|
| 1 | §6.2 ③ 先 `flushMigrationJournal`，`blocks` 非空即跳过 | **未实现**；由 TASK-1 的 `transaction-conflict` 作为替身（moving 未收尾 → 拒写） | 迁移推进属于 TASK-7；替身只保证"不覆盖"，不保证"能推进" |
| 2 | §4.4 步骤 0b/0c：隔离期按 `commit.txn` 分两层，0c 允许单调写 | **0b 已有（更严：全拒）**，0c 未实现 | 需要 `RecordWriteOptions.journalQuarantined` + `'guarded-monotone'`；本轮禁止改 TASK-1 协议，`T3B-F1` 以 todo 记录 |
| 3 | §6.2 ⑧ 传 `{journalQuarantined}` | 不可能传（TASK-1 无此入参） | 同上 |
| 4 | §7.1 `adoptMarkHints` / `adoptCarry` / `finalizeUnclaimed` | **未实现**（端口只有 `adoptedCarry` / `replaceMarkState`） | 运行时没有 carry 认领入口；任务书明确"不实现 adoptCarry，不得虚构" |
| 5 | `unclaimedBatch()` 真实认领 | 端口透传，调用方给什么用什么（当前运行时给 `null` key） | 真实认领属 TASK-7；writer 不做兜底补造 |
| 6 | §6.2 失败时按原因发 NOTICE | 只返回结构化 `status` / `reason` | 任务书明确"Writer 不负责 React NOTICE"；NOTICE 留给 Provider 接入轮 |
| 7 | `aliveOf(state) = Set<projectId>` | 显式 `AliveProjects` 入参（`trusted` / `unknown`） | 编排层无法判断"列表是否已加载完整"，必须由调用方声明 |
| 8 | 隔离期把 `stored.marks` 并进 `historical`（单调写前提） | 未做（隔离期根本不写） | 这是 0c 的配套；没有 0c 就没有意义 |
| 9 | `MarksWriteReason` 只有 `guarded` | 报告把 `too-many` 归一为 `status: 'capacity'`，但 `reason` 保留原值 | 不合并原因，只统一状态分类 |
| 10 | §6.2 先 flush 再读记录；本轮先读记录 | 顺序不同 | 没有 flush 可调；读记录必须早于规划，且 `readUnsavedMarks` 自身是四态判据 |
| 11 | R7 未规定端口异常 | `port-failed` + `stage`（四路可分辨），零写入零收敛 | R1 复审要求：异常不得被当成空集合，也不得向外抛 |
| 12 | R7 写「替换 hints / carry」两步 | 一次 `replaceMarkState` 原子提交；失败 → `written-sync-failed`，不回滚磁盘 | R1 复审要求：分步替换会产生互相矛盾的半状态 |

## 9. 尚未实现的能力（明确不宣称）

1. **R7 0c 单调写**：隔离期一条都写不了（`T3B-D4` 钉住 `guarded`），`T3B-F1` 是 todo，依赖 TASK-1 改动 + TASK-7。
2. **迁移推进**（`flushMigrationJournal` / 链解析 / `superseded` / 来源删除）：TASK-7。
3. **`unclaimedBatch` 真实认领**与 `finalizeUnclaimed`：TASK-7。
4. **carry 认领入口**（`adoptCarry`）：运行时还没有，writer 不伪造。
5. **React / Provider / Autosave 接入**：本轮零接入（见 §10），`marks?()` 钩子留给 TASK-3C。
6. **NOTICE 文案与频次**：留给接入轮。
7. **启动发现**（只有标记记录、没有 V1 记录时）：TASK-4。

## 10. 零运行时接入与独立性证明

- `grep -rn "unsaved-mark-writer" apps/shell/src`：除模块自身外**零命中**（退出码 1）。
- writer 的 import 只有三类：`client-api.ts` 的类型、`workspace-persistence.ts`（`isWorkspaceKey` / `StorageLike`）、
  `unsaved-marks.ts` 与 `unsaved-mark-plan.ts` 的读写接口。**没有** react / DOM / window / localStorage / setItem 调用。
- `git diff --name-only 5b5b9ab HEAD -- apps tests` 只包含 §2 列出的 4 个文件；`workspace-persistence.ts`、
  `workspace-write-gate.ts`、`unsaved-mark-plan.ts`、Suite 126/128 全部未改。

## 11. 提交

| 项 | 值 |
|---|---|
| TASK-3B 实施 | `c74a93aa235eb46260a89588823f4b28ad8a811a` |
| TASK-3B 证据 | `07da01d96da0abe8d157c80019ae3cbdadda2040` |
| TASK-3B 结束 SHA | `90db2b457553a4e9c1e93af85437365a32c8325f`（= R1 父提交，与 origin 相同） |
| TASK-3B-R1 实施 | 见 §14.6（`feat(ui-f03-b4-dr01): harden mark writer ports and atomic convergence`） |
| TASK-3B-R1 证据 | 见 §14.6 |

## 12. 未解决问题 / 依赖

| 级别 | 项 | 归属 |
|---|---|---|
| P0 | 隔离期无单调写（0c） | TASK-1 改动批准 + TASK-7 |
| P0 | 无迁移推进 → 未收尾事务长期 `transaction-conflict` | TASK-7 |
| P0 | 可信来源身份需 restorer 补 `KeyedBatch` 方法 | TASK-3C（接入轮） |
| P1 | 启动发现（标记先于 V1 存在） | TASK-4 |
| P1 | 旧 V1 `hadUnsavedChanges` 复活 | TASK-5 / TASK-6 |
| P2 | 配额顺序（marks 896 KiB 先写 vs V1 64 KiB） | TASK-3C / 产品裁决 |
| P2 | 多工作区标记记录清理 | TASK-7 / TASK-9 |
| P2 | NOTICE 频次与文案 | TASK-3C |

> R1 已关闭：端口异常逃逸（原 P1）与内存两步替换的半状态（原 P1）。见 §14.5。

## 13. 生产代码变更清单

| 文件 | 类型 | 说明 |
|---|---|---|
| `apps/shell/src/state/unsaved-mark-writer.ts` | 新增 → R1 修改 | 275 → 365 行；纯编排、零运行时接入；R1 增加端口守卫与原子收敛 |
| `apps/shell/src/state/unsaved-marks.ts` | 修改 | +9 / −2，仅 `writeMarksRecord` 的 `setItem` 异常分类（R1 未动） |
| `tests/suites/127-dr01-unsaved-marks-write.test.ts` | 修改 | +31：`throwSetQuota` 注入 + `T1B-B4b` / `B4c`（R1 未动） |
| `tests/suites/129-dr01-unsaved-mark-writer.test.ts` | 新增 → R1 修改 | 605 → 738 行；25 → 33 项（32 + 1 todo） |
| `docs/evidence/ui-f03-b4-r4-01-dr01/task3b-writer-core-report.md` | 修改 | 本报告，追加 R1 证据（§14） |

未修改：`DocumentActionsContext.tsx`、`workspace-restore.ts`、`workspace-persistence.ts`、
`workspace-write-gate.ts`、`unsaved-mark-plan.ts`、Suite 126、Suite 128、`main`。
未合并任何分支；未启动 TASK-3C。

## 14. TASK-3B-R1（复审修复）

### 14.1 父提交与分支

| 项 | 值 |
|---|---|
| 父提交 | `477c819c283783512f01929b8041256d042bc3ce` |
| 来源分支 | `wip/ui-f03-b4-04-01-dr01-task3b-writer-core` |
| 实施分支 | `wip/ui-f03-b4-04-01-dr01-task3b-r1-port-safety` |
| 允许改动 | `unsaved-mark-writer.ts` / Suite 129 / 本报告（其余全部冻结） |

### 14.2 端口异常安全（P1）

```ts
export type MarkWriterPortStage = 'hints' | 'unclaimed' | 'pending' | 'adopted-carry';

class PortFailure extends Error { readonly stage: MarkWriterPortStage; }

function guardPort<T>(stage, read: () => T): T {
  try { return read(); } catch { throw new PortFailure(stage); }   // 绝不返回空集合
}
```

- `collectMarkSources` 收到的是 `guardedPort(port)`：`unsavedHints` / `unclaimedBatch` / `pendingBatch`
  各自被单独包装，因此 `stage` 能精确到"哪一路失败"。
- `adoptedCarry()` 单独 `guardPort('adopted-carry', ...)`。
- 外层 `try/catch` 统一返回 `status: 'port-failed'`、`stage`、`counts` 全零、`record: null`、
  `replaced: false`；**零写入、零内存更新、不向外抛**。
- 关键判据：端口异常**不得**被当作空集合——否则旧记录会被"空计划"删掉（`T3B-G-*` 用预置旧记录 + 逐字节比对钉住）。

### 14.3 原子内存收敛（P1）

```ts
export interface MarkStateSnapshot { hints: readonly UnsavedMark[]; adoptedCarry: readonly UnsavedMark[] }
export interface MarkWriterPort extends MarkHintPort {
  adoptedCarry(): readonly UnsavedMark[];
  replaceMarkState(next: MarkStateSnapshot): void;   // 一次提交两份
}
```

- 只有 `record.ok === true` 才调用；成功后 `replaced: true`。
- 抛异常 → `status: 'written-sync-failed'`、`replaced: false`、`record.ok` **仍为 true**、
  **不回滚**已落盘记录、**不向外抛**。
- 为什么不能回滚：记录已通过读回验证，是权威事实；回删会让"已经写成功的东西"消失。
  下一轮写入会用磁盘记录重建同一份内存状态。

### 14.4 损坏记录重建（P2，`T3B-I1`）

- 记录含未知顶层字段 → `readUnsavedMarks` 返回 `invalid: 'forbidden'`、`writable: true`、`corrupt: true`。
- writer 以 `storedCarry = []` 进入规划（损坏的 carry 不能"装作旧条目"），
  用当前可信来源（脏标签 + 绑本 key 的 hints）重新规划并覆盖写。
- 断言：`report.corrupt === true`；落盘 `marks` = 脏标签在前、hint 在后；`carry` 为空；
  `corrupt-carry.md` 不在记录里；一次 `replaceMarkState` 且内容等于落盘记录。

### 14.5 R1 结果

| 项 | 结果 |
|---|---|
| Suite 129 | **33 tests / 32 pass / 0 fail / 1 todo**（原 25 项全部保留，新增 8 项） |
| Suite 126 / 127 / 128 | 70 / 75 / 62，全绿（均未改） |
| `npm run test:p0` | **2106 / 2103 pass / 0 fail / 2 skip / 1 todo** |
| `npm run typecheck` / `typecheck:apps` | 退出码 0（首轮 TS4104：便捷视图用了可变数组类型，改为 `readonly` 后通过） |
| `npm run build:shell` / `git diff --check` | 退出码 0 |
| 定向变异 N1–N9 | **9 次全 BITTEN**，每次探针前独立还原（§7.1） |

### 14.6 R1 提交

| 项 | 值 |
|---|---|
| 实施提交 | `aaa38edd39992cfdccedf9d38f844a7d47e1cc01`（`feat(ui-f03-b4-dr01): harden mark writer ports and atomic convergence`） |
| 证据提交 | `d86e108`（`docs(ui-f03-b4-dr01): add task3b-r1 evidence`） |
| 结束 SHA | 本行由最后一次仅改 §14 的提交写入；格式见 §14.7 |

### 14.7 结束 SHA

核验时 `HEAD = origin/wip/ui-f03-b4-04-01-dr01-task3b-r1-port-safety = d86e108`（证据提交）。
本段所属的提交只改这两行文字，因此 `git log -2` 里 HEAD 会是它的子提交；代码、测试与结论的
哈希仍以 §2 的 SHA-256 为准。
