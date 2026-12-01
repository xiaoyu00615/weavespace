# UI-F03-B4-R4-01-DR01 独立未保存标记通道 · 最终架构设计（R6）

- 基线提交：`b216916ee9f2cef86d8f0a36f1ed1162cf7828ec`（父 `b40429f`）
- 基线分支：`wip/ui-f03-b4-04-01-dr01-investigation`
- 设计分支：`wip/ui-f03-b4-04-01-dr01-mark-design`
- R1 提交：`2b6b2e22a96cf656c1c15b2657cb7c20bd7b00eb`（**保留、未改写**）
- R2 提交：`07962e4871bf833e9b3efd94c93f612d8738ce90`（**保留、未改写**）
- R3 提交：`6dd954287a95e900e9c2b411b5df4b3ad4b1928a`（**保留、未改写**）
- R4 提交：`48e1af50397ae6a554c715175f954380dfdd6d12`（**保留、未改写**）
- R5 提交：`a602b5d5d68dd81c07dbb132f62938435e6a1762`（**保留、未改写**）
- 本轮起始 HEAD：`a602b5d`；本轮只改本文件。
- 本轮：R6 设计修订。仍为**只读调查 + 设计归档**：不实现 `unsaved-marks.ts`、不改生产代码/测试/`docs/36`、不改 G 项严格方案 A、不创建 UI、不改 Host 身份契约、不合并 `main`、不启动 TASK-1。
- 上游依据：`docs/evidence/ui-f03-b4-r4-01-dr01/investigation.md`、GPT 对 R1 / R2 / R3 / R4 / R5 的复审意见。

**R6 相对 R5 的性质**：R5 把七处接缝焊死了，但**焊点本身没有做受力分析**——`degraded` 一个布尔同时承担"展示降级"与"迁移安全"两个互不相关的职责（R6-01）；`seedSources` 只问"目标记录在不在"就又回到了 R4-01 已经否掉的判据（R6-02）；普通 autosave 的指针失败只有一句 NOTICE，没有可恢复状态（R6-03）；`seedSources` 把 `unavailable` 当空集合，正好违反了 R5 自己写的 I11（R6-04）；tombstone 只能走一跳，而身份可能连续变化三跳（R6-05）；损坏日志"旁置后重建"没有返回值，调用方无法知道重建是否成功（R6-06）；`savedAt` 每次都变，让 T57 的"逐字节稳定"在字面上不可能（R6-07）。

**R6 的两条方法约束**：

1. **不加新状态机**。八项修订全部落在已有机制上：四态读取、内容指纹、事务日志、`blocks`、`carry`、`retention` 计数。唯一新增的持久化字段是**指针里的 `digest`**（把"指针指向的记录是否还是它"变成可判定事实），其余是语义裁决而不是新结构。
2. **判据必须能被一句话否定**。每一项都写成"如果实现写成 X，哪个测试会红"（§13 的 M49–M57），凡是写不出这句话的，就说明它还不是判据。

---

## 0. 决策速查（R6）

| 编号 | 问题 | 结论 | 章节 |
|---|---|---|---|
| **D01** | 没有 V1 快照时如何启动 | 独立指针 `ws:workspace:v1:unsaved:last`，**不动 `LAST_KEY`**；**认领只走迁移日志，且必须沿链逐跳验证交付证据**（R5-06 / R6-02 / R6-05）；指针携带记录 `digest`，只用于「要不要提示」与指针自检；只读探测一次 Host；**不切模式、不 applyUi、不开文件** | §5 |
| **D02** | 过期标记清理 | 三态 `present / absent / unknown`，**只在 `absent` 删除**；清理后**同步替换 `hints`**；**恢复被接管时整条恢复路径提前退出**（`applyPanes` 后、`reclaimAbandoned` 后各一道，R4-07），prune 根本不被调用 | §10 |
| **D03** | 标记来源与去重 | `state.tabs` 中真正脏的 Live 标签 ∪ `unsavedHints()` ∪ **绑定来源 key 的 `unclaimedBatch()` / `pendingTabs()` 里 `hadUnsavedChanges === true` 的条目**（R4-06：不再无条件并入） | §7.1 |
| **D04** | 提示消费 | 只在"打开成功且 CLEAN"或"`COMMITTED` 且 dirty=false"消费；点击本身不消费 | §8 |
| **D05** | 身份变化与迁移 | **迁移而非清空**；来源七路并集（**含 `fromDisk.marks` / `toDisk.marks`**，R5-01），但**交付已验证后 `from` 不再作为来源**（R6-01）；**内容指纹提交 + 重算式重试 + 事务日志 + 完成 tombstone + 多跳链**（R6-05）；来源删除的唯一否决项是**保留不完整**（不是 `degraded`）；失败可重试、可跨重启完成 | §9 |
| **D06** | 标记写入门禁 | 受 `WorkspaceWriteGate` 双轴约束、**不受** `isLegacySnapshotWritable` 约束；位置在 gate 之后、`snapshot()` 之前；**事务未完成时普通写入必须让位**（`blocks`，R5-03 / R6-06）；**指针待修复时先修指针再写记录**（R6-03） | §6 |
| **D07** | 存储契约 | 独立键 + 独立版本 `MARKS_VERSION = 1` + 白名单 + `carry` 段 + **四态读取** + 整份 fail-closed；读取异常**不得**降级成空集合；**"内容相同"以真实存储字节为准**（R5-05），且**相同内容必须逐字节相同**（`savedAt` 复用，R6-07） | §4 |

### 0.1 R1 → R2 修订索引（12 项，已在 R2 完成）

| 编号 | 问题 | 是否成立（对照代码） | 修正位置 | 新增测试 |
|---|---|---|---|---|
| **R1** | 身份迁移基准被 null 覆盖，A→null→B 退化为 seed | **成立** | §9.1 `lastValidKeyRef` | T23 |
| **R2** | Legacy 用 `findNodeByPath` 找不到即判 `absent` | **成立**（`workspace-restore.ts:281-286` 对 Legacy 直接返回 `null`） | §10.1 两模式统一三态 | T24 |
| **R3** | 迁移写入失败仍删旧键 | **成立**（R1 的 `writeUnsavedMarks` 返回 void） | §4.4 / §9.3 / §11 | T25 |
| **R4** | prune 只清磁盘，hints 未同步 → 下次 autosave 复写回来 | **成立** | §10.2 | T26 |
| **R5** | V1 存在但 key 不匹配时直接 ui-only，跳过标记通道 | **成立**（`workspace-restore.ts:792-804` 早退） | §5.3 分支 B | T27 |
| **R6** | `MAX_TABS` 合并封顶导致溢出标记丢失 | **成立**（R1 §7.2 用 `tabs.length + extra.length >= MAX_TABS`） | §7.2 溢出通道 | T28 |
| **R7** | 迁移只读旧 marks，漏掉 V1 带来的 hints | **成立** | §9.2 迁移来源 | T29 |
| **R8** | `applyPanes` 之后没有复检 `isCurrent(token)` | **成立**（`:826` → `:838` 之间无判定） | §10.3（R3 再升级为整条路径提前退出） | T30 |
| **R9** | "同名同根重新添加会算回同一个 key" | **成立，R1 有事实错误**：`projectId` **永不复用**（`project-runtime.ts:377-378`、`:694-708`） | §9.6 | T31 |
| **R10** | 全局指针的空集合语义缺失 | **成立** | §4.4 / §6.4 | T32 |
| **R11** | `JSON.stringify(...).includes('buffer')` 会被 `buffer.md` 误判 | **成立** | §4.5 递归字段检查 | T33 |
| **R12** | `MAX_MARKS=24` 与 8KB 上限自相矛盾 | **成立**（24 × 最坏 4.6K ≈ 110K ≫ 8K） | §4.3 重新推导 | T34 |

### 0.2 R2 → R3 修订索引（8 项）

| 编号 | 问题 | 复核结论 | 修正位置 | 新增测试 |
|---|---|---|---|---|
| **R3-01** | 恢复被接管后仍继续执行回收、终态与清理 | **成立且比 R2 描述的更宽**：R2 只给 `pruneMarks` 加了守卫，`reclaimAbandoned` 与 `status:'restored'` 报告仍然照跑（`:826` → `:838` → `:840`，三步之间零复检） | §2.5 / §10.3 | T35 |
| **R3-02** | 迁移来源不完整 | **成立，但复审给的机制要修正**：`pendingTabs()` 在 `connectLive()` 阶段恒为空（`:392` 声明、只在 `:800-801` 赋值），因此必须新增 `unclaimedTabs()` 访问器才能覆盖"恢复还没跑到标签就中断"的窗口 | §7.1 / §9.2 | T36 T37 |
| **R3-03** | 目标工作区已有标记被覆盖 | **成立**（R2 §9.1 只读 `from` 的磁盘记录，然后整份覆盖 `to`） | §9.2 | T38 |
| **R3-04** | 指针失败后无重试路径 | **成立**：`useEffect(..., [state.workspaceKey])` 在 key 不变时不会重跑，"下一次 autosave 会自动重试"是**不成立的推断** | §9.3 / §11.3 | T39 T40 |
| **R3-05** | 根身份生命周期理解错误 | **成立**：`downgrade()` 是**本进程内永久**的（`refreshEntry` 对 `UNAVAILABLE` 直接 return，`:510`），R2 的"同一实例内 key 抖动回来"不成立 | §2.3 / §9.6 / §9.7 | T41 |
| **R3-06** | 超容量静默截断 | **成立**，且"只提高上限"无法解决（读回 ≤ N，再并 24 条脏标签必然 > N 的固定点），必须**同时封顶来源** | §4.3 | T42 |
| **R3-07** | V1 不匹配分支的提示会被下一次 autosave 清掉 | **成立**（分支 B 若不 `adoptMarkHints`，`hints` 为空 → `writeMarksIfAllowed` 写出空集合 → 记录被删、指针被清） | §5.3 / §7.4 | T43 |
| **R3-08** | Legacy 与 Multi 的身份过滤不一致 | **成立**：R2 的 `m.projectId === null \|\| alive.has(m.projectId)` 会把 `null`（Legacy）条目带进 Multi | §7.3 / §9.4 | T44 |

**三条不予机械采纳的复审措辞**（均已核对代码）：

1. **"`pendingTabs()` 中存在原始记录"**（R3-02）——只在 `restoreTabs` 之后成立。`hints` / `pending` 都在 `:391-392` 声明、只在 `:800-801` 赋值；`connectLive()` 阶段被接管时两者都是 `[]`，记录只存在 `snapshot.tabs` 里。**R3 因此新增 `unclaimedTabs()`**，而不是把 `pendingTabs()` 当万能来源。
2. **"提高容量即可避免截断"**（R3-06 方案 A）——不成立。标记集合 = 当前脏标签（≤`MAX_TABS`=24）∪ 读回的 hints（≤ 上限 N），因此输入上限恒为 `N + 24 > N`。**只抬高 N 是把悬崖往后推**，必须同时给来源设上限（§4.3）。
3. **"根暂时不可用 → key 抖动 → 迁回"**（R2 §9.4）——同一进程内**不会**恢复。`refreshEntry` 对 `UNAVAILABLE` 直接 `return`（`:510`），没有任何自动重新认领；回迁只可能发生在**进程重启后**（`buildEntry` 重新 inspect，`:584-596`）。R3 据此把 §9.6 整条重写，并在 §5.5 增加"启动时按指针认领"来闭合回迁路径。

### 0.3 R3 → R4 修订索引（8 项）

| 编号 | 问题 | 复核结论（对照本文件的 R3 文本与真实代码） | 修正位置 | 新增测试 |
|---|---|---|---|---|
| **R4-01** | 迁移日志用 `target.exists` 判"迁移完成" | **成立且是判据错误**：`flushMigrationJournal` 只问"目标键在不在"，而目标工作区**本来就可能有一条记录**（B1）。于是"A1 还没写进去、B1 已在"的中间态会被判成迁移成功，`from` 被删除 → **A 的唯一副本消失**（T45） | §4.2 / §9.3 | T45 |
| **R4-02** | 指针失败后无法真正重试 | **成立**：R3 的 T39 意图正确，但重试入口 `flushMigrationJournal` 只看 `exists`，指针失败后既不补写指针、也没有"记录已写但指针没写"的判定；`writeUnsavedMarks` 也不做指针读回，`{ok:false, stage:'pointer'}` 之后没有任何代码会再写指针（T46） | §4.4 / §9.3 | T46 |
| **R4-03** | 记录写失败后重试只用旧计划 | **成立**：`moving` 只存 `{from,to}`，重跑 `runMarksMigration` 需要重新 `plan`；若重试只重放"上次的集合"，**A 只有磁盘历史 marks（内存无 hints）时，第二次写入会只写当前 dirty + hints**，历史 marks 全丢（T47） | §9.3.3 / §9.3.5 | T47 |
| **R4-04** | carry 生命周期不完整 | **成立，且比复审列的四处更多**：`writeUnsavedMarks` 在 `marks.length === 0` 时删整条记录（吞掉 carry）；`seedSources` 只在内存合并、不落 carry；`consume` 写回 carry 但写函数会因 marks 空而删记录；`pruneMarks` 的早退条件**根本没看 carry**（只 carry 变化时直接 return）（T48–T51） | §4.4 / §5.5 / §7.2 / §8.2 / §10.2 | T48 T49 T50 T51 |
| **R4-05** | `MAX_HINTS` 从未真正执行 | **成立**：§7.1 的 `slice(0, MAX_MARKS)` 是展示集合上限，`MAX_HINTS` 在整个 R3 文本里**只出现在常量定义与 §4.3 的推导表**中，`collectMarks` 完全没用它；于是 `dirty=0` 时可以有 120 条历史提示，"96" 形同虚设（T52） | §4.3 / §7.1 | T52 |
| **R4-06** | unclaimed 未绑定来源 key | **成立**：§7.1 无条件并入 `unclaimedTabs()`，而 `workspace-mismatch` 分支在 `:792-804` **提前 return**，`unclaimed` 仍是被 `restoreTabs` 之外的状态持有 → 旧 V1（key A）的提示会污染 B 的记录（T53） | §7.1 / §9.2 / §5.5 | T53 |
| **R4-07** | 只在 `applyPanes` 后复检一次 | **成立**：`reclaimAbandoned` 本身是 `await`（`:838`，内部 `reclaimStaleViews` 会等所有在途打开），这段时间用户仍可接管；R3 的复检在 `:826` 之后、`:838` 之前，**收回来的报告照样写 `status:'restored'` 并发成功 NOTICE**（T54） | §2.5 / §10.3 | T54 |
| **R4-08** | 读取把异常当空集合 | **成立**：`readUnsavedMarks` 的 R3 签名是 `{exists: boolean}`，`workspace-persistence.ts` 的既有写法（`readSnapshot` 的 `catch { return null }`、`readLastSnapshot` 的 `catch { return null }`）正是"异常 → 空"的来源；沿用它会让 `getItem` 抛异常时把**旧记录、指针、迁移日志**一起当成"没有"然后覆盖/删除（T55） | §4.5 | T55 |

**R4 对 R3 的四处"不机械采纳"**（复审措辞本身需要修正的地方，均已对照本文件与代码）：

1. **"目标记录写成功、指针失败后，下一次 autosave 会重试"**（R3 §11.3）——只有在"重试前先判定记录已写"时成立。R3 的 `flushMigrationJournal` 恰恰没有这个判定（它只看 `exists`，`exists` 为真就删来源），所以 T39 在 R3 的实现下**必然红**：不是测试写错，是机制缺失。R4-02 因此把"记录已验证"做成**显式阶段**（`phase:'record-verified'`）。
2. **"`MAX_HINTS` 已经在 §4.3 定义，所以历史提示有上限"**（R3 §4.3 末段）——定义不等于执行。R4-05 要求的是**在 `planMarkSet` 里按 `MAX_HINTS` 分配预算**，并把超出部分**放进 carry 而不是丢掉**（真正"没有副本"的只有 `notRetained`）。
3. **"`pendingTabs()` 里 `hadUnsavedChanges` 的条目可以作为来源"**（R3 §7.1 优先级 3/4）——语义没错，但它们和 `unclaimed` 一样**属于某一份 V1 快照**。R4-06 因此把它们统一成 `UnclaimedBatch { workspaceKey, tabs }`，由 key 决定能不能进入当前记录。
4. **"`state.tabs` 里真脏的 Live 标签 ≤ `MAX_TABS` = 24"**（R3 §4.3 首行）——**事实错误**。`MAX_TABS` 只约束**持久化**（`workspace-persistence.ts:238`、`:263`、`:385` 三处，全部在序列化/校验里），运行期 `state.tabs` 没有任何上限（`OPEN_TAB` / `OPEN_VIEW_INSTANCE` 都不检查数量）。R4 的容量设计**不得**依赖"脏标签 ≤ 24"，改为"脏标签永不参与收缩，字节上限只收缩历史提示与 carry"（§4.3、§7.1）。

### 0.4 R4 → R5 修订索引（7 项）

| 编号 | 问题 | 复核结论（对照本文件 R4 文本与真实代码） | 修正位置 | 新增测试 |
|---|---|---|---|---|
| **R5-01** | 迁移计划漏掉磁盘 marks | **成立且是"改了判据没接上"**：§9.2 的 R4 代码把 `fromDisk` / `toDisk` 的 **`carry`** 放进了 `storedCarry`，却把两者的 **`marks`** 全丢了；`historical` 只有 `sources.historical + fromUnclaimed + fromPending`。后果：T38（B1 被清）、T45（A1 丢失）、T47（A 只有磁盘 marks 时写空）都会红 | §9.2 | T56 T57 |
| **R5-02** | 指针可能在同轮被写两次 | **成立**：R4 的 `writeUnsavedMarks` 内部可以写指针（§4.4 步骤 7），迁移又在 §9.3.3 步骤 6 调 `writePointer`。一次 `setItem` 抖动会被同一轮的第二次写入掩盖，"部分成功"这个状态根本观察不到（T58 无法成立） | §4.4 / §9.3.3 | T58 |
| **R5-03** | 未完成迁移期间普通写入照写 | **成立**：`FlushResult` 只有一个 `owner`，且 `owner` 只在本 key 是**目标**时被设置；outgoing（本 key 是 `from`）与 `degraded` 两条路径根本没人设 `owner` → 普通 autosave 会覆盖"唯一副本"或"提交证据"（T59 / T60 都会红） | §6.2 / §9.3.4 | T59 T60 |
| **R5-04** | carry 容量不足导致真丢 | **成立**：`dirty=200` 时 `histBudget = min(96, max(0,120-200)) = 0`，120 条历史全进 carry，`MAX_CARRY=48` → `notRetained = 72`；普通 autosave 没有来源键，`lost = 72`。R4 只说"降级 + NOTICE"，而 R5 要求"不许用 NOTICE 代替数据保留" | §4.3 / §7.2 | T61 |
| **R5-05** | `lastEncoded` 与真实存储不一致 | **成立**：§4.3 末段"仅在序列化结果与上次写入的字符串不同时才 `setItem`"把内存缓存当成了存储事实。另一窗口改成 E2 后，本窗口按缓存判定"没变"→ 跳过写入却返回成功，指针可能指向与计划不符的记录 | §4.4 / §4.3 | T62 |
| **R5-06** | 指针认领靠 projects 子集猜身份 | **成立，且 Shell 侧根本没有判据**：`ProjectSummary`（`client-api.ts:123-128`）只有 `projectId / name / status / reason`，**没有** `canonicalRoot` 与 `rootToken`；`workspaceKey` 是 Host 的不透明 sha256（`client-api.ts:555-566`）。因此"同 id 不同根"在 Shell 侧**不可判定**，R4 的 `pointerMatches` 只能靠猜 | §5.5 / §7.1 / §9.2 | T63 T64 |
| **R5-07** | 阶段与日志损坏策略不一致 | **成立**：R4 的 `flush` 写完目标后从不把 `phase` 推进到 `record-verified`（只有 `runMarksMigration` 会），重启时看到 `planned` 与"目标已验指纹"并存；同时 §4.2.2 给了 `MovingRead` 四态，但全文没有一处规定**每种状态能不能继续迁移、能不能重建** | §4.2.2 / §9.3.2 / §9.3.8 | T65 T66 |

**R5 对 R4 的两处"不机械采纳"**：

1. **"扩大 `MAX_CARRY` 就能装下"**（R5-04 方案 A）——不成立。`carryPool` 的上界不是 48 也不是 120，而是**输入去重后的全部历史条目**：`toDisk.marks`(≤120) + `fromDisk.marks`(≤120) + hints(≤96) + unclaimed/pending(≤48)，去重后最多可到 `MAX_MARK_ENTRIES = 512`。按单条最坏 4,638 字符算，装下它需要 ≈2.4M 字符，超过 5MB 配额的一半；这与 R3-06 的"固定点"是同一类错误。**R5 因此选"保不下就整次拒写"**（§4.3）。
2. **"指针带的 `projects` 足以判断是不是同一个工作区"**（R4 §5.5）——**证据不足**。项目 id 相同不代表根相同（`rootToken` 会变），而根相同也不代表集合相同（A+B → B）。R5 因此把"认领"完全交给迁移日志（它记录的是**我们自己观察到的事实**），指针降级为诊断字段（§5.5）。

---

### 0.5 R5 → R6 修订索引（8 项）

| 编号 | 问题 | 复核结论（对照本文件 R5 文本） | 修正位置 | 新增测试 |
|---|---|---|---|---|
| **R6-01** | `degraded` 一个布尔承担两种职责，导致迁移永久阻塞、消费后复活 | **成立且是本轮最深的洞**：R5 的步骤 7 写"`plan.degraded` 为真就不删来源"，而 `planMarkSet` 里 `degraded = histOverflow > 0 \|\| notRetained > 0` ——**只要有一条历史提示进了 carry 就为真**。但 R5-04 已规定 `notRetained > 0` 整次拒写，于是"写成功"本身就意味着"该保的都保住了"，此时仍以 `degraded` 否决删除 = **永久阻塞**；更糟的是来源没删 → 下一轮重算又把来源里的条目搬回来 → **已消费的提示复活** | §4.4 / §7.2 / §9.2 / §9.3 | T74 |
| **R6-02** | `seedSources` 只检查目标记录 `present`，等于回到 `target.exists` | **成立**：R5 的 `seedSources` 判据是 `other.kind !== 'present' → continue`，而 `present` 只能说明"B 里有一条记录"，不能说明"这条记录里是 A 搬过去的数据"。A→B 尚未写目标时，B 原有的 B1 会被当成 A 的迁移成果认领进 A 的提示集合 | §5.5 / §9.3.4 | T67 |
| **R6-03** | 普通 autosave 的指针失败只有 NOTICE，没有可恢复状态 | **成立**：R5 的 `writeMarksForAutosave` 返回 `{record, pointer}`，`pointer === false` 时只调 `notifyPointerRepairOnce`；下一轮没有任何"该补指针"的判据——指针内容里没有记录指纹，无法区分"指针旧了"与"指针指向别人" | §4.2 / §4.4 / §6.2 | T68 |
| **R6-04** | `seedSources` 把 `unavailable` / `version` / `identity` 当空集合 | **成立，且违反 R5 自己的 I11**：`const base = own.kind === 'present' ? … : { marks: [], carry: [] }` ——把不可读记录当空，随后 `claims` 照常产生、后续写入照常覆盖 | §5.5 / §9.2 | T71 T72 |
| **R6-05** | tombstone 只能支持一跳回迁 | **成立**：`seedSources` 只看 `entry.from === next` 的直接条目，`to` 的记录若已被下一跳搬走（A→B→C），读到的就是 `absent` → 放弃；`MAX_DONE = 2` 也让两跳以上的链在第三次身份变化后必然丢失 | §5.5.4 / §9.3.6 | T70 |
| **R6-06** | `rebuildMovingFromScratch()` 没有返回值，重建是否成功无人知道 | **成立**：R5 的函数签名是 `void`，`flushMigrationJournal` 旁置成功后直接 `rebuildMovingFromScratch(); return { status: 'idle' }` ——配额失败、写入被吞、读回不符全都表现为"正常 idle"，然后普通写入开始覆盖数据 | §4.5.1 / §9.3.4 / §9.3.7 | T69 |
| **R6-07** | `savedAt` 每次都变，T57 的"raw 不变"不可能成立 | **成立**：§4.4 步骤 1 组装 `savedAt: nowIso()`；`needWrite` 的判据是 `read.raw === encoded`，同一内容两次写入必然不同字节 → `wroteRecord` 恒为 true、`setItem` 恒发生，T57 的 ③ 自相矛盾 | §4.2.3 / §4.4 | T73 |
| **R6-08** | R5 内部新旧规则互相冲突 | **成立**：§7.4 写"`stored` 只有两个合法用途：取 carry 和验证写入结果"，§9.2 却把 `fromDisk.marks` / `toDisk.marks` 当历史来源；`degraded` 在 §4.3 是"展示降级"、在 §9.3 是"安全否决"；`phase` 在 §4.2 是"提示"、在 §9.3.2 的表里又像判据 | §7.4 / §9.3 / 全文 | 全量 |

**R6 对 R5 的两处"不机械采纳"**：

1. **"旁置损坏日志后重建空日志，然后照常继续"**（R5 §4.5.1 的 `parse` / `shape` / `too-large` 三行）——**不成立**。旁置只是把读不懂的字节搬走，它既不证明"原事务已经完成"，也不证明"目标记录可以被覆盖"。若某条事务在"来源已删、tombstone 未写"处崩溃，日志随后损坏，那么目标记录就是**唯一副本**；此时"继续"等于允许普通写入把它覆盖。R6 因此把这三个状态改为：**旁置 + 重建成功也不恢复"无障碍"**，而是进入 `journal-quarantined` ——迁移停摆，且**带 `commit.txn` 的记录禁止覆盖**（§4.5.1、§9.3.4）。
2. **"指针指错只会少提示一次，所以指针不需要更精确"**（R5 §14 的 P2）——在"指针内容不含记录指纹"时这句话成立，但也正因为如此，**指针失败无法被判定、也就无法被修复**。R6 给指针加上 `digest`，"指针指向的记录是否还是它写的那一份"变成可读事实（§4.2）；代价是一个 16 字符字段，收益是 R6-03 的重试第一次有了判据。

---

## 1. 问题背景（R6 增补）

R1 定了"独立标记通道"的四层分离，R2 修了 12 处生命周期边界，R3 修了 8 处异步与持久化交叉，R4 换掉四条错误判据。R5 不改骨架，只焊七处**接缝**：

1. **来源接缝**（R5-01）：判据换成"内容指纹"之后，指纹覆盖的集合必须真的包含**所有**输入——漏一条磁盘 marks，指纹再准也只是"准确地少写了"。
2. **责任接缝**（R5-02）：一个函数既写记录又写指针，"记录写了、指针没写"这个中间态就永远观察不到；必须拆成两个只做一件事的接口。
3. **保护接缝**（R5-03）：事务没完成时，普通写入必须知道"我这个 key 现在承担着什么"，而不是只知道"有没有一个叫 owner 的字符串"。
4. **容量接缝**（R5-04）：容量不足只有两个诚实答案——**全保住**，或**这次不写**；"写一部分 + NOTICE"等于把丢失说成降级。
5. **缓存接缝**（R5-05）：判断"要不要写"必须问存储，不能问内存。
6. **身份接缝**（R5-06）：Shell 拿不到根身份，就不许用"项目集合"冒充身份。
7. **阶段接缝**（R5-07）：日志的阶段是**提示**，正确性只能来自每次重算的指纹；损坏策略必须逐态写死。

修订目标不变，且被 R5 收紧为四条硬约束（前三条与 R3/R4 同字，第四条为 R5 新增）：

- **不丢**：任何失败都不得让已有有效标记消失（含迁移部分成功、配额失败、容量不足）。
- **不谎**：不得把"未写入"报成"已保存"，不得把"有提示"说成"正文已恢复"，不得把"丢掉 72 条"说成"降级提示"。
- **不越界**：旧任务不得清理新工作区数据；Demo / 身份待同步不得清空 Live 标记；别的 key 的 unclaimed 不得进入本 key 的记录。
- **不猜身份**（R5 新增）：身份无法确认时**保留来源、不认领、不提示**；宁可让用户下次自己找回，也不把提示挂到错误的工作区上。

R6 不改骨架，只做**受力分析**：R5 焊上的七个接缝，在"重试 / 拒绝 / 崩溃 / 消费"四种力的作用下各自会从哪里裂开。

1. **否决权接缝**（R6-01）：`degraded` 是"展示"的形容词，却被用来否决"删除来源"这个**数据动作**。形容词一旦有否决权，任何一次降级都会变成永久阻塞。R6 把否决权交给一个可计算的事实：`retention.complete`（输入每一条都有落盘副本，或按策略丢弃）。
2. **认领判据接缝**（R6-02）：R4-01 已经判过"`target.exists` 不是完成证据"，R5 的 `seedSources` 却又用 `kind === 'present'` 复制了同一个错误。R6 把"交付"定义成**两侧都能验证的事实**：`commit.txn === entry.txn`（或内容指纹相符且 `txn` 为 null），未验证就不认领。
3. **修复接缝**（R6-03）：指针失败只发 NOTICE＝把"可修复状态"降级成"告知"。R6 让指针**自己携带它指向的那份记录的 `digest`**，于是"要不要修"不再需要任何内存或会话状态：`pointer.digest !== record.commit.digest` 就是判据。
4. **预检接缝**（R6-04）：`seedSources` 把"读不出来"当"没有"，与 R5 自己写的 I11 直接冲突。R6 把四态检查提前到**任何副作用之前**（日志写入是第一个副作用），读不出来就整条中止。
5. **链长接缝**（R6-05）：一跳 tombstone 只能应付"一次降级"。身份可以连续变化（根降级 → 换根 → 再降级），R6 用**同一份日志**沿链走，逐跳验证，遇到环 / 多后继 / 断链就停在最后一个已验证的节点，绝不跨过没有证据的一段。
6. **重建接缝**（R6-06）：`void` 函数无法表达失败。R6 让旁置与重建都**返回结果并读回验证**；而且——这是关键——**重建成功也不等于原事务不存在**，因此旁置后进入 `journal-quarantined`，`commit.txn !== null` 的记录一律不许覆盖。
7. **字节稳定性接缝**（R6-07）：`savedAt` 是提交元数据，却混在内容里让"相同内容"永远不相等。R6 明确"内容是 marks/carry/降级标记，元数据是 savedAt/txn"，并在内容不变时**复用** `savedAt`，让"逐字节稳定"成为可断言的性质。

---

## 2. 现有架构与调用链

### 2.1 四层职责（不改）

| 层 | 问题 | 实现 | 位置 |
|---|---|---|---|
| A 序列化能力 | 能否产出合法 V1？ | `serializeWorkspace()` | `workspace-persistence.ts:204-336` |
| B 可恢复性 | 能否完整恢复布局？ | `legacySnapshotGaps()` | `layout-operations.ts:420` |
| C 布局写入许可 | 允许覆盖旧快照吗？ | `isLegacySnapshotWritable()` | `workspace-persistence.ts:644-647` |
| **D 标记写入许可**（R1 新增） | 此刻能写标记吗？ | `gate.allowsWrite()` + `mode === 'live'` + `isWorkspaceKey(key)` | §6 |

### 2.2 标记读写清除链（现状，未改）

```
hasUnconfirmedEdits(tab)            workspace-persistence.ts:339-350
  → PersistedTab.hadUnsavedChanges  :250
  → carryOver 结转（去重 :270）      :261-278
  → serializeWorkspace（形状守卫）   :232-233
  → serializeWorkspaceForWrite       :659-665
  → autosave.write：gate → snapshot → store.write
                                    :707-713（null → 'skipped' :711）

store.readLast()                    :515-527（依赖 LAST_KEY :32）
  → boot 门禁                        DocumentActionsContext.tsx:1126-1132
  → restoreTabs: hadUnsavedChanges → skipped/unsaved-changes
                                    workspace-restore.ts:540-547
  → buildNotice「未自动恢复（正文未持久化）」 :376-383
  → hints / pending 落内存           :391-392（赋值 :800-801）
  → unsavedHints() / pendingTabs()   :882-887
```

### 2.3 身份链（R3 修正）

```
Host: workspaceKey = sha256(sorted('multi\0projectId\0canonicalRoot\0rootToken'))
                    project-runtime.ts:978-994
      ├─ 每个 entry 先 refreshEntry()（:984）
      ├─ handle 在 → 完整身份行
      └─ handle 没了 → 'multi\0id\0unavailable'（key 变一次，本进程内不再变回）
      0 个项目 → undefined → null
      inspect 抛异常 → 不存在（inspectProjectRoot 把任何异常收敛为 UNAVAILABLE，
                      packages/project-registry/root-status.ts:50）
      若注入的 inspectRoot 抛 → 整个 workspaceKey() 返回 undefined（:991-993）

refreshEntry(entry)                 project-runtime.ts:509-529
  状态不在 {ACTIVE,QUIESCING,REMOVING} → 直接 return（:510）★ 不会再认领
  inspect != READY → downgrade(reason)（:513-515）
  canonicalRoot 变 → CANONICAL_CHANGED（:518）
  rootToken 变     → ROOT_TOKEN_CHANGED（:522）

downgrade                          project-runtime.ts:533-541
  state='UNAVAILABLE'；reason 保留；handle 释放；provider 删除
  ★ 本进程内**永久**，没有恢复路径

进程重启：load() → buildEntry() 重新 inspect（:584-596）
  根回来且 canonicalRoot/rootToken 与持久化一致 → ACTIVE（key 回到原值）
  不一致（根被换）→ UNAVAILABLE（:636-643）

projectId = slugify(name) + 去重，**已签发过的 id 永不复用**
                    project-runtime.ts:377-378 / :386 / :631 / :694-708
身份落地：identitySync.refresh / keyApplier.apply
                    workspace-identity-sync.ts:133-213 / :247-259
门禁两轴：恢复三态 × identityPending   workspace-write-gate.ts:25-29 / :131
写入入口：SET_WORKSPACE_KEY 共三处
          - keyApplier.setKey            DocumentActionsContext.tsx:742
          - identitySync.onWorkspaceKey  :954
          - workspace-load 首连          workspace-load.ts:171-172（**绕过前两者**）
```

### 2.4 打开与保存链

```
actions.openNode                     DocumentActionsContext.tsx:1830-1842
  → gate.adopt()（:1838，结构化操作 = 接管）
  → opener.openNode                  open-document.ts:796
      OpenNodeResult = { ok:true, docId, reopened, dirty } | { ok:false, docId, errorCode }
                                     open-document.ts:204-206
保存：dispatch SAVE_RESULT            DocumentActionsContext.tsx:2055-2067
      异常兜底 → 'UNKNOWN' / 'OUTCOME_UNKNOWN' / dirty:true   :2068-2080
      SaveUiStatus = 'COMMITTED' | 'CONFLICT' | 'FAILED' | 'UNKNOWN' | 'DEMO' | null
```

### 2.5 恢复主流程（R4 重点）

```
run()                                workspace-restore.ts:730
  snapshot = readLast()  (:731)      ★ unclaimed = { workspaceKey: snapshot.workspaceKey, tabs: snapshot.tabs }
  if (!snapshot) → 'no-snapshot'（notice ''）
  gate.hold()            (:741 前)
  connected = connectLive()
  if (!isCurrent) → 'interrupted' / seal         (:750-766)   ← 此时 hints=[]、pending=[]
  if (!connected || mode !== 'live') → 'ui-only' host-unavailable
  matched = connected.workspaceKey === snapshot.workspaceKey   (:791)
  if (!matched) → 'ui-only' workspace-mismatch（早退，不碰标签）  (:792-804)
  result = restoreTabs()  → hints = result.hints (:800-801)   ★ unclaimed 此时终结（consumed）
  if (result.interrupted || !isCurrent || mode !== live)          (:803)
       → reclaimAbandoned → 'interrupted' / seal                  (:809-823)
  applyPanes(...)         (:826 起，实现 :639-720)
  ┌── R3-01 复检 ───────────────────────────────────────────────┐
  │ if (!stillMine(token, snapshot)) → reclaim → 'interrupted' / seal │
  └────────────────────────────────────────────────────────────┘
  pruneMarks(state, () => stillMine(token, snapshot))    ← 守卫仍在（纵深）
  reclaim = await reclaimAbandoned(...)                  (:838)
  ┌── R4-07 最终复检（本轮新增）───────────────────────────────┐
  │ if (!stillMine(token, snapshot))                            │
  │     → 用**已完成的** reclaim 汇总构造 'interrupted' / seal   │
  │     → 不生成 restored、不发"已恢复"NOTICE                    │
  └────────────────────────────────────────────────────────────┘
  restoredReport → settle('release')                     (:840-853)
```

`stillMine` 的三项判据（R3-01 要求的三条全部在内，R4-07 直接复用同一函数）：

```ts
const stillMine = (token: number, snapshot: PersistedWorkspaceV1): boolean =>
  isCurrent(token) &&                                        // ① 代次
  deps.getMode() === 'live' &&                               // ② 模式
  deps.getState().workspaceKey === snapshot.workspaceKey;     // ③ 身份
```

`isCurrent(token)` 就是 `epoch === token`（`:394`），而用户接管一定会 `noteInteraction()` → `epoch += 1`（`:876-878`）——**因此只要用户点过任何结构性入口，第 ① 条立刻为假**，不依赖任何"猜"。

**为什么 `applyPanes` 之后这一道还不够（R4-07）**：`reclaimAbandoned`（`:407-419`）不是同步函数，它 `await deps.reclaimStaleViews(tabs)`，而 `reclaimStaleViews` 内部先 `await Promise.all([...inFlight.values()])`（`open-document.ts:1036-1043`）再逐个 `closeView`。用户在这段时间里点开一个文件，`noteInteraction()` 会再次 `epoch += 1`，但 `:838` 之后没有任何判定，`:840-853` 会**照常**把 `status:'restored'` 写进报告并派发"已恢复"NOTICE。T54 因此必须用**挂起的 `reclaimStaleViews`**（deferred）把窗口撑开；M39 用"删掉第二道复检"证明它独立于第一道。

### 2.6 基线事实（R3 校正 F5；R4 新增 F9–F11；R6 新增 F14）

| # | 事实 | 证据 | 影响 |
|---|---|---|---|
| F1 | **`projectId` 永不复用**：账本含已撤销 id，启动继承，签发跳过已用名 | `project-runtime.ts:377-378`、`:386`、`:631`、`:694-708` | 删除 A 再同名添加得到 `a-2` → 新 key；旧标记不可能因此复活 |
| F2 | **Legacy 也是逐层懒加载**：以 `projectId: ''` 发 `TREE_LEVEL_PAGE` | `workspace-load.ts:174-201`、`workspace-reducer.ts:1491` | `resolveRestorableNode` 的 `!levels → null` **不能**当 `absent` |
| F3 | **`branchFullyLoaded` 是唯一可信的"已完整加载"判据** | `workspace-restore.ts:230-239` | 三态判定的核心 |
| F4 | **`applyPanes` 之后没有复检**：`:826` → `:838` → `:840` 三步零判定 | `workspace-restore.ts:826-853` | R3-01 的直接依据 |
| **F5'** | **根降级在本进程内永久**：`downgrade` 释放 handle，`refreshEntry` 对 `UNAVAILABLE` 直接 return | `:533-541`、`:510` | R2 的"同一实例内 key 抖动回来"**不成立**；回迁只能发生在重启后 |
| **F6** | **`inspectProjectRoot` 不抛异常**：所有失败收敛为 `UNAVAILABLE` | `root-status.ts:50-54` | "检查抛异常"只可能来自测试注入的 `inspectRoot`，那时 `workspaceKey()` 整体返回 `undefined` |
| **F7** | **`hints` / `pending` 只在 `restoreTabs` 返回后才有值** | `:391-392`、`:800-801` | `connectLive` 阶段被接管时两者都是空 → 必须有 `unclaimedBatch()` |
| **F8** | **`seal()` 在"用户已 adopt"时直接把门禁置 `open`** | `workspace-write-gate.ts:95-106`（adopt 分支 `:98-103`） | 接管后终态用 `seal` 不会误封；**不得**换成 `release`（release 只在 `held` 生效） |
| **F9** | **`MAX_TABS` 只约束持久化，不约束运行期标签数**：三处使用全在序列化/校验里 | `workspace-persistence.ts:238`、`:263`、`:385` | R3 §4.3"脏标签 ≤ 24"**不成立**；容量设计不得据此推导（§4.3） |
| **F10** | **`reclaimAbandoned` 是异步的，且内部会等全部在途打开** | `workspace-restore.ts:407-419`、`open-document.ts:1036-1043` | `applyPanes` 后的复检挡不住"回收期间接管"（R4-07） |
| **F11** | **既有读取层把异常收敛成 `null`（= 空）** | `workspace-persistence.ts:505-527`（两处 `catch { return null }`） | 标记通道**不得**沿用这个形状；必须是四态（R4-08） |
| **F12** | **Shell 侧拿不到根身份**：`ProjectSummary` 只有 `projectId / name / status / reason`；`WorkspaceIdentity` 只给 `workspaceMode + workspaceKey`（不透明摘要） | `client-api.ts:123-128`、`:555-566` | "同 projectId 不同根"在 Shell 侧**不可判定** → 不得用项目集合冒充身份（R5-06） |
| **F13** | **`beforeunload` 只提示、不写盘、不保证** | `beforeunload-guard.ts:1-9`（注释明写"不能保证"）、`:30-34` | 容量拒写的兜底不能指望离开页钩子（R5-04 的风险段） |
| **F14** | **多键写入没有原子性，`setItem` 成功不等于读得到**：`store.write` 只做一次 `setItem` 就返回 `'written'`，从不读回 | `workspace-persistence.ts:537-575`（`write` 分支无 `getItem`） | 标记通道的每一次写入都必须**自己读回验证**（R4-02 的指针、R6-06 的旁置与重建），不能沿用 V1 的"写了就算写了" |

### 2.7 缺陷清单（R6 后仍成立、由本设计消除）

| # | 缺陷 | 证据 |
|---|---|---|
| 1 | 标记与布局共用一个闸门 | `isLegacySnapshotWritable` 是整条记录的门 |
| 2 | 无 V1 记录时根本不进恢复 | `DocumentActionsContext.tsx:1126-1132` |
| 3 | `hints` 只增不减 | 仅 `:751` / `:800` 两处赋值，无消费接口 |
| 4 | 过期标记无法按 `reason` 清理 | `workspace-restore.ts:540-547` 早于 `:549-571` |
| 5 | 身份变化时旧键无人清理 | `onDropRecord` 只清 V1 记录（`:955`） |
| 6 | V1 存在但 key 不匹配时完全跳过标记 | `:792-804` 早退 |
| **7** | **恢复被接管后仍跑完回收与终态**（R3-01） | `:826` → `:838` → `:840` 无复检 |
| **8** | **迁移只一次 attempt，无待办与重试**（R3-04） | R2 §9.1 仅靠 `useEffect([workspaceKey])` |
| **9** | **超容量直接截断**（R3-06） | R2 §4.3 "超过 64 条 → 截断 + NOTICE" |
| **10** | **分支 B 的提示进不了内存持有**（R3-07） | R2 §5.3 只"读并展示"，未 `adopt` |
| **11** | **迁移以 `exists` 判完成**（R4-01） | R3 §9.3 `flushMigrationJournal` 的 `if (target.exists)` |
| **12** | **指针失败无重试路径**（R4-02） | R3 §4.4 步骤 4 之后无人再写指针 |
| **13** | **carry 在四个位置各自失守**（R4-04） | §4.4 空集合删记录 / §5.5 seed 不落盘 / §8.2 消费写回 / §10.2 prune 早退 |
| **14** | **`MAX_HINTS` 定义但从未执行**（R4-05） | R3 §7.1 用 `slice(0, MAX_MARKS)` |
| **15** | **unclaimed 不带来源 key**（R4-06） | R3 §7.1 无条件并入 |
| **16** | **读取异常等于空集合**（R4-08） | R3 §4.2 `{exists: boolean}`；F11 |
| **17** | **迁移计划漏掉两侧磁盘 marks**（R5-01） | R4 §9.2 只把 `carry` 放进 `storedCarry`，`marks` 没人接 |
| **18** | **记录与指针可由同一函数写两次**（R5-02） | R4 §4.4 步骤 7 + §9.3.3 步骤 6 |
| **19** | **未完成事务只用一个 `owner` 表达**（R5-03） | R4 §9.3.4；outgoing / degraded 两条路径不设 owner |
| **20** | **carry 装不下时可静默变少**（R5-04） | R4 `notRetained` 只发 NOTICE，普通写入路径 `lost = notRetained` |
| **21** | **"内容未变"用内存缓存判断**（R5-05） | R4 §4.3 末段 `lastEncoded` |
| **22** | **指针认领靠项目集合猜身份**（R5-06） | R4 §5.5 `pointerMatches` |
| **23** | **阶段与日志损坏策略没有逐态定义**（R5-07） | R4 §4.2.2 给了四态，§9.3 没有消费它 |
| **24** | **`degraded` 否决来源删除**（R6-01） | R5 §9.3.3 步骤 7：`plan.degraded` → 不删 `from` |
| **25** | **认领只问"目标记存在"**（R6-02） | R5 §5.5.2：`other.kind !== 'present' → continue` |
| **26** | **指针失败无判据、无修复状态**（R6-03） | R5 §6.2：`pointer === false` 只 `notifyPointerRepairOnce` |
| **27** | **`seedSources` 把不可读当空**（R6-04） | R5 §5.5.2 的 `base` 三元表达式 |
| **28** | **一跳 tombstone**（R6-05） | R5 §5.5.2 只看 `entry.from === next` |
| **29** | **重建无返回值**（R6-06） | R5 §9.3.6 `rebuildMovingFromScratch(): void` |
| **30** | **`savedAt` 破坏字节稳定性**（R6-07） | R5 §4.4 步骤 1 |

---

## 3. 最终推荐架构（R6）

### 3.1 组件与不变量

```
┌──────────────────────────── Shell（编排） ────────────────────────────┐
│ DocumentActionsContext                                                │
│  ├─ autosave.write():  gate? ─> marks?() ─> snapshot() ─> store        │
│  │        marks?() = flushMigrationJournal() → writeMarksIfAllowed()   │
│  ├─ bootRestore():  record? ─┬─ matched   → restore（adopt marks）     │
│  │                           ├─ mismatch  → ui-only + adoptMarks       │
│  │                           └─ no record → pointer? → 只读探测 → 提示  │
│  ├─ workspaceKey 边沿:  迁移 / seed（基准只在有效 key 上推进）          │
│  └─ openNode / SAVE_RESULT: 消费点（CLEAN 收敛时）                     │
└───────────────┬───────────────────────────────┬──────────────────────┘
                │                               │
        ┌───────▼────────┐              ┌───────▼──────────┐
        │ restorer       │              │ unsaved-marks    │
        │ hints/pending  │◀─ adopt/ ────│ 纯 TS（storage 端口）│
        │ unclaimed      │   replace    │ 返回 {ok, phase}  │
        │ consume        │              │ + 迁移日志/状态机  │
        └───────┬────────┘              └───────┬──────────┘
                │                               │
        ┌───────▼────────┐              ┌───────▼──────────┐
        │ V1 record      │              │ marks record     │
        │ ws:...:record: │              │ ws:...:unsaved:  │
        └────────────────┘              │ + unsaved:last   │
                                        │ + unsaved:moving │
                                        └──────────────────┘
```

不变量（R3 起逐条强化；实施时按编号引用，编号不复用、不重排）：

| # | 不变量 |
|---|---|
| I1 | V1 记录形状不变；`serializeWorkspace` 一行不改；G 项严格方案 A 一字不动 |
| I2 | 标记只存 `(projectId, path)`；无正文、无运行期 id（递归键检查） |
| I3 | 标记写入经过 `gate.allowsWrite()`，**不经过** `isLegacySnapshotWritable` |
| I4 | 恢复流程语义不变：`skipped.reason`、notice 文本、`draftsPending` 计数保持 |
| I5 | 消费是显式动作，只在 CLEAN 收敛点 |
| I6 | **任何写入都返回结果 + 阶段**（`phase`/`stage`）；失败不删旧数据、不更新指针 |
| I7 | **磁盘 → hints 是单向导入，写入从 hints 导出**：任何被读入的 marks 必然先 `adopt`，因此下一次写入必然包含它们（R3-07 的根） |
| I8 | **恢复被接管后，旧任务不再产生任何副作用**（不 prune、不报 restored、不发成功 NOTICE） |
| I9 | **迁移幂等且可重试**：同一 `(from,to)` 重复执行结果相同；中间态由迁移日志承载；**重试必须重新计算，不得重放旧计划**（R4-03） |
| I10 | **容量收缩必须计数**：脏标签永不截断；历史提示的收缩必须把**记录里的 `degraded` 位**置真（只影响展示，R6-01）并一次性 NOTICE，且必须说清"进了 carry"还是"真的没有副本"；整份超限直接拒写 |
| **I11** | **存储读取是四态**：`present / absent / invalid / unavailable`；`unavailable` 与 `invalid(version\|identity)` **禁止任何写入、删除、指针或日志变更**（R4-08） |
| **I12** | **迁移是否完成只认内容指纹**：`target.commit.digest === entry.digest` 才算"目标含本次迁移的数据"；`exists` 不是判据（R4-01） |
| **I13** | **来源删除的三个前置**：目标已按 I23 验证、指针已写入并读回（`pointer.digest` 相符）、计划 `retention.complete === true`；三者缺一不删。**`degraded` 不在其中**——它是展示属性，没有否决权（R4-01 / R4-02 / R6-01） |
| **I14** | **carry 与 marks 是两个独立容量域**：记录在两者任一非空时存在；指针随之存在；二者分别校验上限（R4-04） |
| **I15** | **unclaimed / pending 属于某一把 key**：只能进入**该 key** 的记录，或进入**以该 key 为 `from` 的迁移**；其余情形一律隔离（R4-06） |
| **I16** | **指纹必须覆盖全部输入**：`digestOf` 的输入集合就是写入集合；任何"读了但没并进去"的来源（尤其 `fromDisk.marks` / `toDisk.marks`）都让指纹变成"准确记录一次丢失"（R5-01） |
| **I17** | **一个接口只做一件事**：`writeMarksRecord` 只写记录（含读回验证），`writePointer` 只写指针（含读回验证）；组合流程（普通 autosave）可以调两者，**迁移必须显式串联且每次调用最多写一次指针**（R5-02） |
| **I18** | **事务未完成时普通写入让位**：只要日志里存在一条与当前 key 相关且未收尾的事务，本轮标记写入跳过（内存保留、不报成功）；"跳过"由 `blocks` 显式表达，不用 `owner` 近似（R5-03） |
| **I19** | **容量只有两种诚实结局**：全保住，或整次拒写（旧记录逐字节不变、内存集合不裁剪、指针不动、不发"已保存"）；不存在"写一部分 + NOTICE"（R5-04） |
| **I20** | **"要不要写"问存储，不问内存**：跳过 `setItem` 的唯一合法依据是"刚读到的原始字符串等于计划字符串 + 指纹相符"（R5-05） |
| **I21** | **认领只认自己记录过的事实**：迁移日志（进行中 + tombstone）是唯一认领通道；项目集合/模式只作诊断，不作身份判据（R5-06） |
| **I22** | **展示与保留是两个判据**：`presentationDegraded` 只影响提示与 NOTICE，**没有任何否决权**；决定"来源能不能删"的只有 `retention.complete`（= 输入每一条都在 `marks`/`carry` 里，或按策略丢弃）（R6-01） |
| **I23** | **交付必须两侧可验证**：`verifyDelivery(entry, target)` = `target.commit.txn === entry.txn`，或 `target.commit.digest === entry.digest && target.commit.txn === null`。`target.kind === 'present'` **永远不是**交付证据（R6-02） |
| **I24** | **交付后 `from` 不再是来源**：目标已按 I23 验证时，重算不得再读该 `from` 的记录。否则"来源未删 + 重算"会把已消费的条目搬回来（R6-01） |
| **I25** | **指针自描述**：`pointer.digest` 必须等于它所指向记录的 `commit.digest`；不等（或记录不存在而指针存在）即为**待修复**。指针正确性不依赖任何内存或会话状态（R6-03） |
| **I26** | **预检先于副作用**：本事务需要的任何键读到 `unavailable` 或不可写 `invalid` 时，整条中止，**零写入**；第一个副作用（写日志）之前完成全部读取（R6-04） |
| **I27** | **链式认领逐跳验证**：每一跳都要按 I23（进行中）或"来源已删 + 目标存在"（`done`）验证；遇环、多后继、断链、链过长一律**停在最后一个已验证节点**，不跨过没有证据的一段（R6-05） |
| **I28** | **旁置不等于事务不存在**：日志被旁置后进入 `journal-quarantined`——迁移停摆，且**带 `commit.txn !== null` 的记录禁止覆盖**（它可能是唯一副本）（R6-06） |
| **I29** | **相同内容必须逐字节相同**：内容指纹只覆盖 `marks`/`carry`/降级标记；`savedAt` 与 `txn` 是提交元数据，内容未变时**复用** `savedAt`（R6-07） |
| **I30** | **`phase` 只选规则，不判完成**：`phase` 决定"用哪条认领判据"（`done` → 链证据；其余 → I23 交付证据），但**任何**"是否完成"的结论都必须来自 I23 的重新比对（R5-07 / R6-08） |

### 3.2 数据生命周期（R6）

```mermaid
flowchart TD
  A["用户编辑（dirty=true）"] --> B{"autosave.write()<br/>gate.allowsWrite()?"}
  B -->|否| B1["'held'：什么都不写"]
  B -->|是| B0{"flushMigrationJournal().blocks<br/>非空 或 日志不可读?"}
  B0 -->|是| B01["本轮不写：记录/指针/来源保持原样<br/>内存 hints 保留（R5-03）"]
  B0 -->|否| C["planMarkSet(dirty, historical, carry)<br/>dirty 永不截断 / 历史提示 ≤ MAX_HINTS"]
  C --> C1["fitToBudget：超字节时只收缩历史与 carry<br/>每收缩一条都要计数"]
  C1 --> C2{"carry 或 marks 非空?"}
  C2 -->|否| C9["删记录；仅当指针指向本 key 才清指针"]
  C2 -->|是| C5["写记录（commit.digest）"]
  C5 --> C6{"setItem 成功?"}
  C6 -->|否| C4["不写指针、不动旧记录<br/>一次性 NOTICE"]
  C6 -->|是| C7["写指针（workspaceKey + digest + mode/projects）→ 读回校验<br/>digest 必须等于本记录的 commit.digest（R6-03）"]
  C7 --> C8["replaceHints(marks) + adoptedCarry := carry"]
  C8 --> D["布局 snapshot"]
  C9 --> D
  D -->|null| D1["'skipped'：V1 记录逐字节不变"]
  D -->|非 null| D2["'written'"]

  E["关页面 / 崩溃"] --> F["重启"]
  F --> G{"readLast() 有记录?"}
  G -->|有且 key 匹配| H["读 marks → adopt 进 hints<br/>carry → adoptedCarry<br/>合并进快照 → 按 DR-01 跳过脏标签"]
  G -->|有但 key 不匹配| H2["ui-only（原句不变）+ adopt 当前 key 的 marks<br/>追加：另有 N 个文件未保存<br/>旧 V1 的 unclaimed 隔离"]
  G -->|无| I{"日志里有 from = 当前 key 的链?"}
  I -->|否| I1["保持 Demo，不探测、不认领（T63/T64）"]
  I -->|是| I2["沿链逐跳验证（I27）：环 / 多后继 / 断链 → 停在已验证前缀"]
  I2 --> K["adopt 终端记录 → NOTICE（正文未持久化）"]

  H --> L{"用户打开该文件?"}
  H2 --> L
  K --> L
  L -->|成功且 CLEAN| M["consume：hints + marks + carry 同删<br/>写函数不得因 marks 空而删记录"]
  L -->|失败 / 仍脏| N["保留"]
  M --> O["下次写入不再包含它"]

  P["workspaceKey 变化"] --> Q{"新 key 有效?"}
  Q -->|否| Q1["noop：保留旧基准与旧标记"]
  Q -->|是| R["re-plan：fromDisk.marks + toDisk.marks + dirty<br/>+ hints + 绑定 from 的 unclaimed/pending（R5-01）"]
  R --> S{"upsert 日志成功?（txn + digest）"}
  S -->|否| S1["中止：不写目标、不删来源"]
  S -->|是| T["A：writeMarksRecord(to) → 读回 verify"]
  T -->|record 失败 / 容量拒写| T1["保留 from / hints / 日志<br/>重试时重新 plan"]
  T -->|成功| T3["B：writePointer(to) → 读回（**每轮最多一次**）<br/>指针 digest := 本轮计划指纹"]
  T3 -->|失败| T2["phase=record-verified<br/>保留 from；本轮不再写指针"]
  T3 -->|成功| V{"retention.complete?"}
  V -->|否| V2["不可能到达：notRetained>0 已在写入层拒写<br/>若真到达 → 不删 from，报 capacity"]
  V -->|是| W["C：deleteUnsavedMarks(from) → 读回<br/>（degraded 只影响提示，不再否决删除，R6-01）"]
  W -->|失败| W1["保留日志，重试只补删除"]
  W -->|成功| X["phase=done（tombstone，保留最近 MAX_DONE=12 条）<br/>+ replaceHints / replaceAdoptedCarry"]
  X --> Y["下次启动沿链逐跳验证后认领回迁（R6-05）"]
```

---

## 4. 数据结构（D07 · R6）

### 4.1 键与版本

```ts
// apps/shell/src/state/unsaved-marks.ts（本轮不实现）
export const MARKS_PREFIX = 'ws:workspace:v1:unsaved:';
export const MARKS_LAST_KEY = `${MARKS_PREFIX}last`;       // 独立指针，NOT LAST_KEY
export const MARKS_MOVING_KEY = `${MARKS_PREFIX}moving`;   // 迁移日志（R3-04 新增，R4 扩展）
export const MARKS_VERSION = 1;                            // 独立版本，不与 PERSIST_VERSION(5) 绑定

export const MAX_HINTS = 96;              // 历史提示的**严格执行**上限（R4-05）
export const MAX_MARKS = 120;             // 展示预算：dirty + 历史提示（见 §4.3 的例外）
export const MAX_CARRY = 48;              // carry 段上限；装不下就整次拒写（R5-04）
export const MAX_MARK_ENTRIES = 512;      // 绝对防御上限（只可能来自 bug）
export const MAX_MOVING = 16;             // 迁移日志条目上限（含 tombstone，见 §9.3.6）
export const MAX_DONE = 12;               // 完成 tombstone 保留条数（R6-05：必须能装下整条链）
export const MAX_CHAIN = 12;              // 单条回迁链的最大跳数（= MAX_DONE，超出即停止并降级）
export const MAX_ATTEMPTS = 5;            // 会话内自动重试预算（§11.3）
export const MAX_MARKS_LENGTH = 896 * 1024;   // 字符数上限（口径见 §4.3）
export const MAX_MOVING_LENGTH = 32 * 1024;   // 日志自身上限

/** 迁移日志损坏时的旁置键：保留线索、不覆盖、不阻塞（R5-07）。 */
export const MARKS_MOVING_CORRUPT_KEY = `${MARKS_PREFIX}moving:corrupt`;

export function unsavedMarkKey(workspaceKey: string): string {
  return `${MARKS_PREFIX}${workspaceKey}`;
}
```

四个键各司其职：`unsaved:<key>` 存"这个工作区有哪些文件曾脏"；`unsaved:last` 是"去哪里找"（R5 起**只用于提示与诊断，不参与认领**，见 §5.5）；`unsaved:moving` 是"哪一次迁移做到哪一步"；`unsaved:moving:corrupt` 是"被旁置的损坏日志"。**都不碰 `LAST_KEY`**。

`MAX_CARRY` 保持 48、`MAX_MARKS_LENGTH` 保持 896K（R5-04 已证明"抬高 carry"不是解法，见 §4.3）。

**`MAX_DONE` 从 2 提到 12、`MAX_MOVING` 从 8 提到 16 是 R6-05 的直接后果**：一跳 tombstone 只能记住"上一个家"。真实的身份变化可以是 `A → B(降级) → C(换根) → D(再降级)`，回迁到 A 需要走三跳；`MAX_DONE = 2` 在第三次变化后就把最老的一跳淘汰掉，链断在中间，"只认有证据的迁移"退化成"只能认最后一跳"。12 跳覆盖任何现实序列（每次变化的代价是重启 + 一次根状态改变），字节开销按 §9.3.6 重算：16 条 × ≤ 400 字符 ≈ 6.4K < `MAX_MOVING_LENGTH = 32K`。

**`MAX_DONE < MAX_MOVING` 是硬约束**：tombstone 是"线索"，进行中的条目是"待办"。若两者共用一个上限，一个长链就能把待办挤出去（`upsertMovingEntry` 返回 false → 迁移中止）。因此淘汰顺序也按这个优先级写死（§9.3.6）。

### 4.2 记录、指针、迁移日志（R4-01 / R4-02 / R4-04 / R5-07 / R6-03）

```jsonc
// ws:workspace:v1:unsaved:<key>
{
  "version": 1,
  "workspaceKey": "（isWorkspaceKey 通过，且等于请求键）",
  "savedAt": "2026-12-01T09:00:00.000Z",
  "marks": [
    { "projectId": "project-a", "path": "docs/a.md" },
    { "projectId": null,        "path": "legacy.md" }
  ],
  "carry": [                          // 与本工作区模式不匹配、或超出 MAX_HINTS 的条目
    { "projectId": "project-b", "path": "notes/b.md" }
  ],
  "degraded": false,                  // 上一次写入是否发生过收缩（§4.3）
  "commit": {                         // ★ R4-01：提交证据
    "txn": "mv-1733040000000-3f9a2c", // 迁移事务 id；普通自动保存写 null
    "digest": "9c1e4b77a0d3f215"      // 本次写入内容的指纹（§4.2.1）
  }
}

// ws:workspace:v1:unsaved:last
{
  "version": 1,
  "workspaceKey": "同一把 key",
  "savedAt": "…",
  "digest": "9c1e4b77a0d3f215",       // ★ R6-03：所指向记录的 commit.digest（自描述指针）
  "mode": "multi",                    // ★ 仅诊断：**不参与认领判定**（R5-06）
  "projects": ["project-a"]           //   仅诊断，≤ MAX_PROJECTS=16
}

// ws:workspace:v1:unsaved:moving        ← R3-04 引入，R4 扩展为事务日志，R5 增加 tombstone
{
  "version": 1,
  "savedAt": "…",
  "entries": [
    {
      "txn": "mv-1733040000000-3f9a2c",   // ★ 稳定事务 id：一次迁移一个，跨重启不变
      "kind": "move",                     // 'move'（身份变化）| 'seed'（日志认领）
      "from": "旧 key",
      "to": "新 key",
      "ts": "2026-12-01T09:00:00.000Z",
      "digest": "9c1e4b77a0d3f215",       // ★ 最近一次尝试**要写入**的内容指纹
      "attempts": 1,
      "phase": "planned",                 // 'planned' | 'record-verified' | 'blocked' | 'done' | 'superseded'
      "degraded": false
    },
    {
      "txn": "mv-1733039000000-77c1a0",
      "kind": "move",
      "from": "旧 key",
      "to": "上一把 key",                  // ★ tombstone：已收尾，仅用于回迁链（R5-06 / R6-05）
      "ts": "…",
      "digest": "…",
      "attempts": 2,
      "phase": "done",
      "degraded": false
    },
    {
      "txn": "mv-1733038000000-5b2e91",
      "kind": "move",
      "from": "更旧的 key",
      "to": "旧 key",
      "ts": "…",
      "digest": "…",
      "attempts": 1,
      "phase": "superseded",               // ★ R6-01：目标被更新的迁移接管，本条不再推进
      "degraded": false
    }
  ]
}
```

**`phase` 是提示，不是判据**（R5-07）：任何一轮处理的正确性只由"目标记录的 `commit.digest` 是否等于条目 `digest`"决定；`phase` 只用于诊断与日志淘汰排序。因此"目标已验证但 `phase` 仍是 `planned`"是**允许的中间态**：下一次 `flush` 读到指纹相符就直接补指针，不重写记录（T65）。

**`phase` 的唯一"判据性"用途是选认领规则**（R6-02 / I30）：

| `phase` | 认领时用哪条证据 | 为什么 |
|---|---|---|
| `planned` / `record-verified` / `blocked` | **只能**用 I23 的交付证据（`commit.txn` 相等，或 `digest` 相等且 `txn` 为 null） | 事务没走完，目标里可能根本不是我们的数据（T67 的 B1） |
| `done` | 用**链证据**：`from` 的记录已不存在（我们亲手删的）+ `to` 的记录存在 | 走到 `done` 的前提是"交付已验证 + 指针已确认 + 来源已删"，这三步都发生过，`commit` 之后可能被后来的正常写入改写（消费），因此允指纹失效 |
| `superseded` | **不认领**（不是边） | 目标已被更新的事务接管，本条的 `to` 不再是端点 |

**指针为什么必须携带 `digest`**（R6-03）：R5 的指针只有 `workspaceKey`，于是"指针指向我，但它指向的是我上一版记录还是这一版"无从判断，`writePointer` 失败后也就没有任何可判定的修复条件。加上 `digest` 之后，"待修复"变成纯函数：

```
pointerNeedsRepair(key, record, pointer) =
     record.kind === 'absent'  && pointer.kind === 'present' && pointer.workspaceKey === key
  || record.kind === 'present' && (pointer.kind !== 'present'
        || pointer.workspaceKey !== key
        || pointer.digest !== record.commit.digest)
```

两个分支各自对应一个真实失败：记录删了、指针没清（第 1 行）；记录写了、指针没写或写的是旧版本（第 2 行）。两者都只看**当前存储**，不需要任何会话状态——这是它能在重启、`pagehide`、下一轮 autosave 三个入口同样生效的原因（T68）。

**指针不参与认领，但参与"要不要提示"**：启动分支 C 里 `readPointer().workspaceKey === 当前 key` 仍然只用来决定"是否做那一次只读探测"，这与 R5 一致；`digest` 只服务修复判定，不进入任何身份推断。

`done` 条目（tombstone）不是"待办"，而是"曾经从这里搬到那里"的事实记录，只被 `seedSources` 读取（§5.5）。它的用途只有一个：进程重启后，身份回到旧 key 时还能凭这条记录把数据认领回来，而**不需要**猜测项目集合。

#### 4.2.1 内容指纹 `digest`

```ts
/** FNV-1a 64 位（双 32 位通道拼 16 位十六进制）。纯 TS，不依赖 crypto / DOM。 */
export function digestOf(
  marks: readonly UnsavedMark[],
  carry: readonly UnsavedMark[],
  degraded: boolean,
): string;
```

口径（必须逐字实现，否则跨版本的"已验证"会假阳性）：

1. `identityOf(m) = (m.projectId ?? '') + '\u0000' + m.path`；
2. `marks` 的 identity **排序后**用 `'\n'` 连接，`carry` 同样处理；
3. 两段之间插 `'\u0001'`，末尾追加 `'\u0002' + (degraded ? '1' : '0')`；
4. 对整串跑 FNV-1a 64，输出 16 位小写十六进制。

三条性质决定了它能当提交判据：

- **顺序无关**：同一集合的不同到达顺序产出同一指纹（否则重试必然指纹不等，永远"没验证"）。
- **分区相关**：一条从 `marks` 挪到 `carry` 会改变指纹——这正是我们要的，因为"写进去了"必须包含"写进了哪一段"。
- **内容寻址**：任意一次写入只要产出相同指纹，就等价于"这批数据确实在目标里"，不依赖是谁写的、是第几次写的。

它**不是**安全哈希（没有对抗模型：记录在用户自己的 localStorage 里），只做完整性判别。长度 16 字符，对 264 条量级的集合碰撞概率可忽略。

**为什么必须是内容指纹而不是 `txn` 相等**：`txn` 只回答"这是不是我那次写的"。若上一次尝试写了记录、崩在写日志之后、重启后另一个会话（多窗口）又写了一次同内容记录，`txn` 已变但数据仍在；用 `txn` 会判"没验证"，于是重写一遍（幂等，无害但浪费），更糟的是把 `attempts` 白白耗尽。指纹让"内容对了就收工"成立。

#### 4.2.2 读 API：四态（R4-08）

```ts
export type MarksReadKind = 'present' | 'absent' | 'invalid' | 'unavailable';
export type MarksInvalidReason =
  | 'parse' | 'version' | 'identity' | 'shape' | 'forbidden' | 'too-large';

export interface MarksRead {
  kind: MarksReadKind;
  /** 只有 kind === 'present' 时非空；其余一律空数组（不是"读到了空集合"）。 */
  marks: UnsavedMark[];
  carry: UnsavedMark[];
  degraded: boolean;
  commit: MarksCommit | null;
  savedAt: string | null;
  reason?: MarksInvalidReason;
  /** 能不能覆盖 / 删除这条记录。false = fail-closed，一个字节都不许动。 */
  writable: boolean;
  /** 可覆盖但内容是垃圾（parse/shape/forbidden/too-large）：重建时须报一次"已重建"。 */
  corrupt: boolean;
  /**
   * ★ R5-05：**刚读到的原始字符串**（`absent` / `unavailable` 时为 null）。
   * "内容有没有变"只能与它比较；任何内存缓存都不许充当这个判据。
   */
  raw: string | null;
}

export function readUnsavedMarks(workspaceKey: string): MarksRead;

export type PointerRead =
  | { kind: 'present'; workspaceKey: string; mode: WorkspaceMode; projects: string[] }
  | { kind: 'absent' }
  | { kind: 'invalid'; reason: 'parse' | 'shape' | 'version'; writable: boolean }
  | { kind: 'unavailable' };

/** 迁移日志的无效原因必须分型：`version` 与 `too-large` 的处置完全不同（R5-07）。 */
export type MovingInvalidReason = 'parse' | 'shape' | 'version' | 'too-large';

export type MovingRead =
  | { kind: 'present'; entries: MovingEntry[]; raw: string }
  | { kind: 'absent' }
  /** `raw` 原样带出：旁置（`quarantineMoving`）要靠它保住唯一线索。 */
  | { kind: 'invalid'; reason: MovingInvalidReason; writable: boolean; raw: string }
  | { kind: 'unavailable' };

export function readPointer(): PointerRead;
export function readMoving(): MovingRead;
```

四态的判定与可写性（**这张表就是 R4-08 的全部要求**）：

| kind | reason | `marks`/`carry` | `writable` | `corrupt` | 读侧表现 | 写侧表现 |
|---|---|---|---|---|---|---|
| `present` | — | 有效 | true | false | 正常提示 | 正常覆盖 |
| `absent` | — | `[]` | true | false | 无提示 | 正常新建 |
| `invalid` | `parse` / `shape` / `forbidden` / `too-large` | `[]` | **true** | **true** | 不提示（内容不可用） | 允许重建；**每工作区每会话一次** NOTICE「检测到损坏的未保存标记记录，已重建」 |
| `invalid` | `version` | `[]` | **false** | false | 不提示 | **禁止写入**：可能是更新版本写的，覆盖等于降级销毁 |
| `invalid` | `identity` | `[]` | **false** | false | 不提示 | **禁止写入、禁止删除**：不是本 key 的记录（手工拼接 / 未来多槽方案），不归我们处置 |
| `unavailable` | — | `[]` | **false** | false | 不提示 | **禁止写入、禁止删除、禁止改指针与日志** |

`PointerRead` / `MovingRead` 的规则同表：`invalid` 的 `writable` 由调用方按 `version`/`shape` 决定（`version` → false，`shape` → true），`unavailable` 恒 false。

**全局纪律 I11**：`writeMarksRecord` / `deleteUnsavedMarks` / `writePointer` / `upsertMovingEntry` 的**第一步**都是读目标键；只要读到 `unavailable` 或不可写的 `invalid`，立刻返回失败（`reason:'unavailable'|'unreadable'` 或 `false`），**不产生任何写入**。这样"一次 `getItem` 抖动"最多让本轮不写，绝不会清空三条键中的任何一条（T55 / M40）。

`readUnsavedMarks` 的 `catch` **只能产出 `unavailable`，不得产出 `absent`**——这是与既有 `readSnapshot`（`workspace-persistence.ts:505-527` 两处 `catch { return null }`）的**刻意分歧**：V1 把"读不出"当"没有记录"的代价是"下次启动不恢复布局"，可接受；标记通道把它当"没有标记"的代价是"下一次写入删掉记录"，不可接受。

#### 4.2.3 `savedAt` 与序列化稳定性（R6-07）

**问题**：R5 的 §4.4 步骤 1 组装 `savedAt: nowIso()`，而"要不要写"的判据是 `read.raw === encoded`。同一内容两次写入必然产生不同字节 → `wroteRecord` 恒为 true、"内容未变就跳过"永远不发生 → T57 的 ③"第二次 `wroteRecord === false`"在字面上不可能成立。R5 没有发现这一点，因为它把 `raw` 比较当成了"内容比较"。

**裁决**：把"内容"与"提交元数据"分开，并规定 `savedAt` 的更新条件。

| 字段 | 类别 | 参与内容指纹 | 什么时候变 |
|---|---|---|---|
| `marks` / `carry` | **内容** | 是 | 集合变化时 |
| `degraded`（展示降级标记） | **内容**（它描述"这一版是不是完整展示"） | 是 | 展示完整性变化时 |
| `savedAt` | 提交元数据 | **否** | **只在内容指纹变化时**取 `nowIso()` |
| `commit.txn` | 事务身份 | **否** | 迁移开始/重试沿用同一 `txn`；普通写入为 `null` |
| `version` / `workspaceKey` | 结构 | 否（结构不同即不是同一份记录） | 常量 |

```ts
/**
 * 组装记录。`savedAt` 的取值是 R6-07 的核心：
 * 内容与已存在的记录相同时，**沿用**旧 `savedAt`，从而让编码结果逐字节相同。
 */
export function buildRecord(
  workspaceKey: string,
  plan: MarkPlan,
  txn: string | null,
  prev: MarksRead,                    // 刚刚读到的记录（步骤 0 已经读过，不额外 getItem）
): { record: PersistedMarksV1; encoded: string; digest: string } {
  const digest = digestOf(plan.marks, plan.carry, plan.presentationDegraded);
  const sameContent = prev.kind === 'present' && prev.commit?.digest === digest;
  const savedAt = sameContent && prev.savedAt ? prev.savedAt : nowIso();
  // txn 也复用：内容相同 + 同一事务 → 整份记录不变
  const commitTxn = sameContent && prev.commit ? prev.commit.txn : txn;
  const record = { version: MARKS_VERSION, workspaceKey, savedAt, marks: plan.marks,
                   carry: plan.carry, degraded: plan.presentationDegraded,
                   commit: { txn: commitTxn, digest } };
  return { record, encoded: JSON.stringify(record), digest };
}
```

三条推论：

1. **`digest` 相同 ⇒ 除 `savedAt`/`txn` 外全部相同**；再加上"复用 `savedAt`/`txn`"，就得到**逐字节相同**。因此 `needWrite`（`prev.raw === encoded`）在"内容未变"时必为 false，T57/T73 成立。
2. **`digest` 是内容判据，不是字节判据**：同一集合的不同到达顺序产出同一 `digest`（§4.2.1 排序后拼接），但 `raw` 会不同。**实现必须固定数组顺序**（`planMarkSet` 的输出顺序：dirty → 历史 → carry，且各段内部保持输入顺序），否则"内容未变"仍会触发重写——不丢数据，但 T57 的 ③ 会红。这条写在这里，是为了让"逐字节稳定"依赖**两个**条件，而不是只靠 `savedAt`。
3. **不得为了通过 T57 而跳过字节比较**：`needWrite` 仍然是 `prev.raw === encoded`，不是"我算出来 digest 一样就不写"。若存储里那份字节被人改过（多窗口、手工编辑），digest 相同但 raw 不同 → **必须重写**（R5-05 的原始要求，T62 守它）。

**`savedAt` 可以"不新"吗？** 可以，而且这正是它的语义：`savedAt` 记的是**这一版内容的产生时间**，不是"最后一次写入时间"。用户看到"这些提示是什么时候记下的"时，答案应当是"内容被记下的那一刻"。

### 4.3 容量：预算式收缩（R4-04 / R4-05）

**先纠正 R3 的一个事实错误**（F9）：`MAX_TABS = 24` 只用在持久化三处（`workspace-persistence.ts:238`、`:263`、`:385`），运行期 `state.tabs` **没有上限**（`OPEN_TAB` / `OPEN_VIEW_INSTANCE` 都不检查数量）。因此 R3 §4.3 的"脏标签 ≤ 24，所以 `MAX_MARKS = 120` 一定够"**不成立**：用户可以在多个组里开几十个脏标签。

R4 因此把容量拆成**三个独立上限 + 一个收缩循环**，而不是一个 `slice`：

| 量 | 值 | 谁受它约束 | 脏标签会不会被它裁掉 |
|---|---|---|---|
| `MAX_HINTS` | **96** | **只有历史提示**（hints ∪ unclaimed ∪ pending） | 不适用 |
| `MAX_MARKS` | **120** | 展示集合的**预算**：`marks.length ≤ max(MAX_MARKS, dirty.length)` | **不会** |
| `MAX_CARRY` | **48** | carry 段 | 不适用（脏标签是 eligible，不进 carry） |
| `MAX_MARK_ENTRIES` | **512** | 整份条数（marks + carry） | 不会（只有整份拒写） |
| `MAX_MARKS_LENGTH` | **896 × 1024 字符** | 整份序列化长度 | 不会（见 `fitToBudget` 的收缩顺序） |

**预算公式**（`planMarkSet` 的第一段）：

```
histBudget = min(MAX_HINTS, max(0, MAX_MARKS - dirty.length))
```

- 常态 `dirty ≤ 24` → `histBudget = 96`，总数 ≤ 120，与 R3 的结论一致（T42/T52 的数字因此仍然成立）；
- 极端 `dirty = 200` → `histBudget = 0`，`marks.length = 200 > MAX_MARKS`，这是**允许的**：`MAX_MARKS` 是"历史提示的预算"，不是"脏标签的天花板"。若实现里写成 `marks.slice(0, MAX_MARKS)`，被砍掉的正是脏标签——M37 攻击的正是这一行。

**`fitToBudget`（字节收缩，唯一允许收缩的地方）**：

```ts
/**
 * 按 `encoded.length` 收缩到 `MAX_MARKS_LENGTH` 以内。收缩顺序固定：
 * ① 历史提示从尾部（最旧、优先级最低）进 carry；
 * ② carry 从尾部（模式不匹配的最后进者）丢弃；
 * ③ 仍超限 → 拒写（`too-large`），**脏标签一条不动**。
 * 每收缩一条都要计入 notDisplayed / notRetained，绝不静默。
 */
export function fitToBudget(plan: MarkPlan, encodeLen: (p: MarkPlan) => number): MarkPlan;
```

为什么必须是循环而不是一次性推导：长度取决于每条 `path` / `projectId` 的真实字符数，只有序列化后才知道；用最坏值推导会把正常记录也砍到 120 条以下（正常记录只有 2–6KB，见下）。

**字节上限的重新推导**（与 R3 同一套算法，参数按 R4 更新）：

单条最坏情形（全部取合法上限）：

| 组成 | 上限 | JSON 转义最坏 | 计 |
|---|---|---|---|
| `path` | `MAX_PATH_LENGTH = 512`（`:38`） | 控制字符 → `\uXXXX`，系数 6 | 3,072 |
| `projectId` | `MAX_ID_LENGTH = 256`（`:39`） | 系数 6 | 1,536 |
| 结构 `{"projectId":null,"path":""}` + 逗号 | — | — | 30 |
| 单条最坏 | | | **≈ 4,638** |

常态最坏集合 = `MAX_MARKS`(120) + `MAX_CARRY`(48) = 168 条：

```
168 × 4,638 = 779,184   加顶层与 commit 开销 ≈ 779,600
779,600 ÷ 0.85 ≈ 917,176  →  取 896 × 1024 = 917,504
```

口径与 V1 一致：`encoded.length`（UTF-16 码元），依据 `workspace-persistence.ts:542`。

**先把 carry 的上界算清楚**（R5-04 的前提）。`carryPool` 不是"24 条模式不匹配 + 24 条溢出"，而是下面这些的来源去重并集：

| 来源 | 上界 | 什么时候会全进 carry |
|---|---|---|
| `dirtySplit.mismatch` | ≤ `MAX_TABS` 量级（运行期无上限，见 F9） | 模式与条目不符（几乎不发生） |
| `histSplit.mismatch` | 同 | 同上 |
| `carriedSplit.mismatch` | ≤ `MAX_CARRY` | 上一轮已经在 carry 里且仍不匹配 |
| `histOverflow` | **`historical` 去重后总量 − `histBudget`** | `dirty` 很大时 `histBudget = 0` → **全部历史都溢出** |

而 `historical` 的输入是 `toDisk.marks`(≤120) + `fromDisk.marks`(≤120) + hints(≤96) + unclaimed/pending(≤48)，去重后理论上限就是 `MAX_MARK_ENTRIES = 512`。**所以 `MAX_CARRY = 48` 装不下最坏输入，而且"把 48 调大"也不收敛**——`dirty` 无上限，`histBudget` 可以被压到 0，溢出规模恒等于历史总量。

**三个方案的裁定（R5 重裁）**：

| 方案 | 做法 | 配额 | 失败面 | 数据结局 | 裁定 |
|---|---|---|---|---|---|
| **A 扩大 carry** | `MAX_CARRY` → 512，字节上限 → 2.4M | 单条记录逼近一半配额，`setItem` 一失败就**全丢** | 单键单写 | 仍不收敛（`dirty` 无上限） | **否决**：把悬崖往后推，且把"局部丢"换成"整体丢"（与 R3-06 同一类错误） |
| **B 独立 overflow 记录** | 主记录 + `unsaved:overflow:<key>` | 两键两份，峰值翻倍 | consume/prune/migrate/delete/读侧合并**全部两处** | 溢出集合本身无界，第二键同样会被打穿 | **否决**：上界问题没解决，复杂度翻倍 |
| **C 保不下就整次拒写** | `notRetained > 0` 或字节超限 → `{ok:false, reason:'capacity'\|'too-large'}` | 只写"能全保住"的集合 | 单键单写 | **旧记录逐字节不变、内存集合不裁剪、指针不动、不发"已保存"** | **采纳** |

**C 的五条纪律**：

1. **脏标签永不收缩**：`planMarkSet` 先放脏标签，`fitToBudget` 的收缩集合里**没有**脏标签；若"只有脏标签"就已超 `MAX_MARKS_LENGTH` → `too-large` 拒写。
2. **历史提示不静默丢弃**：超出 `MAX_HINTS` 的进 carry；**carry 装不下就整次拒写**（`reason:'capacity'`），不再"写一部分 + NOTICE"。
3. **拒写必须可判定、可上报**：`notifyMarksCapacityOnce(key, counts)` 说清"本次未记录（容量不足）"以及三个数（`notDisplayed` / `notRetained` / 当前 `marks` 条数），**不得**说"已保存"，也**不得**把拒写说成"降级保留"。
4. **拒写时一律不动盘**：不 `setItem`、不写指针、不删旧记录、不裁剪 `hints`；下一轮（用户关掉一些文件 / 消费掉一些提示 / 项目集合变化）自然恢复。
5. **整份 > `MAX_MARK_ENTRIES`**（只可能来自 bug）→ `reason:'too-many'`，同样是"不动盘"。

**C 在用户关闭页面时的真实风险（必须写清）**：

- `pagehide` → `autosave.flush()` 会走同一条路径，因此**拒写时这一次 flush 也不写**；盘上留下的是**上一次成功写入**的记录（可能落后几十秒）。
- 丢的是"最近这一轮的提醒"，**不是正文**——正文从未持久化（P1，DR-04 文案已明说"未自动恢复（正文未持久化）"）。
- `beforeunload` 帮不上：`beforeunload-guard.ts:1-9` 的注释明写"只能提示、不能保证"，`:30-34` 只做 `preventDefault` + `returnValue`，**不写任何存储**。因此不能把"用户会看到离开确认"当成保底。
- 可接受的边界：只有"`dirty` 或历史规模同时挤爆 `MAX_HINTS` + `MAX_CARRY`"的极端会话才会触发；V1 快照里的 `hadUnsavedChanges`（≤ `MAX_TABS` = 24 条）仍在最近一次成功写入中，因此**最多 24 个标签的提醒**跨会话存活。
- 为什么仍然选 C：另一种选择（写进去一部分 + 诚实 NOTICE）会让"用户看到提示数变少"与"用户主动清掉"无法区分，而 R5 的底线是**不丢**优先于**尽量多存**。

**写入优化（R5-05 重写）**：不再使用任何内存 `lastEncoded` 缓存。判断"要不要 `setItem`"的唯一依据是**刚读到的那份原始字符串**：

```
needWrite = !(read.kind === 'present' && read.raw === encoded && read.commit?.digest === digest)
```

- 另一窗口把记录改成 E2 → 本次读到 E2 ≠ encoded → 写；
- 另一窗口删了记录 / 浏览器清了 localStorage → `absent` → 写；
- 读不出来（`getItem` 抛）→ 第 0 步已返回 `unavailable`，本轮零写入；
- `verify:false` 的普通写入也安全：能跳过 `setItem` 的前提是"刚刚读到的字符串与我打算写的一字不差"，**存在性由读动作本身证明**，不靠缓存。

代价是每次写入多一次 `getItem`——本来第 0 步（§4.4）就要读一次，所以是**零额外成本**。

### 4.4 写入契约（R4-01 / R4-02 / R4-04 / R5-02 / R5-04 / R5-05 / R6-01 / R6-06 / R6-07）

```ts
export interface MarksCommit { txn: string | null; digest: string }

export interface PointerMeta {
  mode: WorkspaceMode;
  /**
   * 当前存活的项目 id（≤ MAX_PROJECTS）。
   * ★ R5-06：**只作诊断与 NOTICE 措辞**，不参与认领判定（Shell 拿不到根身份，见 F12）。
   */
  projects: readonly string[];
}

export interface RecordWriteOptions {
  /** 迁移事务 id；普通自动保存传 null。写进记录的 `commit.txn`。 */
  txn?: string | null;
  /** 写后读回并校验 `commit.digest`。**迁移必须为 true**；普通写入可省。 */
  verify?: boolean;
}

export type MarksWriteReason =
  | 'unavailable' | 'unreadable' | 'quota' | 'too-many' | 'too-large'
  | 'capacity' | 'verify-failed'
  /** ★ R6-06：日志处于 journal-quarantined，而本记录带 commit.txn（可能是唯一副本）。 */
  | 'guarded';

/** 记录写入的结果：**不含指针**（R5-02）。 */
export type RecordWriteResult =
  | {
      ok: true;
      degraded: boolean;
      counts: MarkPlan['counts'];
      digest: string;
      /** 真正发生了 `setItem` 吗（依据"读到的原始字符串是否等于计划字符串"，R5-05）。 */
      wroteRecord: boolean;
      /** 记录被删除（`marks` 与 `carry` 皆空）时为 true。 */
      removed: boolean;
    }
  | { ok: false; reason: MarksWriteReason };
```

三个接口，**每个只做一件事**（I17）：

```ts
/**
 * 写入载荷：**从候选集合规划**的路径（`planMarkSet` / `planMarksMigration`）提供 `retention`；
 * **只会减少条目**的路径（consume / prune）不提供——它们不可能丢掉"本来该保住"的东西。
 */
export interface MarksPayload {
  marks: UnsavedMark[];
  carry: UnsavedMark[];
  /** 写进记录的 `degraded`：**仅表示展示降级**，不参与任何删除判定（R6-01）。 */
  degraded: boolean;
  retention?: MarkRetention;
  counts: MarkPlan['counts'];
}

/** A：只写记录。写入 → （可选）读回验证 digest → （两者皆空时）删除记录。**从不碰指针**。 */
export function writeMarksRecord(
  workspaceKey: string,
  payload: MarksPayload,
  options?: RecordWriteOptions,
): RecordWriteResult;

/**
 * B：只写指针。一次 `setItem` + 一次读回校验（`workspaceKey` **与** `digest` 都要相符）；
 * 失败返回 false，不动任何记录（R6-03）。
 */
export function writePointer(
  workspaceKey: string,
  digest: string,
  meta?: PointerMeta,
): boolean;

/** 清指针：只在"记录已空/已删且指针指向本 key"时调用；读回确认为 `absent`。 */
export function clearPointerIfOurs(workspaceKey: string): boolean;

/**
 * C：普通自动保存的组合流程。**先修指针，再写记录**（R6-03）：
 *   ① 读记录与指针，算 `pointerNeedsRepair`；
 *   ② 若待修复 → `writePointer(key, 现有 digest)`（记录已存在时）或 `clearPointerIfOurs`（记录已空时）；
 *   ③ A 写记录；
 *   ④ 记录非空且第 ② 步未成功 → `writePointer(key, 新 digest)`。
 * 迁移**不得**使用它（R5-02）。
 */
export function writeMarksForAutosave(
  workspaceKey: string,
  payload: MarksPayload,
  meta?: PointerMeta,
  options?: { journalQuarantined?: boolean },
): { record: RecordWriteResult; pointer: 'ok' | 'repaired' | 'failed' | 'untouched' };
```

**为什么必须拆开**（R5-02）：R4 的 `writeUnsavedMarks` 既写记录又写指针，于是迁移在"记录已写、指针失败"之后又调了一次 `writePointer` ——**同一轮里第二次写入**。后果有两个：一次 `setItem` 抖动被第二次尝试掩盖，"部分成功"这个状态在调用方根本观察不到；而且"这一轮到底试了几次指针"无法断言（T58 的前提）。

**责任矩阵**：

| 场景 | 记录（A） | 指针（B） | 谁负责"下一步" |
|---|---|---|---|
| 普通 autosave | 1 次 | **至多 2 次**：先修（若待修复），A 后再确认 1 次 | `writeMarksForAutosave` 返回 `{record, pointer}`，Provider 只决定 NOTICE |
| 迁移 / flush | 1 次 | **至多 1 次**，且**只在记录已验证之后** | `runMarksMigration` / `flushMigrationJournal` 显式串联 A → B → 删来源 |
| 删记录（两者皆空） | 1 次 `removeItem` + 读回 | `clearPointerIfOurs`（仅在指本 key 时） | A 内部完成 |
| prune / consume | 1 次 | 0～1 次 | 调用方 |

**"至多 2 次"为什么不算掩盖失败**（R5-02 的边界）：两次调用是**可区分、可分别断言**的——第 ① 次是"上一轮遗留的待修复"（判据完全来自存储里的 `pointer.digest`），第 ② 次是本轮新写入后的确认。T58 断言的"迁移每轮指针 ≤ 1 次"只约束迁移路径；普通路径的计数断言写在 T68：**同一轮内 `pointer` 的 `setItem` 次数 ≤ 2，且第一次只在"读到的指针 digest 与记录 digest 不符"时发生**。

**`writeMarksRecord` 的提交顺序**（不再有"步骤 7 写指针"）：

| # | 动作 | 失败返回 | 对旧记录 / 来源的影响 |
|---|---|---|---|
| 0 | `readUnsavedMarks(key)`：`unavailable` 或不可写 `invalid` → 立即返回 | `'unavailable'` / `'unreadable'` | **零写入**（T55 / I11） |
| 0b | **交付记录守卫**（R6-06）：`journalQuarantined === true` 且 `stored.commit?.txn != null` → 立即返回 | `'guarded'` | **零写入**：这条记录可能是某次迁移的唯一副本，日志已失真，无权覆盖 |
| 1 | `buildRecord(...)`：内容指纹 + **`savedAt`/`txn` 复用**（§4.2.3，R6-07） | — | — |
| 2 | `marks.length > MAX_MARK_ENTRIES` 或 `carry.length > MAX_CARRY` | `'too-many'` | 不截断、旧记录保留（防御） |
| 3 | `encoded.length > MAX_MARKS_LENGTH` | `'too-large'` | 不写半份（R5-04 的 C） |
| 4 | `payload.counts.notRetained > 0` **或** `payload.retention?.lost > 0` | `'capacity'` | **整次拒写**：旧记录逐字节不变、指针不动（R5-04 / R6-01）。`retention` 缺省（consume / prune）时本步跳过 |
| 5 | `needWrite`（`prev.raw === encoded`，§4.3）→ `setItem(recordKey, encoded)` | `'unavailable'` / `'quota'` | **不碰指针、不碰旧记录** |
| 6 | `verify === true` → 读回 `commit.digest === 本次 digest` | `'verify-failed'` | 记录可能已写但**无法确认**：调用方按"未验证"处理，**不删来源** |
| 7 | `marks` 与 `carry` 皆空 → `removeItem` + 读回 `absent`，再 `clearPointerIfOurs(key)` | `'unavailable'` | 见下方四情形表 |
| 8 | 返回 `{ok:true, …, digest, wroteRecord, removed}` | — | — |

**`needWrite` 的口径**（R5-05 + R6-07）：`prev.kind === 'present' && prev.raw === encoded && prev.commit?.digest === digest` → 跳过 `setItem`，`wroteRecord = false`。**没有内存缓存参与**。

R6-07 的补充：`encoded` 由 `buildRecord` 产出，而 `buildRecord` 在"内容指纹与已存在记录相同"时**复用 `savedAt` 与 `txn`**（§4.2.3）。两条合起来才让"内容未变 ⇒ `raw` 逐字节相同 ⇒ 不写"成立。若只做前者（比较 raw）而不做后者（复用 savedAt），`raw` 永远不相等，跳过分支永远不会发生——T73 就是为此写的。

**为什么先记录后指针**：指针只回答"去哪儿找"。指向不存在的记录 = 启动读到空（无害）；反过来有记录无指针 = "这次不提示"（不丢数据）。两害取其轻。

**指针必须写后读回**（R4-02）：`setItem` 不抛异常不等于写进去了（隐私模式、同名键被别处覆盖、多窗口竞争都会让"静默成功"变成"其实没写"）。读回校验是唯一能区分二者的手段，也是"来源删除"的前置条件之一（I13）。

**空集合的四种情形必须分开**（R10 + R4-04）：

| 情形 | 记录 | 指针 | 说明 |
|---|---|---|---|
| `marks` 非空 | 覆盖写 | 更新为当前 key（读回校验） | 常态 |
| `marks` 空、`carry` 非空 | **覆盖写**（`marks: []`） | **更新为当前 key** | ★ R4-04：carry 只存在于记录里，若此时删记录，模式切回就再也拿不回来；指针也必须写，否则重启后的日志认领找不到这条记录 |
| 两者皆空，**指针指向本工作区** | 删除 | **清除**（`clearPointerIfOurs`，读回确认 `absent`） | 真正的"本工作区没有标记了"；指向本 key 但记录已空 = 上一轮删除成功、清指针失败 → 本轮修复（T75） |
| 两者皆空，**指针指向别的工作区** | 删除 | **不动**（那是 B 的指针） | T32 / T75：**不得**因为"我这一轮写了空集合"就把全局指针抢过来 |

**删除旧键**（迁移用）：

```ts
export function deleteUnsavedMarks(workspaceKey: string): boolean;
// 判据是"读回验证"：removeItem 之后 getItem(key) === null 才算成功。
// 不看是否抛异常（某些实现 removeItem 静默失败）。
// 读到 unavailable 时直接返回 false —— "读不出来"不等于"已经删掉了"。
```

两个小工具（全文按这两个名字引用）：

```ts
/** 指针的诊断信息：模式 + 当前项目 id（截到 MAX_PROJECTS）。**不参与认领判定**。 */
export function pointerMetaOf(state: WorkspaceState): PointerMeta {
  return {
    mode: state.workspaceMode,
    projects: state.projects.slice(0, MAX_PROJECTS).map((p) => p.projectId),
  };
}

/** 模式分流的"项目是否仍存在"集合。 */
export function aliveOf(state: WorkspaceState): ReadonlySet<string> {
  return new Set(state.projects.map((p) => p.projectId));
}
```

### 4.5 校验、四态映射与禁止字段（R11 + R4-08）

校验失败**不再统一"视为空"**，而是映射到四态（§4.2.2 的表）。逐条：

| 检查 | 失败 → kind | reason | 可写 | 备注 |
|---|---|---|---|---|
| `getItem` 抛异常 | `unavailable` | — | 否 | **绝不降级为 `absent`**（T55 / M40） |
| 值为 `null` | `absent` | — | 是 | 真正没有 |
| JSON 不可解析 / 非对象 | `invalid` | `parse` | 是 | 内容不可用，允许重建 + 一次 NOTICE |
| `version !== 1` | `invalid` | `version` | **否** | 可能是更新版本写的 |
| `workspaceKey` 不通过 `isWorkspaceKey`，或**不等于请求键** | `invalid` | `identity` | **否** | 不是本 key 的记录，不归我们处置 |
| `savedAt` 非合法 ISO | `invalid` | `shape` | 是 | — |
| `marks` 非数组 或 长度 > `MAX_MARK_ENTRIES`；`carry` 非数组 或 长度 > `MAX_CARRY` | `invalid` | `shape` | 是 | **两个容量分别校验**（R4-04） |
| `commit` 缺失 / `digest` 不是 16 位十六进制 / `txn` 非 string\|null | `invalid` | `shape` | 是 | `commit` 在 v1 里是**必填** |
| 任一条目 `projectId` 不是 `null` 且非 `isProjectId`，或 `path` 不通过 `isSafeRelativePath` | `invalid` | `forbidden` | 是 | 白名单 |
| 递归键检查命中 `FORBIDDEN_KEYS` | `invalid` | `forbidden` | 是 | §4.5.2 |
| 反序列化后重新序列化长度 > `MAX_MARKS_LENGTH` | `invalid` | `too-large` | 是 | 防"读进来的记录比写得出去的还大" |
| **指针**：`workspaceKey` 不过 `isWorkspaceKey` / `digest` 不是 16 位十六进制 / `mode` 非法 | `invalid` | `shape` | 是 | ★ R6-03：`digest` 是 v1 指针的**必填**字段；缺它就等于退回 R5 的"无法判定是否待修复" |
| **指针** `version !== 1` | `invalid` | `version` | **否** | 同记录：可能是更新版本写的 |
| `degraded` 非 boolean | `invalid` | `shape` | 是 | — |

`invalid` 的 `writable` 只有两个例外为 `false`：`version` 与 `identity`。理由：这两个原因下"内容不可用"**不代表"内容无价值"**——前者可能是未来版本，后者属于别的 key。其余 `invalid` 都是**本通道自己能写出来的形状错误**，重建是安全的。

`raw` 的取值必须与 `kind` 一致：`present` → 原始字符串；`invalid` → **仍然返回原始字符串**（旁置/诊断要用）；`absent` / `unavailable` → `null`。**`raw` 不得为了"给个值"而做 trim / 重新序列化**，它就是 `getItem` 原样返回的东西。

#### 4.5.1 迁移日志的六态处置（R5-07 + R6-06 重写）

`readMoving()` 的四态要拆成**处置不同**的六种情形。这张表是唯一权威；§9.3.8 只是引用它。

| 状态 | 可写 | 可删（旁置） | 可重建 | 允许继续迁移 | 普通写入 | 唯一线索怎么保 |
|---|---|---|---|---|---|---|
| `absent` | 是 | — | — | **是** | 允许 | 无事务，正常新建 |
| `invalid/parse`（坏 JSON） | 是 | 是 | **是（读回验证）** | **重建成功后仍否**（见下） | **仅允许写 `commit.txn === null` 的记录** | 先把原文写到 `unsaved:moving:corrupt`（已存在则不覆盖）并**读回比对**，再重建空日志并**读回验证** |
| `invalid/shape`（结构不认识） | 是 | 是 | **是（读回验证）** | 同上 | 同上 | 同上 |
| `invalid/too-large`（> `MAX_MOVING_LENGTH`） | 是 | 是 | **是（读回验证）** | 同上 | 同上 | 同上；旁置失败即按 `unavailable` 处理 |
| `invalid/version`（未来版本） | **否** | **否** | **否** | **否** | **仅允许写 `commit.txn === null` 的记录** | 完全只读：不动日志、不做迁移 |
| `unavailable`（读失败） | **否** | **否** | **否** | **否** | **零写入**（连记录都读不可信） | 每一轮重试，恢复后自然继续 |

**R6-06 的核心修正：旁置成功 ≠ 事务不存在。** R5 的处置是"`parse` / `shape` / `too-large` → 旁置后重建空日志 → 照常继续"。这句话有一个隐藏假设：**损坏的日志里没有未完成的事务**。但损坏本身就是"我们不知道里面有什么"，而"来源已删、tombstone 未写"这条崩溃路径会让某条目标记录成为**唯一副本**——此时"继续"等于允许普通写入覆盖它。

因此 R6 把"重建成功"从"恢复无障碍"降级为**`journal-quarantined`**：

```ts
export type MovingRebuild =
  | { ok: true; quarantined: true }                        // 旁置 + 重建都已读回验证
  | { ok: false; stage: 'quarantine' | 'write' | 'verify'; reason: 'unavailable' | 'quota' };

/** 把读不懂的日志原文旁置到 `unsaved:moving:corrupt`（已存在则不覆盖），并**读回比对**。 */
export function quarantineMoving(raw: string): { ok: boolean; reason?: 'unavailable' | 'quota' };

/** 重建空日志：写入 + 读回（必须是 `present` 且 `entries.length === 0`）。 */
export function rebuildMovingFromScratch(): { ok: boolean; reason?: 'unavailable' | 'quota' | 'verify-failed' };
```

处置矩阵（**这是 R6-06 要求逐条回答的七问**）：

| # | 要求 | 答案 |
|---|---|---|
| 1 | 旁置是否成功 | 必须**读回比对**（`getItem(corruptKey) === raw`）；`setItem` 不抛不算成功（F14） |
| 2 | 空日志写入是否成功 | 同上，`setItem` 结果 + 后续读回 |
| 3 | 空日志是否读回验证 | 必须 `readMoving()` → `present` 且 `entries.length === 0`；否则视为重建失败 |
| 4 | 配额失败如何处理 | `quarantine` 或 `write` 任一失败 → `journalUnavailable = true`（`reason: 'journal-unreadable'`），**零写入**，下一轮重试 |
| 5 | 重建失败时是否允许普通 autosave | **不允许**（与 `unavailable` 同处置）。理由：连"日志里有没有未完成事务"都读不出来，任何记录写入都可能覆盖唯一副本 |
| 6 | 原日志中的未完成事务如何恢复 | **读不懂就恢复不了**。因此不假装恢复：进入 `journal-quarantined`，把矛盾留给人工（`moving:corrupt` 里有原文）；数据仍在来源键与目标键里，**不删任何东西** |
| 7 | 不得因重建出空日志就假定事务不存在 | 落实为：`journal-quarantined` 期间**迁移停摆**，且带 `commit.txn !== null` 的记录**禁止覆盖**（R6-06 的守卫，§4.4 步骤 0b） |

**"只允许写 `commit.txn === null` 的记录"是怎么来的**：一条记录若不是迁移产物（`commit.txn === null`），它就不可能是"某次迁移的唯一副本"，覆盖它不会毁掉任何跨键的提交证据。反之，`commit.txn !== null` 的记录是迁移写进去的，而日志已经失真 → 无法判断来源是否已删 → **它就是潜在的唯一副本**。这条判据只用记录里已有的字段，不新增状态，也不需要知道日志里原本有什么。

**`quarantined` 与 `unavailable` / `version` 的区别**：前者"读不懂但已经安全地保存了原文，且我们知道不该信它"；后两者"连读都读不了/无权解释"。三者的写入禁令相同（迁移停摆 + 交付记录禁写），区别只在 NOTICE 措辞与是否重试旁置（`quarantined` 不再重复旁置，`unavailable` 每轮重试读）。

**旁置键只写一次**：`unsaved:moving:corrupt` 已存在时不再覆盖（保留最早的那份损坏样本），后续损坏只记一次 NOTICE，不追加。

#### 4.5.2 禁止字段必须递归检查"属性名"

```ts
const FORBIDDEN_KEYS = new Set([
  'buffer', 'content', 'text', 'body',
  'docId', 'sessionId', 'viewInstanceId', 'viewId', 'hostViewId',
  'baseVersion', 'revision',
]);

export function hasForbiddenKey(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(hasForbiddenKey);
  if (value && typeof value === 'object') {
    return Object.entries(value).some(
      ([k, v]) => FORBIDDEN_KEYS.has(k) || hasForbiddenKey(v),
    );
  }
  return false;   // 普通字符串值一律不看
}
```

原因：`JSON.stringify(record).includes('buffer')` 对 `{"path":"buffer.md"}` 会误报——而 `buffer.md` / `content.md` 是完全合法的文件名（T33）。断言只能落在**键**上，且要覆盖嵌套对象（`commit` 就是新增的嵌套对象，必须一并检查）。

### 4.6 D07 要求核对

| 要求 | 落实 |
|---|---|
| 独立键名 / 独立版本号 | §4.1（record / last / moving 三键，`MARKS_VERSION = 1`） |
| workspaceKey 身份校验 | §4.5（不等于请求键 → `invalid/identity`，**不可写**） |
| projectId / path 白名单 | §4.5（含 `carry` 同形状同校验） |
| 整份 fail-closed | §4.5 全部行 + I11 |
| 超配额 / 不可用降级 | §4.4 返回值 + §11 |
| 不含 buffer 等字段 | §4.5.2 递归键检查（覆盖 `commit`） |
| 不改 V1 结构 / 不覆盖旧快照 | V1 白名单 8 字段不变；标记写在自己键上 |
| 容量不矛盾 | §4.3 预算式收缩 + 拒写兜底 + `MAX_HINTS` 真正执行 |
| **提交可验证**（R4-01） | §4.2.1 `commit.digest` + §4.4 步骤 5 |
| **指针可验证**（R4-02 / R6-03） | §4.4 责任矩阵（指针只由 `writePointer` 写，写后读回 `digest`）+ `pointerNeedsRepair` |
| **carry 独立容量**（R4-04） | §4.1 `MAX_CARRY`、§4.4 四情形表、§4.5 分别校验 |
| **读取四态**（R4-08） | §4.2.2 + §4.5 映射表 |
| **"相同"以真实字节为准**（R5-05 / R6-07） | §4.2.2 `raw` + §4.2.3 `savedAt` 复用 + §4.3 的 `needWrite` 判定；无内存缓存 |
| **容量只有"全保住 / 拒写"**（R5-04） | §4.3 方案 C + §4.4 步骤 4 |
| **一个接口只做一件事**（R5-02） | §4.4 三个接口 + 责任矩阵 |
| **迁移日志六态处置**（R5-07） | §4.5.1 |
| **旁置后禁写交付记录**（R6-06） | §4.4 步骤 0b `'guarded'` + §9.3.6 |

---

## 5. 启动时序（D01 · R3-07）

### 5.1 三个分支

| 分支 | 条件 | 行为 |
|---|---|---|
| **A 有 V1 且 key 匹配** | `readLast()` 非空 且 `connected.workspaceKey === snapshot.workspaceKey` | 既有恢复；marks 先 `adopt` 进 hints、`carry` 进 `adoptedCarry`（I7 + R4-04），再合并进快照（§7.2） |
| **B 有 V1 但 key 不匹配** | 同上但不等 | 既有 `ui-only / workspace-mismatch`（原句不变）；**追加**读取当前 key 的 marks、**`adoptMarkHints` 进内存**并提示；不合并进旧 V1、不 prune、不 applyUi 文件标签、不开文件；**旧 V1 的 unclaimed 隔离**（R4-06） |
| **C 无 V1** | `readLast()` 为空 | 先按**迁移日志的链**认领（`resolveChain` 逐跳验证，§5.5.3）；指针**只用于"要不要提示"与自检**（`workspaceKey` 精确相等才提示），不参与认领；**不切模式** |

三分支**都必须**走 `adopt`（I7），否则下一次自动保存会用"空集合"覆盖掉记录——这正是 R3-07 的洞。三分支**都不得**把 `unclaimed` 无条件并入：它属于某一把具体 key（I15、§7.1）。

### 5.2 启动时序

```mermaid
sequenceDiagram
  participant B as boot effect
  participant S as WorkspaceStore
  participant M as marks store
  participant R as restorer
  participant H as Host
  participant U as UI

  B->>S: readLast()
  alt 有记录
    B->>R: restore()
    R->>H: connectLive()
    R->>R: matched = key === snapshot.workspaceKey
    alt 匹配
      R->>M: readUnsavedMarks(key)（四态）
      R->>R: adoptMarkHints(key, marks) + adoptCarry(carry)
      R->>R: mergeUnsavedMarks（marks，含溢出通道）
      R->>U: NOTICE（既有文案）
    else 不匹配
      R->>M: readUnsavedMarks(connectedKey)（四态）
      R->>R: adoptMarkHints + adoptCarry（只接当前 key 的）
      R->>R: finalizeUnclaimed('isolated')
      R->>U: ui-only 原句 + 追加「另有 N 个文件未保存」
      Note over R,M: 不合并、不 prune、不开文件、旧 V1 的 unclaimed 不进任何键
    end
  else 无记录
    B->>M: readMoving()（四态 / 六态，见 §4.5.1）
    alt 日志里有 from === 当前 key 的条目（含 tombstone）
      B->>M: readUnsavedMarks(entry.to)（只认 present）
      B->>R: adoptMarkHints + adoptCarry
      Note over B,M: 未完成条目沿用原 txn；tombstone 生成新 txn<br/>登记 kind='seed' 事务；不删来源
    else 无日志线索
      B->>M: readPointer()（四态）
      alt 无指针
        B->>U: 保持 Demo（不探测 Host、不认领）
      else 有指针
        B->>H: workspaceIdentity()（只读一次）
        alt 失败 或 key 与指针不相等
          B->>U: 什么都不做（不提示、不删除、**不认领**）
        else key 相等
          B->>M: readUnsavedMarks(key)（四态）
          B->>R: adoptMarkHints + adoptCarry
          B->>U: NOTICE「N 个文件曾有未保存修改（正文未持久化）」
        end
      end
    end
  end
```

### 5.3 分支 B 的 notice 与后续生命周期（R3-07）

`workspace-mismatch` 的原句是：

> 当前工作区与上次记录不一致（根或项目组合已变化）：仅恢复界面布局，未恢复文件标签

规则：**原句一字不改**，在其后追加独立子句（仅当 marks 非空）：

> …；**当前工作区另有 N 个文件存在未保存修改（正文未持久化，未自动恢复）**

- `report.status / reason / tabsRequested / tabsRestored / skipped / draftsPending` **全部不变**；
- 不改 `buildNotice` 的既有分支，只在 Provider 侧拼装这一句；
- 不把新工作区的 marks 合并进旧 V1（否则用别的工作区的提示污染旧记录）；
- 不 prune（当前工作区的树可能还没加载完，且此刻不该动旧工作区的数据）。

**R3-07 的关键补充：这批 marks 必须进入内存持有**。

```ts
// 分支 B（在 early-return 之前）
const marks = readUnsavedMarks(connected.workspaceKey);      // 四态
if (marks.kind === 'present') {
  restorer.adoptMarkHints(connected.workspaceKey, marks.marks);  // ★ R3-07：只 marks
  restorer.adoptCarry(marks.carry);                              // ★ R4-04：carry 也要持有
}
```

否则 `hints` 为空 → 下一次 `writeMarksIfAllowed` 计算的集合为空 → `writeMarksRecord(key, {marks: [], carry: [], degraded: false, …})` 走"两者皆空"分支 → **记录被删、指针被清**。这就是"展示过、然后消失"的完整成因（T43 专门守它）。

`adoptMarkHints` 的语义：把 marks **并入** `hints`（按 identity 去重、按 `MAX_HINTS` 封顶）；幂等；不改变 `pending`；不产生消费。
`adoptCarry` 的语义：把 carry **并入 `adoptedCarry`**（按 identity 去重、按 `MAX_CARRY` 封顶）；幂等；**不进入 `hints`、不计 `draftsPending`、不产生提示**——它只是"下次写入要原样带回去"的暂存。

**R4-06：分支 B 必须隔离旧 V1 的 unclaimed**。`workspace-mismatch` 在 `:792-804` 提前 return，此时 `unclaimed` 仍然是旧快照（key A）的全部标签。规则：

| 情形 | `batch.workspaceKey` 与当前 key | 能否进入当前记录 | 终结动作 |
|---|---|---|---|
| 同 key 的中断恢复 | 相等 | 可以（仅 `hadUnsavedChanges === true`） | `restoreTabs` 返回后 `finalize('consumed')` |
| 合法身份迁移 A→B | 等于迁移的 `from` | 不直接进入；作为**迁移来源**进入（§9.2 ⑥） | `finalize('handover')` |
| `workspace-mismatch` | 不等，且不是迁移的 `from` | **不可以** | `finalize('isolated')` |
| `host-unavailable` / key 未知（`null`） | 未知 | **不可以** | `finalize('isolated')` |

`finalize` 之后 `unclaimedBatch()` 必须返回空——否则 `collectMarkSources` 会在下一次 autosave 里把它重新捞回来（T53 的第二个断言就是"再过一次 autosave 仍然没有"）。

### 5.4 分支 C 的约束（同 R1）

1. 不切模式、不 `loadWorkspace`、不 `applyUi`、不 `HYDRATE`、不开文件。
2. 身份不匹配**不删**任何标记（可能只是 Host 没起，或先后用过两个工作区）。
3. `workspaceIdentity()` 是**只读**健康检查（`client-api.ts:756`，返回 `{workspaceMode, workspaceKey}`，形状见 `:562-566`），只调一次。
4. 与 StrictMode 共存：沿用 `bootStarted` ref（`DocumentActionsContext.tsx:1126-1127`）。

### 5.5 seed 的"认领"（R5-06 起：只认自己记录过的事实 · R6 补交付证据与链）

根降级在本进程内永久（F5'），因此**回迁只可能发生在重启后**。重启后 `state.workspaceKey` 会回到**原来的 key**，而标记还留在 `unsaved:<…-unavailable>` 那把键上——它不会被凭空找到（`StorageLike` 没有枚举接口，`workspace-persistence.ts:84-88`）。

R3 的做法是"看 `unsaved:last` 指向谁就认领谁"（越界，T53）；R4 加了一层 `pointerMatches`（mode + projects 子集）——**仍然是在猜**；R5 把认领交给日志，但判据只用了"目标记录在不在"（等于把 `exists` 换个写法搬回来），且只走一跳。R6 摊开证据链：**每一跳都要有我们亲手留下的痕迹**。

#### 5.5.1 Shell 到底能看见哪些身份信息（F12）

| 信息 | Shell 能不能拿到 | 证据 |
|---|---|---|
| `projectId` | 能 | `ProjectSummary.projectId`（`client-api.ts:124`） |
| 项目名 `name` | 能，但**不得用于推断身份**（可重名、可改） | `client-api.ts:125` |
| 项目状态 `status: 'READY' \| 'UNAVAILABLE'` | 能（只说明可用性，不说明"是不是同一个根"） | `client-api.ts:126` |
| `canonicalRoot` | **不能** | `ProjectSummary` 无此字段 |
| `rootToken` | **不能** | 同上 |
| `workspaceKey` | 能，但只是一个不透明 sha256（`isWorkspaceKey` 只校验形状） | `client-api.ts:127-128`、`workspace-persistence.ts:126-129` |
| 模式 `WorkspaceMode` | 能 | `client-api.ts:24`、`:555-566` |

**结论（必须如实写在设计里）**：Shell **无法**判断"同一个 `projectId` 是否指向同一个根"。`workspaceKey` 是 Host 把 `projectId + canonicalRoot + rootToken` 摘要后的结果，Shell 只能比较"两个 key 是否相等"，不能反推"为什么不相等"。

因此：

- **`projects` 子集判据不成立**：A+B → B 的合法移除会让旧 `projects`（`[a,b]`）不是新集合（`{b}`）的子集 → 该认的认不到；反过来，同 id 不同根（`rootToken` 变了）会让子集成立 → 不该认的认到了（T64 的正是这一条）。
- **`status` 不是身份**：`UNAVAILABLE` 只代表"现在读不到"，不代表"不是同一个根"，也不代表"是"。
- **`mode` 只在极端情形有用**（Legacy ↔ Multi），但模式相同的两个工作区仍然可能完全不同根。

#### 5.5.2 认领只剩一个合法通道：迁移日志（R6-02 / R6-04 重写）

R5 的 `seedSources` 有两个致命简化，R6 逐个拆掉：

1. **把"目标记录存在"当成"我的数据到了"**（R6-02）。`other.kind !== 'present' → continue` 与 R4-01 已经否掉的 `target.exists` 是同一个错误：A→B 还没写目标时，B 里本来就有 B1，`present` 恒真。
2. **把"读不出来"当成"没有"**（R6-04）。`const base = own.kind === 'present' ? … : { marks: [], carry: [] }` 让 `unavailable` / `version` / `identity` 三种 fail-closed 状态全都变成了"空记录"，随后 `claims` 照常产生、后续写入照常覆盖——这直接违反 R5 自己写的 I11。

**认领的两条证据，缺一不可**：

```ts
/**
 * 交付证据（I23，R6-02）：目标记录里是不是**这一条事务**写进去的内容。
 *  · `commit.txn === entry.txn`                       → 是本次事务写的（最强）
 *  · `commit.digest === entry.digest && txn === null` → 内容相符且是普通写入留下的
 * 其余一律"未验证"：包括 `entry.digest === null`（还没算过指纹）、`txn` 是别的事务。
 */
export function verifyDelivery(entry: MovingEntry, target: MarksRead): boolean {
  if (target.kind !== 'present') return false;                 // 不是 present 就没有证据
  if (entry.digest === null) return false;                     // 还没写过的条目无从验证
  if (target.commit?.txn !== null && target.commit?.txn !== undefined) {
    return target.commit.txn === entry.txn;                    // 有事务身份：必须相等
  }
  return target.commit?.digest === entry.digest;               // 普通写入留下的：比内容
}
```

**预检（R6-04）：所有读取都发生在任何副作用之前**。`seedSources` 本身只读不写；`runMarksMigration` 的第一个副作用是写日志，因此"读不出来就中止"必须发生在它之前。

```ts
export type SeedFailure =
  | 'own-unreadable'        // 自己的记录 unavailable
  | 'own-locked'            // 自己的记录 invalid/version|identity（不可写）
  | 'journal-unavailable'   // 日志 unavailable 或 version 不认识
  | 'source-unreadable';    // 链上某一跳的记录 unavailable / 不可写 invalid

export type SeedResult =
  | {
      ok: true;
      marks: UnsavedMark[];
      carry: UnsavedMark[];
      claims: { from: string; txn: string }[];
      /** 自己的记录可写但内容损坏（parse/shape）：写入即重建，须报一次 NOTICE。 */
      rebuildOwn: boolean;
      /** 日志被旁置/重建过：本次不认领，且交付记录禁止覆盖（R6-06）。 */
      journalQuarantined: boolean;
    }
  | { ok: false; reason: SeedFailure };

export function seedSources(next: string, state: WorkspaceState): SeedResult {
  /* ── ① 预检：自己的记录 ────────────────────────────────────────── */
  const own = readUnsavedMarks(next);
  if (own.kind === 'unavailable') return { ok: false, reason: 'own-unreadable' };
  if (own.kind === 'invalid' && !own.writable) return { ok: false, reason: 'own-locked' };
  // parse / shape / forbidden / too-large：可写，写入即重建；**有明确处理流程**（NOTICE + 覆盖），
  // 不是"当作空集合继续认领"——认领与否由下面的证据决定，与自身损坏无关。
  const rebuildOwn = own.kind === 'invalid';
  const base = own.kind === 'present'
    ? { marks: [...own.marks], carry: [...own.carry] }
    : { marks: [], carry: [] };

  /* ── ② 预检：迁移日志 ──────────────────────────────────────────── */
  const moving = readMoving();
  if (moving.kind === 'unavailable') return { ok: false, reason: 'journal-unavailable' };
  if (moving.kind === 'invalid') {
    if (moving.reason === 'version') return { ok: false, reason: 'journal-unavailable' };
    const rebuilt = quarantineAndRebuild(moving.raw);            // 旁置 + 重建，均读回验证（R6-06）
    if (!rebuilt.ok) return { ok: false, reason: 'journal-unavailable' };
    return { ok: true, marks: dedupe(base.marks), carry: dedupe(base.carry),
             claims: [], rebuildOwn, journalQuarantined: true };
  }
  if (moving.kind === 'absent') {
    return { ok: true, marks: dedupe(base.marks), carry: dedupe(base.carry),
             claims: [], rebuildOwn, journalQuarantined: false };
  }

  /* ── ③ 沿链解析（R6-05）：逐跳验证，绝不跨过没有证据的一段 ───────── */
  const chain = resolveChain(next, moving.entries);
  if (!chain.ok) {
    if (chain.reason === 'source-unreadable') return { ok: false, reason: 'source-unreadable' };
    return { ok: true, marks: dedupe(base.marks), carry: dedupe(base.carry),
             claims: [], rebuildOwn, journalQuarantined: false };   // no-edge / broken / cycle / ambiguous / too-long
  }

  /* ── ④ 认领终端记录：只做内存合并，一个字节都不写 ────────────────── */
  const terminal = readUnsavedMarks(chain.terminalKey);
  if (terminal.kind === 'unavailable') return { ok: false, reason: 'source-unreadable' };
  if (terminal.kind !== 'present') {
    // 终端记录不存在：链走到头但数据已不在（用户清过 / 被更晚的事务搬走）。
    // 不报错、不认领：这是"没有可认领的数据"，与"读不出来"必须区别对待。
    return { ok: true, marks: dedupe(base.marks), carry: dedupe(base.carry),
             claims: [], rebuildOwn, journalQuarantined: false };
  }

  const alive = aliveOf(state);
  const split = partitionMarks(dedupe([...terminal.marks, ...terminal.carry]), state.workspaceMode, alive);
  base.marks.push(...split.eligible);
  base.carry.push(...split.mismatch);
  // split.drop（项目已移除 / 路径非法）不认领：终端键还在，等它自己的身份回来再处理。

  return {
    ok: true,
    marks: dedupe(base.marks),
    carry: dedupe(base.carry),
    claims: [{ from: chain.terminalKey, txn: newTxn() }],   // 一条链 = 一条 seed 事务
    rebuildOwn,
    journalQuarantined: false,
  };
}
```

**五条规则（R6 版）**：

1. **认领不等于删除**。来源 key 一个字节都不动，只登记/复用一条 `kind:'seed'` 的日志条目（`phase:'planned'`）。真正删除发生在目标记录**按指纹验证 + 指针读回**之后（§9.3）。
2. **不可读即中止**（R6-04）：`own-unreadable` / `own-locked` / `journal-unavailable` / `source-unreadable` 四种失败**都发生在任何写入之前**，调用方不得继续认领，也不得改指针。
3. **`parse`/`shape` 走损坏流程，不走 fail-closed**：自己的记录损坏但可写 → `rebuildOwn = true`，本轮写入即重建（一次 NOTICE）；日志损坏 → 旁置+重建后 `journalQuarantined = true`，**本次不认领**（链已丢失）且交付记录禁止覆盖。
4. **carry 必须跟着走**：`adoptCarry` 把来源的 carry 放进内存暂存，由第一次成功写入写进目标记录的 `carry` 段（R4-04 / T49）。
5. **不认领也要保底**：`claims` 为空时目标仍只写自己的 `base`；来源留在原键上，等它自己的身份回来时再认领（§9.6 场景表）。

**指针去哪了**：`unsaved:last` 仍会写、仍然用于"启动分支 C 要不要提示"（§5.1），但**不参与认领**。`mode` / `projects` 保留为诊断字段，`digest` 用于修复判定（§4.2）——判定逻辑里**没有任何一行**把指针当身份证据。

#### 5.5.3 链解析：逐跳验证、环、多后继、断链（R6-05）

R5 只支持一跳：`entry.from === next` 直接对应一个 `to`。真实序列可以是 **A → B（根降级）→ C（换根）→ D（再降级）**，此时用户重新打开 A，A 的日志里只有 `A → B`，而 B 的记录早就被 `B → C` 搬走并删除 → 读到 `absent` → 放弃认领。**数据没丢，但用户看不到提示**，而且 R5 的 §14 只把它写成"tombstone 被淘汰"，低估了问题：这里是**每条链都断在第一跳**。

```ts
export type ChainResult =
  | { ok: true; terminalKey: string; hops: MovingEntry[] }
  | { ok: false; reason: 'no-edge' | 'broken' | 'cycle' | 'ambiguous' | 'too-long' | 'source-unreadable' };

export function resolveChain(startKey: string, entries: readonly MovingEntry[]): ChainResult {
  const hops: MovingEntry[] = [];
  const seen = new Set<string>([startKey]);
  let at = startKey;

  for (let depth = 0; depth < MAX_CHAIN; depth += 1) {
    const out = entries.filter((e) => e.from === at && e.phase !== 'superseded' && e.to !== at);
    if (out.length === 0) {
      // 没有出边 → 到端点。但要区分"端点就是起点"（无链）与"走到了别处"。
      return hops.length === 0 ? { ok: false, reason: 'no-edge' }
                               : { ok: true, terminalKey: at, hops };
    }
    if (new Set(out.map((e) => e.to)).size > 1) return { ok: false, reason: 'ambiguous' };

    const e = out[0];
    const hop = verifyHop(e);
    if (hop === 'unreadable') return { ok: false, reason: 'source-unreadable' };
    if (hop === 'unverified') {
      // 这一跳没有证据：**停在它之前**（hops 里的前缀仍然有效）
      return hops.length === 0 ? { ok: false, reason: 'broken' }
                               : { ok: true, terminalKey: at, hops };
    }
    if (seen.has(e.to)) return { ok: false, reason: 'cycle' };
    seen.add(e.to);
    hops.push(e);
    at = e.to;
  }
  return { ok: false, reason: 'too-long' };
}

/** 单跳验证（I27）。返回 'verified' | 'unverified' | 'unreadable'。 */
function verifyHop(e: MovingEntry): 'verified' | 'unverified' | 'unreadable' {
  if (e.phase === 'done') {
    /* done 的语义是"交付已验证 + 指针已确认 + 来源已删"，因此证据是**来源已不在**。 */
    const from = readUnsavedMarks(e.from);
    if (from.kind === 'unavailable') return 'unreadable';
    return from.kind === 'absent' ? 'verified' : 'unverified';
  }
  const target = readUnsavedMarks(e.to);
  if (target.kind === 'unavailable') return 'unreadable';
  return verifyDelivery(e, target) ? 'verified' : 'unverified';
}
```

**七种情形的处置**（R6-05 要求逐条回答）：

| # | 情形 | 处置 | 理由 |
|---|---|---|---|
| 1 | 如何追踪多跳关系 | 日志是**有向边集合**；从当前 key 出发沿着 `from → to` 走 | 每条边都是"我们亲手搬过"的事实，不是推断 |
| 2 | 如何找到当前有效的终端记录 | 走到"没有出边"的节点，读它的记录；`absent` 则无可认领 | 终端记录是该数据当前所在的唯一位置 |
| 3 | 如何验证每一段 | `done` → 来源必须 `absent`；其余 → I23 交付证据 | 两种阶段的证据不同（§4.2 的 phase 表） |
| 4 | 如何避免重复认领 | 一条链只产生**一条** `seed` 事务（`from = terminal`）；`upsertMovingEntry` 按 `(from,to)` 去重 | 重复 seed 不堆条目，也不重复搬 |
| 5 | 如何检测环路 | `seen` 集合；`e.to` 已访问即 `cycle` | 环只可能来自外部篡改或 bug，遇到即停 |
| 6 | 如何处理多个后继 | 同一 `from` 有 ≥2 个不同 `to` → `ambiguous` → **不认领** | 无法判断哪条是当前真值；认错就是污染（宁可少提示） |
| 7 | `MAX_DONE = 2` 是否够 | **不够**，已提到 12（§4.1）；`MAX_CHAIN = 12` 与它一致 | 2 跳在第 3 次身份变化后必然丢失最早一跳 |
| 8 | 历史被淘汰后如何降级 | 链在断点处停止：只认领**已验证前缀**的端点；前缀为空则什么都不认领，来源不删、不提示 | 不宣称没有证据的迁移链仍能恢复 |

**"停在已验证前缀"是什么意思**：`A → B`（done，A 已删）→ `B → C`（planned，交付未验证）。链在第二跳断开，`hops = [A→B]`，`at = B`。此时**认领 B 的记录**——那是我们能证明的最后位置，而 C 里可能是别人的数据。这正是 T70 断言"不得引入 C 的无关记录"的含义。

**为什么 `done` 的证据是"来源已不存在"而不是"目标内容相符"**：`done` 是"交付 + 指针 + 删来源"三步都做完之后写的；此后目标记录可能被消费、被正常 autosave 改写（内容早已不是当时那一份）。用内容相符去验证 `done`，等于要求"用户从没打开过这个文件"，与消费语义直接冲突。而"来源已不存在"是 `done` 的前提动作留下的**不可伪造痕迹**。

#### 5.5.4 两个具体场景怎么走（R5-06 的 T63 / T64，R6 补 T67 / T70）

| 场景 | 日志里有什么 | 结果 | 依据 |
|---|---|---|---|
| **T63**：A+B 移除 A，**日志不存在**，`unsaved:A+B` 仍在，指针指向 B | 什么都没有 | **不认领**：A+B 只读自己的记录；B 的记录原样留着；不提示、不删除 | 没有"我们自己记录过的事实"能证明 A+B 与 B 的关系 |
| **T64**：同一 `projectId`，`rootToken` 变了（key 从 K → K''） | 只有 `K → K'`（unavailable）或什么都没有 | **不认领**：`entry.from === K` ≠ `K''` | 同上；T64 是 M47 的靶子 |
| **T67**：A→B 事务在 `planned`（目标未写），B 本来就有 B1；重启回到 A | `A → B`，`digest = d1`，`phase = planned` | **不认领**：`verifyDelivery` 失败（B 的 `commit.txn` 不是本事务、`digest ≠ d1`）→ `claims = []`；A 的提示里**不出现 B1** | R6-02：`present` 不是证据 |
| **T70**：A→B→C 全部 `done`，回到 A | `A → B`、`B → C` 两条 tombstone | **认领 C**：链解析到 C，读 C 的记录；**不引入 D**（不在链上） | R6-05：一条链一条事务 |
| 根恢复（合法回迁） | `K → K'`（tombstone 或未完成） | **认领**：`from === K` → 沿链 → 合并 | §5.5.2 主路径 |
| A+B → B（合法移除） | `A+B → B` | 回到 A+B 时**认领** B → 按当前 `alive` 分流 | 数据本来就从这里搬出去的 |

**T67 的答案要点**：`phase: planned` 只是"我们打算搬"，不是"已经搬了"。认领必须能回答"B 里的这一条，是不是我从 A 搬过去的"——`commit.txn` / `digest` 是唯一能回答它的字段。

### 5.6 D01 要求核对

| 要求 | 落实 |
|---|---|
| 不破坏 `LAST_KEY` | 只在独立键上读写 |
| Demo 不无条件连 Host | 仅分支 C 且指针存在时探测一次 |
| 处理"标记存在但无 V1 记录" | 分支 C |
| 验证 Host 身份匹配 | 精确比对（C）与 `matched`（A/B） |
| 不把标记恢复当布局恢复 | §5.4 第 1 条 + 分支 B 不合并 |
| V1 存在但 key 不匹配 | 分支 B |
| 三分支都必须 adopt（R3-07） | §5.1 末段 + §5.3（marks → hints，carry → `adoptedCarry`） |
| 重启后回迁（R3-05） | §5.5 日志认领（含 tombstone） |
| **认领不得越界**（R4-06 / R5-06） | §5.5.2 只认日志；指针降级为诊断；§5.5.3 场景表 |
| **身份能力边界如实说明**（R5-06） | §5.5.1 表 + F12（`ProjectSummary` 无根身份） |
| **carry 随认领一起走**（R4-04） | §5.5 规则 2 + `adoptCarry` |
| **unclaimed 按 key 隔离**（R4-06） | §5.3 四情形表 + `finalize` |
| **认领必须有交付证据**（R6-02） | §5.5.2 `verifyDelivery` + §4.2 的 phase 表 |
| **不可读即中止，不猜**（R6-04） | §5.5.2 四种 `SeedFailure`（全部发生在写入之前） |
| **支持多跳链**（R6-05） | §5.5.3 `resolveChain` + `MAX_CHAIN` |
| **指针可自检**（R6-03） | §4.2 `pointer.digest` + `pointerNeedsRepair` |

---

## 6. 写入时序（D06 · R3-04）

### 6.1 唯一插入点（不改）

```ts
// workspace-persistence.ts:707-713（改后）
const write = (): WriteOutcome => {
  if (options.gate && !options.gate.allowsWrite()) return 'held';
  options.marks?.();                    // ← 标记：受 gate，不受布局许可
  const snapshot = options.snapshot();
  if (!snapshot) return 'skipped';
  return options.store.write(snapshot);
};
```

`AutosaveOptions` 新增 `marks?: () => void`（不返回 `WriteOutcome`：标记失败不得改写布局写入结果）。

### 6.2 `writeMarksIfAllowed`

```ts
export function writeMarksIfAllowed(state: WorkspaceState, port: MarkHintPort): void {
  if (state.mode !== 'live') return;                    // ① Demo：不清 Live 标记
  if (!isWorkspaceKey(state.workspaceKey)) return;      // ② 待同步：不写假键

  const flush = flushMigrationJournal(state.workspaceKey, { state, port });  // ③ 先补完迁移
  /*
   * ★ R5-03：不再用 `owner === key` 近似。只要有一条与当前 key 相关的未收尾事务，
   *   本 key 的记录就承担着"唯一副本"或"提交证据"的角色，本轮**一律不写**：
   *   - 本 key 是 from：写它会改掉尚未搬到目标的唯一副本；
   *   - 本 key 是 to（未验证 / 指针待修 / 来源待删 / 日志待清）：
   *     写它会改掉 `commit.digest`，让"目标含本次迁移"再也无法证明。
   *   内存 hints 保留，下一次 autosave 再来（此时 flush 通常已完成）。
   */
  if (flush.blocks.length > 0) {
    notifyMarksDeferredOnce(state.workspaceKey, flush.blocks);
    return;
  }
  /*
   * ★ R6-06：日志被旁置/重建过（`journalQuarantined`）或根本读不出来时，**不整体停写**，
   *   而是把禁令精确到"可能是唯一副本的那条记录"——由 `writeMarksRecord` 的步骤 0b
   *   按 `stored.commit.txn !== null` 判定（返回 `'guarded'`）。
   *   整体停写会让标记通道在日志损坏后永久瘫痪，而 99% 的记录（txn === null）
   *   根本不是迁移产物，覆盖它们不会毁掉任何跨键证据。
   */

  const stored = readUnsavedMarks(state.workspaceKey);   // ④ 记录本体（四态）
  if (stored.kind === 'unavailable' || !stored.writable) {
    notifyMarksUnreadableOnce(state.workspaceKey, stored.kind === 'unavailable' ? 'unavailable' : 'unreadable');
    return;                                             // ★ 一个字节都不写（R4-08 / T55）
  }
  if (stored.corrupt) notifyCorruptRebuiltOnce(state.workspaceKey);

  const sources = collectMarkSources(state, port);       // ⑤ 脏 / 历史（§7.1，不做任何截断）
  const plan = planMarkSet({                             // ⑥ 预算 + 分流（§7.2，MAX_HINTS 在这里执行）
    dirty: sources.dirty,
    historical: sources.historical,
    storedCarry: stored.kind === 'present' ? stored.carry : [],
    adoptedCarry: port.adoptedCarry(),                   // ★ R4-04：seed 认领来的 carry
    mode: state.workspaceMode,
    alive: aliveOf(state),
  });
  const fitted = fitToBudget(plan, (p) => encodedLengthOf(p));   // ⑦ 只收缩历史与 carry（§4.3）

  // ⑧ 普通 autosave = A + B，各一次（R5-02 的接口 C）
  const result = writeMarksForAutosave(state.workspaceKey, fitted, pointerMetaOf(state), {
    journalQuarantined: flush.journalQuarantined ?? flush.journalUnavailable,
  });
  if (!result.record.ok) {
    // 容量不足（R5-04）、交付记录守卫（R6-06）与其它失败分开报
    if (result.record.reason === 'capacity') notifyMarksCapacityOnce(state.workspaceKey, fitted.counts);
    else if (result.record.reason === 'guarded') notifyDeliveryRecordGuardedOnce(state.workspaceKey);
    else notifyMarksFailureOnce(state.workspaceKey, result.record.reason);
    return;                                              // 记录没写 → hints 一律不动
  }
  /*
   * R6-03：指针没写成功**不是终态**——`pointer.digest !== commit.digest` 这个事实留在存储里，
   * 下一轮 autosave / 启动 / pagehide 会从同一判据重新修复。NOTICE 只是告知，不承担恢复。
   */
  if (result.pointer === 'failed') notifyPointerRepairOnce(state.workspaceKey);

  port.replaceHints(fitted.marks);                       // ⑨ 写入即真相：hints := 落盘的 marks
  port.replaceAdoptedCarry(fitted.carry);                //    carry 也以本次落盘为准
  if (result.record.degraded) {
    notifyDroppedHintsOnce(state.workspaceKey, fitted.counts, fitted.counts.notRetained);
  }
}
```

**为什么 `hints` 必须由写入结果收敛**（R4-04 的关键）：`hints` 是"下一次写入的唯一内存真理"（I7）。若写入把某条 carry 回流进了 `marks`，而 `hints` 不变，下一次写入又会从 `hints` 派生集合——回流的那条就**只活一轮**（磁盘上的 `marks` 里有它，但 `hints` 里没有，下一轮 `planMarkSet` 的 `historical` 里也没有，而 `storedCarry` 已经空了）。`replaceHints(fitted.marks)` 把这条闭环焊死：**磁盘上的 `marks` 与内存 `hints` 永远相等**（除写入失败的那一轮）。

同理 `replaceAdoptedCarry(fitted.carry)`：seed 认领来的 carry 一旦落盘，它的"暂存"身份就移交给了记录本身，内存副本必须清掉，否则会与 `storedCarry` 重复进入下一轮的 `carryPool`（`dedupe` 能挡住重复，但会造成"永远占用 carry 名额"）。

`storedCarry` 必须在写入时读回来：`hints` 里**不含** carry（它不产生提示），若只在内存里维护，"模式切回"就再没有入口把它捞回来。代价是每次真正写盘前多一次 `getItem`（只在 `write()` 里、不是每个 tick）。

**为什么这里不切 `MAX_MARKS`**：预算与分流全部在 `planMarkSet` 里（§7.2），写入层只做"拒绝越界"（§4.4）。这样"少了多少"只有一处能算错，也只有一处能上报。

| 要求 | 落实 |
|---|---|
| 受 gate 双轴约束 | `write()` 首行 |
| 不受布局许可约束 | `marks?.()` 在 `snapshot()` 之前 |
| gate 之后、snapshot 之前 | 同上 |
| 缺口期间仍能写 | `snapshot` 为 null 只影响布局返回值 |
| 恢复期/身份同步期禁止 | gate 返回 `'held'` |
| 检查 `mode === 'live'` | ① |
| 检查 key 有效 | ② |
| Demo/无身份不清空 Live 标记 | ①② 提前 return（**绝不写空集合**） |
| 先补完迁移（R3-04） | ③ |
| **迁移未收尾时不覆盖证据**（R4-01 / R5-03） | ③ 的 `flush.blocks` / `flush.journalUnavailable` 分支 |
| **读不出来就不写**（R4-08） | ④ |
| **carry 参与再判定并落盘**（R4-04） | ⑥ `storedCarry` + `adoptedCarry`；⑨ `replaceAdoptedCarry` |
| **写入即真相**（R4-04） | ⑨ `replaceHints` |
| **事务未完成就让位**（R5-03） | ③ `flush.blocks` 非空即跳过 |
| **容量不足不写一半**（R5-04） | ⑧ `reason === 'capacity'` 单独上报，hints 不动 |
| **指针失败不掩盖**（R5-02） | ⑧ 用 `writeMarksForAutosave`，指针至多 2 次且可分别断言 |
| **指针失败可恢复**（R6-03） | ⑧ `pointer === 'failed'` → NOTICE；恢复靠 `pointer.digest` 判据，下一轮/启动/`pagehide` 自动修复（T68） |
| **日志失真只挡交付记录**（R6-06） | ③ 不再整体停写；`journalQuarantined` 传给 ⑧，由步骤 0b 按 `commit.txn` 精确拒绝（T69） |
| **保留不完整就不写**（R6-01） | ⑧ 步骤 4：`notRetained > 0 \|\| retention.lost > 0` → `'capacity'` |

### 6.3 迁移重试挂在写入前面（R3-04 的核心）

`autosave.schedule()` 在**任何** `state` 变化后都会排一次 400ms 定时器（`DocumentActionsContext.tsx:1176-1179`），`pagehide` 会同步 `flush()`（`:1182-1192`）。因此把"补完迁移"放在 `write()` 里，就自动获得三个重试入口：

| 入口 | 触发条件 | 是否同步 |
|---|---|---|
| 自动保存 tick | 任何 state 变化（含用户点一下界面） | 是（storage 同步） |
| `pagehide` | 关页面 / 刷新 / 崩溃前 | 是 |
| 启动 | 读 `unsaved:moving` | 是 |

再加一条**显式**触发：`flush.blocks` 非空（或 `journalUnavailable`）时，Provider 立刻 `autosaveRef.current?.schedule()`（不必等用户操作）。为避免"每 400ms 空转"，重试有**会话内预算**（`MAX_ATTEMPTS = 5`，`attempts` 落盘在日志条目里，跨会话累计）：达到上限后只在"key 变化 / 用户结构操作 / `pagehide`"时以 `force: true` 再试（§11.3）。

**注意"阻断"与"重试"是两件事**：`blocks` 非空时本轮**普通写入被跳过**（R5-03），但 `flush` 自己仍会在下一轮继续推进事务；两者共用同一个 `schedule()`，因此不会出现"因为阻断所以永远不再重试"。

**为什么预算要落盘**：只放内存的话，一个"必然失败"的迁移（例如对端 key 被外部清空后又写入不可读内容）会在**每次刷新后**重新烧掉 5 次重试。落盘后第 6 次启动就直接跳过自动重试，不再打扰。

### 6.4 空集合与指针（R10 + R4-04）

- 只有 ①②④ 通过、且 `marks` 与 `carry` **都**为空时才删除记录；
- `marks` 空但 `carry` 非空 → **写记录**（`marks: []`）并写指针（§4.4 四情形表）；
- 写空集合并删除记录时，**只有指针指向本 key 才清**；清除后读回确认为 `absent`；
- 记录写失败（`ok:false`）→ 指针不动，旧记录保持原状。

### 6.5 为什么"snapshot 返回 null ≠ 标记可写"

`snapshot()` 返回 null 有四种原因：无 key、`mode !== 'live'`、形状缺口、成员关系缺口。只有最后一种应"布局不写、标记照写"；前三种连标记也不能写。把标记挂在 `snapshot` 之后，会在 Demo/待同步时写出空集合 → 清空已有 Live 标记。

---

## 7. 读取与合并（D03 · R3-02 / R3-03 / R3-07 / R3-08）

### 7.1 标记来源（R4-05 / R4-06）

restorer 侧端口（R4 新增 `adoptCarry` / `adoptedCarry` / `replaceAdoptedCarry` / `unclaimedBatch` / `finalizeUnclaimed`，其余是既有接口或 R3 已定）：

```ts
/** restorer 侧端口：纯数据进出，不含 React / DOM 依赖。 */
export interface MarkHintPort {
  /** 并入内存提示（按 identity 去重、按 MAX_HINTS 封顶）；幂等。**只接 marks，不接 carry**。 */
  adoptMarkHints(workspaceKey: string, marks: readonly UnsavedMark[]): void;
  /** 用给定集合**替换**内存提示（写入成功 / 迁移成功 / prune 成功 / 消费之后）。 */
  replaceHints(next: readonly UnsavedMark[]): void;
  /** 当前内存提示（只读快照）。 */
  unsavedHints(): readonly UnsavedMark[];
  /** 并入内存暂存 carry（按 identity 去重、按 MAX_CARRY 封顶）；不提示、不计 draftsPending。 */
  adoptCarry(carry: readonly UnsavedMark[]): void;
  /** 当前内存暂存 carry（只读快照）。 */
  adoptedCarry(): readonly UnsavedMark[];
  /** 用给定集合替换暂存 carry（写入成功之后，落盘为准）。 */
  replaceAdoptedCarry(next: readonly UnsavedMark[]): void;
  /**
   * 恢复**还没处理到**的记录条目，**连同它来自哪份 V1 快照**（R4-06）。
   * 正常完成时 `tabs` 为空。
   */
  unclaimedBatch(): { workspaceKey: string | null; tabs: readonly PersistedTab[] };
  /** 终结这批 unclaimed；调用后 `unclaimedBatch().tabs` 必须为空。 */
  finalizeUnclaimed(outcome: 'handover' | 'consumed' | 'isolated'): void;
  /** 恢复报为"未处理"的条目（既有）。 */
  pendingTabs(): readonly PersistedTab[];
}
```

```ts
export interface MarkSources {
  /** 优先级 1：当前真正脏的 Live 标签。**永远完整**，不参与任何预算。 */
  readonly dirty: UnsavedMark[];
  /** 优先级 2–4：hints → 绑定本 key 的 unclaimed → 绑定本 key 的 dirty pending。 */
  readonly historical: UnsavedMark[];
  readonly counts: { dirty: number; hints: number; unclaimed: number; pending: number };
}

export function collectMarkSources(state: WorkspaceState, port: MarkHintPort): MarkSources {
  const seen = new Set<string>();
  const take = (out: UnsavedMark[], projectId: string | null, path: string): boolean => {
    if (!isSafeRelativePath(path)) return false;
    if (projectId !== null && !isProjectId(projectId)) return false;
    const key = `${projectId ?? ''}\u0000${path}`;
    if (seen.has(key)) return false;
    seen.add(key);
    out.push({ projectId, path });
    return true;
  };

  const dirty: UnsavedMark[] = [];
  for (const tab of state.tabs) {
    if (tab.mode !== 'live') continue;
    if (!hasUnconfirmedEdits(tab)) continue;
    take(dirty, tab.projectId, tab.path);
  }

  const historical: UnsavedMark[] = [];
  let hints = 0;
  for (const h of port.unsavedHints()) {
    if (h.mode !== 'live') continue;
    if (take(historical, h.projectId, h.path)) hints += 1;
  }

  /*
   * ★ R4-06：unclaimed / pending 只属于**它们来自的那把 key**。
   *  - 与本 key 相同 → 可进入本记录（恢复还没跑到标签的那段窗口）；
   *  - 不同（workspace-mismatch / 旧会话）→ 一律不进（T53）；
   *  - null（Host 没连上，身份未知）→ 一律不进。
   * 这不是"防御性编程"，而是 T53 的唯一判据：key 不同就是别的记录。
   */
  const batch = port.unclaimedBatch();
  let unclaimed = 0;
  if (batch.workspaceKey === state.workspaceKey) {
    for (const t of batch.tabs) {
      if (t.mode !== 'live' || t.hadUnsavedChanges !== true) continue;
      if (take(historical, t.projectId, t.path)) unclaimed += 1;
    }
  }
  let pending = 0;
  if (batch.workspaceKey === state.workspaceKey) {
    for (const t of port.pendingTabs()) {
      if (t.mode !== 'live' || t.hadUnsavedChanges !== true) continue;
      if (take(historical, t.projectId, t.path)) pending += 1;
    }
  }

  return { dirty, historical, counts: { dirty: dirty.length, hints, unclaimed, pending } };
}
```

四条硬规则：

- **这里一条都不截断**。R3 的 `out.slice(0, MAX_MARKS)` 在本函数末尾执行，导致 `MAX_HINTS` 从未生效（`dirty=0` 时可以有 120 条历史提示）；R4 把预算移到 `planMarkSet`（§7.2），`collectMarkSources` 只负责**如实收集并分类**。M37 直接攻击"在这里切片"。
- **`pendingTabs()` 不能整体混入**：pending 的语义是"恢复没走完"（`:489-505`、`:800-801`），不代表有未保存内容。只有 `hadUnsavedChanges === true` 的条目才是历史提示（T37 断言，M25 攻击）。
- **`unclaimedBatch()` 携带来源 key**（R4-06）：`run()` 在 `readLast()` 之后把 `{workspaceKey: snapshot.workspaceKey, tabs: snapshot.tabs}` 记进 unclaimed，`restoreTabs` 返回后 `finalize('consumed')`；落在 `workspace-mismatch` 分支时 `finalize('isolated')`（§5.3 四情形表）。
- **顺序稳定**：`state.tabs` 顺序 → hints 顺序 → unclaimed → pending；同一 identity 只出现一次（`seen` 跨四段共享，因此 hints 里的条目不会在 unclaimed 里再来一遍）。

### 7.2 预算与分流：`planMarkSet`（R4-05 的核心 · R6-01 拆开两个判据）

```ts
/** 一条输入条目的去向（R6-01）：这三类必须能分别数出来。 */
export interface MarkRetention {
  /** 进了 marks 或 carry —— 有落盘副本。 */
  retained: number;
  /** 落在 `partitionMarks().drop`（项目已移除 / 路径非法）——**按策略丢弃，不算丢**。 */
  droppedByPolicy: number;
  /** 既没进 marks/carry，也不在 drop 桶 —— **这才是真的没有副本**。 */
  lost: number;
  /** lost === 0。决定"来源能不能删"的唯一判据（I22）。 */
  complete: boolean;
}

export interface MarkPlan {
  marks: UnsavedMark[];            // 展示集合
  carry: UnsavedMark[];            // 暂存：不提示，但记录里有
  /**
   * ★ R6-01：**展示**降级（有条目没进 marks）。只影响提示与 NOTICE，
   * 不再出现在任何"能不能删来源"的判断里。
   */
  presentationDegraded: boolean;
  /** ★ R6-01：**保留**是否完整。实现写入前必须检查 `retention.lost === 0`。 */
  retention: MarkRetention;
  counts: {
    dirty: number;                 // 进入 marks 的脏标签
    historicalIn: number;          // 进入 marks 的历史提示
    historicalOverflow: number;    // 超出 MAX_HINTS 的历史提示（进 carry）
    carried: number;               // 进入 carry 的条目
    notDisplayed: number;          // = historicalOverflow + 本轮模式不匹配的
    notRetained: number;           // 连 carry 都没进（= retention.lost 的上游别名）
  };
}

export function planMarkSet(args: {
  dirty: readonly UnsavedMark[];
  historical: readonly UnsavedMark[];
  storedCarry: readonly UnsavedMark[];
  adoptedCarry: readonly UnsavedMark[];
  mode: WorkspaceMode;
  alive: ReadonlySet<string>;
}): MarkPlan {
  // ① 脏标签：先分流，再**全量**保留（不截断）
  const dirtySplit = partitionMarks(args.dirty, args.mode, args.alive);

  /*
   * ② carry 先**重新判定一次**（R4-04 的回流闭环）：模式切回来之后，上一轮压进 carry 的
   *    条目会重新变成 eligible，必须回到历史提示里参与预算。顺序上排在新鲜 hints 之后。
   */
  const carriedIn = dedupe([...args.storedCarry, ...args.adoptedCarry]);
  const carriedSplit = partitionMarks(carriedIn, args.mode, args.alive);
  const historicalAll = dedupe([...args.historical, ...carriedSplit.eligible]);

  // ③ 历史提示的预算：MAX_HINTS 是硬上限，dirty 多时进一步压缩（MAX_MARKS 是预算不是天花板）
  const histBudget = Math.min(MAX_HINTS, Math.max(0, MAX_MARKS - dirtySplit.eligible.length));
  const histSplit = partitionMarks(historicalAll, args.mode, args.alive);
  const histVisible = histSplit.eligible.slice(0, histBudget);
  const histOverflow = histSplit.eligible.slice(histBudget);   // ★ 进 carry，不丢

  // ④ carry 池：模式不匹配（唯一副本）+ 历史溢出（还能回流）
  const carryPool = dedupe([
    ...dirtySplit.mismatch,
    ...histSplit.mismatch,
    ...carriedSplit.mismatch,
    ...histOverflow,
  ]);
  const carry = carryPool.slice(0, MAX_CARRY);
  const notRetained = carryPool.length - carry.length;

  /*
   * ⑤ 保留账（R6-01）：把**输入**逐条归类，而不是只数"没进 carry 的"。
   *    输入 = 本次参与计划的所有条目（去重后），因此能回答一个 planMarkSet 之外
   *    根本回答不了的问题：**有没有哪一条既没落盘、也不是按策略丢掉的**。
   */
  const marks = [...dirtySplit.eligible, ...histVisible];
  const retention = accountRetention({
    input: dedupe([
      ...args.dirty, ...args.historical, ...carriedIn,
      // 注意：storedCarry/adoptedCarry 已在 carriedIn 里，不重复计入
    ]),
    marks, carry,
    droppedByPolicy: dedupe([...dirtySplit.drop, ...histSplit.drop, ...carriedSplit.drop]),
  });

  return {
    marks,
    carry,
    presentationDegraded: histOverflow.length > 0 || notRetained > 0,
    retention,
    counts: {
      dirty: dirtySplit.eligible.length,
      historicalIn: histVisible.length,
      historicalOverflow: histOverflow.length,
      carried: carry.length,
      // 只统计"**本轮来源里**没能显示"的条目：历史溢出 + 本轮的模式不匹配。
      notDisplayed: histOverflow.length + dirtySplit.mismatch.length + histSplit.mismatch.length,
      notRetained,
    },
  };
}

/** 逐条归类：输入里每一条要么在 marks/carry（retained），要么在 drop（byPolicy），要么 lost。 */
function accountRetention(args: {
  input: readonly UnsavedMark[];
  marks: readonly UnsavedMark[];
  carry: readonly UnsavedMark[];
  droppedByPolicy: readonly UnsavedMark[];
}): MarkRetention {
  const kept = new Set([...args.marks, ...args.carry].map(identityOf));
  const dropped = new Set(args.droppedByPolicy.map(identityOf));
  let retained = 0;
  let byPolicy = 0;
  let lost = 0;
  const seen = new Set<string>();
  for (const m of args.input) {
    const id = identityOf(m);
    if (seen.has(id)) continue;                 // 去重后每条只算一次
    seen.add(id);
    if (kept.has(id)) retained += 1;
    else if (dropped.has(id)) byPolicy += 1;
    else lost += 1;
  }
  return { retained, droppedByPolicy: byPolicy, lost, complete: lost === 0 };
}
```

**为什么必须把 `degraded` 拆成两个**（R6-01 的核心）：R5 用一个布尔同时回答两个问题——"用户这次看到的提示是不是少了"（展示）与"数据是不是都还在"（保留）。前者为真时后者可以是真（溢出进 carry、模式不匹配进 carry 都是**完好保留**），但 R5 的 §9.3.3 步骤 7 只要看到它为真就**不删来源**，于是：

- 一条历史提示溢出 → `degraded = true` → 来源永不删除 → 日志条目永远占位；
- 用户随后打开并保存了那条文件（消费成功）→ 下一轮重算又把来源里的它搬回来 → **已消费的提示复活**；
- 而"复活"本身又让 `historicalOverflow` 重新出现 → `degraded` 永远为真 → 死循环。

拆开之后：`presentationDegraded` 只决定"要不要发一次 NOTICE"，`retention.complete` 决定"来源能不能删"。而由于 R5-04 已经规定 `notRetained > 0` **整次拒写**，任何**写成功**的计划必然 `lost === 0`；于是"写成功 ⇒ 可以删来源"，阻塞消失。

**`retention` 与 `notRetained` 为什么都要有**：`notRetained` 是 `carryPool` 的溢出数（只看 carry 这一段），`retention.lost` 是**相对整个输入**的缺口。两者在正常路径上相等，但 `retention` 能覆盖 `notRetained` 看不见的情形——例如未来有人把 `drop` 桶的判据写错，把"项目已移除"改成"项目暂时不可用"，那么条目不进 marks、不进 carry、也不在 drop 里，`notRetained` 仍是 0 而 `retention.lost > 0`。这正是"保留账"要独立存在的理由，也是 T61 的第二段断言。

`MAX_HINTS` 的执行因此是**可判定的**（下表不变，只把 `degraded` 换成 `presentationDegraded`）：

| 输入 | `dirty` | `histBudget` | `marks` | 第 97 条历史提示 | `presentationDegraded` | `retention.complete` |
|---|---|---|---|---|---|---|
| 0 脏 + 96 历史 | 0 | 96 | 96 | 不存在 | false | true |
| 0 脏 + 97 历史 | 0 | 96 | 96 | **进 carry** | **true** | **true**（carry 里有） |
| 24 脏 + 96 历史 | 24 | 96 | 120 | 不存在 | false | true |
| 24 脏 + 97 历史 | 24 | 96 | 120 | **进 carry** | **true** | **true** |
| 24 脏 + 120 历史 | 24 | 96 | 120 | 第 97–120 条（24 条）**全进 carry** | **true** | true |
| 200 脏 + 96 历史 | 200 | 0 | **200**（脏一条不少） | 全部进 carry（24 条装得下则 true） | **true** | true |
| 200 脏 + 120 历史 | 200 | 0 | 200 | 溢出 120 → carry 装 48 → 丢 72 | true | **false** → `capacity` 拒写 |

最后一行是 R5-04 与 R6-01 的交点：**能写就一定能删来源；不能全保住就整次不写**。中间状态（"写了一半 + 不删来源 + 永久阻塞"）在设计上被消除了。

**`notDisplayed` 与 `notRetained` 必须分开计数**（R4-05）：前者是"用户看不到提示"，后者是"连暂存都没进去"。**R5-04 之后，`notRetained > 0` 的写入不再发生**——`writeMarksRecord` 会整次拒写（§4.4 步骤 4）：

| 路径 | `notRetained > 0` 时 | 提示去向 |
|---|---|---|
| 普通 autosave | `reason:'capacity'` 拒写；旧记录、指针、`hints` 全不动 | **不变**（本次没有写入，上一次的记录仍有效） |
| 迁移 | `reason:'capacity'` → `partial`@record；来源与日志保留，基准回滚 | **不变**（数据仍在 `from`） |
| 迁移 `presentationDegraded`（能写但溢出进 carry） | 写；`degraded:true`；**删来源**（因为 `retention.complete`） | 溢出条目在目标 `carry` 里，模式切回或腾出空间时回流（R6-01 的修正点） |

**NOTICE 的诚实措辞**（每工作区每会话一次，三个数分开说）：

- 有收缩但全部保住（`retention.complete`、`historicalOverflow > 0`）：
  > 另有 N 个文件的未保存提示本次未显示（已暂存，回到对应模式后会重新出现）——正文未持久化。
- 装不下（`retention.complete === false`，已拒写）：
  > 本次未能记录未保存标记（需要保留的条目超出上限 N）：磁盘上仍是上一次的记录；正文未持久化。

**不得**说成"这 N 个仍会提示"：carry 不产生提示（§7.3），读者不能从这条 NOTICE 推出"打开某个文件就能看到它"。T52 的最后一个断言就是查这句话。

### 7.3 模式分流：`partitionMarks`（R3-08 + R4-04）

R2 的过滤是 `m.projectId === null || alive.has(m.projectId)`——它把 **null（Legacy）条目带进了 Multi**。R4 保留 R3 的三分桶，但把它从"容量函数"降级为**纯分流函数**（容量归 `planMarkSet`）：

```ts
export interface MarksSplit {
  eligible: UnsavedMark[];   // 与当前模式匹配 → 可展示
  mismatch: UnsavedMark[];   // 身份可信但模式不匹配 → carry 候选（**不提示**）
  drop: UnsavedMark[];       // 项目已被移除 → 不写（§9.4 的"必须丢弃桶"）
}

export function partitionMarks(
  pool: readonly UnsavedMark[],
  mode: WorkspaceMode,                     // 'legacy' | 'multi'（client-api.ts:24）
  alive: ReadonlySet<string>,
): MarksSplit {
  const eligible: UnsavedMark[] = [];
  const mismatch: UnsavedMark[] = [];
  const drop: UnsavedMark[] = [];
  for (const m of pool) {
    if (!isSafeRelativePath(m.path)) { drop.push(m); continue; }
    if (mode === 'legacy' ? m.projectId === null : m.projectId !== null && alive.has(m.projectId)) {
      eligible.push(m);
    } else if (mode === 'legacy' ? m.projectId !== null && alive.has(m.projectId) : m.projectId === null) {
      mismatch.push(m);
    } else {
      drop.push(m);       // 项目已移除 / 非法路径
    }
  }
  return { eligible, mismatch, drop };
}
```

四个方向的行为：

| 迁移 | `marks`（eligible） | `carry`（mismatch） | 丢弃 |
|---|---|---|---|
| Legacy → Legacy | `projectId === null` | 空（上一轮 carry 里的 null 已回流） | 无 |
| Legacy → Multi | `projectId ∈ alive` | `null` 条目 | 无（null 进 carry） |
| Multi → Legacy | `null` 条目 | `projectId ∈ alive` | 无（项目条目进 carry） |
| Multi → Multi | `projectId ∈ alive` | `null` 条目 | 只有"项目已被移除"的条目（§9.4） |

**carry 的回流闭环**（R4-04 的"模式切换后能重新判定并回流"）：

```
记录.carry ──读回──> planMarkSet 的 storedCarry ──分流──> eligible → 进入 marks
                                                    └─ mismatch → 留在 carry
写入成功 ──> replaceHints(marks) + replaceAdoptedCarry(carry) ──> 下一次写入的输入
```

缺任何一环都会断：不读回 `storedCarry` → 切回模式后捞不回来；读了但不 `replaceHints` → 回流的那条只活一轮（§6.2）；`replaceAdoptedCarry` 不清 → seed 的 carry 永久占名额。

**carry 的五条纪律**（R4-04 + R5-04）：

1. **记录在 `marks` 与 `carry` 任一非空时存在**（§4.4 四情形表）：`marks` 空、`carry` 非空时**不得删记录**（T48 / T51）。
2. **不参与提示**：`unsavedHints()` 与 `adoptMarkHints()` 只接 `marks`；`carry` 走 `adoptCarry`，永不进入 notice、永不产生 `draftsPending`。
3. **独立容量**：`marks` 受 `MAX_MARKS`/`MAX_MARK_ENTRIES`，`carry` 受 `MAX_CARRY`，两者分别校验（§4.5）。
4. **装不下就拒写，不截断**（R5-04）：`partitionMarks` 之后若 `carryPool.length > MAX_CARRY`，`notRetained > 0` → 整次写入拒绝（§4.4 步骤 4）。**不许**"保留前 48 条 + NOTICE"。
5. **迁移完成前不得删除唯一来源**：唯一的否决项是 `retention.complete === false`（§7.2 / §9.3 步骤 C）。记录里的 `degraded` 位只说明"这一版展示不完整"，**不参与**"能不能删 `from`"（R6-01）；被挤出的条目要么在 `carry` 里、要么已被策略丢弃，两种都算"有副本或无主"。

### 7.4 不变量 I7（R3-07 的根，R4 补齐闭环）

> **任何被读入内存的 marks，必须先 `adopt` 进 `hints`；任何写入成功后，`hints` 必须被写入结果替换。**

前半条保证"读进来的不会被空集合覆盖"，后半条保证"写进去的不会在下一轮消失"。R3 只有前半条，于是"carry 回流 marks"这一条路径会在下一轮被遗忘。

由此可证：读到 N 条 → `hints` 含 N 条 → 下一次写入的集合含这 N 条（除非被消费/prune/收缩）→ **不会被空集合覆盖，也不会在回流后丢掉**。

违反 I7 的四种写法都会导致"提示消失"：

| 写法 | 症状 | 对应 |
|---|---|---|
| 分支 B 只 NOTICE 不 adopt（R3-07） | 展示一次，下次 autosave 删记录 | T43 / M31 |
| `seed` 只读不 adopt | 认领到的提示本次可见、重启后没了 | T49 |
| 迁移成功后只 `replaceHints` 不 adopt 新集合 | 目标写好了，内存还是旧的 → 下一次覆盖 | T29 |
| **写入成功后不 `replaceHints`**（R4 新增） | carry 回流的那条只活一轮 | T49 / M36 |

**磁盘 → hints 是单向导入，禁止反向**：不允许"从 hints 反推磁盘"，也不允许在**普通写入路径**上把 `stored.marks` 当写入来源——那会让 consume / prune 的删除立刻被下一次写入撤销（R2 §10.2 的坑）。

**这条禁令的作用域必须是"普通写入"，不能推广到"所有读取"**（R6-08 修正 R5 的自相矛盾）：

| 路径 | 能不能把 `stored.marks` 当来源 | 为什么 |
|---|---|---|
| 普通 autosave（`writeMarksIfAllowed`） | **不能** | 写入集合 = `state.tabs` ∪ `hints` ∪ `carry`。若再加上 `stored.marks`，那么**消费**（§8.2）从磁盘删掉的那一条会被下一轮立刻写回来——删除永远不生效 |
| 迁移（`planMarksMigration`） | **必须**（且两侧都要） | 迁移的目的就是把 `from` 里的历史条目搬走。不读 `fromDisk.marks` 就等于"搬了个空箱子"（R5-01 的 T56） |
| prune（§10.2） | 必须读（它就是清理的主体） | 但它写回的是"读到的减去确认不存在的"，不引入新条目 |

R5 在 §7.4 写"`stored` 只有两个合法用途：取 `carry` 和验证写入结果"，却在 §9.2 把 `fromDisk.marks` / `toDisk.marks` 当历史来源——两句话互相矛盾。R6 的裁决是：**这条禁令属于写入路径，不属于读取路径**。区分它们的不是"读了什么"，而是"这次读取的产物会不会在下一轮被当成'当前真值'"。

迁移路径同样要防"复活"，但用的是另一条判据（I24）：**交付已验证之后，`from` 不再是来源**（§9.2）。

### 7.5 合并进快照 + 溢出通道（R6，R4 不变式）

```ts
export interface MergeResult {
  snapshot: PersistedWorkspaceV1;     // 只用于恢复流程，不回写
  overflow: UnsavedMark[];            // 放不进 V1 标签槽的标记
}

export function mergeUnsavedMarks(
  snapshot: PersistedWorkspaceV1,
  marks: readonly UnsavedMark[],
): MergeResult;
```

规则（与 R3 一致，只补一条与 carry 的边界）：

1. 已在快照里的条目：只把 `hadUnsavedChanges` 由 `false` 升级为 `true`（**不动顺序、不动 `panes.tabIndex`**）。
2. 不在快照里的条目：在 `MAX_TABS` 以内追加为"提示条目"（`mode:'live'`、`hadUnsavedChanges:true`）。
3. 超出 `MAX_TABS` 的条目 → 放进 `overflow`，**不丢弃**。
4. `overflow` 由恢复流程交给 `restorer.adoptMarkHints()`：它们**不进入快照、不参与 `tabIndex`**，但计入 `draftsPending` 与 notice 计数。
5. 溢出条目在下次 V1 写入时同样因为 `MAX_TABS` 放不进去——它们会一直留在 marks 记录里（独立容量 ≥ 120 > 24），直到用户打开该文件（消费）或文件消失（prune）。
6. **`carry` 不参与合并**：`mergeUnsavedMarks` 的输入只有 `marks`。把 `carry` 混进来会让 V1 里出现"当前模式根本不认识的项目"，下一次恢复时被 `serializeWorkspace` 的 `projectId === null && mode !== 'legacy'` 检查丢掉——白白多一次读写（R4-04）。

`draftsPending` 调整：`restoredReport.draftsPending = result.draftsPending + overflow.length`（`carry` 不计，§7.3 纪律 2）。

---

## 8. 提示消费（D04）

### 8.1 五态

| 状态 | 判定 | 处置 |
|---|---|---|
| A 打开成功且 CLEAN | `ok && !dirty && mode === 'live'` | **消费** |
| B 打开失败 | `!ok` | 不消费 |
| C 打开成功但仍脏 | `ok && dirty` | 不消费 |
| D 保存成功 | `SAVE_RESULT`：`COMMITTED && dirty === false`，且 `documentState ∉ {SAVING, OUTCOME_UNKNOWN}` | **消费** |
| E 保存未知/失败 | `UNKNOWN / FAILED / CONFLICT` 或 `dirty` | 不消费 |

### 8.2 契约（R4-04：carry 不得被消费顺带清空）

```ts
export interface MarkConsumer {
  /** 从 hints、记录 `marks`、记录 `carry` **三处**删除同一 `(projectId, path)`；幂等。 */
  consume(projectId: string | null, path: string): void;
}
```

实现（**必须走同一条写入契约**，不得自己拼一份 `[]`）：

```ts
const same = (m: UnsavedMark, projectId: string | null, path: string): boolean =>
  m.projectId === projectId && m.path === path;

function consume(projectId: string | null, path: string): void {
  const key = stateRef.current.workspaceKey;
  if (!isWorkspaceKey(key)) return;

  const nextHints = unsavedHints().filter((m) => !same(m, projectId, path));
  replaceHints(nextHints);                       // ① 内存先删（§8.2 末条）

  const stored = readUnsavedMarks(key);
  if (stored.kind === 'unavailable' || !stored.writable) return;   // ★ 读不出就不写（R4-08）

  const nextMarks = (stored.kind === 'present' ? stored.marks : []).filter((m) => !same(m, projectId, path));
  const nextCarry = (stored.kind === 'present' ? stored.carry : []).filter((m) => !same(m, projectId, path));
  const adopted = adoptedCarry().filter((m) => !same(m, projectId, path));
  replaceAdoptedCarry(adopted);

  /*
   * ② 写回：`nextMarks` 可能为空而 carry 仍有内容 —— 这时**记录必须留下**
   *    （§4.4 四情形表第 2 行），否则一次消费就把别的模式下的暂存全删了（T51）。
   *    `nextCarry` 与 `adopted` 取并集：前者是磁盘上已有的、后者是 seed 还没落盘的，
   *    任一份都不能因为另一份为空而被丢掉。
   */
  const carryOut = dedupe([...nextCarry, ...adopted]);
  const result = writeMarksForAutosave(key, {
    marks: nextMarks,
    carry: carryOut,
    degraded: stored.kind === 'present' ? stored.degraded : false,
    counts: {
      dirty: 0, historicalIn: 0, historicalOverflow: 0,
      carried: carryOut.length, notDisplayed: 0, notRetained: 0,
    },
  }, pointerMetaOf(stateRef.current));
  if (!result.record.ok) notifyMarksFailureOnce(key, result.record.reason);

  autosaveRef.current?.schedule();
}
```

四条纪律：

- **`carry` 必须从当前记录读回来**并**原样写回**（减去被消费的那一条），否则一次消费就把"暂存条目"清空（§7.3）；
- **不得用 `marks.length === 0` 决定删记录**：删不删由"两者是否都空"决定（§4.4）；
- **精确匹配**，不按 path 模糊匹配（Legacy 与 Multi 可能同名，且 `projectId: null` 与 `projectId: 'a'` 是两条）；
- **写失败不回滚内存**：`hints` 已经删了就保持删除（否则用户会看到"打开过的文件又提示"）；磁盘下次写入再收敛（与 V1 写失败同级，§11.1）。

### 8.3 消费点

```ts
// 1) 打开
const result = await opener.openNode(node, projectId, options);   // 需要接收返回值
if (result.ok && result.dirty === false && modeRef.current === 'live') {
  marks.consume(projectId ?? null, node.path ?? node.id);
}

// 2) 保存
if (result.status === 'COMMITTED' && result.dirty === false &&
    result.documentState !== 'SAVING' && result.documentState !== 'OUTCOME_UNKNOWN') {
  marks.consume(tab.projectId, tab.path);
}
```

### 8.4 关闭不参与

Live 脏文档的关闭被 Host 拒绝（`ERR_DRAFT_UNSAVED`），不存在"关掉即丢脏内容"的路径；干净标签的关闭不新增标记（标记只从当前状态派生，不记历史）。因此**不需要**在 `closeTab` / `closeView` 里做任何标记操作。

**但消费必须能跨会话闭合**：`consume` 删了记录，下次启动 `hints` 里没有它、磁盘里也没有它 → 不会复活（T21）。这条只有在 I7 成立时才是真的。

---

## 9. 身份迁移（D05 · R3-02/03/04/05/08）

### 9.1 迁移基准与统一入口

**基准必须是"最后一个有效 key"**（R1 修复）：`lastValidKeyRef` 只在 `isWorkspaceKey(next)` 为真时推进，`null` 不覆盖它，于是 A → null → B 仍然算 `migrate(A → B)`。

```ts
export type MarksTransition =
  | { kind: 'noop' }
  | { kind: 'seed'; key: string }                 // 本会话第一次拿到有效身份
  | { kind: 'migrate'; from: string; to: string };

export function planMarksTransition(
  lastValidKey: string | null,
  next: string | null,
): MarksTransition {
  if (!next || !isWorkspaceKey(next)) return { kind: 'noop' };   // ① 无效：基准不动
  if (!lastValidKey) return { kind: 'seed', key: next };         // ② 首次有效身份
  if (lastValidKey === next) return { kind: 'noop' };            // ③ 没变
  return { kind: 'migrate', from: lastValidKey, to: next };      // ④ A → B（含 A→null→B）
}
```

Provider：

```ts
const lastValidKeyRef = useRef<string | null>(null);

useEffect(() => {
  const next = state.workspaceKey;
  if (!isWorkspaceKey(next)) return;        // ★ 基准只在有效身份上推进（R1 的核心修复）
  const prev = lastValidKeyRef.current;
  const plan = planMarksTransition(prev, next);
  lastValidKeyRef.current = next;           // ★ 有效身份才更新基准
  if (plan.kind === 'noop') return;

  if (plan.kind === 'seed') {
    /*
     * ★ R6-04：seed 现在是**可能失败**的（预检在一切副作用之前）。
     *   `ok: false` 时什么都不认领、什么都不写——包括不改指针。
     *   `journalQuarantined` 时链条已丢失：只认自己的记录，且交付记录禁写由写入层执行。
     */
    const seeds = seedSources(next, state);
    if (!seeds.ok) {
      lastValidKeyRef.current = null;          // 基准不动：下一轮仍然从"首次有效身份"开始
      notifySeedDeferredOnce(next, seeds.reason);
      return;
    }
    if (seeds.rebuildOwn) notifyCorruptRebuiltOnce(next);
    const split = partitionMarks(seeds.marks, state.workspaceMode, aliveOf(state));
    restorer.adoptMarkHints(next, split.eligible);             //   只 marks 进提示
    restorer.adoptCarry(dedupe([...split.mismatch, ...seeds.carry]));   // ★ R4-04：carry 也要持有
    /*
     * 每个认领来源登记一条 kind:'seed' 的事务（digest 为 null：还没算过）。
     * 真正的写入、指针、来源删除全部交给 flushMigrationJournal —— seed 只负责
     * "把数据搬进内存 + 留下可跨重启的证据"，一行存储删除都不做（R4-04 规则 1）。
     */
    for (const c of seeds.claims) {
      if (!upsertMovingEntry({
        txn: c.txn, kind: 'seed', from: c.from, to: next,
        ts: nowIso(), digest: null, attempts: 0, phase: 'planned', degraded: false,
      })) {
        // 日志写不进去：内存仍持有，但不再假装迁移已经开始（§9.3.6）
        notifyMarksWriteBlockedOnce(next);
      }
    }
    autosaveRef.current?.schedule();
    return;
  }

  const outcome = runMarksMigration({ from: plan.from, to: next, state, port: restorer });
  if (outcome.status !== 'done') {
    lastValidKeyRef.current = plan.from;    // ★ 回滚基准：下次变化 / 重试还会再算一次 from → to
    autosaveRef.current?.schedule();        // ★ R3-04：不必等用户操作
  }
}, [state.workspaceKey]);
```

**为什么 `status === 'unknown'` 也回滚基准**：`unknown` 表示"存储读不出来，无法确认任何事"。此时把基准推进到 `to`，下一次真正成功的写入就会以 `to` 为起点，`from` 从此再也不会被当作来源——那批标记就永远留在 `from` 键里没人认领。回滚是唯一保守的选择。

### 9.2 迁移集合（七路来源 · 交付后 `from` 退出，R5-01 + R6-01）

R2 只有 `旧磁盘 marks ∪ hints`，R3 补到五路，R4 补到"六路"——但**R4 的代码漏掉了两侧磁盘的 `marks`**（只把它们的 `carry` 放进了 `storedCarry`），于是"来源里只有磁盘 marks"时目标会被写成空。R5 把七路来源逐条列全，**并且用同一个去重集合同时算 `historical` 与 `sourceCount`**。

R6 在此基础上补两条：

1. **来源预检**（R6-04）：`from` / `to` / 指针任何一处读到 `unavailable` 或不可写 `invalid`，**在写日志之前**中止——否则"读不到来源"会被当成"来源为空"，写出来的目标就少一批条目，随后删来源就是真正的数据丢失。
2. **交付后 `from` 退出**（R6-01 / I24）：目标记录已经按 I23 验证过（本次事务写的），那么 `from` 的条目**已经在目标里**（或已按策略丢弃），此时再把它当来源，只会把"用户已经消费掉的条目"搬回来。

```ts
export interface MigrationPlan extends MarkPlan {
  from: string;
  to: string;
  digest: string;           // 本次要写入内容的指纹
  sourceCount: number;      // 与真正喂给 planMarkSet 的集合同源（不是另算一遍）
  /** ★ R6-01：本轮 `from` 是否已被"交付已验证"排除（诊断与测试用）。 */
  fromSuppressed: boolean;
}

export type MigrationPlanResult =
  | { ok: true; plan: MigrationPlan }
  | { ok: false; reason: 'source-unreadable' | 'target-unreadable' | 'pointer-unreadable' };

export function planMarksMigration(args: {
  from: string;
  to: string;
  state: WorkspaceState;
  port: MarkHintPort;
  /** 日志里的当前条目（没有则 null）：用于判定"交付是否已完成"。 */
  entry: MovingEntry | null;
}): MigrationPlanResult {
  /* ── 预检（R6-04）：三处读取全部发生在任何写入之前 ─────────────────── */
  const fromDisk = readUnsavedMarks(args.from);
  if (fromDisk.kind === 'unavailable' || (fromDisk.kind === 'invalid' && !fromDisk.writable)) {
    return { ok: false, reason: 'source-unreadable' };
  }
  const toDisk = readUnsavedMarks(args.to);
  if (toDisk.kind === 'unavailable' || (toDisk.kind === 'invalid' && !toDisk.writable)) {
    return { ok: false, reason: 'target-unreadable' };
  }
  /*
   * ★ R6-04：指针也必须预检。迁移的完成条件里包含"指针写成功并读回"，
   *   若指针现在是 unavailable，这一轮注定不可能完成；提前中止可以保证
   *   "要么什么都不做，要么做全套"，不会留下半截副作用。
   */
  if (readPointer().kind === 'unavailable') return { ok: false, reason: 'pointer-unreadable' };

  /* ── 交付判定（R6-01 / I23）：本次事务的数据是否已经落到目标 ───────── */
  const fromSuppressed = args.entry !== null && verifyDelivery(args.entry, toDisk);

  const sources = collectMarkSources(args.state, args.port);
  const batch = args.port.unclaimedBatch();
  const ownsBatch = batch.workspaceKey === args.from;               // R4-06：只认绑定 from 的
  const fromUnclaimed: UnsavedMark[] = ownsBatch
    ? batch.tabs.filter((t) => t.mode === 'live' && t.hadUnsavedChanges === true)
        .map((t) => ({ projectId: t.projectId, path: t.path }))
    : [];
  const fromPending: UnsavedMark[] = ownsBatch
    ? args.port.pendingTabs().filter((t) => t.mode === 'live' && t.hadUnsavedChanges === true)
        .map((t) => ({ projectId: t.projectId, path: t.path }))
    : [];

  /* ── 七路来源：`from` 的两路受 fromSuppressed 门控（I24） ──────────── */
  const historicalAll = dedupe([
    ...(fromSuppressed || fromDisk.kind !== 'present' ? [] : fromDisk.marks),   // ①
    ...(toDisk.kind === 'present' ? toDisk.marks : []),                        // ②
    ...sources.historical,                                                     // ③
    ...fromUnclaimed,                                                          // ④
    ...fromPending,                                                            // ⑤
  ]);
  const storedCarry = dedupe([
    ...(fromSuppressed || fromDisk.kind !== 'present' ? [] : fromDisk.carry),   // ⑥'（同样是 from）
    ...(toDisk.kind === 'present' ? toDisk.carry : []),                        // ⑥''
  ]);

  const plan = planMarkSet({
    dirty: sources.dirty,                                                      // ⑥ 真脏
    historical: historicalAll,
    storedCarry,
    adoptedCarry: args.port.adoptedCarry(),                                    // ⑦
    mode: args.state.workspaceMode,
    alive: aliveOf(args.state),
  });

  return {
    ok: true,
    plan: {
      ...plan,
      from: args.from,
      to: args.to,
      digest: digestOf(plan.marks, plan.carry, plan.presentationDegraded),
      fromSuppressed,
      // 与上面同源：sourceCount 只描述"计划看到了多少条"，**不是写入证明**
      sourceCount: dedupe([
        ...sources.dirty, ...historicalAll, ...storedCarry, ...args.port.adoptedCarry(),
      ]).length,
    },
  };
}
```

七路来源各解决一个问题：

| # | 来源 | 解决 | 测试 |
|---|---|---|---|
| ① | `readUnsavedMarks(from).marks`（**交付未完成时**） | 来源的历史 marks 跨身份存活（R5-01；R4 漏了它） | T45 / T47 / T56 |
| ② | `readUnsavedMarks(to).marks` | 目标已有记录被覆盖（R3-03；R4 也漏了它） | T38 / T56 |
| ③ | `state.tabs` 真脏 | 还没被 autosave 写过的脏标签 | T36 |
| ④ | `port.unsavedHints()` | V1 带来的历史提示（R7） | T29 |
| ⑤ | 绑定 `from` 的 `unclaimedBatch()` 里 `hadUnsavedChanges` | 恢复没跑到标签就中断（R3-02 / R4-06） | T37 |
| ⑥ | 绑定 `from` 的 `pendingTabs()` 里 `hadUnsavedChanges` | 同上，恢复中途被接管 | T37 |
| ⑦ | 两侧的 `carry`（走 `storedCarry`） | 模式切换后不销毁数据（R3-08 / R4-04） | T44 / T49 |

五条硬规则：

1. **两份磁盘 marks 都必须进历史候选**：只并 `carry` 不并 `marks` 会让"来源只有磁盘 marks"变成"来源为空"——T56 的 A1 就是这样丢的（M41）。
2. **目标已有记录必须并进来**：`toDisk` 的 marks 与 carry 都在 union 里，所以"来源为空"不会把目标清空。M26 攻击这一点（去掉 `toDisk` → T38 红）。
3. **`sourceCount` 不是写入证明**：它只说明"计划看到多少条"。真正证明"这批数据进了目标"的只有 `commit.digest` 与 `counts`。任何"因为 `sourceCount > 0` 就删来源"的写法都是错的。
4. **`from` 读不出来就不迁移**（R4-08 / R6-04）：`source-unreadable` 时返回失败，什么都不做。
5. **交付后 `from` 退出**（R6-01）：`fromSuppressed === true` 时，`from` 的 marks 与 carry **都不再进入候选**。这是"消费不复活"的唯一保证——理由见下。

**为什么 `fromSuppressed` 是"消费不复活"的唯一保证**：

```
第 1 轮：A=[a1], B=[b1]            → 计划 {a1,b1}，写 B，指针失败，A 未删
用户打开 a1 并保存（CLEAN）        → B 的记录变成 {b1}（消费删掉 a1）
第 2 轮：重算。若仍读 A            → 候选 {a1,b1} → 写 B = {a1,b1} → **a1 复活**
第 2 轮：R6 的写法（A 已交付）      → 候选 {b1}    → 写 B = {b1}    → 消费保持生效
```

`fromSuppressed` 的判据是 `verifyDelivery(entry, toDisk)`——**只看存储里的事实**（`commit.txn` / `digest`），不看 `phase`、不看内存。因此"重启后重算"与"同进程重算"得到同一个结论。

**`fromSuppressed` 会不会丢数据**：不会。它是"目标已经包含 `from` 的全部可保留条目"的**结论**，不是假设：`verifyDelivery` 为真说明这份记录是本事务写进去的，而本事务写入的集合按定义就是 `from ∪ to ∪ live` 经过预算与分流的结果。剩下没进目标的只有 `drop` 桶（项目已移除 / 路径非法）——那本来就该丢（§9.4）。

**重复执行同一迁移的稳定性（T57 / T73）**：`planMarksMigration` 是纯函数——输入相同则 `marks` / `carry` / `presentationDegraded` 相同，`digestOf` 对顺序不敏感（按 identity 排序后拼接），因此第二次计划与第一次**指纹相同**；`buildRecord` 在指纹相同时复用 `savedAt` 与 `txn`，编码结果**逐字节相同** → `wroteRecord === false`、无重复、无丢失。两个条件缺一不可（§4.2.3）。

### 9.3 迁移事务（R4-01 / R4-02 / R4-03 · R6-01 / R6-02 / R6-06）

R2 是"一次 attempt + 失败回滚基准"，并声称"下次写入会重试"——**不成立**（`useEffect([workspaceKey])` 在 key 不变时不重跑）。R3 引入日志，但用 `exists` 判完成——**判据错**（目标本来就可能有一条记录）。R4 把日志升级为**事务日志 + 内容指纹 + 阶段**，并把"重试"定义成**重算**而不是重放。

#### 9.3.1 事务 id 与指纹

```ts
export function newTxn(): string;   // 'mv-<base36 时间>-<6 位十六进制>'
```

- `txn` 在**第一次尝试时生成**，此后跨重启、跨重试**保持不变**（写进日志条目）。
- `digest` 在**每次尝试写入前**用当轮计划重算并回写日志条目；它是"这一轮要写什么"的指纹，而不是"第一轮想写什么"的指纹。这一条是 R4-03 的关键：重算得到的新集合必须有新指纹，否则读回校验会拿旧指纹去比。

#### 9.3.2 状态机（R6-01：`degraded` 不再是阶段）

| # | `phase` | 判据（**只由存储事实决定**） | 下一步 | 来源是否可删 |
|---|---|---|---|---|
| 1 | （无条目） | 日志里没有这条 | — | 不适用 |
| 2 | `planned` | 条目在，且 `verifyDelivery(entry, target) === false` | 重算 → **A** 写记录（`verify:true`） | **否** |
| 3 | `record-verified` | `verifyDelivery === true`（`commit.txn === entry.txn`，或 `digest` 相符且 `txn` 为 null） | **B** 写指针（读回 `digest`） | **否** |
| 4 | 指针就绪 | `readPointer().digest === target.commit.digest && workspaceKey === entry.to` | **C** 删来源 | **是**（前提：`retention.complete`） |
| 5 | `blocked` | `attempts ≥ MAX_ATTEMPTS` / 读不出 / 日志写不进 / 容量拒写 | 只等显式触发（key 变化 / 结构操作 / `pagehide` / 重启） | **否** |
| 6 | `done` | 来源已删，条目改写为 tombstone | —（只被 `resolveChain` 读，不再执行） | — |
| 7 | `superseded` | 目标被**更新的事务**接管（见下） | 终态，不再推进 | — |

**"完成"的唯一判据是 `verifyDelivery`**（I23）。`exists` 只用于区分"读到了东西"和"读到了空"，永远不作为完成条件——这是 R4-01 的要求，M33 攻击的就是那一行。

**`degraded` 从状态机里删除了**（R6-01）。R5 的第 5 行写着"`blocked`：… / `degraded` / …"，于是**只要有一条历史提示溢出到 carry，事务就永久停在 `blocked`**，来源永不删除。R6 的裁决是：`degraded` 是记录的**内容属性**（告诉下一个读的人"这一版展示不完整"），不是**事务阶段**；来源能不能删只看 `retention.complete`，而它在"写入成功"时恒为真（§7.2）。

**`superseded` 怎么判定**：`entry.to` 的记录里 `commit.txn` 是**另一个未完成事务**的 `txn`，说明后来的一跳已经接管了这个键（B→C 写了 B？不——B→C 写的是 C）。严格地说，"接管"发生在**同一个 `to` 被两条不同事务写过**时：

```
∃ e2 ∈ entries:  e2.txn !== entry.txn  ∧  e2.from === entry.to  ∧  e2.phase !== 'superseded'
                 ∧  target.commit?.txn === e2.txn
```

即"我的目标键现在的记录是 e2 写的，而 e2 是从我的目标键出发的下一条边"——那说明链条已经往下走，本条不再需要推进（它的数据已被 e2 搬走）。把本条标 `superseded` 是**记账**，不是删数据：`from` 若还在，仍由 `deleteUnsavedMarks` 的常规路径处理（e2 收尾时会删它的 `from`，也就是本条的目标）。

若不存在这样的 `e2`，但目标记录已被**普通写入**改成了 `txn: null`（`verifyDelivery` 仍能靠 `digest` 相符通过，若内容恰好相同；否则为 false），则本条目按"交付无法证明"处理：**不删来源、不认领、`attempts` 递增**，达到上限后 `blocked`（§9.3.8 的"交付证据失效"一行）。

**`phase` 是提示，不是判据**（R5-07 / I30）：表里的阶段只描述"上一轮走到哪一步"，任何一轮都必须**重新按 `verifyDelivery` 判定**。因此"目标已验指纹、但 `phase` 仍是 `planned`"是合法中间态（写完记录、日志更新失败、随即崩溃），`flush` 读到指纹相符就直接补指针（T65）。

#### 9.3.3 一次性迁移的执行顺序（A → B → 删来源，各一次）

```
1. plan = planMarksMigration({from, to, state, port, entry})
   ├─ !ok（source/target/pointer-unreadable）→ 'unknown'@preflight
   │      ★ 零写入：来源、目标、指针、日志全部原样（R6-04 / T72）
   └─ ok
2. txn = existing?.txn ?? newTxn()
3. ok = upsertMovingEntry({txn, kind:'move', from, to, digest: plan.digest,
                           attempts: (existing?.attempts ?? 0) + 1, phase:'planned',
                           degraded: plan.presentationDegraded, ts: now})
   └─ false → 'unknown'@journal  ★ 日志写不进就**不写目标、不碰指针、不删来源**（§9.3.6）
4. A：r = writeMarksRecord(to, plan, { txn, verify: true })
   ├─ !ok（unavailable / quota / capacity / too-large / guarded / verify-failed）
   │      → 'partial'@record（来源保留、hints 保留、回滚基准）
   └─ ok → verified = true
5. （verified）upsertMovingEntry({...entry, phase:'record-verified', degraded: plan.presentationDegraded})
   └─ 这一步失败**不影响正确性**（phase 只是提示），继续往下
6. B：if (!writePointer(to, plan.digest, pointerMeta)) → 'partial'@pointer
   ├─ 记录保持（它更完整），来源保留
   └─ ★ **本轮到此为止**：不再重试指针（R5-02），等下一次 `flush`
7. 保留检查：if (!plan.retention.complete) → 'partial'@record（**不应到达**：步骤 4 已拒写）
   └─ ★ R6-01：**不再看 `degraded`**。历史提示溢出到 carry 是"完整保留"，允许删来源
8. C：if (!deleteUnsavedMarks(from)) → 'partial'@source        （重试只补删除）
9. 收尾：把条目改写为 tombstone（`phase:'done'`；只保留最近 `MAX_DONE` 条）
   └─ 不是 `removeMovingEntry`：这条记录还要给"重启后回迁"当线索（R5-06 / R6-05）
10. port.replaceHints(plan.marks)；port.replaceAdoptedCarry(plan.carry)；→ 'done'
```

顺序里的五个"必须"：

- **预检在一切之前**（步骤 1 早于 3）：R6-04 的新增。`source-unreadable` / `target-unreadable` / `pointer-unreadable` 任一命中都**零写入**，因此不会出现"日志写了、目标没写、指针也写不了"的三重僵局（T72）。
- **日志在目标之前**（步骤 3 早于 4）：先写目标再写日志，崩溃就留下"目标已更新、来源仍在、没有任何线索"的孤儿态。先落日志的最坏情况是"日志说有迁移、实际没做"，读到目标指纹不符 → 重算重写，幂等无害。
- **A 与 B 必须分开调用，且各一次**（R5-02）：`writeMarksRecord` 不碰指针，`writePointer` 不碰记录。步骤 6 失败后**不得**在同一次调用里再写一次指针（T58）。
- **指针在删来源之前**（步骤 6 早于 8）：先删来源后写指针，一旦指针失败，用户重启既不会被提示、也找不到记录。
- **保留检查用 `retention`，不用 `degraded`**（R6-01）：这是本轮唯一被推翻的判据。

#### 9.3.4 `flushMigrationJournal`：唯一的重试引擎（R5-03 重写 · R6-06 修订）

```ts
/**
 * 阻塞原因：不是"谁拥有这个事务"，而是"当前 key 现在承担着什么"。
 * 每一个都对应一种"普通写入会毁掉数据或证据"的情形（R5-03）。
 * ★ R6-01：删除 `degraded-blocked`——它把"展示降级"当成了数据否决（见 §7.2）。
 */
export type MarksBlock =
  | 'source-of-pending-move'    // 本 key 是某条未完成迁移的 from：写它会改掉唯一副本
  | 'target-unverified'         // 本 key 是目标，但目标还不含本次迁移的内容
  | 'pointer-pending'           // 目标已验证，指针还没写好（digest 不符）
  | 'source-delete-pending'     // 目标与指针都好了，来源还没删掉
  | 'journal-cleanup-pending'   // 只剩把条目改写成 tombstone
  | 'journal-unavailable';      // 日志被旁置/重建过，或根本读不出来（R6-06）

export interface FlushResult {
  status: 'idle' | 'completed' | 'blocked';
  /** 与当前 key 相关、且仍未收尾的原因（去重；顺序 = 危险程度）。 */
  blocks: MarksBlock[];
  /** 日志处于 journal-quarantined（旁置+重建过）：迁移停摆，**交付记录禁写**。 */
  journalQuarantined: boolean;
  /** 日志不可用（unavailable / version 不认识 / 重建失败）：迁移停摆。 */
  journalUnavailable: boolean;
  completed: number;
  /** 本轮被判为 superseded 的条目数（诊断）。 */
  superseded: number;
  reason?: 'storage-unavailable' | 'journal-unreadable' | 'retry-budget' | 'rebuild-failed';
}

export function flushMigrationJournal(
  currentKey: string,
  ctx: { state: WorkspaceState; port: MarkHintPort },
  options?: { force?: boolean },
): FlushResult {
  const moving = readMoving();

  /* ── ① 日志的六种状态（§4.5.1）。三种"读不懂"都要旁置+重建，且**都要读回验证** ── */
  if (moving.kind === 'unavailable') {
    return blocked('storage-unavailable', { journalUnavailable: true });
  }
  if (moving.kind === 'invalid') {
    if (moving.reason === 'version') {
      return blocked('journal-unreadable', { journalUnavailable: true });
    }
    const rebuilt = quarantineAndRebuildVerified(moving.raw);      // ★ R6-06：有返回值
    if (!rebuilt.ok) {
      // 旁置失败 / 重建写入失败 / 读回不符 → 与"读不出来"同处置：**零写入**
      return blocked('rebuild-failed', { journalUnavailable: true });
    }
    /*
     * ★★ R6-06 的核心：重建成功**不等于**原事务不存在。
     *   我们仍然不知道损坏的日志里有没有"来源已删、tombstone 未写"的事务，
     *   因此迁移停摆，且 `commit.txn !== null` 的记录禁止覆盖（writeMarksRecord 步骤 0b）。
     */
    return blocked('journal-unreadable', { journalQuarantined: true });
  }
  if (moving.kind === 'absent') {
    return { status: 'idle', blocks: [], journalQuarantined: false,
             journalUnavailable: false, completed: 0, superseded: 0 };
  }

  let completed = 0;
  let superseded = 0;
  const blocks: MarksBlock[] = [];
  const block = (b: MarksBlock): void => { if (!blocks.includes(b)) blocks.push(b); };

  for (const entry of moving.entries) {
    if (entry.phase === 'done' || entry.phase === 'superseded') continue;   // 线索/终态，不是待办
    const mine = entry.to === currentKey;                 // 我是目标 → 可以重算
    const outgoing = !mine && entry.from === currentKey;   // 我是来源 → 只能收尾
    if (!mine && !outgoing) continue;                      // 与当前工作区无关

    /*
     * `current` = 这一轮之后该条目的事实。重算会改写 digest/attempts，
     * 后面的阶段必须读 `current`：用旧值会让"上一轮溢出、这一轮已清白"的条目永远删不掉来源。
     */
    let current = entry;

    const target = readUnsavedMarks(entry.to);
    if (target.kind === 'unavailable' || (target.kind === 'invalid' && !target.writable)) {
      block(mine ? 'target-unverified' : 'source-of-pending-move');
      continue;
    }

    /* ── 被更新的事务接管了吗（§9.3.2 的 superseded 判据） ───────────────── */
    const takenOver = target.kind === 'present' && (target.commit?.txn ?? null) !== null
      && target.commit?.txn !== entry.txn
      && moving.entries.some((e2) => e2.txn === target.commit?.txn && e2.from === entry.to
                                     && e2.phase !== 'superseded');
    if (takenOver) {
      upsertMovingEntry({ ...entry, phase: 'superseded' });
      superseded += 1;
      continue;
    }

    let verified = verifyDelivery(entry, target);          // ★ R6-01/02：唯一完成判据

    if (!verified && mine) {
      if (entry.attempts >= MAX_ATTEMPTS && !options?.force) {
        block('target-unverified');
        continue;
      }
      const planned = planMarksMigration({
        from: entry.from, to: entry.to, state: ctx.state, port: ctx.port, entry,
      });
      if (!planned.ok) { bumpAttempts(entry); block('target-unverified'); continue; }

      const next = { ...entry, digest: planned.plan.digest, attempts: entry.attempts + 1,
                     degraded: planned.plan.presentationDegraded, phase: 'planned' as const };
      if (!upsertMovingEntry(next)) { block('target-unverified'); continue; }   // 日志写不进 → 中止
      current = next;

      // A：只写记录
      const r = writeMarksRecord(entry.to, planned.plan, { txn: entry.txn, verify: true });
      if (!r.ok) { block('target-unverified'); continue; }   // 来源保留（capacity / quota / guarded 同处置）
      verified = true;
      ctx.port.replaceHints(planned.plan.marks);
      ctx.port.replaceAdoptedCarry(planned.plan.carry);
      upsertMovingEntry({ ...current, phase: 'record-verified' });   // 尽力而为，失败不影响正确性
    }

    if (!verified) { block(mine ? 'target-unverified' : 'source-of-pending-move'); continue; }

    // B：指针，**本轮最多一次**，且必须读回 digest（R6-03）
    const targetDigest = (target.kind === 'present' ? target.commit?.digest ?? null : null) ?? current.digest;
    if (targetDigest === null || !writePointer(entry.to, targetDigest, pointerMetaOf(ctx.state))) {
      block('pointer-pending');
      continue;
    }

    /*
     * ★ R6-01：这里**没有** `if (degraded) 不删来源`。
     *   理由：`degraded`（展示降级）为真只说明"有条目没进 marks"，而它们要么在 carry
     *   （有落盘副本），要么根本写不进来（`retention.lost > 0` → A 已 `capacity` 拒写）。
     *   也就是说：**能走到这一行，就说明该保的都保住了**，删除来源是安全的。
     *   R5 在这里用 `degraded` 否决删除，导致"溢出一次 = 永久阻塞 + 消费复活"（T74）。
     */

    // C：删来源
    if (!deleteUnsavedMarks(entry.from)) { block('source-delete-pending'); continue; }

    // 收尾：改写成 tombstone（不是删除条目）
    if (!upsertMovingEntry({ ...current, phase: 'done' })) { block('journal-cleanup-pending'); continue; }
    pruneDoneTombstones();
    completed += 1;
  }

  return {
    status: blocks.length > 0 ? 'blocked' : (completed > 0 ? 'completed' : 'idle'),
    blocks,
    journalQuarantined: false,
    journalUnavailable: false,
    completed,
    superseded,
  };
}
```

**为什么不再用 `owner`**（R5-03）：一个字符串只能表达"这是谁的 key"，表达不了"这个 key 现在承担什么"。R4 的 `owner` 只在"本 key 是目标"的分支里被赋值，于是 **outgoing（本 key 是 `from`）与降级两条路径的失败完全没有信号**——普通 autosave 照写，把唯一副本或提交证据覆盖掉。`blocks` 把情形显式列出，`writeMarksIfAllowed` 只看 `blocks.length > 0`。

**六种阻塞与"普通写入会毁掉什么"**：

| block | 当前 key 的角色 | 若此时照常写，毁掉的是 |
|---|---|---|
| `source-of-pending-move` | 某事务的 `from` | **唯一副本**（来源还没搬到目标，写它就是覆盖它） |
| `target-unverified` | 某事务的 `to`，但目标不含本次内容 | 下一次 `flush` 重算会把目标写成迁移集合；本次写入的条目会被静默折叠进去或丢失 |
| `pointer-pending` | 目标已验证、指针没写好 | **提交证据**（写记录会改 `commit.digest`，`record-verified` 再也认不出来） |
| `source-delete-pending` | 目标与指针都好了，来源没删 | 同上（改 digest → 来源永远删不掉，两条记录长期并存） |
| `journal-cleanup-pending` | 只剩 tombstone 没写 | 同上 |
| `journal-unavailable` | 日志失真（旁置过 / 读不出） | **可能是唯一副本的目标记录**：这一条不靠 `blocks` 拦，而靠 `writeMarksRecord` 步骤 0b 按 `commit.txn` 精确拒绝 |

**归属规则（"谁的活谁干"）**：

| 条目 | 当前 key | 能否重算 | 能做什么 |
|---|---|---|---|
| `to === currentKey` | 是（我是目标） | **能** | 全套：重算 → A → B → C → tombstone |
| `from === currentKey` | 是（我是来源） | **不能** | 仅在目标**已验证**时：B（写指针）→ C（删来源）→ tombstone |
| 都不是 | 否 | 不能 | 什么都不做（不计数、不涨 `attempts`） |
| `phase ∈ {done, superseded}` | 任意 | 不能 | 跳过（前者是线索，后者是终态） |

**outgoing 为什么也要阻断普通写入**：本 key 是 `from` 时，它的记录还是"尚未搬到目标"的那份数据。只要迁移没走完（目标未验证 / 指针未写 / 来源未删），写本 key 就等于**在搬迁途中改行李**——下一次 `plan` 读到的 `fromDisk` 已经是新内容，而目标里可能还是旧的，两边都对不上了。阻断的代价只是"这一轮标记不写"（内存 hints 仍在）。

#### 9.3.5 为什么重试必须"重算"，不能"重放"

R3 的日志只有 `{from, to}`，重试时只能重新 `plan`——但 R3 的执行顺序里 `plan` 只在**第一次**跑，后续重试入口并没有调用它。R4 把"重算"变成唯一路径，理由三条：

1. **正确性**：标记集合是 `state.tabs ∪ hints ∪ from 磁盘 ∪ to 磁盘` 的纯函数。重放一个旧快照会把"已经消费掉的条目"复活（违反 D04/I5），也会漏掉"这期间新变脏的标签"（违反 R4-03 的核心断言：A 只有磁盘历史 marks、没有内存 hints 时，重试必须**重新读 fromDisk**，否则只写当前 dirty + hints，历史全丢）。
2. **幂等性**：同一个 `(from,to)` 重算两次，只要来源没变，结果就相同（因此指纹相同、`setItem` 被"内容未变"跳过）。重放做不到幂等——它无法感知来源已经变了。
3. **可观测性**：每轮重算都会产出新的 `digest` 与 `counts`，因此"这一轮到底写了多少、少了多少"永远可查。

**为什么不用"持久化迁移计划"**（R4-03 要求评估）：

| 维度 | 持久化完整计划 | 重算（采纳） |
|---|---|---|
| 配额 | 计划 ≈ 一份完整记录（最多 896K），日志与目标同时达到峰值 = 双份；而 `localStorage` 总配额 5MB，还要分给 V1 与多个工作区 | 日志只有 `txn/from/to/digest/attempts`，≤ 32K |
| 崩溃恢复 | 计划是"生成那一刻"的快照；重放等于用一个过期真相覆盖当前真相（复活的条目、漏掉的新脏标签） | 每轮都是当前真值 |
| 跨进程语义 | 计划与派生它的 `state` 绑定，重启后 `state` 已变（项目可能被移除、模式可能切换） | 无绑定 |
| 失败判定 | "计划过期"无法判定，只能盲重放 | 天然只需要"目标指纹是否等于本轮计划" |
| 实现面 | 需要计划版本、计划校验、计划与状态的兼容性判定 | 一个纯函数 |

结论：**否决持久化计划**。日志只存"事务身份 + 最近一轮的目标指纹 + 尝试次数"，其余全部现算。

#### 9.3.6 日志写入失败、tombstone 与容量（R5-06 / R5-07 / R6-05）

日志是唯一能跨重启证明"这次迁移做过什么"的东西。因此：

1. **任何写日志失败都必须中止迁移**：不写目标、不写指针、不删来源。`upsertMovingEntry` 返回 false 的原因（`unavailable` / `quota` / 读到不可写 `invalid` / 已满且腾不出位）在调用方是**同一处置**。
2. **条目淘汰只淘汰安全的**（`MAX_MOVING = 16`）：
   - 淘汰顺序：`phase:'superseded'`（终态，最旧优先）→ `phase:'done'`（tombstone 最旧）→ `phase:'blocked'`；
   - **不得**淘汰 `phase:'planned'` / `record-verified` 的条目——它们代表"目标还没写或证据还没用掉，来源可能是唯一副本"；
   - **`MAX_DONE` 是 `MAX_MOVING` 的子预算**：tombstone 单独受 `MAX_DONE = 12` 约束（`pruneDoneTombstones()`），因此"长链"永远不会把待办挤出去；
   - 腾不出位置 → 返回 false → 迁移中止（来源仍在，下个会话重来）。
3. **tombstone 保留 12 条（R6-05 的关键修正）**：`phase:'done'` 的条目按 `ts` 淘汰最旧，保留最近 `MAX_DONE = 12` 条。R5 的 2 条只够"一跳"，`A → B → C` 后回到 A 时最早的那条已被淘汰，链断在起点 → **认不回任何东西**。12 条按"每次身份变化一次"计，覆盖任何现实序列（`MAX_CHAIN = 12` 与它一致：链的最大跳数不能超过能记住的跳数）。
4. **日志自身超长**（> `MAX_MOVING_LENGTH`）→ `readMoving()` 返回 `invalid/too-large`，按 §4.5.1 的处置：**旁置 + 重建 + 双读回验证**；任一失败 → `journalUnavailable`（零写入）。宁可停摆，也不丢数据键。
5. **同 `(from,to)` 去重**：`upsertMovingEntry` 按 `(from,to)` 覆盖，不新增；`txn` 沿用已存在条目的（事务身份不因重试改变）。

三个辅助函数（只在存储层内部使用，不导出给 UI；**签名是 R6-06 的修正重点**）：

```ts
/** 把读不懂的日志原文旁置到 `unsaved:moving:corrupt`（已存在则不覆盖），**写后读回比对**。 */
export function quarantineMoving(raw: string): { ok: boolean; reason?: 'unavailable' | 'quota' };

/** 重建空日志：写入 + 读回（必须 `present` 且 `entries.length === 0`）。 */
export function rebuildMovingFromScratch(): { ok: boolean; reason?: 'unavailable' | 'quota' | 'verify-failed' };

/** 旁置 + 重建的合体，供 flush 一次调用；两步都验证通过才 `ok`。 */
export function quarantineAndRebuildVerified(raw: string):
  | { ok: true }
  | { ok: false; stage: 'quarantine' | 'write' | 'verify' };

/** 只保留最近 MAX_DONE 条 `phase:'done'`；返回被淘汰的条数（诊断）。 */
export function pruneDoneTombstones(): number;
```

**为什么三个函数都必须有返回值**（R6-06）：R5 的 `quarantineMoving(): boolean` 与 `rebuildMovingFromScratch(): void` 让调用方**无法区分**"重建成功"与"重建失败"。失败时的表现是"日志看起来是空的"——于是 `flushMigrationJournal` 返回 `idle`，普通写入照常覆盖，而日志里原本记着的待办从此不存在。**读回验证 + 返回值**是唯一能把"我以为写进去了"变成"我确认写进去了"的手段（F14：`setItem` 成功不等于读得到）。

#### 9.3.7 阶段与日志一致性（R5-07 · R6-06 修订）

三个问题各有一句话的答案：

1. **flush 写完目标后是否必须更新 `record-verified`？** —— **不是必须**。正确性只依赖 `verifyDelivery` 这一次比对；`phase` 是提示（I30）。所以要"尽力更新"（一次 `setItem`，失败就继续），但**不得**因为更新失败而把这一轮判成失败，也不得因为 `phase === 'planned'` 而重写一份已经验证过的记录。
2. **invalid 日志到底重建还是停止？** —— **分三类**：`parse` / `shape` / `too-large` → 旁置+重建（**均读回验证**），成功后进入 `journal-quarantined`（迁移停摆、交付记录禁写），**不是**"照常继续"；`version` → 停（不可写、不可删、不可重建）；`unavailable` → 停（每轮重试读取）。
3. **`journal-quarantined` 与 `journal-unavailable` 的差别是什么？** —— 前者"原文已安全保存、我们知道它不可信"；后者"连读都读不了 / 无权解释 / 重建失败"。**两者的写入禁令相同**（迁移停摆 + `commit.txn !== null` 的记录禁写）；差别只在 NOTICE 措辞与是否每轮重试读取。R5 把前者写成"继续"，是本轮要修的核心（§4.5.1）。

**唯一线索怎么保**：`quarantineMoving(raw)` 把原文写进 `unsaved:moving:corrupt`（已存在则不覆盖，保留最早样本），并**读回比对**。这是"读不懂但可能有用"的唯一去处；也是 T66 断言的对象——**来源记录不得因为日志损坏而被删除**。

#### 9.3.8 R5 / R6 要求逐个回答

| 问题 | 答案 |
|---|---|
| 目标记录成功、指针失败怎么办？ | `blocks` 含 `pointer-pending`：记录**已验证**，来源不删、日志保留；**本轮不再写指针**；下一次独立 `flush` 才补指针，然后删来源、写 tombstone（T46 / T58） |
| 记录写失败（配额/不可用/容量）怎么办？ | 目标可能一个字都没写；来源、hints、日志全部保留；下一轮 `flush` **重新 plan**（重读 `fromDisk.marks` + `toDisk.marks` + 当前 dirty/hints），而不是重放上次集合（T47） |
| 指针成功、来源删除失败怎么办？ | `blocks` 含 `source-delete-pending`；重试只做 `deleteUnsavedMarks(from)`；目标不重复添加（内容未变时 `wroteRecord === false`） |
| 目标本来就有记录（B1）怎么办？ | 迁移集合里本来就有 `toDisk.marks`（R5-01）；"目标存在"**不再**被当作完成证据，必须 `verifyDelivery`（T45 / T56 / T67） |
| 新旧两个记录同时存在怎么办？ | 允许的中间态。读侧只认 `unsaved:<当前key>`，不会重复提示；日志保证最终删除。**不得**为了"消掉重复"去删目标 |
| 当前 key 已经变化，但迁移未完成？ | 新 key 触发新 `plan`（基准是上次**有效** key）；旧条目若 `to` 已是别人的 key，本会话只做"已验证 → 收尾"，否则留给那个 key 的会话（本 key 的普通写入被 `source-of-pending-move` 阻断） |
| **`degraded` 时如何收尾？**（R6-01 推翻 R5） | **照常收尾**：`degraded` 只说明"展示不完整"，溢出条目已在 `carry` 里（`retention.complete === true`），因此删来源、写 tombstone 都是安全的。R5 的"不删来源 + `blocked`"会造成永久阻塞与消费复活，已删除 |
| 事务未完成时普通 autosave 会不会覆盖？ | **不会**：`blocks` 非空即跳过本轮标记写入（§9.3.4），记录逐字节不变（T59 / T60） |
| 页面关闭时如何处理？ | `pagehide` → `autosave.flush()` → `write()` → `marks?.()` → `flushMigrationJournal()`，**同步**完成（storage 是同步 API），不需要 `beforeunload` 异步技巧 |
| 下次普通 autosave 如何触发重试？ | 每次 `write()` 先 `flushMigrationJournal`；失败时 Provider 额外 `schedule()` 一次；`attempts` 落盘，达到 `MAX_ATTEMPTS=5` 后只在 key 变化 / 结构操作 / `pagehide` / 重启时以 `force` 再试 |
| 重启后如何识别未完成迁移？ | 读 `unsaved:moving`：我的 `to` → 按 `verifyDelivery` 重算/重写；我的 `from` → 目标已验证则收尾，否则等目标会话；`parse/shape/too-large` → 旁置+重建 → `journal-quarantined`；`version` / `unavailable` → **什么都不做**（T55 / T66 / T69） |
| 重启后数据在旧 key、当前 key 是原身份，怎么办？ | 沿日志的链走（`resolveChain`），每一跳按 `done` / 交付证据验证，认领**终端**记录；没有链或链断在起点就**不认领**（T63 / T64 / T70） |
| **交付证据失效了怎么办？**（R6-02 新增） | 目标被普通写入改成 `txn: null` 且内容不符 → `verifyDelivery` 为 false → **不删来源、不认领**，`attempts` 递增，达上限后 `blocked`。数据仍在 `from`，代价是"这次少提示一次"（T67 的反向断言） |
| **日志重建失败怎么办？**（R6-06 新增） | `journalUnavailable = true` → 迁移停摆 + `commit.txn !== null` 的记录禁写（`'guarded'`）；下一轮重试旁置/重建。**不得**返回 `idle` 后继续覆盖 |
| **`MAX_DONE` 不够长怎么办？**（R6-05 新增） | `resolveChain` 超出 `MAX_CHAIN` 或链在断点处停止 → 认领**已验证前缀的端点**；前缀为空则不认领。不宣称没有证据的链仍能恢复 |

### 9.4 三个桶（含 carry）（R3-08 + R4-04）

| 桶 | 判定（`partitionMarks` 的输出） | 处置 |
|---|---|---|
| 可迁移（`eligible` → `marks`） | 与当前 `workspaceMode` 匹配且项目仍存在 | 写目标键的 `marks`，进入提示集合 |
| **暂存（`mismatch` → `carry`）** | 身份有效但与当前模式不匹配（如 Multi 里的 `null` 条目） | 写目标键的 `carry` 段；不提示、不计 `draftsPending`；**不删** |
| 必须丢弃（`drop`） | `projectId` 非空但已不在 `state.projects`（项目被移除），或路径非法 | 不写；随来源键删除 |
| 暂不能确认 | `next` 为 null / 非法 | 原地保留（不迁移、不删除），基准不动 |

迁移路径上"必须丢弃"的条目**不会立刻消失**：它们仍在 `from` 键里，只有 `degraded === false`（即没有任何条目被挤出目标）时才会随 `deleteUnsavedMarks(from)` 一起消失。这条把"项目被移除 → 标记可以丢"与"有历史提示被挤出 → 来源必须留"两个判据分开，不会互相污染。

### 9.5 A、B 两个项目各有提示，移除 A 后 B 怎么办

- 新 key = `sha256(B 的 canonicalRoot + rootToken)`；`marks` 只留 B 的条目；
- 写 `unsaved:<新 key>`（含 A 的条目按模式分流后的 carry）→ 指纹验证 → 指针读回 → 删 `unsaved:<旧 key>` → `replaceHints(B 的 marks)`；
- **B 的提示完整保留**（含下次启动的 DR-01 跳过），A 的消失。

丢弃 A 是安全的：移除项目会被 `localRemovalBlockers` 挡住（`DocumentActionsContext.tsx:999`），前提正是"该项目下有未保存 buffer"。所以移除成功时，A 的标记必然只是历史提示。

**记录被丢弃时（`identitySync.onDropRecord`，`DocumentActionsContext.tsx:955`）**：那条路径只清 V1 记录（`store.clear`）。**不要把 `clearUnsavedMarks` 挂在它上面** —— `refresh` 的顺序是 `onDropRecord(旧 key)` → `onWorkspaceKey(新 key)`（`workspace-identity-sync.ts:205-206`），先删标记会让随后的迁移读到空，A 的提示凭空消失。正确做法是让迁移的 `deleteUnsavedMarks(from)` 承担清理；`clearUnsavedMarks` 只用于"用户显式清空整个工作区"这一类**不可恢复**动作，并且必须与 `store.clear` 同一拍（先清 V1、再清标记，顺序不影响正确性）。

### 9.6 `projectId` 不复用 + 根生命周期（R3-05 重写）

**R1 的错误**：移除后同名同根重新添加会算回同一个 key。
**R2 的残留错误**：把"根暂时不可用"当成同一实例内可来回的抖动。

**真实规则（逐条带证据）**：

| 事件 | 代码 | 本进程内 | 进程重启后 |
|---|---|---|---|
| 根不可读 / 权限 / 重解析点 / 身份不支持 | `refreshEntry` → `downgrade`（`:513-515`、`:533-541`） | `UNAVAILABLE`，**永久**；`refreshEntry` 之后对它直接 return（`:510`）→ key 行固定为 `multi\0id\0unavailable` | `buildEntry` 重新 inspect（`:584-596`）；根回来了且身份一致 → ACTIVE，**key 回到原值** |
| `canonicalRoot` 变（根被换/移动） | `:518` | 同样永久降级 | 配置里的 identity 与当前不一致 → 仍 `UNAVAILABLE`（`:636-643`） |
| `rootToken` 变（同一路径重建） | `:522` | 同样永久降级 | 同上，仍 `UNAVAILABLE` |
| 检查函数抛异常 | `inspectProjectRoot` 不抛（`root-status.ts:50`） | 不存在 | 不存在 |
| 注入的 `inspectRoot` 抛 | `workspaceKey()` 整体 catch（`:991-993`） | **整个 key 变 `undefined`**（不是某个条目掉队） | 同上 |
| 删除项目后同名重加 | `issueProjectId`（`:694-708`） | 新 id `a-2`（`:377-378`、`:631`） | 同 |

**据此重写"key 会回到旧值"的场景表**：

| 场景 | 同一进程内 key 回到旧值？ | 重启后？ | 旧标记 |
|---|---|---|---|
| 删除 A 后同名同根重加 | 否（新 `projectId`） | 否 | 删除那一次迁移时丢弃；**永不复活** |
| 根暂时不可用（U 盘拔出、网络盘掉线、权限被改） | **否**（降级永久） | **是**（根回来后重新 ACTIVE） | 去程迁到 `…-unavailable` 键；回程靠 §5.5 的**日志 tombstone** 认领 |
| 根被替换（换成另一个目录 / 同一路径重建） | 否 | **否**（identity 不一致 → 仍 UNAVAILABLE） | 留在 `…-unavailable` 键，等用户把根放回；**不会误报** |
| 添加/移除后集合复原（id 未变） | 是 | 是 | 保留 |

**结论**：

1. 迁移仍然必须是"迁移"，不是因为"同名重加会回同一个 key"（假的），而是因为**集合复原**（用户加回同一个项目、移除一个只用过一次的项目）与**重启后的根恢复**（真实）。
2. 根降级是**一次性去程**，不会在同一会话里抖动 → R2 的"迁移两次小写入"应改为"一次去程 + 重启后一次回程"。
3. 也因此 §5.5 的**日志 tombstone** 是**必需**的，不是优化：没有它，回程时没有任何证据能指向 `…-unavailable` 那把键。

### 9.7 根被替换的误报风险（修正 R2 §9.5）

R2 说"无法区分根被替换与根暂时不可用后恢复"。**R3 修正**：这两者在**同一进程内根本不会混淆**（都是永久降级，key 都变成 `unavailable`），真正的混淆点只有**重启之后**：

- 根被换成另一个目录（同路径、`projectId` 未变、`rootToken` 变了）→ 重启时 `buildEntry` 比对配置里的 identity → **仍 UNAVAILABLE**（`:636-643`），所以**连 ACTIVE 都进不去**，标记停在 `…-unavailable` 键上，不会误报。
- 只有当**用户重新以同一路径添加项目**（新 grant 写回配置）时，`projectId` 才会变（F1）→ 新 key → 旧标记被 §9.4 的"项目已移除"桶丢弃 → 也不会误报。

因此 R2 的 P2 风险"可能对新根同路径文件误报"**应当降级**：真实的误报窗口需要"同一个 `projectId` 指向了不同目录"，而 Host 的两道身份比对（`canonicalRoot`、`rootToken`）在加载期与每次 `workspaceKey()` 都会拦住它。剩下的唯一情形是**用户手工改配置文件里的 `rootDir` 同时保留 grant**，属于人为篡改，按 §4.5 的 fail-closed 处理（读回校验不含 rootDir，无法阻止；登记为 P3）。

### 9.8 为什么 `replaceHints` 必须是替换

`carryOver`（`workspace-persistence.ts:261-278`）会把 `hints` 里"当前没打开"的条目写进下一次 V1 记录。若迁移用并集，被移除项目的提示会留在 `hints` 里 → 下次写入重新进入 V1 → 又被标记派生回 `marks`。**迁移等于白做，且被删项目的提示永久复活。**

反过来，"替换掉的内存提示会不会丢数据"？不会：标记每次都由 `state.tabs`（当前真实脏状态）∪ `hints` 重算；当前仍打开的脏标签永远由 `state.tabs` 补回来，被替换掉的只可能是"历史上脏、当前没打开"的条目——这批条目正是 `readUnsavedMarks(from)` / `readUnsavedMarks(to)` / 绑定 `from` 的 unclaimed 的内容，已并入 `plan.marks` 或 `plan.carry`。

**R3 的补充**：`replaceHints` 只能在目标**写入并验证**之后调用；`record` 阶段失败时**必须保留旧 `hints`**（否则内存比磁盘更新，用户会看到提示消失而记录还在）。
**R4 的补充**：`replaceHints` 与 `replaceAdoptedCarry` 必须**成对**调用——只替换 hints 不替换 carry，会让"回流到 carry 的条目"在内存里既不在 hints 也不在 adoptedCarry，下一轮就凭空消失（§7.4 第四行）。

### 9.9 D05 要求核对

| 要求 | 落实 |
|---|---|
| 分析五种身份变化 | §9.6（含根降级的永久性与重启回迁） |
| 不简单清空旧集合 | 迁移（§9.1） |
| A 移除后 B 保留 | §9.5 |
| 区分三个桶 | §9.4（+ carry） |
| 身份未完成不写错 key | §9.1 ① + `writeMarksIfAllowed` ② |
| 基准不被 null 覆盖 | §9.1 `lastValidKeyRef` |
| 迁移来源含 hints | §9.2 ④ |
| 失败不丢旧数据 | §9.3 状态机 + §11.3 |
| `projectId` 不复用 | §9.6 |
| 来源含当前脏标签（R3-02） | §9.2 ③ |
| 来源含目标已有记录（R3-03） | §9.2 ② |
| 失败可重试且跨重启可完成（R3-04） | §9.3.4 `flush` + §6.3 三个入口 |
| 根生命周期正确（R3-05） | §9.6 |
| 模式过滤正确（R3-08） | §7.3 / §9.4 |
| **完成判据是内容指纹**（R4-01） | §9.3.1 / §9.3.2 / I12 |
| **指针可重试且读回验证**（R4-02） | §9.3.3 步骤 6 + §9.3.4 |
| **重试必须重算**（R4-03） | §9.3.4 / §9.3.5 |
| **carry 随迁移搬运**（R4-04） | §9.2 ⑦ + §9.3.3 步骤 10 |
| **unclaimed 绑定 from**（R4-06） | §9.2 ⑤⑥ `ownsBatch` |
| **日志写不进就中止**（补充复核） | §9.3.6 |
| **两侧磁盘 marks 都进来源**（R5-01） | §9.2 `historicalAll` 前两项 + T56 / T57 |
| **A 与 B 各一次**（R5-02） | §9.3.3 步骤 4 / 6 + §9.3.4 |
| **未完成事务阻断普通写入**（R5-03） | §9.3.4 `blocks` + §6.2 |
| **容量不足整次拒写**（R5-04） | §4.3 方案 C + §9.3.3 步骤 4 |
| **phase 只是提示**（R5-07） | §9.3.2 末段 + §9.3.7 |
| **tombstone 作为回迁线索**（R5-06） | §9.3.3 步骤 9 + §5.5.2 |
| **展示降级不再否决删除**（R6-01） | §7.2 `retention` + §9.3.3 步骤 7（已删）+ §9.3.4 注释 |
| **交付证据唯一**（R6-02） | §5.5.2 `verifyDelivery` + §9.3.2 第 3 行 |
| **消费不复活**（R6-01 / I24） | §9.2 `fromSuppressed` |
| **多跳链**（R6-05） | §5.5.3 `resolveChain` + §9.3.6 第 3 条 |
| **重建有返回值且读回验证**（R6-06） | §4.5.1 + §9.3.6 三个辅助函数 |
| **逐字节稳定**（R6-07） | §4.2.3 `buildRecord` + §4.4 `needWrite` |

---

## 10. 过期清理（D02 · R3-01 / R3-04）

### 10.1 三态判定：Legacy 与 Multi 统一

```ts
export type MarkTarget = 'present' | 'absent' | 'unknown';

export function classifyRestorablePath(
  state: WorkspaceState,
  path: string,
  projectId: string | null,
): MarkTarget {
  // ① 项目维度
  if (projectId !== null) {
    const project = state.projects.find((p) => p.projectId === projectId);
    if (!project) return 'absent';                    // 项目已移除（永久，F1：id 不会回来）
    if (project.status !== 'READY') return 'unknown'; // LOADING / UNAVAILABLE（暂时）
  } else if (state.workspaceMode !== 'legacy') {
    return 'absent';                                  // Multi 下不该有 null 项目（R3-08）
  }

  // ② 路径维度：两种模式**同一套**判据
  const dirKey = projectId ?? '';                     // Legacy 用 ''
  const nodes = projectId === null ? state.resources : (state.resourcesByProject[projectId] ?? []);
  if (findNodeByPath(nodes, path)) return 'present';

  const levels = state.treeByProject[dirKey];
  if (!levels) return 'unknown';                      // ★ 没有层表 ≠ 文件不存在（R2 核心）
  const parents = safePathSegments(path)?.slice(0, -1);
  if (!parents) return 'absent';                      // 非法路径（本来就不会入集）
  if (!branchFullyLoaded(levels, parents)) return 'unknown';  // 未展开 / 分页未完 / 加载中 / 失败
  return 'absent';                                    // 完整加载后仍找不到 → 确认不存在
}
```

`branchFullyLoaded`（`:230-239`）逐级要求 `status === 'ready' && nextCursor === null`，正好覆盖"未展开 / 分页未完成 / 加载中 / 加载失败"四种情形——它们全部返回 `false` → `unknown` → **保留**。

`project.status !== 'READY'` 也归一为 `unknown`：根降级是**永久**的（F5'），但"永久不可用"不等于"文件不存在"——用户完全可能把 U 盘插回来再重启。

### 10.2 清理必须同步 hints（R4 · carry 生命周期第三处）

```ts
// prune（Provider 侧，同步）
function pruneMarks(state: WorkspaceState, guard: () => boolean): void {
  if (!isWorkspaceKey(state.workspaceKey)) return;
  const record = readUnsavedMarks(state.workspaceKey);
  if (record.kind === 'unavailable' || !record.writable) return;      // ★ R4-08：读不出就不清
  const srcMarks = record.kind === 'present' ? record.marks : [];
  const srcCarry = record.kind === 'present' ? record.carry : [];

  const keptMarks = srcMarks.filter((m) => classifyRestorablePath(state, m.path, m.projectId) !== 'absent');
  const keptCarry = srcCarry.filter((m) => classifyRestorablePath(state, m.path, m.projectId) !== 'absent');
  const hints = restorer.unsavedHints();
  const keptHints = hints.filter((h) => classifyRestorablePath(state, h.path, h.projectId) !== 'absent');

  /*
   * ★ R4-04：早退条件必须**同时**看 marks / carry / hints。
   * R3 只比 marks 与 hints，于是"只有一条 carry 指向已删文件"时直接 return，
   * 那条 carry 永远清不掉（T50 / M36 的判别点）。
   */
  if (keptMarks.length === srcMarks.length
      && keptCarry.length === srcCarry.length
      && keptHints.length === hints.length) return;

  if (!guard()) return;                       // ★ 写入前复核（R8 保留，R3-01 前置退出）
  const written = writeMarksForAutosave(state.workspaceKey, {
    marks: keptMarks,
    carry: keptCarry,
    degraded: record.kind === 'present' ? record.degraded : false,
    counts: {
      dirty: 0, historicalIn: 0, historicalOverflow: 0,
      carried: keptCarry.length, notDisplayed: 0, notRetained: 0,
    },
  }, pointerMetaOf(state));
  if (!written.record.ok) return;             // 写失败：宁可保留（下一次再试）
  restorer.replaceHints(keptHints);            // ★ 两处同删（R4）
  restorer.replaceAdoptedCarry(keptCarry);     // ★ 三处同删（R4-04）
}
```

四条纪律：

1. `present` / `unknown` **一律保留**；
2. 只有磁盘写成功后才 `replaceHints` / `replaceAdoptedCarry`；写失败时磁盘与内存都保持原样（否则内存删了、磁盘没删 → 下次写入又写回来，且本次会话不再提示）；
3. **prune 也要处理 `carry`**（R3-08 新增）：carry 里的条目同样会指向已删除的项目/文件，不清理会永久累积；
4. **只有 carry 变化也必须写盘**（R4-04）：早退条件里的 `keptCarry.length === srcCarry.length` 就是这一条；少了它，T50 会红。

### 10.3 清理时机与接管退出（R3-01 + R4-07）

| 时机 | 是否清理 | 理由 |
|---|---|---|
| 恢复 `status === 'restored'`，`applyPanes` 之后、`settle` 之前 | **是** | 层表已加载、项目状态已确定 |
| **`applyPanes` 之后发现已被接管** | **否**（整条恢复路径提前退出） | 旧任务不得动新工作区的数据 |
| **`reclaimAbandoned` 返回后发现已被接管** | **否**（不发 restored、走 interrupted） | R4-07：回收本身是异步的，它期间用户仍可接管 |
| `ui-only / host-unavailable` | 否 | Host 不可用是暂时态 |
| `ui-only / workspace-mismatch` | 否 | 属于别的工作区 |
| `interrupted`（含 `restoreTabs` 阶段与 `applyPanes` 阶段） | 否 | 用户已接管，树可能不完整 |
| 启动分支 C（无记录） | 否 | 没连 Host、没有树 |

**R3-01 的实现**（不是"给 prune 传个 false 守卫"，而是**在调用 prune 之前就退出**）：

```ts
await applyPanes(snapshot, result, token, baseline);

if (!stillMine(token, snapshot)) {
  /*
   * 用户在这段 await 里接管了（noteInteraction 会 ++epoch，:876-878）。
   * ① 不 prune：pruneMarks 一行都不执行；
   * ② 不生成 restored：走既有 interrupted 语义；
   * ③ 不发成功 NOTICE：发的是 interrupted 的既有文案；
   * ④ 旧 View 回收**仍然执行**（见下，安全性有证明）；
   * ⑤ 终态用 seal（不是 release）。
   */
  const reclaim = await reclaimAbandoned(result.abandoned);
  return settleSuperseded(reclaim, snapshot, result);
}

deps.pruneMarks?.(deps.getState(), () => stillMine(token, snapshot));
const reclaim = await reclaimAbandoned(result.abandoned);

/*
 * ★ R4-07：回收是异步的（reclaimStaleViews 先等在途打开，再逐个 closeView）。
 *   它返回时用户可能已经接管 —— 此时**不能**再报 restored。
 *   注意：这里**不再**调用 reclaim（那会把刚完成的回收重做一遍，
 *   也会误关用户刚打开、还没进 keep 列表的 View）。
 */
if (!stillMine(token, snapshot)) {
  return settleSuperseded(reclaim, snapshot, result);
}

const restoredReport = emptyReport({ status: 'restored', /* … */ reclaim });
```

`settleSuperseded` 是两条退出路径**共用**的收尾（避免两处文案/字段漂移）：

```ts
function settleSuperseded(reclaim: ReclaimSummary | null, snapshot, result): RestoreReport {
  const interrupted = emptyReport({
    status: 'interrupted',
    reason: 'superseded',
    workspaceKeyMatched: true,
    uiRestored: true,
    tabsRequested: snapshot.tabs.length,
    tabsRestored: result.restored.length,
    draftsPending: result.draftsPending,
    skipped: result.skipped,
    reclaim,                       // ★ 已完成的回收结果**照实上报**，不隐藏
  });
  const next = { ...interrupted, notice: buildNotice(interrupted) };
  deps.dispatch({ type: 'NOTICE', message: next.notice });
  return settle(next, 'seal');
}
```

**R4-07 要求逐条对应**：

| 要求 | 落实 |
|---|---|
| 在 `reclaimAbandoned` **返回后**再次验证 | 第二次 `stillMine` 在 `await reclaimAbandoned(...)` 之后、`restoredReport` 之前 |
| 期间用户接管 → 不生成 restored | 走 `settleSuperseded` |
| 不派发 restored NOTICE | `settleSuperseded` 派发的是 `buildNotice(interrupted)` |
| 走 interrupted 终态 | `status:'interrupted'`、`reason:'superseded'` |
| 正确 seal | `settle(next, 'seal')`（`adoptPending` 时自动放开，见下） |
| 不破坏已完成的 View 回收 | `reclaim` 汇总原样带进报告，**不再调用**第二次回收 |
| 不影响用户刚打开的文档 | 不碰 `state.tabs`、不 `applyPanes`、不关任何 View |

**旧 View 回收为什么仍然安全**（不能因为怕就先删掉既有行为）：

- `reclaimStaleViews` 先 `await Promise.all([...inFlight.values()])`，把所有在途打开等干净（`open-document.ts:1036-1043`）；
- `keep` 列表按**全部实例**的 Host View 构建（`:1044-1048`），因此用户刚接管打开的那个 View 必在 keep 里，不会被关；
- 既有 `interrupted` 分支（`:803-823`）本来就这么做，注释写明"刚被用户接管打开的那个由打开路径自己回收，且它的新 View 在 keep 列表里"。

所以 R3-01 / R4-07 **照抄这个顺序**，不新增、不删除任何回收行为；R4 只增加"回收之后再看一眼"。

**gate 终态为什么必须是 `seal`**：

- `seal()` 在 `adoptPending === true`（用户已 `gate.adopt()`，`:1838`）时直接把门禁置 `open`（`workspace-write-gate.ts:95-106`，adopt 分支 `:98-103`）→ **接管后仍能正常保存**，行为不变；
- 在"代次过期但用户没接管"（例如另一轮 restore 已经 `hold()`）时，`seal()` 因 `state !== 'held'` 立即返回，**不会破坏新恢复持有的门**；
- **不得改用 `release()`**：`release()` 只在 `held` 生效，语义是"这次恢复成功了"，用它会在未来改动里悄悄放开旧记录。

### 10.4 不改的东西

1. `restoreTabs` 的 `skipped.reason` 仍是 `unsaved-changes`（`:543`），notice 文案不变；
2. V1 里的 `hadUnsavedChanges:true` 条目保持原样（DR-02 契约）；清理只作用于 marks；
3. 不因为 `file-missing` 去删（它被 `unsaved-changes` 前置分支遮蔽，本来就不能当信号）。

### 10.5 D02 要求核对

| 要求 | 落实 |
|---|---|
| 不依赖 `skipped.reason` | §10.1 独立判定 |
| 区分永久/暂时 | `absent` vs `unknown`（含项目 LOADING/UNAVAILABLE） |
| 不改 reason 与 notice | §10.4 |
| Legacy 三态 | §10.1 ② 统一判据 |
| hints 同步 | §10.2 |
| 接管后不清理（R3-01） | §10.3 提前退出（prune 不被调用） |
| carry 也清理（R3-08） | §10.2 第 3 条 |
| **只 carry 变化也要写盘**（R4-04） | §10.2 早退条件 + 第 4 条纪律 |
| **读不出就不清**（R4-08） | §10.2 第 2 行 |
| **回收之后再看一眼**（R4-07） | §10.3 第二次 `stillMine` + `settleSuperseded` |

---

## 11. 失败降级（R6）

### 11.1 失败矩阵

| 失败 | 影响 | 处置 | 后果 |
|---|---|---|---|
| `localStorage` 不可用（`getItem` 抛） | 标记读写全失效 | 读 → `unavailable`；写 → `{reason:'unavailable'}` | **零写入**：不删旧数据、不更新指针、不动日志；内存 `hints` 保留（本次会话仍提示）（T55） |
| `QuotaExceededError` | 本次未写 | `{reason:'quota'}` | 迁移中止、旧键保留、基准回滚（T25 / T47） |
| 序列化超 `MAX_MARKS_LENGTH` | `fitToBudget` 收缩后仍超 | `{reason:'too-large'}` | 不写半份、不删旧；脏标签在内存里不裁剪 |
| 条数 > `MAX_MARK_ENTRIES` | 只可能来自上游 bug | `{reason:'too-many'}` | **不截断**、旧记录保留、一次性 NOTICE（T42） |
| **carry 装不下（`notRetained > 0`）** | 无法全保住 | `{reason:'capacity'}`，**整次拒写** | 旧记录逐字节不变、指针不动、`hints` 不裁剪、**不报"已保存"**；一次 NOTICE（R5-04 / T61） |
| 历史提示 > `MAX_HINTS`（但仍能全保住） | **展示**降级：`degraded:true` + `notDisplayed:n` | 写成功 | 脏标签一条不少；溢出进 carry（**有副本**）；保留完整 → 迁移**照常删来源**（T52 / T74） |
| 指针写失败（迁移） | 记录已验证、指针没更新 | `blocks:'pointer-pending'` | 保留来源与日志；**本轮不再重试**；下一次独立 `flush` 只补指针（T46 / T58） |
| 指针写失败（普通 autosave） | 记录已写、指针旧了 | `pointer:'failed'` + 一次 NOTICE | **不是终态**：`pointer.digest !== commit.digest` 留在存储里，下一轮/启动/`pagehide` 自动修复（T68） |
| 指针写"成功"但读回不符 | 同上 | 同上 | 同上（`setItem` 不抛不等于写进去了） |
| 来源删除失败 | 两记录并存 | `deleteUnsavedMarks → false` | 日志保留，重试只补删除（T40） |
| 记录被写坏（parse/shape） | 读回 `invalid/corrupt` | 可重建；一次 NOTICE | 不抛异常；不静默（T55） |
| 记录版本不认识（`version`） | 读回 `invalid/version` | **不可写** | 保留原样，等更新的构建去读（T55） |
| 记录 `workspaceKey` 与请求键不符 | 读回 `invalid/identity` | **不可写、不可删** | 不是我们的记录（T55） |
| 指针指向无记录 | 读侧 `absent` | 不提示 | 无害；下一次写入重建 |
| Host 探测失败 | 身份不可确认 | 保留一切 | 不提示、不删除；`unclaimed` 视为 `null` → 隔离（T53）；**不认领**（T63） |
| 消费后写失败 | 提示可能复活 | 与 V1 写失败同级 | 内存已删、磁盘下次收敛 |
| 日志写不进（`upsert` false） | 迁移无法留证据 | **中止**：不写目标、不碰指针、不删来源 | 下一会话重来（§9.3.6） |
| **日志 parse/shape/too-large** | 读不懂，但可能记着待办 | **旁置到 `moving:corrupt` → 重建空日志 → 继续** | 线索保留、不阻塞（R5-07 / T66） |
| **日志 `version` 不认识** | 无权解释 | **硬停**：`journalUnavailable` | 不动日志、不迁移、普通写入也停 |
| **日志 `unavailable`** | 无法判断任何待办 | **硬停**：`journalUnavailable` | 不删来源、不改记录（T55 / T66） |
| **普通写入遇到 `blocks`** | 本轮不该写 | 跳过标记写入 + 一次 `notifyMarksDeferredOnce` | 记录逐字节不变，`hints` 保留（R5-03 / T59 / T60） |
| **日志旁置+重建成功**（`parse`/`shape`/`too-large`） | 原事务关系已不可知 | `journalQuarantined = true`；迁移停摆 | **交付记录禁写**（`'guarded'`）；普通记录照写；`moving:corrupt` 保留原文（R6-06 / T69） |
| **旁置或重建失败** | 连"有没有待办"都不可知 | `journalUnavailable = true` | **零写入**（记录/指针/日志全不动），下一轮重试（R6-06 / T69） |
| **交付证据失效**（目标被普通写入改写） | 无法证明"数据到了" | `verifyDelivery === false` → 不删来源、不认领 | `attempts` 递增至 `blocked`；数据仍在 `from`（R6-02） |

### 11.2 实现纪律

- 标记模块**不得抛出**：storage 调用全包 `try/catch`，通过返回值/四态表达；
- 标记模块**不得改变** `flush()` 返回值；
- 标记模块**不得**触发 `NOTICE`（唯一例外：§4.3 的"提示过多 / 超上限"、§6.2 的"未写入 / 已重建"、§9.3.6 的"日志写不进"，都是每工作区每会话一次）；
- 标记模块**不得**依赖 React / DOM / 计时器；
- 标记模块**不得**把 `unavailable` 折叠成 `absent`（`catch` 只允许产出 `unavailable`）。

### 11.3 部分成功的恢复策略（R6）

| 已发生 | 应对 | 重试做什么 |
|---|---|---|
| 日志已写、目标未写 | 保留 `from`、保留 `hints`、回滚基准 | **重算** + A 写记录（`verify:true`） |
| 目标已写（已验证）、指针失败 | 不回滚记录（它更完整）、保留 `from`、保留日志；本轮**不再写指针** | 只补 B（读回）→ C 删来源 |
| 目标与指针都成功、来源删除失败 | 保留日志 | 只 `deleteUnsavedMarks(from)` |
| 展示降级（历史提示溢出进 carry） | **照常收尾**：删来源、写 tombstone（`retention.complete === true`） | 无需重试（R6-01 推翻了 R5 的"永久阻塞"） |
| **容量不足（`notRetained > 0`）** | 整次不写；`from` 与 `hints` 全保留；`attempts` +1 | 每轮重算（用户关掉文件后条目数下降可能就装得下了）；不产生"部分写入" |
| 存储不可用 | 保留 `hints`（内存）与 `from`；基准回滚 | 每次 `write()` 尝试；不因失败清空内存；**不消耗** `attempts`（环境问题，不是迁移失败） |
| 日志写不进 | 保留一切，不推进 | 下次 `write()` / 重启再试 |
| **日志损坏（parse/shape/too-large）** | 旁置原文（读回比对）→ 重建空日志（读回验证）→ `journal-quarantined` | 迁移停摆；**交付记录禁写**；普通记录照写；下一轮不再重复旁置（§4.5.1） |
| **日志重建失败** | `journalUnavailable` | 零写入；下一轮重试旁置/重建（T69） |
| **普通写入被 `blocks` 挡住** | 本轮不写，`hints` 保留 | 下一次 autosave 再试（`flush` 通常已完成）；`pagehide` 时同样被挡 |

**重试预算**：失败后 Provider 立即 `schedule()` 一次；`attempts` **落盘在日志条目里**，达到 `MAX_ATTEMPTS = 5` 后停止自动重试（避免 400ms 空转），改为"key 变化 / 用户结构操作 / `pagehide` / 下次启动"四个入口（这些入口传 `force: true`）。落盘的理由见 §6.3：内存计数会在每次刷新后重新烧掉 5 次。

**基准回滚的边界**：`reason` 属于"记录没写成"（`unavailable` / `quota` / `capacity` / `too-large` / `guard` / `verify-failed`）或 `unknown` → 回滚 `lastValidKeyRef.current`；指针失败 / 来源删除失败 → **不回滚**（目标已验证，下一次 `plan` 会算出同一集合、同一指纹，写入被"内容未变"跳过，只是多一次 `getItem`）。

**R6 新增的两条恢复规则**：

| 情形 | 恢复方式 |
|---|---|
| 普通写入指针失败 | **不依赖任何记忆**：`pointer.digest !== record.commit.digest` 是存储里的事实，下一轮 autosave（`writeMarksForAutosave` 的第一步）/ 启动（第一次 `writeMarksIfAllowed`）/ `pagehide`（同一个 `write()`）都会先修它（T68） |
| 日志 `quarantined` | 迁移停摆到会话结束；交付记录被 `'guarded'` 保护；`moving:corrupt` 是唯一人工线索 |

---

## 12. 测试矩阵 T1–T75

### 12.1 原 T1–T22（保留，R2 语义不变）

| 编号 | 场景 | 关键断言 | 层 |
|---|---|---|---|
| T1 | 缺口 + 文档变脏 → 自动保存 | V1 记录 SHA 不变；标记含该条目；`flush()` 仍 `'skipped'`；`store.write` 0 次 | C/D |
| T2 | 新会话 `restore()` | 不发 `openDocument`；`reason === 'unsaved-changes'`；`draftsPending ≥ 1`；notice 含"未自动恢复" | 读 |
| T3 | 保存成功后（缺口仍在） | 标记条目消失；V1 记录逐字节不变 | 消费 |
| T4 | 同格两份脏 | 两条，顺序 = `state.tabs` 顺序 | 集合 |
| T5 | 只保存其中一份 | 另一份仍在 | 隔离 |
| T6 | 全程守卫 | V1 SHA 不变、`LAST_KEY` 不变、缺口期 `store.write` 0 次 | G 不退化 |
| T7 | 正常布局 | `flush() === 'written'`；恢复行为不变 | 不退化 |
| T8 | 指向已删除文件 / 已移除项目 | 清理后不再提示 | 清理 |
| T9 | 记录被写坏 | 整份视为空；不抛异常 | fail-closed |
| T10 | 摘要变化 | 旧键无残留 | 生命周期 |
| T11 | 无 V1 + 有指针 | 只读探测一次；匹配才 NOTICE；`SET_MODE`/`applyUi`/`openDocument` 均 0 次 | D01 |
| T12 | 提示 → 打开 → 保存 → 关闭 → 重启 | 不再提示；两处都无该条目 | 消费 |
| T13 | 恢复期 / 身份同步期 | 两处记录都不变；`flush() === 'held'` | 门禁 |
| T14 | Demo + 已有 Live 标记 | 标记记录不变（不得清空） | D06 ① |
| T15 | `workspaceKey === null` | 不写 `unsaved:null`；已有标记不变 | D06 ② |
| T16 | 添加项目 | 旧标记迁到新键；旧键删除 | 迁移 |
| T17 | 移除 A（B 有标记） | 新键只含 B；B 的条目字节不变 | 迁移 |
| T18 | 根被替换 | 显式键切换 + 迁移，不是直接认领 | 迁移 |
| T19 | 层表未加载 | `unknown` → 保留 | 清理 |
| T20 | 打开失败 / 保存 UNKNOWN | 不消费 | 消费 |
| T21 | 打开成功 CLEAN → 关闭 → 重启 | 不复活 | 消费 |
| T22 | 无 V1 + 有标记 → 启动 | 提示正确；不恢复布局；随后连接不清空（seed 生效） | D01 |

### 12.2 R2 新增 T23–T34（保留）

| 编号 | 输入 / 操作 | 预期结果 | 对应 |
|---|---|---|---|
| **T23** | `keyA`（有标记）→ `null` → `keyB` | 执行 `migrate(A→B)`；B 含 A 的条目；`lastValidKeyRef` 在 null 期间不变；A→null→A 为 `noop` | R1 |
| **T24** | Legacy 标记指向未展开目录 `sub/x.md` | `classifyRestorablePath === 'unknown'` 且保留；根层 `ready` + `nextCursor !== null` 同样 `unknown` | R2 |
| **T25** | 迁移时 `setItem` 抛 `QuotaExceededError` | `writeMarksRecord` 返回 `reason:'quota'`（迁移侧 `partial`@record）；旧键逐字节不变；`hints` 不变；基准回滚；不调用 `deleteUnsavedMarks` | R3 |
| **T26** | prune 后立即 `autosave.flush()` | 记录不含该条目；再次 flush 仍不含 | R4 |
| **T27** | 旧 V1 + 新 key；新 key 下 2 条标记 | `ui-only/workspace-mismatch`；notice 原句 + 追加"另有 2 个文件…"；旧 V1 逐字节不变；不 `applyUi`、不 `openDocument` | R5 |
| **T28** | V1 已有 24 条标签 + 另 3 条标记 | 标记记录 27 条；前 24 并入快照、后 3 进 `overflow`；`draftsPending` 计入；`tabIndex` 不受影响 | R6 |
| **T29** | 旧 V1 有 `hadUnsavedChanges:true`（未打开）+ 磁盘 marks 空；随后 key 变化 | 迁移来源含 `hints`；新键含该条目；`replaceHints` 后等于迁移集合 | R7 |
| **T30** | **直接调用 `pruneMarks` 端口**（不跑 `run()`），传一个恒 false 的守卫 | 不写盘、不 `replaceHints`、`deleteUnsavedMarks` 0 次 | R8 |
| **T31** | 删除 `a` → 同名同根重加 | 新 `projectId === 'a-2'`；新键下无旧条目 | R9 |
| **T32** | A 有标记、切到 B、再回 A 写空集合 | A 的记录删除；**指针仍指向 B**；B 完好 | R10 |
| **T33** | 路径 `buffer.md` / `content.md` | `hasForbiddenKey === false`；正常读写 | R11 |
| **T34** | 120 条最坏路径 | 序列化 < `MAX_MARKS_LENGTH`；`{ok:true}`；读回一致 | R12 |

> T30 的改法很关键：R3 新增了"接管后整条路径提前退出"（§10.3），如果 T30 仍走 `run()`，那么即使把 prune 的守卫删掉，T30 也会因为前置退出而变绿——**守卫就失去了判别力**。所以 T30 必须直接打端口。

### 12.3 R3 新增 T35–T44（R4 对 T39/T40/T42 的措辞收紧）

| 编号 | 输入 / 操作 | 预期结果 | 对应 |
|---|---|---|---|
| **T35** | `openViewInGroup` 用 deferred 挂起 → 启动恢复 → 用户打开别的文件（`noteInteraction` → `epoch++`）→ 释放 deferred | ① `pruneMarks` 调用次数 **0**；② 报告 `status === 'interrupted'`、无 `restored`；③ 派发的 NOTICE 是 interrupted 文案，不含"已恢复"；④ 新工作区的标记记录逐字节不变；⑤ `reclaimStaleViews` **仍被调用一次**（既有行为不退化）；⑥ gate 终态：若已 `adopt()` 则 `open`，否则 `sealed` | R3-01 |
| **T36** | `state.tabs` 里 2 条脏、400ms 定时器还没跑 → 立刻让 `workspaceKey` 变化 | 迁移后的目标记录含这 2 条；`from` 已删；V1 记录不受影响 | R3-02 ③ |
| **T37** | V1 里 2 条 `hadUnsavedChanges:true`；`restore()` 在 `connectLive()` 阶段被接管（`hints = []`、`pending = []`） | `unclaimedBatch()` 返回那 2 条且 `workspaceKey === snapshot.workspaceKey`；只有 `hadUnsavedChanges === true` 的进标记集合（同一记录里另 1 条 clean 条目**不**进）；迁移后不丢 | R3-02 ⑤ / R4-06 |
| **T38** | A 有标记 A1、B 有标记 B1；从 A 切到 B；`projectId` 都仍然存在 | 目标记录同时含 A1 与 B1，无重复；**来源删除失败时 `from` 仍存在**（模拟 `removeItem` 失败）；目标原有 B1 不丢 | R3-03 |
| **T39** | 目标记录写成功、指针写失败（`setItem` 对指针键抛一次）；**不改 workspaceKey** | ① 第一次返回 `blocks` 含 `pointer-pending`（`writePointer` 返回 false）；② 日志条目 `digest === 目标 commit.digest`；③ **不改 workspaceKey** 的前提下再触发一次 `flush({force:true})`（模拟 `pagehide`）→ 指针写入并读回成功；④ 之后才删 `from`；⑤ 全程目标记录**逐字节不变**（`wroteRecord === false`）；⑥ 本轮的 `setItem(pointer)` 调用次数 === 1 | R3-04 / **R4-02 / R5-02** |
| **T40** | 目标与指针都成功、`deleteUnsavedMarks(from)` 返回 false | `blocks` 含 `source-delete-pending`；`unsaved:moving` 保留该条目；重试后 `from` 被删、目标内容不变（不重复添加）；条目改写为 tombstone | R3-04 / **R6-08** |
| **T41** | 用真实 `project-runtime` + 注入 `inspectRoot`：① 根可用 → ② 根不可读（`UNAVAILABLE`）→ ③ 同一实例再问 key → ④ 根恢复后**新建 runtime**（同一 store）→ ⑤ 根换成另一目录后新建 runtime | ① key1；② key2 含 `multi\0id\0unavailable`；③ **仍 key2**（不自动恢复）；④ key 回到 key1；⑤ 仍 `UNAVAILABLE`、key3 ≠ key1 | R3-05 |
| **T42** | 六种输入：64 条 / 65 条 / 120 条 / 120 脏 + 1 历史（走 `planMarkSet`）/ 直接调 `writeMarksRecord` 传 > `MAX_MARK_ENTRIES` / `setItem` 配额失败 | 64、65、120 条 → 写成功且 `notDisplayed === 0`、`notRetained === 0`；**120 脏 + 1 历史** → `marks.length === 120`、第 121 条进 `carry`、`notRetained === 0`、`degraded === true`、恰好一次 NOTICE 且**不报"已完整保存"**；**直接传 513 条** → `reason:'too-many'` 且旧记录逐字节不变；配额失败 → 旧记录与 `hints` 都不变 | R3-06 / **R4-05** |
| **T43** | 旧 V1（key A）→ Host 返回 key B；`unsaved:B` 有 2 条 → 恢复进入 `workspace-mismatch` → 触发一次普通状态变化（autosave） | 旧 V1 逐字节不变；`unsaved:B` **仍有 2 条**；`hints` 含这 2 条；`pointer.workspaceKey === B`；随后打开其中一个且 CLEAN → 只剩 1 条 | R3-07 |
| **T44** | Legacy ↔ Multi 双向迁移：`unsaved:legacy` 有 2 条 null + 1 条 `project-a`；`unsaved:multi` 有 2 条 `project-a` + 1 条 null | Legacy→Multi：`marks` 含 2 条 `project-a`，`carry` 含 2 条 null，**Multi 里不出现 null 条目**；Multi→Legacy：反向；`hints` 与 `marks` 完全一致（不含 carry）；`draftsPending` 不计 carry | R3-08 |

> **T42 的措辞修正（R3 → R4 → R5）**：R3 同时要求 `dropped === 1` 和"第 121 条进 carry（没丢）"——自相矛盾：进了 carry 就没有"被丢弃"。R4 把计数拆成 `notDisplayed` / `notRetained` / `lost`；R5 进一步指出 `lost` 在**写入成功**的路径上恒为 0（因为 `notRetained > 0` 会整次拒写，见 §4.3 / T61），因此这里只断言前两个数。

### 12.4 R4 新增 T45–T55

| 编号 | 输入 / 操作 | 预期结果 | 对应 |
|---|---|---|---|
| **T45** | A 的记录有 A1；B 的记录**原本就有** B1。`runMarksMigration(A→B)` 在写完日志（`digest = d1`）、**尚未写目标**时崩溃；重启后 `currentKey === B`，触发 `flush` | ① 崩溃后立即断言：`unsaved:A` **仍存在且含 A1**（唯一副本没被删）；② `unsaved:B` 仍含 B1；③ `flush` 后目标含 A1 ∪ B1（无重复）、`commit.digest === 当轮计划指纹`；④ 指针指向 B；⑤ 之后才删除 `unsaved:A`；⑥ 日志条目被移除。**判别点**：若实现用 `target.exists` 判完成，第 ① 步就会红（A1 被当作"已迁移"删掉而目标里根本没有 A1） | R4-01 |
| **T46** | 目标记录 `setItem` 成功、指针 `setItem` 抛一次（只对 `unsaved:last`），`currentKey` 不变 | ① 首次 `writePointer` 返回 false（迁移侧 `blocks` 含 `pointer-pending`），且**读回目标记录的 `commit.digest` 已等于本轮计划指纹**；② 恢复存储后 `flush({force:true})`：先写指针并读回成功，**然后**才删 `from`，最后把条目改写为 tombstone；③ 全过程目标记录字节不变（`wroteRecord === false`）；④ 断言顺序：`deleteUnsavedMarks` 的调用**晚于**指针读回成功（用调用序列记录） | R4-02 |
| **T47** | A 只有**磁盘历史 marks**（2 条），内存 `hints` 为空、当前无脏标签。第一次目标写入因配额失败（`setItem` 对 `unsaved:B` 抛 `QuotaExceededError`）；恢复配额后第二次 autosave 重试 | ① 第一次：`reason:'quota'`、`unsaved:A` 不变、日志条目 `attempts === 1`；② 第二次：**重新 plan** → 目标含那 2 条历史 marks（不能只含"当前 dirty + hints"= 空集合）；③ `sourceCount === 2`；④ 之后删 A、写 tombstone。**判别点**：若重试重放旧计划或跳过 `fromDisk.marks`，目标会写成空记录或只有 dirty，第 ② 步红 | R4-03 / R5-01 |
| **T48** | 记录只有 `carry`（`marks: []`、`carry: [x]`），执行一次普通 autosave（无脏标签、无 hints） | ① 记录**仍然存在**且 `marks.length === 0`、`carry` 仍含 x；② 指针仍然指向该 key（`kind === 'present'`）；③ 不产生 NOTICE；④ `hints` 为空、`draftsPending` 不变 | R4-04 |
| **T49** | `unsaved:old`（指针指向它）有 2 条 marks + 1 条 carry；当前 key = `unsaved:new`（不存在任何记录）。触发 seed | ① `hints` 含那 2 条（`adoptMarkHints`）；② `adoptedCarry()` 含那 1 条（**不进 hints**）；③ 第一次 autosave 后 `unsaved:new` 的 `marks` 含 2 条、`carry` 含 1 条；④ 内存 `adoptedCarry()` 变空（`replaceAdoptedCarry`）；⑤ `unsaved:old` 仅在目标**指纹验证**之后才被删；⑥ 日志有一条 `kind:'seed'` 的条目并在收尾后消失 | R4-04 |
| **T50** | 记录有 `carry: [c1, c2, c3]`，其中只有 c2 指向的文件确认不存在（`classify === 'absent'`），其余 `unknown`；`marks` 为空 | ① prune **确实写盘**（早退条件不能只看 marks/hints）；② 写后记录仍存在、`carry === [c1, c3]`；③ c2 从 `carry` 与 `adoptedCarry` 中都消失；④ 不产生任何提示 | R4-04 |
| **T51** | 记录 `marks: [m1]`、`carry: [c1, c2]`；打开 m1 且 CLEAN → `consume(m1)` | ① 记录仍存在，`marks === []`、`carry === [c1, c2]`（不得因 marks 空而删记录）；② 指针仍指向该 key；③ `hints` 不含 m1；④ 再触发一次 autosave 后 `carry` 仍是 2 条（不被"空集合"抹掉） | R4-04 |
| **T52** | 五组输入：0 脏 + 96 历史；0 脏 + 97 历史；24 脏 + 96 历史；24 脏 + 97 历史；24 脏 + 120 历史 | ① 五组中**脏标签一条不丢**（`marks` 里全部存在）；② 历史提示进入 `marks` 的条数 ≤ `MAX_HINTS = 96`（0+97 → 96；24+97 → 96；24+120 → 96）；③ 第 97 条（及之后的）进入 `carry`；④ `notDisplayed` 与 `notRetained` **分开计数**（97 那组：`historicalOverflow = 1`、`notRetained = 0`）；⑤ `degraded === true` 且恰好一次 NOTICE；⑥ NOTICE 文案**不得**声称 carry 条目"仍会提示"（断言不含"仍会提示"、含"回到对应模式"）；⑦ `hints` 不含任何 carry 条目 | R4-05 |
| **T53** | 旧 V1（key A）含 2 条 `hadUnsavedChanges:true`；Host 返回 key B（`unsaved:B` 已有 1 条 B1）；恢复进入 `workspace-mismatch`；随后触发 B 的 autosave | ① `unclaimedBatch().workspaceKey === A`；② A 的 2 条**不进入** `unsaved:B`（B 的 `marks` 仍只有 B1）；③ B1 保留；④ `hints` 不含 A 的条目；⑤ `finalize('isolated')` 后 `unclaimedBatch().tabs` 为空；⑥ 再触发一次 autosave 仍然不含 A 的条目 | R4-06 |
| **T54** | 用 deferred 挂起 `reclaimStaleViews`：`applyPanes` 完成、第一次 `stillMine` 通过、`pruneMarks` 已执行；在 `await reclaimAbandoned(...)` 挂起期间用户打开别的文件（`noteInteraction` → `epoch++`）；释放 deferred | ① 最终报告 `status === 'interrupted'`（**不是** `restored`）；② 未派发含"已恢复"的 NOTICE；③ `reclaim` 汇总**照实带上**已完成的回收结果；④ `reclaimStaleViews` 只被调用 **1** 次（不得因第二次复检而重跑回收）；⑤ gate 终态：已 `adopt()` → `open`，否则 `sealed`；⑥ 用户刚打开的那个文档仍在（`state.tabs` 不被改动）；⑦ `pruneMarks` 在接管前已执行 1 次、接管后 0 次 | R4-07 |
| **T55** | 五种存储状态，逐个执行"读 → 一次 autosave → 一次迁移 attempt"：① `getItem(record)` 返回 `null`；② record 内容是坏 JSON；③ `getItem` 抛异常；④ `getItem(pointer)` 抛异常；⑤ `getItem(moving)` 抛异常 | ① `absent` → 正常新建；② `invalid/parse` + `corrupt:true` → 可重建、恰好一次"已重建" NOTICE；③ `unavailable` → **不写记录、不写指针、不改日志**（三条键字节不变）；④ 指针读 `unavailable` → 迁移不删来源、不写指针；⑤ 日志读 `unavailable` → `flush` 返回 `blocked`、什么都不做。额外断言：任何分支都**不得**抛异常；`readUnsavedMarks` 的 `catch` **不得**返回 `absent` | R4-08 |

补充断言（每条都要有）：

- T6 / 全部：标记写入**不得**改变 `flush()` 返回值；
- T23 / T25 / T47：迁移 `record` 阶段失败后**不**调用 `deleteUnsavedMarks`；
- T26 / T50：prune 写失败时 `hints` 与 `adoptedCarry` **不**改变（内存与磁盘同向）；
- T32 / T48 / T51：空集合写入**不得**无条件清指针，也**不得**在 `carry` 非空时删记录；
- T39 / T40 / T46：重试路径**不得**重复添加条目、不得清空目标、不得改目标字节；
- T45 / T46：`deleteUnsavedMarks(from)` 必须在"目标指纹验证 + 指针读回"之后；
- **T22 / T39 / T45：`flushMigrationJournal` 在"目标记录还不存在、`to` 恰好是当前 key"时必须真的去写，而不是"看到 `to` 是当前 key 就当作已完成"**；
- T42 / T52：任何失败分支都**不得**报告"已保存"；任何收缩都**不得**只报一个布尔；
- T44 / T48 / T52：`carry` 条目**不得**进入 `draftsPending`、`hints` 与 notice 的"仍会提示"措辞；
- T53：`workspace-mismatch` 分支的 `unclaimed` **不得**写进当前 key 的任何键；
- T54：回收之后接管 → **不得**产生 `status:'restored'`；
- T55：`unavailable` 时**零写入**（记录 / 指针 / 日志三条键字节不变）。

### 12.5 R3 文本中的自相矛盾（R4 逐条修正）

| # | R3 原文 | 矛盾 | R4 修正 |
|---|---|---|---|
| 1 | §7.3 末"carry 不参与 `unsavedMarksOf`" | 全文没有 `unsavedMarksOf`，只有 `collectMarks`（R3）/ `planMarkSet`（R4） | 改为"不参与 `collectMarkSources` 的 `dirty` / `historical`，也不进 `hints`"（§7.1 / §7.3） |
| 2 | T42 "`dropped === 1`" 且"第 121 条进 carry（没丢）" | 进了 carry 就不该算 dropped | 拆成 `notDisplayed` / `notRetained` / `lost`（§12.3 注 + §7.2） |
| 3 | §4.4 空集合"三种情形" | 没有 `marks` 空而 `carry` 非空的第四种，而那正是 carry 会丢的路径 | 四情形表（§4.4） |
| 4 | §10.2 prune 早退只比 `marks` 与 `hints` | `carry` 单独变化时不写盘 → 永远清不掉 | 早退条件加入 `keptCarry`（§10.2） |
| 5 | §5.5 指针认领 | 指针可能是**另一个工作区**的记录 → 污染（T53） | R4 改为「日志优先 + 子集判据」；**R5 进一步判定子集判据本身不可靠（F12），认领只认日志**（§5.5） |
| 6 | §7.1 `slice(0, MAX_MARKS)` | `MAX_HINTS` 从未被执行 | 预算移入 `planMarkSet`（§7.2） |
| 7 | §9.3 `if (target.exists)` | "目标本来就有记录"被当成迁移完成 | 内容指纹 + 阶段（§9.3） |
| 8 | §6.2 `pool = [...live.marks, ...stored.carry]` | seed 认领来的 carry 不在 `stored` 里，第一次写入就丢 | 加入 `adoptedCarry`（§6.2） |
| 9 | §2.5 只有 `applyPanes` 后一道复检 | `reclaimAbandoned` 期间接管无人拦 | 增加回收后的最终复检（§10.3） |
| 10 | §4.2 `{exists: boolean}` | 读异常 = 空集合 | 四态 `MarksRead`（§4.2.2 / §4.5） |
| 11 | §4.3 "脏标签 ≤ `MAX_TABS` = 24" | `MAX_TABS` 只约束持久化（F9） | 预算公式 `min(MAX_HINTS, max(0, MAX_MARKS - dirty))`（§4.3 / §7.2） |
| 12 | §9.3 状态表 "`record-written`：`writeUnsavedMarks` 返回 ok" | "ok" 只证明 `setItem` 没抛，不证明读得到 | `record-verified` 以指纹为准（§9.3.2） |

### 12.6 R5 新增 T56–T66

| 编号 | 输入 / 操作 | 预期结果 | 对应 |
|---|---|---|---|
| **T56** | A 的记录只有磁盘 `marks`（A1，2 条），内存 `hints` 为空、无脏标签；B 已有 B1（1 条）。执行 `runMarksMigration(A→B)` | ① 计划的历史候选含 A1 与 B1（`historicalAll` 长度 = 3）；② 目标记录 `marks` = A1 ∪ B1（3 条，无重复）；③ `sourceCount === 3`；④ `digest` 与"只写 B1"时**不同**；⑤ 删 A 之前目标已验指纹 | R5-01 |
| **T57** | 对同一 `(A→B)` 连续执行两次 `planMarksMigration`（第二次在第一次写入之后） | ① 两次 `marks` / `carry` 集合相同；② 两次 `digest` **完全相同**；③ 第二次 `wroteRecord === false`（内容未变）；④ 目标条目数不增长；⑤ `carry` 不重复 | R5-01 |
| **T58** | 迁移：记录写入成功，`setItem(unsaved:last)` 第一次抛错；`currentKey` 不变 | ① 首次返回 `blocks` 含 `pointer-pending`；② 目标 `commit.digest` 等于计划指纹；③ `unsaved:A` 仍存在；④ 日志条目仍存在（`phase` 为 `record-verified` 或 `planned`）；⑤ **本轮 `setItem(pointer)` 调用次数 === 1**（用计数存储断言）；⑥ 第二次独立 `flush` 才写成功并删来源 | R5-02 |
| **T59** | 当前 key 是某事务的 `from`，目标尚未验证；触发普通 autosave | ① 不调用 `writeMarksRecord`（或调用次数 0）；② `unsaved:<当前key>` **逐字节不变**；③ `hints` 不变；④ `blocks` 含 `source-of-pending-move`；⑤ 只发一次 `notifyMarksDeferredOnce` | R5-03 |
| **T60** | 当前 key 是目标，事务**交付已验证**但指针待修（`pointer.digest ≠ commit.digest`）；触发普通 autosave | ① 目标记录的 `commit.digest` **不变**；② 来源记录仍存在；③ `blocks` 含 `pointer-pending`；④ 本轮 `setItem(record)` **0 次**；⑤ 不产生"已保存"NOTICE。**R6-01 的补充断言**：把 `degraded` 置为 `true`、指针修好之后，同一场景**不得**再出现任何 block（迁移照常收尾，§9.3.4） | R5-03 / **R6-01** |
| **T61** | 200 条 dirty + 120 条历史（无迁移来源），执行普通 autosave | ① `planMarkSet` 的 `histBudget === 0`、`historicalOverflow === 120`；② `carryPool` 超过 `MAX_CARRY` → `notRetained > 0`；③ `writeMarksRecord` 返回 `capacity`，**`setItem(record)` 调用 0 次**；④ 旧记录逐字节不变；⑤ `hints` 未被裁剪；⑥ NOTICE 文案含"本次未能记录"，**不含**"已保存" | R5-04 |
| **T62** | 窗口 A 读到并计划写 E1；窗口 B 把同一键改成 E2；A 再次计划 E1 | ① A 读到 `raw === E2` → `needWrite === true`；② A 写入后存储内容 === E1；③ `wroteRecord === true`；④ 指针指向的记录**存在**且 `commit.digest` 与 E1 一致；⑤ 不得出现"A 返回成功但存储仍是 E2" | R5-05 |
| **T63** | A+B 移除 A（`unsaved:A+B` 仍在），迁移日志**为空**（或只有无关条目），指针指向 B；启动为 A+B | ① `seedSources` 的 `claims` 为空；② 不读 `unsaved:B` 的内容作为提示；③ `unsaved:B` 逐字节不变；④ 不发"另有 N 个文件未保存"；⑤ 指针不被改写 | R5-06 |
| **T64** | 同一 `projectId`、`rootToken` 不同：旧 key `K` 的日志里只有 `K → K'`（unavailable）或 `K → K'` 的 tombstone；启动 key 为 `K''`（同 id 不同根） | ① `entry.from === K` 不匹配 `K''` → `claims` 为空；② 指针即使指向 `K'` 也不采信；③ `unsaved:K'` 与 `unsaved:K''` 都不被删除；④ 不产生任何提示 | R5-06 |
| **T65** | 目标记录已验证（指纹相符），但日志条目 `phase` 仍为 `planned`；模拟重启后 `flush` | ① `flush` 判定 `verified === true`（**不重写记录**，`setItem(record)` 0 次）；② 写指针成功；③ 删来源；④ 条目改写为 `done`；⑤ 不因为 `phase === 'planned'` 而重算计划 | R5-07 |
| **T66** | 三种日志损坏：坏 JSON（`parse`）、结构不认识（`shape`）、超长（`too-large`）；每种都让 `unsaved:A` 存在且 `currentKey === B` | ① `moving:corrupt` 中保存了原文（首次）；② 重建后的日志为 `{entries:[]}`；③ `unsaved:A` **逐字节不变**（不因日志损坏被删）；④ 之后的新迁移能正常写入；⑤ 若存储不可用（`unavailable`）或 `version` 不认识：`journalUnavailable === true`，且 `unsaved:A`、`unsaved:B`、指针三者全部逐字节不变 | R5-07 |

补充断言（R5 部分）：

- T56 / T57：`sourceCount` **不得**被用作"已写入"的判据（断言 `deleteUnsavedMarks` 的调用点在指纹验证之后）；
- T58：同一轮 `writePointer` 调用次数 **≤ 1**（这是 M42 的判别点）；
- T59 / T60：被阻断的那一轮 `setItem(record)` 次数 **0**；
- T61：`setItem(record)` 次数 **0**，且不产生部分写入（`raw` 不变）；
- T62：跳过写入的唯一合法情形是"读到的 `raw` 与计划字符串逐字节相同"；
- T63 / T64：任何"认领"都必须能指到一条 `entry.from === 当前 key` 的日志；否则 `claims` 必须为空；
- T66：日志损坏不得导致任何**数据键**被删除或覆盖。

---

### 12.7 R6 新增 T67–T75

| 编号 | 输入 / 初始存储 | 操作顺序 | 预期结果（含失败时的字节断言） | 对应 |
|---|---|---|---|---|
| **T67** | `unsaved:A` = `{a1}`；`unsaved:B` = `{b1}`（`commit.txn === null`，普通写入留下的）；日志 = `[{txn:'mv1', kind:'move', from:A, to:B, digest:'d1', phase:'planned', attempts:1}]`（表示"打算搬但目标没写"） | ① 启动，`workspaceKey = A` → `seedSources(A)` | ① `verifyDelivery(entry, readUnsavedMarks(B))` **false**（B 的 `commit.txn` 是 null 且 `digest ≠ d1`）；② `seedSources` 返回 `ok:true` 但 `claims === []`；③ `hints` **不含 b1**（A 的提示里只有 a1）；④ `unsaved:B` 与 `unsaved:A` **逐字节不变**；⑤ `readPointer()` 的 `digest` 不变 | R6-02 |
| **T68** | `unsaved:K` = `{k1}`（`commit.digest = d1`）、指针 = `{workspaceKey:K, digest:d1}`；用计数存储让 `setItem(pointer)` **抛一次** | ① 一次普通 autosave（有脏标签 k2）→ 记录写成功、指针抛错；② 记录 `setItem(pointer)` 调用次数；③ 新会话重新构造（重新 `readPointer`）→ 触发一次 autosave | ① 第 1 轮 `pointer === 'failed'`，记录已含 k1+k2、`commit.digest = d2`，指针仍是 `d1`；② 第 1 轮指针 `setItem` 次数 **1**；③ 第 2 轮**先**修复指针（`writePointer(K, d2)` 成功并读回 `digest === d2`），且本轮 `setItem(record)` **0 次**（内容未变，`savedAt` 复用，R6-07 协同）；④ 全程 `unsaved:K` 在第 1 轮之后逐字节不变 | R6-03 |
| **T69** | `unsaved:moving` = 坏 JSON（`'{"entries": '`）；`unsaved:A` 存在（`commit.txn === 'mv1'`）；`unsaved:B` = `{b1}`（`commit.txn === null`）；`currentKey = B` | ① 第 1 轮 `flush`：旁置成功、重建写入**失败**（`setItem(moving)` 抛 `QuotaExceededError`）；② 恢复配额后第 2 轮 `flush`；③ 第 2 轮后触发普通 autosave | ① `moving:corrupt` 内容 **=== 原文**；② 第 1 轮 `journalUnavailable === true`、`blocks` 含 `journal-unavailable`（若相关）、`setItem(record)` **0 次**、`unsaved:A`/`unsaved:B`/指针 **逐字节不变**；③ 第 2 轮重建成功 → `journalQuarantined === true`，`status === 'blocked'`（**不是 `idle`**）；④ 第 3 步普通 autosave：`unsaved:B` 的 `commit.txn === null` → **允许写**；若把 B 的 `commit.txn` 设为 `'mvx'`，则返回 `'guarded'` 且 `setItem(record)` **0 次** | R6-06 |
| **T70** | 日志 = `[{from:A,to:B,phase:'done'},{from:B,to:C,phase:'done'}]`；`unsaved:A` / `unsaved:B` **均不存在**；`unsaved:C` = `{c1}`；`unsaved:D` = `{d1}`（与链无关，D 是另一个工作区） | ① 启动 `workspaceKey = A` → `seedSources(A)` | ① `resolveChain(A)` → `terminalKey === C`、`hops.length === 2`；② 认领 `c1` 进 `hints`，**不出现 d1**；③ `unsaved:D` **逐字节不变**；④ `claims === [{from:C, txn:…}]`（**一条**，不是两条）；⑤ 若删除 `B→C` 这条 tombstone（模拟淘汰）：`resolveChain` 停在 `B`，`unsaved:B` 不存在 → 认领为空，`unsaved:C` **不被读取、不被删除** | R6-05 |
| **T71** | 三组，`next = K`：① `unsaved:K` 的 `getItem` 抛异常；② `unsaved:K` 的 `version = 2`；③ `unsaved:K` 的 `workspaceKey` 是别的 key（`identity`）；同时日志里有一条 `from:J, to:K, phase:'done'`、`unsaved:J` 不存在、`unsaved:K` 若是 `present` 则含 `k1` | 每组：启动 `workspaceKey = K` → `seedSources(K)` | ① 三组全部 `ok:false`（`own-unreadable` / `own-locked` / `own-locked`）；② `hints` **为空**、`adoptedCarry` 为空（不得把不可读当空集合后又把 J 的数据认领进来）；③ `unsaved:K` **逐字节不变**（`unavailable` 组：连 `setItem` 调用 0 次）；④ `readPointer()` 不变；⑤ 不产生 `claims` | R6-04 |
| **T72** | `unsaved:A` 的 `getItem` **抛异常**（`unavailable`）；`unsaved:B` = `{b1}`；日志 = `[{from:A,to:B,digest:d1,phase:'planned'}]`；`currentKey = B` | ① `flush`；② 之后恢复存储，`currentKey = B` 再 `flush` 一次 | ① 第 1 轮 `planMarksMigration` 返回 `source-unreadable`；② **零写入**：`setItem` 总调用 **0 次**（记录/指针/日志三方都不动）；③ `unsaved:B`、`unsaved:A`（读到抛异常前后无法比较时用 raw 计数存储断言"没有写"）、指针、日志**均未改变**；④ `blocks` 含 `target-unverified`（本 key 是目标且未验证）；⑤ 第 2 轮恢复正常迁移 | R6-04 |
| **T73** | `unsaved:A` = `{a1}`（`savedAt = '2026-12-01T00:00:00.000Z'`、`commit.digest = d1`） | ① 用 `planMarkSet` 对同一集合规划两次（第二次在第一次写入之后）；② 比较两次 `buildRecord` 的 `encoded` | ① 两次 `digest` **相同**；② 两次 `encoded` **逐字节相同**（含 `savedAt`、`commit.txn`）；③ 第二次 `wroteRecord === false` 且 `setItem(record)` **0 次**；④ 若人为把存储里的 `marks` 顺序颠倒（内容集合相同、`digest` 相同、`raw` 不同）→ `needWrite === true`，**必须重写**（字节判据优先于指纹判据） | R6-07 |
| **T74** | A 有 97 条历史 marks（无脏标签、无 hints），`unsaved:B` 已有 `b1`；`currentKey` 从 A 切到 B | ① 迁移（97 条 → 96 进 marks + 1 进 carry）；② 第 1 轮指针失败；③ 用户打开并保存 `a1`（消费）；④ 第 2 轮 `flush` | ① 第 1 轮：目标 `marks.length === 96`、`carry.length === 1`、`retention.complete === true`、`presentationDegraded === true`；② 指针失败 → 来源**保留**；③ 第 2 轮：`verifyDelivery` 为真 → **删来源、写 tombstone**（`degraded` **不否决**）；④ 消费后的 `a1` **不在**目标里（`fromSuppressed` 生效，**不复活**）；⑤ `unsaved:A` 被删除；⑥ 日志条目 `phase === 'done'` | R6-01 |
| **T75** | `unsaved:A` 存在（1 条）；指针 = `{workspaceKey: B, digest: dB}`；`currentKey = A`，且本轮 `marks` 与 `carry` **都为空**（唯一一条被 consume 掉） | ① 普通 autosave（`writeMarksForAutosave`） | ① `unsaved:A` 被删除（`removeItem` + 读回 `absent`）；② **指针仍是 B**（`workspaceKey === B && digest === dB`，逐字节不变）；③ `setItem(pointer)` 调用 **0 次**；④ 随后 `currentKey` 变回 B 时，B 仍能被指针指出 | R6-03 |

补充断言（R6 部分）：

- T67：`phase === 'planned'` **不得**被当成"数据已到"（断言 `hints` 不含 b1）；
- T68 / T75：普通写入路径的指针 `setItem` 次数 **≤ 2**，且第 1 次只在"读到的指针 digest 与记录 digest 不符"时发生；
- T69：重建成功**不得**返回 `status: 'idle'`（断言 === `'blocked'` 且 `journalQuarantined`）；
- T70：一条链只产生 **1** 条 claim；不在链上的记录（D）**零读写**（用计数存储断言 `getItem`/`setItem` 次数）；
- T71 / T72：`unavailable` 分支 `setItem` 总次数 **0**；
- T73：`savedAt` 复用只在 `digest` 相同时发生（断言不同内容时 `savedAt` 变化）；
- T74：`degraded === true` 时**仍然**删除来源（这是与 R5 相反的唯一断言，必须显式写出）；
- T75：空集合**不得**抢全局指针。

### 12.8 R5 文本中的自相矛盾（R6 逐条修正）

| # | R5 原文 | 矛盾 | R6 修正 |
|---|---|---|---|
| 1 | §7.4 "`stored` 只有两个合法用途：取 `carry` 和验证写入结果" | §9.2 把 `fromDisk.marks` / `toDisk.marks` 当历史来源 | 禁令限定在**普通写入路径**，迁移路径必须读（§7.4 作用域表） |
| 2 | §9.3.3 步骤 7 "`plan.degraded` → 不删来源" | §4.3 说 `degraded` 是"展示降级"；§7.2 说 `notRetained > 0` 已整次拒写 | 删除该步骤的否决权，改用 `retention.complete`（§9.3.3 / §9.3.4） |
| 3 | §5.5.2 `other.kind !== 'present' → continue` | R4-01 已判定 `target.exists` 不是完成证据 | 改为 `verifyDelivery`（§5.5.2） |
| 4 | §5.5.2 `base = own.kind === 'present' ? … : 空` | I11 说 `unavailable` 禁止任何写入与推断 | `seedSources` 四态处理 + 四种 `SeedFailure`（§5.5.2） |
| 5 | §9.3.6 `rebuildMovingFromScratch(): void` | §4.5.1 要求"重建后继续"，但无法知道是否重建成功 | 返回 `{ok, reason}` + 读回验证（§4.5.1 / §9.3.6） |
| 6 | §4.5.1 "`parse`/`shape`/`too-large` → 旁置后重建，**然后照常继续**" | 旁置不证明原事务完成；目标可能是唯一副本 | 改为 `journal-quarantined`：迁移停摆 + 交付记录禁写（§4.5.1） |
| 7 | §4.4 步骤 1 `savedAt: nowIso()` | T57 ③ 要求 `wroteRecord === false`，而 `raw` 必变 | 内容相同时复用 `savedAt` / `txn`（§4.2.3） |
| 8 | §4.2 `MovingEntry.phase` 四值 | 无法表达"目标被更新事务接管" | 增加 `superseded`（§9.3.2） |
| 9 | §4.1 `MAX_DONE = 2` | §5.5.2 声称支持"重启后回迁"，两跳以上必断 | `MAX_DONE = 12` / `MAX_MOVING = 16` / `MAX_CHAIN = 12`（§4.1 / §9.3.6） |
| 10 | §6.2 "`pointer === false` → `notifyPointerRepairOnce`" | 没有任何重试判据；NOTICE 不承担恢复 | 指针携带 `digest`，修复由存储事实驱动（§4.2 / §6.2） |

## 13. 变异探针（M1–M57）

R1 的 14 个 + R2 的 8 个 + R3 的 10 个（M23–M32）+ R4 的 8 个（M33–M40）+ R5 的 8 个（M41–M48）全部保留；R6 新增 10 个（M49–M57，其中 T74 因有两个独立失败模式而拆出 M56b），一对一咬住 T67–T75。合计 **58** 个探针。

**R6 探针的一个额外纪律**：M49–M57 全部只改 `unsaved-marks.ts`（除 M52 需要改测试里的日志播种），**不得**触碰 `apps/shell` 的 React 层。理由是 R6 的八项修订都落在纯 TS 层（存储、计划、链解析），一旦需要改 React 才能变红，就说明判据被写进了 UI，那本身就是缺陷。

**纪律**：每个探针都要报告 BITTEN / SURVIVED，并给出变异文件还原后的 SHA-256（逐字节一致）。SURVIVED 必须如实记录原因，不得用"该分支是纵深防御"含混过去——只有能指出"哪个测试**本应**抓住它、为什么没抓住"时，才允许标注为"冗余探针"。

| 探针 | 变异 | 预期变红 |
|---|---|---|
| M1 | 删除 `marks?.()` | T1 T3 T4 |
| M2 | `marks?.()` 移到 `snapshot()` 之后 | T1 T14 |
| M3 | 去掉 `mode !== 'live'` 守卫 | T14 |
| M4 | 去掉 `isWorkspaceKey` 守卫（允许 `unsaved:null`） | T15 |
| M5 | `mergeUnsavedMarks` 原样返回 | T2 T22 |
| M6 | `collectMarkSources` 只读 `state.tabs` | T12 T21 |
| M7 | `collectMarkSources` 把**全部** `pendingTabs()` 混入 | "pending 不产生标记"断言 + T4 |
| M8 | 消费只删 hints | T21 T12 |
| M9 | 消费只删记录 | T12 |
| M10 | 迁移 `replaceHints` 改成并集 | T17 T29 |
| M11 | `classifyRestorablePath` 把 `unknown` 当 `absent` | T19 T24 |
| M12 | 迁移不删旧键 | T10 T16 |
| M13 | 启动分支去掉 key 比对 | T11 |
| M14 | 迁移先删旧键再写新键 | T25 |
| M15 | 基准在 `next === null` 时也被覆盖（R1 原写法） | T23 |
| M16 | Legacy 分支走 `findNodeByPath` 短路（R1 原写法） | T24 |
| M17 | `writeMarksRecord` 恒返回 `{ok:true}` | T25 |
| M18 | prune 不调用 `replaceHints` | T26 |
| M19 | 合并溢出条目直接丢弃（R1 原写法） | T28 |
| M20 | 空集合写入无条件清指针 | T32 |
| M21 | 禁止字段用 `JSON.stringify(...).includes(...)` | T33 |
| M22 | `MAX_MARKS_LENGTH` 改回 8KB | T34 |
| **M23** | 删掉 `applyPanes` 之后的 `stillMine` 复检（R2 状态：直接进 prune 与 restored） | **T35** |
| **M24** | `planMarksMigration` 不并入 `state.tabs` 的脏标签 | **T36** |
| **M25** | `planMarksMigration` 不并入"`hadUnsavedChanges` 的 unclaimed / pending" | **T37** |
| **M26** | `planMarksMigration` 不读 `readUnsavedMarks(to)`（R2 原写法） | **T38** |
| **M27** | 指针失败后不保留日志（当作 `done`） | **T39 T46** |
| **M28** | 来源删除失败后清掉日志条目 | **T40** |
| **M29** | 让 `refreshEntry` 对 `UNAVAILABLE` 也重新 inspect（把降级当可自动恢复） | **T41** |
| **M30** | `planMarkSet` 把超额 eligible 直接丢掉（既不进 carry、也不计入 `notRetained`） | **T42 T52** |
| **M31** | 分支 B 不调用 `adoptMarkHints`（只提示不持有） | **T43** |
| **M32** | 模式过滤退回 `m.projectId === null \|\| alive.has(...)`（R2 原写法） | **T44** |
| **M33** | `flushMigrationJournal` 用 `target.kind === 'present'` 当"迁移完成"（R3 原写法，不看 `commit.digest`） | **T45** |
| **M34** | `stage === 'pointer'` 之后仍然 `deleteUnsavedMarks(from)`（指针没确认就删来源） | **T46** |
| **M35** | 重试路径复用缓存计划 / 跳过 `planMarksMigration` 的 `fromDisk` 读取（"重放"而非"重算"） | **T47** |
| **M36** | `writeMarksRecord` 在 `marks.length === 0` 时删记录（忽略非空 `carry`） | **T48 T50 T51** |
| **M37** | `collectMarkSources` 末尾 `out.slice(0, MAX_MARKS)`（R3 原写法，`MAX_HINTS` 不生效） | **T52** |
| **M38** | `collectMarkSources` 不比较 `batch.workspaceKey`，无条件并入 unclaimed / pending（R3 原写法） | **T53** |
| **M39** | 删掉 `reclaimAbandoned` 返回后的最终 `stillMine` 复检（R3 状态：直接报 restored） | **T54** |
| **M40** | `readUnsavedMarks` / `readPointer` / `readMoving` 把 `catch` 里的异常返回成 `absent`（R3 的 `exists:false`） | **T55** |
| **M41** | `planMarksMigration` 的 `historical` 只放 `sources.historical + fromUnclaimed + fromPending`（R4 原写法，漏两侧磁盘 marks） | **T56** |
| **M42** | 迁移里 `writeMarksRecord` 之后立刻再调一次 `writePointer`（同轮重复写指针，R4 原写法） | **T58** |
| **M43** | outgoing 分支失败时 `blocks` 不追加 `source-of-pending-move`（R4 的 `owner=null`） | **T59** |
| **M44** | `blocks` 只在 `target-unverified` 时追加（`pointer-pending` / `source-delete-pending` / `journal-cleanup-pending` 都不设），即 R4 的 `owner` 方案 | **T60** |
| **M45** | `writeMarksRecord` 在 `notRetained > 0` 时仍然截断 carry 并写入（R4 的"写一部分 + NOTICE"） | **T61** |
| **M46** | `needWrite` 恢复成内存 `lastEncoded` 比较（R4 原写法） | **T62** |
| **M47** | `seedSources` 重新启用 `pointerMatches`（mode + projects 子集）作为兜底认领 | **T64** |
| **M48** | `readMoving()` 的 `parse` / `shape` / `too-large` 被当作 `absent`（既不旁置也不重建） | **T66** |
| **M49** | `seedSources` 的认领判据退回 `other.kind === 'present'`（不调 `verifyDelivery`，R5 原写法） | **T67** |
| **M50** | 删掉 `writeMarksForAutosave` 的"先修指针"分支，`pointer === 'failed'` 只发 NOTICE（R5 原写法） | **T68** |
| **M51** | `rebuildMovingFromScratch` 改回 `void`，且 `flush` 在旁置成功后 `return { status:'idle' }`（R5 原写法） | **T69** |
| **M52** | `resolveChain` 只走一跳（`return { ok:true, terminalKey: out[0].to }`，不再循环） | **T70** |
| **M53** | `seedSources` 的 `base` 退回"`present` 以外一律空集合"，并继续产生 `claims`（R5 原写法） | **T71** |
| **M54** | `planMarksMigration` 的 `source-unreadable` 分支改成"当作来源为空继续"（删掉预检 return） | **T72** |
| **M55** | `buildRecord` 的 `savedAt` 恒取 `nowIso()`（R5 原写法） | **T73** |
| **M56** | 恢复 §9.3.3 步骤 7 的 `if (plan.degraded) 不删来源`（R5 原写法） | **T74** |
| **M56b** | 删掉 `fromSuppressed` 门控（重算时始终把 `fromDisk.marks` 当来源） | **T74**（复活断言） |
| **M57** | `writeMarksRecord` 在 `marks`/`carry` 皆空时仍写指针（无条件 `writePointer`，R5 四情形表第 4 行） | **T75** |

每个探针都要报告 BITTEN / SURVIVED 与逐字节还原 SHA-256（沿用 R4-01 纪律）。M29 是唯一需要改 Host 代码的探针（`apps/server/src/project-runtime.ts`），实施时必须在探针脚本里按文件自身 EOL 处理锚点并逐字节还原。

**M33–M40 的判别力设计**（每个都必须"只有它红、别人不红"）：

| 探针 | 变异位置 | 为什么只有它能被 T4x 抓住 | 相邻探针为何抓不住 |
|---|---|---|---|
| M33 | `flush` 的完成判定 | T45 的现场是"目标本来就有 B1"，`exists` 恒真 → 唯一能区分"内容含 A1"与"键存在"的就是指纹 | M17（写入恒成功）会让 T25 红，但不会让 T45 红——T45 的目标写入根本没发生 |
| M34 | 删来源的时机 | T46 断言"指针读回成功"**早于**删除调用（用调用序列），只有把删除提前才会违反 | M27（指针失败后不保留日志）破坏的是日志，不是顺序；T46 的顺序断言抓不到它 |
| M35 | 重试的输入来源 | T47 的内存侧 `hints` 为空，只有重新读 `fromDisk` 才能凑出那 2 条 | M24/M25 改的是"来源集合"，T47 的失败点是"重试时来源被重新读取"，两者红在不同测试 |
| M36 | 删记录的条件 | T48（只有 carry）、T51（消费最后一条 mark）都要求记录留下 | M20（无条件清指针）在 T32 红，但记录仍在，抓不到"删记录" |
| M37 | 收集阶段的截断 | T52 的 `0 脏 + 97 历史` 只有在**没有**预算时才会写出 97 条（超出 `MAX_HINTS`） | M30 改的是 `planMarkSet` 的丢弃方式，它仍会保留 96 条上限，T52 的"第 97 条进 carry"断言不会红 |
| M38 | unclaimed 的 key 绑定 | T53 的 A/B 是两个不同 key，唯一判据就是 key 比对 | M25（不并入 unclaimed）会让 T37 红，但 T53 断言的是"不要并入"，方向相反 |
| M39 | 第二次复检 | T54 让接管发生在**回收期间**，第一道复检已经通过 | M23 删的是第一道复检，T54 在那一刻还没接管，因此 M23 不会让 T54 红 |
| M40 | 读取的异常折叠 | T55 的 ③④⑤ 三个分支只在 `unavailable` 与 `absent` 被区分时才有意义 | M17 只改写入；M13 改启动分支比对；都不触及读取的异常路径 |

**M41–M48 的判别力设计**：

| 探针 | 变异位置 | 为什么只有它能被对应的 T 抓住 | 相邻探针为何抓不住 |
|---|---|---|---|
| M41 | `planMarksMigration` 的历史候选 | T56 的内存侧 `hints` 为空、无脏标签，A1 只存在于 `fromDisk.marks`；不并它，目标就是"只有 B1" | M26（不读 `toDisk`）红在 T38 的 B1；M41 缺的是 `fromDisk`，T56 断言 A1 与 B1 **同时**在，两者互补而不重叠 |
| M42 | 指针调用次数 | T58 用**计数存储**断言 `setItem(pointer)` 恰好 1 次；同轮再写一次会变成 2 | M27（失败后不保留日志）只破坏日志；T58 的"调用次数 === 1"对它无感 |
| M43 | outgoing 的阻塞标记 | T59 的现场是"本 key 是 `from`、目标未验证"，只有 outgoing 分支不设 block 时才会照写 | M23（删第一道复检）影响恢复报告，不影响 `blocks`；T59 断言的是"记录字节不变" |
| M44 | 阻塞信号的覆盖面 | T60 断言"指针待修时目标 `commit.digest` 不变"；只有 `pointer-pending` 不设 block 时才会照写并改 digest | M33 改的是完成判定（漏判），T60 的失败是"多写了一次"，方向相反；M56 改的是"degraded 是否否决删除"，与 block 是否设置无关 |
| M45 | 容量处置 | T61 断言 `setItem(record)` **0 次**；截断写入会变成 1 次且产出部分内容 | M30（丢弃不进 carry）改的是记账，仍可能写成功；T61 只看"有没有写" |
| M46 | "要不要写"的判据 | T62 构造"内存认为没变、存储已变"，只有真实字节比较才能发现 | M17 恒返回成功与本条无关；M20 只动指针 |
| M47 | 认领判据 | T64 的同 id 不同根**只能**靠"日志里没有 `from === K''`"来拒绝；`pointerMatches` 会让它认领 | M38 管 unclaimed 的 key 绑定，不涉及指针认领；T53 与 T64 的现场不同 |
| M48 | 日志损坏处置 | T66 断言"数据键不被删"且"corrupt 里有原文"；当作 `absent` 会既不旁置、又让后续 flush 认为无事务 | M40 改的是**记录**读取（`unavailable→absent`），T66 的 ⑤ 分支靠它，但 ①②③ 只有 M48 会红 |

**M49–M57 的判别力设计**（每个都必须"只有它红、别人不红"）：

| 探针 | 变异位置 | 为什么只有它能被对应的 T 抓住 | 相邻探针为何抓不住 |
|---|---|---|---|
| M49 | `seedSources` 的认领判据 | T67 的现场是"B 里有一条记录，但不是本次事务写的"；`present` 恒真，只有 `commit.txn` / `digest` 能区分 | M38（unclaimed 不绑 key）红在 T53，那里根本没有迁移条目；M47 已被 R5 删除（不再有 `pointerMatches`），因此 T67 是"认领判据"这条线的唯一守卫 |
| M50 | 普通写入的指针修复 | T68 第 ③ 步断言"第 2 轮先修指针且本轮 `setItem(record) === 0`"，只有"先修"分支存在才成立 | M27（指针失败后不保留日志）动的是迁移日志；普通路径没有日志条目，T68 对它无感。M34（指针没确认就删来源）是迁移路径，也不影响 T68 |
| M51 | 重建的返回值与终态 | T69 第 ③ 步断言 `status === 'blocked'` 且 `journalQuarantined`；R5 的写法返回 `idle` | M48（日志损坏当 `absent`）连旁置都不做，T69 的 ① 会先红（`corrupt` 键为空）；M51 旁置成功、只是把"重建成功"误当成"无障碍"，① 仍绿 |
| M52 | 链的跳数 | T70 的链有两跳；只走一跳会认领 B（`unsaved:B` 不存在 → 认领为空），断言 ① `terminalKey === C` 直接红 | M38 / M49 都与"跳数"无关；M49 只改认领判据（单跳时也能通过 T70 的第一跳） |
| M53 | `seedSources` 的四态 | T71 的三组分别对应 `unavailable` / `version` / `identity`；只有把三者都当"空集合"时才会产生 `claims` 与后续写入 | M40（`catch` → `absent`）只影响 `readUnsavedMarks` 的返回值；M53 改的是**调用方如何使用**这个返回值——即使 M40 不在，M53 依然让三组全都"看起来正常" |
| M54 | 迁移的来源预检 | T72 断言"`setItem` 总调用 0 次"；删掉预检后会先写日志（1 次 `setItem`）再发现来源读不出 | M35（重试不重读 `fromDisk`）是"读得太多/太少"的问题，T72 的现场是"读不出来"，两者红在不同前提 |
| M55 | `savedAt` | T73 第 ② 步比较两次 `encoded` 的字节；只有 `savedAt` 稳定才可能相等 | M46（`lastEncoded` 缓存）是"要不要写"的判据，改成缓存后 `raw` 仍每次都变；T73 断言的是**字节**，不受 M46 影响 |
| M56 | 来源删除的否决 | T74 第 ③ 步断言"`degraded === true` 时仍然删来源"；恢复 R5 写法会永远停在 `partial` | M36（marks 空就删记录）动的是记录存在性；T74 的关注点是"来源是否被删"，与记录是否被删无关 |
| M56b | 重算的来源门控 | T74 第 ④ 步断言"消费过的条目不复活"；不做 `fromSuppressed` 门控时它必然回来 | M56 让来源永不删除（于是第 ③ 步先红）；**M56b 让来源删了也白删**（第 ④ 步红）——两者是同一个测试的两个不同失败模式，因此必须分开 |
| M57 | 空集合的指针语义 | T75 第 ② 步断言指针仍是 B、第 ③ 步断言 `setItem(pointer) === 0`；无条件写指针会两条都红 | M20（空集合无条件清指针）在 T32 红，但它清的是"指向本 key"的指针；T75 的现场是"指向别的工作区"，M20 不会触发（它只清自己的） |

---

## 14. 风险与边界（R6）

| 级别 | 事项 | 说明 |
|---|---|---|
| P1 | 标记 ≠ 正文 | 通道修好后仍只有提醒。文案必须保持"未自动恢复（正文未持久化）"（`workspace-restore.ts:379-381`） |
| P1 | **容量不足时本次不记录** | `notRetained > 0` → 整次拒写（§4.3 的 C）。`pagehide` 时同样拒写，盘上是上一次成功记录；`beforeunload` 只提示不写盘（F13），因此"最近这一轮的提醒"可能丢。这是**有意的取舍**：不丢 > 尽量多存（T61） |
| P1 | 多窗口竞争 | 与 V1 同构：最后写入者胜。`upsertMovingEntry` 是 read-modify-write，两个窗口同时写 `unsaved:moving` 会互相覆盖条目（来源仍在，不丢数据）。R5 之后 `needWrite` 每次读真实存储，因此"另一个窗口改了记录"能被发现并覆盖回去——**但两个窗口的计划可能不同**，最终仍是最后者胜 |
| P2 | 指针是全局单值 | 与 `LAST_KEY` 同构。R5 起指针**不参与认领**，只回答"启动时要不要提示"；因此它指错也不会污染数据（只会少提示一次） |
| P2 | 历史提示有上限 | `MAX_HINTS = 96`；超出进 `carry`（≤48）；**再超出就整次拒写**（不是"写一部分"）。脏标签永不丢 |
| P2 | V1 与 marks 可能短时不一致 | 清理只作用于 marks；V1 的 `hadUnsavedChanges:true` 仍可能长期存在（DR-02 契约） |
| P2 | 迁移日志可能留残 | 崩溃在"日志写完、目标未写"→ 重启后重算并重写。**不丢数据**（来源键完整）。**R6 起 `degraded` 不再让条目停在 `blocked`**：只要写成功就收尾（§9.3.3 步骤 7 已删除） |
| P2 | **日志旁置后迁移停摆到会话结束** | `journal-quarantined` 期间不做迁移，且 `commit.txn !== null` 的记录禁写。代价是"这一版不再搬数据"，收益是"绝不覆盖可能的唯一副本"。普通记录（`txn === null`）不受影响（T69） |
| P2 | **`MAX_CHAIN = 12` 之外的链无法恢复** | 连续 12 次身份变化后，最早的 tombstone 已被淘汰 → 回到起点时链断在中间 → 只认领**已验证前缀**的端点，或什么都不认领（§5.5.3）。数据仍在某个键里，**不丢**，但用户可能看不到提示 |
| P2 | **`ambiguous` 时放弃认领** | 同一 `from` 有 ≥2 个后继（外部篡改或历史 bug）→ 不认领，宁可少提示也不合并两个工作区的记录（§5.5.3） |
| P2 | **日志 `version` / `unavailable` / 重建失败时全面停摆** | `journalUnavailable` → 迁移停摆 + 交付记录禁写，直到存储恢复或更新的构建接管。这是"不猜"的代价 |
| P2 | 极端标签数 | 运行期 `state.tabs` 无上限（F9）。只有脏标签就超 `MAX_MARKS_LENGTH` → `too-large` 拒写；标记能力退化为"本次不记录"，旧记录与内存提示都保留 |
| P3 | 根被替换的误报 | **R5 之后不会再误报**：认领只走日志，同 id 不同根没有日志线索 → 不认领（T64）。代价是"合法回迁若 tombstone 已淘汰也认不回来" |
| P3 | 三态依赖层表 | 激进预加载前一律 `unknown`，宁可多留提示也不误删 |
| P3 | `carry` 段可见性 | 用户在"另一个模式"下看不到这些提示，也没有 UI 说明它们存在；只在模式切回时回流（本轮不建 UI）。**R6 起 carry 里的条目不阻止迁移收尾**，因此"看不看得到"与"数据在不在"彻底解耦 |
| P3 | **指针多一个 `digest` 字段** | 16 字符 × 1 个键；它是"指针是否待修复"的唯一判据（§4.2）。代价可忽略，收益是 R6-03 的修复第一次可判定 |
| P3 | **`superseded` 是新增终态** | 它只在"同一目标被两个事务写过"时出现（多窗口 / 历史 bug）；标成终态是为了不再重试一条已经无效的边，不影响任何数据 |
| P3 | `unclaimedBatch()` 是新访问器 | 它只是**读** `snapshot.tabs` 并附上 `snapshot.workspaceKey`，不改变 `restoreTabs` 的任何语义；实施时必须保证"每个终态都 `finalize`" |
| P3 | 指纹不是密码学哈希 | `digestOf` 是 FNV-1a 64；对 264 条量级碰撞概率可忽略，且不承担安全职责 |
| P3 | 指针里的 `projects` 是新数据 | 最多 16 个 id × 256 字符；V1 记录本来就在每个标签里存 `projectId`，**没有引入新类别**的持久化信息；R5 起仅作诊断 |

**不在本轮范围**：正文持久化（V2）、Demo 打开失败（P1-1）、Demo 原生确认框验证、P0 偶发失败。

---

## 15. ADR（R6 增补）

**ADR-M1 · 独立键与独立版本**（同 R1）
`ws:...:unsaved:<key>` + `MARKS_VERSION = 1`；V1 白名单 8 字段不动。

**ADR-M2 · 只存身份，不存内容**（同 R1）
只写 `(projectId, path)`；禁止字段按 §4.5 **递归检查键名**。

**ADR-M3 · 写入许可分层**（同 R1）
`marks?.()` 位于 `gate.allowsWrite()` 之后、`snapshot()` 之前。

**ADR-M4 · 启动用独立指针**（同 R1）
不改 `LAST_KEY`；新增 `unsaved:last`。

**ADR-M5 · 迁移而非清空**（R2 强化）
按模式与 `projectId` 过滤；来源七路（含两侧磁盘 marks，R5-01）；目标按内容指纹验证、指针读回之后才删旧键；失败保留日志。

**ADR-M6 · 消费是显式动作**（同 R1）
只在 CLEAN 收敛点；`hints`、`marks`、`carry` 三处同删。

**ADR-M7 · 迁移基准只跟随有效身份**（R2）
`lastValidKeyRef` 在 `isWorkspaceKey(next)` 为假时**不推进**。

**ADR-M8 · Legacy 与 Multi 共用三态**（R2）
`branchFullyLoaded` 是唯一"已完整加载"判据。

**ADR-M9 · 溢出通道独立于 V1 槽位**（R2）
`MAX_MARKS > MAX_TABS`；溢出走 `adoptMarkHints`，不进快照、不参与 `tabIndex`。

**ADR-M10 · 写入必须可判定**（R2）
`writeMarksRecord` 返回结果而不是 void（且**不包含指针结果**，R5-02）。

**ADR-M11 · 接管即退出恢复路径**（R3 新增，R3-01）
`applyPanes` 之后复检"代次 / 模式 / 身份"，任一不满足就**在调用 prune 之前**返回 `interrupted` + `seal`。理由：守卫只能拦住 prune 这一个副作用，拦不住"误报 restored"；而误报比不清理更伤信任。回收 View 不受影响（它的 keep 列表按全部实例构建，接管后的新 View 一定是安全的）。

**ADR-M12 · 迁移是带日志的状态机**（R3 新增，R3-04）
先落 `unsaved:moving`，再做"写目标 → 写指针 → 删来源 → 清日志"；每一步失败都保留可重试的中间态，重试入口挂在 `write()` 里（自动保存 / `pagehide` / 启动）。理由：`useEffect([workspaceKey])` 在 key 不变时不会重跑，"下次自动保存会重试"是不成立的推断；而部分成功（记录已写、指针失败）必须能被区分，否则调用方只能二选一地猜。

**ADR-M13 · 容量同时约束来源与集合**（R3 新增，R3-06）
`MAX_MARKS = 5 × MAX_TABS`、`MAX_HINTS = MAX_MARKS - MAX_TABS`，超限**拒写**而不是截断；只有历史提示超限才降级，且必须 `degraded` + NOTICE。理由：只抬高 N 无法消除截断（输入上限恒为 N + 24），而"截断后照样报成功"等于把丢失伪装成正常。

**ADR-M14 · 模式不匹配的条目进 carry，不删除**（R3 新增，R3-08）
Legacy / Multi 切换时，不符合当前模式的条目写进 `carry` 段而不是丢掉。理由：`projectId` 永不复用意味着一旦删掉就**永远找不回来**；carry 的代价只是记录大一点。

**ADR-M15 · 读到就必须持有**（R3 新增，R3-07）
任何被读入的 marks 必须先 `adopt` 进 `hints`。理由：`hints` 是写入的唯一内存真相（I7），"展示过但不持有"会被下一次空集合写入抹掉，表现为"提示出现过一次就消失了"。

**ADR-M16 · 迁移的完成判据是内容指纹，不是键存在**（R4 新增，R4-01）
日志条目携带 `txn` 与"本轮计划指纹"；只有当目标记录的 `commit.digest` 与条目指纹相等时，才认为本次迁移已落到目标。`target.kind === 'present'` **永远**不作为完成条件。理由：目标工作区**本来就可能有一条记录**（B1），"键存在"无法区分"我的数据到了"与"别人的数据早在那里"，而用错判据的代价是删除唯一副本（T45 / M33）。

**ADR-M17 · 重试是重算，不是重放**（R4 新增，R4-03）
`flushMigrationJournal` 每一轮都重新 `planMarksMigration`（重读 `from`/`to` 磁盘、重收集 dirty/hints/绑定 `from` 的 unclaimed、重做去重与预算），然后写目标。不持久化完整计划。理由：标记集合是当前真值的纯函数，重放旧快照会复活已消费条目、漏掉新脏标签；而持久化计划会让日志与目标同时达到配额峰值（最多各 896K），且"计划过期"无法判定。T47 的现场（A 只有磁盘历史、内存无 hints）只有重算能通过。

**ADR-M18 · 读取是四态，异常不得折叠为空**（R4 新增，R4-08）
`present / absent / invalid / unavailable`，且 `invalid` 再分 `version`（不可写）与 `identity`（不可写不可删）。`catch` 只允许产出 `unavailable`。理由：既有的 `readSnapshot` 把异常折叠成 `null`（"没有记录"），对 V1 只是"这次不恢复布局"，对标记通道却是"下一次写入删掉记录"——一次 `getItem` 抖动就能清空三条键。

**ADR-M19 · carry 是与 marks 并列的持久化域**（R4 新增，R4-04）
记录在 `marks` 与 `carry` 任一非空时存在；指针同样写；两者分别校验容量；`carry` 不产生提示、不计 `draftsPending`、不进 V1；模式切回时经同一条 `planMarkSet` 回流，回流结果必须由 `replaceHints` 收敛进内存。理由：carry 是"`projectId` 永不复用"下唯一能保住模式不匹配条目的地方，任何一处漏写都意味着那批条目永久消失。

**ADR-M20 · 回收之后再看一眼**（R4 新增，R4-07）
`reclaimAbandoned` 之后必须再做一次 `stillMine`，失败则走 `interrupted` + `seal`，但**保留已完成的回收汇总**、**不再调用第二次回收**。理由：回收是异步的（内部等全部在途打开），`applyPanes` 后的复检挡不住"回收期间接管"；而误报 `restored` 比不清理更伤信任。

**ADR-M21 · 指纹必须覆盖全部来源**（R5 新增，R5-01）
`digestOf` 的输入就是写入集合；`planMarksMigration` 必须把 `fromDisk.marks` 与 `toDisk.marks` 都放进历史候选，并用**同一个去重集合**计算 `sourceCount`。理由：判据换成"内容指纹"之后，漏掉一个来源不会让校验变松，只会让指纹"准确地记录一次丢失"。

**ADR-M22 · 记录与指针各由独立接口负责**（R5 新增，R5-02）
`writeMarksRecord`（写记录 + 读回验证）与 `writePointer`（写指针 + 读回验证）互不调用；普通 autosave 用组合接口 `writeMarksForAutosave`，迁移显式串联且**每次调用最多写一次指针**。理由：一个函数写两件事时，"记录写了、指针没写"这个中间态观察不到，重试也会被同一轮的第二次写入掩盖。

**ADR-M23 · 事务未完成时普通写入让位**（R5 新增，R5-03）
`FlushResult` 用 `blocks` 表达"当前 key 现在承担什么"（六种），而不是用一个 `owner` 字符串近似。只要与当前 key 相关的事务未收尾，本轮标记写入跳过、记录逐字节不变。理由：outgoing 与 degraded 两条路径在 `owner` 方案下没有任何信号，普通写入会把唯一副本或提交证据覆盖掉。

**ADR-M24 · 容量只有"全保住 / 拒写"两种结局**（R5 新增，R5-04）
`carryPool` 超限（`notRetained > 0`）或字节超限时，整次写入拒绝（`capacity` / `too-large`），旧记录、指针、内存集合全部不动，并明确上报"本次未记录"。理由：`carry` 的上界是输入历史总量（理论 512 条），"抬高上限"不收敛；而"写一部分 + NOTICE"把丢失伪装成降级。代价（`pagehide` 时可能落后一次）已在 §4.3 与 §14 写明。

**ADR-M25 · 认领只认迁移日志**（R5 新增，R5-06）
Shell 拿不到 `canonicalRoot` / `rootToken`（F12），因此**禁止**用项目集合、模式或状态推断身份；认领只读"`from === 当前 key`"的日志条目（含 `phase:'done'` 的 tombstone），没有线索就不认领。理由：猜错的代价是把提示挂到错误的工作区上，而且会让"同 id 不同根"这种真实场景**看起来正常**——比少提示一次危险得多。

**ADR-M26 · 展示与保留分家，形容词没有否决权**（R6 新增，R6-01）
`presentationDegraded`（有条目没进 marks）只决定提示与 NOTICE；`retention.complete`（输入每一条都有落盘副本或按策略丢弃）才决定"来源能不能删"。理由：一个布尔同时回答"用户看到的少不少"与"数据还在不在"，在两个答案不同的时候必然选错；R5 选了"不在"，于是永久阻塞，且因为来源未删而让重算把已消费的条目搬回来。

**ADR-M27 · 交付是可验证的事实，不是"目标有东西"**（R6 新增，R6-02）
`verifyDelivery(entry, target)` = `commit.txn === entry.txn`，或 `commit.digest === entry.digest && commit.txn === null`。`kind === 'present'` 不构成证据。理由：R4-01 已经判定 `target.exists` 不能用，R5 的 `seedSources` 用 `'present'` 又犯了一次——同一个错误换一个字段名就会复活，所以必须把它写成独立的、可被单独变异的函数（M49）。

**ADR-M28 · 指针自描述**（R6 新增，R6-03）
指针携带它所指向记录的 `commit.digest`；"待修复"= 两个 digest 不符（或记录已删而指针还在）。理由：R5 的指针只有 `workspaceKey`，"指针旧了"无法与"指针指向别人"区分，于是 `writePointer` 失败后没有任何可判定的修复条件，只能发 NOTICE。加上 `digest` 之后，修复不需要任何会话状态，重启、`pagehide`、下一轮 autosave 用的是同一个判据。

**ADR-M29 · 单跳 tombstone 不够，链必须能走完**（R6 新增，R6-05）
日志是"有向边集合"，`resolveChain` 逐跳验证（`done` → 来源已删；其余 → 交付证据），遇环 / 多后继 / 断链 / 超长就停在**已验证前缀**的端点。`MAX_DONE` 提到 12 并要求 `MAX_DONE < MAX_MOVING`（tombstone 不能挤掉待办）。理由：`A → B → C` 之后回到 A 是真实序列（根降级 → 换根 → 再降级），两跳就断等于"回迁只在第一跳有效"，而 R5 把它写成"tombstone 被淘汰"，低估了范围。

**ADR-M30 · 旁置不等于事务不存在**（R6 新增，R6-06）
损坏日志旁置 + 重建之后，进入 `journal-quarantined`：迁移停摆，且 `commit.txn !== null` 的记录禁止覆盖。理由：旁置只证明"原文被保存了"，不证明"当时没有未完成事务"。若某事务在"来源已删、tombstone 未写"处崩溃，目标记录就是唯一副本，而它一定带 `commit.txn` ——这条判据只用记录里已有的字段，不新增状态，也不需要知道日志里原本有什么。

---

## 16. 实施任务拆分（R6）

| 任务 | 范围 | 完成判据 |
|---|---|---|
| TASK-1 | `unsaved-marks.ts` 的**存储层**：键/版本（含 `MAX_DONE = 12` / `MAX_MOVING = 16` / `MAX_CHAIN = 12`）/四态读（`MarksRead`（含 `raw`）/ `PointerRead`（含 `digest`）/ `MovingRead`（含 `reason`））/`digestOf`/**`buildRecord`（`savedAt`/`txn` 复用）**/**拆分的三个写接口**（`writeMarksRecord`（含步骤 0b 交付记录守卫）/ `writePointer`（含 digest 读回）/ `writeMarksForAutosave`（先修指针））/`clearPointerIfOurs`/`deleteUnsavedMarks`/`upsertMovingEntry`/**`quarantineMoving`（读回比对）**/**`rebuildMovingFromScratch`（读回验证 + 返回值）**/**`quarantineAndRebuildVerified`**/`pruneDoneTombstones`（返回值）/校验 | T9 T14 T15 T33 T34 T55 T58(基础) T62 T66(基础) **T68 T73**；无 React/DOM 依赖；**`catch` 不得产出 `absent`**；**无内存 `lastEncoded`**；**旁置与重建都必须读回** |
| TASK-2 | **计划层**：`collectMarkSources`（key 绑定）/`planMarkSet`（`MAX_HINTS` 预算 + carry 回流）/`partitionMarks`（三桶）/`fitToBudget`/`mergeUnsavedMarks` | T4 T5 T28 T37 T42 T44 T48 T50 T51 T52 T53 T61(计划侧) |
| TASK-3 | `AutosaveOptions.marks` + `writeMarksIfAllowed`（`blocks` 门禁 + `journalQuarantined` 透传 + 预算 + 收缩 + 组合写入 + `replaceHints` / `replaceAdoptedCarry`）+ 五类一次性 NOTICE（不可读 / 已重建 / 容量 / 延后 / 交付记录守卫） | T1 T2 T13 T14 T15 T48 T52 T59 T60 T61 **T68 T69(写入侧) T75**；T6 保持绿 |
| TASK-4 | 启动三分支（A/B/C）+ `adoptMarkHints` / `adoptCarry` + 分支 B 提示 + **`seedSources`（四态预检 + `verifyDelivery` + 链解析）** + `resolveChain` / `verifyHop` + `verifyDelivery` | T11 T22 T27 T43 T49 T53 T63 T64 **T67 T70 T71 T72(seed 侧)** |
| TASK-5 | 读侧合并（overflow → hints → `draftsPending`） | T2 T3 T7 T28 |
| TASK-6 | 消费（`consume`：hints / marks / carry 三处 + 不删记录） | T12 T20 T21 T26 T51 |
| TASK-7 | 身份迁移（基准、**七路来源 + `fromSuppressed`**、事务日志、`runMarksMigration`（预检 → A→B→C→tombstone）、`flushMigrationJournal`（`blocks` 六态 + `superseded` 判定）、重算而非重放、日志写不进就中止、日志损坏旁置/重建 → `journal-quarantined`） | T10 T16 T17 T18 T23 T25 T29 T31 T36 T37 T38 T39 T40 T45 T46 T47 T56 T57 T65 T66 **T69 T72 T74** |
| TASK-8 | `classifyRestorablePath`（两模式三态）+ `deps.pruneMarks` + 守卫 + carry 清理 + 早退条件修正 | T8 T19 T24 T30 T50 |
| TASK-9 | **恢复流程接管退出**（两道 `stillMine` + `settleSuperseded` + `unclaimedBatch` / `finalizeUnclaimed`） | T35 T37 T54 |
| TASK-10 | 文档/证据/门禁（**58 个变异探针**：M1–M57 + M56b，含 Host 侧 M29） | 全量 `test:p0`、`typecheck`、`typecheck:apps`、`build:shell`、`git diff --check` |

依赖：

```
TASK-1（存储层） → TASK-2（计划层） → TASK-3（写入）
                                  ↘ TASK-5（读侧合并）
TASK-7（迁移） 需要 TASK-1 + TASK-2 + TASK-3 + TASK-4（seed 走同一台机器）
TASK-6（消费） 需要 TASK-1 + TASK-3
TASK-8（清理） 需要 TASK-2
TASK-9（接管退出）与 TASK-1..8 无代码依赖，但必须在 TASK-10 之前
TASK-10 最后
```

**实施顺序上的两条硬约束**：

1. TASK-1 必须先于一切——`MarksRead.raw` 与三个写接口是后面所有模块的输入/输出类型；先写业务再回头拆类型，会导致"每个调用点都在 `if (r.exists)`"和"顺手写一下指针"的两种回潮（那正是 R3/R4 的状态）。
2. TASK-7 必须在 TASK-3 之后：`blocks` 的语义只有和"普通写入让位"一起才能被验证（T59/T60 需要两者同时存在）。

---

## 附录 A · 行号索引

| 主题 | 文件 | 行 |
|---|---|---|
| V1 键 / 指针 / 上限 | `apps/shell/src/state/workspace-persistence.ts` | 30 / 32 / 35 |
| `MAX_TABS` / `MAX_PATH_LENGTH` / `MAX_ID_LENGTH` / `MAX_SNAPSHOT_BYTES` | 同上 | 35 / 38 / 39 / 40 |
| `PersistedTab`（含 `hadUnsavedChanges`） | 同上 | 51-63（:62） |
| `StorageLike`（**无枚举接口**：标记只能按 key 直读） | 同上 | 84-88 |
| `isSafeRelativePath` / `isProjectId` | 同上 | 109-124 |
| `isWorkspaceKey` | 同上 | 126-129 |
| `tabKeyOf` | 同上 | 194-196 |
| 序列化与形状守卫 | 同上 | 204-233 |
| 标记写入点 / carryOver 去重 | 同上 | 250 / 261-278（:270） |
| `hasUnconfirmedEdits` | 同上 | 339-350 |
| 快照校验（`MAX_TABS` 只在此生效） | 同上 | 385-401（:393） |
| `storageKeyFor` | 同上 | 483-485 |
| `readSnapshot` / `readLastSnapshot`（**两处 `catch → null`**） | 同上 | 505-527 |
| `createWorkspaceStore`（长度口径 :542 / clear :566-573 / **`write` 只 `setItem` 不读回** :537-560） | 同上 | 537-575 |
| `isLegacySnapshotWritable` / `serializeWorkspaceForWrite` | 同上 | 644-647 / 659-665 |
| `autosave.write()` / `:711` / `:719` / `:726-729` | 同上 | 707-729 |
| 两层判据 | `apps/shell/src/state/layout-operations.ts` | 363 / 403 / 420 |
| `ConnectedWorkspace` | `apps/shell/src/state/workspace-restore.ts` | 103-106 |
| `findNodeByPath` / `branchFullyLoaded` | 同上 | 191 / 230-239 |
| `resolveRestorableNode`（Legacy `!levels → null`） | 同上 | 268-289（:281-286） |
| `buildNotice` | 同上 | 358-384（:379-381） |
| `hints` / `pending` 声明与赋值 | 同上 | 391-392 / 800-801 |
| `reclaimAbandoned`（**异步，内部等在途打开**） | 同上 | 407-419 |
| `TabOutcome` | 同上 | 489-505 |
| DR-01 判定 / 项目与文件校验 | 同上 | 540-547 / 549-571 |
| `applyPanes` 定义 | 同上 | 639-720 |
| `settle`（`release` / `seal` 的唯一出口） | 同上 | 721-728 |
| **接管早退（restoreTabs 之后）** | 同上 | 803-823 |
| 不匹配早退 | 同上 | 792-804 |
| **`applyPanes` 调用 / `reclaimAbandoned` / `restored` 报告** | 同上 | **826 / 838 / 840-853** |
| `noteInteraction`（`epoch += 1`） | 同上 | 876-878 |
| `unsavedHints` / `pendingTabs` / `isRestoring` | 同上 | 882-891 |
| 身份同步 `refresh` / applier | `apps/shell/src/state/workspace-identity-sync.ts` | 133-213（:205-206）/ 247-259 |
| 门禁两轴 / `seal()` 的 adopt 特例 | `apps/shell/src/state/workspace-write-gate.ts` | 25-29 / 95-106（:98-103）/ 131 |
| autosave 装配 / carryOver | `apps/shell/src/state/DocumentActionsContext.tsx` | 1099-1117（:1113） |
| 启动门禁 | 同上 | 1126-1132 |
| 状态变化 / pagehide | 同上 | 1176-1179 / 1182-1192 |
| `setKey` / `onDropRecord` | 同上 | 742 / 955 |
| `actions.openNode`（含 `gate.adopt`） | 同上 | 1830-1842（:1836-1838） |
| `SAVE_RESULT` / UNKNOWN 兜底 | 同上 | 2055-2067 / 2068-2080 |
| `localRemovalBlockers` | 同上 | 999 |
| 首连写摘要（绕过 setKey） | `apps/shell/src/state/workspace-load.ts` | 171-172 |
| Legacy 逐层树 | 同上 | 174-201 |
| `TREE_LEVEL_PAGE` | `apps/shell/src/state/workspace-reducer.ts` | 1491 |
| `reclaimStaleViews`（先等在途、keep 按全部实例） | `apps/shell/src/state/open-document.ts` | 1036-1048 |
| `OpenNodeResult` | 同上 | 204-206 |
| `WorkspaceMode = 'legacy' \| 'multi'` | `apps/shell/src/client/client-api.ts` | 24 |
| `workspaceKey()` 计算（含 try/catch → undefined） | `apps/server/src/project-runtime.ts` | 978-994 |
| `refreshEntry`（对 UNAVAILABLE 直接 return） | 同上 | 509-529（:510） |
| `downgrade`（永久降级、保留身份证据） | 同上 | 533-541 |
| `buildEntry`（重启时重新 inspect） | 同上 | 584-596 |
| 启动期身份比对（CANONICAL / ROOT_TOKEN） | 同上 | 636-643 |
| `issuedIds` 永不复用 / 继承账本 / 签发 | 同上 | 377-378 / 386 / 631 / 694-708 |
| `inspectProjectRoot`（异常收敛为 UNAVAILABLE） | `packages/project-registry/root-status.ts` | 50-54 / 58 |
| 离开页提醒 | `apps/shell/src/state/beforeunload-guard.ts` | 7-9 / 30-34 |
| 夹具与生产同构 | `tests/helpers/s11c-harness.ts` | 421-432（旁路播种 :554-560） |

## 附录 B · D01–D07 与 R1–R12 / R3-01–R3-08 / R4-01–R4-08 / R5-01–R5-07 / R6-01–R6-08 对照

| D | 结论 | R5 是否仍成立 | 关键约束 |
|---|---|---|---|
| D01 | 独立指针 + 只读探测 + 三分支 | 是（认领只走日志/tombstone；指针降级为诊断） | 不冲突 `LAST_KEY`；不无条件连 Host；**不猜身份** |
| D02 | 三态清理，只删 absent | 是（+ 两道接管退出 + carry 清理 + 只 carry 变化也写盘） | `unknown` 永远保留 |
| D03 | 脏 tabs ∪ hints | 是（+ 绑定本 key 的 unclaimed / dirty pending） | 不混**全部** `pendingTabs()`；**不混别的 key** |
| D04 | 仅 CLEAN 消费 | 是（+ 三处同删 + 不删记录） | 点击不消费 |
| D05 | 迁移而非清空 | 是（七路来源 + **交付后 `from` 退出** + 事务日志 + 内容指纹 + 重算重试 + **多跳链**） | 失败不丢旧数据；可跨重启完成；**消费不复活** |
| D06 | gate 之后、snapshot 之前 | 是（+ `blocks` 阻断普通写入 + **指针先修后写**） | 受 gate、不受布局许可；事务未完成时让位 |
| D07 | 独立键与版本 | 是（+ carry、四态读、`raw` 字节比较、拒写式容量、日志六态、**`savedAt` 复用**、**指针 `digest`**） | 独立于 `PERSIST_VERSION`；异常不得折叠为空；**无内存缓存**；**相同内容逐字节相同** |

| R | 状态 | 章节 | 测试 |
|---|---|---|---|
| R1 基准 | 已修（R2） | §9.1 | T23 |
| R2 Legacy 三态 | 已修（R2） | §10.1 | T24 |
| R3 迁移失败 | 已修（R2）→ 升级（R3-04）→ 再升级（R4-01/02/03） | §9.3 / §11.3 | T25 T39 T40 T45 T46 T47 |
| R4 hints 同步 | 已修（R2） | §10.2 | T26 |
| R5 V1 不匹配 | 已修（R2）→ 补生命周期（R3-07）→ 补 carry（R4-04） | §5.3 | T27 T43 |
| R6 MAX_TABS | 已修（R2） | §7.5 | T28 |
| R7 迁移来源 | 已修（R2）→ 六路（R3-02/03 + R4-06）→ **七路**（R5-01） | §9.2 | T29 T36 T37 T38 T56 T57 |
| R8 接管后清理 | 已修（R2 守卫）→ 升级（R3-01）→ 再升级（R4-07） | §10.3 | T30 T35 T54 |
| R9 projectId 复用 | 已修（R2 事实）→ 根生命周期修正（R3-05） | §9.6 | T31 T41 |
| R10 指针语义 | 已修（R2）→ 四情形（R4-04） | §4.4 / §6.4 | T32 T48 |
| R11 静态断言 | 已修（R2） | §4.5.2 | T33 |
| R12 容量矛盾 | 已修（R2）→ 重裁（R3-06）→ 预算式（R4-05） | §4.3 | T34 T42 T52 |
| R3-01 接管竞态 | 已修 | §2.5 / §10.3 / ADR-M11 | T35 |
| R3-02 迁移来源 | 已修 | §7.1 / §9.2 / ADR-M12 | T36 T37 |
| R3-03 目标已有 marks | 已修 | §9.2 | T38 |
| R3-04 重试机制 | 已修 → 判据重写（R4-02） | §9.3 / §11.3 / ADR-M12 | T39 T40 T46 |
| R3-05 根生命周期 | 已修 | §2.3 / §9.6 / §9.7 | T41 |
| R3-06 容量溢出 | 已修 → 预算式（R4-05） | §4.3 / ADR-M13 | T42 T52 |
| R3-07 mismatch 生命周期 | 已修 | §5.3 / §7.4 / ADR-M15 | T43 |
| R3-08 模式过滤 | 已修 | §7.3 / §9.4 / ADR-M14 | T44 |
| **R4-01** 迁移完成判据 | **已修**（内容指纹 + 阶段） | §4.2.1 / §9.3 / ADR-M16 | T45 |
| **R4-02** 指针可重试 | **已修**（`record-verified` + 读回） | §4.4 / §9.3.4 / ADR-M16 | T46 |
| **R4-03** 重算式重试 | **已修**（`flush` 内重算） | §9.3.5 / ADR-M17 | T47 |
| **R4-04** carry 生命周期 | **已修**（四处 + 回流闭环） | §4.4 / §5.5 / §7.3 / §8.2 / §10.2 / ADR-M19 | T48 T49 T50 T51 |
| **R4-05** `MAX_HINTS` 执行 | **已修**（预算 + 计数分流） | §4.3 / §7.2 | T52 |
| **R4-06** unclaimed 绑定 key | **已修**（`UnclaimedBatch` + `finalize`） | §5.3 / §5.5 / §7.1 / §9.2 | T53 |
| **R4-07** 回收后竞态 | **已修**（第二道 `stillMine`） | §2.5 / §10.3 / ADR-M20 | T54 |
| **R4-08** 读取四态 | **已修**（`MarksRead` 等三型） | §4.2.2 / §4.5 / ADR-M18 | T55 |
| **R5-01** 迁移漏磁盘 marks | **已修**（七路来源同源去重） | §9.2 / ADR-M21 | T56 T57 |
| **R5-02** 指针责任重叠 | **已修**（三个接口 A/B/C） | §4.4 / §9.3.3 / ADR-M22 | T58 |
| **R5-03** 未完成迁移未阻断写入 | **已修**（`blocks` 六态） | §6.2 / §9.3.4 / ADR-M23 | T59 T60 |
| **R5-04** carry 容量不足 | **已修**（整次拒写） | §4.3 / §7.2 / ADR-M24 | T61 |
| **R5-05** `lastEncoded` 不一致 | **已修**（改读 `raw` 比较） | §4.2.2 / §4.3 / §4.4 | T62 |
| **R5-06** 指针认领猜身份 | **已修**（只认日志 + tombstone） | §5.5 / ADR-M25 | T63 T64 |
| **R5-07** 阶段与日志损坏不一致 | **已修**（phase 降为提示 + 六态处置） | §4.5.1 / §9.3.7 | T65 T66 |
| **R6-01** `degraded` 否决删除 | **已修**（`retention.complete` 取代） | §7.2 / §9.2 / §9.3 / §9.3.4 / ADR-M26 | T74 |
| **R6-02** 认领缺交付证据 | **已修**（`verifyDelivery`） | §5.5.2 / §9.3.2 / ADR-M27 | T67 |
| **R6-03** 指针无修复状态 | **已修**（指针携带 `digest`） | §4.2 / §4.4 / §6.2 / ADR-M28 | T68 T75 |
| **R6-04** seed 四态处理 | **已修**（预检 + 四种 `SeedFailure`） | §5.5.2 / §9.2 | T71 T72 |
| **R6-05** 单跳 tombstone | **已修**（`resolveChain` + `MAX_DONE=12`） | §5.5.3 / §9.3.6 / ADR-M29 | T70 |
| **R6-06** 重建无返回值 | **已修**（读回验证 + `journal-quarantined`） | §4.5.1 / §9.3.4 / §9.3.7 / ADR-M30 | T69 |
| **R6-07** `savedAt` 破坏稳定性 | **已修**（`buildRecord` 复用） | §4.2.3 / §4.4 | T73 |
| **R6-08** 新旧规则冲突 | **已修**（10 条逐条对齐） | §12.8 / 全文 | 全量 |
