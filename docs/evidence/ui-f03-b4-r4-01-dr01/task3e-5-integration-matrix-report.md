# TASK-3E-5 · 跨窗口并发矩阵与完整生产链综合验证

> 本轮**不是 DR01 最终验收**，不启动其它 UI 研发任务，不调查文件身份独立风险，
> 不合并 main，不扩大生产架构。

## 1. Git 基线与范围

| 项 | 值 |
|---|---|
| 基线 / 父提交 | `599a7ae99ee593073975499b79fed8c9eb020bf1` |
| 来源分支 | `wip/ui-f03-b4-04-01-dr01-task3e-4-r3a-boot-restore` |
| 本轮分支 | `wip/ui-f03-b4-04-01-dr01-task3e-5-integration-matrix` |
| 冻结 main | `79b99e53ed218e06ece85c49af70d4cd2385ac3a`（未动） |
| 禁止操作 | 未 amend / rebase / merge / Worktree |

执行前核对：本地 HEAD = 基线、来源远端 SHA = 基线、新分支本地与远端均不存在、
工作区与暂存区干净、`main == origin/main == 79b99e5`。

设计依据读取的是**指定提交的原文** `34998b9d86bb775ade3b288ec5ef64a052d311d9`
（`docs/evidence/.../task3e-identity-projects-contract-design.md` §8–§11、§14），
未把设计分支合并进实现分支。

## 2. 阶段 A：连接取消的生命周期尾项

### 2.1 真实回归（先红后绿）

红态：`tests/suites/136` 因 `connectionCancelled` 不存在而导入失败，退出码 1
（`logs-task3e5/suite136-red.log`）。修复后 `149/149`（`suite136-phaseA-green-r2.log`）。

### 2.2 生产改动（阶段 A 之后全部生产代码冻结）

- `verified-projects-sync.ts` 新增一个纯判据：
  `connectionCancelled({ externallyCancelled, epochCancelled, lifecycleCurrent })`，
  任一成立即取消；第三项取自**连接发出时**的生命周期令牌。
- `DocumentActionsContext.tsx` 的 `cancelled` 改为调用同一判据，传入
  `isCancelled()` / `cancelledByEpoch()` / `verificationBridge.ownsLifecycle(runLifecycle)`；
  `connectWorkspace` 的 `useCallback` 依赖 `[connectOnce, verificationBridge]` 已含实际使用的桥接层。
- 没有改 `scheduleBootRestore`、恢复核心、票据结构或任何 Host 协议。

### 2.3 A1 六类场景

| 用例 | 场景 | 结果 |
|---|---|---|
| `T3E4-U1` | 当前生命周期 / 外部取消 / 代次过期 / dispose / dispose→attach | 仅当前生命周期可继续；attach 不复活旧代 |
| `T3E4-U2` | dispose→attach 后旧连接结算 | `skipped/disposed`，0 快照、0 身份门禁释放、0 排程、可信集合仍 null |
| `T3E4-U3` | Provider 源码与 Hook 依赖 | 三元取消判据与依赖数组均在位；单一恢复所有者未被破坏 |
| `T3E4-T1..T5` | StrictMode 启动恢复 | 保持 R3A 的 5 项断言全绿 |

未发现新的生产缺陷；阶段 A 通过后生产接线冻结。

## 3. 原设计十项矩阵与当前实际契约的差异

| 设计 §10 | 设计原文 | 已验收实现（以实际协议为准） |
|---|---|---|
| 1 | 添加中允许写 marks | 快照 `mutating:true` → `unknown('mutating')`，写入暂缓；提交结束触发**下一次**核验 |
| 2 | QUIESCING 仍含 N | 快照只读同一同步块；`UNAVAILABLE` 仍是成员，不因根不可读被裁掉 |
| 3/4 | 旧双请求链会跨时刻 | 已不存在双请求拼证据；只有一次原子快照，成员不一致即 `unknown` |
| 5 | 根改名 → key 变 | `workspaceKey()` 按请求重算且降级不递增 revision；UNAVAILABLE 行参与摘要 |
| 6 | mutating → unknown | 不轮询、不重试；由业务完成事件触发下一次核验 |
| 7 | 快照返回后身份变化 | SyncStore 同步提交 + `reconcileCommit` 作废在途票据；ABA 由 identityRevision 兜住 |
| 8 | 失败后恢复 | 每类失败映射具体 unknown reason；显式成功重读恢复，不用旧集合兜底 |
| 9 | 两窗口同时 add | Host 全局 mutating，后到者 409；不用任一业务结果直接构造证据 |
| 10 | 根降级与重连 | 显式重连作废旧证据；不假设跨 Host 实例的 revision 单调性 |

## 4. 已有测试覆盖映射（先调查，未机械重复）

| 覆盖 | 测试编号 | 证据等级 | 本轮处理 |
|---|---|---|---|
| 状态机 14 条资格、13 种 reason | Suite 135（83 项，如 B4/C5/J7/L1） | L1 | 引用，未重写 |
| Client 严格协议解析 | Suite 134（39 项） | L2 | 引用；L3 用例补真实 Host |
| Host 原子快照端点 | Suite 133（10 项，T4/T8） | L3 | 引用 |
| 五条业务链的票据 / 归属 / 污染 | Suite 136（146 项，N/O/P/Q/R/T） | L2 | 追加阶段 A 3 项 |
| 同步提交 ABA / 重入 | Suite 137（19 项，T1–T4/S5） | L1/L2 | 引用 |
| 标记存储 / Writer / 计划 / runtime / 提示 | Suite 126–131 | L1/L2 | 引用；Suite 138 做真实组合 |
| G 项严格写入保护 | Suite 124/125 | L1/L2 | 引用；M48 变异复核 |
| 恢复 / 事务 / 身份 / 添加 / 移除 | Suite 33/54/57/58/59/66/78/79/80/119/120/103/109/110 | L1–L3 | 全量复跑 |
| R3A StrictMode 浏览器 | `logs-task3e4-r3a/B1..B7` | L4 | 引为前序；本轮 E01–E08 补非空 marks 与双窗口 |

缺口：十项矩阵此前多为**单点**证明，缺少"Host 响应 → Client 接受 → 核验资格 → Writer 决策 →
最终存储字节"的一条链；缺少非空历史标记的跨工作区来源结转组合；B4/B5 浏览器证据不够强。
本轮用 Suite 138 与 E01–E08 补齐。

## 5. Suite 138 新增证据

新增 `tests/suites/138-dr01-cross-window-integration.test.ts`，最终 **60/60**（`suite138-final-b.log`）。
夹具只提供受控响应、deferred Promise、内存 Storage 与真实临时 Host；不重写 Coordinator、
不重写可信度规则、不手工构造可信集合、不用 sleep。

每项矩阵的可追溯字段（测试编号 → 生产链 → 初始状态 → 并发点 → 真实结果 → 核验 → Writer → 存储字节）：

| 项 | 编号 | 生产链 / 并发点 | 结果 | 核验 | Writer / 字节 | 等级 |
|---|---|---|---|---|---|---|
| C01 | C01-1/2/3 | `createProjectAdder`→`afterAdd`→`settleOperation`→快照；提交中/提交后 | mutating 时 unknown；同步完成后 verified | `unknown('mutating')` → `verified` | unknown 拒写；verified 后新 key 真实写入、旧 key 记录字节不变 | L2 |
| C02 | C02-1/2/3 | `afterRemove` + UNAVAILABLE 成员；QUIESCING 快照 | UNAVAILABLE 保留；确认移除后按新集合裁剪 | trusted ids 分别含/不含被移除项 | 先保留后只裁 `project-b`；旧 key 不动 | L2 |
| C03 | C03-1/2 | 快照在途时 A 添加；旧成员 + 新摘要 | 不拼接；保持 unknown；合法重读恢复 | `membership-mismatch` → `verified` | unknown 拒写、字节不变；重读后写入 | L2 |
| C04 | C04-1/2 | 快照在途时摘要已变；已观测 vs 未观测外部变化 | 旧快照不覆盖新身份 | 未观测时仍持旧证据；观测后 null | 新 key 不误写旧标记 | L2 |
| C05 | C05-1/2/3 | 真实 Host 根删除 → UNAVAILABLE；摘要漂移 | UNAVAILABLE 仍是成员；key 变即失效 | trusted 含 UNAVAILABLE；漂移后 null | 历史标记保留；重同步后新 key 正常写 | L3/L2 |
| C06 | C06-1/2/3 | `mutating:true` 快照 | 只发 1 次快照、无轮询/重试 | `unknown('mutating')` | 拒写；后续合法触发恢复 | L2 |
| C07 | C07-1..5 | 同步提交 `reconcileCommit` + 票据阶段 + 模式租约 | 成员/key/身份 pending/Live→Demo→Live ABA 均被挡 | 旧票据 `skipped`，新事务恢复 verified | 旧证据不写、后续合法写入 | L2 |
| C08 | C08-1..6 | 真实 Client 异常映射：404/500/502/HTML/非 JSON/malformed/网络失败 | 失败不是空集合 | 具体 unknown reason，不用旧集合兜底 | 全部拒写；显式成功重读后写入 | L2/L3 |
| C09 | C09-1..5 | add/add、remove/remove、add/remove、未知结果、不同完成顺序、`owns()` | 409/未知结果不伪造；旧票据不得核验 | 最终只认快照；未登记阶段立即被挡 | 旧回调不改新证据 | L2 |
| C10 | C10-1..4 | 显式重连、revision 重置、同 key 重连、失败连接 | 旧证据立即作废；不假设 revision 单调 | unknown → 完整重读 verified | 失败期间拒写；恢复后写入 | L2 |
| D01–D07 | 见 §6–§8 | 真实 Writer / V1 Storage / 门禁 / 恢复端口 | 见下 | 见下 | 见下 | L1/L2 |

## 6. 非空历史标记端到端保护

所有 D 组都先通过真实 `writeMarksForAutosave` 预置**非空**记录（含
`project-a/a.md`、`project-b/b.md`、carry `project-b/doc.md`），并在内存端口保留同源 hints；
不使用空夹具。

- **D01-1/2**：快照失败或空列表矛盾时，记录 / 指针字节完全一致，`storage.removes === 0`，
  Writer 返回 `alive-unknown`，不构造空集合。
- **D02-1..4**：K1 → K2 切换时，`D02-4` 用**生产** `createMarkRuntimePort` 驱动 Writer，
  K1 hints 不被 K2 认领；K1 记录字节不变，K2 只写自己的来源批次；未知条件下 K2 完全不落盘；
  `null` 来源批次不认领。
- **D03-1..4**：恢复门禁 `held`/`sealed`、身份 `pending` 与释放后的可信写入全部按真实
  `WorkspaceWriteGate` + Writer 验证；释放前零写入，释放后才出现真实字节变化。
- **D04-1..3**：仍存在与 UNAVAILABLE 项目标记保留；确认不在可信集合的项目按既有计划裁剪；
  错误归属批次不通过；其他 workspaceKey 的**记录**逐字节不动。
- **D05-1/2**：unknown → 完整重读 verified → `schedule()` → Writer 真正落地，无需重启 Provider。
- **D07-1/2**：提示事实是"未保存标记得到保留 / 已恢复 N 个标签"，不是"草稿已恢复"；
  Suite 131 的 NOTICE 仲裁继续覆盖文案层。

## 7. 跨工作区真实来源结转

`D02-1` 起于 K1 的非空 marks 与 K1 来源 hints，切到 K2 后：

- K1 record 与指针原样；
- K2 record 只含 `project-b/b.md`（K2 自己的来源），没有 K1 的 `a.md`；
- `D02-2` 在 unknown 下 K2 record 为 `null`（未误写）；
- `D02-3` 的 `workspaceKey: null` 来源批次一条不认领；
- `D02-4` 用生产 runtime port 证明同样语义，不是测试桩自证。

这补齐了 Suite 135 J7 只覆盖"单 key 不可证拒写"、没有证明"非空历史来源跨 key 归属"的缺口。

## 8. G 项严格布局保护

- `D06-1` 引用 Suite 124/125 的已验收结论：V1 表达不了组内标签成员关系/顺序时
  `serializeWorkspaceForWrite` 返回 `null`，旧快照逐字节不变；
- `D06-2` 标记通道独立于 V1 布局写入：布局写不下时标记仍按自身契约落盘；
- `D06-3` 可信未知只让标记通道暂缓，**不是**全局持久化阻断，恢复后正常写入；
- M48 变异（去掉 `isLegacySnapshotWritable` 判定）被 Suite 125 `G-A` 立即咬住。

## 9. 双窗口并发与 Host 重启证据

- `E04-run3.json`：通过 CDP 浏览器端点创建第二个真实页面，两个页面同源同 Host，
  均完成恢复（2 标签、marks 341 字节逐字节一致），`secondPageOk=true`。
- `E05-run1.json`：静态 Multi Host 下把 `projB` 根目录临时移走，两个页面都观测到
  "项目B 不可用 / MISSING"，历史 marks 仍为 341 字节不变，UNAVAILABLE 未被当作已移除。
  快照端点在该 Host 模式下返回 404（静态 Multi 无 runtime），所以成员级裁剪资格由
  Suite 138 C02/C05 的 L3/L2 证据承担，浏览器侧只证明"未观测/不可用不破坏历史数据"。
- Host 重启 / revision 重置：`C10-2` 用真实 Host 语义（Host revision 从 0 重新计数）
  验证不依赖单调性；`C10-1/3/4` 验证显式重连立即作废旧证据。
- **能力边界**：静态 Multi 没有浏览器可达的成员变更端点；本轮没有在浏览器里伪造
  "窗口 A 添加/移除项目"。双窗口业务并发由 Suite 138 C09（真实 Host runtime + 真实 HTTP 快照）
  以 L3 证明，浏览器矩阵只给 L4 的共存与 UNAVAILABLE 观察。

## 10. 真实浏览器矩阵（E01–E08）

夹具：`D:/Workspace/projects/weavespace-test/r3a-boot/`，真实 Chrome headless + CDP，
真实 Vite dev（StrictMode 保留）与真实 Host；V1 记录含两个文件标签；未保存标记记录
由**真实 Writer**在夹具阶段生成（341 字节，含 2 条 marks + 1 条 carry）。
脚本：`tools/browser/task3e5-integration.mjs`（只读诊断 + 网络延迟/失败夹具）。

| 用例 | 原始证据 | 实测结论 |
|---|---|---|
| E01 StrictMode + 有效历史 + 非空 marks | `E01-run1.json` | 2 次 health（1 次完整连接）、1 快照、2 次 `/api/open`；`已恢复 2/2`；marks 341→341 字节完全相同 |
| E02 快照失败 | `E02-run1.json` | `/api/workspace/state` 有请求无响应；仍 `已恢复 2/2`、2 次 open；marks 341→341 字节 |
| E03 真实文件接管 | `E03-run1.json` | 延迟快照 1400ms，用户点击真实 `notes.md`，`/api/open` 均 200；恢复只完成 1/2；提示"已保留；本次恢复了 1 个文件标签"；marks 不变 |
| E04 双窗口同 Host | `E04-run3.json` | CDP 创建第二页面成功；两页同 Host，恢复 2/2、marks 不变（成员变更见 §9） |
| E05 UNAVAILABLE + 双窗口 | `E05-run1.json` | 项目B 显示不可用（MISSING）；恢复 2/2，marks 不变；静态 Multi 快照 404 如实记录 |
| E06 连接/模式切换交叉 | `E06-run1.json` | 连接等待期点击"真实文件"→"演示"；最终 Demo、0 快照、0 open；迟到 Live 结果未覆盖用户选择；marks 不变 |
| E07 旧生命周期迟到 | `E07-run1.json` | 延迟首连接后仍只有一次完整恢复；浏览器无法自然制造第二个生命周期的迟到响应，判别由 `T3E4-R6/O1–O4/U2` 承担（L2） |
| E08 生产构建 | `E08-run1.json`、`E08-save-r3.json` | 生产产物恢复 2/2、marks 不变；完成一次真实正文编辑与 `/api/save` 200，磁盘文件字节变化（`E08-save-body.txt`，82 字节） |

## 11. 变异验证

最终字节的 `M41–M48`：**8/8 BITTEN**，每次源文件按 SHA-256 还原（`restore=OK`）：

| 探针 | 变异 | 咬住它的用例 |
|---|---|---|
| M41 | 连接取消漏掉生命周期检查 | `T3E4-U3` |
| M42 | 快照失败保留旧 verified | `T3E4-A3` |
| M43 | mutating 快照允许登记 | `T3E3-B4` |
| M44 | UNAVAILABLE 当作已移除 | `T3E3-C5` |
| M45 | 历史来源 key 被当前 key 替代 | `D02-4`（生产 runtime port） |
| M46 | 有效摘要 + 空列表登记为空集 | `T3E3-B3` |
| M47 | 旧业务结果重获资格 | `C09-5`（`owns()` 同步判定） |
| M48 | G 项严格保护绕过 | Suite 125 `G-A` |

如实保留首次运行：M45 **SURVIVED**（当时 D02-1 直接驱动 Writer，未走生产 runtime port），
M47 **HANG**（原目标 `T3E4-N10` 在变异下挂起，不算判别力）；两者分别通过新增 `D02-4`
与 `C09-5` 改为即时失败断言后重跑为 BITTEN。原始记录在 `mutation-probes.txt`，
最终字节记录在 `mutation-probes-final.txt`。

R3 统计沿用校正值：**15 BITTEN / 2 SURVIVED，共 17**。

## 12. 工程门禁（最终字节）

| 项 | 结果 |
|---|---|
| Suite 138 | 60/60，0 fail / 0 cancelled / 0 skip / 0 todo |
| Suite 136 / 137 | 149/149、19/19 |
| Suite 132/133/134/135 | 23、10、39、83 全绿 |
| Suite 126–131 | 70/75/62/32(1 todo)/31/16，0 fail |
| 恢复/身份/事务/添加/移除/严格保护 | 10/33/37/54/57/58/59/66/68/78/79/80/103/108/109/110/119/120/124/125 全绿 |
| 连续三次 `test:p0` | `2536 / 2533 pass / 0 fail / 0 cancelled / 2 skip / 1 todo`，退出码均 0 |
| `typecheck` / `typecheck:apps` / `build:shell` / `git diff --check` | 全部退出码 0 |

基线 `2473 → 2536`：+3（阶段 A 的 U1–U3）+60（Suite 138）。
未新增 skip / todo / cancelled。一次中途 `diff --check` 与 `typecheck` 失败已修正并重跑，
原日志保留（`diff-check-final.log`、`typecheck-final.log`），未覆盖。
所有运行的 runId / 字节数 / 完整 SHA-256 见 `logs-task3e5/manifest.md`。

## 13. 冻结文件核验

`git diff --exit-code` 对冻结清单（Coordinator、状态机、Client、SyncStore、
WorkspaceContext、workspace-load/restore/write-gate/persistence/reducer/identity-sync、
add/remove/mode-switch、unsaved-mark-*、unsaved-marks、Host、`packages/**`）返回 0。
本轮生产改动仅 `DocumentActionsContext.tsx`（阶段 A 三元取消判据与导入）与
`verified-projects-sync.ts`（新增 `connectionCancelled`）；测试改动仅 Suite 136 与新增 Suite 138。

## 14. 已知协议能力边界

1. 静态 Multi 无 `/api/workspace/state`（404），因此静态模式下没有成员级可信证据；
   本轮 L3 成员语义使用 managed runtime。
2. 未观测到的 Host 外部变化仍无法被协议检测（无 Host 实例 ID）；只在下一次显式快照/重连
   时收敛，`C04-2` 明确区分"未观测"与"已观测"。
3. `UNAVAILABLE` 不等于移除；根永久降级不会自动恢复，恢复可用后要重新同步。
4. 浏览器 E07 无法自然制造旧生命周期迟到响应，证据等级只到 L2；不冒充 L4。
5. 全新工作区且当前 key 下没有任何历史来源时，Writer 的空计划会删除该 key 的空记录；
   这不是历史标记丢失（历史在其他 key 上原样保留），但不属于"非空历史保护"的成功路径。
6. 快照失败期间 `scheduleAfterConnect` 的布局排程仍独立存在（F10 契约），
   它不提供可信成员证据，也不绕过恢复门禁。

## 15. 未关闭风险（本轮未修、未跳过、未合并）

- RISK-FS-IDENTITY-01：Suite 89 `P2-01t`。
- RISK-FS-IDENTITY-02：Suite 103 `R1-B03`（关联 Suite 86 `R1-02c`）。
- 历史 A：3E-3-R1 首次 fail 2 未定位。
- 历史 B：INT-01 run2 已定位到 Suite 89 `P2-01t`。
- 本轮三连全绿**不**表示上述风险已修复；没有任何相关断言被改或跳过。

## 16. 提交与终态

- 父提交：`599a7ae99ee593073975499b79fed8c9eb020bf1`。
- 本轮提交 SHA 与远端 SHA：见提交完成后的 Git 输出及最终回复（报告在提交前写好，
  不能自引用自身提交哈希）。
- 冻结 main：`79b99e53ed218e06ece85c49af70d4cd2385ac3a`，未变。
- 工作区与暂存区：提交后干净。
- 最终状态：`READY_FOR_GPT_REVIEW`。未启动其它任务，未宣称 DR01 最终验收。
