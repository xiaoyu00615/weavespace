# UI-F03-B4-R4-01-DR01 独立未保存标记通道 · 最终架构设计（R3）

- 基线提交：`b216916ee9f2cef86d8f0a36f1ed1162cf7828ec`（父 `b40429f`）
- 基线分支：`wip/ui-f03-b4-04-01-dr01-investigation`
- 设计分支：`wip/ui-f03-b4-04-01-dr01-mark-design`
- R1 提交：`2b6b2e22a96cf656c1c15b2657cb7c20bd7b00eb`（**保留、未改写**）
- R2 提交：`07962e4871bf833e9b3efd94c93f612d8738ce90`（**保留、未改写**）
- 本轮：R3 设计修订。仍为**只读调查 + 设计归档**：不实现 `unsaved-marks.ts`、不改生产代码/测试/`docs/36`、不改 G 项严格方案 A、不创建 UI、不改 Host 身份契约。
- 上游依据：`docs/evidence/ui-f03-b4-r4-01-dr01/investigation.md`、GPT 对 R1 / R2 的复审意见。

---

## 0. 决策速查（R3）

| 编号 | 问题 | 结论 | 章节 |
|---|---|---|---|
| **D01** | 没有 V1 快照时如何启动 | 独立指针 `ws:workspace:v1:unsaved:last`，**不动 `LAST_KEY`**；有指针才**只读探测** Host 并精确比对 `workspaceKey`；**不切模式、不 applyUi、不开文件** | §5 |
| **D02** | 过期标记清理 | 三态 `present / absent / unknown`，**只在 `absent` 删除**；清理后**同步替换 `hints`**；**恢复被接管时整条恢复路径提前退出**，prune 根本不被调用 | §10 |
| **D03** | 标记来源与去重 | `state.tabs` 中真正脏的 Live 标签 ∪ `unsavedHints()` ∪ **`unclaimedTabs()` / `pendingTabs()` 里 `hadUnsavedChanges === true` 的条目** | §7.1 |
| **D04** | 提示消费 | 只在"打开成功且 CLEAN"或"`COMMITTED` 且 dirty=false"消费；点击本身不消费 | §8 |
| **D05** | 身份变化与迁移 | **迁移而非清空**；来源五路并集（含目标工作区已有记录）；**迁移状态机 + 迁移日志**，失败可重试、可跨重启完成 | §9 |
| **D06** | 标记写入门禁 | 受 `WorkspaceWriteGate` 双轴约束、**不受** `isLegacySnapshotWritable` 约束；位置在 gate 之后、`snapshot()` 之前 | §6 |
| **D07** | 存储契约 | 独立键 + 独立版本 `MARKS_VERSION = 1` + `(projectId, path)` 白名单 + `carry` 段 + 整份 fail-closed | §4 |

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

---

## 1. 问题背景（R3 增补）

R1 定了"独立标记通道"的四层分离，R2 修了 12 处生命周期边界。R3 不改骨架，只修**异步与持久化交叉处**的 8 个洞：

1. **异步边界**：恢复流程在 `await applyPanes()` 之后没有任何复检（R3-01）——用户接管后旧任务还会继续跑，报"已恢复"，甚至清理新工作区的标记。
2. **来源边界**：迁移只看旧磁盘 + hints（R3-02），漏掉当前脏标签、目标已有记录（R3-03）、以及"恢复还没跑到标签"时的原始记录。
3. **持久化边界**：迁移是"一次性 attempt"，没有待办状态、没有重试入口（R3-04）；容量超限直接截断（R3-06）。
4. **身份边界**：`projectId` 永不复用被误读成"key 会回来"（R2 已修一半），根降级的**永久性**仍被当成抖动（R3-05）；Legacy/Multi 混用同一套过滤（R3-08）。
5. **一致性边界**：分支 B 的提示没有进入内存持有（R3-07），下一次自动保存就把它抹掉。

修订目标不变，且被 R3 收紧为三条硬约束：

- **不丢**：任何失败都不得让已有有效标记消失（含迁移部分成功、配额失败、容量超限）。
- **不谎**：不得把"未写入"报成"已保存"，不得把"有提示"说成"正文已恢复"。
- **不越界**：旧任务不得清理新工作区数据；Demo / 身份待同步不得清空 Live 标记。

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

### 2.5 恢复主流程（R3 重点）

```
run()                                workspace-restore.ts:730
  snapshot = readLast()  (:731)      ★ R3：此处同时记 unclaimed = snapshot.tabs
  if (!snapshot) → 'no-snapshot'（notice ''）
  gate.hold()            (:741 前)
  connected = connectLive()
  if (!isCurrent) → 'interrupted' / seal         (:750-766)   ← 此时 hints=[]、pending=[]
  if (!connected || mode !== 'live') → 'ui-only' host-unavailable
  matched = connected.workspaceKey === snapshot.workspaceKey   (:791)
  if (!matched) → 'ui-only' workspace-mismatch（早退，不碰标签）  (:792-804)
  result = restoreTabs()  → hints = result.hints (:800-801)
  if (result.interrupted || !isCurrent || mode !== live)          (:803)
       → reclaimAbandoned → 'interrupted' / seal                  (:809-823)
  applyPanes(...)         (:826 起，实现 :639-720)
  ┌── R3-01 新增 ──────────────────────────────────────────────┐
  │ if (!stillMine(token, snapshot)) → reclaim → 'interrupted' / seal │
  └────────────────────────────────────────────────────────────┘
  pruneMarks(state, () => stillMine(token, snapshot))    ← 守卫仍在（纵深）
  reclaim = await reclaimAbandoned(...)                  (:838)
  restoredReport → settle('release')                     (:840-853)
```

`stillMine` 的三项判据（R3-01 要求的三条全部在内）：

```ts
const stillMine = (token: number, snapshot: PersistedWorkspaceV1): boolean =>
  isCurrent(token) &&                                        // ① 代次
  deps.getMode() === 'live' &&                               // ② 模式
  deps.getState().workspaceKey === snapshot.workspaceKey;     // ③ 身份
```

`isCurrent(token)` 就是 `epoch === token`（`:394`），而用户接管一定会 `noteInteraction()` → `epoch += 1`（`:876-878`）——**因此只要用户点过任何结构性入口，第 ① 条立刻为假**，不依赖任何"猜"。

### 2.6 基线事实（R3 校正 F5，新增 F6–F8）

| # | 事实 | 证据 | 影响 |
|---|---|---|---|
| F1 | **`projectId` 永不复用**：账本含已撤销 id，启动继承，签发跳过已用名 | `project-runtime.ts:377-378`、`:386`、`:631`、`:694-708` | 删除 A 再同名添加得到 `a-2` → 新 key；旧标记不可能因此复活 |
| F2 | **Legacy 也是逐层懒加载**：以 `projectId: ''` 发 `TREE_LEVEL_PAGE` | `workspace-load.ts:174-201`、`workspace-reducer.ts:1491` | `resolveRestorableNode` 的 `!levels → null` **不能**当 `absent` |
| F3 | **`branchFullyLoaded` 是唯一可信的"已完整加载"判据** | `workspace-restore.ts:230-239` | 三态判定的核心 |
| F4 | **`applyPanes` 之后没有复检**：`:826` → `:838` → `:840` 三步零判定 | `workspace-restore.ts:826-853` | R3-01 的直接依据 |
| **F5'** | **根降级在本进程内永久**：`downgrade` 释放 handle，`refreshEntry` 对 `UNAVAILABLE` 直接 return | `:533-541`、`:510` | R2 的"同一实例内 key 抖动回来"**不成立**；回迁只能发生在重启后 |
| **F6** | **`inspectProjectRoot` 不抛异常**：所有失败收敛为 `UNAVAILABLE` | `root-status.ts:50-54` | "检查抛异常"只可能来自测试注入的 `inspectRoot`，那时 `workspaceKey()` 整体返回 `undefined` |
| **F7** | **`hints` / `pending` 只在 `restoreTabs` 返回后才有值** | `:391-392`、`:800-801` | `connectLive` 阶段被接管时两者都是空 → 必须有 `unclaimedTabs()` |
| **F8** | **`seal()` 在"用户已 adopt"时直接把门禁置 `open`** | `workspace-write-gate.ts:95-106`（adopt 分支 `:98-103`） | 接管后终态用 `seal` 不会误封；**不得**换成 `release`（release 只在 `held` 生效） |

### 2.7 缺陷清单（R3 后仍成立、由本设计消除）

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

---

## 3. 最终推荐架构（R3）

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

不变量（R3 逐条强化，实施时按编号引用）：

| # | 不变量 |
|---|---|
| I1 | V1 记录形状不变；`serializeWorkspace` 一行不改；G 项严格方案 A 一字不动 |
| I2 | 标记只存 `(projectId, path)`；无正文、无运行期 id（递归键检查） |
| I3 | 标记写入经过 `gate.allowsWrite()`，**不经过** `isLegacySnapshotWritable` |
| I4 | 恢复流程语义不变：`skipped.reason`、notice 文本、`draftsPending` 计数保持 |
| I5 | 消费是显式动作，只在 CLEAN 收敛点 |
| I6 | **任何写入都返回结果 + 阶段**（`phase`）；失败不删旧数据、不更新指针 |
| I7 | **磁盘 → hints 是单向导入，写入从 hints 导出**：任何被读入的 marks 必然先 `adopt`，因此下一次写入必然包含它们（R3-07 的根） |
| I8 | **恢复被接管后，旧任务不再产生任何副作用**（不 prune、不报 restored、不发成功 NOTICE） |
| I9 | **迁移幂等且可重试**：同一 `(from,to)` 重复执行结果相同；中间态由迁移日志承载 |
| I10 | **容量超限不静默**：脏标签永不截断；历史提示的淘汰必须 `degraded` + 一次性 NOTICE；整份超限直接拒写 |

### 3.2 数据生命周期（R3）

```mermaid
flowchart TD
  A["用户编辑（dirty=true）"] --> B{"autosave.write()<br/>gate.allowsWrite()?"}
  B -->|否| B1["'held'：什么都不写"]
  B -->|是| B0["先 flushMigrationJournal()<br/>补完上一次迁移"]
  B0 --> C["计算 marks（脏 tabs ∪ hints ∪ 未处理脏记录）<br/>mode==='live' 且 key 有效?"]
  C -->|否| C1["no-op：不得写空集合"]
  C -->|是| C2["按模式过滤 + carry 分流（R3-08）"]
  C2 --> C3{"总条数 > MAX_MARKS?"}
  C3 -->|是| C4["'too-many'：拒写<br/>旧记录逐字节保留 + 一次性 NOTICE"]
  C3 -->|否| C5["写 marks 记录（返回 ok/phase/degraded）"]
  C5 --> C6{"记录写入成功?"}
  C6 -->|否| C4
  C6 -->|是| C7{"marks 为空?"}
  C7 -->|否| C8["更新指针 unsaved:last"]
  C7 -->|是| C9["删记录；仅当指针指向本 key 才清指针"]
  C8 --> D["布局 snapshot"]
  C9 --> D
  D -->|null| D1["'skipped'：V1 记录逐字节不变"]
  D -->|非 null| D2["'written'"]

  E["关页面 / 崩溃"] --> F["重启"]
  F --> G{"readLast() 有记录?"}
  G -->|有且 key 匹配| H["读 marks → adopt 进 hints<br/>合并进快照 → 按 DR-01 跳过脏标签"]
  G -->|有但 key 不匹配| H2["ui-only（原句不变）+ adopt 当前 key 的 marks<br/>追加：另有 N 个文件未保存"]
  G -->|无| I{"unsaved:last 存在?"}
  I -->|否| I1["保持 Demo，不探测"]
  I -->|是| J{"只读探测 key 匹配?"}
  J -->|否| J1["不提示、不删、不切模式"]
  J -->|是| K["adopt → NOTICE（正文未持久化）"]

  H --> L{"用户打开该文件?"}
  H2 --> L
  K --> L
  L -->|成功且 CLEAN| M["consume：hints + 记录同删"]
  L -->|失败 / 仍脏| N["保留"]
  M --> O["下次写入不再包含它"]

  P["workspaceKey 变化"] --> Q{"新 key 有效?"}
  Q -->|否| Q1["noop：保留旧基准与旧标记"]
  Q -->|是| R["记迁移日志 {from,to}"]
  R --> S["合并五路来源（含目标已有 marks）<br/>按模式过滤 + carry"]
  S --> T["写目标记录"]
  T -->|失败| T1["回滚基准、保留 from 与 hints<br/>日志留存 → 下次写入/pagehide/重启重试"]
  T -->|成功| U["更新指针"]
  U --> V["删来源记录（读回验证）"]
  V -->|失败| V1["保留日志 → 重试只补删除"]
  V -->|成功| W["清日志条目 + replaceHints"]
```

---

## 4. 数据结构（D07 · R3）

### 4.1 键与版本

```ts
// apps/shell/src/state/unsaved-marks.ts（本轮不实现）
export const MARKS_PREFIX = 'ws:workspace:v1:unsaved:';
export const MARKS_LAST_KEY = `${MARKS_PREFIX}last`;       // 独立指针，NOT LAST_KEY
export const MARKS_MOVING_KEY = `${MARKS_PREFIX}moving`;   // 迁移日志（R3-04 新增）
export const MARKS_VERSION = 1;                            // 独立版本，不与 PERSIST_VERSION(5) 绑定

export const MAX_MARKS = 120;            // 展示集合上限 = 5 × MAX_TABS（§4.3）
export const MAX_HINTS = 96;             // 历史提示上限 = MAX_MARKS - MAX_TABS
export const MAX_CARRY = 24;             // carry 段上限（模式不匹配的条目，§7.3）
export const MAX_MOVING = 4;             // 迁移日志条目上限（FIFO）
export const MAX_MARKS_LENGTH = 768 * 1024;   // 字符数上限（口径见 §4.3）

export function unsavedMarkKey(workspaceKey: string): string {
  return `${MARKS_PREFIX}${workspaceKey}`;
}
```

三个键各司其职：`unsaved:<key>` 存"这个工作区有哪些文件曾脏"；`unsaved:last` 是"去哪里找"；`unsaved:moving` 是"哪次迁移做了一半"。**都不碰 `LAST_KEY`**。

### 4.2 记录、指针、迁移日志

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
  "carry": [                          // R3-08：与本工作区模式不匹配、但不得删除的条目
    { "projectId": "project-b", "path": "notes/b.md" }
  ],
  "degraded": false                   // 上一次写入是否发生过 hints 淘汰（§4.3）
}

// ws:workspace:v1:unsaved:last
{ "version": 1, "workspaceKey": "同一把 key", "savedAt": "…" }

// ws:workspace:v1:unsaved:moving        ← R3-04
{
  "version": 1,
  "savedAt": "…",
  "entries": [
    { "from": "旧 key", "to": "新 key", "degraded": false }
  ]
}
```

`carry` 只存同形状条目，**不参与提示、不计 `draftsPending`、不写入 V1**；它的唯一作用是让"换模式"不销毁数据（§7.3）。`degraded` 是给下一次读取的**诚实标记**：上一次写入淘汰过历史提示。

读/写 API（全文按这组签名引用）：

```ts
export interface UnsavedMarkRecord {
  exists: boolean;                    // false = 键不存在或整份校验失败（fail-closed）
  marks: UnsavedMark[];
  carry: UnsavedMark[];
  degraded: boolean;
}

export function readUnsavedMarks(workspaceKey: string): UnsavedMarkRecord;
export function readPointer(): { workspaceKey: string } | null;
export function readMoving(): { from: string; to: string; degraded: boolean }[];
export function appendMovingEntry(entry: { from: string; to: string; degraded: boolean }): boolean;
export function removeMovingEntry(entry: { from: string; to: string }): boolean;
export function clearUnsavedMarks(workspaceKey: string): void;   // 记录 + moving 里指向它的条目
```

### 4.3 容量：重新裁定（R3-06）

**先证明"只提高上限没用"**。设展示集合上限为 N，来源为：

- `state.tabs` 中真脏的 Live 标签：≤ `MAX_TABS` = **24**（`workspace-persistence.ts:35`）；
- 读回的 hints：上一次写入的条数 ≤ N；
- 目标工作区已有记录（迁移）：≤ N。

于是迁移/写入的输入上限恒为 `N + 24 > N`。**任何"只抬高 N"的方案都只是把悬崖往后推**——这就是 R2 的 64 条在真实情形下仍会被打穿的原因。

**因此 R3 同时封顶来源与容量**：

| 量 | 值 | 推导 |
|---|---|---|
| `MAX_TABS` | 24 | 既有常量（`:35`），脏标签的天然上限，**永不截断** |
| `MAX_MARKS` | **120** | `5 × MAX_TABS`（24 脏 + 96 历史），展示集合的硬上限 |
| `MAX_HINTS` | **96** | `MAX_MARKS - MAX_TABS`：脏标签占满时**保证**仍能容纳的历史提示条数（`dropped` 只在历史提示 > 96 时才 > 0） |
| `MAX_CARRY` | 24 | 一个 V1 轮次的规模，够覆盖模式切换 |
| `MAX_MARKS_LENGTH` | **768 × 1024** | 见下 |

单条最坏情形（全部取合法上限）：

| 组成 | 上限 | JSON 转义最坏 | 计 |
|---|---|---|---|
| `path` | `MAX_PATH_LENGTH = 512`（`:38`） | 控制字符 → `\uXXXX`，系数 6 | 3,072 |
| `projectId` | `MAX_ID_LENGTH = 256`（`:39`） | 系数 6 | 1,536 |
| 结构 `{"projectId":null,"path":""}` + 逗号 | — | — | 30 |
| 单条最坏 | | | **≈ 4,638** |

`(MAX_MARKS + MAX_CARRY) × 4,638 = 144 × 4,638 ≈ 667,872`，加顶层开销 ≈ 668,200 → 取 **768K 字符**，留 15% 余量。口径与 V1 一致：`encoded.length`（UTF-16 码元），依据 `workspace-persistence.ts:542`。

**三个方案的裁定**（R3-06 要求逐个评估）：

| 方案 | 做法 | 对 localStorage 配额 | 对 V1 槽位 | 对 hints 生命周期 | 页面关闭 | 启动恢复 | 多工作区切换 | 裁定 |
|---|---|---|---|---|---|---|---|---|
| **A 只提高容量** | N → 很大 | 单条记录逼近配额时整次 `setItem` 失败，反而**丢全部** | 无影响 | 无帮助 | 来不及写 | 读回仍可能超 | 无影响 | **否决**：固定点问题（上文证明），且把"局部丢"换成"整体丢" |
| **B 独立 overflow 记录** | 主记录 + `#2` 记录 | 两个键两次写，失败面翻倍 | 无影响 | consume/prune/migrate/delete **全部变两处操作** | 两次同步写 | 需读两键并合并 | 迁移要搬两键 | **否决**：来源封顶后分片没有收益，复杂度却翻倍 |
| **C 超限拒写 + 来源封顶** | `MAX_MARKS=120`、`MAX_HINTS=96`，整份超限拒写 | 单次 ≤768K 字符，远低于 5MB 配额 | 无影响 | hints 有明确上限，淘汰**可见** | 不写半份 | 读回必 ≤ 上限 | 无影响 | **采纳** |

**C 的三条纪律**：

1. **当前脏标签永不截断**：`unsavedMarksOf` 先放脏标签（≤24），它们**必然写进记录**；
2. **历史提示超限才淘汰**，且必须 `degraded: true` + `dropped: n`（来自 `partitionMarks`）+ 每工作区每会话一次 NOTICE「另有 N 条历史提示超出上限，本次未提示（记录仍保留，打开该文件后会自动清除）」——**不允许**把这种写入报成"完整保存"；
3. **整份 > `MAX_MARKS`**（只可能来自上游 bug 或未来改动）→ `{ok:false, phase:'record', reason:'too-many'}`，**旧记录逐字节保留**，内存 `hints` 不裁剪，一次性 NOTICE。绝不写半份、绝不删除。

**不选"提高容量到任意大"的补充理由**：单条记录越大，`setItem` 的一次性失败就越可能把**全部**标记带走；`MAX_MARKS_LENGTH` 是"拒绝阈值"，正常记录（几十条、路径几十字符）只有 2–6KB。

**写入优化**：仅在序列化结果与"上次写入的字符串"不同时才 `setItem`。

### 4.4 写入返回值（R3-04：必须区分阶段）

```ts
export type MarksStage = 'record' | 'pointer';            // 失败发生在哪一步

export type MarksWriteResult =
  | { ok: true; degraded: boolean }                       // 回显写入时带的降级标记
  | { ok: false; stage: MarksStage; reason: 'unavailable' | 'quota' | 'too-many' | 'too-large' | 'pointer-failed' };

export function writeUnsavedMarks(
  workspaceKey: string,
  marks: readonly UnsavedMark[],       // 已封顶（≤ MAX_MARKS）：本函数**不再截断**
  carry: readonly UnsavedMark[],       // 已封顶（≤ MAX_CARRY）
  degraded: boolean,                   // 由 collectMarks / planMarksMigration 计算后传入
): MarksWriteResult;
```

**为什么"封顶"不在这里做**：只有上游知道"哪些是脏标签、哪些是历史提示、哪些与当前模式不匹配"，才谈得上"优先保留谁"。写入函数只负责**如实落盘**与**拒绝越界**（`too-many` / `too-large`），不负责决定丢什么——这样"丢了多少"永远由 `partitionMarks` 的 `dropped` 上报，不会在写入层被悄悄抹掉。

**为什么必须分阶段**：调用方（迁移）要在"记录已写、指针没写"时**保留来源**并重试，在"记录都没写"时**回滚基准**。只给一个 `{ok:false}` 无法区分，R2 的 `if (!written.ok) return` 就把两件事混成一件。

**提交顺序（写）**：

1. 组装 `{version, workspaceKey, savedAt, marks, carry, degraded}`；`encoded.length > MAX_MARKS_LENGTH` → `{ok:false, stage:'record', reason:'too-large'}`，**不写半份**。
2. `marks.length > MAX_MARKS` → `{ok:false, stage:'record', reason:'too-many'}`（**不截断**，见 §4.3）。正常调用链上这不可能发生（`partitionMarks` 已封顶），它是**防御性**判据，防的是"未来有人绕过 partition"。
3. `setItem(unsavedMarkKey(key), encoded)`（try/catch）→ 失败 → `{ok:false, stage:'record', reason:'unavailable'|'quota'}`，**不碰指针、不碰旧记录**。
4. `marks.length > 0` → 写指针 `{version, workspaceKey: key, savedAt}`。指针写失败 → `{ok:false, stage:'pointer', reason:'pointer-failed'}`——**记录已经写好，不得回滚记录**，调用方据此保留来源并重试。
5. `marks.length === 0` → `removeItem(recordKey)`；随后**仅当** `pointer.workspaceKey === key` 才 `removeItem(pointer)`。

**为什么先记录后指针**：指针只回答"去哪儿找"。指向不存在的记录 = 启动读到空（无害）；反过来有记录无指针 = "这次不提示"（不丢数据）。两害取其轻。

**空集合的三种情形必须分开**（R10）：

| 情形 | 记录 | 指针 |
|---|---|---|
| 本工作区还有标记 | 覆盖写 | 更新为当前 key |
| 本工作区变空，**指针指向本工作区** | 删除 | **清除** |
| 本工作区变空，**指针指向别的工作区** | 删除 | **不动**（那是 B 的指针） |

**删除旧键**（迁移用）：

```ts
export function deleteUnsavedMarks(workspaceKey: string): boolean;
// 判据是"读回验证"：removeItem 之后 getItem(key) === null 才算成功。
// 不看是否抛异常（某些实现 removeItem 静默失败）。
```

### 4.5 校验与禁止字段（R11）

| 检查 | 失败处理 |
|---|---|
| JSON 可解析、是对象 | 整份视为空 |
| `version === 1` | 整份视为空 |
| `workspaceKey` 通过 `isWorkspaceKey` 且**等于请求键** | 整份视为空 |
| `savedAt` 合法 ISO | 整份视为空 |
| `marks` 是数组、长度 ≤ `MAX_MARKS`；`carry` 缺省或数组、长度 ≤ `MAX_CARRY` | 整份视为空 |
| 每条 `projectId` 为 `null` 或 `isProjectId`；`path` 通过 `isSafeRelativePath` | 整份视为空 |
| 反序列化后重新序列化长度 ≤ `MAX_MARKS_LENGTH` | 整份视为空 |

**禁止字段的检查方式必须递归检查"属性名"**，不得用字符串包含：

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

原因：`JSON.stringify(record).includes('buffer')` 对 `{"path":"buffer.md"}` 会误报——而 `buffer.md` / `content.md` 是完全合法的文件名（T33）。断言只能落在**键**上，且要覆盖嵌套对象。

### 4.6 D07 要求核对

| 要求 | 落实 |
|---|---|
| 独立键名 / 独立版本号 | §4.1（record / last / moving 三键，`MARKS_VERSION = 1`） |
| workspaceKey 身份校验 | §4.5 第 3 行（必须等于请求键） |
| projectId / path 白名单 | §4.5 第 6 行（含 `carry` 同形状） |
| 整份 fail-closed | §4.5 全部行 |
| 超配额 / 不可用降级 | §4.4 返回值 + §11 |
| 不含 buffer 等字段 | §4.5 递归键检查 |
| 不改 V1 结构 / 不覆盖旧快照 | V1 白名单 8 字段不变；标记写在自己键上 |
| **容量不矛盾**（R3-06） | §4.3 同时封顶来源与容量，超限拒写 |

---

## 5. 启动时序（D01 · R3-07）

### 5.1 三个分支

| 分支 | 条件 | 行为 |
|---|---|---|
| **A 有 V1 且 key 匹配** | `readLast()` 非空 且 `connected.workspaceKey === snapshot.workspaceKey` | 既有恢复；marks 先 `adopt` 进 hints（I7），再合并进快照（§7.2） |
| **B 有 V1 但 key 不匹配** | 同上但不等 | 既有 `ui-only / workspace-mismatch`（原句不变）；**追加**读取当前 key 的 marks、**`adoptMarkHints` 进内存**并提示；不合并进旧 V1、不 prune、不 applyUi 文件标签、不开文件 |
| **C 无 V1** | `readLast()` 为空 | 读独立指针；有指针才只读探测 Host；key 匹配才提示，**且同样 `adopt`** |

三分支**都必须**走 `adopt`（I7），否则下一次自动保存会用"空集合"覆盖掉记录——这正是 R3-07 的洞。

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
      R->>M: readUnsavedMarks(key)
      R->>R: adoptMarkHints(key, marks)
      R->>R: mergeUnsavedMarks（含溢出通道）
      R->>U: NOTICE（既有文案）
    else 不匹配
      R->>M: readUnsavedMarks(connectedKey)
      R->>R: adoptMarkHints(connectedKey, marks)
      R->>U: ui-only 原句 + 追加「另有 N 个文件未保存」
      Note over R,M: 不合并、不 prune、不开文件
    end
  else 无记录
    B->>M: readPointer()
    alt 无指针
      B->>U: 保持 Demo（不探测 Host）
    else 有指针
      B->>H: workspaceIdentity()（只读一次）
      alt 失败 或 key 不匹配
        B->>U: 什么都不做
      else 匹配
        B->>M: readUnsavedMarks(key)
        B->>R: adoptMarkHints(key, marks)
        B->>U: NOTICE「N 个文件曾有未保存修改（正文未持久化）」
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
const marks = readUnsavedMarks(connected.workspaceKey);
restorer.adoptMarkHints(connected.workspaceKey, marks);   // ★ R3-07
```

否则 `hints` 为空 → 下一次 `writeMarksIfAllowed` 计算的集合为空 → `writeUnsavedMarks(key, [], carry)` 走"空集合"分支 → **记录被删、指针被清**。这就是"展示过、然后消失"的完整成因（T43 专门守它）。

`adoptMarkHints` 的语义：把 marks **并入** `hints`（按 identity 去重、按 `MAX_HINTS` 封顶）；幂等；不改变 `pending`；不产生消费。

### 5.4 分支 C 的约束（同 R1）

1. 不切模式、不 `loadWorkspace`、不 `applyUi`、不 `HYDRATE`、不开文件。
2. 身份不匹配**不删**任何标记（可能只是 Host 没起，或先后用过两个工作区）。
3. `workspaceIdentity()` 是**只读**健康检查（`client-api.ts:756`，返回 `{workspaceMode, workspaceKey}`，形状见 `:562-566`），只调一次。
4. 与 StrictMode 共存：沿用 `bootStarted` ref（`DocumentActionsContext.tsx:1126-1127`）。

### 5.5 seed 的"按指针认领"（R3-05 配套）

根降级在本进程内永久（F5'），因此**回迁只可能发生在重启后**。重启后 `state.workspaceKey` 会回到**原来的 key**，而标记还留在 `unsaved:<…-unavailable>` 那把键上——它不会被凭空找到（`StorageLike` 没有枚举接口，`workspace-persistence.ts:84-88`）。唯一的线索是 `unsaved:last` 指向它。

因此 `seed` 不能只读 `readUnsavedMarks(next)`：

```ts
// readUnsavedMarks(key) → { exists, marks, carry, degraded }（§4.2）
function seedSources(next: string): { marks: UnsavedMark[]; carry: UnsavedMark[] } {
  const own = readUnsavedMarks(next);
  const pointer = readPointer();
  const source = { marks: [...own.marks], carry: [...own.carry] };
  if (!pointer || !isWorkspaceKey(pointer.workspaceKey) || pointer.workspaceKey === next) {
    return source;
  }
  // 指针指向另一把 key：它可能是"上一次会话降级后的临时身份"。
  // 只按**仍然存在的 projectId** 认领，别的工作区的条目会被全部过滤掉（F1 保证 id 不撞）。
  const other = readUnsavedMarks(pointer.workspaceKey);
  return {
    marks: [...source.marks, ...other.marks],
    carry: [...source.carry, ...other.carry],
  };
}
```

- 认领后按 §7.3 过滤并 `adoptMarkHints`（内存持有，I7）；**来源不在 seed 里删除**，而是记一条迁移日志，等 `unsaved:<next>` 真正写出来之后由 `flushMigrationJournal()` 补删——否则"内存持有 + 来源已删 + 页面崩溃"会让这批提示彻底消失。
- 这一条同时修掉 R2 遗留的风险"交替使用两个工作区时，另一个的提示只在它下次连接时才能恢复"：现在换回来时就能认领。

### 5.6 D01 要求核对

| 要求 | 落实 |
|---|---|
| 不破坏 `LAST_KEY` | 只在独立键上读写 |
| Demo 不无条件连 Host | 仅分支 C 且指针存在时探测一次 |
| 处理"标记存在但无 V1 记录" | 分支 C |
| 验证 Host 身份匹配 | 精确比对（C）与 `matched`（A/B） |
| 不把标记恢复当布局恢复 | §5.4 第 1 条 + 分支 B 不合并 |
| V1 存在但 key 不匹配 | 分支 B |
| **三分支都必须 adopt**（R3-07） | §5.1 末段 + §5.3 |
| **重启后回迁**（R3-05） | §5.5 指针认领 |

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
export function writeMarksIfAllowed(
  state: WorkspaceState,
  hints: readonly PersistedTab[],
  restorer: MarkHintPort,
): void {
  if (state.mode !== 'live') return;                    // ① Demo：不清 Live 标记
  if (!isWorkspaceKey(state.workspaceKey)) return;      // ② 待同步：不写假键

  flushMigrationJournal(state.workspaceKey);            // ③ R3-04：先补完上一次迁移

  const live = collectMarks(state, hints, restorer);      // ④ 五路来源（§7.1，已按 MAX_MARKS 封顶）
  const stored = readUnsavedMarks(state.workspaceKey);    // ④' 只为了取 carry（它不在 hints 里）
  const pool = dedupe([...live.marks, ...stored.carry]);  //     carry 参与再判定（§7.3）
  const part = partitionMarks(                            // ⑤ 三段式：展示 / 暂存 / 淘汰
    pool,
    state.workspaceMode,
    new Set(state.projects.map((p) => p.projectId)),       //    alive
    live.dropped,                                         //    collectMarks 已经淘汰的那部分
  );

  const result = writeUnsavedMarks(state.workspaceKey, part.marks, part.carry, part.dropped > 0);
  if (!result.ok) {                                       // ⑥ 失败一律不谎报
    notifyMarksFailureOnce(state.workspaceKey, result.reason);
    return;
  }
  if (result.degraded) notifyDroppedHintsOnce(state.workspaceKey, part.dropped);
}
```

`stored.carry` 必须在写入时读回来：`hints` 里**不含** carry（它不产生提示），若只在内存里维护，"模式切回"就再没有入口把它捞回来。代价是每次真正写盘前多一次 `getItem`（只在 `write()` 里、不是每个 tick），记录缺失时直接跳过。

**为什么这里不需要再切一次 `MAX_MARKS`**：`partitionMarks` 内部已经做了 `eligible.slice(0, MAX_MARKS)`，并把多出来的降级进 `carry`（carry 也装不下才计入 `dropped`）。这条路径下 carry 的条目按定义与当前模式不匹配，不会额外挤占展示集合；模式切换时它们经同一条 `partitionMarks` 重新判定，仍然受同一套上限约束。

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
| **先补完迁移**（R3-04） | ③ |

### 6.3 迁移重试挂在写入前面（R3-04 的核心）

`auotsave.schedule()` 在**任何** `state` 变化后都会排一次 400ms 定时器（`DocumentActionsContext.tsx:1176-1179`），`pagehide` 会同步 `flush()`（`:1182-1192`）。因此把"补完迁移"放在 `write()` 里，就自动获得三个重试入口：

| 入口 | 触发条件 | 是否同步 |
|---|---|---|
| 自动保存 tick | 任何 state 变化（含用户点一下界面） | 是（storage 同步） |
| `pagehide` | 关页面 / 刷新 / 崩溃前 | 是 |
| 启动 | 读 `unsaved:moving` | 是 |

再加一条**显式**触发：迁移返回 `ok:false` 时，Provider 立刻 `autosaveRef.current?.schedule()`（不必等用户操作）。为避免"每 400ms 空转"，重试有**会话内预算**：最多 5 次自动重试，之后只在"key 变化 / 用户结构操作 / `pagehide`"时再试（§11.3）。

### 6.4 空集合与指针（R10）

- 只有 ①② 通过、且过滤后真的为空时才写空集合；
- 写空集合时按 §4.4 的表处理指针：**只有指针指向本 key 才清**；
- 记录写失败（`ok:false`）→ 指针不动，旧记录保持原状。

### 6.5 为什么"snapshot 返回 null ≠ 标记可写"

`snapshot()` 返回 null 有四种原因：无 key、`mode !== 'live'`、形状缺口、成员关系缺口。只有最后一种应"布局不写、标记照写"；前三种连标记也不能写。把标记挂在 `snapshot` 之后，会在 Demo/待同步时写出空集合 → 清空已有 Live 标记。

---

## 7. 读取与合并（D03 · R3-02 / R3-03 / R3-07 / R3-08）

### 7.1 标记来源（R3-02：五路）

先定义 restorer 侧的最小端口（新增的只有 `adoptMarkHints` / `replaceHints` / `unclaimedTabs` 三个，其余是既有接口）：

```ts
/** restorer 侧端口：纯数据进出，不含 React / DOM 依赖。 */
export interface MarkHintPort {
  /** 并入内存提示（按 identity 去重、按 MAX_MARKS 封顶）；幂等。 */
  adoptMarkHints(workspaceKey: string, marks: readonly UnsavedMark[]): void;
  /** 用给定集合**替换**内存提示（迁移成功 / prune 成功 / 消费之后）。 */
  replaceHints(next: readonly PersistedTab[]): void;
  /** 当前内存提示（只读快照）。 */
  unsavedHints(): readonly PersistedTab[];
  /** 恢复**还没处理到**的记录条目；正常完成时为空（R3-02 新增）。 */
  unclaimedTabs(): readonly PersistedTab[];
  /** 恢复报为"未处理"的条目（既有）。 */
  pendingTabs(): readonly PersistedTab[];
}
```

```ts
export interface MarkSources {
  readonly marks: UnsavedMark[];      // 展示集合（脏 tabs ∪ hints ∪ 历史脏记录）
  readonly dropped: number;           // 因 MAX_HINTS 被淘汰的历史提示数
}

export function collectMarks(
  state: WorkspaceState,
  hints: readonly PersistedTab[],
  restorer: MarkHintPort,
): MarkSources {
  const out: UnsavedMark[] = [];
  const seen = new Set<string>();
  const push = (projectId: string | null, path: string): boolean => {
    if (!isSafeRelativePath(path)) return false;
    if (projectId !== null && !isProjectId(projectId)) return false;
    const key = `${projectId ?? ''}\u0000${path}`;
    if (seen.has(key)) return false;
    seen.add(key);
    out.push({ projectId, path });
    return true;
  };

  // 优先级 1：当前真正脏的 Live 标签（永不截断）
  for (const tab of state.tabs) {
    if (tab.mode !== 'live') continue;
    if (!hasUnconfirmedEdits(tab)) continue;
    push(tab.projectId, tab.path);
  }

  // 优先级 2：内存里未经处理的历史提示（restoreTabs 判定过的）
  for (const hint of hints) {
    if (hint.mode !== 'live') continue;
    push(hint.projectId, hint.path);
  }

  // 优先级 3：恢复**还没跑到**就中断的那些记录条目（R3-02 ⑤，见下）
  for (const tab of restorer.unclaimedTabs()) {
    if (tab.mode !== 'live') continue;
    if (tab.hadUnsavedChanges !== true) continue;      // ★ 只认"明确记过脏"的
    push(tab.projectId, tab.path);
  }
  for (const tab of restorer.pendingTabs()) {
    if (tab.mode !== 'live') continue;
    if (tab.hadUnsavedChanges !== true) continue;      // ★ 普通待恢复标签不算
    push(tab.projectId, tab.path);
  }

  /*
   * 封顶：脏标签在**前**（≤ MAX_TABS = 24），所以 `slice(0, MAX_MARKS)` 在任何情况下
   * 都完整保留它们；被截掉的**只可能是历史提示**，且截多少由 `dropped` 如实上报
   * （§4.3 的 degraded 通道，不是静默丢弃）。
   */
  const capped = out.slice(0, MAX_MARKS);
  return { marks: capped, dropped: out.length - capped.length };
}
```

三条硬规则：

- **`pendingTabs()` 不能整体混入**：pending 的语义是"恢复没走完"（`:489-505`、`:800-801`），不代表有未保存内容。只有 `hadUnsavedChanges === true` 的条目才是历史提示（T37 专门断言这一点，M25 攻击它）。
- **`unclaimedTabs()` 是 R3 新增的访问器**：`hints` / `pending` 在 `connectLive()` 阶段都是空的（F7），而 `snapshot.tabs` 里的 `hadUnsavedChanges` 是真信息。实现上，`run()` 在 `readLast()` 之后把 `snapshot.tabs` 记进 `unclaimed`，`restoreTabs` 返回后清空（此后由 `hints` / `pending` 承载）。
- **顺序稳定**：脏 tabs（`state.tabs` 顺序）→ hints（进入集合的顺序）→ unclaimed → pending；同一 identity 只出现一次。

### 7.2 合并进快照 + 溢出通道（R6）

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

规则：

1. 已在快照里的条目：只把 `hadUnsavedChanges` 由 `false` 升级为 `true`（**不动顺序、不动 `panes.tabIndex`**）。
2. 不在快照里的条目：在 `MAX_TABS` 以内追加为"提示条目"（`mode:'live'`、`hadUnsavedChanges:true`）。
3. 超出 `MAX_TABS` 的条目 → 放进 `overflow`，**不丢弃**。
4. `overflow` 由恢复流程交给 `restorer.adoptMarkHints()`：它们**不进入快照、不参与 `tabIndex`**，但计入 `draftsPending` 与 notice 计数。
5. 溢出条目在下次 V1 写入时同样因为 `MAX_TABS` 放不进去——它们会一直留在 marks 记录里（独立容量 120 > 24），直到用户打开该文件（消费）或文件消失（prune）。

`draftsPending` 调整：`restoredReport.draftsPending = result.draftsPending + overflow.length`。

### 7.3 模式过滤、carry 段与容量分流（R3-08）

R2 的过滤是 `m.projectId === null || alive.has(m.projectId)`——它把 **null（Legacy）条目带进了 Multi**。R3 改为三段式：**可展示 / 可暂存 / 必须丢弃**，并且把"容量放不下"也走暂存，而不是直接丢。

```ts
// ① 与当前模式匹配，可以展示
function isEligible(m: UnsavedMark, mode: WorkspaceMode, alive: ReadonlySet<string>): boolean {
  if (!isSafeRelativePath(m.path)) return false;
  return mode === 'legacy'
    ? m.projectId === null
    : m.projectId !== null && alive.has(m.projectId);
}

// ② 与当前模式不匹配，但身份仍然可信 → 暂存（不能删）
function isRetainable(m: UnsavedMark, mode: WorkspaceMode, alive: ReadonlySet<string>): boolean {
  if (!isSafeRelativePath(m.path)) return false;
  return mode === 'legacy'
    ? m.projectId !== null && alive.has(m.projectId)
    : m.projectId === null;
}
// 既不可展示也不可暂存 = 项目已被移除 → "必须丢弃桶"（§9.4）

export interface MarksPartition {
  marks: UnsavedMark[];   // 展示集合（≤ MAX_MARKS）
  carry: UnsavedMark[];   // 暂存（≤ MAX_CARRY）：不提示，但记录里还在
  /**
   * **没能进入展示集合**的条数（= 降级进 carry 的 + 连 carry 都放不下真的丢掉的）。
   * 之所以把"降级进 carry"也算进来：carry 不产生提示，对用户而言这条提醒确实没了；
   * 只有如实计数才能让调用方发 NOTICE，而不是假装一切正常（R3-06 的"不谎"）。
   */
  dropped: number;
}

export function partitionMarks(
  pool: readonly UnsavedMark[],
  mode: WorkspaceMode,                       // 'legacy' | 'multi'（client-api.ts:24）
  alive: ReadonlySet<string>,
  alreadyDropped = 0,                        // collectMarks 里已被淘汰的那部分
): MarksPartition {
  const eligible = pool.filter((m) => isEligible(m, mode, alive));
  const mismatch = pool.filter((m) => isRetainable(m, mode, alive));
  const marks = eligible.slice(0, MAX_MARKS);
  /*
   * 展示集合放不下的**不丢**，先降级进 carry（模式切回或腾出空间后自动回流）；
   * 只有 carry 也装不下时才真的丢弃。这一步是 R3-06 与 R3-08 的交点：
   * 模式切换会让 carry 条目重新变成 eligible，若不这样兜底，一次切换就能把
   * 展示集合顶爆 MAX_MARKS。
   */
  const overflow = eligible.slice(MAX_MARKS);
  const carryPool = dedupe([...mismatch, ...overflow]);
  const carry = carryPool.slice(0, MAX_CARRY);
  return {
    marks,
    carry,
    dropped: alreadyDropped + overflow.length + (carryPool.length - carry.length),
  };
}
```

四个方向的行为（R3-08 要求逐条明确）：

| 迁移 | `marks` | `carry` | 丢弃 |
|---|---|---|---|
| Legacy → Legacy | `projectId === null` | 空（上一轮 carry 里的 null 已回流进 marks） | 无 |
| Legacy → Multi | `projectId ∈ alive` | `null` 条目 → carry | 无（null 不丢，进 carry） |
| Multi → Legacy | `null` 条目 | `projectId ∈ alive` → carry | 无（项目条目进 carry） |
| Multi → Multi | `projectId ∈ alive` | `null` 条目 → carry | 只有"项目已被移除"的条目（§9.4 必须丢弃桶） |

**carry 的读回**：`readUnsavedMarks` 同时返回 `{marks, carry}`；写入前 `pool = dedupe([...live.marks, ...stored.carry])`，因此 carry 里的条目**每次都被重新判定**一次——合法就回流 `marks`，不合法就留在 carry，放不下就计入 `dropped`。这样"模式来回切"不会丢数据，也不会重复提示。

**carry 的三条纪律**：不参与 `unsavedMarksOf`；不计 `draftsPending`、不进 notice；不计 `MAX_MARKS`（独立 `MAX_CARRY`，但同受 `MAX_MARKS_LENGTH` 约束）。

### 7.4 不变量 I7（R3-07 的根）

> **任何被读入内存的 marks，必须先 `adopt` 进 `hints`；写入只从 `state.tabs` ∪ `hints` 派生。**

由此可证：读到 N 条 → `hints` 含 N 条 → 下一次写入的集合同样含这 N 条（除非被消费/prune）→ **不会被空集合覆盖**。

违反 I7 的三种写法都会导致"提示消失"：分支 B 只 `console`/只 NOTICE 不 adopt（R3-07）；`seed` 只读不 adopt；迁移成功后只 `replaceHints` 不 adopt 新集合。

**磁盘 → hints 是单向导入，禁止反向**：不允许"从 hints 反推磁盘"作为写入来源——那会让 consume / prune 的删除立刻被下一次写入撤销（R2 §10.2 的坑）。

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

### 8.2 契约

```ts
export interface MarkConsumer {
  /** 从 hints 与 marks（含 carry）三处删除同一 `(projectId, path)`；幂等。 */
  consume(projectId: string | null, path: string): void;
}
```

- `hints` 与记录同删：`replaceHints(next)` + `writeUnsavedMarks(key, next, stored.carry, false)`——**`carry` 必须从当前记录读回来原样写回**，否则一次消费就会把"暂存条目"清空（§7.3）；
- 之后 `autosave.schedule()`（`pagehide` 会同步 flush）；
- 精确匹配，不按 path 模糊匹配（Legacy 与 Multi 可能同名）；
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
    const sources = seedSources(next);                 // ★ R3-05：含指针认领（§5.5）
    const alive = new Set(state.projects.map((p) => p.projectId));
    const merged = dedupe([...sources.marks, ...sources.carry]);
    restorer.adoptMarkHints(next, partitionMarks(merged, state.workspaceMode, alive).marks);
    /*
     * 不在这里删来源：此刻 `unsaved:<next>` 还没写过，删掉指针那把键就等于
     * 扔掉唯一副本。交给迁移日志 —— 等第一次成功写入之后由
     * `flushMigrationJournal()` 补删（R3-04 的机器，不在 seed 里另写一套）。
     */
    const pointer = readPointer();
    if (pointer && isWorkspaceKey(pointer.workspaceKey) && pointer.workspaceKey !== next) {
      appendMovingEntry({ from: pointer.workspaceKey, to: next, degraded: false });
    }
    return;
  }

  const outcome = runMarksMigration({ from: plan.from, to: next, state, restorer });
  if (outcome.status === 'partial') {
    lastValidKeyRef.current = plan.from;    // ★ 回滚基准：下次变化还会再试
    autosaveRef.current?.schedule();        // ★ R3-04：不必等用户操作
  }
}, [state.workspaceKey]);
```

### 9.2 迁移集合（R3-02 + R3-03）

R2 的来源只有 `旧磁盘 marks ∪ hints`，R3 补齐为五路：

```ts
export interface MigrationPlan {
  from: string;
  to: string;
  marks: UnsavedMark[];      // 过滤后的目标集合（≤ MAX_MARKS）
  carry: UnsavedMark[];      // （≤ MAX_CARRY）
  sourceCount: number;       // 过滤前的条目数（判定"是否一条没丢"）
  dropped: number;           // 因封顶被淘汰的历史提示数（> 0 → degraded）
}

export function planMarksMigration(args: {
  from: string;
  to: string;
  state: WorkspaceState;
  restorer: MarkHintPort;
  hints: readonly PersistedTab[];
}): MigrationPlan {
  const fromDisk = readUnsavedMarks(args.from);          // ① 来源工作区
  const toDisk = readUnsavedMarks(args.to);              // ② 目标工作区已有（R3-03）
  const live = collectMarks(args.state, args.hints, args.restorer);  // ③ ④ ⑤

  const union = dedupe([
    ...fromDisk.marks, ...fromDisk.carry,
    ...toDisk.marks,   ...toDisk.carry,
    ...live.marks,
  ]);
  const alive = new Set(args.state.projects.map((p) => p.projectId));
  /*
   * 与写入路径**同一个**分段函数：否则"迁移时怎么分"和"自动保存时怎么分"
   * 会出现两套容量与 carry 规则，读者无法判断哪一套是真的（R3-06 / R3-08 的交点）。
   */
  const part = partitionMarks(union, args.state.workspaceMode, alive, live.dropped);
  return {
    from: args.from,
    to: args.to,
    marks: part.marks,
    carry: part.carry,
    sourceCount: union.length,
    dropped: part.dropped,
  };
}
```

五路来源各解决一个问题：

| # | 来源 | 解决 | 测试 |
|---|---|---|---|
| ① | `readUnsavedMarks(from)` | 历史提示跨身份存活 | T10 / T16 |
| ② | `readUnsavedMarks(to)` | **目标已有记录被覆盖**（R3-03） | T38 |
| ③ | `state.tabs` 真脏 | 还没被 autosave 写过的脏标签 | T36 |
| ④ | `restorer.unsavedHints()` | V1 带来的历史提示（R7） | T29 |
| ⑤ | `unclaimedTabs()` / `pendingTabs()` 里 `hadUnsavedChanges` | 恢复没跑到标签就中断（R3-02） | T37 |

**R3-03 的两条硬规则**：

1. **目标已有记录必须并进来**：`union` 里包含 `toDisk`，所以"来源为空"不会把目标清空——最多写回它自己原来那些条目。M26 攻击这一点（去掉 `toDisk` → T38 红）。
2. **来源删除是新旧内容的最后保险**：只有"目标写成功 + `plan.dropped === 0`（一条没丢）"才允许删 `from`；`degraded` 时**不删**（§11.3），因为被淘汰的历史提示只在 `from` 里还有副本。

### 9.3 迁移状态机与日志（R3-04）

R2 的写法是"一次 attempt + 失败回滚基准"，并声称"下一次身份变化或下次写入会重试"。**后者不成立**：`useEffect(..., [state.workspaceKey])` 在 key 不变时不会重跑。R3 用**显式状态机 + 迁移日志**取代它。

状态：

| # | 状态 | 判据 | 下一步 |
|---|---|---|---|
| 1 | `idle` | 无日志条目 | — |
| 2 | `planned` | 日志里有 `{from,to}`，目标记录未写 | 写目标（含指针） |
| 3 | `record-written` | `writeUnsavedMarks` 返回 `ok` | 删来源 |
| 4 | `source-deleted` | `deleteUnsavedMarks(from) === true` | 清日志 → `done` |
| 5 | `done` | 日志条目已删 | `idle` |
| 6 | `partial` | 任一步失败但**已落盘的部分保留** | 保留日志，等重试 |
| 7 | `unknown` | 存储不可用 / 读回无法确认 | 保留日志 + 保留 `hints`，**不推进基准** |

```ts
export interface MarksMigrationOutcome {
  status: 'done' | 'partial' | 'unknown';
  stage: 'plan' | 'record' | 'pointer' | 'source';
  reason?: 'unavailable' | 'quota' | 'too-many' | 'too-large' | 'pointer-failed';
}

export function runMarksMigration(args: {
  from: string; to: string;
  state: WorkspaceState; restorer: MarkHintPort; hints: readonly PersistedTab[];
}): MarksMigrationOutcome;
```

执行顺序（每一步都可单独重试）：

```
1. plan = planMarksMigration(args)                     // 含 dropped
2. appendMovingEntry({from, to, degraded:false})      // ★ 先落日志：崩溃后仍可发现
3. r = writeUnsavedMarks(to, plan.marks, plan.carry, plan.dropped > 0)
   ├─ r.ok === false && r.stage === 'record'  → 'partial'@record   （保留 from、保留 hints、回滚基准）
   ├─ r.ok === false && r.stage === 'pointer' → 'partial'@pointer  （记录已写，保留 from，重试只补指针）
   └─ r.ok === true → 继续
4. if (r.degraded) → 日志条目置 degraded:true，**不删 from**，返回 'partial'@source
5. deleted = deleteUnsavedMarks(from)                  // 读回验证
   ├─ false → 'partial'@source                          （日志保留，重试只补删除）
   └─ true  → 继续
6. removeMovingEntry({from,to})；restorer.replaceHints(plan.marks)；→ 'done'
```

`flushMigrationJournal(currentKey)`（在 `write()` 里每次调用）：

```ts
export function flushMigrationJournal(currentKey: string): void {
  for (const entry of readMoving()) {
    const target = readUnsavedMarks(entry.to);
    if (target.exists) {
      // 目标记录**已经落盘** → 只补最后一步删除（来源已不在也算成功）
      if (deleteUnsavedMarks(entry.from)) removeMovingEntry(entry);
      continue;
    }
    /*
     * 目标记录不存在。分两种：
     * - `to` 已经不是当前 key：这次迁移从未成功落盘 → 作废待办（来源仍在，不丢数据）。
     * - `to` 就是当前 key：seed 刚记下待办，第一次写入还没发生 → **什么都不做**。
     *   ★ 这一支绝不能用 `entry.to === currentKey` 当作"目标已存在"去删来源，
     *     否则会把唯一副本删掉（T22 / T39 都会红）。
     */
    if (entry.to !== currentKey) removeMovingEntry(entry);
  }
}
```

`flushMigrationJournal` 是**幂等**的：重复运行只会重复 `removeItem`（第二次返回 `false` 后因 `getItem === null` 也算成功，见 `deleteUnsavedMarks` 的判据）。

**R3-04 要求逐个回答**：

| 问题 | 答案 |
|---|---|
| 目标记录成功、指针失败怎么办？ | `'partial'@pointer`：记录保留（它是**更完整**的那一份），来源不删，日志保留；下一次 `write()` 先补指针（重写同一份内容），再删来源 |
| 指针成功、来源删除失败怎么办？ | `'partial'@source`：日志保留；重试只做 `deleteUnsavedMarks(from)`；目标不重复添加（写入是"覆盖为该集合"，不是 append） |
| 新旧两个记录同时存在怎么办？ | 允许的中间态。读侧只认 `unsaved:<当前key>`，不会重复提示；日志保证最终删除。**不得**为了"消掉重复"去删目标 |
| 当前 key 已经变化，但迁移未完成？ | 新 key 触发新的 `plan`（基准是上次**有效** key）；旧日志条目若 `to` 已有记录 → 只补删除；若 `to` 无记录 → 条目作废（来源仍在，下次身份回来时仍能读） |
| 页面即将关闭时如何处理？ | `pagehide` → `autosave.flush()` → `write()` → `marks?.()` → `flushMigrationJournal()`，**同步**完成（storage 是同步 API），不需要 `beforeunload` 异步技巧 |
| 下次普通 autosave 如何触发重试？ | 每次 `write()` 先 `flushMigrationJournal`；失败时 Provider 额外 `schedule()` 一次；会话内最多 5 次自动重试，之后等 key 变化 / 用户结构操作 / `pagehide` |
| 重启后如何识别未完成迁移？ | 读 `unsaved:moving`：`to` 有记录则补删来源；`to` 无记录则条目作废（数据仍在来源键） |

**为什么日志必须"先写"**：若先写目标再写日志，崩溃发生在两者之间就会出现"目标已更新、来源仍在、没有任何线索"的孤儿态——重启后无法判断该删谁。先落日志则最坏情况是"日志说有迁移、实际没做"，`flushMigrationJournal` 读回发现目标不存在 → 直接作废条目，**无害**。

### 9.4 三个桶（含 carry）（R3-08）

| 桶 | 判定 | 处置 |
|---|---|---|
| 可迁移（`marks`） | 与当前 `workspaceMode` 匹配且项目仍存在 | 写目标键，进入提示集合 |
| **暂存（`carry`）** | 身份有效但与当前模式不匹配（如 Multi 里的 `null` 条目） | 写目标键的 `carry` 段；不提示、不计 `draftsPending` |
| 必须丢弃 | `projectId` 非空但已不在 `state.projects`（项目被移除） | 不写；随来源键删除 |
| 暂不能确认 | `next` 为 null / 非法 | 原地保留（不迁移、不删除），基准不动 |

### 9.5 A、B 两个项目各有提示，移除 A 后 B 怎么办

- 新 key = `sha256(B 的 canonicalRoot + rootToken)`；`marks` 只留 B 的条目；
- 写 `unsaved:<新 key>` → 成功后删 `unsaved:<旧 key>` → `replaceHints([B])`；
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
| 根暂时不可用（U 盘拔出、网络盘掉线、权限被改） | **否**（降级永久） | **是**（根回来后重新 ACTIVE） | 去程迁到 `…-unavailable` 键；回程靠 §5.5 的指针认领 |
| 根被替换（换成另一个目录 / 同一路径重建） | 否 | **否**（identity 不一致 → 仍 UNAVAILABLE） | 留在 `…-unavailable` 键，等用户把根放回；**不会误报** |
| 添加/移除后集合复原（id 未变） | 是 | 是 | 保留 |

**结论**：

1. 迁移仍然必须是"迁移"，不是因为"同名重加会回同一个 key"（假的），而是因为**集合复原**（用户加回同一个项目、移除一个只用过一次的项目）与**重启后的根恢复**（真实）。
2. 根降级是**一次性去程**，不会在同一会话里抖动 → R2 的"迁移两次小写入"应改为"一次去程 + 重启后一次回程"。
3. 也因此 §5.5 的指针认领是**必需**的，不是优化。

### 9.7 根被替换的误报风险（修正 R2 §9.5）

R2 说"无法区分根被替换与根暂时不可用后恢复"。**R3 修正**：这两者在**同一进程内根本不会混淆**（都是永久降级，key 都变成 `unavailable`），真正的混淆点只有**重启之后**：

- 根被换成另一个目录（同路径、`projectId` 未变、`rootToken` 变了）→ 重启时 `buildEntry` 比对配置里的 identity → **仍 UNAVAILABLE**（`:636-643`），所以**连 ACTIVE 都进不去**，标记停在 `…-unavailable` 键上，不会误报。
- 只有当**用户重新以同一路径添加项目**（新 grant 写回配置）时，`projectId` 才会变（F1）→ 新 key → 旧标记被 §9.4 的"项目已移除"桶丢弃 → 也不会误报。

因此 R2 的 P2 风险"可能对新根同路径文件误报"**应当降级**：真实的误报窗口需要"同一个 `projectId` 指向了不同目录"，而 Host 的两道身份比对（`canonicalRoot`、`rootToken`）在加载期与每次 `workspaceKey()` 都会拦住它。剩下的唯一情形是**用户手工改配置文件里的 `rootDir` 同时保留 grant**，属于人为篡改，按 §4.5 的 fail-closed 处理（读回校验不含 rootDir，无法阻止；登记为 P3）。

### 9.8 为什么 `replaceHints` 必须是替换

`carryOver`（`workspace-persistence.ts:261-278`）会把 `hints` 里"当前没打开"的条目写进下一次 V1 记录。若迁移用并集，被移除项目的提示会留在 `hints` 里 → 下次写入重新进入 V1 → 又被 `unsavedMarksOf` 派生回标记。**迁移等于白做，且被删项目的提示永久复活。**

反过来，"替换掉的内存提示会不会丢数据"？不会：标记每次都由 `state.tabs`（当前真实脏状态）∪ `hints` 重算；当前仍打开的脏标签永远由 `state.tabs` 补回来，被替换掉的只可能是"历史上脏、当前没打开"的条目——这批条目正是 `readUnsavedMarks(from)` / `readUnsavedMarks(to)` 的内容，已并入 `plan.marks`。

**R3 的补充**：`replaceHints` 只能在 `status === 'done'` 之后调用；`partial` / `unknown` 时**必须保留旧 `hints`**（否则内存比磁盘更新，用户会看到提示消失而记录还在）。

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
| **来源含当前脏标签**（R3-02） | §9.2 ③ |
| **来源含目标已有记录**（R3-03） | §9.2 ② |
| **失败可重试且跨重启可完成**（R3-04） | §9.3 日志 + §6.3 三个入口 |
| **根生命周期正确**（R3-05） | §9.6 |
| **模式过滤正确**（R3-08） | §7.3 / §9.4 |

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

### 10.2 清理必须同步 hints（R4）

```ts
// prune（Provider 侧，同步）
function pruneMarks(state: WorkspaceState, guard: () => boolean): void {
  if (!isWorkspaceKey(state.workspaceKey)) return;
  const record = readUnsavedMarks(state.workspaceKey);
  const keptMarks = record.marks.filter(
    (m) => classifyRestorablePath(state, m.path, m.projectId) !== 'absent',
  );
  const keptCarry = record.carry.filter(
    (m) => classifyRestorablePath(state, m.path, m.projectId) !== 'absent',
  );
  const hints = restorer.unsavedHints();
  const keptHints = hints.filter(
    (h) => classifyRestorablePath(state, h.path, h.projectId) !== 'absent',
  );
  if (keptMarks.length === record.marks.length && keptHints.length === hints.length) return;
  if (!guard()) return;                       // ★ 写入前复核（R8 保留，R3-01 再加一道前置退出）
  const written = writeUnsavedMarks(state.workspaceKey, keptMarks, keptCarry, record.degraded);
  if (!written.ok) return;                    // 写失败：宁可保留（下一次再试）
  restorer.replaceHints(keptHints);           // ★ 两处同删（R4）
}
```

三条纪律：

1. `present` / `unknown` **一律保留**；
2. 只有磁盘写成功后才 `replaceHints`；写失败时磁盘与内存都保持原样（否则内存删了、磁盘没删 → 下次写入又写回来，且本次会话不再提示）；
3. **prune 也要处理 `carry`**（R3-08 新增）：carry 里的条目同样会指向已删除的项目/文件，不清理会永久累积。

### 10.3 清理时机与接管退出（R3-01 的核心）

| 时机 | 是否清理 | 理由 |
|---|---|---|
| 恢复 `status === 'restored'`，`applyPanes` 之后、`settle` 之前 | **是** | 层表已加载、项目状态已确定 |
| **`applyPanes` 之后发现已被接管** | **否**（整条恢复路径提前退出） | 旧任务不得动新工作区的数据 |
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
  const interrupted = emptyReport({
    status: 'interrupted',
    reason: 'superseded',
    workspaceKeyMatched: true,
    uiRestored: true,
    tabsRequested: snapshot.tabs.length,
    tabsRestored: result.restored.length,
    draftsPending: result.draftsPending,
    skipped: result.skipped,
    reclaim,
  });
  const next = { ...interrupted, notice: buildNotice(interrupted) };
  deps.dispatch({ type: 'NOTICE', message: next.notice });
  return settle(next, 'seal');
}

deps.pruneMarks?.(deps.getState(), () => stillMine(token, snapshot));
const reclaim = await reclaimAbandoned(result.abandoned);
// …restored 报告…
```

**旧 View 回收为什么仍然安全**（不能因为怕就先删掉既有行为）：

- `reclaimStaleViews` 先 `await Promise.all([...inFlight.values()])`，把所有在途打开等干净（`open-document.ts:1036-1043`）；
- `keep` 列表按**全部实例**的 Host View 构建（`:1044-1048`），因此用户刚接管打开的那个 View 必在 keep 里，不会被关；
- 既有 `interrupted` 分支（`:803-823`）本来就这么做，注释写明"刚被用户接管打开的那个由打开路径自己回收，且它的新 View 在 keep 列表里"。

所以 R3-01 **照抄这个顺序**，不新增、不删除任何回收行为。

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
| **接管后不清理**（R3-01 升级） | §10.3 提前退出（prune 不被调用） |
| **carry 也清理**（R3-08） | §10.2 第 3 条 |

---

## 11. 失败降级（R3）

### 11.1 失败矩阵

| 失败 | 影响 | 处置 | 后果 |
|---|---|---|---|
| `localStorage` 不可用 | 标记读写全失效 | `{ok:false, stage:'record', reason:'unavailable'}` | 不删旧数据、不更新指针；内存 `hints` 保留（本次会话仍提示） |
| `QuotaExceededError` | 本次未写 | `{ok:false, stage:'record', reason:'quota'}` | 迁移中止、旧键保留、基准回滚（T25） |
| 序列化超 `MAX_MARKS_LENGTH` | 只可能来自损坏/未来改动 | `{ok:false, reason:'too-large'}` | 不写半份、不删旧 |
| 条数 > `MAX_MARKS` | 只可能来自上游 bug | `{ok:false, reason:'too-many'}` | **不截断**、旧记录保留、一次性 NOTICE（T42） |
| 历史提示 > `MAX_HINTS`（或 carry 溢出） | 降级：`degraded:true` + `dropped:n` | `{ok:true, degraded:true}` | 脏标签一条不少；一次 NOTICE；`from` 不删（§11.3） |
| 直接调用传入 > `MAX_MARKS`（正常路径不可达） | 防御性拒绝 | `{ok:false, stage:'record', reason:'too-many'}` | 不写半份、旧记录保留（T42 第二段） |
| 指针写失败 | 记录已写、指针没更新 | `{ok:false, stage:'pointer'}` | 保留来源与日志；下次写入先补指针（T39） |
| 来源删除失败 | 两记录并存 | `deleteUnsavedMarks → false` | 日志保留，重试只补删除（T40） |
| 记录被写坏 | 读回 `null` | 视为空；下次覆盖 | 不抛异常 |
| 指针指向无记录 | `marks.length === 0` | 清指针、不提示 | 无害 |
| Host 探测失败 | 身份不可确认 | 保留一切 | 不提示、不删除 |
| 消费后写失败 | 提示可能复活 | 与 V1 写失败同级 | 内存已删、磁盘下次收敛 |

### 11.2 实现纪律

- 标记模块**不得抛出**：storage 调用全包 `try/catch`，通过返回值表达；
- 标记模块**不得改变** `flush()` 返回值；
- 标记模块**不得**触发 `NOTICE`（唯一例外：§4.3 的"提示过多 / 超上限"与 §6.2 的"未写入"，都是每工作区每会话一次）；
- 标记模块**不得**依赖 React / DOM / 计时器。

### 11.3 部分成功的恢复策略（R3-04）

| 已发生 | 应对 | 重试做什么 |
|---|---|---|
| 日志已写、目标未写 | 保留 `from`、保留 `hints`、**回滚基准** | 重新 `plan` + 写目标 |
| 目标已写、指针失败 | **不回滚记录**（它更完整）、保留 `from`、保留日志 | 重写同一份（幂等）+ 删来源 |
| 目标与指针都成功、来源删除失败 | 保留日志 | 只 `deleteUnsavedMarks(from)` |
| `degraded`（历史提示被淘汰） | 保留 `from`（被淘汰条目只在那里还有副本）、保留日志（`degraded:true`） | 不自动重试：只有 `from` 的条目数下降（例如用户打开／文件消失）后才值得再试；下次 `plan` 会自然带上 `from` |
| 存储不可用 | 保留 `hints`（内存）与 `from`；基准回滚 | 每次 `write()` 尝试；不因失败清空内存 |

**重试预算**：失败后 Provider 立即 `schedule()` 一次；连续失败计数达到 **5** 次时停止自动重试（避免 400ms 空转），改为"key 变化 / 用户结构操作 / `pagehide` / 下次启动"四个入口。计数在内存（会话级），不落盘。

**基准回滚的边界**：只在 `stage === 'record'` 时回滚 `lastValidKeyRef.current`。`stage === 'pointer'` / 来源删除失败**不回滚**——否则下一次 `plan` 会再算一次 `from → to`，而 `to` 已经有正确记录，重复迁移只会多写一次（幂等但浪费），且会把 `hints` 再替换一遍。

---

## 12. 测试矩阵 T1–T44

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
| **T25** | 迁移时 `setItem` 抛 `QuotaExceededError` | `{ok:false, stage:'record', reason:'quota'}`；旧键逐字节不变；`hints` 不变；基准回滚；不调用 `deleteUnsavedMarks` | R3 |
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

### 12.3 R3 新增 T35–T44

| 编号 | 输入 / 操作 | 预期结果 | 对应 |
|---|---|---|---|
| **T35** | `openViewInGroup` 用 deferred 挂起 → 启动恢复 → 用户打开别的文件（`noteInteraction` → `epoch++`）→ 释放 deferred | ① `pruneMarks` 调用次数 **0**；② 报告 `status === 'interrupted'`、无 `restored`；③ 派发的 NOTICE 是 interrupted 文案，不含"已恢复"；④ 新工作区的标记记录逐字节不变；⑤ `reclaimStaleViews` **仍被调用一次**（既有行为不退化）；⑥ gate 终态：若已 `adopt()` 则 `open`，否则 `sealed` | R3-01 |
| **T36** | `state.tabs` 里 2 条脏、400ms 定时器还没跑 → 立刻让 `workspaceKey` 变化 | 迁移后的目标记录含这 2 条；`from` 已删；V1 记录不受影响 | R3-02 ③ |
| **T37** | V1 里 2 条 `hadUnsavedChanges:true`；`restore()` 在 `connectLive()` 阶段被接管（`hints = []`、`pending = []`） | `unclaimedTabs()` 返回那 2 条；只有 `hadUnsavedChanges === true` 的进标记集合（同一记录里另 1 条 clean 条目**不**进）；迁移后不丢 | R3-02 ⑤ |
| **T38** | A 有标记 A1、B 有标记 B1；从 A 切到 B；`projectId` 都仍然存在 | 目标记录同时含 A1 与 B1，无重复；**来源删除失败时 `from` 仍存在**（模拟 `removeItem` 失败）；目标原有 B1 不丢 | R3-03 |
| **T39** | 目标记录写成功、指针写失败（`setItem` 对指针键抛一次）；**不改 workspaceKey** | 返回 `{ok:false, stage:'pointer'}`；恢复存储后下一次 `flush()`（靠 `schedule()` 或 `pagehide`）完成指针写入；期间记录内容不变；`from` 在成功前一直存在 | R3-04 |
| **T40** | 目标与指针都成功、`deleteUnsavedMarks(from)` 返回 false | `{status:'partial', stage:'source'}`；`unsaved:moving` 保留该条目；重试后 `from` 被删、目标内容不变（不重复添加）；日志清空 | R3-04 |
| **T41** | 用真实 `project-runtime` + 注入 `inspectRoot`：① 根可用 → ② 根不可读（`UNAVAILABLE`）→ ③ 同一实例再问 key → ④ 根恢复后**新建 runtime**（同一 store）→ ⑤ 根换成另一目录后新建 runtime | ① key1；② key2 含 `multi\0id\0unavailable`；③ **仍 key2**（不自动恢复）；④ key 回到 key1；⑤ 仍 `UNAVAILABLE`、key3 ≠ key1 | R3-05 |
| **T42** | 六种输入：64 条 / 65 条 / 24 脏 + 96 历史 / 24 脏 + 97 历史 / 迁移时 121 条 / 直接调 `writeUnsavedMarks` 传 121 条 / `setItem` 配额失败 | 64、65、120 条都 `{ok:true, degraded:false}` 且 `dropped === 0`；**121 条走正常路径**（partition）→ `{ok:true, degraded:true}`、`dropped === 1`、`marks.length === 120`、第 121 条进 `carry`（**没丢**）+ 恰好一次 NOTICE，且**不报"已完整保存"**；**直接调写入函数传 121 条** → `{ok:false, reason:'too-many'}` 且旧记录逐字节不变；配额失败 → 旧记录与 `hints` 都不变 | R3-06 |
| **T43** | 旧 V1（key A）→ Host 返回 key B；`unsaved:B` 有 2 条 → 恢复进入 `workspace-mismatch` → 触发一次普通状态变化（autosave） | 旧 V1 逐字节不变；`unsaved:B` **仍有 2 条**；`hints` 含这 2 条；`pointer.workspaceKey === B`；随后打开其中一个且 CLEAN → 只剩 1 条 | R3-07 |
| **T44** | Legacy ↔ Multi 双向迁移：`unsaved:legacy` 有 2 条 null + 1 条 `project-a`；`unsaved:multi` 有 2 条 `project-a` + 1 条 null | Legacy→Multi：`marks` 含 2 条 `project-a`，`carry` 含 2 条 null，**Multi 里不出现 null 条目**；Multi→Legacy：反向；`hints` 与 `marks` 完全一致（不含 carry）；`draftsPending` 不计 carry | R3-08 |

补充断言（每条都要有）：

- T6 / 全部：标记写入**不得**改变 `flush()` 返回值；
- T23 / T25：迁移失败后**不**调用 `deleteUnsavedMarks`；
- T26：prune 写失败时 `hints` **不**改变（内存与磁盘同向）；
- T32：空集合写入**不得**无条件清指针；
- T39 / T40：重试路径**不得**重复添加条目、不得清空目标；
- **T22 / T39：`flushMigrationJournal` 在"目标记录还不存在、`to` 恰好是当前 key"时必须什么都不做**（不得把来源当作"已迁移"删掉）；
- T42：任何失败分支都**不得**报告"已保存"；
- T44：`carry` 条目**不得**进入 `draftsPending` 与 notice。

---

## 13. 变异探针（M1–M32）

R1 的 14 个 + R2 的 8 个全部保留，R3 新增 8 个（M23–M30）与 2 个补充（M31–M32，为 T43 / T44 提供独立判别力）。

| 探针 | 变异 | 预期变红 |
|---|---|---|
| M1 | 删除 `marks?.()` | T1 T3 T4 |
| M2 | `marks?.()` 移到 `snapshot()` 之后 | T1 T14 |
| M3 | 去掉 `mode !== 'live'` 守卫 | T14 |
| M4 | 去掉 `isWorkspaceKey` 守卫（允许 `unsaved:null`） | T15 |
| M5 | `mergeUnsavedMarks` 原样返回 | T2 T22 |
| M6 | `collectMarks` 只读 `state.tabs` | T12 T21 |
| M7 | `collectMarks` 把**全部** `pendingTabs()` 混入 | "pending 不产生标记"断言 + T4 |
| M8 | 消费只删 hints | T21 T12 |
| M9 | 消费只删记录 | T12 |
| M10 | 迁移 `replaceHints` 改成并集 | T17 T29 |
| M11 | `classifyRestorablePath` 把 `unknown` 当 `absent` | T19 T24 |
| M12 | 迁移不删旧键 | T10 T16 |
| M13 | 启动分支去掉 key 比对 | T11 |
| M14 | 迁移先删旧键再写新键 | T25 |
| M15 | 基准在 `next === null` 时也被覆盖（R1 原写法） | T23 |
| M16 | Legacy 分支走 `findNodeByPath` 短路（R1 原写法） | T24 |
| M17 | `writeUnsavedMarks` 恒返回 `{ok:true}` | T25 |
| M18 | prune 不调用 `replaceHints` | T26 |
| M19 | 合并溢出条目直接丢弃（R1 原写法） | T28 |
| M20 | 空集合写入无条件清指针 | T32 |
| M21 | 禁止字段用 `JSON.stringify(...).includes(...)` | T33 |
| M22 | `MAX_MARKS_LENGTH` 改回 8KB | T34 |
| **M23** | 删掉 `applyPanes` 之后的 `stillMine` 复检（R2 状态：直接进 prune 与 restored） | **T35** |
| **M24** | `planMarksMigration` 不并入 `state.tabs` 的脏标签 | **T36** |
| **M25** | `planMarksMigration` 不并入"`hadUnsavedChanges` 的 unclaimed / pending" | **T37** |
| **M26** | `planMarksMigration` 不读 `readUnsavedMarks(to)`（R2 原写法） | **T38** |
| **M27** | 指针失败后不保留日志（当作 `done`） | **T39** |
| **M28** | 来源删除失败后清掉日志条目 | **T40** |
| **M29** | 让 `refreshEntry` 对 `UNAVAILABLE` 也重新 inspect（把降级当可自动恢复） | **T41** |
| **M30** | `partitionMarks` 把超额 eligible 直接丢掉（既不进 carry、也不计入 `dropped`） | **T42** |
| **M31** | 分支 B 不调用 `adoptMarkHints`（只提示不持有） | **T43** |
| **M32** | 模式过滤退回 `m.projectId === null \|\| alive.has(...)`（R2 原写法） | **T44** |

每个探针都要报告 BITTEN / SURVIVED 与逐字节还原 SHA-256（沿用 R4-01 纪律）。M29 是唯一需要改 Host 代码的探针（`apps/server/src/project-runtime.ts`），实施时必须在探针脚本里按文件自身 EOL 处理锚点并逐字节还原。

---

## 14. 风险与边界（R3）

| 级别 | 事项 | 说明 |
|---|---|---|
| P1 | 标记 ≠ 正文 | 通道修好后仍只有提醒。文案必须保持"未自动恢复（正文未持久化）"（`workspace-restore.ts:379-381`） |
| P1 | 多窗口竞争 | 与 V1 同构：最后写入者胜；迁移日志是单值数组，两个窗口同时改身份会互相覆盖待办（登记，不在本轮解决） |
| P2 | 指针是全局单值 | 与 `LAST_KEY` 同构；R3 的 §5.5 认领已经把"别的会话降级后留下的标记"补回来，但**同一时刻只有一个指针**这一点不变 |
| P2 | 历史提示有上限 | `MAX_HINTS = 96`，超出按优先序淘汰并 `degraded` + 一次性 NOTICE。**这是有意的边界**，不是静默丢弃；脏标签永不淘汰 |
| P2 | V1 与 marks 可能短时不一致 | 清理只作用于 marks；V1 的 `hadUnsavedChanges:true` 仍可能长期存在（DR-02 契约） |
| P2 | 迁移日志可能留残 | 若进程在"日志写完、目标未写"处被强杀，重启后 `flushMigrationJournal` 读回发现目标不存在 → 条目作废（来源仍在，无害）；极端情况下 `unsaved:moving` 会保留一条无害条目直到下一次迁移 |
| P3 | 根被替换的误报 | **R3 已降级**：加载期与每次 `workspaceKey()` 都有 `canonicalRoot` / `rootToken` 两道比对（`:518`、`:522`、`:636-643`），同一路径换目录会停在 `UNAVAILABLE`；仅"手工改配置 `rootDir` 且保留 grant"才可能，属人为篡改 |
| P3 | 三态依赖层表 | 激进预加载前一律 `unknown`，宁可多留提示也不误删 |
| P3 | `carry` 段可见性 | 用户在"另一个模式"下看不到这些提示，也没有 UI 说明它们存在；只在模式切回时回流（本轮不建 UI） |
| P3 | `unclaimedTabs()` 是新访问器 | 它只是**读** `snapshot.tabs`，不改变 `restoreTabs` 的任何语义；实施时必须保证"恢复正常完成时为空"，否则 `collectMarks` 会把已消费的条目再捞回来 |

**不在本轮范围**：正文持久化（V2）、Demo 打开失败（P1-1）、Demo 原生确认框验证、P0 偶发失败。

---

## 15. ADR（R3 增补）

**ADR-M1 · 独立键与独立版本**（同 R1）
`ws:...:unsaved:<key>` + `MARKS_VERSION = 1`；V1 白名单 8 字段不动。

**ADR-M2 · 只存身份，不存内容**（同 R1）
只写 `(projectId, path)`；禁止字段按 §4.5 **递归检查键名**。

**ADR-M3 · 写入许可分层**（同 R1）
`marks?.()` 位于 `gate.allowsWrite()` 之后、`snapshot()` 之前。

**ADR-M4 · 启动用独立指针**（同 R1）
不改 `LAST_KEY`；新增 `unsaved:last`。

**ADR-M5 · 迁移而非清空**（R2 强化）
按模式与 `projectId` 过滤；来源五路；写新键成功才删旧键；失败保留日志。

**ADR-M6 · 消费是显式动作**（同 R1）
只在 CLEAN 收敛点；`hints`、`marks`、`carry` 三处同删。

**ADR-M7 · 迁移基准只跟随有效身份**（R2）
`lastValidKeyRef` 在 `isWorkspaceKey(next)` 为假时**不推进**。

**ADR-M8 · Legacy 与 Multi 共用三态**（R2）
`branchFullyLoaded` 是唯一"已完整加载"判据。

**ADR-M9 · 溢出通道独立于 V1 槽位**（R2）
`MAX_MARKS > MAX_TABS`；溢出走 `adoptMarkHints`，不进快照、不参与 `tabIndex`。

**ADR-M10 · 写入必须可判定**（R2）
`writeUnsavedMarks` 返回结果而不是 void。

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

---

## 16. 实施任务拆分（R3）

| 任务 | 范围 | 完成判据 |
|---|---|---|
| TASK-1 | `unsaved-marks.ts`：键/版本/校验（含递归键检查）/读写返回值（含 `stage`、`degraded`）/`collectMarks`/`mergeUnsavedMarks`（含 overflow）/模式过滤与 carry/`planMarksTransition`/迁移日志与 `flushMigrationJournal` | T4 T5 T9 T14 T15 T28 T33 T34 T42 T44；无 React/DOM 依赖 |
| TASK-2 | `AutosaveOptions.marks` + `writeMarksIfAllowed` + 迁移重试前置 + 两类一次性 NOTICE | T1 T2 T13 T14 T15 T39；T6 保持绿 |
| TASK-3 | 启动三分支（A/B/C）+ 指针 + `adoptMarkHints` + 分支 B 提示 + `seed` 指针认领 | T11 T22 T27 T43 |
| TASK-4 | 读侧合并（含 overflow → hints → `draftsPending`） | T2 T3 T7 T28 |
| TASK-5 | 消费（`consume` / `adoptMarkHints` / `replaceHints`） | T12 T20 T21 T26 |
| TASK-6 | 身份迁移（基准、五路来源、状态机、日志、失败回滚、`replaceHints`） | T10 T16 T17 T18 T23 T25 T29 T31 T36 T37 T38 T39 T40 |
| TASK-7 | `classifyRestorablePath`（两模式三态）+ `deps.pruneMarks` + 守卫 + carry 清理 | T8 T19 T24 T30 |
| TASK-8 | **恢复流程接管退出**（`stillMine` 复检 + interrupted 收尾 + `unclaimedTabs` 访问器） | T35 T37 |
| TASK-9 | 文档/证据/门禁（32 个变异探针 + Host 侧 M29） | 全量 `test:p0`、`typecheck`、`typecheck:apps`、`build:shell`、`git diff --check` |

依赖：TASK-1 → (TASK-2, TASK-4) → TASK-5 → TASK-6 → TASK-3 → TASK-7 → TASK-8 → TASK-9。
TASK-8 与 TASK-1..7 无代码依赖，但必须在 TASK-9 之前完成（T35 需要 `pruneMarks` 端口存在）。

---

## 附录 A · 行号索引

| 主题 | 文件 | 行 |
|---|---|---|
| V1 键 / 指针 / 上限 | `apps/shell/src/state/workspace-persistence.ts` | 30 / 32 / 35 |
| `MAX_TABS` / `MAX_PATH_LENGTH` / `MAX_ID_LENGTH` / `MAX_SNAPSHOT_BYTES` | 同上 | 35 / 38 / 39 / 40 |
| `PersistedTab`（含 `hadUnsavedChanges`） | 同上 | 51-63（:62） |
| `isWorkspaceKey` | 同上 | 126-129 |
| `tabKeyOf` | 同上 | 194-196 |
| 序列化与形状守卫 | 同上 | 204-233 |
| 标记写入点 / carryOver 去重 | 同上 | 250 / 261-278（:270） |
| `hasUnconfirmedEdits` | 同上 | 339-350 |
| 快照校验 | 同上 | 389-401（:393） |
| `storageKeyFor` | 同上 | 483-485 |
| `readLastSnapshot` | 同上 | 515-527 |
| `createWorkspaceStore`（长度口径 :542 / clear :566-573） | 同上 | 537-575 |
| `isLegacySnapshotWritable` / `serializeWorkspaceForWrite` | 同上 | 644-647 / 659-665 |
| `autosave.write()` / `:711` / `:719` / `:726-729` | 同上 | 707-729 |
| 两层判据 | `apps/shell/src/state/layout-operations.ts` | 363 / 403 / 420 |
| `ConnectedWorkspace` | `apps/shell/src/state/workspace-restore.ts` | 103-106 |
| `findNodeByPath` / `branchFullyLoaded` | 同上 | 191 / 230-239 |
| `resolveRestorableNode`（Legacy `!levels → null`） | 同上 | 268-289（:281-286） |
| `buildNotice` | 同上 | 358-384（:379-381） |
| `hints` / `pending` 声明与赋值 | 同上 | 391-392 / 800-801 |
| `TabOutcome` | 同上 | 489-505 |
| DR-01 判定 / 项目与文件校验 | 同上 | 540-547 / 549-571 |
| `applyPanes` 定义 | 同上 | 639-720 |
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

## 附录 B · D01–D07 与 R1–R12 / R3-01–R3-08 对照

| D | 结论 | R3 是否仍成立 | 关键约束 |
|---|---|---|---|
| D01 | 独立指针 + 只读探测 + 三分支 | 是（分支 B 补 adopt、seed 补指针认领） | 不冲突 `LAST_KEY`；不无条件连 Host |
| D02 | 三态清理，只删 absent | 是（+ 接管整条退出 + carry 清理） | `unknown` 永远保留 |
| D03 | 脏 tabs ∪ hints | 是（+ unclaimed / dirty pending） | 不混**全部** `pendingTabs()` |
| D04 | 仅 CLEAN 消费 | 是 | 点击不消费 |
| D05 | 迁移而非清空 | 是（五路来源 + 状态机 + 日志） | 失败不丢旧数据；可跨重启完成 |
| D06 | gate 之后、snapshot 之前 | 是（+ 迁移重试前置） | 受 gate、不受布局许可 |
| D07 | 独立键与版本 | 是（+ carry、阶段化返回值、容量重裁） | 独立于 `PERSIST_VERSION` |

| R | 状态 | 章节 | 测试 |
|---|---|---|---|
| R1 基准 | 已修（R2） | §9.1 | T23 |
| R2 Legacy 三态 | 已修（R2） | §10.1 | T24 |
| R3 迁移失败 | 已修（R2）→ 升级（R3-04 状态机） | §9.3 / §11.3 | T25 T39 T40 |
| R4 hints 同步 | 已修（R2） | §10.2 | T26 |
| R5 V1 不匹配 | 已修（R2）→ 补生命周期（R3-07） | §5.3 | T27 T43 |
| R6 MAX_TABS | 已修（R2） | §7.2 | T28 |
| R7 迁移来源 | 已修（R2）→ 扩到五路（R3-02/03） | §9.2 | T29 T36 T37 T38 |
| R8 接管后清理 | 已修（R2 守卫）→ 升级（R3-01 提前退出） | §10.3 | T30 T35 |
| R9 projectId 复用 | 已修（R2 事实）→ 根生命周期修正（R3-05） | §9.6 | T31 T41 |
| R10 指针语义 | 已修（R2） | §4.4 / §6.4 | T32 |
| R11 静态断言 | 已修（R2） | §4.5 | T33 |
| R12 容量矛盾 | 已修（R2）→ 重裁（R3-06） | §4.3 | T34 T42 |
| **R3-01** 接管竞态 | 已修 | §2.5 / §10.3 / ADR-M11 | T35 |
| **R3-02** 迁移来源 | 已修 | §7.1 / §9.2 / ADR-M12 | T36 T37 |
| **R3-03** 目标已有 marks | 已修 | §9.2 | T38 |
| **R3-04** 重试机制 | 已修 | §9.3 / §11.3 / ADR-M12 | T39 T40 |
| **R3-05** 根生命周期 | 已修 | §2.3 / §9.6 / §9.7 | T41 |
| **R3-06** 容量溢出 | 已修 | §4.3 / ADR-M13 | T42 |
| **R3-07** mismatch 生命周期 | 已修 | §5.3 / §7.4 / ADR-M15 | T43 |
| **R3-08** 模式过滤 | 已修 | §7.3 / §9.4 / ADR-M14 | T44 |
