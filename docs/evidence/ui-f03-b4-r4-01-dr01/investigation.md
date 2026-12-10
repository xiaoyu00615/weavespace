# UI-F03-B4-R4-01-DR01 调查报告：`hadUnsavedChanges` 与 G 项严格守卫的冲突

- 基线提交：`b40429fd156e51ec357d8f3c95c008fc2e89444c`（父 `1d53bbd`）
- 基线分支：`wip/ui-f03-b4-04-01-g-strict-guard`
- 归档分支：`wip/ui-f03-b4-04-01-dr01-investigation`
- 性质：**只读调查**。本轮不修改任何生产代码、测试、`docs/36` 或原始任务书，仅提交本文档。
- 关联文档：`docs/36_UI-F03-B3_ViewInstance与DocumentSession分离.md` §18.13（G-STRICT-GUARD 的实现与已披露风险第 2 条）

---

## 1. 结论摘要

1. `hadUnsavedChanges` **不是独立存储对象**，而是 V1 布局快照里每个标签记录的一个布尔字段。它与布局、比例、焦点共用同一条记录、同一个键、同一道写入闸门。
2. `b40429f` 之前，缺口期间虽然布局写不对，但记录照常写入，标记能落盘；`b40429f` 之后 `isLegacySnapshotWritable()` 在 `membership` 缺口时返回 `false`，**整条记录停止写入**，标记一起被阻断。
3. 这不是"算不出来"，而是"写不进去"。实测：同一状态下 `serializeWorkspace()` 仍产出 `hadUnsavedChanges: [true, false]`，而 `serializeWorkspaceForWrite()` 返回 `null`、`store.write` 调用 **0 次**、记录 SHA-256 完全不变。
4. 后果：缺口期间编辑文档后直接关页面，下次启动会**把磁盘内容当成"你的文件"自动重开成 CLEAN 标签**，提示里还会写「已恢复 N/N 个文件标签」。DR-01 的"不静默重开"在缺口期间静默失效。
5. 正文从来不可恢复（buffer 未持久化），本轮丢失的**只是提示**；但失效方式是误导性的（声称已恢复），因此按 P1 处理，R4-01 不宜在此状态关闭。
6. 推荐最小修复：**独立标记通道**（新键只存 `(projectId, path)` 白名单，随每次自动保存无条件写入，但**仍受 `WorkspaceWriteGate` 约束、不受 `isLegacySnapshotWritable` 约束**）。不触碰 V1 格式、不改 `serializeWorkspace`、不改 G 项策略。
7. GPT 独立复审提出的 7 项发现全部成立，其中第 2、3、4 项会直接决定标记通道的生命周期设计，**必须先定方案再实现**（见 §11）。

---

## 2. DR-01 的数据结构

```ts
// apps/shell/src/state/workspace-persistence.ts:51-63
/**
 * 一个可恢复的标签：只有"哪些文件曾经打开过"这一事实。
 *
 * `mode` 恒为 `live`：demo 标签不写盘、也不该在下次启动时被"恢复"。
 * `projectId` 为 null 表示 Legacy（单项目工作区没有项目身份）。
 * `hadUnsavedChanges` 是**提示元数据**，不是草稿：下次启动绝不能据此宣称内容已恢复。
 */
export interface PersistedTab {
  projectId: string | null;
  path: string;
  mode: 'live';
  hadUnsavedChanges: boolean;      // :62
}
```

要点：

- **身份是 `(projectId, path)`**，由 `tabKeyOf()` 定义：`${projectId ?? ''}\u0000${path}`（`:194-196`）。没有 `docId`、没有 `viewInstanceId`、没有 `sessionId` —— 因此它天然跨会话，也与"哪个窗格在看它"无关。
- **载体是整份 V1 记录**：`ws:workspace:v1:record:<workspaceKey>`（`storageKeyFor()` `:483-485`，前缀 `STORAGE_PREFIX = 'ws:workspace:v1:'` `:30`），指针 `ws:workspace:v1:last`（`LAST_KEY` `:32`）。
- **白名单字段共 8 个**：`activeProjectId / expandedByProject / panes / savedAt / tabs / ui / version / workspaceKey`；`tabs` 内每条只有 4 个字段（`projectId / path / mode / hadUnsavedChanges`），见 `:389-401` 的校验（标记校验在 `:393`）与套件 32 的 `:202`、`:389-393` 断言。
- 记录**不含** `buffer`、`revision`、`baseVersion`、`sessionId`、`viewInstance` —— 正文与会话身份一律不进存储。
- 上限 `MAX_TABS = 24`（`:35`），`serializeWorkspace` 在 `:238` 截断。

---

## 3. `hadUnsavedChanges` 的完整读写调用链

### 3.1 写入（唯一路径，全部经由同一条记录）

| 环节 | 位置 | 说明 |
|---|---|---|
| 判定函数 | `workspace-persistence.ts:339-350` `hasUnconfirmedEdits(tab)` | `dirty ‖ saving ‖ documentState==='SAVING' ‖ 'OUTCOME_UNKNOWN'` |
| 落到标签记录 | `:250` `hadUnsavedChanges: hasUnconfirmedEdits(tab)` | 每次都从**当前运行时状态**重算，不做增量维护 |
| 结转旧提示 | `:272-277` `hadUnsavedChanges: carried.hadUnsavedChanges === true` | 记录里"曾经脏、本次没重开"的条目靠它保住（DR-02/DR-03） |
| 结转去重 | `:261-271` `const seen = new Set(tabs.map(tabKeyOf)); … if (seen.has(carriedKey)) continue;` | **同项目同路径已经被打开 → 旧提示不再结转**（这就是"用户自己处理掉提示"的实现方式） |
| 序列化入口 | `:204-336` `serializeWorkspace()` | 形状守卫 `if (!slots) return null` 在 `:232-233` |
| 写入许可 | `:644-647` `isLegacySnapshotWritable()` | `!gaps.shape && !gaps.membership` |
| 写入入口 | `:659-665` `serializeWorkspaceForWrite()` | 先问许可再序列化 |
| 实际落盘 | `:707-713` `createWorkspaceAutosave().write()` | `gate` 拦 → `'held'`；`snapshot()` 为 `null` → `'skipped'`（**:711**）；否则 `store.write` |
| 存储写入 | `:539-559` `createWorkspaceStore().write()` | 写记录 + 写 `LAST_KEY`；`QuotaExceededError` → `'quota'`，其他异常 → `'unavailable'` |
| 触发时机 A | `DocumentActionsContext.tsx:1176-1179` | 任意状态变化 → `autosave.schedule()`（400ms 合并） |
| 触发时机 B | `DocumentActionsContext.tsx:1182-1192` | `pagehide` → `autosave.flush()`；同时装 `beforeunload` 提醒 |

**关键事实**：不存在第二条写入通道。全仓 `serializeWorkspace` 在生产代码中只有 `serializeWorkspaceForWrite`（`:664`）一个调用点；`store.write` 只有 `autosave.write`（`:712`）一个调用点。

### 3.2 读取

| 环节 | 位置 | 说明 |
|---|---|---|
| 启动门禁 | `DocumentActionsContext.tsx:1126-1132` | `if (!store.readLast()) return;` —— **没有记录就完全不进恢复流程**（见 §11-1） |
| 取记录 | `workspace-persistence.ts:515-527` `readLastSnapshot()` | 先读 `LAST_KEY`，校验 `version` 与 `workspaceKey`，再用 `storageKeyFor(key)` 取记录 |
| DR-01 判定 | `workspace-restore.ts:540-547` | `if (tab.hadUnsavedChanges) { skipped.push({reason:'unsaved-changes'}); draftsPending += 1; hintList.push({...tab}); continue; }` |
| 报告措辞 | `workspace-restore.ts:376-383` | `N 个标签有未保存内容，未自动恢复（正文未持久化）`（`:379-381`） |
| 提示落内存 | `workspace-restore.ts:391`（`hints`）、`:800`（`hints = result.hints`）、`:882-884`（`unsavedHints()`） | 只活在当前会话 |
| 提示回写 | `DocumentActionsContext.tsx:1113` `carryOver: [...restorer.unsavedHints(), ...restorer.pendingTabs()]` | 保证下一次写入不会把提示抹掉（DR-03） |

**注意 DR-01 判定的位置**：它在 `project` 查找（`:549-564`）与 `resolveRestorableNode`（`:566-571`）**之前**。所以一个指向"已删除文件"的旧标记永远走 `unsaved-changes` 分支，永远不会变成 `file-missing`。这一点直接决定了标记清理策略（见 §11-2）。

### 3.3 清除时机（三条，全部是"下一次写入时重算"，没有主动删除）

1. **文档变干净**：`hasUnconfirmedEdits` 返回 `false` → 下次写入自然写 `false`（`:250`）。
2. **用户自己重新打开该文件**：`seen.has(carriedKey)` 命中 → 不再结转（`:270`）。但注意：这**只是写入时不再带上它**，`hints` 数组本身没有被移除（见 §11-4）。
3. **该身份既不在当前标签、也不在结转列表**：下次写入时自然消失。

---

## 4. G-STRICT-GUARD 的实际影响（实测，非推断）

### 4.1 共用同一条记录与同一道闸门

`isLegacySnapshotWritable()`（`:644-647`）在 `legacySnapshotGaps().membership === true` 时返回 `false`，`serializeWorkspaceForWrite()` 随即返回 `null`，`autosave.write()` 直接返回 `'skipped'`，`store.write` 一次都不调用。标记与布局、比例、焦点、活动文档一起被拦在这道闸门之外。

### 4.2 实测输出

脚本：真实生产函数 + 计数型 `MemoryStorage`（本轮写在系统临时目录，未入库；见 §13）。
场景：旧记录为"单窗格、只有 `a.md`、`hadUnsavedChanges: false`"；当前状态为**同一格两个标签，`a.md` 有未保存修改**。

```text
gap: { shape: false, membership: true }
writable: false
flush: ["skipped","skipped"]        storeWriteCallsDuringFlush: 0
recordUnchanged: true
shaBefore == shaAfter == c0490e72aecfc7774b11f079ab9d5b53155949788be0ff175fbca654a3a2a2ae
layerA: serializedIsNull: false
        tabPaths: ["a.md","b.md"]
        hadUnsavedChanges: [true, false]      writtenByWriteEntry: false
counterfactual（b40429f 之前的写法：serializeWorkspace + store.write）
        storeWriteCalls: 2   recordChanged: true
        hadUnsavedChangesInRecord: [["a.md",true],["b.md",false]]
normalLayout（每格 1 标签）: writable: true, gaps {shape:false, membership:false}
```

读法：

- **A 层（序列化能力）完好**：`hadUnsavedChanges: [true, false]` 照样算得出来。
- **C 层（写入许可）为 false**：两次 `flush()` 都是 `'skipped'`，`store.write` 0 次，记录 SHA 不变（G 项要求达成）。
- **反证**：走旧写法时同一条标记会落盘（`recordChanged: true`，`a.md: true`）。所以这确实是 `b40429f` 引入的行为变化，而不是"本来就写不进去"。
- **正常布局不退化**：`writable: true`。

### 4.3 归属

`git show --name-only be86c9f`（R4-01）未触碰 `hasUnconfirmedEdits`、`serializeWorkspace` 的标记逻辑；标记随记录写入是 S11-C 起的既有行为。**回归由 `b40429f` 引入**，并已在 `docs/36` §18.13「用户可见后果」第 2 条如实披露。

---

## 5. 静默重开风险与触发条件

### 5.1 触发条件（全部为普通用户操作，不需要 DEV 钩子）

1. 在同一窗格里打开 ≥2 个文档（R4-01 之后的正常能力）；
2. 编辑其中任意一份（`dirty === true`）；
3. **不关闭多余标签**（缺口持续），直接关闭页面 / 浏览器崩溃 / 进程被强杀。

窗口 = 从"缺口产生"到"页面关闭或缺口消除"。若用户在页面存活期间关掉多余标签，缺口消除后的下一次自动保存就会把标记写进去（部分缓解）。

### 5.2 实际发生什么

| 步骤 | 行为 | 证据 |
|---|---|---|
| 编辑 | `state.tabs[x].dirty = true`；`beforeunload` 原生提醒正常弹出 | `beforeunload-guard.ts:30-34`、`:42-56` |
| 离开页面 | `pagehide` → `flush()` → `'skipped'`；**存储一个字节不动** | `DocumentActionsContext.tsx:1182-1192`、`workspace-persistence.ts:711` |
| 下次启动 | 旧记录里该文件仍是 `hadUnsavedChanges: false` → DR-01 分支不成立 → **自动重开成 CLEAN 标签，显示磁盘旧内容** | `workspace-restore.ts:540-547` |
| 提示 | 仍会写「已恢复 N/N 个文件标签」 | `workspace-restore.ts:376` |
| 若该文件不在旧记录里（缺口期间新开） | 连"曾被打开过"都不存在，彻底无提示 | 同上 |

### 5.3 严重度

P1：已验收的安全契约（S11-C `DR-01`）在**可达状态**下静默失效，且失效表现是主动误导（"已恢复"）。不构成 P0——没有产生新的不可恢复正文，也没有篡改磁盘文件。

---

## 6. "正文不可恢复"与"提示标记丢失"必须分开

| | 状态 | 缺口期间关页面后 | 归属 |
|---|---|---|---|
| A | 文档已保存到磁盘 | 磁盘内容 = 最后一次保存，不受影响 | 正常 |
| B | 文档当前 dirty | 仅存在内存 `state.tabs[x].dirty`，随页面销毁丢失 | 既有设计 |
| C | dirty 已持久化为标记 | **写不进去** | **本轮缺陷** |
| D | 修改内容可恢复 | **从来不成立**：buffer 未持久化 | 既有设计（已披露） |

三条必须同时成立且不得互相冒充：

- `beforeunload-guard.ts:7-9` 明写「本模块**不写任何草稿正文**」；
- `PersistedTab` 没有 buffer 字段（`:58-63`）；
- 恢复阶段的措辞是「未自动恢复（正文未持久化）」（`workspace-restore.ts:379-381`），不是「已恢复草稿」。

因此：**标记只是"提醒"，不是"恢复"**。修好标记通道能恢复的只有"下次启动会提醒你"，不会恢复任何正文。任何 UI 文案、ADR、测试命名都不得暗示后者（见 §11-7）。

---

## 7. 最小修复方案比较

| 方案 | 做法 | 判断 |
|---|---|---|
| **A 独立标记记录**（新键，只存 `(projectId, path)`） | `ws:workspace:v1:unsaved:<workspaceKey>`；每次自动保存无条件写；回读时用纯函数合并进快照 | **推荐**。不动 V1 格式、不动 G 项闸门、不碰 `serializeWorkspace`，体积 < 2 KB |
| B 在现有存储体系内建旁路记录 | 与 A 同构，差别只是复用 `STORAGE_PREFIX` 命名空间与 `StorageLike` 端口 | 与 A 合并实现（键挂在同前缀下，读写独立函数） |
| C1 就地修补旧记录里的 `hadUnsavedChanges` 位（同键重写） | 保留旧布局，只改标记 | **否决**：字节必变，直接违反 G 项"不得覆盖有效旧快照"；还会复活用户已关掉的标签 |
| C2 把标记塞进 `LAST_KEY` | 复用指针记录 | **否决**：`LAST_KEY` 带 `version` 语义，污染后 `readLastSnapshot()` 整体失效（`:515-527`） |
| C3 复用 `ws:draft-backup:`（sessionStorage） | 只写标记不写正文 | **否决**：sessionStorage 随窗口关闭清空，恰好错过"关浏览器再打开"这个目标场景 |
| C4 顺便持久化正文 | 真草稿恢复 | **超范围**：属 V2 / 独立任务，会重开"正文持久化"设计 |
| C5 放宽 `isLegacySnapshotWritable` | 退回只判形状 | **否决**：等于撤回已批准的产品决定 |

---

## 8. 推荐设计（供下一轮实现，本轮不落地）

### 8.1 分层（这是最容易做错的地方）

```text
A 序列化能力   serializeWorkspace()            不改
B 可恢复性     legacySnapshotGaps()            不改
C 布局写入许可 isLegacySnapshotWritable()      不改（G 项）
D 标记写入许可 gate.allowsWrite()              复用现有 WorkspaceWriteGate —— 恢复期/身份同步期一律不写
```

**标记通道只受 D 约束，不受 C 约束。** 这是唯一能同时满足"G 项不覆盖旧快照"与"DR-01 不失效"的切法。

### 8.2 新模块 `apps/shell/src/state/unsaved-marks.ts`（纯 TS）

```ts
export interface UnsavedMark { projectId: string | null; path: string }

// 计算：脏标签 + 结转提示（不含 pendingTabs，理由见 §11-3）
export function unsavedMarksOf(state, carried: readonly PersistedTab[]): UnsavedMark[]
// 写：try/catch 吞异常，QuotaExceededError 静默降级
export function writeUnsavedMarks(storage, key, marks): void
// 读：整份校验，任一字段非法即整份丢弃（fail-closed，与 validateSnapshot 同风格）
export function readUnsavedMarks(storage, key): UnsavedMark[]
// 合并：纯函数；只把缺失的 (projectId, path) 追加为 hadUnsavedChanges:true 的提示条目
export function mergeUnsavedMarks(snapshot, marks): PersistedWorkspaceV1
// 清理：条目来自"已确认处理"或"资源不存在"
export function clearUnsavedMarks(storage, key): void
```

约束：只写 `projectId` + `path`；复用 `isSafeRelativePath` / `isProjectId` / `MAX_TABS`；**不得**写入 buffer / docId / sessionId / viewInstanceId。

### 8.3 接线点（三处，均为一两行）

1. `createWorkspaceAutosave`（`workspace-persistence.ts:693`）新增可选 `marks?: () => void`，在 `write()` 中**门禁之后、`snapshot()` 之前**调用：

   ```ts
   const write = (): WriteOutcome => {
     if (options.gate && !options.gate.allowsWrite()) return 'held';   // D 层
     options.marks?.();                                                // 新增：不受 C 层约束
     const snapshot = options.snapshot();
     if (!snapshot) return 'skipped';
     return options.store.write(snapshot);
   };
   ```

   放在 `gate` 之后保证 §11-6；放在 `snapshot` 之前保证 C 层拦不住它。`flush()` 与 `pagehide` 共用 `write()`，因此离开页面时同步落盘。

2. 读侧：`workspace-restore` 在 `store.readLast()` 之后 `mergeUnsavedMarks(snapshot, readUnsavedMarks(storage, key))`，`restoreTabs` 的 DR-01 分支（`:542`）原样生效。

3. 身份：`identitySync.onDropRecord`（`DocumentActionsContext.tsx:955`）里随 `store.clear(key)` 一起 `clearUnsavedMarks(storage, key)`（见 §11-5）。

### 8.4 生命周期

- 变干净 → `unsavedMarksOf` 不再包含它 → 下一次标记写入即收缩（缺口期间也照样写）。
- 用户自己打开 → 沿用 `seen` 语义（`workspace-persistence.ts:270`），但必须**真正消费**（§11-4）。
- 工作区记录被丢弃 / 摘要变化 → 随键清理（§11-5）。
- 资源不存在 → 需显式探测后清理，不能依赖 `skipped.reason`（§11-2）。
- 门禁持有期（恢复中 / 身份同步中）→ 不写标记，与布局保持同一节奏（§11-6）。

---

## 9. T1–T10 测试设计（本轮只提方案）

| 编号 | 场景 | 断言要点 | 验证层次 |
|---|---|---|---|
| T1 | 缺口 + 文档变脏 → 自动保存 | V1 记录 SHA 不变；标记记录含该 `(projectId, path)`；`flush()` 仍 `'skipped'` | C（布局不变）+ D（标记写入） |
| T2 | 新会话 `restore()` | 该文件不发 `openDocument`；`skipped.reason === 'unsaved-changes'`；`draftsPending === 1`；notice 含"未自动恢复" | 读侧 |
| T3 | 保存成功后（缺口仍在） | `SAVE_RESULT` → `dirty === false` → 标记记录中该条目消失；V1 记录仍逐字节不变 | 清除 |
| T4 | 同格两份脏 | 标记记录两条，顺序稳定（按 `state.tabs` 顺序） | 多文档 |
| T5 | 只保存其中一份 | 另一份条目仍在；不得整表清空 | 隔离 |
| T6 | 全程守卫 | V1 记录 `sha256` 前后相同、`LAST_KEY` 不变、`store.write` 调用 0 次（缺口期） | G 不退化（**必须对所有变异保持绿**） |
| T7 | 正常布局（每格 1 标签） | `flush() === 'written'`、`isLegacySnapshotWritable === true`，与今天一致 | 不退化 |
| T8 | 标记指向已删除文件 / 已移除项目 | 恢复后条目被清理，再次启动不再提示 | 过期 |
| T9 | 标记记录被手工写坏（非 JSON / 非法 path） | 整份丢弃、不抛异常、其余恢复不受影响 | fail-closed |
| T10 | 工作区摘要变化 / 记录被清 | `clearUnsavedMarks` 同步执行，旧键不残留 | 生命周期 |

补充（来自 §11）：T11 无 V1 记录但存在标记的启动路径；T12 用户打开→保存→关闭标签后提示不得复活；T13 恢复期/身份同步期标记不写入（`'held'`）。

建议变异探针（各自咬一条）：M1 去掉标记写入 → T1 红；M2 把标记写入放到 `isLegacySnapshotWritable` 之后 → T1 红；M3 `mergeUnsavedMarks` 原样返回 → T2 红；M4 任何一次保存都清空整表 → T5 红；M5 不清过期条目 → T8 红；M6 标记写入绕过 `gate` → T13 红。

---

## 10. 已知限制（必须在实现轮次继续披露）

1. **正文仍不可恢复**：标记只是提醒，改完通道也不恢复任何字符。
2. **无 V1 记录时不进恢复流程**（`DocumentActionsContext.tsx:1126-1132`）：缺口期间从未有过有效记录时，标记虽写入却读不到（§11-1）。
3. **恢复期 / 身份同步期不写标记**：`gate` 拦下时 `flush()` 返回 `'held'`，这段窗口内关页面仍会丢标记（窗口很短，且与今天行为一致）。
4. **多标签页同源竞争**：两个窗口同时开着同一工作区时，标记记录与 V1 记录一样是"最后写入者胜"（既有语义，未新增保护）。
5. **`MAX_TABS = 24`**：标记同样受上限约束，超出部分不记录。
6. **Demo 模式**：`serializeWorkspace` 对 `mode !== 'live'` 直接返回 `null`（`:210`），标记通道同样不适用于 demo。

---

## 11. GPT 独立复审七项发现的逐条核对

### 11-1 无 V1 快照时，启动门禁不触发恢复

**现象**：`DocumentActionsContext.tsx:1126-1132`

```ts
useEffect(() => {
  ...
  if (!store.readLast()) return;      // 没有记录 → 连 Host 都不探测
  void restorer.restore();
}, [restorer, store]);
```

`readLastSnapshot()`（`workspace-persistence.ts:515-527`）依赖 `LAST_KEY`；没有记录就返回 `null`。因此"缺口期间从未写出过任何有效 V1 记录"这一情形下，标记记录即使存在也无人读取。

**为什么难**：标记按 `workspaceKey` 分键，而 `workspaceKey` 只能由 Host 计算；`StorageLike`（`:84-88`）只有 `getItem/setItem/removeItem`，**没有 `key()`**，无法枚举。所以启动时根本无法知道该去读哪个键。

**需要进一步设计/验证**：

- 方案 X1：额外写一个"最近标记键"指针（或复用 `LAST_KEY` 结构加字段）——须评估对 `readLastSnapshot()` 与既有版本语义的影响，属"动 V1 元数据"，需谨慎。
- 方案 X2：接受限制并在 UI 上如实说明"尚未保存过布局时无法提示"，只做文档披露。
- 方案 X3：把"是否有标记"作为启动探测 Host 的附加条件——需要先知道键，形成循环，除非用 X1。
- **必须新增验证**：T11 覆盖"无记录 + 有标记"的启动路径，并断言不会把界面切进错误的 live 状态。

### 11-2 `restoreTabs` 先处理 `unsaved-changes`，再查项目与文件 → 直接合并会让过期标记无法清理

**现象**：`workspace-restore.ts:540-547` 的 DR-01 分支位于 `project` 查找（`:549-564`）与 `resolveRestorableNode`（`:566-571`）之前。带有标记的标签**永远**先被归入 `unsaved-changes`，永远不会得到 `file-missing` / `project-missing`。

**后果**：任何"按 `skipped.reason` 清理标记"的实现都不会生效——过期标记会永久残留，每次启动都提示"1 个标签有未保存内容"。

**为什么不能简单调换顺序**：调换会改变 DR-01 现有语义（脏文件被删除时，报告从"有未保存内容"变成"文件已不存在"），影响套件 33/35 的既有断言，属于契约变更。

**需要进一步设计/验证**：

- 方案 Y1：清理走**独立探测**，不依赖 `skipped.reason`：标记条目在恢复结算后单独核验"项目是否 READY + 路径是否可解析"，不可解析则删除。
- 方案 Y2：在 DR-01 分支内部先做一次轻量存在性判定，仅用于决定**是否清理标记**，不改变 `skipped.reason` 与 notice 文案。
- **必须新增验证**：T8 分别覆盖"文件已删除"与"项目已移除"两种过期来源，并断言既有 DR-01/DR-02 断言不变。

### 11-3 新标记计算必须考虑当前 dirty 标签、`restorer.unsavedHints()` 与 `pendingTabs()`

**现象**：标记若只从 `state.tabs` 计算，会立刻抹掉"上一轮记录里有、本次没重开"的提示。这正是 DR-03 要防的"静默抹掉"（`workspace-persistence.ts:262-278` 的 `carryOver` 就是为此存在，Provider 在 `DocumentActionsContext.tsx:1113` 装配它）。

**三者语义不同，不能一视同仁**：

| 来源 | 含义 | 是否进标记集 |
|---|---|---|
| `state.tabs` 中 `hasUnconfirmedEdits` 为真 | **当前确实有未保存内容** | 是 |
| `restorer.unsavedHints()` | 上一轮记录里"曾经脏、本次未重开"的条目（DR-02 要求继续保留） | 是 |
| `restorer.pendingTabs()` | 恢复被中断时**尚未处理**的标签（AS-05），它们未必脏，只是没走完流程 | **否**（进 V1 的 `carryOver` 即可，混进标记集会产生假的"未保存"提示） |

**需要进一步设计/验证**：

- 明确签名 `unsavedMarksOf(state, hints)`，由调用方显式传入 `restorer.unsavedHints()`，**不得**在模块内部去读 restorer（保持纯函数可测）。
- 按 `tabKeyOf` 去重（hints 与 tabs 可能重叠）。
- **必须新增验证**：T4/T5 之外补一条"hints 存在 + 当前标签干净 → 标记集仍含该条目"，以及"pendingTabs 存在但都不脏 → 标记集为空，V1 的 carryOver 仍保留它们"。

### 11-4 用户手动打开并处理提示后，即使再关闭标签，旧提示也不能重新出现

**现象（本轮实测确认，属既有缺陷）**：`workspace-restore.ts` 中 `hints` 只有两处赋值——`:751`（接管时清空）与 `:800`（恢复结果）；**没有任何消费/移除接口**（全仓无 `consumeHint` / `dropHint` / `forget`）。

`carryOver` 的去重（`workspace-persistence.ts:270`）只在"该路径**当前正开着**"时生效。于是：

1. 启动 → `a.md` 有提示，未重开；
2. 用户自己打开 `a.md` → 写入时 `seen` 命中 → 提示未被写进记录（看似已处理）；
3. 用户再**关闭**该标签 → 下一次写入时 `state.tabs` 里没有它，但 `hints` 里仍在 → 提示**重新出现**。

这是 DR-03 设计里的一处缺口，标记通道如果照抄同一套"抑制而非消费"，会把缺陷放大成持久化的复活。

**需要进一步设计/验证**：

- 增加显式消费：文档被成功打开且**进入 `CLEAN`**（或用户执行了保存）时，调用 `restorer.consumeHint(projectId, path)` 并同步删除标记条目。要区分"打开失败"与"打开成功但仍脏"两种情况。
- 消费时机：在 `SAVE_RESULT` 收敛为 clean、或 `open` 成功且 `dirty === false` 时；只在 `open` 成功时消费会让"打开后没保存就关闭"再次丢失提醒。
- **必须新增验证**：T12 覆盖"提示 → 打开 → 保存 → 关闭 → 刷新"，断言不再提示；另加一条反向用例"打开但未保存就关闭 → 提示仍在"。

### 11-5 工作区身份改变时必须正确清理旧 `workspaceKey` 的标记

**现象**：`DocumentActionsContext.tsx:955` 的 `onDropRecord` 只调用 `store.clear(workspaceKey)`，而 `createWorkspaceStore().clear()`（`workspace-persistence.ts:566-573`）**只删除 `record:` 键**，不删 `LAST_KEY`，也不会删未来的标记键。移除项目导致摘要变化后，旧键下的标记会永久残留。

**需要进一步设计/验证**：

- 清理：`clear(workspaceKey)` 与 `clearUnsavedMarks(workspaceKey)` 必须成对（建议收进同一个组合函数，避免下一次漏掉）。
- **迁移 vs 丢弃**：移除项目时，用户手上的脏缓冲**还在内存里**（`localRemovalBlockers` 只拦有未保存内容的项目，见 `:999`）。旧键的标记描述的是"这些文件曾经脏"，与新键指向同一批文件。丢弃会让提示消失，迁移则要面对"哪些条目属于新工作区"的判定。**这一条需要产品/架构裁定**，不宜在实现里顺手决定。
- 身份同步窗口内（`holdIdentity()` 之后、`releaseIdentity()` 之前）不得写入任何标记（见 §11-6）。
- **必须新增验证**：T10 覆盖"移除项目 → 旧键无残留"，若决定迁移则另加"新键包含应保留的条目"。

### 11-6 新标记通道不能绕过 `WorkspaceWriteGate` 的恢复与身份保护

**现象**：`gate` 是两个独立轴的合取（`workspace-write-gate.ts:25-29`、`:37-66`、`:131`）：恢复三态（`held` / `sealed` / `open`）与身份同步（`identityPending`）。`allowsWrite()` 要求两者都放行。

若把标记写入实现成"无论如何都写"，会踩两个坑：

1. **恢复期**：`restoreTabs` 还没跑完，`state.tabs` 是残缺的 → 写下去等于用半个状态覆盖标记，把尚未重建的脏标签抹掉（正是 AS-03/IX-03 要防的"接管即污染"）；
2. **身份同步期**：状态已属于新项目集合、摘要还是旧的 → 标记会写在**旧键**下，等于认错工作区。

**正确的层次**：标记写入放在 `write()` 里 `gate` 判定**之后**、`snapshot()` **之前**（§8.3）。这样恢复期与身份同步期一律 `'held'`，与布局保持同一节奏；缺口期 `gate` 放行、`snapshot` 为 `null`，标记照写。

**需要进一步设计/验证**：

- `schedule()` 在 `gate` 拦下时直接返回（`:719`），意味着恢复期连"排队写标记"都不做——这是可接受的（窗口短），但必须写进文档，并有 T13 断言"恢复期存储零写入"。
- **必须新增验证**：T13 覆盖 `held` 与 `identityPending` 两种拒绝来源下标记记录不变。

### 11-7 标记不能被误认为草稿正文恢复能力

**现象**：`PersistedTab` 只有布尔位（`:62`），恢复措辞已经写明「正文未持久化」（`workspace-restore.ts:379-381`）。但一旦出现"独立的未保存记录"，很容易被读成"草稿被存下来了"。

**必须坚持的三条**：

1. 标记记录**只含** `projectId` + `path`，不含 buffer / 内容 / 长度 / 摘要；
2. 任何 notice、tooltip、ADR、测试名不得使用"恢复草稿""草稿已保存"这类措辞，只能写"记住这个文件上次有未保存修改"；
3. 文档里要把"提醒能力"和"恢复能力"分成两行写清楚（本文档 §6 即为此）。

**需要进一步设计/验证**：

- 静态断言：序列化后的标记记录**不得**出现 `buffer` / `content` / `text` / `body` 字段（与 H14 对 `viewInstance` 的做法同构，见套件 124 `:941-945`）；
- 文案断言：报告与 UI 文案中不得出现"草稿已恢复"（既有套件 33 `PC-17`（`:714`）已有同类断言，可复用其风格）。

---

## 12. 行号索引（供下一轮实现直接定位）

| 主题 | 文件 | 行 |
|---|---|---|
| `PersistedTab` 与标记字段 | `apps/shell/src/state/workspace-persistence.ts` | 51-63（字段 :62） |
| 标记身份键 `tabKeyOf` | 同上 | 194-196 |
| `serializeWorkspace` 形状守卫 | 同上 | 204-233 |
| 标记写入点 | 同上 | 250 |
| `carryOver` 结转与去重 | 同上 | 261-278（去重 :270） |
| `hasUnconfirmedEdits` | 同上 | 339-350 |
| 快照校验（含标记） | 同上 | 389-401（:393） |
| `storageKeyFor` / `LAST_KEY` / `MAX_TABS` | 同上 | 483-485 / 32 / 35 |
| `readLastSnapshot` | 同上 | 515-527 |
| `createWorkspaceStore`（含 `clear`） | 同上 | 537-575（clear :566-573） |
| `isLegacySnapshotWritable` | 同上 | 644-647 |
| `serializeWorkspaceForWrite` | 同上 | 659-665 |
| `createWorkspaceAutosave().write()` | 同上 | 707-713（skipped :711） |
| `schedule` 门禁短路 | 同上 | 716-725（:719） |
| `legacySnapshotGaps` / 两层判据 | `apps/shell/src/state/layout-operations.ts` | 420 / 363 / 403 |
| DR-01 判定 | `apps/shell/src/state/workspace-restore.ts` | 540-547 |
| 项目/文件校验（在 DR-01 之后） | 同上 | 549-571 |
| 报告措辞 | 同上 | 376-383（:379-381） |
| `hints` / `pending` 生命周期 | 同上 | 391、751、800、882-887 |
| 启动门禁 | `apps/shell/src/state/DocumentActionsContext.tsx` | 1126-1132 |
| autosave 装配（含 carryOver） | 同上 | 1099-1117（:1113） |
| 状态变化触发写入 | 同上 | 1176-1179 |
| `pagehide` / `beforeunload` | 同上 | 1182-1192 |
| `onDropRecord` → `store.clear` | 同上 | 955 |
| 写入门禁两轴 | `apps/shell/src/state/workspace-write-gate.ts` | 25-29、37-66、131 |
| 离开页提醒 | `apps/shell/src/state/beforeunload-guard.ts` | 7-9、30-34、42-56 |
| 夹具与生产同构 | `tests/helpers/s11c-harness.ts` | 421-432 |
| 夹具旁路（仅播种用） | 同上 | 554-560 |

---

## 13. 复现方式（本轮脚本未入库）

本轮用一个**不改仓库**的临时脚本取得 §4.2 的输出：导入真实 `workspace-reducer` / `workspace-persistence` / `layout-operations`，用计数型 `MemoryStorage` 记录 `setItem/removeItem` 次数，构造"同格两个标签且 `a.md` 脏"的状态，分别调用 `serializeWorkspace`、`serializeWorkspaceForWrite` 与 `createWorkspaceAutosave().flush()`。

要点（下一轮可直接照做）：

1. 先写入一份"单窗格、只有 `a.md`、`hadUnsavedChanges:false`"的旧记录，并写 `LAST_KEY`；
2. 用 `OPEN_VIEW_INSTANCE` 连开两个文档，其中一份 `dirty: true`；
3. 断言 `legacySnapshotGaps(state).membership === true` 且 `isLegacySnapshotWritable(state) === false`；
4. `autosave.flush()` 两次，断言均为 `'skipped'`、`setItem` 增量为 0、记录字符串与 SHA-256 不变；
5. 同一个 `state` 调 `serializeWorkspace`，断言 `tabs` 中脏文档的 `hadUnsavedChanges === true`——这一条是"能力还在、通道没了"的关键对照。

运行环境：Node `--experimental-strip-types`，临时目录存放，不写仓库（`git status` 全程为空）。
