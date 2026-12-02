# UI-F03-B4-R4-01-DR01 · TASK-1B-R1 交付证据

## 1. 缺陷复现依据与修复

### R1-01 事务保护在读取失败时放行

- 复现：`storageHealthy()` 与 `transactionConflict()` 各自调用一次 `readMoving()`。第一次读到含未完成来源事务的日志，第二次 `getItem` 抛异常时，异常向外传播；若第二次返回异常以外结果，则可能被解释为「无冲突」。
- 修复：新增 `GuardSnapshot`（`readGuardSnapshot` 一次读取隔离键与日志），`snapshotHealthy` / `snapshotConflict` 只消费该快照；`invalid` / `unavailable` 由 `snapshotHealthy` 一律拒绝，不再进入冲突判断。合法 `absent` 与 `present` 无冲突仍允许写入。未引入迁移调度。
- 红测：R1-01-1（第二次读取抛异常）、R1-01-2（首次读取失败）、R1-01-3（`invalid` 日志）。三项在基线上失败，修复后通过。

### R1-02 日志旁置与重建权限过宽

- 复现：`rebuildMovingFromScratch()` 可直接对不存在 / 正常 / 未知版本日志写入空日志；`repairJournal()` 不核对调用方传入原文与当前损坏日志是否一致，且把重建写入异常统一映射为 `verify`。
- 修复：
  - `repairJournal` 仅接受 `invalid/parse | shape | too-large`，且 `current.raw === raw`；旁置后再次读取样本并逐字节比对，确认一致才允许重建。
  - `rebuildMovingFromScratch(storage, damagedRaw)` 增加不可绕过前置：旁置样本存在且等于 `damagedRaw`，当前日志仍是同一份可修复原文；否则返回 `unavailable`，零写入。
  - 阶段返回真实化：写入异常 → `stage:'write', reason:'unavailable'`；读回失败 → `stage:'verify', reason:'verify-failed'`；状态/原文/样本冲突 → `stage:'quarantine'`。
  - 不同旁置样本冲突时保留原日志与最早旁置样本，不重建。
- 装配修正：Suite 127 的 F3/F4/F5/F8 由「凭空重建」改为先装配可修复损坏日志与旁置样本，故障注入与隔离判据未削弱。

### R1-03 日志裁剪完整性

- 复现：`pruneDoneTombstones` 不检查隔离状态；写后只比较条目数量；容量淘汰把 superseded 与 done 混在一起按时间排序。
- 修复：裁剪前走 `GuardSnapshot` 健康门禁；写后用 `JSON.stringify(entries)` 做完整内容比对；`upsertMovingEntry` 容量淘汰改为 **superseded 全部（最旧优先）→ done（最旧优先）**，未完成事务永不进入淘汰集合；`MAX_DONE = 12` 全局预算不变。
- 保留未完成事务：`planned` / `record-verified` / `blocked` 不参与任何淘汰。

### R1-04 空集合与指针结果真实化

- 复现：`planRecordWrite` 在空集合删除时仅当 `prev.kind === 'present'` 才设置 `needWrite`，可写 `invalid` 记录被「逻辑删除」但仍留在盘上；组合接口在指针清理失败时返回 `untouched`。
- 修复：空集合 `needWrite = prev.kind !== 'absent'`（不可写 invalid 已在规划阶段拒绝），真实 `removeItem` + 读回 `absent`；`removeItem` 抛异常 → `unavailable`，静默失败 → `delete-unconfirmed`。
- 组合接口只在指针确实指向本 key 时清理；失败返回 `failed`，成功返回 `cleared` 且读回 `absent`；指向其他工作区返回 `untouched`、零写入。指针失败不回滚已验证的记录操作；`carry-only` 与 `keepEmpty` 语义不变。

## 2. 红测与绿测

- 红测：在 `0dc4755` 基线上向 Suite 127 追加 16 项测试，运行得到 **71 tests / 59 pass / 12 fail**（真实失败已记录）；修复并修正测试装配后 **73 tests / 73 pass / 0 fail**。
- Suite 126 保持 70 项不变且 **70/70** 通过；Suite 127 原有 56 项全部保留。
- 新增故障注入：第二次日志读取抛异常、首次日志读取失败、不可修复日志状态、原文不一致、无旁置直接重建、重建写入异常 / 读回失败、旁置样本二次读取不一致、隔离期裁剪、同数量不同内容替换、superseded 优先、`removeItem` 抛异常 / 静默失败、指针清除失败与下一轮恢复。

## 3. 变异结果

- 本轮新增 **12 项**变异（R1-M1…M12），覆盖重复读取、invalid 放行、修复权限、原文一致性、旁置前置、失败阶段、裁剪隔离守卫、只验条数、淘汰顺序、可写 invalid 不删除、清除失败误报、抢占其他指针——全部 **BITTEN**。
- 复核历史 **24 项**变异（TASK-1B 的 10 项 + TASK-1A-R1 的 14 项）：全部仍 **BITTEN**，无 MISS、无 SURVIVED；H19/H21/H22 的变异点按本轮代码位置做了等价迁移。
- 本轮共执行 **36 次单项变异**。模块 SHA-256：`27dfc508ce243628e711c4a37adf3d12510ee4ec4a370b9662b1075457ef20c2`，每次变异后逐字节还原并复核一致。

## 4. 全量门禁

| 命令 | 结果 |
|---|---|
| Suite 126 | 70 pass / 0 fail |
| Suite 127 | 73 pass / 0 fail |
| `npm run test:p0` | 2009 tests / 2007 pass / 0 fail / 2 skip |
| `npm run typecheck` | 退出码 0 |
| `npm run typecheck:apps` | 退出码 0 |
| `npm run build:shell` | 退出码 0 |
| `git diff --check` | 退出码 0 |

## 5. 历史证据字段纠正

`docs/evidence/ui-f03-b4-r4-01-dr01/task1b-report.md` §11 末尾误写为
`HEAD == origin/wip/ui-f03-b4-04-01-dr01-task1a`，实际应为
`origin/wip/ui-f03-b4-04-01-dr01-task1b`。按任务要求**不修改历史证据提交**，在本报告中纠正。

## 6. Git 记录

| 项 | 完整 SHA |
|---|---|
| 父提交（TASK-1B 最终 HEAD） | `0dc4755ef66dac07ab28d29957a5cd28901ebc59` |
| 实施提交（模块 + Suite 127） | `e742dc3ea61f3b6cbfc06ab73b1b560e6ea50417` |
| 证据提交（本文件，最终 HEAD） | 本文件所在提交 |

设计分支 `bc92a5d7aaaaf62bb7b6badef3681e4f94945b76` 与 `main` `79b99e53ed218e06ece85c49af70d4cd2385ac3a` 未改动。

## 7. 运行时零接入证明

- 模块仍仅被 Suite 126 / 127 直接 import；未出现在 autosave、Provider、restore、TrashContext 或 UI 调用链中。
- `unsaved-marks.ts` 内无 `localStorage` 引用；全部写入经注入 `StorageLike`。
- 未修改 V1 持久化键、`PERSIST_VERSION = 1` 或 `LAST_KEY`；未新增 TASK-2/3/4/7 能力。

## 8. 遗留问题

- **P1**：跨窗口唯一副本删除安全仍未解决（TASK-7）。
- **P1**：首次指针失败的启动发现路径仍未实现（TASK-3/4）。
- **P2**：隔离期单调写仍停用；`superseded` 自动判定与链解析未实现。
- **P2**：`repairJournal` 成功后隔离持续到显式重置，这是有意保守。

## 9. 停止条件

本轮只完成 TASK-1B-R1 缺陷修复。**不启动 TASK-2，不宣布 DR01 整体完成**，等待 GPT 独立复审，之后停止一切代码修改。
