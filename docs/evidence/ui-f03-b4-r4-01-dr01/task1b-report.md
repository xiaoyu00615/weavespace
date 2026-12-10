# UI-F03-B4-R4-01-DR01 · TASK-1B 交付证据

## 1. Git 基线

| 项 | 值 |
|---|---|
| 起始分支 | `wip/ui-f03-b4-04-01-dr01-task1a` |
| 指定起始 HEAD（父提交） | `5eab797cf1443a7d3580698b012543080adaf329` |
| 新建实施分支 | `wip/ui-f03-b4-04-01-dr01-task1b`（保留 TASK-1A 分支与全部历史） |
| 设计分支 | `bc92a5d7aaaaf62bb7b6badef3681e4f94945b76`（未变） |
| `main` / `origin/main` | `79b99e53ed218e06ece85c49af70d4cd2385ac3a`（未变） |
| 实施提交（模块 + Suite 127） | `16e76b470bbeaeae9943b54578119f7565950d2a` |
| 证据提交（本文件） | 本文件所在提交，即本轮最终 HEAD |

## 2. 文件变更清单

| 文件 | 性质 |
|---|---|
| `apps/shell/src/state/unsaved-marks.ts` | 修改：追加写入层，读取层未改 |
| `tests/suites/127-dr01-unsaved-marks-write.test.ts` | 新建：56 个顶层测试、故障注入存储 |
| `docs/evidence/ui-f03-b4-r4-01-dr01/task1b-report.md` | 本证据 |

Suite 126 原有 70 项测试**一条未改、全部保持通过**。未修改任何其它生产模块、设计文档、`docs/36`、Host / G 项。

## 3. 实际接口

- 规划：`planRecordWrite`
- 记录：`writeMarksRecord`、`writeMarksForAutosave`、`deleteUnsavedMarks`
- 指针：`writePointer`、`clearPointerIfOurs`、`pointerNeedsRepair`
- 日志：`upsertMovingEntry`、`pruneDoneTombstones`、`quarantineMoving`、`rebuildMovingFromScratch`、`repairJournal`
- 数据类型：`MarksPayload`、`MarkRetentionView`、`MarksCountsView`、`RecordWriteOptions`、`RecordWriteIntent`、`RecordWriteResult`、`PointerMeta`、`RepairState`、`AutosaveWriteResult`、`MarksWriteReason`、`QuarantineResult`、`RebuildResult`、`RepairJournalResult`

所有接口以 `StorageLike` 为首个参数；无 `localStorage`、React、DOM、Provider、Host 依赖。

## 4. 七项实施内容与代码位置

| 实施项 | 落点 | 要点 |
|---|---|---|
| TASK-1B-01 写前规划 | `planRecordWrite` | key / txn / 字段白名单 / 路径 / 容量 / `retention` / `counts` 全部校验；候选字节通过 `snapshotStorage` 再走 `readUnsavedMarks`，与读取端共用判据；零写入 |
| TASK-1B-02 记录写入 | `writeMarksRecord` | 真实 `raw` 比较、同字节跳过、txn 由形参给出、空集合删除与 `keepEmpty`、写后读回核对身份/digest/txn；不碰指针与日志 |
| TASK-1B-03 指针 | `writePointer` / `clearPointerIfOurs` / `pointerNeedsRepair` | 目标记录必须存在且 digest 相符；写后读回 key+digest；只清自己的指针；三态判定不把 `unavailable` 当缺失 |
| TASK-1B-04 组合写入 | `writeMarksForAutosave` | 先判 → 写记录 → 按最终真实记录修指针；**不预修复**；返回 `pointerWrites`；指针失败不回滚已验证记录 |
| TASK-1B-05 日志维护 | `upsertMovingEntry` / `pruneDoneTombstones` | txn 身份不变、同方向至多一条未收尾、候选日志走 `readMoving` 校验、写后读回；只淘汰 superseded/done，`MAX_DONE=12` 全局预算 |
| TASK-1B-06 隔离与失败保护 | `quarantineMoving` / `rebuildMovingFromScratch` / `repairJournal` / `storageHealthy` | 旁置读回比对、冲突保留最早样本、重建读回验证、隔离不自动解除；未知/损坏/隔离期全域零写入 |
| TASK-1B-07 事务保护与删除 | `transactionConflict` / `deleteUnsavedMarks` | 未完成来源禁覆盖、目标只接受匹配 txn；删除必须有 `{digest,txn}` 预期证据并读回确认；不自动调用 |

## 5. 相对于 R7 / TASK-1A 的契约调整

1. **取消记录写入前的指针预修复**（R7 §4.4 的 ①–⑤）：本轮先写记录再按最终 digest 修指针，避免记录失败留下无关指针副作用；同一轮指针最多一次。
2. **隔离期不启用单调写**（R7-06 的 `guarded-monotone`）：本轮采用更保守的全域零写入，留待具备完整计划层后验收。
3. **`writeMarksRecord` 删除记录时不调用 `clearPointerIfOurs`**（R7 责任矩阵把它算作 A 的一部分）：本轮由组合接口显式处理，保证 A 只碰记录键。
4. **不自动判定 `superseded`、不做链解析、不证明迁移完成**；日志维护只保证结构与事务身份。
5. **读侧校验复用**：候选记录/日志通过只读快照再走 `readUnsavedMarks` / `readMoving`，不复制判据。
6. **`planRecordWrite` 的 `retention`/`counts` 可选**：本轮没有 TASK-2 计划层，不虚构完整保留账；存在丢失计数时拒写。

## 6. 红测与绿测

- 红测：在 `5eab797` 上新增 Suite 127，运行报 `ERR_MODULE_NOT_FOUND`（写入接口未导出），退出码 1，确认有效失败。
- 绿测：Suite 126 **70/70**；Suite 127 **56/56**（含 2 项本轮追加的故障注入用例 E10 / F9）。
- 故障注入覆盖：`setItem` 抛异常、`setItem` 静默失败、写后 `getItem` 抛异常、写后内容被覆盖、`removeItem` 静默失败、旁置/重建读回失败、隔离键读取失败、日志读回不符。

## 7. 变异探针与还原哈希

- 本轮新增 **10 项**变异（T1B-M1…M10）：写前校验跳过、raw 比较改内存判断、跳过写后验证、记录写入直接操作指针、空集合抢占其他指针、日志写失败后继续、淘汰未完成事务、隔离不可知当未隔离、空日志自动解除隔离、绕过事务保护——全部 **BITTEN**。
- 复核 TASK-1A-R1 的 **14 项**历史变异（P1–P8、N1/N2/N3/N4/N6/N7）：全部仍 **BITTEN**，判据未弱化。
- 本轮共执行 **24 次单项变异**（上一轮记录为 15 次单项 + 1 次组合，本次没有单项存活，因此没有追加组合探针）。
- 模块 SHA-256：`a553878a402917222ce0c5fbe16356cc9b79ae079d25a8f946356bcc3af7ce7a`；每次变异后逐字节还原并复核一致。

## 8. 全量门禁

| 命令 | 结果 |
|---|---|
| Suite 126（`node tests/suites/126-...test.ts`） | 70 pass / 0 fail |
| Suite 127（`node tests/suites/127-...test.ts`） | 56 pass / 0 fail |
| `npm run test:p0` | `1..1992`，`# pass 1990`、`# fail 0`、`# skipped 2`，退出码 0 |
| `npm run typecheck` | 退出码 0 |
| `npm run typecheck:apps` | 退出码 0 |
| `npm run build:shell` | 退出码 0（仅有既有 chunk > 500 kB 警告） |
| `git diff --check` | 退出码 0 |

## 9. 未解决问题与后续接入阻断项

- **P0**：无。
- **P1**：跨窗口唯一副本删除安全——同步读回不是原子事务，留给 TASK-7。
- **P1**：首次指针写入失败后的启动发现路径——本轮只返回可检测的 `pointer:'failed'`，留给 TASK-3/TASK-4。
- **P1**：日志隔离期单调写未启用，TASK-3 需带完整计划层单独验收。
- **P2**：无自动 `superseded`、无链解析、无迁移调度；`planRecordWrite` 的 `retention` 判据依赖未来计划层提供真实结算。
- **P2**：`writeMarksForAutosave` 尚未接入任何 autosave 调用链。

## 10. 运行时零接入证明

- `apps/shell/src/state/unsaved-marks.ts` 仅被 Suite 126 / 127 直接 import；未出现在任何 `AutosaveOptions`、`Provider`、`TrashContext`、restore 或 UI 的调用链中。
- 模块内没有 `localStorage` 引用；所有写入都经过注入的 `StorageLike`。
- 未新增 V1 存储键、未改 `PERSIST_VERSION = 1` 与 `LAST_KEY`。

## 11. 提交记录

- 实施提交：`16e76b470bbeaeae9943b54578119f7565950d2a`（`feat(ui-f03-b4-dr01): implement guarded mark storage writes`）。
- 证据提交：本文件所在提交（`docs(ui-f03-b4-dr01): add task1b verification evidence`）。
- 推送后 `HEAD == origin/wip/ui-f03-b4-04-01-dr01-task1a`，工作区干净。

## 12. 停止条件

本轮只完成 TASK-1B 存储写入层。**不启动 TASK-2，不宣布 DR01 整体完成**，等待 GPT 独立代码复审。
