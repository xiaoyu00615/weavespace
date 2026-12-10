# UI-F03-B4-R4-01-DR01 · TASK-3A 接入可行性调查

> 只读调查。**本轮未修改任何生产代码**，仓库唯一新增文件就是本报告。
> 所有接口判断以 `31bea30` 上的真实代码为准，逐条对照 R7 设计文档（`mark-channel-design.md`）。

## 1. 结论摘要

| 问题 | 结论 |
|---|---|
| 应当在哪里接入标记写入？ | 在 `createWorkspaceAutosave().write()` 内部、**gate 判定之后、`snapshot()` 之前**加一个可选钩子；钩子实现放在新的纯编排模块，Provider 只做装配。**不能**另起一条 React effect 写入链（会绕开 gate、节流与 `pagehide`）。 |
| 如何不破坏 V1 快照保存？ | 标记通道已有独立键空间（`ws:workspace:v1:unsaved:*`），TASK-1 的写路径只触碰自己的键；钩子异常必须被吞掉，`WriteOutcome` 语义不变。TASK-1 的 `writeMarksForAutosave` 在拒绝/失败时对旧记录零写入，已被 Suite 127 钉住。 |
| 如何保证迁移期间不覆盖唯一副本？ | **当前是"过度保守但安全"**：只要 `moving:corrupt` 存在，`snapshotHealthy()` 让**所有记录**的写入被拒（`'guarded'`），因此不会覆盖唯一副本；代价是隔离期**标记记录完全不能更新**（日志修复本身的写入仍由 `repairJournal` / `quarantineMoving` 完成）。R7 要求的 `journalQuarantined` 参数 + 0b/0c 两层守卫中，**0c（单调写）未实现**，`guarded-monotone` 这个 reason 也不存在 → 这是**能力缺口**，不是安全漏洞。另有一条真实**活性缺口**：未收尾的 moving 事务没有 `flushMigrationJournal` 去推进，`snapshotConflict` 会让本 key 每轮都被拒（`'transaction-conflict'`），直到 TASK-7。 |
| 如何取得可信的 hints / unclaimed / pending 身份？ | **现在拿不到**。restorer 的 `unsavedHints()/pendingTabs()` 来自它自己读到的 V1 快照，但接口**不暴露** `snapshot.workspaceKey`；`unclaimed` 这个概念在运行时**完全不存在**（`pending` 兼任）。必须给 restorer 增加返回 `KeyedBatch` 的方法（key 取自快照），**不得**用 `state.workspaceKey` 顶替。 |
| TASK-1 / TASK-2 能否直接满足 R7？ | **不能**。TASK-2 的规划段（§7.2）已满足；TASK-1 的读写契约满足大部分，但缺 `journalQuarantined` 入参与 0c，且组合顺序与 R7 有意不同；两者都**没有**编排层（`writeMarksIfAllowed`）、没有 NOTICE、没有端口收敛方法。 |
| 最小需要增加哪些独立接口？ | ① 新纯模块 `unsaved-mark-writer.ts`（编排）；② `AutosaveOptions.marks?: () => void`；③ restorer 侧 5 个方法（`hintBatches` / `pendingBatch` / `replaceHints` / `adoptedCarry` / `replaceAdoptedCarry`）；④ TASK-1 的 `journalQuarantined` + 0c + `'guarded-monotone'`（需单独批准）。 |

## 2. Git 基线

| 项 | 值 |
|---|---|
| 起始 HEAD（指定） | `31bea301bfeef7ea2119527baad6de72c5fdf981` |
| 父提交 | `31bea301bfeef7ea2119527baad6de72c5fdf981`（= 起始 HEAD，本分支从它直接创建） |
| 来源分支 | `wip/ui-f03-b4-04-01-dr01-task2-r1` |
| 调查分支 | `wip/ui-f03-b4-04-01-dr01-task3a-integration-audit` |
| `main`（未动） | `79b99e53ed218e06ece85c49af70d4cd2385ac3a` |
| 结束 HEAD / 远端 SHA | 本次核验时 `98272d7ac9f802b4e42f553449a825d282299e93`，`HEAD == origin/wip/ui-f03-b4-04-01-dr01-task3a-integration-audit`（其后仅追加本行文字，不再改代码与结论） |

起始核验：`HEAD` 精确等于指定 SHA；工作区与暂存区干净；`main == origin/main == 79b99e5`。

TASK-1 / TASK-2 冻结件 SHA-256（调查前后必须一致）：

| 文件 | SHA-256 |
|---|---|
| `apps/shell/src/state/unsaved-marks.ts` | `27dfc508ce243628e711c4a37adf3d12510ee4ec4a370b9662b1075457ef20c2` |
| `apps/shell/src/state/unsaved-mark-plan.ts` | `b3d9b300d68900f14cd26b7670168d6aaeea7ac53913c79bd777c1289b7cf9e6` |
| `tests/suites/126-dr01-unsaved-marks-storage.test.ts` | `829d3af9a329ff8890d321d61ef3f9c9e9d9a409cb4e651591dd67c6b58d7873` |
| `tests/suites/127-dr01-unsaved-marks-write.test.ts` | `e703e055f7929375da6a4c633064d85788266ce701ba3a0c19a60a23d16900c1` |
| `tests/suites/128-dr01-unsaved-mark-plan.test.ts` | `4b55fb776b2b193d4306208667c09984014ba0a1b72cb41b22ae26d8211b454b` |

## 3. 真实调用链

### 3.1 状态变化 → 合并写入

```
[dispatch / React state 变化]
  └─ useEffect([state, autosave])            DocumentActionsContext.tsx:1177-1179
       └─ autosave.schedule()                workspace-persistence.ts:716
            ├─ disposed? return                                    :717
            ├─ gate && !gate.allowsWrite() → return（连定时器都不排）:719
            └─ setTimer(400ms) → handle=null; write()              :721-724
                 write()                                            :707
                   ├─ gate && !gate.allowsWrite() → 'held'（零写入） :709
                   ├─ ★ marks()  ← 本报告建议的新增点（同步、异常吞掉）
                   ├─ snapshot() → null? → 'skipped'                 :710-711
                   └─ store.write(snapshot)                          :712
                        ├─ setItem(storageKeyFor(key), encoded)      :544
                        └─ setItem(LAST_KEY, {version,key,savedAt})  :545-551
```

### 3.2 离开页面 → 同步 flush

```
pagehide                                   DocumentActionsContext.tsx:1187
  └─ flush()                               workspace-persistence.ts:726
       ├─ cancel()（清掉未触发的定时器）                          :727
       └─ write()（与 3.1 完全同一条路径，同步执行，不依赖定时器）  :728
```

`beforeunload` 由 `installBeforeUnloadGuard(window, ...)` 单独安装（`:1186`），只决定是否弹原生提醒，**不写入**。

### 3.3 恢复流程与门禁（异步边界）

```
restorer.restore()                         workspace-restore.ts:857-875
  └─ run()                                 :730
       ├─ store.readLast() → null? → 不恢复，门禁不落            :731-735
       ├─ gate.hold()  ← 第一个 await 之前                        :740
       ├─ await connectLive(...)                                  :744
       ├─ await restoreTabs(...)  ← 逐个 openInBackground          :799 / :508-631
       │     └─ 期间每次 dispatch 都会触发 3.1，但 gate='held' → write() 返回 'held'
       └─ settle(report, 'release'|'seal')                        :723-728
            ├─ gate.release() / gate.seal()
            └─ onSettled(report) → autosaveRef.current.schedule()  Provider:1092
```

同步/异步边界必须说清楚的三点：

1. **门禁判定是纯同步读**（`workspace-write-gate.ts:131-133`），不依赖 React 渲染时机；
2. **恢复期间所有写入都被拦住**：`schedule()` 不排定时器（:719），`flush()` 直接 `'held'`（:709）——`pagehide` 也逃不掉；
3. **标记写入必须是同步的**（`localStorage.setItem` 本身就是同步），否则 `pagehide` 的 flush 无法保证在页面销毁前完成。TASK-1 的写接口全部同步返回，符合这一要求。

### 3.4 写入许可与"能不能写 V1"是两层

```
serializeWorkspaceForWrite(state, opts)    workspace-persistence.ts:659
  ├─ isLegacySnapshotWritable(state)       :644  （形状 + 组内成员关系）
  └─ serializeWorkspace(state, opts)       :204  （demo / 无 key / 形状不合法 → null）
```

`snapshot()` 返回 `null` 时 `write()` 返回 `'skipped'`，**存储一个字节都不动**（:711）。这条语义与标记通道**必须解耦**：布局写不下时标记仍应能写（R7 §6.2「缺口期间仍能写」）。

## 4. 存储共享关系

- 现状：`const store = useMemo(() => createWorkspaceStore(safeLocalStorage()), [])`（`DocumentActionsContext.tsx:937`）；`safeLocalStorage()`（`:514-520`）在构造阶段吞掉隐私模式异常，失败返回 `null`，由 `createWorkspaceStore` 统一降级为 `'unavailable'`。
- `StorageLike`（`workspace-persistence.ts:84-88`）与 DOM `Storage` 结构兼容；TASK-1 的每个接口都显式接收 `StorageLike | null`。
- **键空间完全分离**：
  - V1：`ws:workspace:v1:record:<key>`（`storageKeyFor`，`:483-485`）与 `ws:workspace:v1:last`（`:32`）；
  - 标记：`ws:workspace:v1:unsaved:<key>`、`…:last`、`…:moving`、`…:moving:corrupt`（`unsaved-marks.ts:28-31`）。
  两组键**没有任何交集**，且 TASK-1 的写入只出现在 `MARKS_*` / `unsavedMarkKey` 上（`unsaved-marks.ts:849, 887, 905, 1017, 1100, 1125, 1160`）。
- **建议共用同一个 `StorageLike` 实例**，但理由不是"必须共用"：同一个 `window.localStorage` 对象本来就是同一个底层存储。共用是为了：
  1. 只做一次 `safeLocalStorage()` 捕获，避免两处判定不一致（一处 `null`、一处非 `null`）；
  2. TASK-1 的守卫（`snapshotHealthy` / `snapshotConflict`）读的是同一份日志，避免"用另一个包装对象读到不同的 `getItem` 结果"。
  落地方式（TASK-3B）：把 `safeLocalStorage()` 提升为 `const storage = useMemo(...)`，分别传给 `createWorkspaceStore(storage)` 与标记编排模块。**不得**改变 V1 的键、版本（`PERSIST_VERSION`）或 `WriteOutcome` 语义。

## 5. 接口差异表

判定口径：**已满足** / **部分满足** / **尚未实现** / **契约冲突**（现有签名与 R7 不一致，需裁决）。
"位置"列的行号均来自 `31bea30` 的真实文件。

### 5.1 TASK-1 存储层 vs R7 §4.4（写入契约）

| R7 条目 | R7 出处 | 现状 | 判定 | 说明 |
|---|---|---|---|---|
| `planRecordWrite` 纯规划、决策与副作用分离 | §4.4 `:991-1012` | `unsaved-marks.ts:756-813` | 已满足 | 只读存储、不写；候选字节还过一遍 `readUnsavedMarks`（`:799-802`），与读取端共用判据。 |
| 签名 `planRecordWrite(key, payload, {txn, prev, journalQuarantined, keepEmpty})` | `:1008-1012` | `planRecordWrite(storage, key, payload, {txn, keepEmpty})`（`:756-761`） | 契约冲突 | 现状**自己读存储**而不是接收 `prev`（单快照读，避免二次读窗口），且**没有 `journalQuarantined` 入参**。属于 TASK-1A/B 范围内的有意偏差（报告已记录），TASK-3 不得擅自改。 |
| `RecordWriteOptions.journalQuarantined` | `:979-980` | 无此字段（`:660-667`） | 尚未实现 | 调用方无法告诉写入层"日志已隔离，请走 0b/0c"。 |
| 步骤 0：`unavailable` / 不可写 `invalid` → 零写入 | `:1139` | `:784-786` | 已满足 | `prev.kind === 'unavailable'` → `'unavailable'`；不可写 `invalid` → `'unreadable'`。 |
| 步骤 0b：隔离期 + `commit.txn !== null` → `'guarded'` | `:1140` | `snapshotHealthy`（`:729-732`）+ `:788` | 部分满足 | **效果上更严**：隔离期（`moving:corrupt` 存在）时**所有**记录都被 `'guarded'` 拒绝，不只 `txn !== null` 的那条。安全但不可用。 |
| 步骤 0c：隔离期 `txn === null` → 只允许单调写，否则 `'guarded-monotone'` | `:1141` | 无实现；`MarksWriteReason` 无 `guarded-monotone`（`:669-672`） | 尚未实现 | 隔离期无法写入任何**标记记录**（日志修复写除外），R7 的"只增不减"能力缺失（可用性缺口，非安全缺口）。 |
| 步骤 2：`too-many` 分段检查（合计 / `marks` / `carry`） | `:1143` | `:794-795` 只查合计 + `carry`，**不查 `marks > MAX_MARKS`** | 部分满足 | 有意偏离：`MAX_MARKS` 是展示预算而不是脏标签硬顶（`T2-C6` 的 200 脏标签必须能写）。若写入层加这条检查，T61 会直接红。 |
| 步骤 3：`too-large` 不写半份 | `:1144` | `:796` | 已满足 | 超 `MAX_MARKS_LENGTH`（896 KiB）整次拒绝。 |
| 步骤 4：`capacity`（`retention.lost > 0` / `complete === false` / `counts.notRetained > 0`） | `:1145` | `:779-782` | 已满足 | 整次拒写，旧记录逐字节不变（Suite 127 覆盖）。 |
| 步骤 5：`needWrite` 才 `setItem` | `:1146` / `:1151` | `:806-808`、`:846-854` | 已满足 | 口径是 `prev.raw === encoded && commit.txn === txn`。 |
| 步骤 6：读回校验 `digest` **与** `txn` | `:1147` | `:855-860` | 已满足 | 读回不一致 → `'verify-failed'`（`wroteRecord` 如实为 true）。 |
| 步骤 7：两者皆空 → `removeItem` + 读回 `absent` + `clearPointerIfOurs` | `:1148` | 记录侧 `:830-843`；指针清理在组合层 `:981-987` | 部分满足 | 记录删除与读回在 A 内完成；**指针清理移到了 C（`writeMarksForAutosave`）**。R7 把它算作 A 的"第 7 步"，实际拆得更干净（A 从不碰指针，I17）。 |
| `keepEmpty` 保留事务证据 | `:974-978` | `:804-805` | 已满足 | `keepEmpty !== true` 才判 `removal`。 |
| 指针写后读回 `workspaceKey` + `digest` | `:1057-1058` | `writePointer` `:865-893` | 已满足 | 另外还要求目标记录存在且 digest 相符（比 R7 更强）。 |
| 指针预修复（步骤 ③：先按旧 digest 修，再写记录，再确认） | `:1075-1077`、`:1109` | **不做预修复**（`:949-952` 注释、`:990-1001` 后置修复） | 契约冲突（有意） | 现状顺序是"先写记录 → 再按真实状态修指针"，指针写次数从"至多 2"降到"至多 1"，且不会在记录写入失败时留下指针副作用。比 R7 更保守，需在 TASK-3 文档中固定这一口径。 |
| 空计划四种情形（含"指针指向别的 key 不动"） | `:1159-1166` | `:981-987` | 已满足 | 只在 `pointerBefore.workspaceKey === workspaceKey` 时清指针。 |
| `deleteUnsavedMarks` 读回验证、`unavailable` 不算已删 | `:1171-1175` | `:1005-1022` | 已满足 | 还要求 `digest` 与 `txn` 双重证据。 |
| `MarksWriteReason` 集合 | `:983-989` | `:669-672` | 契约冲突（扩展） | 现状多一个 `'transaction-conflict'`（moving 日志未收尾即拒写，TASK-1B-R1 引入），少一个 `'guarded-monotone'`。前者是 R7 没有的**前置替身**，后者是缺口。 |
| 记录 / 指针 / 日志之间的"组合写入" | §4.4 责任矩阵 `:1117-1124` | `writeMarksForAutosave` `:953-1002` | 部分满足 | 三键**没有原子事务**（localStorage 无事务）：顺序是"判 → 写记录 → 按真实状态修指针"，日志只做守卫与冲突检测。失败后靠 `pointerNeedsRepair` 下一轮自愈。这是事实，不得在接入文档里宣称"三键原子"。 |

### 5.2 TASK-2 规划层 vs R7 §7.1 / §7.2

| R7 条目 | R7 出处 | 现状 | 判定 | 说明 |
|---|---|---|---|---|
| `collectMarkSources`：dirty 全量、不截断 | §7.1 `:2020-2044` | `unsaved-mark-plan.ts:147-203` | 已满足 | 顺序 = `state.tabs` → hints → unclaimed → pending，`seen` 跨四段共享。 |
| `pending` 必须 `hadUnsavedChanges === true` | `:2076` | `:196-199` | 已满足 | pending 不等于 dirty。 |
| `unclaimedBatch()` 携带来源 key | `:2003`、`:2077` | `KeyedBatch`（`:113-116`） | 部分满足 | **契约层已收紧**，但运行时没有实现者（见 5.3）。 |
| `pendingTabs()` 由 unclaimed 的 key 门禁 | `:2062-2067` | 改为 `pendingBatch()` **独立身份**（`:119-125`，TASK-2-R1 §R1-02） | 契约冲突（已裁决） | R7 的写法会把 pending 绑到 unclaimed 批次上；R1 已判定为缺陷并修正。TASK-3 必须按 `pendingBatch()` 接入，且**不得**用 `state.workspaceKey` 伪造。 |
| `unsavedHints()` 扁平数组 + `h.mode !== 'live'` 过滤 | `:1992`、`:2041-2043` | `KeyedBatch<PlanHintLike>[]`（`:121`） | 契约冲突（已裁决） | 同上：扁平数组无法判断来源工作区。 |
| `aliveOf(state) = Set<projectId>` | `:1189-1191` | `AliveProjects` 可辨识联合（`:213-215`），`deferred` 桶（`:217-223`） | 契约冲突（已裁决） | 现状要求调用方显式声明"可信 / 未知"，未知 → `refused:'alive-unknown'`。这是防止破坏性空计划的关键，TASK-3 必须保守传 `unknown`。 |
| `planMarkSet` 预算与分流 | §7.2 `:2080+` | `:394-497` | 已满足 | `histBudget = min(MAX_HINTS, max(0, MAX_MARKS - dirty))`，dirty 全量不截断。 |
| `fitToBudget` 收缩并重算保留账 | `:1887` | `:499-561` | 已满足 | 收缩顺序：历史尾部 → carry → 从 carry 尾部丢弃（这才是 `lost`）。 |
| 长度测量口径 | §6.2 `:1887` | `measureMarksLength`（`:574-600`）默认 `degraded=false` | 已满足 | 比 R7 的 `encodedLengthOf` 更保守（`false` = 5 字符 > `true` = 4 字符）。 |
| 计划 → 载荷 | §6.2 `:1890` | `toMarksPayload`（`:602-620`）可辨识联合 | 已满足（收紧） | 拒绝计划返回 `{ok:false}`，**不可能**产出可写空集合；TASK-3 不得绕过。 |
| 快照合并 `mergeUnsavedMarks` | — | `:641-693`，**无任何调用方** | 未接入 | TASK-3 不需要它（标记走独立键）；它属于 TASK-5/6 的 V1 合并议题。 |

### 5.3 运行时端口：R7 §7.1 的 restorer 方法（**最关键的缺口**）

R7 §7.1（`:1982-2008`）要求 6 个 restorer 方法。实际 `WorkspaceRestorer`（`workspace-restore.ts:163-188`）只有 2 个相关方法：

| R7 方法 | 现状 | 判定 | 说明 |
|---|---|---|---|
| `unsavedHints(): readonly UnsavedMark[]` | `unsavedHints(): readonly PersistedTab[]`（`:173`、实现 `:882-884`） | 部分满足 | 数据来源是 `run()` 里 `store.readLast()` 的 `snapshot.tabs` 中 `hadUnsavedChanges === true` 且未重开的条目（`:542-547`）。**没有来源 key、没有 mode 字段**（类型上恒 `live`）。 |
| `pendingTabs(): readonly PersistedTab[]` | 同名（`:177`、实现 `:885-887`） | 部分满足 | 语义 = "恢复没走完"（`:534`、`:601`、快照被接管时全量 `:752`）。**没有来源 key**。 |
| `adoptMarkHints(workspaceKey, marks)` | **不存在** | 尚未实现 | grep 全仓 `apps/shell/src` 无命中。 |
| `replaceHints(next)` | **不存在** | 尚未实现 | 因此"写入成功后才替换 hints"这条 R7 义务当前无法执行。 |
| `adoptCarry` / `adoptedCarry` / `replaceAdoptedCarry` | **不存在** | 尚未实现 | carry 目前只有 `planMarkSet` 的入参占位，运行时无人提供。 |
| `unclaimedBatch()` / `finalizeUnclaimed()` | **不存在** | 尚未实现 | 运行时没有 unclaimed 概念；`run()` 在被接管时把所有 `snapshot.tabs` 塞进 `pending`（`:751-752`），与 R7 的"unclaimed = 还没处理到的记录条目"是两种不同的东西。 |

`KeyedBatch` 身份契约（TASK-2-R1）：`owns(batch)` 要求 `ownKey` 合法 **且** `batch.workspaceKey` 合法 **且** 两者相等；`null === null` 永不认领（`unsaved-mark-plan.ts:167-172`）。

**这直接决定了一个硬结论**：当前 restorer 无法提供"可信来源身份"。备选只有两种，且第二种被任务书明确禁止：

1. 给 restorer 增加返回 `KeyedBatch` 的方法，key 取 `snapshot.workspaceKey`（它内部就有，`:731`、`:783`）；
2. 用 `state.workspaceKey` 顶替 —— **禁止**。恢复被接管、身份同步、`workspace-mismatch` 三种情况下两者不同，顶替就是跨工作区认领（T53 的唯一判据就是"key 不同即别的记录"）。

## 6. 最小接入架构

### 6.1 分层

```
Provider（只装配，不含判定）
  ├─ storage = safeLocalStorage()            ← 提升为单实例
  ├─ store   = createWorkspaceStore(storage)
  ├─ gate    = createWorkspaceWriteGate()
  ├─ restorer= createWorkspaceRestorer({...})  ← 新增 5 个方法（6.3）
  └─ autosave= createWorkspaceAutosave({
        store, gate,
        marks: () => writeMarksIfAllowed(stateRef.current, markPort, { storage }),
        snapshot: () => serializeWorkspaceForWrite(...),
     })

新纯模块 unsaved-mark-writer.ts（TASK-3B）
  writeMarksIfAllowed(state, port, deps) → MarksWriteReport
     ① mode !== 'live' → 不写（Demo 不清 Live）
     ② !isWorkspaceKey(workspaceKey) → 不写（待同步不写假键）
     ③ readUnsavedMarks(key) → unavailable / 不可写 invalid → 不写
     ④ collectMarkSources(state, port)（来源身份由 port 提供）
     ⑤ planMarkSet({dirty, historical, storedCarry, adoptedCarry, mode, alive})
     ⑥ fitToBudget(plan, (m, c) => measureMarksLength(key, m, c))
     ⑦ const p = toMarksPayload(plan); p.ok === false → 不写
     ⑧ writeMarksForAutosave(storage, key, p.payload, pointerMetaOf(state), { txn: null })
     ⑨ 仅当 record.ok 才 port.replaceHints(plan.marks) / port.replaceAdoptedCarry(plan.carry)
     ⑩ 返回结构化报告；**不抛异常**
```

### 6.2 Autosave 只增加一个可选钩子

```ts
export interface AutosaveOptions {
  store: WorkspaceStore;
  snapshot(): PersistedWorkspaceV1 | null;
  /** ★ 新增：标记通道写入钩子。在 gate 之后、snapshot 之前同步执行；异常一律吞掉。 */
  marks?(): void;
  gate?: { allowsWrite(): boolean; state(): string };
  /* 其余不变 */
}
```

`write()` 的新顺序（`workspace-persistence.ts:707-713`）：

```
gate 拒绝 → 'held'（marks 与 snapshot 都不执行）
marks()   → try/catch 吞掉（失败不影响 V1）
snapshot()→ null → 'skipped'
store.write(snapshot) → V1 原有结果
```

为什么是"gate → marks → snapshot → store.write"而不是别的顺序：

- **gate 必须最先**：恢复期 / 身份同步期，标记与 V1 都不许写（R7 §6.2 第 1 行）。
- **marks 在 snapshot 之前**：布局写不下（`snapshot()` 返回 `null` → `'skipped'`）时，标记仍应落盘；反序会让"布局缺口"顺带停掉标记。
- **marks 失败不回传**：`write()` 的返回值只描述 V1 的结果；标记有自己的报告类型。这样 `WriteOutcome` 语义完全不变，`'held'` 仍然意味着"什么都没写"（因为 marks 也没执行）。

`schedule()` **不改**：它已经先看 gate（`:719`），否决时不排定时器，因此不会出现"定时器空转但 marks 被写"。

### 6.3 restorer 需要补的最小方法（TASK-3B 只做前三个）

```ts
export interface WorkspaceRestorer {
  // 既有：unsavedHints(): PersistedTab[]; pendingTabs(): PersistedTab[];
  /** ★ 新增：历史提示，按来源快照分组。key = 恢复时读到的 snapshot.workspaceKey。 */
  hintBatches(): readonly KeyedBatch<PersistedTab>[];
  /** ★ 新增：未处理批次（独立身份，不借用 hints / unclaimed 的 key）。 */
  pendingBatch(): KeyedBatch<PersistedTab>;
  /** ★ 新增：写入成功后以落盘集合为准（R7 "写入即真相"）。 */
  replaceHints(next: readonly UnsavedMark[]): void;
  replaceAdoptedCarry(next: readonly UnsavedMark[]): void;
  adoptedCarry(): readonly UnsavedMark[];
}
```

`unclaimedBatch()` 在 TASK-3B **返回 `{workspaceKey: null, tabs: []}`**（即"没有可信来源"），`finalizeUnclaimed` 与 `adoptMarkHints` 留给 TASK-7/9。理由：现在没有 unclaimed 语义，硬造一个 `key = state.workspaceKey` 的批次就是伪造来源身份。

### 6.4 必须调整 TASK-1 的部分（**单独列出，等待批准，本轮不动**）

| # | 缺口 | 最小改动 | 为什么不能由 TASK-3 绕过 |
|---|---|---|---|
| 1 | 无 `journalQuarantined` 入参 | `RecordWriteOptions` 增可选字段，传给 `planRecordWrite` | 没有它，隔离期只能"全拒"；TASK-3 无法在调用侧表达"允许单调写" |
| 2 | 无 0c 单调写 | `planRecordWrite` 内加判据：隔离期且 `payload ⊉ stored` / `degraded` 变 / `txn` 变 / 要删记录 → `'guarded-monotone'`，零写入 | 只能在写入层判，调用侧看不到 `stored` 的逐条比较结果 |
| 3 | `MarksWriteReason` 缺 `'guarded-monotone'` | 增联合成员 | 调用方需要区分"容量不足"与"隔离期非单调" |

这三条属于"R7 契约缺口"，修不修是产品决策：**不修也能安全上线**（隔离期一律停写），只是隔离期标记不更新。TASK-3B 可以带着这个已知限制交付。

## 7. 测试矩阵（TASK-3 必须新增）

层次说明：**U** = 纯模块单测（无 React）；**I** = 装配集成（Provider 级，注入假 storage / 假 port）；**B** = 真实浏览器（Playwright / 手动证据）。

| # | 用例 | 层次 | 注入点 | 预期结果 | 现状可否通过 |
|---|---|---|---|---|---|
| 1 | gate 拒绝时零标记写入 | I | `createWorkspaceWriteGate()` 调 `hold()`；`spyStorage` | `schedule()` 不排定时器；`flush()` 返回 `'held'`；V1 与标记键 0 次 set/remove | 可（TASK-1 已保证 `'held'` 前不写；钩子位置待 TASK-3B） |
| 2 | Demo 模式不清理 Live 标记 | U | `state.mode='demo'`，预置 Live 标记记录 | 报告 `skipped:'demo'`；记录逐字节不变；`writes===0` | 可（writer 层新增） |
| 3 | workspaceKey 无效时零写入 | U | `workspaceKey=null/'bad key'` | `skipped:'no-key'`；0 次写；不生成任何数据键（`unsavedMarkKey` 返回 null） | 可 |
| 4 | `snapshot()` 为 null 时标记仍能处理 | I | `snapshot: () => null`（模拟 V1 布局缺口） | autosave 返回 `'skipped'`；标记记录**已写**（`present`）；V1 键未变 | 可（钩子在 snapshot 之前） |
| 5 | V1 旧快照不被破坏 | I | 预置 V1 record + `LAST_KEY` 原始字节，跑一次标记写入 | V1 两键 `getItem` 逐字节相同；`store.write` 未被调用 | 可 |
| 6 | 标记写入异常不阻断 V1 | I | `marks: () => { throw }` 或 storage 只对 `unsaved:` 前缀抛错 | autosave 仍 `'written'`；V1 记录已更新；无异常冒泡到 React | 可 |
| 7 | 拒绝计划零写入 | U | `alive = {kind:'unknown'}` 且有脏标签 | `toMarksPayload` → `ok:false`；`writes===0`；旧标记记录不变；`replaceHints` 未被调用 | 可 |
| 8 | 容量不足不写半份记录 | U | 200 dirty + 120 historical | 写入层 `reason==='capacity'`；`writes===0`；记录原文逐字节不变 | 可（T2-C7 已覆盖写入层，补 writer 层透传） |
| 9 | 隔离期单调写 | U | 预置 `moving:corrupt` + 一条 `txn:null` 记录，新增一条脏标签 | R7 期望：单调写成功（新集合 ⊇ 旧集合） | **当前不可通过**：`snapshotHealthy` 一律 `'guarded'`。必须标 `it.skip` / `todo` 并注明依赖 TASK-1 0c，**不得**改成"预期拒绝"来假装通过 |
| 10 | 迁移阻断时不覆盖唯一副本 | U | 预置 `moving` 条目：`from = 当前 key`，`phase='planned'` | `intent.refused==='transaction-conflict'`；0 次写；记录不变 | 可（TASK-1B-R1 已有该路径） |
| 11 | 写入成功后才替换 hints / adoptedCarry | U | port 记录调用序列 | `record.ok===true` → `replaceHints(fitted.marks)`、`replaceAdoptedCarry(fitted.carry)`；任一失败 → 两者都不调用 | 可（依赖 6.3 的方法） |
| 12 | `pagehide` 同步执行标记写入 | B | 真实页面 `pagehide` / `visibilitychange`；storage 打点 | 事件处理返回前标记键已写入（不依赖 400ms 定时器） | 可（写入全同步） |
| 13 | 来源身份不匹配的批次一条不进 | U | `hintBatches()` 返回 `key='other'` 与 `key=null` 两组 | 只有 `key===当前 key` 的批次进入 `historical`；`counts.hints` 只算它 | 可（TASK-2 已覆盖 collect，补 writer 装配） |
| 14 | 恢复期 flush（pagehide）不写标记 | I | `gate.hold()` 后直接 `flush()` | `'held'`；标记键 0 次写（避免"恢复中关页面"写出残缺集合） | 可 |

第 9 项是本轮唯一被**明确阻断**的用例：它的期望值来自 R7，而实现侧没有该能力。按项目规矩，用例先落地为"已知失败 / 跳过并注明依赖"，不得改判据。

## 8. 风险与任务依赖

| 级别 | 项 | 依赖 | 说明 |
|---|---|---|---|
| P0 | 隔离期无单调写（0c） | TASK-1 改动批准 → TASK-7 | 不影响安全（全拒），影响可用性；隔离期标记停止更新，提示会滞后 |
| P0 | 未收尾迁移没有 `flushMigrationJournal` | TASK-7 | `snapshotConflict` 会让本 key 每轮 `'transaction-conflict'`，标记长期不写 |
| P0 | 可信来源身份拿不到 | TASK-3B（restorer 5 方法） | 不补就只能用 `state.workspaceKey` 伪造 → 明确禁止 |
| P1 | 首次指针失败的启动发现 | TASK-4 | `restorer.run()` 以 `store.readLast()` 为入口（`:731`）；只有标记记录、没有 V1 记录时**根本不会进入恢复**，标记不会被发现 |
| P1 | 跨窗口删除安全（读回非原子） | TASK-7 | TASK-1 的 `deleteUnsavedMarks` 是"读 → 删 → 读回"，两个窗口之间仍有窗口期 |
| P1 | 旧 V1 `hadUnsavedChanges` 复活 | TASK-5 / TASK-6 | 标记消费后 V1 仍带着 `hadUnsavedChanges`，下次恢复又变成 hints。TASK-3 **不解决**，也不宣称解决 |
| P2 | 配额顺序 | TASK-9 / 产品裁决 | 标记记录上限 896 KiB，V1 上限 64 KiB，同一 origin 配额约 5 MiB。marks 先写可能吃掉配额导致随后的 V1 `setItem` 抛 `QuotaExceededError`（V1 得到 `'quota'`，布局这次不保存）。目前**没有**保留额度或逆序策略；必须显式决策，不能默认"不会发生" |
| P2 | 多工作区记录累积 | TASK-9 | 每个 workspaceKey 一条记录（≤896 KiB），切换工作区不清理旧键 → 长期膨胀。`identitySync.onDropRecord` 只清 V1（`:955`），不清标记 |
| P2 | `replaceHints` 缺失导致提示无法收缩 | TASK-9 | 没有消费/清理时 hints 恒等于上次 V1 快照的 `hadUnsavedChanges` 标签，幂等；一旦 TASK-9 做消费，必须同步 `replaceHints` |
| P2 | NOTICE 次数与文案 | TASK-3B 收尾 | R7 §6.2 要求按 `capacity` / `guarded` / `guarded-monotone` 分别提示；本轮 writer 先返回结构化报告，提示留给 Provider |

**明确阻断、不得降级为成功的三处**：

1. 隔离期单调写（用例 9）——实现没有，就不许写"已支持"；
2. 未收尾迁移（`flushMigrationJournal` 缺失）——标记写入必须被拒，而不是"尽力写一半"；
3. 来源身份不可核验（`KeyedBatch.workspaceKey === null`）——必须一条不认领，而不是"当作当前工作区"。

## 9. 源码行号索引（本报告引用）

| 文件 | 引用行 |
|---|---|
| `apps/shell/src/state/workspace-persistence.ts` | 32 `LAST_KEY`；40 `MAX_SNAPSHOT_BYTES`；84-88 `StorageLike`；126 `isWorkspaceKey`；204 `serializeWorkspace`；483 `storageKeyFor`；537-575 `createWorkspaceStore`；539-559 `write`；644 `isLegacySnapshotWritable`；659 `serializeWorkspaceForWrite`；671-683 `AutosaveOptions`；693-735 `createWorkspaceAutosave`；707-713 `write`；716-725 `schedule`；726-729 `flush` |
| `apps/shell/src/state/workspace-write-gate.ts` | 68-135 `createWorkspaceWriteGate`；82-115 三态迁移与 `adopt`；116-124 身份轴；131-133 `allowsWrite` |
| `apps/shell/src/state/DocumentActionsContext.tsx` | 514-520 `safeLocalStorage`；710 `gate`；726 `autosaveRef`；937 `store`；946-958 `identitySync`；1068-1095 `restorer`；1092 `onSettled`；1099-1117 `autosave`（1108-1114 `snapshot`/`carryOver`）；1127-1132 启动恢复；1177-1179 节流 effect；1182-1192 `pagehide` |
| `apps/shell/src/state/workspace-restore.ts` | 108-161 `RestoreDeps`；163-188 `WorkspaceRestorer`；173/177 两个既有方法；386 `createWorkspaceRestorer`；391-392 `hints`/`pending`；508-631 `restoreTabs`；542-547 hint 产生；723-728 `settle`；730-741 `run` + `gate.hold`；751-752 被接管；799-801 落 `hints`/`pending`；882-887 两个访问器 |
| `apps/shell/src/state/unsaved-marks.ts` | 28-31 键；43 `MAX_MARKS_LENGTH`；51 `unsavedMarkKey`；413-489 `readUnsavedMarks`；506 `readPointer`；598-609 `readQuarantine`/`isQuarantined`；660-667 `RecordWriteOptions`；669-672 `MarksWriteReason`；728-736 `snapshotHealthy`/`storageHealthy`；742-750 `snapshotConflict`；756-813 `planRecordWrite`；816-862 `writeMarksRecord`；865-893 `writePointer`；896-910 `clearPointerIfOurs`；913-927 `pointerNeedsRepair`；953-1002 `writeMarksForAutosave`；1005-1022 `deleteUnsavedMarks`；1113-1136 `quarantineMoving`；1146-1169 `rebuildMovingFromScratch`；1176-1198 `repairJournal` |
| `apps/shell/src/state/unsaved-mark-plan.ts` | 93-102 `PlanTabLike`；105-107 `PlanHintLike`；113-116 `KeyedBatch`；119-125 `MarkHintPort`；127-130 `PlanStateLike`；147-203 `collectMarkSources`；213-215 `AliveProjects`；225-270 `partitionMarks`；328-353 `PlanRefusal`/`MarkPlan`；394-497 `planMarkSet`；499-561 `fitToBudget`；574-600 `measureMarksLength`；602-620 `toMarksPayload`；641-693 `mergeUnsavedMarks` |
| `docs/evidence/ui-f03-b4-r4-01-dr01/mark-channel-design.md` | 951 §4.4；979-989 选项与 reason；1075-1077 预修复；1109-1141 两张守卫表（0b `:1140`、0c `:1141`）；1159-1166 空集合四情形；1189-1191 `aliveOf`；1827 §6.2；1868-1877 `quarantined` 与 `quarantineMarks`；1889-1911 写入与 `replaceHints`；1980 §7.1；1986-2008 端口；2020-2070 `collectMarkSources`；2076-2078 四条硬规则 |

## 10. 未解决问题（本轮不回答，留给后续任务）

1. **配额顺序**：marks（≤896 KiB）先写是否会在极端情况下挤掉 V1（≤64 KiB）的写入？需要产品/工程裁决（保布局还是保标记提示），本轮只记录，不假定。
2. **`alive` 的可信判据**：Provider 目前没有"项目列表已加载完成"的显式标志（`types.ts:328-335` 只有 `projects` 数组）。TASK-3B 必须给出"空列表 = 未知，不是空集"的判定，否则多项目模式下会把带 `projectId` 的标记判成"项目已移除"而 drop。
3. **多工作区清理**：`identitySync.onDropRecord` 只清 V1（`DocumentActionsContext.tsx:955`）；标记键由谁清理、何时清理，属于 TASK-7/9。
4. **hints 与 V1 `carryOver` 双写**：当前 `carryOver` 直接取 `restorer.unsavedHints() + pendingTabs()`（`:1113`），接入标记后同一批条目会同时出现在 V1 与标记记录里。过渡期是刻意的（两通道各自自洽），但必须保证"标记消费后 V1 也同步"，否则旧提示复活（P1，TASK-5/6）。
5. **`transaction-conflict` 的对外语义**：R7 没有这个 reason。接入层要决定它算"延后"（下一轮重试）还是"需要用户介入"。目前建议按延后处理，与 `flush.blocks` 一致。

## 11. 本轮文件变更清单

| 文件 | 变更 |
|---|---|
| `docs/evidence/ui-f03-b4-r4-01-dr01/task3a-integration-audit.md` | **新增**（本报告） |

未修改：`unsaved-marks.ts`、`unsaved-mark-plan.ts`、Suite 126/127/128、`DocumentActionsContext.tsx`、`workspace-persistence.ts`、`workspace-restore.ts`、`workspace-write-gate.ts`、`main`。
未执行：合并任何分支、启动 TASK-3 正式实现、启动 TASK-3B。

## 12. 提交

| 项 | 值 |
|---|---|
| 调查提交 | `ad63b451c784ae7075e5113a0ddd4917ab3b1a4b`（本报告） |
| 哈希补录提交 | `98272d7ac9f802b4e42f553449a825d282299e93`（改本节与 §2 的结束 HEAD 行） |
| 结束 HEAD / 远端 SHA | 见 §2；核验时 `98272d7`，与 `origin/wip/ui-f03-b4-04-01-dr01-task3a-integration-audit` 相同 |

父提交 `31bea30`；分支从指定 SHA 直接创建，未经过任何中间分支。

核验命令与结果（提交前执行）：`git diff --check` 退出码 0；`git status --porcelain` 只有本报告；§2 的五个 SHA 前后一致；`main` 仍为 `79b99e5`。

## 13. 声明

本轮为**只读调查**：未修改任何生产代码、未修改任何既有测试、未接入运行时、未合并分支。本报告中的"建议接口"全部标注为待实施（TASK-3B），没有把设计当现状。
