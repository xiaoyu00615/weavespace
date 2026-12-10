# UI-F03-B4-R4-01-DR01 · TASK-3C-R1 复审修正证据

> 本轮只做四件事：NOTICE 状态覆盖（R1-A）、Restorer 接管/中断测试（R1-B）、
> identity pending × 真实 Autosave（R1-C）、配额顺序风险验证（R1-D）。
>
> **没有**重构 Writer / Restorer / Storage；**没有**改动写入顺序、容量上限、存储键或 V1 格式。

## 1. Git 基线

| 项 | 值 |
|---|---|
| 仓库 | `xiaoyu00615/weavespace` |
| 起始 SHA（指定） | `18949c75afab17507c700c5e02196c2ad128adfa` |
| 父提交 | `18949c75afab17507c700c5e02196c2ad128adfa` |
| 来源分支 | `wip/ui-f03-b4-04-01-dr01-task3c-runtime-integration` |
| 本轮分支 | `wip/ui-f03-b4-04-01-dr01-task3c-r1-review-fix` |
| 远端基线核对 | `origin/wip/ui-f03-b4-04-01-dr01-task3c-runtime-integration` == `18949c7` ✅ |
| `main`（未动） | `79b99e53ed218e06ece85c49af70d4cd2385ac3a` |
| 实施提交 | `8dcd9dc8b8aa20846e7a8af46338738faca2a083`（`fix(ui-f03-b4-dr01): cover notice states and runtime guard tests`） |
| 证据提交 | `7ded35360600ae437d7e99d29bf1730c63cdb4a0`（`docs(ui-f03-b4-dr01): add task3c-r1 evidence`） |
| 结束 HEAD | 与 `origin/wip/ui-f03-b4-04-01-dr01-task3c-r1-review-fix` 一致（见 §9） |

起始核验：`HEAD` 精确等于指定 SHA；工作区与暂存区干净；`main == origin/main`。

## 2. 变更文件

| 文件 | 变更 | 前 SHA-256 | 后 SHA-256 |
|---|---|---|---|
| `apps/shell/src/state/unsaved-mark-runtime.ts` | 修改（+60 / −4，209 行） | `036ce706f71008b6972d942457296e27206c682f90ad4b6dad8ae1ff7e83f1bb` | `1ebe6590d4e41fe95f7ddb7946722f038a1eec17c82fe6efb1fe728e3e3073f3` |
| `tests/suites/130-dr01-unsaved-mark-runtime-integration.test.ts` | 修改（+349 / −5，891 行，31 项） | `c0a1ae03f1de24169d54759e6aca3f8e2a6c471bb694f9c2de7d55f9e3aa1a2e` | `b9cd31cdd79c8c28c029370360bb487e72c54fcffe7075fa7daad15977fa96b0` |
| `docs/evidence/ui-f03-b4-r4-01-dr01/task3c-r1-review-fix-report.md` | 新增（本文件） | — | — |

冻结件核对（`git diff --stat 18949c7 -- ...` 为空）：

| 冻结文件 | 状态 |
|---|---|
| `unsaved-marks.ts` / `unsaved-mark-plan.ts` / `unsaved-mark-writer.ts` | 未改 |
| `workspace-write-gate.ts` / `workspace-persistence.ts` / `workspace-restore.ts` | 未改 |
| `DocumentActionsContext.tsx` | 未改 |
| Suite 126 / 127 / 128 / 129 | 未改 |
| `main` | 未改 |

> 注 1：M3 / M4 / M5 三个变异探针会临时改写 `workspace-restore.ts` 与 `workspace-persistence.ts`，
> 脚本在每个探针前独立还原、结束时按 SHA 校验（`RESTORED True`）。改动**没有**进入任何提交。
>
> 注 2：SHA-256 一律按**工作区 LF 字节**计算（与 TASK-1B / TASK-2 / TASK-3B 的记录口径一致）。
> 变异脚本的还原步骤把 `workspace-restore.ts` / `workspace-persistence.ts` /
> `unsaved-mark-runtime.ts` / Suite 130 写成了 CRLF（Python 文本模式的换行转换）；
> `git diff` 因 `core.autocrlf=true` 看不出差异，但磁盘字节已变。收尾时统一转回 LF 并复核：
> 两个冻结文件回到基线值（`a6254b4c…1cfca3` / `ef023b8e…dd2b7a`），本次两个变更文件取上表后值。
> 这一条写进报告，是因为"文件 SHA 未变"的结论必须以真实磁盘字节为准，不能只看 `git status`。

## 3. R1-A：NOTICE 状态覆盖

### 3.1 先核对了两种失败的真实语义

| 状态 | 产生位置 | 真实语义 |
|---|---|---|
| `verify-failed` | `unsaved-marks.ts:862-866` | `setItem` 之后读回，`kind !== 'present'` 或 digest/txn 不符。`wroteRecord` **可能为 true**（字节可能已落盘，只是没确认）；也可能为 false（本来无需写、但既有记录与预期不符）。 |
| `delete-unconfirmed` | `unsaved-marks.ts:837-839` | `removeItem` 之后读回仍能读到记录，返回 `failure('delete-unconfirmed', true, false, digest)`：`wroteRecord: true` / `removed: false`。删除**未被确认**。 |

结论：两者都不能给出确定性结论，文案必须落在"未能确认"上。

### 3.2 完整性策略

`NOTICE_TEXT` 由 `Partial<Record<MarkWriterStatus, string>>` 改为
`Record<MarkWriterStatus, string | null>`：新增状态而忘记归类会**编译失败**，不会静默。

| 状态 | 提示 | 理由 |
|---|---|---|
| `capacity` / `too-large` / `quota` | ✅ | 用户可感知的容量降级 |
| `guarded` / `transaction-conflict` | ✅ | 迁移保护性拒写，用户需要知道提示停止更新 |
| `unavailable` / `unreadable` | ✅ | 存储不可用 / 旧记录读不出 |
| `port-failed` | ✅ | 来源读取异常 |
| `written-sync-failed` | ✅ | 已落盘但内存未同步（界面可能滞后） |
| `verify-failed` | ✅（新增） | 结果未能确认 |
| `delete-unconfirmed` | ✅（新增） | 删除未能确认 |
| `written` | ❌ | 只代表标记记录写入成功，提示它就是暗示正文已保存 |
| `written-pointer-failed` | ❌ | 指针会由下一轮自动修复，没有用户动作；且不能暗示"已保存" |
| `skipped-demo` | ❌ | Demo 本来就不写盘，不是降级 |
| `skipped-invalid-key` | ❌ | 无有效身份，连去重用的 key 都没有；属内部前置守卫 |
| `alive-unknown` | ❌ | 项目列表可信度不足 → 主动暂缓写入（保守方向）；Legacy 常态即 unknown，提示会成噪音，且用户没有补救动作 |
| `invalid-mode` | ❌ | 工作区模式异常属内部状态，计划层已拒绝写入 |

新增 `ALL_MARK_WRITER_STATUSES`（17 项）供完整性测试遍历——**不是**运行时逻辑，只是让
"状态集合"与"策略表"能被测试对齐。

### 3.3 文案

- `verify-failed`：`未保存标记写入后校验不一致，本次结果未能确认（可能仍是上一次的内容）`
- `delete-unconfirmed`：`未保存标记的清理未能确认，旧记录可能仍然保留`

两者都不含"已保存 / 已恢复 / 草稿已"，也不含"已写入 / 未写入 / 已删除 / 已保留"这类
确定性结论。

### 3.4 行为保持

去重键仍是 `workspaceKey + status`；成功（静默）也记账，因此"失败 → 成功 → 同一失败"
会重新提示；触发时机没动（仍在 Provider 的 marks 回调之后）。

## 4. R1-B：Restorer 接管 / 中断（真实 `createWorkspaceRestorer`）

两个用例都用**真实** restorer，只替换 `connectLive` / `openInBackground`；快照用真实
`validateSnapshot` 能接受的形状，`state.workspaceKey` 故意设成 `K2` 以证明批次身份
**不取自当前工作区**。

### 4.1 `T3C-R1B1`：connectLive 等待期间被接管

- `connectLive` 由 Deferred Promise 控制；`restore()` 启动后立刻 `noteInteraction()`，
  再让连接返回原始身份 `K`。
- 断言：`report.status === 'interrupted'`、`reason === 'superseded'`；
  `unclaimedBatch()` 仍是 `{ workspaceKey: K, tabs: [a.md, b.md] }`；
  `pendingBatch()` 同样 `{ K, [a.md, b.md] }`；`hintBatches()` 为空；
  `state().workspaceKey === K2`（批次没有跟着当前工作区走）。

### 4.2 `T3C-R1B2`：restoreTabs 执行期间被接管

场景：`[a.md(clean), hint.md(有未确认内容), b.md(clean)]`，全部属于 READY 项目 `p1`。

- `a.md` 打开成功后**真实登记**成标签（`OPEN_TAB_BACKGROUND`）；
- `hint.md` 因 `hadUnsavedChanges` 被跳过并进 hints；
- `b.md` 打开时暂停，暂停期间 `noteInteraction()`，随后返回 `ok` 但没有登记成标签。

断言：

| 断言 | 结果 |
|---|---|
| `report.status === 'interrupted'` / `tabsRestored === 1` / `draftsPending === 1` | ✅ |
| 暂停期间 `unclaimedBatch()` 仍是 `{ K, [a.md, hint.md, b.md] }` | ✅ 证明只在 `restoreTabs` 返回后清空 |
| `pendingBatch() === { K, [b.md] }` | ✅ 未完成的进 pending |
| `a.md` **不**在 pending 里 | ✅ 已登记的不重复结转 |
| `hintBatches() === [{ K, [hint.md] }]` | ✅ 已识别的未保存提示保留 |
| `unclaimedBatch()` 最终为 `{ K, [] }` | ✅ |
| `state().workspaceKey === K2` | ✅ 不跨工作区认领 |

### 4.3 如实说明：B1 / B2 是**行为验证**，不是红改绿

这两个用例覆盖的是 TASK-3C 已实现的生命周期（`restoreTabs` 返回前不清空 unclaimed、
中断时把剩余条目并入 pending）。它们首跑即绿，作用是**锁住**现有行为，防止后续任务
（TASK-7 迁移、TASK-3D 装配）悄悄改坏。真正"红 → 绿"的是 R1-A：把两条映射改回
`null`（= TASK-3C 的实际状态）时 A1/A2/A3 立刻失败（见 §6 M1 / M2）。

## 5. R1-C：identity pending × 真实 Autosave

`T3C-R1C1` 用真实 `createWorkspaceWriteGate` + `createWorkspaceAutosave` +
`createWorkspaceStore`：

| 步骤 | 断言 |
|---|---|
| `gate.holdIdentity()` → `schedule()` | 定时器 0 个 |
| `flush()` | 返回 `'held'`；marks 调用 0 次；`store.write` 0 次；`storage.writes === 0`；`map.size === 0` |
| `gate.releaseIdentity()` → `schedule()` | 定时器 1 个 |
| 定时器触发 + `flush()` | `events === ['marks','v1','marks','v1']`；`storage.order === [record, last, record, last]` |

`T3C-R1C2` 补一个独立轴用例：`holdIdentity()` + `hold()` → `releaseIdentity()` 后
`allowsWrite()` 仍为 false，`flush()` 仍是 `'held'`、零写入——证明身份放行不等于恢复放行。

## 6. R1-D：配额顺序风险验证（策略保持）

`T3C-R1D1` 用 `MemStorage.throwQuota` 精确指定 `storageKeyFor(K)` 抛 `QuotaExceededError`，
旧 V1 + `LAST_KEY` 预置。

| 断言 | 实测 |
|---|---|
| `autosave.flush()` | `'quota'`（布局保存**没有**被报告成成功） |
| marks 报告 | `status === 'written'` |
| 旧 V1 记录 | 与 seed 的字符串**逐字节相同** |
| `LAST_KEY` | 与 seed 的字符串**逐字节相同**（没有被更新成新时间/新摘要） |
| 标记记录 | `readUnsavedMarks(storage, K).marks === [{ null, 'dirty.md' }]`，没有被回滚 |
| 顺序 | `storage.order` 中标记键下标 < `quota:record:<K>` 下标 |

### 6.1 风险结论（记录，不改策略）

**P1：`marks-before-snapshot` 在极端配额条件下会让 V1 布局保存失败。**

- 触发条件：同源配额接近上限，且本次标记记录（上限 896 KiB）与 V1 记录（上限 64 KiB）
  之和超过剩余空间。标记先写成功 → 剩余空间不足 → V1 `setItem` 抛 `QuotaExceededError`。
- 实际影响：本次布局保存**丢失**（用户下次启动回到更早的布局），但标记记录仍在，
  旧 V1 记录也**没有被破坏**（写失败不改旧值）。界面侧的 `WriteOutcome` 如实为 `'quota'`。
- 可见性：本次 `marks` 报告为 `written`，与 V1 失败同一次 `write()` 内，用户不会被告知
  "布局没存上"——这是当前实现的真实缺口，属产品裁决范围。
- 可选后续决策（**本轮不做**）：
  1. 恢复 `snapshot-before-marks`（先保布局，再写提示）；
  2. 为标记通道单独估算剩余配额，V1 失败后跳过本轮标记；
  3. 降低标记容量上限（如 896 KiB → 256 KiB）；
  4. 保持现状，但在 `WriteOutcome === 'quota'` 时补一条"布局未能保存"的提示。

按任务要求：不擅自改顺序、不降上限、不改 V1 格式、不删历史标记，留待复审裁决。

## 7. 测试结果

| 套件 | 结果 |
|---|---|
| Suite 126 | **70 / 70 pass / 0 fail** |
| Suite 127 | **75 / 75 pass / 0 fail** |
| Suite 128 | **62 / 62 pass / 0 fail** |
| Suite 129 | **33 tests / 32 pass / 0 fail / 1 todo**（R7 0c 单调写，未改） |
| Suite 130 | **31 / 31 pass / 0 fail**（原 21 项保留 + 新增 10 项） |
| `npm run test:p0` | **2137 tests / 2134 pass / 0 fail / 2 skip / 1 todo**（较 TASK-3C 的 2127 增加 10） |
| `npm run typecheck` | 通过（退出码 0） |
| `npm run typecheck:apps` | 通过（shell + server） |
| `npm run build:shell` | 通过 |
| `git diff --check` | 通过 |

新增 10 项：`T3C-R1A1`–`A5`、`B1`、`B2`、`C1`、`C2`、`D1`。
`T3C-E3` 的禁用词正则扩充到含 `verify-failed` / `delete-unconfirmed`。

### 7.1 写测试时踩到的装配坑（如实记录）

`liveTab()` 夹具最初漏了 `hadUnsavedChanges`，而 `validateTabs`（`workspace-persistence.ts:393`）
对每个标签都要求该字段是布尔值 → 整份快照被判非法 → `readLast()` 返回 null →
恢复走 `no-snapshot` 分支，`openInBackground` 从未被调用，用例挂在 `await` 上超时。
补上 `hadUnsavedChanges: false` 后正常。**这不是生产缺陷**，是夹具不满足既有校验契约。

## 8. 变异结果

脚本：`run_3c_r1_mutations.py`；每个探针前**独立还原**全部被改文件，探针结束按 SHA 校验
（`RESTORED True`）。

| 探针 | 变异内容 | 目标文件 | 结果 | 咬住的用例 |
|---|---|---|---|---|
| M1 | `'verify-failed'` 映射改回 `null` | `unsaved-mark-runtime.ts` | **BITTEN** | `R1A1`、`R1A2`、`E3` |
| M2 | `'delete-unconfirmed'` 映射改回 `null` | `unsaved-mark-runtime.ts` | **BITTEN** | `R1A1`、`R1A3`、`E3` |
| M3 | 接管分支里提前 `unclaimed = []` | `workspace-restore.ts` | **BITTEN** | `R1B1` |
| M4 | 中断返回时 `pending` 丢掉未完成标签 | `workspace-restore.ts` | **BITTEN** | `R1B2` |
| M5 | 门禁判定加 `&& state() !== 'open'`（identity pending 时放行） | `workspace-persistence.ts` | **BITTEN** | `R1C1` |

5 / 5 BITTEN，无 SURVIVED，无需为凑指标补白盒断言。

## 9. 结束状态

| 项 | 值 |
|---|---|
| 分支 | `wip/ui-f03-b4-04-01-dr01-task3c-r1-review-fix` |
| 推送 | 已推送（`git push -u origin`） |
| `HEAD == origin` | 是。推送后 `git rev-parse HEAD` 与 `git rev-parse origin/wip/ui-f03-b4-04-01-dr01-task3c-r1-review-fix` 输出一致；本条由最后一次**只改本节文字**的提交写入（不改代码、测试、§2 数值与结论） |
| 提交序列 | `8dcd9dc` 实施 → `7ded353` 证据 → `7ceeb2c` 哈希补录 → `e250596` SHA 口径修正 → 本提交 |
| 工作区 | 干净 |
| `main` | `79b99e53ed218e06ece85c49af70d4cd2385ac3a`，未改 |
| 合并 | 未合并任何分支 |
| TASK-3D / TASK-4 | 未启动 |

## 10. 遗留问题与未完成事项

| 级别 | 项 | 归属 |
|---|---|---|
| P1 | `marks-before-snapshot` 极端配额下 V1 布局保存失败（§6.1） | 产品裁决 + 后续任务 |
| P1 | 布局 `quota` 失败当前不产生用户可见提示 | TASK-3D / NOTICE 扩展 |
| P0 | R7 0c 隔离期单调写未实现（`T3B-F1` 仍为 todo） | TASK-1 改动批准 + TASK-7 |
| P0 | `flushMigrationJournal` / moving 链推进未实现 → 未收尾事务长期 `transaction-conflict` | TASK-7 |
| P0 | `unclaimedBatch` 真实认领、`adoptCarry` 未接入 | TASK-7 |
| P1 | 启动时无 V1 快照的标记发现 | TASK-4 |
| P1 | 旧 V1 `hadUnsavedChanges` 复活 | TASK-5 / TASK-6 |
| P2 | 多工作区累计存储与同源配额 | TASK-7 / TASK-9 |
| P2 | 提示消费（当前只是提示，不消费） | TASK-5 / TASK-6 |

本轮未修改：`unsaved-marks.ts`、`unsaved-mark-plan.ts`、`unsaved-mark-writer.ts`、
`workspace-write-gate.ts`、`workspace-persistence.ts`、`workspace-restore.ts`、
`DocumentActionsContext.tsx`、Suite 126/127/128/129、`main`。
