# UI-F03-B4-R4-01-DR01 独立未保存标记通道 · 最终架构设计

- 基线提交：`b216916ee9f2cef86d8f0a36f1ed1162cf7828ec`（父 `b40429f`）
- 基线分支：`wip/ui-f03-b4-04-01-dr01-investigation`
- 设计分支：`wip/ui-f03-b4-04-01-dr01-mark-design`
- 性质：**只读调查 + 设计归档**。不实现 `unsaved-marks.ts`、不改生产代码/测试/`docs/36`、不改 G 项严格方案 A、不创建 UI。
- 上游依据：`docs/evidence/ui-f03-b4-r4-01-dr01/investigation.md`（同目录）与 GPT 独立复审的七项发现。

---

## 0. 决策速查

| 编号 | 问题 | 结论 | 章节 |
|---|---|---|---|
| **D01** | 没有 V1 快照时如何启动 | 独立指针键 `ws:workspace:v1:unsaved:last`，**不动 `LAST_KEY`**；有指针才**只读探测** Host 并比对 `workspaceKey`，匹配才提示，**不切模式、不恢复布局** | §5 |
| **D02** | 过期标记清理 | 引入三态 `present / absent / unknown`；**只在 `absent` 删除**，`unknown` 一律保留；清理发生在恢复结算之后、用独立探测，**不改** `skipped.reason` 与 notice | §10 |
| **D03** | 标记来源与去重 | `state.tabs` 中真正脏的 Live 标签 ∪ `restorer.unsavedHints()`；**不含 `pendingTabs()`**；按 `(projectId, path)` 去重、顺序稳定、封顶 `MAX_TABS` | §7.1 |
| **D04** | 提示消费 | 只在"打开成功且结果 CLEAN"或"保存 `COMMITTED` 且 dirty=false"时消费；失败/未知/仍脏一律不消费；点击本身不消费 | §8 |
| **D05** | 身份变化与迁移 | **迁移而非清空**：新键 = 仍然存在的 `projectId` 的条目；被移除项目的条目丢弃（其脏缓冲本来就会被移除动作挡住）；迁移挂在 `state.workspaceKey` 的边沿（而非某个 `dispatch` 调用点，否则会漏掉首连），`hints` 用**替换**而非并集 | §9 |
| **D06** | 标记写入门禁 | 受 `WorkspaceWriteGate` 双轴约束，**不受** `isLegacySnapshotWritable` 约束；位置在 `autosave.write()` 的 gate 判定之后、`snapshot()` 之前；`mode !== 'live'` / key 非法时**一律不写**（因此 Demo 与待同步期不会清空已有标记） | §6 |
| **D07** | 存储契约 | 独立键 + 独立版本号（`MARKS_VERSION = 1`）+ 只存 `(projectId, path)` 白名单 + 整份 fail-closed + 静默降级；不改 V1 结构、不覆盖旧快照 | §4 |

三条贯穿全局的不变量：

1. **标记不是草稿**。通道里没有正文、没有 `docId`/`sessionId`/`viewInstanceId`，任何 UI 文案不得暗示可恢复内容。
2. **布局许可与标记许可是两条独立的闸**。`isLegacySnapshotWritable()` 只决定"V1 记录能不能被覆盖"；标记走 `gate.allowsWrite()`。
3. **只有能确认的身份才写**。`workspaceKey` 为空或形状非法时，写标记一律 no-op，绝不写 `unsaved:null` 这类假键。

---

## 1. 问题背景

`b40429f`（G-STRICT-GUARD）按产品负责人批准的严格方案 A 收紧了 V1 布局快照的写入：组内标签成员关系或顺序无法由 V1 表达时，`isLegacySnapshotWritable()` 返回 `false`，整份记录停止写入。

`hadUnsavedChanges`（DR-01 的"曾经有未确认内容"标记）没有独立存储，它是 V1 记录里每个标签的布尔字段。于是它被同一道闸门一起关掉：

- 缺口期间编辑文档 → 记住的是内存；`flush()` 返回 `'skipped'`，`store.write` 一次都不调用；
- 关页面 → 旧记录里该文件仍是 `hadUnsavedChanges: false`；
- 下次启动 → 系统按"干净文件"自动重开，显示磁盘旧内容，并报告「已恢复 N/N 个文件标签」。

实测数据见调查报告 §4.2（记录 SHA 前后同为 `c0490e72…a2a2ae`，而 `serializeWorkspace` 仍产出 `hadUnsavedChanges: [true,false]`）。**能力还在，通道没了。**

本轮要设计的就是这条通道，同时不碰 G 项、不碰正文持久化（那属于 V2）。

---

## 2. 现有架构与调用链

### 2.1 三层职责（必须继续分开）

| 层 | 问题 | 实现 | 位置 |
|---|---|---|---|
| A 序列化能力 | 能不能产出一份合法 V1？ | `serializeWorkspace()` | `workspace-persistence.ts:204-336` |
| B 可恢复性 | 能不能完整恢复当前布局？ | `legacySnapshotGaps()` | `layout-operations.ts:420` |
| C 布局写入许可 | 允许覆盖旧快照吗？ | `isLegacySnapshotWritable()` | `workspace-persistence.ts:644-647` |

标记通道会引入第四层 **D 标记写入许可**，与 C 平级、互不依赖：

| 层 | 问题 | 实现 |
|---|---|---|
| D 标记写入许可 | 此刻能不能写未保存标记？ | `gate.allowsWrite()` + `mode === 'live'` + `isWorkspaceKey(state.workspaceKey)` |

### 2.2 标记的读写清除链（现状）

**写**

```
hasUnconfirmedEdits(tab)            workspace-persistence.ts:339-350
  → PersistedTab.hadUnsavedChanges  :250
  → carryOver 结转（去重 :270）      :261-278
  → serializeWorkspace（形状守卫）   :232-233
  → serializeWorkspaceForWrite       :659-665
  → autosave.write：gate → snapshot → store.write
                                    :707-713（null → 'skipped' :711）
```

**读**

```
store.readLast()                    :515-527（依赖 LAST_KEY :32）
  → boot 门禁 if (!store.readLast()) return;   DocumentActionsContext.tsx:1126-1132
  → restoreTabs: if (tab.hadUnsavedChanges) → skipped/unsaved-changes
                                    workspace-restore.ts:540-547
  → buildNotice「未自动恢复（正文未持久化）」 :376-383
  → hints 落内存                     :391 / :800 / :882-887
```

**清除**

1. 文档变干净 → 下一次写入自然写 `false`；
2. 用户自己打开（`seen` 规则，`:270`）→ 不再结转；
3. 身份不在当前标签也不在结转列表 → 自然消失。

### 2.3 身份链

```
Host: workspaceKey = sha256(sorted('multi\0projectId\0canonicalRoot\0rootToken'))
                    project-runtime.ts:978-994（0 个项目 → undefined → null）
projectId = slugify(name) + 去重      :693-707
身份落地：identitySync.refresh / keyApplier.apply（workspace-identity-sync.ts:133-213 / :247-259）
门禁两轴：恢复三态（held/sealed/open）× identityPending   workspace-write-gate.ts:25-29 / :131
写入入口：SET_WORKSPACE_KEY 共三处
          - keyApplier.setKey            DocumentActionsContext.tsx:742
          - identitySync.onWorkspaceKey  :954
          - workspace-load 首连          workspace-load.ts:171-172
```

**推论**（D05 的基础）：`workspaceKey` 是项目集合与根身份的纯函数。移除/添加项目、根被替换都会换键；**同名同根重新添加会算回同一个键**（`projectId` 由 name 派生、`rootToken` 持久在配置里）。所以"旧工作区重新启用"是真实场景，标记必须**迁移**而不是就地丢弃。

### 2.4 打开与保存链（D04 的基础）

```
actions.openNode                     DocumentActionsContext.tsx:1830-1842
  → noteInteraction / gate.adopt
  → opener.openNode(node, projectId, options)   open-document.ts:796
      OpenNodeResult = { ok:true, docId, reopened, dirty } | { ok:false, docId, errorCode }
      open-document.ts:204-206
保存：dispatch SAVE_RESULT            DocumentActionsContext.tsx:2055-2067
      异常兜底 → status 'UNKNOWN' / documentState 'OUTCOME_UNKNOWN' / dirty:true   :2068-2080
      SaveUiStatus = 'COMMITTED' | 'CONFLICT' | 'FAILED' | 'UNKNOWN' | 'DEMO' | null
关闭：脏 Live 视图被 Host 拒绝（ERR_DRAFT_UNSAVED），不会产生"关闭即丢失"的消费路径
```

### 2.5 现有缺陷清单（本轮设计必须消除）

| # | 缺陷 | 证据 |
|---|---|---|
| 1 | 标记与布局共用一个闸门 | `isLegacySnapshotWritable` 是整条记录的门 |
| 2 | 无 V1 记录时根本不进恢复 | `DocumentActionsContext.tsx:1126-1132` |
| 3 | `hints` 只增不减 | 仅 `:751` / `:800` 两处赋值，全仓无消费接口 |
| 4 | 过期标记无法按 `reason` 清理 | `workspace-restore.ts:540-547` 早于 `:549-571` |
| 5 | 身份变化时旧键无人清理 | `onDropRecord` 只清 V1 记录（`:955` → `workspace-persistence.ts:566-573`） |

---

## 3. 最终推荐架构

### 3.1 组件与不变量

```
┌──────────────────────────── Shell（编排） ────────────────────────────┐
│ DocumentActionsContext                                                │
│  ├─ autosave.write():  gate? ──> marks?() ──> snapshot() ──> store    │
│  ├─ bootRestore():     record? ─> restore | pointer? ─> 只读探测 ─> 提示 │
│  ├─ setKey(next):      迁移标记（同步段）+ dispatch SET_WORKSPACE_KEY  │
│  └─ openNode / SAVE_RESULT: 消费点（CLEAN 收敛时）                     │
└───────────────┬───────────────────────────────┬──────────────────────┘
                │                               │
        ┌───────▼────────┐              ┌───────▼─────────┐
        │ restorer       │              │ unsaved-marks   │
        │ hints/pending  │◀── merge ────│ （纯 TS，无 IO 之外  │
        │ consumeHint    │              │  的 storage 端口）│
        └───────┬────────┘              └───────┬─────────┘
                │                               │
        ┌───────▼────────┐              ┌───────▼─────────┐
        │ V1 record      │              │ marks record    │
        │ ws:...:record: │              │ ws:...:unsaved: │
        └────────────────┘              └─────────────────┘
```

不变量：

1. **V1 记录形状不变**，`serializeWorkspace` 一行不改；G 项严格方案 A 一字不动。
2. **标记记录只存身份**：`(projectId, path)`，无正文、无运行期 id。
3. **标记写入不经过 `isLegacySnapshotWritable`**，但**必须经过** `gate.allowsWrite()`。
4. **恢复流程的语义不变**：`skipped.reason`、notice 文案、`draftsPending` 计数全部保持；标记只是"更早地把 `hadUnsavedChanges` 还给了恢复流程"。
5. **消费是显式动作**，发生在 CLEAN 收敛点，不发生在"用户点了打开"这一刻。

### 3.2 数据生命周期（总览）

```mermaid
flowchart TD
  A["用户编辑（dirty=true）"] --> B{"autosave.write()<br/>gate.allowsWrite()?"}
  B -- 否（恢复期/身份同步期） --> B1["'held'：什么都不写"]
  B -- 是 --> C["写标记记录<br/>mode==='live' 且 key 有效"]
  C --> D["布局 snapshot"]
  D -- null（缺口） --> D1["'skipped'：V1 记录逐字节不变"]
  D -- 非 null --> D2["'written'：V1 记录更新"]

  E["关页面 / 崩溃"] --> F["重启"]
  F --> G{"store.readLast() 有记录?"}
  G -- 是 --> H["restore()：合并标记后按 DR-01 跳过脏标签"]
  G -- 否 --> I{"unsaved:last 指针存在?"}
  I -- 否 --> I1["保持 Demo，不探测 Host"]
  I -- 是 --> J{"只读探测的 workspaceKey 匹配?"}
  J -- 否 --> J1["不提示、不删除、不切模式"]
  J -- 是 --> K["NOTICE：N 个文件曾有未保存修改<br/>（正文未持久化，不会恢复内容）"]

  H --> L{"用户打开该文件?"}
  K --> L
  L -->|成功且 CLEAN| M["consumeHint + 删除标记"]
  L -->|失败 / 仍脏| N["保留提示"]
  M --> O["下一次写入：V1 与标记都不再包含它"]

  P["workspaceKey 变化"] --> Q["迁移：按 projectId 是否仍存在过滤"]
  Q --> R["写新键 + 删旧键 + replaceHints"]
```

---

## 4. 数据结构（D07）

### 4.1 键与版本

```ts
// apps/shell/src/state/unsaved-marks.ts（本轮不实现，仅定义契约）
export const MARKS_PREFIX = 'ws:workspace:v1:unsaved:';        // 与 STORAGE_PREFIX 同族不同命名空间
export const MARKS_LAST_KEY = `${MARKS_PREFIX}last`;           // 独立指针，NOT LAST_KEY
export const MARKS_VERSION = 1;                                // 独立版本号，不与 PERSIST_VERSION(5) 绑定
export const MAX_MARKS = 24;                                   // 与 MAX_TABS 对齐
export const MAX_MARKS_BYTES = 8 * 1024;
export function unsavedMarkKey(workspaceKey: string): string {
  return `${MARKS_PREFIX}${workspaceKey}`;
}
```

为什么版本独立：V1 快照的 `version` 是恢复协议的版本（当前 5）。把标记绑到同一个数字上，任何一次 V1 升级都会连带失效整批标记，而标记的数据形状与恢复协议无关。

### 4.2 记录形状

```jsonc
{
  "version": 1,
  "workspaceKey": "a1b2…（isWorkspaceKey 通过）",
  "savedAt": "2026-12-01T09:00:00.000Z",
  "marks": [
    { "projectId": "project-a", "path": "docs/a.md" },
    { "projectId": null,        "path": "legacy.md" }
  ]
}
```

指针：

```jsonc
// ws:workspace:v1:unsaved:last
{ "version": 1, "workspaceKey": "a1b2…", "savedAt": "…" }
```

### 4.3 校验规则（读路径唯一入口，fail-closed）

| 检查 | 失败处理 |
|---|---|
| JSON 可解析、是对象 | 整份视为空 |
| `version === 1` | 整份视为空 |
| `workspaceKey` 通过 `isWorkspaceKey` 且**等于请求的键** | 整份视为空（防止键被搬移后错配） |
| `savedAt` 是合法 ISO | 整份视为空 |
| `marks` 是数组且长度 ≤ `MAX_MARKS` | 整份视为空 |
| 每条：`projectId` 为 `null` 或合法 `isProjectId`；`path` 通过 `isSafeRelativePath` | 整份视为空 |
| 序列化后长度 ≤ `MAX_MARKS_BYTES` | 写时返回 no-op（不写半份） |

**整份丢弃，不做逐条修补**：一条坏条目意味着这份记录来路不明，逐条修补会把"被篡改"当成"部分有效"。

### 4.4 明确禁止出现的字段

`buffer`、`content`、`text`、`body`、`docId`、`sessionId`、`viewInstanceId`、`viewId`、`hostViewId`、`baseVersion`、`revision`。

设计上给出静态断言（对标套件 124 对 `viewInstance` 的做法，`:941-945`）：序列化结果 `JSON.stringify(record).includes('buffer') === false` 等。

### 4.5 D07 要求核对

| 要求 | 落实 |
|---|---|
| 独立键名 | `unsavedMarkKey()` + `MARKS_LAST_KEY` |
| 独立版本号 | `MARKS_VERSION = 1` |
| workspaceKey 身份校验 | §4.3 第 3 行（必须等于请求键） |
| projectId / path 白名单 | §4.3 第 6 行 |
| 整份 fail-closed | §4.3 全部行 + §4.4 |
| 超配额 / Storage 不可用静默降级 | §11.2 |
| 不含 buffer 等字段 | §4.4 |
| 不改 V1 结构 | V1 白名单 8 字段不变（`workspace-persistence.ts:306-335`） |
| 不覆盖有效旧快照 | 标记写在自己键上；V1 写入仍受 `isLegacySnapshotWritable` |

---

## 5. 启动时序（D01）

### 5.1 三个候选

| 方案 | 做法 | 判断 |
|---|---|---|
| **A 独立指针** | 新键 `unsaved:last` 记录"最近写过标记的 workspaceKey" | **推荐** |
| B 复用 `LAST_KEY` | 在 `LAST_KEY` 里加字段，或让 `readLastSnapshot` 回退读标记 | 否决：`LAST_KEY` 是 V1 契约的一部分（`readLastSnapshot` 严格校验 `version`，`workspace-persistence.ts:515-527`）。加字段等于让"没有记录"变得有歧义；改 `version` 语义更是直接破坏 V1 |
| C 接受限制 | 无 V1 记录就不提示 | 不推荐：缺口期间最坏情况正是"从未写出过记录"，这恰好是最需要提示的场景 |

### 5.2 启动时序（方案 A）

```mermaid
sequenceDiagram
  participant B as boot effect
  participant S as WorkspaceStore
  participant M as marks store
  participant R as restorer
  participant H as Host
  participant U as UI

  B->>S: readLast()
  alt 有 V1 记录
    B->>R: restore()
    R->>S: readLast() / readSnapshot
    R->>M: readUnsavedMarks(key)
    R->>R: mergeUnsavedMarks（只追加 hadUnsavedChanges:true）
    R->>U: NOTICE（沿用既有文案）
  else 无 V1 记录
    B->>M: readPointer()
    alt 无指针
      B->>U: 保持 Demo（不探测 Host）
    else 有指针
      B->>H: workspaceIdentity()（只读，一次）
      alt 探测失败 或 workspaceKey 不匹配
        B->>U: 什么都不做（不提示、不删标记、不切模式）
      else 匹配
        B->>M: readUnsavedMarks(key)
        B->>U: NOTICE「N 个文件曾有未保存修改（正文未持久化）」
        B->>R: adoptMarkHints(key, marks)
      end
    end
  end
```

伪代码：

```ts
// DocumentActionsContext：替换现有 boot effect
useEffect(() => {
  if (bootStarted.current) return;
  bootStarted.current = true;
  if (store.readLast()) { void restorer.restore(); return; }

  const ptr = readMarksPointer();
  if (!ptr || !isWorkspaceKey(ptr.workspaceKey)) return;         // 不探测 Host
  void (async () => {
    const identity = await liveClient.workspaceIdentity().catch(() => null);
    if (identity?.workspaceKey !== ptr.workspaceKey) return;     // 不匹配：不提示也不删
    const marks = readUnsavedMarks(ptr.workspaceKey);
    if (marks.length === 0) { clearMarksPointer(); return; }
    dispatch({ type: 'NOTICE', message:
      `上次有 ${marks.length} 个文件存在未保存修改；正文未持久化，无法恢复（仅保留提醒）` });
    restorer.adoptMarkHints(ptr.workspaceKey, marks);
  })();
}, [restorer, store, liveClient, dispatch]);
```

### 5.3 顺序约束（容易做错的地方）

1. **不切模式**：这条路径绝不 `SET_MODE`、不 `loadWorkspace`、不 `applyUi`、不 `HYDRATE`。通知是唯一副作用。
2. **不删标记**：即使身份不匹配也不删——用户可能只是 Host 没起，或先后用过两个工作区。删除会永久丢失"曾经未保存"这一事实。
3. **只探测一次**：`workspaceIdentity()` 是只读健康检查（`client-api.ts:562-566` 的 `WorkspaceIdentity`），不建立任何会话。
4. **不打开文件**：`adoptMarkHints` 只把条目放进 `restorer.hints`，供后续连接时继承；它不调用 `openInBackground`。
5. **与 StrictMode 共存**：沿用 `bootStarted` ref（`:1126-1127`）。

### 5.4 D01 要求核对

| 要求 | 落实 |
|---|---|
| 不破坏 `LAST_KEY` 契约 | 一个字节都不写 `LAST_KEY`；指针独立（§4.1） |
| 不让 Demo 无条件连 Host | 仅"指针存在"时才探测一次（§5.2） |
| 处理"标记存在但无 V1 记录" | 分支 2 专为此设（§5.2） |
| 验证 Host 身份匹配 | `identity.workspaceKey === ptr.workspaceKey`（§5.2） |
| 不把标记恢复当布局恢复 | §5.3 第 1 条 |

---

## 6. 写入时序（D06）

### 6.1 唯一插入点

```ts
// workspace-persistence.ts:707-713（改后）
const write = (): WriteOutcome => {
  if (options.gate && !options.gate.allowsWrite()) return 'held';   // ← D 层：先判门禁
  options.marks?.();                                                // ← 新增：标记（不受 C 层约束）
  const snapshot = options.snapshot();
  if (!snapshot) return 'skipped';
  return options.store.write(snapshot);
};
```

`AutosaveOptions` 新增：

```ts
/** 未保存标记的写入回调。**不**返回 WriteOutcome：它的失败一律静默，不影响布局写入结果。 */
marks?: () => void;
```

Provider 装配：

```ts
createWorkspaceAutosave({
  store, gate,
  marks: () => writeMarksIfAllowed(stateRef.current, restorer.unsavedHints()),
  snapshot: () => serializeWorkspaceForWrite(stateRef.current, { … }),
});
```

### 6.2 `writeMarksIfAllowed` 的判定顺序（八项全在这里）

```ts
export function writeMarksIfAllowed(
  state: WorkspaceState,
  hints: readonly PersistedTab[],
): void {
  if (state.mode !== 'live') return;                       // ① Demo 不清 Live 标记
  if (!isWorkspaceKey(state.workspaceKey)) return;         // ② key 为 null/非法 → 不写（不写假键）
  if (state.workspaceMode !== 'multi' && state.workspaceMode !== 'legacy') return; // ③
  const marks = unsavedMarksOf(state, hints);              // ④ 来源与去重见 §7.1
  writeUnsavedMarks(state.workspaceKey, marks);            // ⑤ 内部 try/catch
}
```

| 要求 | 落实位置 |
|---|---|
| 受 `WorkspaceWriteGate` 双轴约束 | `write()` 第一行 `gate.allowsWrite()`（覆盖恢复三态 + identityPending） |
| 不受布局写入许可约束 | `marks?.()` 在 `snapshot()` **之前**，`isLegacySnapshotWritable` 不参与 |
| gate 之后、snapshot 之前 | 同上 |
| 缺口期间仍能写 | snapshot 为 null 只影响返回值，标记已经写完 |
| 恢复期/身份同步期禁止 | gate 返回 `'held'` 时整段不进（`schedule()` 也直接不排定时器，`:719`） |
| 检查 `mode === 'live'` | ①②③ |
| 检查 key 有效 | ②（`isWorkspaceKey`） |
| Demo / 无身份不得清空 Live 标记 | ①②提前 return，**不做"写空集合"**——这是最容易写成 bug 的地方 |

### 6.3 为什么"snapshot 返回 null ≠ 标记可写"

`snapshot()` 返回 null 有四种原因：无 workspaceKey、`mode !== 'live'`、形状缺口（`planLegacySlots` 为 null）、**成员关系缺口**。只有最后一种应当"布局不写、标记照写"；前三种连标记都不能写。把标记挂在 `snapshot` 之后，就会在 Demo/待同步时写出空集合 → **把已有 Live 标记清空**。所以标记必须在 `snapshot` 之前、自带独立判定。

### 6.4 写入结果语义

- 标记写入**不改变** `flush()` 的返回值：布局 `'skipped'` 仍然是 `'skipped'`，不得因为标记写成功而报告"已保存"。
- 标记写入失败**不冒泡**：`try/catch` 吞掉，返回 void。

---

## 7. 读取与合并时序

### 7.1 标记集合的来源与去重（D03）

```ts
export function unsavedMarksOf(
  state: WorkspaceState,
  hints: readonly PersistedTab[],
): UnsavedMark[] {
  const out: UnsavedMark[] = [];
  const seen = new Set<string>();
  const push = (projectId: string | null, path: string): void => {
    if (out.length >= MAX_MARKS) return;
    if (!isSafeRelativePath(path)) return;
    if (projectId !== null && !isProjectId(projectId)) return;
    const key = `${projectId ?? ''}\u0000${path}`;       // 与 tabKeyOf 同构
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ projectId, path });
  };

  for (const tab of state.tabs) {                        // 顺序 = state.tabs 顺序（稳定）
    if (tab.mode !== 'live') continue;                   // Demo 标签不产生 Live 标记
    if (!hasUnconfirmedEdits(tab)) continue;             // 复用同一判据
    push(tab.projectId, tab.path);
  }
  for (const hint of hints) {                            // 顺序 = 记录/内存中的原顺序
    if (hint.mode !== 'live') continue;
    push(hint.projectId, hint.path);
  }
  return out;
}
```

| 要求 | 落实 |
|---|---|
| 两类来源 | `state.tabs`（真脏）∪ `hints`（历史提示） |
| **不混入 `pendingTabs()`** | 函数签名只要 `hints`；`pending` 仍走 V1 `carryOver`（`DocumentActionsContext.tsx:1113` 保持不变） |
| 复用 `hasUnconfirmedEdits` | 直接调用 |
| 按 `projectId + path` 去重 | `seen`（与 `tabKeyOf` 同构，`workspace-persistence.ts:194-196`） |
| 顺序稳定 | tabs → hints，各自保持原序 |
| 遵守 `MAX_TABS` | `out.length >= MAX_MARKS` |
| Demo 不产生 Live 标记 | `tab.mode !== 'live'` 过滤 |
| 纯 TS 可独立测试 | 只依赖 `state` 与 `hints`，无 IO |

**为什么 `pendingTabs` 不能进标记集**：`pending` 的语义是"恢复被中断时还没处理完的标签"（AS-05，`workspace-restore.ts:177` / `:750-751`），它们**未必有未保存内容**——只是恢复没走完。把 pending 混进标记集会制造假提示（提示一个其实干净的文件），并且会把 AS-05 的生命周期与 DR-01 的生命周期耦死。pending 继续只走 V1 `carryOver`。

### 7.2 合并（读侧）

```ts
export function mergeUnsavedMarks(
  snapshot: PersistedWorkspaceV1,
  marks: readonly UnsavedMark[],
): PersistedWorkspaceV1 {
  if (marks.length === 0) return snapshot;
  const keyOf = (t: { projectId: string | null; path: string }): string =>
    `${t.projectId ?? ''}\u0000${t.path}`;
  const marked = new Set(marks.map(keyOf));

  // 1) 已有条目只做 false → true 的升级（标记比记录新：记录可能写于缺口之前）
  const tabs = snapshot.tabs.map((t) =>
    marked.has(keyOf(t)) && !t.hadUnsavedChanges ? { ...t, hadUnsavedChanges: true } : t,
  );

  // 2) 记录里没有的条目追加为"提示条目"，封顶 MAX_TABS，顺序按 marks 原序
  const present = new Set(tabs.map(keyOf));
  const extra: PersistedTab[] = [];
  for (const m of marks) {
    if (tabs.length + extra.length >= MAX_TABS) break;
    const k = keyOf(m);
    if (present.has(k)) continue;
    present.add(k);
    extra.push({ projectId: m.projectId, path: m.path, mode: 'live', hadUnsavedChanges: true });
  }

  return { ...snapshot, tabs: [...tabs, ...extra] };
}
```

语义约束（实现时必须遵守）：

1. **只追加/升级 `hadUnsavedChanges`**，绝不新增 `ui` / `panes` 字段，绝不改 `layout`、`splitRatio`、`focusedPane`。
2. **不改 `version` / `workspaceKey` / `savedAt`**：合并结果只在内存里用，不回写。
3. **不改标签顺序**：新条目追加在尾部（与 `carryOver` 的追加顺序一致）。
4. **不参与 `tabIndex`**：`panes.*.tabIndex` 原样保留。追加的条目排在尾部，不会让既有下标错位——这一点必须在测试里显式断言（否则会出现"窗格指向提示条目"）。

### 7.3 恢复期的完整顺序（与既有代码对齐）

```
readLast() → mergeUnsavedMarks → run():
  gate.hold() → connectLive() → matched? → applyUi()
  → restoreTabs(): 命中 hadUnsavedChanges → skipped/unsaved-changes + hints
  → reclaimAbandoned → buildNotice → settle('release') → onSettled → schedule()
```

标记在 `readLast()` 之后、`gate.hold()` 之前合并，不改变任何时序；`restoreTabs` 的判断代码一行不改。

---

## 8. 提示消费时序（D04）

### 8.1 五个状态与处置

| 状态 | 判定 | 处置 |
|---|---|---|
| **A** 打开成功且 CLEAN | `result.ok === true && result.dirty === false && mode === 'live'` | **消费** |
| **B** 打开失败 | `result.ok === false` | 不消费 |
| **C** 打开成功但仍脏 | `result.ok === true && result.dirty === true` | 不消费 |
| **D** 保存成功 | `SAVE_RESULT` 且 `status === 'COMMITTED' && dirty === false` 且 `documentState` 不是 `SAVING`/`OUTCOME_UNKNOWN` | **消费** |
| **E** 保存未知/失败 | `status ∈ {UNKNOWN, FAILED, CONFLICT}` 或 `dirty === true` | 不消费 |

`dirty` 是"打开结果"里就有的字段（`OpenNodeResult`，`open-document.ts:204-206`），不需要额外推断。

### 8.2 消费契约

```ts
export interface MarkConsumer {
  /** 把一条提示从内存与存储两处移除；幂等，重复调用无副作用。 */
  consume(projectId: string | null, path: string): void;
}
```

实现要点：

1. **两处同删**：`restorer.hints`（内存，影响 V1 `carryOver`）与标记记录（磁盘）。
2. **触发一次标记写入**：`consume` 之后 `autosave.schedule()`；若页面随即关闭，`pagehide` 的 `flush()` 会同步写（`DocumentActionsContext.tsx:1187`）。
3. **幂等**：删除不存在的条目 = no-op，不发通知。
4. **精确匹配**：只删 `(projectId, path)` 完全相同的条目，不按 path 模糊匹配（Legacy 与 Multi 可能同名）。

### 8.3 消费点（两个，都要）

```ts
// 1) 用户打开
async openNode(node, projectId, options) {
  restorer.noteInteraction();
  gate.adopt();
  const result = await opener.openNode(node, projectId, options);   // ← 现在没接收返回值
  if (result.ok && result.dirty === false && modeRef.current === 'live') {
    marks.consume(projectId ?? null, node.path ?? node.id);
  }
}

// 2) 保存收敛
case 'SAVE_RESULT' 派发处（DocumentActionsContext.tsx:2055-2067）之后：
if (result.status === 'COMMITTED' && result.dirty === false &&
    result.documentState !== 'SAVING' && result.documentState !== 'OUTCOME_UNKNOWN') {
  marks.consume(tab.projectId, tab.path);
}
```

**为什么不能只在打开时消费**：用户可能"打开 → 编辑 → 保存"，此时文档在打开那一刻是干净的（会消费），看似足够。但反向场景存在：打开时 Host 返回了一个脏会话（`dirty: true`，例如上次异常退出后 Core 仍握着草稿）→ 不消费；用户随后保存成功 → 必须由保存点消费，否则提示永远留着。

**为什么不能在点击瞬间消费**：点击到结果返回之间可能失败（项目不可用 `ERR_PROJECT_UNAVAILABLE`、模式切换中 `ERR_MODE_SWITCHING`、关闭事务中 `ERR_CLOSE_IN_PROGRESS`，`open-document.ts:806-830`）。先删后失败 = 提示永久丢失且内容确实没打开。

### 8.4 关闭动作不参与消费

- Live 脏文档的关闭被拒绝（`ERR_DRAFT_UNSAVED`），因此不存在"关掉就丢了脏内容"的路径；
- 干净文档的关闭不会新增标记（标记只从 `state.tabs` 与 `hints` 派生，不记录历史）；
- 因此**不需要**在 `closeTab` / `closeView` 里做任何标记操作。这是"少写一处"的关键判断。

### 8.5 旧缺陷的修复点

现有 `hints` 只增不减（`workspace-restore.ts:391` / `:751` / `:800`，无消费接口），导致"打开 → 关闭 → 提示复活"。`MarkConsumer.consume` 是修这个缺陷的**唯一**入口：它同时清 `hints` 与标记记录，因此下一次 V1 写入的 `carryOver` 不再带它。

注意：**不要**改成"`carryOver` 里过滤掉已打开过的路径"——那需要记录"曾经打开过"的历史，等于再造一份状态；显式消费更小、更可测。

### 8.6 D04 要求核对

| 要求 | 落实 |
|---|---|
| 已确认处理的提示不得复活 | consumption 同时清 hints 与记录（§8.2 第 1 条） |
| 仍有未确认编辑不得提前清除 | A/C/E 三条分支都不消费（§8.1） |
| 不允许仅因点击就删除 | 消费发生在 `await` 之后且要求 `dirty === false`（§8.3） |
| 消费后有明确收敛机制 | `schedule()` + `pagehide` flush（§8.2 第 2 条） |

---

## 9. 身份迁移时序（D05）

### 9.1 统一入口：`state.workspaceKey` 的边沿

**不**把迁移挂在 `SET_WORKSPACE_KEY` 的调用点上，而是挂在**状态边沿**上。原因是三个写入点里有一个绕过了既有钩子：`workspace-load.ts:171-172` 在首连时**直接** `dispatch` 摘要，既不走 `keyApplier.setKey`（`:742`）也不走 `identitySync.onWorkspaceKey`（`:954`）。只挂后两者会漏掉"首连"——而那正是"无记录 + 有标记"的关键路径（漏掉的后果是第一次自动保存用空集合覆盖已有标记）。

```ts
export type MarksTransition =
  | { kind: 'noop' }
  | { kind: 'seed'; key: string }          // 本次会话第一次拿到有效身份
  | { kind: 'migrate'; from: string; to: string };

export function planMarksTransition(prev: string | null, next: string | null): MarksTransition {
  if (!next || !isWorkspaceKey(next)) return { kind: 'noop' };     // ① 待同步：什么都不动
  if (prev === next) return { kind: 'noop' };                      // ② 没变
  if (!prev || !isWorkspaceKey(prev)) return { kind: 'seed', key: next };   // ③ 首次获得身份
  return { kind: 'migrate', from: prev, to: next };                // ④ 真实变化
}
```

Provider 侧（**同步**读写，无 await；声明在自动保存 effect `:1176-1179` **之前**，保证同一提交内先处理身份、再排写入）：

```ts
const lastKeyRef = useRef<string | null>(null);
useEffect(() => {
  const next = state.workspaceKey;
  const prev = lastKeyRef.current;
  lastKeyRef.current = next;
  const plan = planMarksTransition(prev, next);
  if (plan.kind === 'noop') return;

  if (plan.kind === 'seed') {
    // 拿到身份的这一刻，把磁盘上已有的标记接进内存提示，避免首次写入用空集合覆盖
    restorer.adoptMarkHints(plan.key, readUnsavedMarks(plan.key));   // 并集，幂等
    return;
  }

  const alive = new Set(state.projects.map((p) => p.projectId));
  const prevMarks = readUnsavedMarks(plan.from);
  const keep = prevMarks.filter((m) => m.projectId === null || alive.has(m.projectId));
  writeUnsavedMarks(plan.to, keep);        // 先写新键
  deleteUnsavedMarks(plan.from);           // 再删旧键（写失败时旧标记仍在）
  restorer.replaceHints(keep);             // 关键：替换而非并集
}, [state.workspaceKey]);
```

**为什么 `replaceHints` 丢掉的内存提示不会丢数据**：标记每次写入都由 `state.tabs`（当前真实脏状态）∪ `hints` 重新计算（§7.1）。被替换掉的 `hints` 只可能是"历史上脏、当前没打开"的条目，而这批条目正是 `readUnsavedMarks(plan.from)` 的内容；当前仍打开的脏标签永远由 `state.tabs` 补回来。

### 9.2 三个桶（任务要求明确区分）

| 桶 | 判定 | 处置 |
|---|---|---|
| **可迁移** | `projectId` 仍出现在 `state.projects` | 写到新键，`hints` 保留 |
| **必须丢弃** | `projectId` 已不在 `state.projects`（项目被移除） | 不写新键；旧键随迁移删除 |
| **暂不能确认** | `previousKey` 有、`nextKey` 为 null（探测失败/身份缺失） | 原地保留（不迁移、不删除），等下一次确认 |

### 9.3 "A、B 两个项目各有提示，移除 A 后 B 怎么办"

- 新键 = `sha256(B 的 canonicalRoot + rootToken)`；`readUnsavedMarks(旧键)` 里 `A` 的条目被 `alive` 过滤掉，`B` 的落入 `keep`；
- 写 `unsaved:<新键>` = `[B 的条目]`，删 `unsaved:<旧键>`，`restorer.replaceHints([B 的条目])`；
- 结果：**B 的提示完整保留**（包括它在下一次启动时的 DR-01 跳过行为），A 的提示消失。

为什么丢弃 A 是安全的：移除项目会被 `localRemovalBlockers` 挡住，前提正是"该项目下有未保存 buffer"（`DocumentActionsContext.tsx:999`）。所以移除成功时，A 的标记必然是**上一次会话遗留的历史提示**，而不是本次会话的真实脏内容。丢弃它不会让任何"当前内存里的修改"失去提醒——那些修改根本不允许移除。

### 9.4 旧工作区重新启用

`projectId` 由 `slugify(name)` 派生（`project-runtime.ts:693-707`），`rootToken` 持久在配置里。移除后再以同名同根添加，会算回**同一个 key**。因为每次变化都做迁移（而不是删除），标记链是连续的：`key1 → key2 → key1`。第二次迁移时，`unsaved:key2` 里只剩 B 的条目，写回 `key1` 即恢复"当年的那批提示"（A 的已丢，B 的还在）——这正是期望行为。

### 9.5 顺序与安全约束

1. **先写新键，后删旧键**：写失败（配额）时旧标记仍在，不会两边都丢。
2. **`replaceHints` 不是 `addHints`**：迁移期间内存 `hints` 可能仍含被移除项目的条目，若是并集，下一次 V1 写入会把它们带回新记录（`carryOver`），标记又会被重新派生出来——迁移等于白做。
3. **不在 `onDropRecord` 里删标记**：`identitySync.refresh` 的调用顺序是 `onDropRecord(before)` → `onWorkspaceKey(next)`（`workspace-identity-sync.ts:205-206`）。若在 `onDropRecord` 删标记，迁移就读不到旧数据。`onDropRecord` 继续只清 V1 记录（`DocumentActionsContext.tsx:955`）。
4. **同步执行、早于第一次写入**：迁移 effect 里没有 await；它声明在自动保存排程 effect（`:1176-1179`）之前，同一提交内先处理身份再排定时器，而定时器至少 400ms 后才 `flush()`。因此"迁移未完成就写出半份"不成立。身份待同步期间 `identityPending` 为 true（`settleWorkspaceKey` 在 `keyApplier.apply` 里更晚释放），自动保存本身也被 `gate` 拦住。
5. **依赖 `state.projects` 已是新集合**：两条路径的派发顺序满足这一点——移除走 `onRemoved` 先 `PROJECT_REMOVED`（`DocumentActionsContext.tsx:1000-1011`）再 `syncIdentity`；添加走 `onProjects` 再落地摘要。若将来调整顺序，迁移的过滤条件会失效，必须在同一处复核。

### 9.6 D05 要求核对

| 要求 | 落实 |
|---|---|
| 分析移除/添加/根变化/集合变化/重新启用 | §9.1 / §9.3 / §9.4（`workspaceKey` 的构成见 §2.3） |
| 不简单清空整个旧集合 | 迁移按 `projectId` 过滤（§9.1） |
| A 移除后 B 的提示保留 | §9.3 |
| 区分可迁移/必须丢弃/暂不能确认 | §9.2 |
| 身份未完成时不得写错 key | §9.1 ① + §9.5 第 3/4 条 |

---

## 10. 过期清理机制（D02）

### 10.1 三态判定（独立于 `restoreTabs`）

```ts
export type MarkTarget = 'present' | 'absent' | 'unknown';

export function classifyRestorablePath(
  state: WorkspaceState,
  path: string,
  projectId: string | null,
): MarkTarget {
  if (projectId === null) {
    if (state.workspaceMode !== 'legacy') return 'absent';       // Multi 下不该有 null 项目
    return findNodeByPath(state.resources, path) ? 'present' : 'absent';
  }
  const project = state.projects.find((p) => p.projectId === projectId);
  if (!project) return 'absent';                                  // 项目已移除（永久）
  if (project.status !== 'READY') return 'unknown';               // LOADING / UNAVAILABLE（暂时）
  const levels = state.treeByProject[projectId];
  if (!levels) return 'unknown';                                  // 尚未扫描过
  if (findNodeByPath(state.resourcesByProject[projectId] ?? [], path)) return 'present';
  // 同文件内的 safePathSegments(path)（:278 使用处）→ 取父级段
  const parents = safePathSegments(path)?.slice(0, -1);
  if (!parents) return 'absent';                                  // 非法路径本来就不该进来
  return branchFullyLoaded(levels, parents) ? 'absent' : 'unknown';
}
```

依赖：`findNodeByPath` 已导出（`workspace-restore.ts:191`）；`branchFullyLoaded`（`:230`）当前未导出 → 本设计需要在 `workspace-restore.ts` 增加**一个**窄导出 `classifyRestorablePath`（纯函数、无 IO、不改变任何既有行为），而不是把 `branchFullyLoaded` 暴露出去。

### 10.2 何时清理

| 时机 | 是否清理 | 理由 |
|---|---|---|
| 恢复 `status === 'restored'`（在 `settle('release')` 之前） | **是** | 层表已加载、项目状态已确定 |
| 恢复 `status === 'ui-only' / reason === 'host-unavailable'` | **否** | Host 不可用是暂时态 |
| 恢复 `status === 'ui-only' / reason === 'workspace-mismatch'` | **否** | 记录属于别的工作区；标记另行按 key 处理 |
| 恢复 `status === 'interrupted'` | **否** | 用户已接管，树可能不完整 |
| 启动分支"无记录但有指针" | **否** | 没连 Host、没有树；只提示不清理 |
| 身份迁移（§9） | 不做三态判定 | 迁移只按 `projectId` 存在性过滤，文件级判定留到恢复后 |

```ts
// RestoreDeps 新增一个窄端口（restorer 不直接碰标记存储，保持模块边界）
pruneMarks?(state: WorkspaceState): void;

// workspace-restore.run()：restoreTabs 与 applyPanes 之后、settle('release') 之前
deps.pruneMarks?.(deps.getState());

// Provider 侧实现（同步、try/catch）
pruneMarks: (state) => {
  if (!isWorkspaceKey(state.workspaceKey)) return;
  const marks = readUnsavedMarks(state.workspaceKey);
  const kept = marks.filter((m) => classifyRestorablePath(state, m.path, m.projectId) !== 'absent');
  if (kept.length !== marks.length) writeUnsavedMarks(state.workspaceKey, kept);
}
```

放在 `settle` **之前**的原因：此时树已加载、项目状态已确定，但门禁尚未放开——清理写入与"恢复还没结束"的语义一致，也避免与紧随其后的 `onSettled → schedule()` 抢同一拍。清理本身走标记存储（不经过 `gate`），因此不受 `held` 影响。

### 10.3 明确不做的事（保证既有语义不变）

1. **不改 `restoreTabs`**：`skipped.reason` 仍然是 `unsaved-changes`（`:543`），notice 仍然是「N 个标签有未保存内容，未自动恢复（正文未持久化）」。
2. **不删 V1 里的 hints**：V1 记录中的 `hadUnsavedChanges:true` 条目保持原样（那是 DR-02 的契约）。清理只作用于**标记记录**。两者可能短时不一致（V1 有、标记无），这是可接受的：V1 是历史记录，标记是"当前仍未处理"的推导源。
3. **不因为 `file-missing` 去删**：`file-missing` 只出现在"层已完整加载"的路径上，但它同时受 `unsaved-changes` 前置分支遮蔽（`:542` 先命中），所以不能作为清理信号——这正是调查报告 §11-2 指出的陷阱。

### 10.4 五种情形对照

| 情形 | 三态 | 处置 |
|---|---|---|
| 项目已确认不存在 | `absent` | 删除 |
| 项目尚未 READY（LOADING/UNAVAILABLE） | `unknown` | 保留 |
| 文件已确认不存在（层已完整加载） | `absent` | 删除 |
| 资源树尚未完整加载（层缺失 / 未扫到该目录） | `unknown` | 保留 |
| Host 暂时不可用 | 不进入判定 | 全部保留 |

### 10.5 D02 要求核对

| 要求 | 落实 |
|---|---|
| 不依赖 `skipped.reason` | §10.1 独立判定 |
| 独立有效性核验 | `classifyRestorablePath` |
| 区分永久不存在 / 暂时不可用 | `absent` vs `unknown`（§10.4） |
| 不改 DR-01 的 reason 与 notice | §10.3 第 1 条 |

---

## 11. 失败降级机制

### 11.1 失败矩阵

| 失败 | 影响 | 处置 |
|---|---|---|
| `localStorage` 不可用（隐私模式） | 标记读写全部失效 | 全部 no-op；V1 也同时降级（`createWorkspaceStore` 返回 `'unavailable'`），行为一致 |
| `QuotaExceededError` | 本次标记未写 | 静默吞掉；下一次再试；不影响 V1（V1 有自己的配额处理 `:554-558`） |
| 记录被手工改坏 | 读回 `null` | 视为空；下一次写入覆盖；不抛异常、不阻塞启动 |
| 指针指向的 key 已无记录 | `marks.length === 0` | 清指针，不提示 |
| Host 探测超时/失败 | 身份不可确认 | 保留一切，不提示、不删除 |
| 迁移写新键失败 | 新旧不一致 | 旧键仍在（先写后删的顺序保证）；下次身份变化再迁移 |
| 消费后写入失败 | 提示可能复活 | 与 V1 记录写失败同级；不额外补偿（避免"提示已消费但记录没删"的假象扩散） |

### 11.2 实现纪律

- 标记模块**不得抛出**：所有 storage 调用包 `try/catch`；
- 标记模块**不得改变** `flush()` 的返回值；
- 标记模块**不得**触发 `NOTICE`（提示由恢复流程统一给，避免噪音）；
- 标记模块**不得**依赖 React / DOM / 计时器。

---

## 12. 测试矩阵 T1–T22

| 编号 | 场景 | 关键断言 | 层 |
|---|---|---|---|
| **T1** | 缺口 + 文档变脏 → 自动保存 | V1 记录 SHA 不变；标记记录含该 `(projectId, path)`；`flush()` 仍 `'skipped'`；`store.write` 0 次 | C / D |
| **T2** | 新会话 `restore()` | 该文件不发 `openDocument`；`skipped.reason === 'unsaved-changes'`；`draftsPending === 1`；notice 含"未自动恢复" | 读 |
| **T3** | 保存成功后（缺口仍在） | `dirty === false` → 标记条目消失；V1 记录逐字节不变 | 消费 |
| **T4** | 同格两份脏 | 标记两条，顺序 = `state.tabs` 顺序 | 集合 |
| **T5** | 只保存其中一份 | 另一份仍在；不得整表清空 | 隔离 |
| **T6** | 全程守卫 | V1 记录 SHA 前后相同、`LAST_KEY` 不变、缺口期 `store.write` 0 次 | G 不退化（对全部变异保持绿） |
| **T7** | 正常布局 | `flush() === 'written'`；`isLegacySnapshotWritable === true`；恢复行为不变 | 不退化 |
| **T8** | 标记指向已删除文件 / 已移除项目 | 恢复后条目被清理；再次启动不再提示 | 清理 |
| **T9** | 标记记录被写坏（坏 JSON / 非法 path / 版本不符） | 整份视为空；不抛异常；其余恢复不受影响 | fail-closed |
| **T10** | 摘要变化 / 记录被清 | 迁移后旧键无残留；旧键 `removeItem` 恰好一次 | 生命周期 |
| **T11** | 无 V1 记录 + 有指针 | 只读探测一次；匹配才 NOTICE；`SET_MODE` / `applyUi` / `openDocument` 调用次数均为 0 | D01 |
| **T12** | 提示 → 打开 → 保存 → 关闭 → 重启 | 不再提示；标记记录无该条目；V1 `carryOver` 无该条目 | 消费（§11-4） |
| **T13** | 恢复期 `held` / 身份同步 `identityPending` | 标记记录与 V1 记录都不变；`flush()` 返回 `'held'` | 门禁 |
| **T14** | Demo 模式 + 已有 Live 标记 | 切 Demo 后任意操作 → 标记记录不变（**不得清空**） | D06 ① |
| **T15** | `workspaceKey === null` | 不写 `unsaved:null`；已有标记不变 | D06 ② |
| **T16** | 添加项目（key 变化） | 旧标记全部迁移到新键；旧键删除；V1 不受影响 | 迁移 |
| **T17** | 移除 A（B 有标记） | 新键只含 B；A 的条目消失；B 的条目字节级不变 | 迁移 |
| **T18** | 根目录被替换（`rootToken` 变 → key 变） | 旧键被删除、条目按 `projectId` 迁移到新键；**不得**因为根变了而把旧键当"新工作区的标记"直接沿用（迁移是一次显式的键切换，不是"认领"） | 迁移 |
| **T19** | 层表未加载（`treeByProject` 缺 / 分支未 fully loaded） | 三态为 `unknown` → 条目保留 | 清理 |
| **T20** | 打开失败 / 保存 UNKNOWN | 提示不被消费；标记仍在 | 消费 |
| **T21** | 打开成功且 CLEAN → 关闭 → 重启不复活 | `consume` 生效；`hints` 与记录都无该条目 | 消费（§11-4） |
| **T22** | 无 V1 记录 + 有标记 → 启动 | 提示正确；不恢复布局；随后手动连接时标记不被清空（seed 生效） | D01 + seed |

补充断言（每条都是"防止悄悄退步"）：

- **T6/全部**：标记写入**不得**改变 `flush()` 返回值；
- **T9**：坏记录读取不产生 `NOTICE`；
- **T13**：`schedule()` 在 `gate` 拦住时不排定时器（`workspace-persistence.ts:719`）；
- **T22**：`seed` 之后 `unsavedMarksOf` 的输出与持久化标记集合相等（不得多、不得少）。

---

## 13. 变异测试矩阵

| 探针 | 变异 | 预期变红 |
|---|---|---|
| **M1** | `marks?.()` 整行删除 | T1 T3 T4 |
| **M2** | 把 `marks?.()` 移到 `snapshot()` 之后 | T1（缺口期标记未写）T14（Demo 写空表清标记） |
| **M3** | `writeMarksIfAllowed` 去掉 `mode !== 'live'` 守卫 | T14 |
| **M4** | 去掉 `isWorkspaceKey` 守卫（允许写 `unsaved:null`） | T15 |
| **M5** | `mergeUnsavedMarks` 原样返回快照 | T2 T22 |
| **M6** | `unsavedMarksOf` 只读 `state.tabs`（丢 hints） | T12 T21（旧提示被抹掉后又"复活/消失"不对称） |
| **M7** | `unsavedMarksOf` 混入 `pendingTabs()` | 新增"pending 不产生标记"断言 + T4 |
| **M8** | 消费时只删 hints、不删记录 | T21 T12 |
| **M9** | 消费时只删记录、不删 hints | T12（V1 carryOver 复活） |
| **M10** | 迁移时 `replaceHints` 改成并集 | T17 |
| **M11** | `classifyRestorablePath` 把 `unknown` 当 `absent` | T19 |
| **M12** | 迁移时不删旧键 | T10 T16 |
| **M13** | 启动分支去掉 `workspaceKey` 比对 | T11（错配工作区也提示） |
| **M14** | 迁移写新键失败后仍删旧键（顺序颠倒） | T10（配额注入用例） |

每个探针都要报告 BITTEN / SURVIVED 与逐字节还原 SHA-256（沿用 R4-01 的纪律）。

---

## 14. 风险与边界

| 级别 | 事项 | 说明 |
|---|---|---|
| P1 | **标记 ≠ 正文** | 通道修好后，用户仍只得到"提醒"，内容不可恢复。所有文案必须保持"未自动恢复（正文未持久化）"口径（`workspace-restore.ts:379-381`） |
| P1 | 多窗口竞争 | 两个窗口同开一个工作区时，标记记录与 V1 一样是"最后写入者胜"，可能互相覆盖（既有语义，未新增保护） |
| P2 | 指针是全局单值 | 与 `LAST_KEY` 同构：只在"最近一次写过标记的工作区"上提示；交替使用两个工作区时，另一个的提示只在它下次被连接时通过 `seed` 恢复 |
| P2 | 配额失败静默 | 标记写失败不会告知用户；下一次尝试可能成功 |
| P2 | `MAX_MARKS = 24` | 与 `MAX_TABS` 对齐；超过 24 份并发脏文档时，尾部条目不入标记 |
| P2 | V1 与标记可能短时不一致 | 过期清理只作用于标记；V1 里的 `hadUnsavedChanges:true` 仍可能长期存在（DR-02 契约），直到用户处理 |
| P2 | 根被替换时可能误报 | `rootToken` 变化会换键，但 `projectId` 没变，迁移会保留该项目的条目。新根里同路径的文件其实是**另一个对象**，因此可能提示一个用户没编辑过的文件。失败方向是保守的（只是多一条提醒、该文件不自动重开），不会造成数据丢失；要彻底区分需要 Host 暴露 `rootToken`，属于 Host 契约变更，本轮不做 |
| P3 | `pendingTabs` 不在标记集 | AS-05 的中断恢复仍依赖 V1；若 V1 也写不进去（缺口期），pending 的重建能力同样受限——属既有边界 |
| P3 | 三态判定依赖层表 | 判定 `absent` 需要"该目录层已完整加载"；激进预加载前一律 `unknown`，宁可多留提示也不误删 |

**明确不在本轮范围**：正文持久化（V2）、Demo 文件打开失败（P1-1，独立缺陷单）、Demo 原生确认框浏览器验证、P0 偶发失败稳定性。

---

## 15. ADR 决策记录

**ADR-M1 · 独立键与独立版本，不触碰 V1**
决定：标记使用 `ws:workspace:v1:unsaved:<key>` + `MARKS_VERSION = 1`。
理由：V1 的 `version` 与恢复协议绑定；共用版本会把标记的生命周期绑到布局协议升级上。V1 白名单 8 字段保持不变（`workspace-persistence.ts:306-335`）。

**ADR-M2 · 标记只存身份，不存内容**
决定：只写 `(projectId, path)`。禁止 `buffer/content/text/body/docId/sessionId/viewInstanceId`。
理由：这条通道的目的是"记住曾有未保存修改"，不是"保存草稿"。一旦写入正文，就会在无人设计的路径上做出"草稿恢复"承诺（`beforeunload-guard.ts:7-9` 明确不写正文）。

**ADR-M3 · 写入许可分层：受 gate，不受布局许可**
决定：`marks?.()` 位于 `autosave.write()` 的 `gate.allowsWrite()` 之后、`snapshot()` 之前。
理由：G 项的许可是"V1 记录能不能被覆盖"，与"要不要记住未保存提示"无关。混用会重演 `b40429f` 的缺陷；不用 gate 则会在恢复期/身份同步期写出残缺或错键的记录。

**ADR-M4 · 启动用独立指针，不改 `LAST_KEY`**
决定：新增 `ws:workspace:v1:unsaved:last`。
理由：`readLastSnapshot()` 严格依赖 `LAST_KEY` 的 `{version, workspaceKey}`（`:515-527`）。给 `LAST_KEY` 加字段会让"没有记录"变得有歧义；独立指针的失效范围被限制在提示功能内。

**ADR-M5 · 迁移而非清空**
决定：身份变化时按 `projectId` 是否仍存在过滤，写新键、删旧键、`replaceHints`。
理由：移除单个项目不应牺牲其它项目的提示；而移除成功的前提是该项目的脏缓冲不存在（`localRemovalBlockers`，`DocumentActionsContext.tsx:999`），所以丢弃被移除项目的历史提示是安全的。

**ADR-M6 · 消费是显式动作，只在 CLEAN 收敛点**
决定：`openNode` 成功且 `dirty === false`、或 `SAVE_RESULT` 为 `COMMITTED && dirty === false` 时消费。
理由：`hints` 只增不减是既有缺陷（无消费接口）；把"点击"当消费会因为打开失败而永久丢提示；把"曾打开过"当判据等于再造一份历史状态。

---

## 16. 后续实施任务拆分

| 任务 | 范围 | 完成判据 |
|---|---|---|
| **TASK-1** 纯模块 | `unsaved-marks.ts`：键/版本/校验/读写/`unsavedMarksOf`/`mergeUnsavedMarks`/`planMarksTransition` | 单测覆盖 T4 T5 T9 T14 T15；`typecheck` 通过；模块无 React/DOM 依赖 |
| **TASK-2** 写入接线 | `AutosaveOptions.marks` + `writeMarksIfAllowed` + Provider 装配 | T1 T2 T13 T14 T15；T6 保持绿 |
| **TASK-3** 启动路径 | boot effect 分支 + 指针读写 | T11 T22 |
| **TASK-4** 读侧合并 | `store.readLast()` 之后合并；`restoreTabs` 不改 | T2 T3 T7 |
| **TASK-5** 消费 | `restorer.consumeHint` / `replaceHints` / `adoptMarkHints`；两个消费点 | T12 T20 T21 |
| **TASK-6** 身份迁移 | `setKey` 同步段迁移 + `planMarksTransition` | T10 T16 T17 T18 |
| **TASK-7** 过期清理 | `classifyRestorablePath`（`workspace-restore.ts` 新增窄导出）+ `deps.pruneMarks` 端口（`settle` 之前） | T8 T19 |
| **TASK-8** 文档与证据 | `docs/36` 新章、证据目录、变异 14 探针、完整门禁 | 全量 `test:p0`、`typecheck`、`typecheck:apps`、`build:shell`、`git diff --check` |

依赖顺序：TASK-1 → (TASK-2, TASK-4) → TASK-5 → TASK-6 → TASK-3 → TASK-7 → TASK-8。
每个任务都必须先写红测；关键判据配变异探针。

---

## 附录 A · 行号索引

| 主题 | 文件 | 行 |
|---|---|---|
| V1 键 / 指针 / 上限 | `apps/shell/src/state/workspace-persistence.ts` | 30 / 32 / 35 |
| `PersistedTab` 与标记字段 | 同上 | 51-63（:62） |
| 标记身份键 `tabKeyOf` | 同上 | 194-196 |
| 序列化与形状守卫 | 同上 | 204-233 |
| 标记写入点 / carryOver 去重 | 同上 | 250 / 261-278（:270） |
| `hasUnconfirmedEdits` | 同上 | 339-350 |
| 快照校验 | 同上 | 389-401（:393） |
| `storageKeyFor` | 同上 | 483-485 |
| `readLastSnapshot` | 同上 | 515-527 |
| `createWorkspaceStore` | 同上 | 537-575（clear :566-573） |
| `isLegacySnapshotWritable` / `serializeWorkspaceForWrite` | 同上 | 644-647 / 659-665 |
| `autosave.write()` / skipped / schedule 短路 / flush | 同上 | 707-713 / :711 / :719 / :726-729 |
| 两层判据 | `apps/shell/src/state/layout-operations.ts` | 363 / 403 / 420 |
| `ConnectedWorkspace` | `apps/shell/src/state/workspace-restore.ts` | 103-106 |
| `findNodeByPath` / `branchFullyLoaded` / `resolveRestorableNode` | 同上 | 191 / 230 / 268-289 |
| `buildNotice` | 同上 | 358-384（:379-381） |
| `hints` / `pending` 生命周期 | 同上 | 391 / 750-751 / 800 / 882-887 |
| DR-01 判定 / 项目与文件校验 | 同上 | 540-547 / 549-571 |
| `applyPanes` / `settle` / `run` / `readLast` 早退 | 同上 | 639 / 723 / 730-820 |
| 身份同步 `refresh` / 落地 applier | `apps/shell/src/state/workspace-identity-sync.ts` | 133-213（:205-206）/ 247-259 |
| 门禁两轴 | `apps/shell/src/state/workspace-write-gate.ts` | 25-29 / 37-66 / 131 |
| autosave 装配 / carryOver | `apps/shell/src/state/DocumentActionsContext.tsx` | 1099-1117（:1113） |
| 启动门禁 | 同上 | 1126-1132 |
| 状态变化 / pagehide | 同上 | 1176-1179 / 1182-1192 |
| `setKey` / `onDropRecord` | 同上 | 742 / 955 |
| `actions.openNode` | 同上 | 1830-1842 |
| `SAVE_RESULT` 派发 / UNKNOWN 兜底 | 同上 | 2055-2067 / 2068-2080 |
| `localRemovalBlockers` | 同上 | 999 |
| 首连写摘要 | `apps/shell/src/state/workspace-load.ts` | 171-172 |
| `workspaceKey` 计算 / `projectId` 签发 | `apps/server/src/project-runtime.ts` | 978-994 / 693-707 |
| `OpenNodeResult` | `apps/shell/src/state/open-document.ts` | 204-206 |
| 离开页提醒 | `apps/shell/src/state/beforeunload-guard.ts` | 7-9 / 30-34 |
| 夹具与生产同构 | `tests/helpers/s11c-harness.ts` | 421-432（旁路播种 :554-560） |

## 附录 B · D01–D07 逐条回答对照

| 编号 | 任务要求 | 回答位置 |
|---|---|---|
| D01 | 三个候选比较、4 项硬约束、启动时序 | §5.1 / §5.4 / §5.2 |
| D02 | 五种情形、永久 vs 暂时、不改 reason/notice | §10.4 / §10.1 / §10.3 |
| D03 | 两类来源、不混 pending、去重/顺序/上限/纯 TS | §7.1 |
| D04 | A–E 五态、消费契约、不提前清除、不因点击删除 | §8.1 / §8.2 / §8.3 |
| D05 | 五种身份变化、A/B 项目问题、三个桶、错键防护 | §9.1 / §9.3 / §9.2 / §9.5 |
| D06 | 八项门禁要求、snapshot 为 null 的歧义 | §6.2 / §6.3 |
| D07 | 九项存储契约要求 | §4.5 |
