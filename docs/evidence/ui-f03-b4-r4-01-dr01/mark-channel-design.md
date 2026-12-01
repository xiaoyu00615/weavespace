# UI-F03-B4-R4-01-DR01 独立未保存标记通道 · 最终架构设计（R2）

- 基线提交：`b216916ee9f2cef86d8f0a36f1ed1162cf7828ec`（父 `b40429f`）
- 基线分支：`wip/ui-f03-b4-04-01-dr01-investigation`
- 设计分支：`wip/ui-f03-b4-04-01-dr01-mark-design`
- R1 提交：`2b6b2e22a96cf656c1c15b2657cb7c20bd7b00eb`（**保留、未改写**）
- 本轮：R2 设计修订。仍为**只读调查 + 设计归档**：不实现 `unsaved-marks.ts`、不改生产代码/测试/`docs/36`、不改 G 项严格方案 A、不创建 UI。
- 上游依据：`docs/evidence/ui-f03-b4-r4-01-dr01/investigation.md`、GPT 对 R1 的复审意见。

---

## 0. 决策速查（R2）

| 编号 | 问题 | 结论 | 章节 |
|---|---|---|---|
| **D01** | 没有 V1 快照时如何启动 | 独立指针 `ws:workspace:v1:unsaved:last`，**不动 `LAST_KEY`**；有指针才**只读探测** Host 并精确比对 `workspaceKey`，匹配才提示；**不切模式、不 applyUi、不开文件** | §5 |
| **D02** | 过期标记清理 | 三态 `present / absent / unknown`，**只在 `absent` 删除**；清理后**同步替换 `hints`**；写入前复核代次/模式/身份 | §10 |
| **D03** | 标记来源与去重 | `state.tabs` 中真正脏的 Live 标签 ∪ `restorer.unsavedHints()`；**不含 `pendingTabs()`** | §7.1 |
| **D04** | 提示消费 | 只在"打开成功且 CLEAN"或"`COMMITTED` 且 dirty=false"消费；点击本身不消费 | §8 |
| **D05** | 身份变化与迁移 | **迁移而非清空**；迁移基准是**最后一个有效 key**（null 不覆盖）；来源 = 旧 marks ∪ hints；写新键成功后才删旧键；`replaceHints` 替换 | §9 |
| **D06** | 标记写入门禁 | 受 `WorkspaceWriteGate` 双轴约束、**不受** `isLegacySnapshotWritable` 约束；位置在 gate 之后、`snapshot()` 之前；`mode !== 'live'` / key 非法一律 no-op | §6 |
| **D07** | 存储契约 | 独立键 + 独立版本 `MARKS_VERSION = 1` + `(projectId, path)` 白名单 + 整份 fail-closed + 按返回值降级 | §4 |

### 0.1 R1 → R2 修订索引（12 项）

| 编号 | 问题 | 是否成立（对照代码） | 修正位置 | 新增测试 |
|---|---|---|---|---|
| **R1** | 身份迁移基准被 null 覆盖，A→null→B 退化为 seed | **成立** | §9.1 `lastValidKeyRef` | T23 |
| **R2** | Legacy 用 `findNodeByPath` 找不到即判 `absent` | **成立**（`workspace-restore.ts:281-286` 对 Legacy 直接返回 `null`） | §10.1 两模式统一三态 | T24 |
| **R3** | 迁移写入失败仍删旧键 | **成立**（R1 的 `writeUnsavedMarks` 返回 void） | §4.4 / §9.1 / §11 | T25 |
| **R4** | prune 只清磁盘，hints 未同步 → 下次 autosave 复写回来 | **成立** | §10.2 | T26 |
| **R5** | V1 存在但 key 不匹配时直接 ui-only，跳过标记通道 | **成立**（`workspace-restore.ts:792-804` 早退） | §5.2 分支 C | T27 |
| **R6** | `MAX_TABS` 合并封顶导致溢出标记丢失 | **成立**（R1 §7.2 用 `tabs.length + extra.length >= MAX_TABS`） | §7.2 溢出通道 | T28 |
| **R7** | 迁移只读旧 marks，漏掉 V1 带来的 hints | **成立** | §9.1 迁移来源 | T29 |
| **R8** | `applyPanes` 之后没有复检 `isCurrent(token)` | **成立**（`:826` → `:838` 之间无判定） | §10.3 prune 守卫 | T30 |
| **R9** | "同名同根重新添加会算回同一个 key" | **成立，R1 有事实错误**：`projectId` **永不复用**（`project-runtime.ts:377-378`、`:693-707`） | §9.4 重写 | T31 |
| **R10** | 全局指针的空集合语义缺失 | **成立** | §4.4 / §6.2 | T32 |
| **R11** | `JSON.stringify(...).includes('buffer')` 会被 `buffer.md` 误判 | **成立** | §4.5 递归字段检查 | T33 |
| **R12** | `MAX_MARKS=24` 与 8KB 上限自相矛盾 | **成立**（24 × 最坏 4.6K ≈ 110K ≫ 8K） | §4.3 重新推导 | T34 |

两条**不予采纳**的复审措辞（已核对代码，见 §9.4 与 §2.6）：

- “旧工作区重新启用必然算回同一个 key”——不成立，除非 `projectId` 全部未变。R2 按真实规则重写（R9）。
- “Legacy 不是懒加载”——不成立，Legacy 同样走逐层树（`workspace-load.ts:174-201` 以 `projectId: ''` 发 `TREE_LEVEL_PAGE`）。R2 因此**要求两模式统一三态**，这比复审建议更严格。

---

## 1. 问题背景（R2 增补）

R1 设计已确定"独立标记通道"的四层分离（序列化 / 可恢复性 / 布局写入许可 / 标记写入许可）。R2 不改变这个骨架，只修 R1 在**生命周期边界**上的 12 处缺陷：

1. **身份边界**：基准被 null 覆盖（R1）、迁移来源不全（R7）、失败后仍删旧键（R3）、指针空集合语义缺失（R10）。
2. **资源边界**：Legacy 三态判错（R2）、V1 满员时溢出标记被丢（R6）、两套上限自相矛盾（R12）。
3. **时序边界**：`applyPanes` 之后无复检（R8）、V1 不匹配时跳过通道（R5）、prune 与 hints 不同步（R4）。
4. **正确性边界**：静态断言误判（R11）、`projectId` 复用假设错误（R9）。

修订目标不变：**任何身份迁移、恢复中断、存储异常都不得让已有有效标记丢失**，且不得把"有提示"说成"已恢复"。

---

## 2. 现有架构与调用链

### 2.1 三层职责（不改）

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
  → hints 落内存                     :391 / :800 / :882-887
```

### 2.3 身份链

```
Host: workspaceKey = sha256(sorted('multi\0projectId\0canonicalRoot\0rootToken'))
                    project-runtime.ts:978-994
      0 个项目 → undefined → null；根不可用 → 'multi\0id\0unavailable'（key 也会变）
projectId = slugify(name) + 去重，**已签发过的 id 永不复用**
                    project-runtime.ts:377-378 / :386 / :693-707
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
  → opener.openNode                  open-document.ts:796
      OpenNodeResult = { ok:true, docId, reopened, dirty } | { ok:false, docId, errorCode }
                                     open-document.ts:204-206
保存：dispatch SAVE_RESULT            DocumentActionsContext.tsx:2055-2067
      异常兜底 → 'UNKNOWN' / 'OUTCOME_UNKNOWN' / dirty:true   :2068-2080
      SaveUiStatus = 'COMMITTED' | 'CONFLICT' | 'FAILED' | 'UNKNOWN' | 'DEMO' | null
```

### 2.5 恢复主流程（R2 重点）

```
run()                                workspace-restore.ts:730
  snapshot = readLast()  (:731)
  if (!snapshot) → 'no-snapshot'（notice ''）
  gate.hold()            (:741 前)
  connected = connectLive()
  if (!isCurrent) → 'interrupted' / seal
  if (!connected || mode !== 'live') → 'ui-only' host-unavailable
  matched = connected.workspaceKey === snapshot.workspaceKey   (:791)
  if (!matched) → 'ui-only' workspace-mismatch（**早退，不碰标签**）  (:792-804)
  result = restoreTabs()  → hints = result.hints (:800)
  applyPanes(...)         (:826)
  reclaim = await reclaimAbandoned(...)   (:838)   ← 与 :826 之间**没有** isCurrent 复检
  restoredReport → settle('release')      (:840-850)
```

### 2.6 R2 新增的四条基线事实（决定设计细节）

| # | 事实 | 证据 | 影响 |
|---|---|---|---|
| F1 | **`projectId` 永不复用**：`issuedIds` 含已撤销 id，启动继承账本，签发只跳过已用名 | `project-runtime.ts:377-378`、`:386`、`:693-707` | 删除 A 再同名添加会得到 `a-2` → 新 key，旧标记**不可能**因此复活（R9） |
| F2 | **Legacy 也是逐层懒加载**：以 `projectId: ''` 发 `TREE_LEVEL_PAGE` | `workspace-load.ts:174-201`、`workspace-reducer.ts:1491` | `resolveRestorableNode` 对 Legacy 的 `!levels → null` **不能**当 `absent`（R2） |
| F3 | **`branchFullyLoaded` 是唯一可信的"已完整加载"判据**：逐级要求 `status === 'ready' && nextCursor === null` | `workspace-restore.ts:230-239` | 三态判定的核心 |
| F4 | **`applyPanes` 之后没有复检**：`:826` 直接进入 `:838` 的回收与终态 | `workspace-restore.ts:826-840` | prune 必须自带守卫（R8） |

补充事实 F5：根暂时不可用会改变 `workspaceKey`（`'multi\0id\0unavailable'`）。因此 key 变化**不只是**结构性变化，挂载抖动也会触发迁移——迁移必须廉价、幂等、可重复。

### 2.7 现有缺陷清单（R2 后仍成立，由本设计消除）

| # | 缺陷 | 证据 |
|---|---|---|
| 1 | 标记与布局共用一个闸门 | `isLegacySnapshotWritable` 是整条记录的门 |
| 2 | 无 V1 记录时根本不进恢复 | `DocumentActionsContext.tsx:1126-1132` |
| 3 | `hints` 只增不减 | 仅 `:751` / `:800` 两处赋值，无消费接口 |
| 4 | 过期标记无法按 `reason` 清理 | `workspace-restore.ts:540-547` 早于 `:549-571` |
| 5 | 身份变化时旧键无人清理 | `onDropRecord` 只清 V1 记录（`:955`） |
| 6 | V1 存在但 key 不匹配时完全跳过标记 | `:792-804` 早退（R5 新增） |

---

## 3. 最终推荐架构（R2）

### 3.1 组件与不变量

```
┌──────────────────────────── Shell（编排） ────────────────────────────┐
│ DocumentActionsContext                                                │
│  ├─ autosave.write():  gate? ─> marks?() ─> snapshot() ─> store        │
│  ├─ bootRestore():  record? ─┬─ matched   → restore（合并 marks）      │
│  │                           ├─ mismatch  → ui-only + surfaceMarks    │
│  │                           └─ no record → pointer? → 只读探测 → 提示  │
│  ├─ workspaceKey 边沿:  迁移 / seed（基准只在有效 key 上推进）          │
│  └─ openNode / SAVE_RESULT: 消费点（CLEAN 收敛时）                     │
└───────────────┬───────────────────────────────┬──────────────────────┘
                │                               │
        ┌───────▼────────┐              ┌───────▼──────────┐
        │ restorer       │              │ unsaved-marks    │
        │ hints/pending  │◀─ adopt/ ────│ 纯 TS（storage 端口）│
        │ consume/replace│   replace    │ 返回 {ok, reason} │
        └───────┬────────┘              └───────┬──────────┘
                │                               │
        ┌───────▼────────┐              ┌───────▼──────────┐
        │ V1 record      │              │ marks record     │
        │ ws:...:record: │              │ ws:...:unsaved:  │
        └────────────────┘              │ + unsaved:last   │
                                        └──────────────────┘
```

不变量（R2 逐条强化）：

1. V1 记录形状不变；`serializeWorkspace` 一行不改；G 项严格方案 A 一字不动。
2. 标记只存 `(projectId, path)`；无正文、无运行期 id。
3. 标记写入经过 `gate.allowsWrite()`，**不经过** `isLegacySnapshotWritable`。
4. 恢复流程语义不变：`skipped.reason`、notice 文本（除"追加一句事实"外）、`draftsPending` 计数保持。
5. 消费是显式动作，只在 CLEAN 收敛点。
6. **任何写入都返回结果**；失败不删旧数据、不更新指针。
7. **`hints` 与 marks 永远同向**：删一个必须删两个，且删后不得被下一次自动保存重新生成。

### 3.2 数据生命周期（R2）

```mermaid
flowchart TD
  A["用户编辑（dirty=true）"] --> B{"autosave.write()<br/>gate.allowsWrite()?"}
  B -- 否 --> B1["'held'：什么都不写"]
  B -- 是 --> C["计算 marks（脏 tabs ∪ hints）<br/>mode==='live' 且 key 有效?"]
  C -- 否 --> C1["no-op：不得写空集合"]
  C -- 是 --> C2["写 marks 记录（返回 ok/fail）"]
  C2 --> C3{"记录写入成功?"}
  C3 -- 否 --> C4["不更新指针<br/>保留旧记录"]
  C3 -- 是 --> C5{"marks 为空?"}
  C5 -- 否 --> C6["更新指针 unsaved:last"]
  C5 -- 是 --> C7["删记录；仅当指针指向本 key 才清指针"]
  C6 --> D["布局 snapshot"]
  C7 --> D
  D -- null --> D1["'skipped'：V1 记录逐字节不变"]
  D -- 非 null --> D2["'written'"]

  E["关页面 / 崩溃"] --> F["重启"]
  F --> G{"readLast() 有记录?"}
  G -->|有且 key 匹配| H["合并 marks 进快照<br/>按 DR-01 跳过脏标签"]
  G -->|有但 key 不匹配| H2["ui-only（原句不变）<br/>追加：当前工作区另有 N 个文件未保存"]
  G -- 无 --> I{"unsaved:last 存在?"}
  I -- 否 --> I1["保持 Demo，不探测"]
  I -- 是 --> J{"只读探测 key 匹配?"}
  J -- 否 --> J1["不提示、不删、不切模式"]
  J -- 是 --> K["NOTICE（正文未持久化）"]

  H --> L{"用户打开该文件?"}
  H2 --> L
  K --> L
  L -->|成功且 CLEAN| M["consume：hints + 记录同删"]
  L -->|失败 / 仍脏| N["保留"]
  M --> O["下次写入不再包含它"]

  P["workspaceKey 变化（含根暂时不可用）"] --> Q{"新 key 有效?"}
  Q -- 否 --> Q1["noop：保留旧基准与旧标记"]
  Q -- 是 --> R["迁移：旧 marks ∪ hints，按 projectId 过滤"]
  R --> S{"新键写入成功?"}
  S -- 否 --> S1["保留旧键与 hints（可重试）"]
  S -- 是 --> T["删旧键 + replaceHints + 推进基准"]
```

---

## 4. 数据结构（D07 · R2）

### 4.1 键与版本

```ts
// apps/shell/src/state/unsaved-marks.ts（本轮不实现）
export const MARKS_PREFIX = 'ws:workspace:v1:unsaved:';
export const MARKS_LAST_KEY = `${MARKS_PREFIX}last`;     // 独立指针，NOT LAST_KEY
export const MARKS_VERSION = 1;                          // 独立版本，不与 PERSIST_VERSION(5) 绑定
export const MAX_MARKS = 64;                             // 独立容量（> MAX_TABS，见 §4.3）
export const MAX_MARKS_LENGTH = 384 * 1024;              // 字符数上限（口径见 §4.3）
export function unsavedMarkKey(workspaceKey: string): string {
  return `${MARKS_PREFIX}${workspaceKey}`;
}
```

### 4.2 记录与指针

```jsonc
// ws:workspace:v1:unsaved:<key>
{
  "version": 1,
  "workspaceKey": "（isWorkspaceKey 通过，且等于请求键）",
  "savedAt": "2026-12-01T09:00:00.000Z",
  "marks": [
    { "projectId": "project-a", "path": "docs/a.md" },
    { "projectId": null,        "path": "legacy.md" }
  ]
}

// ws:workspace:v1:unsaved:last
{ "version": 1, "workspaceKey": "同一把 key", "savedAt": "…" }
```

### 4.3 容量：重新推导（R12）

**口径**：与 V1 一致，按 `JSON.stringify(record).length`（UTF-16 码元）比较，**不按 UTF-8 字节**。依据：`workspace-persistence.ts:542` 用的就是 `encoded.length > MAX_SNAPSHOT_BYTES`。

单条最坏情形（全部取合法上限）：

| 组成 | 上限 | JSON 转义最坏 | 计 |
|---|---|---|---|
| `path` | `MAX_PATH_LENGTH = 512`（`:38`） | 控制字符 → `\uXXXX`，系数 6 | 3,072 |
| `projectId` | `MAX_ID_LENGTH = 256`（`:39`） | 系数 6 | 1,536 |
| 结构 `{"projectId":null,"path":""}` + 逗号 | — | — | 28 |
| 单条最坏 | | | **≈ 4,636** |

- `MAX_MARKS = 64` → 64 × 4,636 ≈ **296,704**
- 顶层开销（`version` / `workspaceKey` ≤128 / `savedAt` / 键名）≈ **200**
- 最坏合法记录 ≈ **296.9K** → 取 `MAX_MARKS_LENGTH = 384 * 1024 = 393,216`，**留 32% 余量**

R1 的 `MAX_MARKS = 24` + `MAX_MARKS_BYTES = 8KB` 自相矛盾：24 条最坏就 110K，8K 会把**完全合法**的记录判为过大。R2 修正为"上限按最坏合法条目推导"，因此正常数据永远不会触发拒绝。

`MAX_MARKS = 64` 的理由：

- **与 `MAX_TABS = 24` 解耦**：V1 的 24 是"可恢复标签"的容量，标记是"提示集合"，两者不是同一件事（R6）。
- 64 覆盖"用户同时开 24 个标签 + 40 条历史提示"的极端情形；再高只增加单次 stringify 成本。
- 最坏 297K 仍远低于 localStorage 的 5MB 配额，且 V1 自己就允许 64KB（`:40`）。

**写入优化**：仅在序列化结果与"上次写入的字符串"不同时才 `setItem`（典型 ≈ 2KB），避免每次 400ms tick 重复写 300K。

**溢出策略（不静默）**：

- 优先级：`state.tabs` 的脏标签 **先**，`hints` **后**（正在打开的文档风险最高，历史提示是顾问性的）。
- 超过 64 条 → 按上述优先级截断，并 **每个工作区每会话发一次** `NOTICE`：「未保存提示过多，仅保留最近的 64 条」。用 ref 去重，不进 `flush()` 返回值。

### 4.4 写入返回值与指针语义（R3 / R10）

```ts
export type MarksWriteResult =
  | { ok: true }
  | { ok: false; reason: 'unavailable' | 'quota' | 'too-large' | 'pointer-failed' };

export function writeUnsavedMarks(
  workspaceKey: string,
  marks: readonly UnsavedMark[],
): MarksWriteResult;
```

**提交顺序（写）**：

0. 若 `marks.length > MAX_MARKS`，按**传入顺序**（`unsavedMarksOf` 已保证"脏标签在前、历史提示在后"）截断到 `MAX_MARKS`；是否发通知由调用方决定（§6.2 ④）。
1. 序列化；`encoded.length > MAX_MARKS_LENGTH` → `{ok:false,'too-large'}`，**不写半份**。
2. `setItem(unsavedMarkKey(key), encoded)`（try/catch）→ 失败 → `{ok:false,'unavailable'|'quota'}`，**不碰指针**。
3. `marks.length > 0` → 写指针 `{version, workspaceKey: key, savedAt}`。指针写失败 → `{ok:false,'pointer-failed'}`（**记录已经写好**，下次启动仍可通过 `readLast()` 之外的路径读到它吗？不能——所以指针失败时把记录视为"未完成提交"的降级：不删记录也不报成功；下一次写入会重试）。
4. `marks.length === 0` → `removeItem(recordKey)`；随后**仅当** `pointer.workspaceKey === key` 才 `removeItem(pointer)`。

**为什么先记录后指针**：指针是"去哪里找记录"的唯一线索，指向不存在的记录只会让启动读到空（无害），反过来（有记录无指针）最多是"这次不提示"（也不丢数据）。两害取其轻。

**空集合的三种情形必须分开**（R10）：

| 情形 | 记录 | 指针 |
|---|---|---|
| 本工作区还有标记 | 覆盖写 | 更新为当前 key |
| 本工作区变空，**指针指向本工作区** | 删除 | **清除** |
| 本工作区变空，**指针指向别的工作区** | 删除 | **不动**（那是 B 的指针） |

因此 `writeUnsavedMarks(key, [])` 在"当前 pointer.workspaceKey ≠ key"时只删记录、不碰指针——这就是 T32 要守的行为。

**删除旧键**（迁移用）：

```ts
export function deleteUnsavedMarks(workspaceKey: string): void;   // 幂等，吞异常
```

### 4.5 校验与禁止字段（R11）

| 检查 | 失败处理 |
|---|---|
| JSON 可解析、是对象 | 整份视为空 |
| `version === 1` | 整份视为空 |
| `workspaceKey` 通过 `isWorkspaceKey` 且**等于请求键** | 整份视为空 |
| `savedAt` 合法 ISO | 整份视为空 |
| `marks` 是数组、长度 ≤ `MAX_MARKS` | 整份视为空 |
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
| 独立键名 / 独立版本号 | §4.1 |
| workspaceKey 身份校验 | §4.5 第 3 行（必须等于请求键） |
| projectId / path 白名单 | §4.5 第 6 行 |
| 整份 fail-closed | §4.5 全部行 |
| 超配额 / 不可用降级 | §4.4 返回值 + §11 |
| 不含 buffer 等字段 | §4.5 递归键检查 |
| 不改 V1 结构 / 不覆盖旧快照 | V1 白名单 8 字段不变；标记写在自己键上 |

---

## 5. 启动时序（D01 · R5）

### 5.1 三个分支

| 分支 | 条件 | 行为 |
|---|---|---|
| **A 有 V1 且 key 匹配** | `readLast()` 非空 且 `connected.workspaceKey === snapshot.workspaceKey` | 既有恢复；marks 在 `readLast()` 之后合并进快照（§7.2） |
| **B 有 V1 但 key 不匹配** | 同上但不等 | 既有 `ui-only / workspace-mismatch`（原句不变）；**追加**读取当前 key 的 marks 并提示；不合并进旧 V1、不 prune、不 applyUi 文件标签、不开文件 |
| **C 无 V1** | `readLast()` 为空 | 读独立指针；有指针才只读探测 Host；key 匹配才提示 |

R1 只有 A 与 C——B 分支会被 `workspace-restore.ts:792-804` 的早退直接吞掉（R5）。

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
      R->>R: mergeUnsavedMarks（含溢出通道）
      R->>U: NOTICE（既有文案）
    else 不匹配
      R->>M: readUnsavedMarks(connectedKey)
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
        B->>U: NOTICE「N 个文件曾有未保存修改（正文未持久化）」
        B->>R: adoptMarkHints(key, marks)
      end
    end
  end
```

### 5.3 分支 B 的 notice 处理（保持语义）

`workspace-mismatch` 的原句是：

> 当前工作区与上次记录不一致（根或项目组合已变化）：仅恢复界面布局，未恢复文件标签

R2 的规则：**原句一字不改**，在其后追加独立子句（仅当 marks 非空）：

> …；**当前工作区另有 N 个文件存在未保存修改（正文未持久化，未自动恢复）**

- `report.status / reason / tabsRequested / tabsRestored / skipped / draftsPending` **全部不变**；
- 不改 `buildNotice` 的既有分支，只在 Provider 侧拼装这一句（`buildNotice` 不受影响）；
- 不把新工作区的 marks 合并进旧 V1（否则会用别的工作区的提示污染旧记录）；
- 不 prune（当前工作区的树可能还没加载完，且我们此时不该动旧工作区的数据）。

### 5.4 分支 C 的约束（同 R1）

1. 不切模式、不 `loadWorkspace`、不 `applyUi`、不 `HYDRATE`、不开文件。
2. 身份不匹配**不删**任何标记（可能只是 Host 没起，或先后用过两个工作区）。
3. `workspaceIdentity()` 是只读健康检查（`client-api.ts:562-566`），只调一次。
4. 与 StrictMode 共存：沿用 `bootStarted` ref（`DocumentActionsContext.tsx:1126-1127`）。

### 5.5 D01 要求核对

| 要求 | 落实 |
|---|---|
| 不破坏 `LAST_KEY` | 只在独立键上读写 |
| Demo 不无条件连 Host | 仅分支 C 且指针存在时探测一次 |
| 处理"标记存在但无 V1 记录" | 分支 C |
| 验证 Host 身份匹配 | 精确比对（C）与 `matched`（A/B） |
| 不把标记恢复当布局恢复 | §5.4 第 1 条 + 分支 B 不合并 |
| **V1 存在但 key 不匹配**（R5） | 分支 B |

---

## 6. 写入时序（D06 · R10）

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
): void {
  if (state.mode !== 'live') return;                    // ① Demo：不清 Live 标记
  if (!isWorkspaceKey(state.workspaceKey)) return;      // ② 待同步：不写假键
  const marks = unsavedMarksOf(state, hints);           // ③ 来源见 §7.1
  if (marks.length > MAX_MARKS) notifyTruncatedOnce(state.workspaceKey);   // ④ 不静默
  writeUnsavedMarks(state.workspaceKey, marks);         // ⑤ 内部 try/catch，返回结果
}
```

| 要求 | 落实 |
|---|---|
| 受 gate 双轴约束 | `write()` 首行 |
| 不受布局许可约束 | `marks?.()` 在 `snapshot()` 之前 |
| gate 之后、snapshot 之前 | 同上 |
| 缺口期间仍能写 | `snapshot` 为 null 只影响返回值 |
| 恢复期/身份同步期禁止 | gate 返回 `'held'`；`schedule()` 也不排定时器（`:719`） |
| 检查 `mode === 'live'` | ① |
| 检查 key 有效 | ② |
| Demo/无身份不清空 Live 标记 | ①② 提前 return（**绝不写空集合**） |

### 6.3 空集合与指针（R10）

- 只有 ①② 通过、且 `unsavedMarksOf` 真的为空时才写空集合；
- 写空集合时按 §4.4 的表处理指针：**只有指针指向本 key 才清**；
- 记录写失败（`ok:false`）→ 指针不动，旧记录保持原状。

### 6.4 为什么"snapshot 返回 null ≠ 标记可写"

`snapshot()` 返回 null 有四种原因：无 key、`mode !== 'live'`、形状缺口、成员关系缺口。只有最后一种应"布局不写、标记照写"；前三种连标记也不能写。把标记挂在 `snapshot` 之后，会在 Demo/待同步时写出空集合 → 清空已有 Live 标记。

---

## 7. 读取与合并（D03 · R6）

### 7.1 标记集合（来源与去重）

```ts
export function unsavedMarksOf(
  state: WorkspaceState,
  hints: readonly PersistedTab[],
): UnsavedMark[] {
  const out: UnsavedMark[] = [];
  const seen = new Set<string>();
  const push = (projectId: string | null, path: string): void => {
    if (!isSafeRelativePath(path)) return;
    if (projectId !== null && !isProjectId(projectId)) return;
    const key = `${projectId ?? ''}\u0000${path}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ projectId, path });
  };

  for (const tab of state.tabs) {            // 优先级 1：当前真脏的 Live 标签
    if (tab.mode !== 'live') continue;
    if (!hasUnconfirmedEdits(tab)) continue;
    push(tab.projectId, tab.path);
  }
  for (const hint of hints) {                // 优先级 2：历史提示
    if (hint.mode !== 'live') continue;
    push(hint.projectId, hint.path);
  }
  return out;
}
```

- **不封顶**在函数内：截断发生在写入前（§4.3），以便统一发通知并保留优先级；`MAX_MARKS` 只约束最终集合。
- **不含 `pendingTabs()`**：pending 是"恢复没走完"，不是"有未保存内容"（`workspace-restore.ts:177`、`:750-751`）。混入会产生假提示，并把 AS-05 与 DR-01 的生命周期耦死。

### 7.2 合并进快照 + 溢出通道（R6）

R1 的缺陷：`tabs.length + extra.length >= MAX_TABS` 时直接 `break` → 第 25 条起的标记被静默丢弃。

R2 改为**两条通道**：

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
4. `overflow` 由恢复流程直接交给 `restorer.adoptMarkHints()`：它们**不进入快照、不参与 `tabIndex`**，但会计入 `draftsPending` 与 notice 计数。
5. 溢出条目在下次 V1 写入时同样因为 `MAX_TABS` 放不进去——它们会一直留在 marks 记录里（独立容量 64 > 24），直到用户打开该文件（消费）或文件消失（prune）。这正是"独立通道不依赖 V1 剩余槽位"的含义。

`draftsPending` 调整：`restoredReport.draftsPending = result.draftsPending + overflow.length`（notice 里那句"N 个标签有未保存内容"随之为真）。

### 7.3 合并不改变的东西

- `version` / `workspaceKey` / `savedAt` / `ui` / `panes` / `expandedByProject` 一律不动；
- 标签顺序不变，新条目追加在尾部；
- 合并结果只在内存中使用，不回写存储。

---

## 8. 提示消费（D04）

（与 R1 一致，R2 仅补一条：消费必须同时清 marks 与 hints，否则 §10 的 prune 会被下一次 autosave 反写。）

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
  /** 从 hints 与 marks 两处删除同一 `(projectId, path)`；幂等。 */
  consume(projectId: string | null, path: string): void;
}
```

- 两处同删（`restorer.hints` + `replaceHints`、marks 记录 `writeUnsavedMarks(key, next)`）；
- 之后 `autosave.schedule()`（`pagehide` 会同步 flush）；
- 精确匹配，不按 path 模糊匹配（Legacy 与 Multi 可能同名）。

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

---

## 9. 身份迁移（D05 · R1/R3/R7/R9）

### 9.1 迁移基准与统一入口

**基准必须是"最后一个有效 key"**（R1）。R1 用 `lastKeyRef` 存 `state.workspaceKey`，在 A → null → B 时基准已被 null 覆盖，B 到来时退化为 `seed`（只读 B 的标记，A 的标记永远不会被迁移，等于丢失）。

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
    restorer.adoptMarkHints(next, readUnsavedMarks(next));   // 并集、幂等
    return;
  }

  // —— migrate：来源 = 旧 marks ∪ 内存 hints（R7）——
  const disk = readUnsavedMarks(plan.from);
  const alive = new Set(state.projects.map((p) => p.projectId));
  const merged = dedupeByIdentity([...disk, ...restorer.unsavedHints()]);
  const keep = merged.filter((m) => m.projectId === null || alive.has(m.projectId));

  const written = writeUnsavedMarks(plan.to, keep);
  if (!written.ok) return;                  // ★ 写新键失败：旧键与 hints 全部保留（R3）

  deleteUnsavedMarks(plan.from);
  restorer.replaceHints(keep);              // ★ 替换而非并集
}, [state.workspaceKey]);
```

要点：

1. **基准只在有效 key 上推进**（`if (!isWorkspaceKey(next)) return;`）。A → null 时不更新基准，于是 null → B 仍然算 `migrate(A → B)`。
2. **迁移来源必须合并内存 hints**（R7）：首次升级时，旧 V1 里的 `hadUnsavedChanges:true` 通过 `restoreTabs` 进入 `hints`，而磁盘 marks 还是空的；只看磁盘会把这批提示丢掉。
3. **写新键成功后才删旧键**（R3）：失败时旧键与 hints 都不动，下一次身份变化或下次写入会重试（迁移天然幂等：同一对 `from → to` 重复执行结果相同）。
4. **`replaceHints(keep)`**：迁移后内存提示必须等于"过滤后的集合"，否则旧工作区的提示会经 `carryOver` 流入新记录（见 §9.6）。
5. **effect 位置**：声明在自动保存 effect（`DocumentActionsContext.tsx:1176-1179`）之前；同一提交内先处理身份，再排 400ms 定时器。
6. **为什么挂在边沿而不是 `setKey`**：`workspace-load.ts:171-172` 首连时**直接** `dispatch` 摘要，绕过 `keyApplier.setKey`（`:742`）与 `identitySync.onWorkspaceKey`（`:954`）。只挂后两者会漏掉首连——而那正是"无记录 + 有标记"的关键路径。

### 9.2 三个桶

| 桶 | 判定 | 处置 |
|---|---|---|
| 可迁移 | `projectId` 仍在 `state.projects` | 写新键，`hints` 保留 |
| 必须丢弃 | `projectId` 已不在（项目被移除） | 不写新键；旧键随迁移删除 |
| 暂不能确认 | `next` 为 null / 非法 | 原地保留（不迁移、不删除），基准不动 |

### 9.3 A、B 两个项目各有提示，移除 A 后 B 怎么办

- 新 key = `sha256(B 的 canonicalRoot + rootToken)`；`keep` 只留 B 的条目；
- 写 `unsaved:<新 key>` → 成功后删 `unsaved:<旧 key>` → `replaceHints([B])`；
- **B 的提示完整保留**（含下次启动的 DR-01 跳过），A 的消失。

丢弃 A 是安全的：移除项目会被 `localRemovalBlockers` 挡住（`DocumentActionsContext.tsx:999`），前提正是"该项目下有未保存 buffer"。所以移除成功时，A 的标记必然只是历史提示。

### 9.4 R9 修正：`projectId` 永不复用

**R1 的错误**：R1 §9.4 写"移除后再以同名同根添加，会算回同一个 key"。

**真实代码**：

- `issuedIds` 注释：「已签发过的 id（含已撤销）：永不复用」（`project-runtime.ts:377-378`）；
- 启动时继承持久化账本（`:386`），签发时跳过所有已签发 id（`:693-707`）；
- 因此删除 `project-a` 后再添加同名项目，会得到 `project-a-2`。

**修正后的结论**：

| 场景 | key 是否回到旧值 | 旧标记 |
|---|---|---|
| 删除 A 后同名同根重新添加 | **否**（新 `projectId`） | 在删除那一次迁移时已被丢弃，不会复活 |
| 根暂时不可用（挂载抖动）后恢复 | **是**（`'multi\0id\0unavailable'` → 原行） | 迁移到临时 key 再迁回，**保留** |
| 进程重启、项目集合不变 | 是 | 不受影响（A 分支直接读同键） |
| 添加/移除后集合完全复原（id 未变） | 是 | 保留 |

所以"key 会回到旧值"的真实来源是**根可用性抖动**与**集合复原**，不是"同名重加"。迁移之所以仍然必须是"迁移"而不是"清空"，正是因为前两者。

### 9.5 根被替换（`rootToken` 变，`projectId` 不变）

无法用现有信息区分"根被替换"与"根暂时不可用后恢复"：两者都只表现为 key 变化。R2 的选择是**保守迁移**（保留条目），代价是可能对新根里同路径的另一个文件误报一条"曾有未保存修改"。

- 失败方向安全：多一条提醒、该文件不自动重开，**不丢数据**；
- 要彻底区分需要 Host 暴露 `rootToken`（契约变更），本轮不做；
- 单独登记为风险（§14），并由 T18 断言"迁移是显式键切换，不是直接认领"。

### 9.6 为什么 `replaceHints` 必须是替换

`carryOver`（`workspace-persistence.ts:261-278`）会把 `hints` 里"当前没打开"的条目写进下一次 V1 记录。若迁移用并集，被移除项目的提示会留在 `hints` 里 → 下次写入重新进入 V1 → 又被 `unsavedMarksOf` 派生回标记。**迁移等于白做，且被删项目的提示永久复活。**

反过来，"替换掉的内存提示会不会丢数据"？不会：标记每次都由 `state.tabs`（当前真实脏状态）∪ `hints` 重算；当前仍打开的脏标签永远由 `state.tabs` 补回来，被替换掉的只可能是"历史上脏、当前没打开"的条目——这批条目正是 `readUnsavedMarks(plan.from)` 的内容。

### 9.7 D05 要求核对

| 要求 | 落实 |
|---|---|
| 分析五种身份变化 | §9.3 / §9.4 / §9.5（含"根抖动"这一新发现） |
| 不简单清空旧集合 | 迁移（§9.1） |
| A 移除后 B 保留 | §9.3 |
| 区分三个桶 | §9.2 |
| 身份未完成不写错 key | §9.1 ① + `writeMarksIfAllowed` ② |
| **基准不被 null 覆盖**（R1） | §9.1 `lastValidKeyRef` |
| **迁移来源含 hints**（R7） | §9.1 第 2 条 |
| **失败不丢旧数据**（R3） | §9.1 第 3 条 |
| **projectId 不复用**（R9） | §9.4 |

---

## 10. 过期清理（D02 · R2/R4/R8）

### 10.1 三态判定：Legacy 与 Multi 统一（R2）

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
    if (!project) return 'absent';                    // 项目已移除（永久）
    if (project.status !== 'READY') return 'unknown'; // LOADING / UNAVAILABLE（暂时）
  } else if (state.workspaceMode !== 'legacy') {
    return 'absent';                                  // Multi 下不该有 null 项目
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

R1 的错误在 Legacy 分支：它用 `findNodeByPath(state.resources, path) ? 'present' : 'absent'`，把"没找到"直接当"不存在"。但 Legacy **也是逐层懒加载**（`workspace-load.ts:174-201` 以 `projectId: ''` 发 `TREE_LEVEL_PAGE`），`resolveRestorableNode` 对 Legacy 的 `!levels → null`（`:281-286`）是"交 Host 判定"，不是"磁盘上没有"。

`branchFullyLoaded`（`:230-239`）逐级要求 `status === 'ready' && nextCursor === null`，正好覆盖"未展开 / 分页未完成 / 加载中 / 加载失败"四种情形——它们全部返回 `false` → `unknown` → **保留**。

### 10.2 清理必须同步 hints（R4）

R1 只写回磁盘记录，`hints` 仍是旧集合。下一次自动保存的 `unsavedMarksOf(state, hints)` 会把它重新算出来 → **已清理的标记复活**。

```ts
// prune（Provider 侧，同步）
function pruneMarks(state, guard) {
  if (!isWorkspaceKey(state.workspaceKey)) return;
  const marks = readUnsavedMarks(state.workspaceKey);
  const kept = marks.filter((m) => classifyRestorablePath(state, m.path, m.projectId) !== 'absent');
  const hints = restorer.unsavedHints().filter(
    (h) => classifyRestorablePath(state, h.path, h.projectId) !== 'absent',
  );
  if (kept.length === marks.length && hints.length === restorer.unsavedHints().length) return;
  if (!guard()) return;                       // ★ 真正写入前复核（R8）
  const written = writeUnsavedMarks(state.workspaceKey, kept);
  if (!written.ok) return;                    // 写失败：宁可保留（下一次再试）
  restorer.replaceHints(hints);               // ★ 两处同删（R4）
}
```

两条纪律：

1. `present` / `unknown` **一律保留**；
2. 只有磁盘写成功后才 `replaceHints`；写失败时磁盘与内存都保持原样（否则内存删了、磁盘没删 → 下次写入又写回来，且本次会话不再提示，出现"提示消失但记录还在"的不一致）。

### 10.3 清理时机与代替次守卫（R8）

| 时机 | 是否清理 | 理由 |
|---|---|---|
| 恢复 `status === 'restored'`，`applyPanes` 之后、`settle` 之前 | **是**（须过守卫） | 层表已加载、项目状态已确定 |
| `ui-only / host-unavailable` | 否 | Host 不可用是暂时态 |
| `ui-only / workspace-mismatch` | 否 | 属于别的工作区 |
| `interrupted` | 否 | 用户已接管，树可能不完整 |
| 启动分支 C（无记录） | 否 | 没连 Host、没有树 |

**守卫**（`workspace-restore.ts:826` 与 `:838` 之间没有 `isCurrent` 复检，F4）：

```ts
deps.pruneMarks?.(deps.getState(), () =>
  isCurrent(token) &&
  deps.getMode() === 'live' &&
  deps.getState().workspaceKey === snapshot.workspaceKey,
);
```

- `applyPanes` 内部对每个 dispatch 都有 `isCurrent` 判定，但**返回之后**没有；
- 用户接管可能发生在 `applyPanes` 的 `await`（例如 `openViewInGroup`）期间；
- 守卫在**写入前**求值（不是进入 prune 时求值），确保"判定 → 写入"之间没有间隙；
- 守卫失败 → 跳过 prune，不影响既有的 `reclaimAbandoned` 行为（那是既有语义，本轮不改）。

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
| **Legacy 三态**（R2） | §10.1 ② 统一判据 |
| **hints 同步**（R4） | §10.2 |
| **接管后不清理**（R8） | §10.3 守卫 |

---

## 11. 失败降级（R3 · R10）

### 11.1 失败矩阵

| 失败 | 影响 | 处置 |
|---|---|---|
| `localStorage` 不可用 | 标记读写全失效 | `writeUnsavedMarks` 返回 `{ok:false,'unavailable'}`；调用方不删旧数据、不更新指针 |
| `QuotaExceededError` | 本次未写 | `{ok:false,'quota'}`；迁移中止、旧键保留（T25） |
| 序列化超限 | 不会发生（上限按最坏合法推导） | `{ok:false,'too-large'}`；不写半份、不删旧 |
| 指针写失败 | 记录已写、指针没更新 | `{ok:false,'pointer-failed'}`；不删记录（下次重试） |
| 记录被写坏 | 读回 `null` | 视为空；下次覆盖；不抛异常 |
| 指针指向无记录 | `marks.length === 0` | 清指针、不提示 |
| Host 探测失败 | 身份不可确认 | 保留一切，不提示、不删除 |
| 迁移删旧键失败 | 旧键残留 | 幂等：下次同向迁移重写同样的内容，无副作用 |
| 消费后写失败 | 提示可能复活 | 与 V1 写失败同级；不额外补偿 |

### 11.2 实现纪律

- 标记模块**不得抛出**：storage 调用全包 `try/catch`，通过返回值表达；
- 标记模块**不得改变** `flush()` 返回值；
- 标记模块**不得**触发 `NOTICE`（唯一例外：§4.3 的"提示过多"每会话一次）；
- 标记模块**不得**依赖 React / DOM / 计时器。

### 11.3 部分成功的恢复策略（R3）

| 已发生 | 应对 |
|---|---|
| 新键写成功、删旧键失败 | 两份并存；下次迁移重复执行（内容相同）无害 |
| 新键写失败 | 旧键与 hints 原样；`lastValidKeyRef` **已推进**（身份确实变了），后续写入会指向新键——但此时新键无记录、旧键有记录。下次同向迁移不会再来（基准已是新键）→ **必须**在写失败时把基准回滚到 `plan.from` |

**第 3 条是本轮新增的硬约束**：迁移失败要把 `lastValidKeyRef.current` 回滚为 `from`，否则后续再也不会尝试迁移，旧键成为孤儿（虽然下次启动时 A 分支会直接读当时的 key，但本次会话里旧标记将不可见、也不可写）。实现：

```ts
const written = writeUnsavedMarks(plan.to, keep);
if (!written.ok) { lastValidKeyRef.current = plan.from; return; }
```

---

## 12. 测试矩阵 T1–T34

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

### 12.2 新增 T23–T34

| 编号 | 输入 / 操作 | 预期结果 | 对应问题 |
|---|---|---|---|
| **T23** | 状态序列 `keyA`（有标记）→ `null`（Host 探测失败）→ `keyB`（有效） | 执行 `migrate(A→B)`；B 的标记包含 A 的条目；`lastValidKeyRef` 在 null 期间不变；若 A→null→A 则 `noop` | R1 |
| **T24** | Legacy（`projectId: null`，`treeByProject['']` 仅有根层 `ready`，子目录未展开）标记指向 `sub/x.md`；另有一条指向根层可见文件 | 前者 `classifyRestorablePath === 'unknown'` 且**保留**；后者 `'present'`；根层 `ready` + `nextCursor !== null`（分页未完）同样 `unknown` | R2 |
| **T25** | 迁移时注入 `QuotaExceededError`（`setItem` 抛） | `writeUnsavedMarks` 返回 `{ok:false,'quota'}`；旧键记录**逐字节不变**；`hints` 不变；`lastValidKeyRef` 回滚为 `from`；不调用 `deleteUnsavedMarks` | R3 |
| **T26** | 标记指向已删除文件 → 触发 prune → 立即 `autosave.flush()` | prune 后 `replaceHints` 已生效；flush 写出的记录**不含**该条目；再次 flush 仍不含 | R4 |
| **T27** | 旧 V1 存在（key 旧）→ Host 返回新 key；新 key 下有 2 条标记 | 报告仍为 `ui-only / workspace-mismatch`，`notice` 以原句开头并追加"另有 2 个文件…"；旧 V1 记录**逐字节不变**；不 `applyUi` 文件标签、不发 `openDocument`、不切模式 | R5 |
| **T28** | V1 已有 24 条标签（`MAX_TABS` 满）+ 另外 3 条标记 | 标记记录含 27 条（≤ 64）；恢复时前 24 条并入快照、后 3 条进 `overflow`；`draftsPending` 计入 overflow；下次启动仍能读到 3 条 overflow；`panes.tabIndex` 不受影响 | R6 |
| **T29** | 旧 V1 里有 `hadUnsavedChanges:true` 的标签（未打开）+ 磁盘 marks 为空；随后 key 变化 | 迁移来源包含 `hints`，新键记录含该条目；`replaceHints` 后 `hints` 等于迁移集合 | R7 |
| **T30** | 恢复期间 `openViewInGroup` 被 deferred 挂起，此时用户点击别的文件（接管） | `pruneMarks` 调用次数 **0**；不删除任何标记；不 `replaceHints`；报告按接管语义收尾 | R8 |
| **T31** | 删除项目 `a` → 同名同根重新添加 | 新项目 `projectId === 'a-2'`（断言 `issuedIds` 行为）；旧标记在删除那次迁移中已被丢弃；新键下**不得**出现旧条目 | R9 |
| **T32** | A 有标记、切到 B 写入 B 的标记（指针 = B）→ 切回 A 写入空集合 | A 的记录被删除；**指针仍指向 B**；B 的记录与指针完好 | R10 |
| **T33** | 标记路径为 `buffer.md` / `content.md` / `text/body.md` | `hasForbiddenKey(record) === false`；记录正常读写；不得因字段名出现在**值**里而拒绝 | R11 |
| **T34** | 64 条标记，每条 `path` 512 字符 + 控制字符（最坏转义），`projectId` 256 字符 | 序列化长度 < `MAX_MARKS_LENGTH`（384K）；写入返回 `{ok:true}`；读回条数与内容一致；不得因内部上限矛盾被拒 | R12 |

补充断言（每条都要有）：

- T6 / 全部：标记写入**不得**改变 `flush()` 返回值；
- T23 / T25：迁移失败后**不**调用 `deleteUnsavedMarks`；
- T26：prune 写失败时 `hints` **不**改变（内存与磁盘同向）；
- T32：空集合写入**不得**无条件清指针；
- T34：63 条时写入成功，65 条时按优先级截断并恰好发一次 NOTICE。

---

## 13. 变异探针（M1–M22）

R1 的 14 个探针全部保留，R2 新增 8 个覆盖新判据。

| 探针 | 变异 | 预期变红 |
|---|---|---|
| M1 | 删除 `marks?.()` | T1 T3 T4 |
| M2 | `marks?.()` 移到 `snapshot()` 之后 | T1 T14 |
| M3 | 去掉 `mode !== 'live'` 守卫 | T14 |
| M4 | 去掉 `isWorkspaceKey` 守卫（允许 `unsaved:null`） | T15 |
| M5 | `mergeUnsavedMarks` 原样返回 | T2 T22 |
| M6 | `unsavedMarksOf` 只读 `state.tabs` | T12 T21 |
| M7 | `unsavedMarksOf` 混入 `pendingTabs()` | "pending 不产生标记"断言 + T4 |
| M8 | 消费只删 hints | T21 T12 |
| M9 | 消费只删记录 | T12 |
| M10 | 迁移 `replaceHints` 改成并集 | T17 T29 |
| M11 | `classifyRestorablePath` 把 `unknown` 当 `absent` | T19 T24 |
| M12 | 迁移不删旧键 | T10 T16 |
| M13 | 启动分支去掉 key 比对 | T11 |
| M14 | 迁移先删旧键再写新键 | T25 |
| **M15** | 基准在 `next === null` 时也被覆盖（R1 原写法） | **T23** |
| **M16** | Legacy 分支走 `findNodeByPath` 短路（R1 原写法） | **T24** |
| **M17** | `writeUnsavedMarks` 恒返回 `{ok:true}` | **T25** |
| **M18** | prune 不调用 `replaceHints` | **T26** |
| **M19** | 合并溢出条目直接丢弃（R1 原写法） | **T28** |
| **M20** | 空集合写入无条件清指针 | **T32** |
| **M21** | 禁止字段用 `JSON.stringify(...).includes(...)` | **T33** |
| **M22** | `MAX_MARKS_LENGTH` 改回 8KB | **T34** |

每个探针都要报告 BITTEN / SURVIVED 与逐字节还原 SHA-256（沿用 R4-01 纪律）。

---

## 14. 风险与边界（R2）

| 级别 | 事项 | 说明 |
|---|---|---|
| P1 | 标记 ≠ 正文 | 通道修好后仍只有提醒。文案必须保持"未自动恢复（正文未持久化）"（`workspace-restore.ts:379-381`） |
| P1 | 多窗口竞争 | 与 V1 同构：最后写入者胜 |
| P2 | 根被替换 → 可能误报 | `projectId` 不变而 `rootToken` 变，迁移会保留条目，可能对新根同路径文件误报。方向保守、不丢数据；彻底区分需 Host 暴露 `rootToken`（契约变更，不做） |
| P2 | 根暂时不可用 → 迁移两次 | `'multi\0id\0unavailable'` 让 key 抖动；迁移幂等，代价是两次小写入 |
| P2 | 指针是全局单值 | 与 `LAST_KEY` 同构；交替使用两个工作区时，另一个的提示只在它下次连接时经 `seed` 恢复 |
| P2 | 容量上限 | 64 条 / 384K 字符；超出按"脏标签优先"截断并每会话提示一次 |
| P2 | V1 与 marks 可能短时不一致 | 清理只作用于 marks；V1 的 `hadUnsavedChanges:true` 仍可能长期存在（DR-02 契约） |
| P3 | `pendingTabs` 不在标记集 | AS-05 仍依赖 V1；缺口期 V1 写不进去时，pending 的重建能力同样受限（既有边界） |
| P3 | 三态依赖层表 | 激进预加载前一律 `unknown`，宁可多留提示也不误删 |

**不在本轮范围**：正文持久化（V2）、Demo 打开失败（P1-1）、Demo 原生确认框验证、P0 偶发失败。

---

## 15. ADR（R2 增补）

**ADR-M1 · 独立键与独立版本**（同 R1）
`ws:...:unsaved:<key>` + `MARKS_VERSION = 1`；V1 白名单 8 字段不动。

**ADR-M2 · 只存身份，不存内容**（同 R1）
只写 `(projectId, path)`；禁止字段按 §4.5 **递归检查键名**。

**ADR-M3 · 写入许可分层**（同 R1）
`marks?.()` 位于 `gate.allowsWrite()` 之后、`snapshot()` 之前。

**ADR-M4 · 启动用独立指针**（同 R1）
不改 `LAST_KEY`；新增 `unsaved:last`。

**ADR-M5 · 迁移而非清空**（R2 强化）
按 `projectId` 过滤；来源 = 旧 marks ∪ hints；写新键成功才删旧键；失败回滚基准。

**ADR-M6 · 消费是显式动作**（同 R1）
只在 CLEAN 收敛点；`hints` 与记录同删。

**ADR-M7 · 迁移基准只跟随有效身份**（R2 新增，R1 缺陷）
`lastValidKeyRef` 在 `isWorkspaceKey(next)` 为假时**不推进**。理由：`null` 是"暂时不知道"，不是"新身份"；把它当基准会让 A→B 退化为 seed，A 的标记永久丢失。

**ADR-M8 · Legacy 与 Multi 共用三态**（R2 新增，R1 缺陷）
`branchFullyLoaded` 是唯一"已完整加载"判据，两模式一致。理由：Legacy 同样懒加载（F2）；把 `findNodeByPath` 的"没找到"当"不存在"会在未展开目录上误删标记。

**ADR-M9 · 溢出通道独立于 V1 槽位**（R2 新增，R1 缺陷）
`MAX_MARKS = 64 > MAX_TABS = 24`；溢出走 `adoptMarkHints`，不进快照、不参与 `tabIndex`。理由：标记是提示集合，不是布局的一部分；用 V1 的剩余槽位约束它，会让"V1 已满"变成"提示丢失"。

**ADR-M10 · 写入必须可判定**（R2 新增，R1 缺陷）
`writeUnsavedMarks` 返回 `{ok, reason}` 而不是 void；调用方据此决定是否删旧键/清指针。理由：静默吞异常 + 无条件清理 = 迁移失败时旧标记被删，这是最不可接受的失败模式。

---

## 16. 实施任务拆分（R2）

| 任务 | 范围 | 完成判据 |
|---|---|---|
| TASK-1 | `unsaved-marks.ts`：键/版本/校验（含递归键检查）/读写返回值/`unsavedMarksOf`/`mergeUnsavedMarks`（含 overflow）/`planMarksTransition` | T4 T5 T9 T14 T15 T28 T33 T34；无 React/DOM 依赖 |
| TASK-2 | `AutosaveOptions.marks` + `writeMarksIfAllowed` + 截断通知 | T1 T2 T13 T14 T15；T6 保持绿 |
| TASK-3 | 启动三分支（A/B/C）+ 指针 + surfaceMarks | T11 T22 T27 |
| TASK-4 | 读侧合并（含 overflow → hints → draftsPending） | T2 T3 T7 T28 |
| TASK-5 | 消费（`consume` / `adoptMarkHints` / `replaceHints`） | T12 T20 T21 T26 |
| TASK-6 | 身份迁移（基准、来源、失败回滚、replaceHints） | T10 T16 T17 T18 T23 T25 T29 T31 |
| TASK-7 | `classifyRestorablePath`（两模式三态）+ `deps.pruneMarks` + 守卫 | T8 T19 T24 T30 |
| TASK-8 | 文档/证据/门禁（22 个变异探针） | 全量 `test:p0`、`typecheck`、`typecheck:apps`、`build:shell`、`git diff --check` |

依赖：TASK-1 → (TASK-2, TASK-4) → TASK-5 → TASK-6 → TASK-3 → TASK-7 → TASK-8。

---

## 附录 A · 行号索引

| 主题 | 文件 | 行 |
|---|---|---|
| V1 键 / 指针 / 上限 | `apps/shell/src/state/workspace-persistence.ts` | 30 / 32 / 35 |
| `MAX_PATH_LENGTH` / `MAX_ID_LENGTH` / `MAX_SNAPSHOT_BYTES` | 同上 | 38 / 39 / 40 |
| `PersistedTab` | 同上 | 51-63（:62） |
| `tabKeyOf` | 同上 | 194-196 |
| 序列化与形状守卫 | 同上 | 204-233 |
| 标记写入点 / carryOver 去重 | 同上 | 250 / 261-278（:270） |
| `hasUnconfirmedEdits` | 同上 | 339-350 |
| 快照校验 | 同上 | 389-401（:393） |
| `storageKeyFor` | 同上 | 483-485 |
| `readLastSnapshot` | 同上 | 515-527 |
| `createWorkspaceStore` | 同上 | 537-575（:542 长度口径 / clear :566-573） |
| `isLegacySnapshotWritable` / `serializeWorkspaceForWrite` | 同上 | 644-647 / 659-665 |
| `autosave.write()` / `:711` / `:719` / `:726-729` | 同上 | 707-729 |
| 两层判据 | `apps/shell/src/state/layout-operations.ts` | 363 / 403 / 420 |
| `ConnectedWorkspace` | `apps/shell/src/state/workspace-restore.ts` | 103-106 |
| `findNodeByPath` / `branchFullyLoaded` | 同上 | 191 / 230-239 |
| `resolveRestorableNode`（Legacy `!levels → null`） | 同上 | 268-289（:281-286） |
| `buildNotice` | 同上 | 358-384（:379-381） |
| `hints` / `pending` | 同上 | 391 / 750-751 / 800 / 882-887 |
| DR-01 判定 / 项目与文件校验 | 同上 | 540-547 / 549-571 |
| 不匹配早退 | 同上 | 792-804 |
| `applyPanes` → `reclaimAbandoned`（无复检） | 同上 | 826 / 838 / 840 |
| 身份同步 `refresh` / applier | `apps/shell/src/state/workspace-identity-sync.ts` | 133-213（:205-206）/ 247-259 |
| 门禁两轴 | `apps/shell/src/state/workspace-write-gate.ts` | 25-29 / 37-66 / 131 |
| autosave 装配 / carryOver | `apps/shell/src/state/DocumentActionsContext.tsx` | 1099-1117（:1113） |
| 启动门禁 | 同上 | 1126-1132 |
| 状态变化 / pagehide | 同上 | 1176-1179 / 1182-1192 |
| `setKey` / `onDropRecord` | 同上 | 742 / 955 |
| `actions.openNode` | 同上 | 1830-1842 |
| `SAVE_RESULT` / UNKNOWN 兜底 | 同上 | 2055-2067 / 2068-2080 |
| `localRemovalBlockers` | 同上 | 999 |
| 首连写摘要（绕过 setKey） | `apps/shell/src/state/workspace-load.ts` | 171-172 |
| Legacy 逐层树 | 同上 | 174-201 |
| `TREE_LEVEL_PAGE` | `apps/shell/src/state/workspace-reducer.ts` | 1491 |
| `workspaceKey` 计算 | `apps/server/src/project-runtime.ts` | 978-994 |
| `issuedIds` 永不复用 / 继承账本 / 签发 | 同上 | 377-378 / 386 / 693-707 |
| `OpenNodeResult` | `apps/shell/src/state/open-document.ts` | 204-206 |
| 离开页提醒 | `apps/shell/src/state/beforeunload-guard.ts` | 7-9 / 30-34 |
| 夹具与生产同构 | `tests/helpers/s11c-harness.ts` | 421-432（旁路播种 :554-560） |

## 附录 B · D01–D07 与 R1–R12 对照

| D | 结论 | R2 是否仍成立 | 关键约束 |
|---|---|---|---|
| D01 | 独立指针 + 只读探测 + 三分支 | 是（新增分支 B） | 不冲突 `LAST_KEY`；不无条件连 Host |
| D02 | 三态清理，只删 absent | 是（两模式统一 + 守卫 + hints 同步） | `unknown` 永远保留 |
| D03 | 脏 tabs ∪ hints | 是 | 不混 `pendingTabs()` |
| D04 | 仅 CLEAN 消费 | 是 | 点击不消费 |
| D05 | 迁移而非清空 | 是（基准/来源/失败/`projectId` 不复用全部修正） | 失败不丢旧数据 |
| D06 | gate 之后、snapshot 之前 | 是 | 受 gate、不受布局许可 |
| D07 | 独立键与版本 | 是（容量重算、返回值、递归键检查） | 独立于 `PERSIST_VERSION` |

| R | 状态 | 章节 | 测试 |
|---|---|---|---|
| R1 基准 | 已修 | §9.1 | T23 |
| R2 Legacy 三态 | 已修 | §10.1 | T24 |
| R3 迁移失败 | 已修 | §9.1 / §11.3 | T25 |
| R4 hints 同步 | 已修 | §10.2 | T26 |
| R5 V1 不匹配 | 已修 | §5.2 分支 B | T27 |
| R6 MAX_TABS | 已修 | §7.2 | T28 |
| R7 迁移来源 | 已修 | §9.1 | T29 |
| R8 接管后清理 | 已修 | §10.3 | T30 |
| R9 projectId 复用 | 已修（R1 事实错误） | §9.4 | T31 |
| R10 指针语义 | 已修 | §4.4 / §6.3 | T32 |
| R11 静态断言 | 已修 | §4.5 | T33 |
| R12 容量矛盾 | 已修 | §4.3 | T34 |
