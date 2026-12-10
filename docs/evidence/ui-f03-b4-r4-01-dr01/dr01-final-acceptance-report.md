# UI-F03-B4-R4-01-DR01-FINAL · 未保存标记保护专项最终验收

> 性质：DR01 **最终专项验收**。生产实现（Host、Client、状态机、Coordinator、SyncStore、
> 恢复生命周期、自动保存、标记 Writer）全程冻结，本轮只做需求追溯、契约核验、证据校正、
> 门禁复核与报告。
>
> 结论先行（两个结论**不是**同一个）：
>
> 1. **DR01 功能专项**：在本文 §11 明确的能力边界内，**达到验收条件**。原始问题
>    （G 项严格守卫把未保存历史标记一起阻断，导致"下次启动静默重开成 CLEAN 标签"）
>    已被独立标记通道关闭，且没有放宽 G 项、没有引入正文持久化、没有把提示伪装成恢复。
> 2. **整个工程是否达到安全发布条件**：**不能由本轮给出肯定结论**。文件对象身份风险
>    （RISK-FS-IDENTITY-01 / -02）仍未关闭，且协议层存在 §11 列出的能力边界。
>    本轮不宣称、也不暗示"项目已可发布"。

---

## 1. Git 基线与范围

| 项 | 值 |
|---|---|
| 指定基线 | `d31bf424ce8ce145fa49a12e9fc7149952ce40bd` |
| 直接父提交 | `3b40e801b564629f48d1585b09e7a4e7796a7ec2` |
| 提交链校正（C07） | `53f9a0a` → `3b40e80` → `d31bf42`（不是 `53f9a0a → d31bf42` 的直连） |
| 来源分支 | `wip/ui-f03-b4-04-01-dr01-task3e-5-r1-evidence-closure` |
| 本轮分支 | `wip/ui-f03-b4-04-01-dr01-final-acceptance` |
| 冻结 main | `79b99e53ed218e06ece85c49af70d4cd2385ac3a`（未动） |
| 禁止操作 | 未 amend / rebase / merge / Worktree，未合并 main |

执行前核对（全部成立）：本地 HEAD = 基线；HEAD 父 = `3b40e80`；来源远端 SHA = 基线；
工作区与暂存区干净；新分支本地与远端均不存在；`main == origin/main == 79b99e5`。

**允许的改动，实际只改了两类**：

1. `tests/suites/138-dr01-cross-window-integration.test.ts`（证据尾项修正，60 → 77 例的最终形态）
2. `docs/evidence/ui-f03-b4-r4-01-dr01/**`（本报告、需求追溯矩阵、最终门禁日志与证据清单）

生产冻结核验见 §9：`apps/shell`、`apps/server`、`packages/**`、`plugins/**`
相对基线**零改动**。

---

## 2. DR01 原始问题（按原始需求复述，不按实现复述）

### 2.1 触发链

`UI-F03-B4-R4-01` 把标签栏下沉到 `ViewGroup` 之后，同一个窗格里可以同时放多个文档。
旧版 V1 布局快照没有"组内标签成员关系 / 顺序"这个字段，因此
`legacySnapshotGaps().membership === true`。`G-STRICT-GUARD` 的产品决定是
**严格方案 A：只要布局无法被 V1 完整表达，就不得覆盖存储里的有效旧快照**，
于是 `isLegacySnapshotWritable()` 返回 `false`，`serializeWorkspaceForWrite()` 返回 `null`。

问题在于：`hadUnsavedChanges` 当时**只是 V1 记录里的一个布尔字段**，与布局、比例、焦点
共用同一条记录、同一个键、同一道写入闸门。闸门一关，**标记也一起写不进去**。

### 2.2 用户可见后果（P1，不是 P0）

在同一窗格打开 ≥2 个文档、编辑其中任意一份、不关闭多余标签，直接关页面：

1. `pagehide` → `flush()` → `'skipped'`，存储一个字节不动；
2. 下次启动，旧记录里该文件仍是 `hadUnsavedChanges: false`；
3. DR-01 的"有未保存内容 → 不自动重开"分支不成立，文件被**自动重开成 CLEAN 标签**，
   显示磁盘旧内容；
4. 界面还会写「已恢复 N/N 个文件标签」——**主动误导**。

### 2.3 必须同时成立的三条事实（不得互相冒充）

| 事实 | 结论 |
|---|---|
| 未保存**正文**是否可恢复 | **从来不成立**：buffer 未持久化，`PersistedTab` 没有 buffer 字段 |
| 本轮丢失的是什么 | **只是提示**（"这个文件上次有未保存内容"） |
| 修好标记通道能得到什么 | **只有提示**：下次启动会提醒，不会恢复任何字符 |

因此本专项的验收语言统一为「历史未保存标记 / 提醒」，**不**使用"草稿恢复""正文恢复"。
原始问题是"提示被 G 项误伤"，不是"正文无法恢复"——后者是既有设计，已披露。

---

## 3. 原始产品决策

| 决策 | 内容 | 状态 |
|---|---|---|
| G 项严格方案 A | 布局表达不了时**不覆盖**有效旧快照；`flush()` 返回 `'skipped'`，旧记录逐字节不变 | 已批准，**本轮未改一字** |
| 独立标记通道 | 新键只存 `(projectId, path)`，**受写门禁约束、不受布局许可约束** | 已实现并验收 |
| 不持久化正文 | 标记不是草稿；不改 `serializeWorkspace`；不引入 buffer | 已实现并验收 |
| 分层职责 | A 序列化能力 / B 可恢复性 / C 布局写入许可 / D 标记写入许可，四层互不替代 | 已实现并验收 |
| 提示诚实 | 「未自动恢复（正文未持久化）」，不得出现"已恢复草稿"类文案 | 已实现，套件 131 + `workspace-restore` 文案 |

设计依据：`docs/evidence/ui-f03-b4-r4-01-dr01/investigation.md`（只读调查）、
`mark-channel-design.md`（R7 收敛设计，D01–D07 + I1–I38）、
`docs/36_UI-F03-B3_ViewInstance与DocumentSession分离.md` §18 / §18.13（G 项 ADR 与已披露代价）。

---

## 4. 需求追溯矩阵

### 4.1 原始需求 → 决策 → 实现 → 证据

| # | 原始需求（可验收表述） | 决策 / 实现 | 主要证据 | 等级 | 状态 |
|---|---|---|---|---|---|
| R01 | 布局无法被 V1 表达时，**不得覆盖**有效旧布局快照 | G 项严格方案 A：`isLegacySnapshotWritable` → `serializeWorkspaceForWrite` 返回 `null` | 套件 125（G-STRICT）；138 `B3-1` / `B3-3` / `D06-1`；真实浏览器 `C3`（旧 key 逐字节不变） | L1–L4 | 关闭 |
| R02 | 缺口期间，未保存历史标记**必须能落盘** | 独立标记键 + `autosave.write()` 中 `gate → marks() → snapshot() → store` | 套件 126–129；138 `B1-1`…`B3-3`；浏览器 `C2`（标记 265 → 309 字节） | L2–L4 | 关闭 |
| R03 | 标记只存 `(projectId, path)`，不含正文 / 运行期 id | `unsaved-marks.ts` 白名单 + `hasForbiddenKey` 递归检查 + 字节预算 | 套件 126（存储契约）、127（写入）；设计 I2 / I19 | L1–L2 | 关闭 |
| R04 | 恢复时历史标记必须提示，且**不得冒充正文恢复** | `workspace-restore` 的 `unsaved-changes` 分支 + 诚实文案；标记只作为 hints 参与 | 套件 33 / 120 / 131；138 `D07-1`；浏览器 `C2` 恢复 | L2–L4 | 关闭 |
| R05 | 提示不得被下一次写入静默抹掉（DR-03）；用户处理后不得复活 | `carryOver` + 写入侧 `seen` 去重 + 显式消费点（CLEAN / COMMITTED） | 套件 130 / 131；138 `B4-1`；浏览器 `C3` / `D2a` | L2–L4 | 关闭 |
| R06 | 没有 V1 快照时，用独立指针 + 只读探测 + 链式认领，不切模式/不 applyUi | D01：`unsaved:last` 指针 + `moving` 日志 + 逐跳验证 | 套件 126 / 129 / 130；设计 §5；浏览器未覆盖该分支（见 §11） | L1–L2 | 关闭（单测）/ 未做 L4 |
| R07 | 过期标记只在 `absent` 时清理，且同步替换 hints | D02：三态 `present/absent/unknown`；恢复被接管时不 prune | 套件 129 / 130；138 `D02-*` / `D04-*` | L2 | 关闭 |
| R08 | 标记来源 = 脏标签 ∪ hints ∪ **绑定当前 key** 的 unclaimed/pending | D03：`collectMarkSources` + `partitionMarks`；`null` 批次不认领 | 套件 128 / 130；138 `B4-1`、`D02-1`、`D02-4` | L2 | 关闭 |
| R09 | 消费只在"打开成功且 CLEAN"或"COMMITTED 且 dirty=false" | D04：`openNode` / `SAVE_RESULT` 两个消费点；点击不消费 | 套件 130 / 131；设计 §8 | L2 | 关闭 |
| R10 | 工作区身份变化：**迁移而非清空**，可重试、可跨重启 | D05：事务日志 + 内容指纹 + 多跳链 + tombstone | 套件 130 / 137 / 138 `D02-*`；浏览器 `D2a` / `D2b` | L2–L4 | 关闭 |
| R11 | 标记写入受门禁双轴约束、**不受**布局许可约束，位置在 `snapshot()` 之前 | D06：`gate.allowsWrite()` → `marks()` → `snapshot()` | 套件 129；138 `B1-1`…`B2`；浏览器 `C2` | L2–L4 | 关闭 |
| R12 | 独立键 / 独立版本 / 白名单 / carry / 四态 / fail-closed / 不降级为空集 | D07：`MARKS_VERSION = 1`；`present/absent/invalid/unavailable` | 套件 126（存储）；138 `B3-2` | L1–L2 | 关闭 |
| R13 | 可信成员集合**唯一来源**是严格 Client 解析后的 Host 快照 | `verified-projects` 机器 + 桥接；`verifiedForWrite()` 唯一出口 | 套件 134–136；138 `C01`–`C08`、`A01`–`A08b` | L2–L3 | 关闭 |
| R14 | `mutating` 不产生证据；失败 ≠ 空集；`UNAVAILABLE` ≠ 已移除；旧快照 ≠ 当前 | 状态机 + 摘要/身份/模式 ABA；`unknown` 保守 | 138 `C02` / `C05` / `C06` / `C07` / `C08`、`A07`；浏览器 `D2b` | L2–L4 | 关闭 |
| R15 | 票据一次性、私有阶段认领、旧生命周期失效、SyncStore 重入拒绝 | 票据 + `settleOperation` 判定链 + 代次/修订 | 套件 137；138 `C09` / `C10`；`A01`–`A06` | L2–L3 | 关闭 |
| R16 | `held` / `sealed` / `identityPending` 保护；`pagehide` 不绕过；`unknown` 拒写；`verified` 恢复；多工作区归属 | 门禁三态 + 身份轴；autosave `flush()`；Writer 的 `alive-unknown` | 138 `B1-1` / `B1-2` / `B1-3` / `B2` / `B3-2` / `B4-1`；`C2` | L2–L4 | 关闭 |
| R17 | 用户能区分：标签恢复 / 历史提醒 / 正文未恢复 / 标记写入失败 / 身份不匹配 / 接管 | 六类文案 + `NOTICE_TEXT` 的 17 个状态（成功项不暗示正文） | 套件 131；138 `D07-1` / `D07-2`；浏览器 `C3` / `D2b` 实录 | L2–L4 | 关闭 |
| R18 | StrictMode 启动恢复只有一个有效所有者 | R3A 可取消的启动安排；`connectionCancelled` 三元判据 | 套件 136 `T3E4-T1…T5`；R3A 浏览器 B1–B7 | L2–L4 | 关闭 |

### 4.2 最终复审 B01–B07 逐项核验

| 项 | 契约 | 核验结果 | 证据 |
|---|---|---|---|
| **B01** | 标记存储独立于 V1；保留合法文件身份；不存正文；严格校验；预算与降级；存储失败不破坏有效历史 | **成立**。键前缀 `ws:workspace:v1:unsaved:`，记录/指针/迁移日志三件套；白名单 + `hasForbiddenKey`；`MAX_MARKS 120` / `MAX_HINTS 96` / `MAX_CARRY 48` / `896 KiB`；`invalid/unavailable` 不写不删 | 套件 126 / 127 / 128 / 129；138 `B3-2` |
| **B02** | V1 表达不了时不覆盖旧快照；标记独立工作；正文保存不受限；恢复可表达后恢复写入 | **成立**。`B3-1` 真实 `flush()` → `'skipped'`，记录与 `last` 逐字节不变、布局写入次数 +0；同一次 `flush()` 标记照写；`B3-3` 缺口消失后 V1 恢复写入且文档记录一条不少 | 138 `B3-1` / `B3-3` / `D06-1`；套件 125；`C3` |
| **B03** | 首次 await 前合上恢复门禁；历史标记不冒充正文；pending/hint/unclaimed/carry 按契约；来源 key 不被吞；用户接管后旧结果不覆盖新选择 | **成立**。门禁在恢复启动时同步 `hold()`；`B4-1` 三类来源分别处理（`projectId=null` 只进 carry）；`D02-1` / `D02-4` 绑定 key；套件 33 / 120 覆盖接管 | 138 `B4-1`、`D02-*`；套件 33 / 120 / 130 |
| **B04** | 唯一证据 = 严格解析后的 Host 快照；`mutating` 不可信；失败 ≠ 空集；`UNAVAILABLE` ≠ 移除；旧快照不冒充；`verifiedForWrite` 出口有效 | **成立**。`A01`/`A03`/`A05` 真实 mutating；`C08` 404/500/502/HTML/非 JSON 全 `unknown`；`A07` 与 `D2b` 证明 UNAVAILABLE 仍是成员；`A08b` 证明同实例接受更低 revision | 138 `C01`–`C08`、`A01`–`A08b`；`D2b` |
| **B05** | 票据一次性；私有阶段认领；成员/摘要/模式 ABA；旧生命周期失效；SyncStore 重入拒绝；未知结果污染保护；StrictMode 单一所有者 | **成立**。`C09-5` 未经阶段登记不能过 `owns()`；`C07` 三类 ABA；`C10` 重连作废；`T3E4-T1…T5` 单一所有者 | 138 `C07` / `C09` / `C10`；套件 136 / 137 |
| **B06** | held/sealed；identity pending 独立；pagehide 不绕过；unknown 保守；verified 恢复；多工作区归属 | **成立**。`B1-1` 零写入、不排定时器；`B1-2` 保护到显式提交；`B1-3` 身份轴独立；`B2` 真实 `pagehide` 触发 flush 且未绕过门禁（布局写入 = 记录 + last 两处）；`B3-2` unknown 旧字节不动 | 138 `B1`–`B3`；`C2` / `C3` |
| **B07** | 六类提示可区分，不增加误导性成功提示 | **成立**。`workspace-restore` 只在 `draftsPending>0` 时写「未保存内容，未自动恢复（正文未持久化）」；`NOTICE_TEXT` 对 `verify-failed` / `delete-unconfirmed` 明确写"未能确认/可能仍保留"，成功项不暗示正文 | 套件 131；138 `D07-1` / `D07-2`；`C3` notice 实录 |

---

## 5. 生产架构最终状态（冻结态）

```
Shell / DocumentActionsContext（编排）
 ├─ autosave.write():
 │    gate.allowsWrite()?  ── 否 → 'held'（两个存储都不碰）
 │    → flushMigrationJournal()（事务未收尾 → 本轮让位）
 │    → writeMarksIfAllowed()   ← 不受布局写入许可约束
 │    → serializeWorkspaceForWrite()  ← G 项严格方案 A
 │    → workspaceStore.write()（记录 + last 指针）
 ├─ bootRestore():  record? ─┬ matched   → restore（adopt marks）
 │                           ├ mismatch  → ui-only + adoptMarks
 │                           └ no record → unsaved:last 指针 → 只读探测
 ├─ workspaceKey 边沿: 迁移（日志 + 指纹 + 多跳链 + tombstone）
 └─ openNode / SAVE_RESULT: 消费点（CLEAN / COMMITTED）
```

| 模块 | 职责 | 关键事实 |
|---|---|---|
| `unsaved-marks.ts`（1205 行） | 存储模型与读写原语 | 键 `ws:workspace:v1:unsaved:<key>` / `…:last` / `…:moving` / `…:moving:corrupt`；`MARKS_VERSION = 1`；四态读取；整份 fail-closed；`digestOf` 覆盖写入集合 |
| `unsaved-mark-plan.ts`（693 行） | 纯计划：来源、分流、预算、合并 | `collectMarkSources` / `partitionMarks` / `planMarkSet` / `fitToBudget` / `mergeUnsavedMarks` / `accountRetention` |
| `unsaved-mark-writer.ts`（365 行） | 唯一写入入口 | 17 个 `MarkWriterStatus`；记录写后读回校验；指针 `confirmed/repaired/failed/cleared`；失败不删旧数据 |
| `unsaved-mark-runtime.ts`（209 行） | 运行时端口与活性判据 | `createMarkRuntimePort`；`aliveForWrite` → `trusted` / `unknown(loading|unavailable|incomplete)`；`NOTICE_TEXT` |
| `workspace-write-gate.ts`（135 行） | 双轴门禁 | `open/held/sealed` + `identityPending`；`allowsWrite() = state==='open' && !identityPending` |
| `workspace-persistence.ts` | V1 布局 + autosave | `serializeWorkspaceForWrite` 先问许可再序列化；`createWorkspaceStore.write()` 写记录 + `LAST_KEY` |
| `verified-projects{,-sync,-coordinator}.ts` | 证据链 | 严格解析 Host 快照；`mutating` 不成证据；摘要/成员/模式不一致即 `unknown`；`verifiedForWrite()` 唯一出口 |
| `workspace-restore.ts` | 恢复与提示 | `unsaved-changes` 分支在项目与文件解析之前；文案「未自动恢复（正文未持久化）」 |

数据流上的三条硬边界（本轮未改）：

1. **V1 记录格式不变**：8 个白名单字段，`tabs` 每条只有 `projectId/path/mode/hadUnsavedChanges`。
2. **正文链不变**：`provider.writeConditional` 与快照/标记完全无关。
3. **标记不是 V1 的一部分**：独立键、独立版本、独立预算，读写都走独立函数。

---

## 6. 数据保护不变量（验收所依赖的最小集合）

| 不变量 | 含义 | 证据 |
|---|---|---|
| I1 | V1 形状与 `serializeWorkspace` 一行不改；G 项严格方案 A 一字不动 | 套件 125；138 `B3-1` / `D06-1`；生产冻结 |
| I2 | 标记只存 `(projectId, path)`，无正文、无运行期 id（递归键检查） | 套件 126；`hasForbiddenKey` |
| I3 | 标记写入经 `gate.allowsWrite()`，**不经** `isLegacySnapshotWritable` | 138 `B1-1`…`B3-3` |
| I4 | 恢复语义不变（`skipped.reason` / notice / `draftsPending`） | 套件 33 / 131 |
| I6 | 任何写入返回结果与阶段；失败不删旧数据、不更新指针 | 套件 127 / 129 |
| I8 | 恢复被接管后旧任务不产生副作用（不 prune、不报 restored、不发成功 NOTICE） | 套件 33 / 120；设计 §10.3 |
| I11 | 读取四态；`invalid/unavailable` 禁止写入、删除、指针与日志变更 | 套件 126；138 `B3-2` |
| I15 | unclaimed / pending 属于某一把 key，只能进该 key 或其迁移 | 138 `D02-1` / `D02-4` / `B4-1` |
| I19 | 容量只有两种诚实结局：全保住，或整次拒写（旧记录逐字节不变） | 套件 128 / 129 |
| I23 | 交付必须两侧可验证（`digest` + `txn`），`present` 不是交付证据 | 套件 130 / 设计 §9.3 |
| I25 | 指针自描述：`pointer.digest === record.commit.digest` | 套件 127 / 130 |
| I31 | 四个事实分别可判：写过 / 含本次计划 / 交付后被合法消费 / 来源可删 | 套件 130；设计 §3.1 |
| I32 | 事务未收尾时消费只改内存，不落盘 | 套件 130 / 137 |
| I33 | 事务身份显式给出、永不复用；`savedAt` 复用以内容指纹为准 | 套件 127 / 130 |

---

## 7. 已有测试与真实浏览器证据

### 7.1 套件矩阵（本轮最终字节）

| 套件 | 内容 | tests / pass / fail | 日志 |
|---|---|---|---|
| 124 | R4-01 组标签（H01–H16） | 16 / 16 / 0 | `logs-dr01-final/suite124-final.log.txt` |
| 125 | G 项严格守卫 | 6 / 6 / 0 | `suite125-final.log.txt` |
| 126 | 标记存储契约 | 70 / 70 / 0 | `suite126-final.log.txt` |
| 127 | 标记写入 | 75 / 75 / 0 | `suite127-final.log.txt` |
| 128 | 标记计划 | 62 / 62 / 0 | `suite128-final.log.txt` |
| 129 | 标记 Writer | 33 / 32 / 0（1 todo 既有） | `suite129-final.log.txt` |
| 130 | 标记运行时集成 | 31 / 31 / 0 | `suite130-final.log.txt` |
| 131 | autosave 与提示 | 16 / 16 / 0 | `suite131-final.log.txt` |
| 132–137 | 列表 fail-closed / state 端点 / Client / 证据机 / 接线 / 同步归属 | 23 / 10 / 39 / 83 / 149 / 19，全 0 fail | `suite132..137-final.log.txt` |
| **138** | 跨窗口矩阵 + A/B 组 | **77 / 77 / 0** | `suite138-final.log.txt` |
| 10 / 32–38 | 恢复 / 持久化契约 / 写门禁 / 身份 | 4 / 17 / 21 / 7 / 5 / 4 / 5 / 6，全 0 fail | `suite{10,32..38}-final.log.txt` |
| 54 / 57–59 / 62–63 / 66 / 68–69 | 添加 / 移除 / 身份同步 / 并发 / 持久化恢复 | 54 / 16 / 9 / 7 / 7 / 1 / 4 / 2 / 17，全 0 fail | 同名日志 |
| 79 / 80 / 119–122 | 恢复接管 / 回收 / 事务终态 / 关闭仲裁 | 5 / 8 / 12 / 8 / 10 / 21，全 0 fail | 同名日志 |

### 7.2 真实浏览器证据与**等级**

| 证据 | 证明什么 | 等级 | 不能证明什么 |
|---|---|---|---|
| R3A B1–B7（`logs-task3e4-r3a/`） | StrictMode 启动恢复的单一所有者与真实接管（含首次 403 失败与修正） | L4（静态 Multi） | 不能证明 `/api/workspace/state` 200；该夹具没有 runtime 快照 |
| 3E-5 E01–E08（`logs-task3e5/`） | 非空 marks 在恢复/失败/接管/生产构建下的**不被破坏**；E08 有真实 `/api/save` 200 | L4（部分 L3） | **没有任何一次** `/api/workspace/state` 200：E01 记录 404，其余 run 只有请求无成功响应（E02 为注入失败）。**不得**宣称 verified |
| R1 `C2-official-1` | 真实 Managed Host 上 verified 正常活性：快照 200、key/成员一致、标记 265 → 309 字节、历史标记保留 + 新增 `notes.md` | **L4 + 真实 Host L3** | 不证明 mark 记录以外的布局在缺口期的行为（由 B3 单测承担） |
| R1 `C3-official-1` | 同一页面未刷新：拦断 → 真实添加（旧 key 逐字节受保护、新 key 有布局无 marks）→ 解除 → **再次添加同一目录（Host 零变更）重新核验** → 写入真的落地（351 字节） | **L4 + 真实 Host L3** | **不是原地 resync**；恢复入口是"重复添加 → 零变更 → 重新核验"这条真实用户路径 |
| R1 `D1-official-3` | 两个页面各自 CDP session（`80A2A5A6…` / `0C55584A…`）；A 真实添加；B 重连前可写（控制组）；B **页面重载**后拿到含新项目的快照；B 打开未被标记过的 `doc.md` → 351 字节，只出现在 B 页 `setItem` | **L4 + 真实 Host L3** | **不是原地 resync**（是 `Page.reload()`）；同源共享 localStorage，归因只看本页 `setItem` |
| R1 `D2a-official-1` | 移除：旧 key marks `[project-b::doc.md]` 262 字节原样；新 key marks 空、布局仍有 `doc.md`（dirty） | L4 + L3 | 不证明跨窗口强一致 |
| R1 `D2b-official-1` | 根不可用：Host 返回 `UNAVAILABLE`，成员不裁剪；旧 key 记录完整（265 字节 + 2 标签）；新 key marks 空 | L4 + L3 | 不证明"UNAVAILABLE 会被清理"（恰恰相反） |
| 原始 CDP 数据 | `targetId`、URL、网络状态、该页 `setItem` 序列、恢复结果、文档状态 | L4 | 不替代单测判别力 |

**证据使用规则**：单实例不冒充双窗口；模拟 HTTP 不冒充真实 Host；门禁状态检查不冒充
autosave 行为验证；200 不单独构成 verified；`pagehide` 事件触发不等于真实浏览器关闭
（R1 `B2` 用真实事件 + 真实 autosave，等级 L2）。

### 7.3 已有变异探针

| 探针 | 变异 | 咬住 | 结果 |
|---|---|---|---|
| `M-R1-A` | `allowsWrite()` 恒真 | `D03-1`、`D03-2`、`B1-1`、`B1-2`、`B1-3`、`B2` | 6 BITTEN |
| `M-R1-B` | 跳过 `UNAVAILABLE` 成员 | `C02-1`、`C05-3`、`D04-1`、`L3-03`、`A07` | 5 BITTEN |
| `M-R1-C` | 可信成功后不 `host.schedule()` | `D05-1` | 1 BITTEN（判别面窄，如实记录） |
| `M-R1-D` | `owns()` 恒真（跨 key 认领） | `D02-1`、`D02-4`、`A02` | 3 BITTEN |
| R3A M37–M40 | StrictMode 启动安排 | 见 `logs-task3e4-r3a/mutation-probes` | 4 BITTEN / 0 SURVIVED |
| R3 历史 M41–M48 | 恢复/身份路径 | 见 `logs-task3e4-r3/mutation-probes.txt` | 15 BITTEN / 2 SURVIVED（历史，不重跑） |

四个 R1 源文件在变异后均按 SHA-256 完整恢复（`317523cf…` / `b9c0284c…` / `7f5d41dd…` /
`b3d9b300…`）。本轮未新增生产代码，因此**未新增变异探针**；C04 的定向测试用
`A08b` 直接观测真实 revision 回退，不依赖变异。

---

## 8. 历史问题关闭情况

| 历史项 | 原状态 | 本轮结论 | 依据 |
|---|---|---|---|
| **DR-01 静默重开** | P1，缺口期间提示丢失，下次启动重新打开成 CLEAN | **关闭**：标记独立落盘，恢复走 `unsaved-changes` 分支；缺口期不再"已恢复 N/N"式误导 | 138 `B3-1` / `B3-2`；`C2`；套件 131 |
| **DR-02 历史提示保留** | 旧记录里"曾经脏、本次未重开"的条目要保留 | **关闭**：`carryOver` + 写入侧结转；`B1-2` / `B3-2` / `B4-1` 实测历史提示一条不丢 | 138；套件 130 / 131 |
| **DR-03 提示不被静默抹掉** | 下一次写入可能抹掉上一轮提示 | **关闭**：`seen` 去重 + 显式消费点；用户处理后不复活 | 套件 130 / 131；`B4-1` |
| **G-STRICT-GUARD** | 严格方案 A 已批准，代价是缺口期布局不写 | **保持不变**：旧 V1 逐字节不变、写入次数 +0；披露文案未改 | 套件 125；138 `B3-1` / `D06-1` |
| **R4-01 组标签** | 标签栏下沉、实例级关闭 | **未回归**：套件 124 全绿 | 套件 124 |
| **复审 7 项发现**（investigation §11） | 无 V1 快照、过期清理、来源完整性、消费、身份、门禁、提示 | **逐项闭环**：D01–D07 + I1–I38；套件 126–131 | 设计 §0 / §4.6 / §5.6 / §6.5 / §7.4 / §8.2 / §9.9 |
| **TASK-1…3D** | 标记通道分阶段实施 | **合并验收**：无回归（见 §7.1） | 各阶段报告 + 套件 |
| **TASK-3E 阶段 A 导入失败** | 曾被写成"行为红测" | **校正**：那是导入错误（`connectionCancelled` 不存在），不是行为红测；真正的红测是随后写的 `T3E4-U1/U2` | `logs-task3e5/suite136-red.log.txt` 的错误类型（C08） |
| **C09 单实例结算** | 曾被写成"双窗口真实 Host 并发" | **校正**：C09 是单实例票据结算；双窗口/双实例并发由 A01–A08b 与 D1 承担 | 套件 138 源码（C09 / A 组） |
| **L3-04 等级** | 标为 L3 | **已降 L2 并改名**："502 响应不降级为空集合（L2·fetch 替身）" | 套件 138 `L3-04` |

---

## 9. 最终证据修正（C01–C09）

| 编号 | 复审意见 | 本轮处理 | 依据 / 结果 |
|---|---|---|---|
| **C01** | 原 C05-1 仍读取旧字符串，应补实际存储读取断言，或准确引用 A07 | **已改**：`C05-1` 先记 `oldKey`，`applyKey` 之后用 `markBytes(ctx.storage, oldKey)` **重新读存储**，与变更前 `deepEqual`（逐字节），再解析这份当前记录；同时保留 A07 作为真实 HTTP 的完整保护证据 | 套件 138 `C05-1`（77/77 通过）；A07 |
| **C02** | 原 D03、D06 **并未**直接改造成真实 autosave 测试；应准确把 B1–B3 列为替代证据 | **报告更正 + 用例正名**：R1 附录 E-6/E-7 的"已补齐"表述**作废**。`D03-1/2` 改名为"Writer 级、不是 autosave"；`D06-1` 改为真实 `serializeWorkspaceForWrite` 断言（不冒充 autosave）。**真实 autosave 级证据以 `B1-1`…`B3-3` 为准** | 套件 138 `D03-*` / `D06-1` / `B1`–`B3` |
| **C03** | B3-1 的 `last` 指针比较应与写入前真实字节比较，并确认布局写入次数未增加 | **已改**：写入前抓 `layoutBefore.record` / `layoutBefore.last` / `layoutStorage.writes`（=2），`flush()` 后三者逐一比较；删除"与自身比较"的恒真断言 | 套件 138 `B3-1` |
| **C04** | A08 两个 Shell 各连两个 Host，不能单独证明同实例 revision 回退；补最小定向测试或联合表述 | **已补** `A08b`：**同一个** Shell（同一状态机 / Coordinator / SyncStore）先让 Host1 的真实 revision 增大，再合法重连到 revision 从 0 开始的 Host2；断言 `highRevision > lowRevision`、`lowRevision === 0`、`verified`。不夸大为"跨 Host 同实例浏览器复现" | 套件 138 `A08b`（L3·真实 Host） |
| **C05** | 准确记录 C3 的重复添加重新核验与 D1 的页面重载，它们不是原地 resync；A02 的真实 resync 单独保留 | **报告按事实改写**（§7.2）：C3 = 拦断 → 真实添加 → 解除 → **再次添加同一目录（Host 明确零变更）→ 重新核验**；D1 = `Page.reload()` 重读。**不写"原地 resync"**。真实原地 resync 证据 = `A02`（真实 HTTP pick + `resyncNow`） | `C3-official-1`、`D1-official-3`、`A02` |
| **C06** | B4 只证明真实 runtime port 对非空来源的消费与归属，不单独证明 restorer 实际生成全部来源 | **报告限定**：`B4-1` 证明"端口消费 + 归属 + `projectId=null` 语义"；来源**生成**由套件 33 / 120 / 130（真实恢复流程）与浏览器 C2/C3/D1 的恢复结果联合支撑。不把 B4 写成端到端生成证明 | 138 `B4-1`；套件 33 / 120 / 130 |
| **C07** | Git 提交链校正 | **已改**：`53f9a0a → 3b40e80 → d31bf42`；基线 `d31bf42`，父 `3b40e80` | §1 |
| **C08** | 阶段 A 的导入错误不计为行为红测 | **已按此表述**（§8）：导入失败 ≠ 行为红测；红测是 `T3E4-U1/U2` | `logs-task3e5/suite136-red.log.txt` |
| **C09** | 原始日志空白保留，不改原始证据字节；分别记录工作区、代码及完整提交范围 diff 检查 | **遵守**：R1 原始日志一个字节未改。本轮分别记录：① 工作区 `git diff --check`；② 代码+文档（`*.ts/*.mjs/*.md`）；③ `git diff 53f9a0a..HEAD --check`（完整提交范围，含原始日志空白）。三者结论分开写，见 §10 | `diff-check-*.log.txt` |

> R1 附录中另有两处**自我更正**（不改历史字节，只在本报告声明）：
> ① E-9 写"E01/E03/E04/E05/E08 的 `/api/workspace/state` 是 404"——更准确的说法是
> "**没有 200**：E01 记录 404，E03/E04/E05/E08 只有请求没有成功响应"；E02 是注入失败。
> ② D03/D06 的"已补齐"表述作废，见 C02。

---

## 10. 门禁与冻结核验

### 10.1 最终门禁（全部在修正后的最终字节上执行）

| 项 | 结果 | 日志 |
|---|---|---|
| Suite 124–138 | 16/6/70/75/62/32(+1 todo)/31/16/23/10/39/83/149/19/**77**，全 0 fail | `logs-dr01-final/suite{124..138}-final.log.txt` |
| 恢复 / 身份 / 事务（10、32–38、54、57–59、62–63、66、68–69、79–80、119–122） | 全 0 fail（明细见 §7.1） | `logs-dr01-final/suite*-final.log.txt` |
| `npm run test:p0`（连续三次，最终字节） | **2553 tests / 2550 pass / 0 fail / 0 cancelled / 2 skip / 1 todo**，exit 0（run1/2/3） | `p0-final-{1,2,3}.log.txt` |
| `npm run typecheck` | exit 0 | `typecheck-final.log.txt` |
| `npm run typecheck:apps` | exit 0 | `typecheck-apps-final.log.txt` |
| `npm run build:shell` | exit 0（2.86s；仅 chunk 体积提示） | `build-shell-final.log.txt` |
| `git diff --check`（工作区） | exit 0，输出为空 | `diff-check-worktree.log.txt` |
| 代码+文档空白（`*.ts *.mjs *.md`） | exit 0 | `diff-check-code.log.txt` |
| 完整提交范围（`53f9a0a..HEAD`） | **非 0**：只命中原始 `node --test` / `vite build` 日志的 trailing whitespace / EOF 空行；**不清洗证据字节**，如实记录 | `diff-check-range.log.txt` |
| 冻结核验 | `git diff --exit-code -- apps/shell apps/server packages plugins` = 0（相对 `d31bf42`） | `freeze-check-final.log.txt` |

基线计数变化：`2552 → 2553`（+1 = `A08b`）。未新增 skip / todo / cancelled
（2 skip / 1 todo 为历史既有，`Suite 129` 的 1 todo 亦为既有）。

> **关于 C09 的三个范围**：工作区检查通过；代码与文档检查通过；完整提交范围会命中
> 历史证据日志里的空白——那是 `node --test` 与 `vite build` 的**原始输出字节**，
> 清洗会改变 SHA-256，因此保留并分开记录。这不影响 `git diff --check` 这一门禁本身
> （门禁检查的是工作区）。

### 10.2 一次真实失败（如实保留）

R1 的第一次 `test:p0`（`logs-task3e5-r1/p0-r1-1.log.txt`）退出码 **1**：
`2552 tests / 2548 pass / 1 fail / 2 skip / 1 todo`。失败用例是 Suite 86 `R1-02c`
（测试声明在 `86-s11ux02c03p1r1-visibility-fixes.test.ts:426`，失败断言在 **`:454`**）：
"提交对象已被替换：证据与路径上的对象必须不一致"时 `expected === actual ===
2398801474:53480245576860776`。随后 run2/3/4 连续三次全绿。**三连全绿不代表该风险已修复**，
见 §12。

---

## 11. 已知能力边界（必须与验收结论同时阅读）

1. **未保存标记不是正文持久化**：标记只是 `(projectId, path)`；恢复只给提醒，不恢复字符。
2. **未观测到的外部 Host 变化无法被当前协议即时发现**：协议不轮询；只有合法业务触发
   （连接、resync、变更结算）才会重新核验。
3. **当前协议没有 Host 实例 ID**：只能靠摘要/成员/模式与显式重连判断证据是否仍属于
   当前工作区；不能区分"同一 Host 重启"与"另一台同摘要 Host"。
4. **静态 Multi 与旧 Host 可能没有快照能力**：`/api/workspace/state` 404 时只能维持
   `unknown`，不得把 404 当空集合（3E-5 E 组即为该边界）。
5. **快照失败后的恢复依赖合法业务触发，不自动轮询**：`C3` 用的是"再次添加同一目录 →
   Host 零变更 → 重新核验"，`D1` 用的是页面重载；都不是自动恢复。
6. **同源窗口共享 localStorage**：本轮只做到"本页写入可归因、旧 key 不被误覆盖"，
   **不宣称**任意跨窗口写入的强一致性；V1 与 marks 仍是最后写入者胜。
7. **V1 布局表达能力仍然有限**：组内多标签/顺序/三格以上/上下分屏都写不进 V1；
   严格方案 A 下这段期间布局不更新（这是已批准的产品代价）。
8. **文件对象身份安全风险尚未关闭**：见 §12，单独专项处理。

补充的实现级边界（与设计一致）：标记受 `MAX_MARKS 120` / `MAX_HINTS 96` /
`MAX_CARRY 48` / `896 KiB` 约束，超限走"全保住或整次拒写"；恢复期与身份同步期不写标记
（窗口很短，与既有行为一致）；Demo 模式不写标记。

---

## 12. 未关闭的文件身份风险

本轮**不调查、不修复、不降低断言、不跳过**，只记录：

| 风险 | 状态 | 说明 |
|---|---|---|
| **RISK-FS-IDENTITY-01** | 保持打开 | 文件对象身份（ino/volume 等）在替换/复用场景下的可证明性不足 |
| **RISK-FS-IDENTITY-02** | 保持打开 | 提交后"对象已被替换"与"对象延续"无法区分时，调用方可能跳过刷新 |
| **Suite 86 `R1-02c` 关联观察（新增记录）** | 保持打开 | R1 的 P0 run1 实际失败：替换前后身份值均为 `2398801474:53480245576860776`；日志 `logs-task3e5-r1/p0-r1-1.log.txt`；测试声明 `:426`，失败断言 `:454` |
| 历史 A/B | 保持 | 见 `logs-task3e4-r3a` / `logs-task3e4-r3` 的原始失败记录 |

**明确禁止的推论**：不得据上述观察宣称"NTFS 复用机制已经得到证明"；也不得把三连全绿
当作风险已修复。这些风险将在独立的 **FS-IDENTITY-INV** 专项中处理；本轮不启动它。

---

## 13. Git 终态

| 项 | 值 |
|---|---|
| 分支 | `wip/ui-f03-b4-04-01-dr01-final-acceptance` |
| 基线 | `d31bf424ce8ce145fa49a12e9fc7149952ce40bd` |
| 父提交链 | `53f9a0a` → `3b40e80` → `d31bf42` |
| 冻结 main | `79b99e53ed218e06ece85c49af70d4cd2385ac3a`（未动） |
| 本轮改动 | Suite 138 证据尾项（C01–C04）+ 本报告 + 需求追溯矩阵 + 门禁日志与清单 |
| 生产代码 | `apps/shell` / `apps/server` / `packages/**` / `plugins/**` **零改动** |

| 本轮提交（报告与证据） | `4b96c3dd52f59e0a215e85bd5e26c16dc5d8c013` |
| 回填提交 | 在本提交之上的 docs-only 回填（只改本节与清单哈希，不改证据字节）；SHA 见 `git log -1` |
| 远端 | `origin/wip/ui-f03-b4-04-01-dr01-final-acceptance`（提交后本地 = 远端） |

> 报告先于提交写就，无法自引用"回填提交"的 SHA；因此这里记录**报告与证据提交**的
> 完整 SHA，回填提交只做本行与清单哈希的补充。两者都不 amend、不 rebase。

---

## 14. 专项验收建议

### 14.1 DR01 功能专项

**建议：通过验收（在 §11 边界内）。**

理由（按原始需求，不按实现）：

1. 原始问题（G 项把未保存历史标记一起阻断 → 下次启动静默重开成 CLEAN）已被关闭：
   缺口期标记照写、布局不覆盖、下次启动走 `unsaved-changes` 分支。
2. 保护与本轮新增能力没有互相冒充：标记 ≠ 正文；提示 ≠ 恢复；`unknown` 拒写 ≠
   verified 恢复（两者分别有证据：`B3-2` 与 `B3-3` / `C2`）。
3. 证据等级如实：L1/L2/L3/L4 分开写；E 组没有被拔高为 verified；C3/D1 没有被写成
   原地 resync；单实例没有冒充双窗口。
4. 已知缺陷与未覆盖分支都写明了（§11），没有用"全绿"掩盖。

### 14.2 整个工程是否达到安全发布条件

**建议：本轮不作肯定结论。** 理由：

1. 文件对象身份风险（RISK-FS-IDENTITY-01/02）仍打开，且已有可复现的
   `R1-02c` 失败观察（§12）。
2. 协议缺少 Host 实例 ID，静态 Multi / 旧 Host 无快照能力，跨窗口一致性只到
   "最后写入者胜"（§11）。
3. DR01 专项的通过只覆盖"未保存标记保护"这一条产品契约，不等于整个 UI-F03 或整个
   工程达到发布标准。

因此：**DR01 专项可以结束；工程发布结论留给独立复审与 FS-IDENTITY-INV 专项。**

---

## 15. 需求追溯矩阵（独立文件）

见同目录 `dr01-requirements-traceability.md`：以原始需求编号（R01–R18）+ 设计决策
（D01–D07）+ 复审项（B01–B07）为行，逐行给出实现位置、证据、等级与状态，供复审逐项抽查。

---

## 16. 本轮停止条件遵守情况

- 未合并 main；未启动 FS-IDENTITY-INV；未启动 UI-F03 后续功能。
- 未自行宣称整个项目达到发布标准。
- 未修改任何生产代码、协议、存储格式、正文保存链；未改 Suite 138 以外的历史套件。
- 未扩大产品能力承诺。
- 最终状态：**`READY_FOR_GPT_FINAL_REVIEW`**。
