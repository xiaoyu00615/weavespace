# DR01 需求追溯矩阵（R01–R18 · D01–D07 · B01–B07）

- 验收对象：UI-F03-B4-R4-01-DR01「未保存标记保护」专项
- 基线：`d31bf424ce8ce145fa49a12e9fc7149952ce40bd`（父 `3b40e801b564629f48d1585b09e7a4e7796a7ec2`）
- 分支：`wip/ui-f03-b4-04-01-dr01-final-acceptance`
- 证据根：`docs/evidence/ui-f03-b4-r4-01-dr01/`
- 等级定义：L1 纯函数 / L2 真实模块组合 / L3 真实 HTTP Host / L4 真实浏览器（CDP）
- 状态：`关闭` = 原始需求已被证据覆盖；`部分` = 只在某等级/某分支覆盖；`不适用` = 非本专项

> 用法：复审可按 ID 抽查"需求 → 实现 → 测试 → 原始证据"四列；任何一列没有可核对
> 文件/日志，即视为未闭合。

---

## A. 原始需求（来自 investigation + G 项 ADR + 复审意见）

| ID | 需求（可验收表述） | 来源 | 实现位置 | 证据（套件 / 浏览器） | 等级 | 状态 |
|---|---|---|---|---|---|---|
| R01 | V1 表达不了组内成员关系/顺序时，**不得覆盖**有效旧布局快照 | `docs/36` §18 ADR；investigation §4 | `workspace-persistence.ts`: `legacySnapshotGaps` → `isLegacySnapshotWritable` → `serializeWorkspaceForWrite` | 套件 125；138 `B3-1`（记录 + last 逐字节不变、布局写入 +0）、`B3-3`、`D06-1`；浏览器 `C3-official-1`（旧 key 逐字节不变） | L1–L4 | 关闭 |
| R02 | 缺口期间未保存历史标记**必须仍能落盘** | investigation §1 / §5 | `workspace-persistence.ts` 的 autosave `write()`：`gate → marks() → snapshot() → store` | 138 `B1-1`…`B3-3`；套件 126–129；浏览器 `C2-official-1`（265 → 309 字节） | L2–L4 | 关闭 |
| R03 | 标记只存文件身份 `(projectId, path)`；不存正文、docId、sessionId、viewInstanceId | design D07 / I2 | `unsaved-marks.ts`：白名单 + `hasForbiddenKey` + `digestOf`；`MAX_MARKS 120` / `MAX_HINTS 96` / `896 KiB` | 套件 126（存储契约）、127（写入）；138 `B3-1` 的 marks 形状 | L1–L2 | 关闭 |
| R04 | 恢复时历史标记必须提示；文案不得冒充"正文已恢复" | investigation §6；DR-01 | `workspace-restore.ts`：`unsaved-changes` 分支 + `draftsPending` + 诚实文案 | 套件 33 / 120 / 131；138 `D07-1`；浏览器 `C2` 恢复结果 | L2–L4 | 关闭 |
| R05 | 历史提示不得被下一次写入静默抹掉；用户处理后不得复活 | investigation §11-4；DR-02/DR-03 | `workspace-persistence.ts` 的 `carryOver` + `seen` 去重；`unsaved-mark-plan.ts` 的来源合并 | 套件 130 / 131；138 `B1-2` / `B3-2` / `B4-1`；浏览器 `C3` / `D2a` | L2–L4 | 关闭 |
| R06 | 无 V1 快照时：独立指针、只读探测、链式认领；不切模式、不 applyUi、不开文件 | design D01 | `unsaved-marks.ts`（`unsaved:last` / `moving`）；`workspace-restore.ts` 分支 C；`DocumentActionsContext.tsx` | 套件 126 / 129 / 130（D01 定向）；设计 §5.5 | L1–L2 | 关闭（无 L4） |
| R07 | 过期标记只在 `absent` 时清理；清理后同步 hints；恢复被接管时提前退出 | design D02 | `workspace-restore.ts` 三态探测 + `prune`；`unsaved-mark-plan.ts` | 套件 129 / 130；138 `D02-*` / `D04-*`；套件 120（接管） | L2 | 关闭 |
| R08 | 来源 = 脏标签 ∪ hints ∪ 绑定当前 key 的 unclaimed/pending；`null` 批次不认领 | design D03 | `unsaved-mark-plan.ts`: `collectMarkSources` / `partitionMarks` | 套件 128 / 130；138 `B4-1`、`D02-1`、`D02-4` | L2 | 关闭 |
| R09 | 消费只在 CLEAN 收敛点（打开成功且 CLEAN / COMMITTED 且 dirty=false）；点击不消费 | design D04 | `DocumentActionsContext.tsx` 的 `openNode` / `SAVE_RESULT`；`unsaved-mark-writer.ts` | 套件 130 / 131 | L2 | 关闭 |
| R10 | 工作区身份变化迁移而非清空；重算式重试、事务日志、tombstone、多跳链 | design D05 | `unsaved-marks.ts`（`moving` 状态机）；`workspace-identity-sync.ts`；`DocumentActionsContext.tsx` | 套件 130 / 137；138 `D02-*`；浏览器 `D2a` / `D2b` | L2–L4 | 关闭 |
| R11 | 标记写入受门禁双轴约束、不受布局许可约束；位置在 `snapshot()` 之前 | design D06 / I3 | `workspace-write-gate.ts`；`workspace-persistence.ts` autosave | 套件 129；138 `B1-1`…`B2`；浏览器 `C2` | L2–L4 | 关闭 |
| R12 | 独立键 / 版本 / 白名单 / carry / 四态 / fail-closed；读取异常不降级为空集 | design D07 / I11 | `unsaved-marks.ts`: `MARKS_VERSION=1`、`MarksRead` 四态、`readMarksRecord` | 套件 126 / 129；138 `B3-2` | L1–L2 | 关闭 |
| R13 | 可信成员集合唯一来源 = 严格 Client 解析后的 Host 快照；`verifiedForWrite()` 唯一出口 | TASK-3E-1…4 | `verified-projects.ts` / `verified-projects-sync.ts` / `verified-projects-coordinator.ts` / 桥接 | 套件 134–136；138 `C01`–`C08`、`A01`–`A08b` | L2–L3 | 关闭 |
| R14 | `mutating` 不成证据；失败 ≠ 空集；`UNAVAILABLE` ≠ 已移除；旧快照 ≠ 当前 | TASK-3E-3/4 | 同上 + `unsaved-mark-runtime.ts`: `aliveForWrite` | 138 `C02` / `C05` / `C06` / `C07` / `C08`、`A07`；浏览器 `D2b` | L2–L4 | 关闭 |
| R15 | 票据一次性；私有阶段认领；成员/摘要/模式 ABA；旧生命周期失效；重入拒绝；StrictMode 单一所有者 | TASK-3E-4/5 | `verified-projects-coordinator.ts` 票据；`sync-store.ts`；R3A 启动安排 | 套件 136 / 137；138 `C07` / `C09` / `C10`、`A01`–`A06` | L2–L3 | 关闭 |
| R16 | held / sealed / identityPending；pagehide 不绕过；unknown 保守；verified 恢复；多工作区归属 | B06 | `workspace-write-gate.ts`；autosave `flush()`；`unsaved-mark-writer.ts` | 138 `B1`–`B3`、`B4-1`；浏览器 `C2` / `C3` | L2–L4 | 关闭 |
| R17 | 六类提示可区分：标签恢复 / 历史提醒 / 正文未恢复 / 写入失败 / 身份不匹配 / 接管 | B07 | `NOTICE_TEXT`（17 状态）；`workspace-restore.ts` 文案 | 套件 131；138 `D07-1` / `D07-2`；`C3` / `D2b` 实录 | L2–L4 | 关闭 |
| R18 | StrictMode 启动恢复只有一个有效所有者 | TASK-3E-4-R3A | `connectionCancelled` 三元判据；可取消启动安排 | 套件 136 `T3E4-T1…T5`；R3A 浏览器 B1–B7 | L2–L4 | 关闭 |

---

## B. 设计决策（D01–D07，来自 `mark-channel-design.md` R7）

| ID | 决策 | 实现证据 | 状态 |
|---|---|---|---|
| D01 | 无 V1 快照：独立指针 + 只读探测 + 链式认领 | 套件 126 / 129 / 130；`unsaved-marks.ts` 的 `moving` 链 | 已实现 |
| D02 | 过期清理三态、只在 absent 删除、同步 hints、接管提前退出 | 套件 129 / 130；138 `D04-*` | 已实现 |
| D03 | 标记来源与去重（脏 ∪ hints ∪ 绑定 key 的 unclaimed/pending） | 套件 128 / 130；138 `B4-1` | 已实现 |
| D04 | 提示五态；只在 CLEAN/COMMITTED 消费；carry 不被顺带清空 | 套件 130 / 131 | 已实现 |
| D05 | 身份迁移而非清空；七路来源；指纹 + 重试 + tombstone | 套件 130 / 137；`D2a` / `D2b` | 已实现 |
| D06 | 写入门禁双轴；位置 gate 后 / snapshot 前；事务未完成让位 | 套件 129；138 `B1`–`B2` | 已实现 |
| D07 | 独立键 + 版本 + 白名单 + carry + 四态 + fail-closed | 套件 126 / 127 | 已实现 |

---

## C. 最终复审项（B01–B07）

| ID | 核验问题 | 结论 | 证据 |
|---|---|---|---|
| B01 | 标记存储是否独立、严格、可降级且不破坏历史 | 是 | 套件 126–129；138 `B3-2` |
| B02 | G 项是否不被放宽，标记通道是否独立，恢复可表达后是否恢复写入 | 是 | 138 `B3-1` / `B3-3` / `D06-1`；套件 125 |
| B03 | 恢复门禁时机、提示不冒充正文、四类来源、来源 key、接管 | 是 | 138 `B4-1` / `D02-*`；套件 33 / 120 |
| B04 | 证据唯一来源、mutating、失败、UNAVAILABLE、旧快照、出口 | 是 | 138 `C01`–`C08`、`A01`–`A08b`；`D2b` |
| B05 | 票据、阶段、ABA、生命周期、重入、污染保护、StrictMode | 是 | 138 `C07` / `C09` / `C10`；套件 136 / 137 |
| B06 | held/sealed/identity/pagehide/unknown/verified/多工作区 | 是 | 138 `B1`–`B3`；`C2` / `C3` |
| B07 | 提示语义六类可区分、无误导成功 | 是 | 套件 131；138 `D07-*`；`C3` notice |

---

## D. 证据等级与"不能证明什么"

| 证据 | 等级 | 不能证明 |
|---|---|---|
| 套件 124–129、`D06-1` | L1/L2 | 真实 HTTP、真实浏览器 |
| 套件 130–137 | L2 | 真实 Host 的协议行为（由 A 组 / L3 补） |
| 套件 138 A 组 / `L3-01`–`L3-03` / `C05-1` | L3（真实 HTTP Host） | 真实浏览器输入、localStorage 归属 |
| 套件 138 B 组 | L2（真实 autosave + 真实存储） | 真实页面生命周期（`pagehide` 事件是真实 DOM 事件，但不是浏览器关闭） |
| R1 `C2` / `C3` / `D1` / `D2a` / `D2b` | L4 + L3（真实 Managed Host） | 任意跨窗口强一致；原地 resync（C3/D1 均非原地） |
| 3E-5 E01–E08 | L4（部分 L3） | **verified**：没有任何一次 `/api/workspace/state` 200 |
| R3A B1–B7 | L4（静态 Multi） | 快照端点 200 |
| 历史 M41–M48 / R3A M37–M40 | 变异探针 | 不能替代行为证据本身 |

---

## E. 覆盖缺口（明确列出，不掩盖）

| 缺口 | 现状 | 处理 |
|---|---|---|
| 无 V1 快照 + 标记指针的**真实浏览器**路径（D01 分支） | 只有套件 126/129/130 的 L1/L2 证据 | 记录为缺口；不在本轮扩大浏览器矩阵 |
| 缺口期间"真实跨窗口同时编辑" | `D1` 是同源两页，B 的写入在 A 添加后、重载前后分别观测；未做真正并发打字 | 记录为缺口；不与"强一致"混淆 |
| `A08b` 是同一 Shell 换 Host，不是浏览器双窗口 | L3 真实 Host，但非 L4 | 报告已如实标注 |
| 标记通道的容量/配额在真实浏览器中的表现 | 套件 126/128/129 覆盖边界；浏览器未注入 quota | 记录为缺口 |
| 文件对象身份 | RISK-FS-IDENTITY-01/02 打开 | 交 FS-IDENTITY-INV，不在本轮 |

---

## F. 结论

- R01–R18：**18/18 关闭**（R06 只到 L2，已在"覆盖缺口"标注无 L4）。
- D01–D07：**7/7 已实现**。
- B01–B07：**7/7 成立**。
- 未关闭项：文件身份风险（§12 报告）、§E 列出的覆盖缺口。
- DR01 专项：**达到验收条件（在报告 §11 边界内）**。
- 工程发布：**本轮不作肯定结论**。
