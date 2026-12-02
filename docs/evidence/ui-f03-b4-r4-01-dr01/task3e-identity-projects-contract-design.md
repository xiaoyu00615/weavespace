# UI-F03-B4-R4-01-DR01 · TASK-3E
## Host 工作区身份与项目列表一致性契约（设计）

> **任务性质**：只读架构调查 + 设计文档。本轮**没有**修改任何生产代码、测试或冻结模块。
> **基线**：`5dbf4c5`（`wip/ui-f03-b4-04-01-dr01-task3d-r1-pointer-failure`）。
> **结论先行**：推荐**方案 A（Host 原子快照）**；现有实现存在 **1 个 P0 级缺陷**
> （列表请求失败被降级成"可信空列表"，可导致未保存标记被当成"项目已移除"清除）。

---

## 1. 执行摘要

### 1.1 三条结论

1. **当前"项目列表 + workspaceKey"不构成一致性证据。** 两者来自两个独立 HTTP 请求
   （`/api/health`、`/api/projects`），且 Shell 的读取顺序是**先取 key，再取列表**
   （`workspace-load.ts:158` → `:234`），中间还夹着 N 次根目录读取。Shell 把这对
   跨时刻的数据登记成 `verifiedProjects`（`DocumentActionsContext.tsx:1085-1088`）。

2. **存在一个可导致数据丢失的 P0 缺陷。** `listProjects()` 把 **HTTP 404 与非数组响应
   一律转成 `[]`**（`client-api.ts:1354-1359`）。当 `/api/health` 成功、`/api/projects`
   返回 5xx（代理/重启窗口）时，Shell 会得到"身份有效 + 空项目列表"，登记为
   `{key, ids: []}`，`aliveForWrite` 判 `trusted` 空集，`planMarkSet` 随即把所有
   带项目身份的未保存标记按"项目已移除"丢弃（`unsaved-mark-plan.ts` 的 drop 桶）。
   这不是推测：代码路径是闭合的，缺的只是一个测试来复现。

3. **方案 A 可以只用一个只读端点实现，不需要改 `ProjectRuntime`。** `list()` 与
   `workspaceKey()` 都是**同步函数**，Host 是单进程单实例（`server.ts:4150` 只有一个
   `createServer`，无 cluster/worker）。在同一个同步请求处理块里依次调用两者，二者
   必然来自同一份内部状态——这已经是原子性，只是没有对外暴露。

### 1.2 不做的事

- 不新增 Host 端点（本轮只设计）；不改 `revision()`；不实施 `verifiedOf`；
- 不改 Provider 业务链、V1 协议、marks-before-snapshot、896 KiB 上限、正文保存链；
- 不启动 TASK-4 / TASK-7，不合并 main。

---

## 2. 当前架构与调用链

### 2.1 Host 侧：单一权威，同步可组合

`createProjectRuntime()`（`apps/server/src/project-runtime.ts:367`）持有一份
`entries: Map<string, Entry>`。所有身份都从这一份表推导：

| 能力 | 实现 | 同步? | 会改状态? |
|---|---|---|---|
| `list()` | 遍历 entries，先 `refreshEntry()` 再映射 `summaryOf` | 同步 | **会**（可能 downgrade） |
| `workspaceKey()` | 先 `refreshEntry()`，再对 `(projectId, canonicalRoot, rootToken)` 排序哈希 | 同步 | **会**（可能 downgrade） |
| `revision()` | 返回内部计数器 | 同步 | 否 |
| `diagnostics()` | 返回 `{revision, mutating, projects[]}` | 同步 | 否 |

关键点：`list()` 与 `workspaceKey()` 内部都调用 `refreshEntry()`（`:509-524`），
后者可能把条目降级为 `UNAVAILABLE`。因此**先 list 再 key** 不会产生"列表说 READY、
key 说 unavailable"的分裂——key 会看到 list 刚造成的降级。

### 2.2 HTTP 层：两条独立请求，没有共同快照

```
GET /api/health   →  { status, mode, workspaceMode, workspaceKey? }   (server.ts:1801-1811)
GET /api/projects →  { status, projects: ProjectSummary[] }            (server.ts:2064-2078)
```

两者各自调用 `runtime.workspaceKey()` / `runtime.list()`，**没有任何字段把两者关联**
（无 revision、无快照 id、无 ETag）。`/api/health` 的 `workspaceKey` 在项目为空时
**整个字段被省略**（`key ? { workspaceKey: key } : {}`，`server.ts:1810`），因为
`runtime.workspaceKey()` 在 `entries.size === 0` 时返回 `undefined`
（`project-runtime.ts:978-979`）。

### 2.3 Shell 侧：四条写入路径

```
① 恢复连接（唯一登记 verified 的地方）
   restorer.restore → connectWorkspace
     → loadWorkspace
         t0 /api/health            → SET_WORKSPACE_KEY(key)      workspace-load.ts:158, :172
         t1 /api/projects          → SET_PROJECTS(list)          :234, :242
         t2 每个 READY 项目 listTree + refreshProjectStatuses    :250-256, :334
     → verifiedProjects.current = { key, ids: loaded.projects } DocumentActionsContext.tsx:1085

② 添加项目
   pick APPLIED → listProjects → onProjects → loadRoot → workspaceKey → onWorkspaceKey
                                                              add-project.ts:210-243

③ 只读 resync
   listProjects → onProjects → 补根层 → workspaceKey → onWorkspaceKey
                                                              add-project.ts:401-452

④ 移除项目
   remove APPLIED → onRemoved(PROJECT_REMOVED + gate.holdIdentity)
                  → syncIdentity(/api/health) → applyWorkspaceKey
                                                              remove-project.ts:215-217, :322-331
                                                              DocumentActionsContext.tsx:1020-1032, :986-997
```

**只有 ① 会写 `verifiedProjects`**（见 §4.3）。

---

## 3. Host 与 Shell 的数据来源图

```
                ┌──────────────── Host（单进程，单 runtime）────────────────┐
                │  entries: Map<projectId, Entry>                          │
                │     Entry = { projectId, name, rootDir, state,           │
                │               canonicalRoot?, rootToken?, handle? }      │
                │  revision: number   mutating: boolean                    │
                └───────┬──────────────────────────┬───────────────────────┘
        list() 同步      │                          │  workspaceKey() 同步
                        ▼                          ▼
                GET /api/projects           GET /api/health
                        │                          │
        ┌───────────────┴──────────────────────────┴───────────────────────┐
        │  Shell                                                          │
        │  listProjects()  ── 404 / 非数组 → []   ⚠ 失败=空              │
        │  workspaceIdentity() ── 非 200/非 APPLIED → throw               │
        │                                                                 │
        │  loadWorkspace:  key(t0)  →  list(t1)  →  N×listTree(t2..)      │
        │                                   ↑ 期间 projects 还会被         │
        │                                     refreshProjectStatuses 重写 │
        │                                                                 │
        │  verifiedProjects = { key(t0), ids(list(tN)) }   ← 跨时刻配对    │
        │  aliveForWrite({ verified, state.workspaceKey, state.projects }) │
        │     trusted ⇔ key 相等 ∧ ids 集合完全相等                        │
        └─────────────────────────────────────────────────────────────────┘
```

---

## 4. 当前缺陷与可复现时序

### 4.1 D1（P0）：列表请求失败 → 被当作"可信空列表"

**代码事实**

```ts
// client-api.ts:1354-1359
async listProjects() {
  const { httpStatus, body } = await request(baseUrl, '/api/projects');
  if (httpStatus === 404) return [];                       // ← Legacy 语义，也吞掉真实 404
  const projects = (body as { projects?: ProjectSummary[] }).projects;
  return Array.isArray(projects) ? projects : [];           // ← 500/502/HTML/空 body → []
}
```

`request()` 在 JSON 解析失败时把 body 置为 `{}`（`client-api.ts:1049-1054`），
**不抛错**。因此：

| 场景 | health | projects | Shell 得到 |
|---|---|---|---|
| 正常 | 200 + key | 200 + `[A]` | key + [A] ✅ |
| Legacy 模式 | 200 + 无 key | **404** | key=null + [] （不登记，安全） |
| 代理 502 / Host 重启中 | 200 + key | **502 + HTML** | key + `[]` ⚠ |
| Host 内部 500 | 200 + key | 500 + `{status:'REJECTED'}` | key + `[]` ⚠ |

**时序（可复现）**

```
t0  Shell: GET /api/health      → 200 { workspaceMode:'multi', workspaceKey:K1 }
t1  Shell: GET /api/projects    → 502（代理重启窗口）
t2  client-api: httpStatus!==404，body 非数组 → 返回 []
t3  loadWorkspace: SET_PROJECTS([])；返回值 projects = []（state.projects 为空）
t4  connectWorkspace: loaded.workspaceKey=K1 为真
      verifiedProjects = { workspaceKey: K1, ids: [] }        ← 记为"可信空集"
t5  下一次 autosave：aliveForWrite
      key 相等 ✓，sameIds([], []) ✓ → { kind:'trusted', ids: Set{} }
t6  planMarkSet：记录里所有 projectId 非空的标记都命中 "项目已移除" → drop
```

**后果**：一次临时的列表请求失败，可以把工作区里**全部项目级未保存标记**清掉
（marks 记录被重写成空 → 下一次 autosave 就删除了旧记录）。这正是 TASK-2/TASK-3
反复强调"不能把无法证明的状态翻译成破坏性空计划"的那条红线，而它在**输入层**
（客户端把失败聚合成 `[]`）被绕开了。

> 注：这条不是 TASK-3C 的 `verifiedProjects` 逻辑错误——`aliveForWrite` 忠实执行了
> "key 相等 + ids 相等 ⇒ trusted"。错在**证据本身是伪造的**：`[]` 不代表"Host 说没有项目"。

### 4.2 D2：key 与 list 跨时刻配对（两个方向都不安全）

`loadWorkspace` 先读 key（`:158`），再读 list（`:234`），中间还有 N 次
`loadProjectResources`（每个都 `refreshProjectStatuses` 重写 projects，`:334`）。
`connectWorkspace` 用**最早的 key** 配**最晚的 list**（`:1085-1088`）。

**方向 A（列表比 key 新，含新增项目）**

```
t0 key = K1（集合 {A}）
t1 另一窗口添加 B → Host revision++，key 变 K2（{A,B}）
t2 list = [A,B]；Shell 登记 { K1, [A,B] }，同时 SET_WORKSPACE_KEY(K1)、SET_PROJECTS([A,B])
t3 aliveForWrite：key 相等 ✓、ids 相等 ✓ → trusted（含 B）
```

后果：B 的标记被写进 **K1 名下的记录**；下次启动 Host key=K2，K1 记录匹配不上 →
整份标记记录被忽略（不是破坏性，但用户的未保存提示会静默丢失）。

**方向 B（列表比 key 新，缺少项目）**——这才是危险方向

```
t0 key = K1（集合 {A,B}）
t1 另一窗口把 B 的根目录改名 → B 在 Host 侧变 UNAVAILABLE（key 变 K2）
   （注意：此路径 **不递增 revision**，见 §5.4）
t2 list = [A（B 状态 UNAVAILABLE，但仍在列表里）]
t3 Shell 用 K1 配 [A,B(UNAVAILABLE)] → 仍然 trusted
```

如果列表里**直接少了 B**（例如 Host 重启后 B 未加载成功，或另一种列表不完整的情况），
`ids` 就比 key 对应的真实集合小 → 与 D1 同样的 drop 后果。**当前没有任何机制能区分
"Host 说没有 B"与"这次列表不完整"。**

### 4.3 D3：三条变更链都不重新登记，`switchMode` 也不登记

`verifiedProjects` 的写入点在全仓只有一处（`grep verifiedProjects` 命中
`:956` 声明、`:1085` 写入、`:1164` 读取）。

| 路径 | 是否更新 verified | 实际结果 |
|---|---|---|
| 恢复连接（`connectWorkspace`） | ✅ 唯一写入点 | 可用 |
| 添加项目成功（`add-project.ts:210-243`） | ❌ | key 变了 → `verified.workspaceKey !== state.workspaceKey` → unknown |
| 移除项目成功（`onRemoved` + `syncIdentity`） | ❌ | 同上 → unknown |
| 只读 resync（`add-project.ts:401-452`） | ❌ | key 未变但 ids 可能变 → `sameIds` 失败 → unknown |
| `switchMode('live')`（`DocumentActionsContext.tsx:2357` 直接调 `loadWorkspace`） | ❌ | 若此前没有恢复流程，verified 一直是 null → unknown |

后果（与 TASK-3D §6 一致）：带 `projectId` 的未保存标记在这些操作之后**停止写入**
（`alive-unknown` 拒绝，旧记录保留）。不丢数据，但可用性缺口会在"用户添加项目后
再编辑文件"这种最常见的路径上出现。

### 4.4 D4：空工作区的身份根本不存在，"可信空集"不可达

`runtime.workspaceKey()` 在 `entries.size === 0` 时返回 `undefined`
（`project-runtime.ts:978-979`）→ `/api/health` 省略该字段 → 客户端得 `null` →
`connectWorkspace` 的 `if (loaded && loaded.workspaceKey)` 不成立 → **不登记**。

也就是说：TASK-3C 设计的"成功空列表 = 可信空集"（`aliveForWrite` 支持 `ids` 为空）
在真实 Host 上**永远走不到**。要么显式承认"空工作区不可证"（推荐），要么让 Host
为 ∅ 集合产生一个稳定摘要——后者会改变 `workspaceKey` 语义（空工作区首次拥有摘要），
可能影响恢复记录的匹配行为，风险更高。

### 4.5 D5：`revision` 未对外暴露，且根身份变化不递增

- 无任何 HTTP 端点返回 `runtime.revision()`（`grep revision` 在 `server.ts` 只有
  `:130` 类型与 `:1086` 文档 revision）。
- `downgrade()`（`:533-538`）与 `denyEntry()`（`:541-546`）**不修改 `revision`**，
  但它们会改变 `workspaceKey()` 的结果（列表行从
  `multi\0id\0root\0token` 变成 `multi\0id\0unavailable`，`:985-989`）。

→ 任何"用 revision 前后夹逼"的方案，在**根降级**这一最需要发现的场景下会失效。

---

## 5. revision 语义审计

### 5.1 递增点（全部 4 处）

| 位置 | 触发 | 语义 |
|---|---|---|
| `:809` | `applyCommitFailure` 进入 `REVOKE_UNKNOWN` | 撤销结果不可证（列表集合未变，但项目状态变了） |
| `:1046` | `addProject` 提交成功 | 项目集合 +1 |
| `:1067` | `renameProject` 成功 | **只改显示名**，集合与根都没变 |
| `:1140` | `removeProject` 提交成功 | 项目集合 −1 |

### 5.2 逐项核对（任务书 §3.1）

| 问题 | 结论 | 证据 |
|---|---|---|
| revision 在哪些操作中递增 | 见上表 4 处 | `:809/:1046/:1067/:1140` |
| 添加/删除/重命名如何影响 | +1 / +1 / +1（**重命名也 +1**） | 同上 |
| 根目录身份变化是否影响 revision | **不影响** | `refreshEntry→downgrade` 无 revision 写入（`:509-538`） |
| `refreshEntry()` 降级时 revision 是否变化 | **不变化** | 同上 |
| 跨窗口修改能否被 revision 发现 | **能**（Host 单进程，revision 是进程级，不是每窗口） | `let revision = 0`（`:455`）在 `createProjectRuntime` 闭包里 |
| 是否存在 ABA | revision 本身单调，**无 ABA**；但 `workspaceKey` **有 ABA**（见 §5.3） | `:455`、`:978-994` |
| list 与 workspaceKey 能否来自同一份内部状态 | **能**——两者都是同步函数、读同一个 `entries`；只要在同一个同步块里调用（方案 A） | `:829-832`、`:978-994` |

### 5.3 `workspaceKey` 的 ABA 窗口

`workspaceKey` = `sha256(sorted(lines))`，行内容为
`multi\0projectId\0canonicalRoot\0rootToken`。

- 项目 id **永不复用**（`issuedIds`，`:693-707`），所以"加入 B 再移除 B"之后集合
  回到原样 → 摘要**回到原值**。这就是 ABA：两次结构变更之后 key 与变更前相同。
- 对"key 前后夹逼"方案（方案 C）而言，这意味着**中间读到的列表可能对应一个
  已经消失的状态**（详见 §6.3）。

### 5.4 `mutating` 的生命周期

`mutating` 是**全局单标志**（`:456`），在 `addProject` / `renameProject` /
`removeProject` 的 `try {} finally { mutating = false }` 内为 true
（`:1034-1050`、`:1063-1071`、`:1100-1166`）。

关键事实：**`entries` 的变更都发生在最后一个 `await` 之后的同步片段里**
（添加：`commitAdd` 之后立刻 `entries.set`+`revision+=1`；移除：`commitRevoke` 之后
同步 `entries.delete`+`revision+=1`）。因此：

- `mutating === true` 期间读到的 `list()`/`workspaceKey()`，要么完全在提交前、
  要么完全在提交后，**不会读到"半个集合"**；
- 但 `mutating` **不对外暴露**，客户端无法知道"你读到的是提交前还是提交后"。

---

## 6. 三种一致性方案比较

### 6.1 方案 A：Host 原子快照（推荐）

**内容**：新增一个只读端点，在**同一个同步执行块**里取齐四件事实：

```http
GET /api/workspace/state
200 {
  "status": "APPLIED",
  "workspaceMode": "multi" | "legacy",
  "revision": 7,
  "mutating": false,
  "workspaceKey": "…64 hex…" | null,
  "projects": [ { "projectId": "a", "name": "A", "status": "READY" }, … ]
}
```

实现要点（**不改 Runtime**）：

```ts
// server.ts 新增 handler（示意，不在本轮实施）
const projects = runtime.list();          // 同步：含 refreshEntry
const workspaceKey = runtime.workspaceKey(); // 同步：同一份 entries
sendJson(res, 200, {
  status: 'APPLIED', workspaceMode: mode,
  revision: runtime.revision(),
  mutating: runtime.diagnostics().mutating,
  workspaceKey: workspaceKey ?? null,
  projects,
});
```

**为什么这是原子的**：Node 单进程 + 单 `http.createServer`（`server.ts:4150`），
请求处理函数是同步的（`list()`/`workspaceKey()` 内部只做同步 fs 检查与哈希）。
在同一个同步块内，没有 `await`，事件循环不会切走 → 其它请求（包括另一个窗口的
添加/移除）无法插入。已核对：`inspect()` 是同步的 `inspectProjectRoot`。

**能力**：
- ids 与 key **来自同一时刻**，构造上满足 `ids === setOf(key)`；
- `mutating: true` 时快照仍是"提交前"或"提交后"的**一致**状态（§5.4），不会自相矛盾；
  但为了不登记一个马上要变的事实，客户端可把 `mutating` 视为 `waiting`（§8）；
- 不需要 revision 语义正确就能用；revision 只作为**诊断/去重**附加字段。

**代价**：多一个端点；客户端多一个方法（约 25 行）；Provider 换一处登记逻辑。

### 6.2 方案 B：revision 前后核验

```
r1 = revision → list → key → r2 = revision；r1 === r2 才登记
```

**必须解决的前提**（当前都不成立）：
1. `revision` **没有暴露**给客户端 → 需要新端点或扩展 `/api/health`；
2. `revision` 在**根降级**时不递增（§5.2）→ 需要改 `downgrade()`/`denyEntry()`
   让它们 `revision += 1`。这属于修改 Host 身份语义，超出"只设计"的范围，
   且会让 `revision` 的含义从"结构变更次数"变成"身份变更次数"（诊断口径变化）。

**即便补齐**，仍有残余问题：`list()` 与 `key()` 之间若发生**纯根身份**变化且
revision 已修好，则会被发现；但若 Host 将来引入不改 revision 的新状态（例如
`beginQuiesce`），B 的可靠性依赖"每个身份变化都必须记得 +1"这一纪律——
这是一条容易再次被破坏的隐式契约。**比 A 弱**。

**结论**：B 需要改 Runtime 且仍有纪律依赖，不推荐作为首选；可作为 A 的
诊断补充（把 revision 一起返回，用于日志与去重）。

### 6.3 方案 C：workspaceKey 前后核验

```
k1 = key → list → k2 = key；k1 === k2 ∈ 合法摘要 才登记
```

**能力**：不需要改 Host，只要客户端多一次 health 请求。

**边界（四个必须写进文档的洞）**：

| 场景 | 结果 |
|---|---|
| **并发添加**（key1→+B→key2） | k1≠k2 → 拒绝登记，正确 |
| **并发移除** | 同上，正确 |
| **根目录变化** | key 会变（`unavailable` 行）→ 拒绝登记，正确 |
| **ABA**（+B 再 −B） | k1 === k2，但中间读到的 list 含 B → 登记 `{k1, [A,B]}`，而 k1 的真实集合是 `{A}` → **不一致**（方向 A，非破坏性但记录挂错 key） |
| **空项目列表** | key 恒为 `null` → `null === null` 成立。若把它当"稳定"，就会把 `[]` 登记成可信空集 → 正是 D1 的破坏性路径。**必须显式禁止 key=null 时登记** |
| 请求失败 | `workspaceIdentity()` 会抛错 → 天然进 unknown（比 `listProjects` 安全） |

ABA 的现实危害有限（projectId 不复用，且 alive 还要与当前 state 比对），但它
意味着 C **无法证明**"list 与 key 属于同一状态"，只能证明"两次取样之间没有净变化"。
按任务书"必须有真实代码证据支持，不得为了减少改动而选择不可靠方案"的要求，
C 只能作为降级方案（Host 不支持原子快照时的临时替代），不作为目标契约。

### 6.4 对比表

| 维度 | A 原子快照 | B revision 夹逼 | C key 夹逼 |
|---|---|---|---|
| 是否证明"同一状态" | ✅ 构造上成立 | ⚠ 依赖 revision 完备 | ❌ 只证明"净变化为零" |
| 需要改 Host Runtime | **不需要** | **需要**（暴露 revision + 根降级递增） | 不需要 |
| 需要新端点 | 1 个只读端点 | 1 个（或扩展 health） | 0（复用 health） |
| 请求次数 | 1 | ≥4 | 3 |
| ABA | 无 | 无（revision 单调） | **有** |
| 空工作区 | 快照明确返回 `key:null` + `[]` | 需额外规则 | `null===null` 会误判 |
| 失败可区分性 | 端点失败=整体失败（不可伪造空集） | 同 A | health 失败可区分，但 list 仍可能 `[]` |
| 与现有代码冲突 | 小（新增只读路径） | 中（语义变更） | 小但协议弱 |

**推荐：A**。B 作为 A 返回体的附加字段（`revision`/`mutating`）保留诊断价值；
C 仅作为"Host 未升级时的兼容降级"，且必须禁止 `key === null` 登记。

---

## 7. 推荐方案与理由

1. **唯一证据源**：`GET /api/workspace/state` 的一次响应即为一份"身份快照"。
   Shell 只能用这一份数据登记 `verifiedProjects`，**禁止**再用
   `/api/health` + `/api/projects` 两次读取拼装。
2. **构造性正确**：key 与 ids 在同一同步块内取自同一 `entries`，不存在时间差，
   不需要靠"前后夹逼"或 revision 纪律来*推断*一致性。
3. **零 Runtime 改动**：不动 `revision()`、不动 `downgrade()`，不触碰已验收的
   项目状态机；风险面最小。
4. **失败可区分**：端点非 200 / 形状不合法 → **整体失败**，绝不返回 `[]`。
   这一条直接消灭 D1。
5. **兼容 Legacy/静态模式**：无 `runtime` 时返回 `404 ERR_COMMAND_UNSUPPORTED`
   （与 `/api/projects` 现有语义一致，`server.ts:2066-2074`），Shell 侧按
   "不可证"处理（`aliveForWrite` 对 legacy 本来就返回 unknown）。

端点契约草案（完整字段与错误表）：

| 情况 | HTTP | Body | Shell 处理 |
|---|---|---|---|
| multi，有项目 | 200 | `{status:'APPLIED', workspaceMode:'multi', revision, mutating, workspaceKey, projects}` | key 合法且非 mutating → verified |
| multi，零项目 | 200 | `workspaceKey: null, projects: []` | **unknown**（空工作区不可证） |
| multi，身份计算抛错 | 200 | `workspaceKey: null`（`workspaceKey()` 内部 catch 返回 undefined） | unknown |
| legacy / 静态 | 404 | `ERR_COMMAND_UNSUPPORTED` | unknown |
| 5xx / 非 JSON | — | — | unknown（**不得**降级成空列表） |

---

## 8. `verifiedProjects` 生命周期状态机

### 8.1 状态

```
type VerifiedState =
  | { kind: 'absent' }                                  // 从未核验
  | { kind: 'unknown'; reason: UnknownReason }           // 明确不可证，禁止当 trusted
  | { kind: 'verified'; key: string; ids: ReadonlySet<string>; revision: number }
```

`UnknownReason =
  'not-attempted' | 'host-unsupported' | 'request-failed' | 'invalid-shape'
  | 'identity-null' | 'mutating' | 'stale' | 'workspace-changed' | 'demo' | 'legacy'`

### 8.2 事件 → 转移

| 事件 | 目标状态 | 说明 |
|---|---|---|
| 快照成功（multi、key 合法、projects 为数组、`mutating:false`） | **verified** | ids 来自同一响应 |
| 快照成功但 `mutating:true` | **unknown('mutating')** | 不登记一个马上要变的事实；等该操作结束触发的下一次核验 |
| 快照 `key === null`（含空工作区） | **unknown('identity-null')** | 空工作区不可证（§4.4） |
| 快照 404（legacy/静态） | **unknown('host-unsupported')** | 与现状一致 |
| 快照 5xx / 形状不合法 | **unknown('request-failed'/'invalid-shape')** | **绝不**退化成 `[]` |
| `SET_WORKSPACE_KEY(next)`，`next !== 当前 verified.key` | **unknown('workspace-changed')** | 旧 verified 立即作废（防继续使用） |
| 身份待同步（`gate.identityPending()`） | **unknown('stale')** | 与 `aliveForWrite` 的 identityPending 判定同向 |
| 添加/移除/resync 开始（Host 结构变更前） | **unknown('mutating')** 或保持（见 §9） | 变更完成后重新取快照 |
| 添加/移除/resync 成功结束 | 触发一次快照核验 | 成功即登记，失败即 unknown |
| Demo 模式 / Legacy 工作区 | **unknown('demo'/'legacy')** | 不参与成员判定 |
| 窗口重新获得焦点（可选增强） | 触发一次快照核验 | 用于跨窗口变更的最终一致，非必需 |

### 8.3 不变量（实现时必须测）

1. **不存在"verified 但 key 为空"**：`verified.key` 必须是 `isWorkspaceKey` 通过的值。
2. **不存在"verified 的 ids 来自另一次请求"**：ids 只能取自返回该 key 的同一个响应体。
3. **任何 unknown 都必须覆盖旧的 verified**（不能"保留上一次可信值"）——
   这正是"如何防止旧 verifiedProjects 被继续使用"的答案：写入即替换，不做缓存回退。
4. **同一 revision + 同一 key 的连续快照可以复用**（可选优化，非必需）。
5. **unknown 不产生破坏性效果**：`aliveForWrite` 已保证 unknown ⇒ 计划层 `alive-unknown`
   拒绝（`unsaved-mark-plan.ts:417-419`），不写不删。

### 8.4 失效优先级

```
unknown(workspace-changed / identity-pending)  >  unknown(request-failed)  >  verified
```

即：只要当前界面身份与 verified.key 不一致，无论其它字段如何，一律 unknown。
这一条在 `aliveForWrite` 里已经存在（`verified.workspaceKey !== input.workspaceKey`
→ unknown，`unsaved-mark-runtime.ts:104-106`），设计上继续复用，不新增判定。

---

## 9. add / remove / resync 三条流程设计

统一模式：**变更前作废 → 变更后取一次原子快照 → 按结果登记或置 unknown**。

### 9.1 添加项目

```
pick APPLIED
  → （Host 已提交，revision+1，key 必然变化）
  → listProjects（保留：用于界面列表）→ onProjects
  → loadRoot（保留：用于树）
  → workspaceKey（保留：用于恢复记录匹配）
  → 【新增】takeWorkspaceSnapshot()
       成功 → verified = {key, ids, revision}
       失败 → verified = unknown('request-failed')
```

注意：**不要**用 `listProjects` 的结果去构造 verified（它可能来自失败降级，
且与 key 不是同一时刻）。`listProjects` 只负责界面列表。
若快照失败，界面仍显示新列表，只是 marks 暂停写入（安全方向）。

### 9.2 移除项目

```
remove APPLIED
  → onRemoved: gate.holdIdentity() + PROJECT_REMOVED（本地列表 −1）
  → syncIdentity(/api/health) → applyWorkspaceKey
  → 【新增】takeWorkspaceSnapshot()
       key 与 projects 同源 → verified = {key, ids}
```

**禁止**用本地 `PROJECT_REMOVED` 之后的 `state.projects` 当可信来源：
它只是"旧列表 − 1"，无法证明 Host 侧还有没有别的变化（例如另一窗口同时删了第三个项目）。
用快照则天然正确：Host 说剩什么就是什么。

若 `syncIdentity` 返回 `pending`（Host 没有 key，例如移除最后一个项目）→
verified 置 `unknown('identity-null')`，门禁保持合上（现状已如此）。

### 9.3 resync

```
listProjects → onProjects → 补缺失根层 → workspaceKey → onWorkspaceKey
  → 【新增】takeWorkspaceSnapshot()
```

必须区分两件事（任务书 §4.2）：
- **成员身份可信**：由快照的 `projects` 决定；
- **文件树是否加载完成**：由 `TreeLoadOutcome` 决定，与 verified **无关**。
  一个项目根层加载失败，不影响"它仍然是 Host 里的合法项目"这一事实；
  反之，树加载成功也不能证明项目集合完整。

### 9.4 `connectWorkspace` / `switchMode`

- `connectWorkspace`：把现有的"用 `loaded.projects` 登记"替换为快照登记；
  `loadWorkspace` 内部不再承担登记职责（它只负责界面状态）。
- `switchMode('live')`（`DocumentActionsContext.tsx:2357`）当前直接调
  `loadWorkspace` 且不登记 → 改为同样走 `connectWorkspace`（或在 loadWorkspace
  之后补一次快照）。这是 D3 的一半。

---

## 10. 跨窗口并发测试矩阵

记号：A/B 是两个 Shell 窗口，H 是 Host。所有用例都在**单 Host 进程**下。

| # | 场景 | 操作顺序 / 并发点 | 预期 verified | 允许写 marks | 允许清理旧 marks |
|---|---|---|---|---|---|
| 1 | A 添加项目，B 同时读取 | A: add(M) 提交中；B: 快照在 commitAdd await 期间 | 快照要么"无 M"要么"有 M"，两者一致 | 允许（按快照 key 写） | 只允许 drop 快照 ids 外的项目 |
| 2 | A 删除项目，B 同时 resync | A: remove(N) QUIESCING；B: 快照 | QUIESCING 期间列表仍含 N（`summaryOf` 映射为 READY），key 也含 N → 一致 | 允许 | 不得 drop N（它在快照里） |
| 3 | B 读完列表后 A 立即添加 | 旧实现（两次请求）会跨时刻；方案 A 下"读完"即"快照完成"，无窗口 | A 添加后的下一次快照才更新 | 允许（旧 key 下写入，非破坏） | **危险**：`alive` 为 trusted 时，不在 `ids` 里的项目标记会被 **drop**（`unsaved-mark-plan.ts:256-258`）。新项目没有历史标记，实际影响小；但"曾经存在、这次列表缺失"的项目会被误删 |
| 4 | B 读完列表后 A 立即删除 | 同 3 | 下一次快照移除该 id | 允许 | 下一次快照后才允许 drop |
| 5 | 根目录身份变化 | A: 目录改名；B: 快照 | key 变（`unavailable` 行）→ 若 B 未刷新，key 相同但 Host 已变 | 允许（随后 key 变化即 unknown） | 不得因"根不可用"直接 drop；应保留 |
| 6 | 快照过程中 Host 进入 mutating | B: 快照返回 `mutating:true` | unknown('mutating') | 不允许（等待） | 不允许 |
| 7 | 快照返回后、Shell 应用前，身份变化 | B: 快照(rev=7,key=K1) → A: add → B: apply | 登记 K1 后，下一次 `SET_WORKSPACE_KEY(K2)` 或下一轮 alive 比对 key 不等 → unknown | 一次窗口内允许（写 K1） | 只允许 drop K1 ids 外（同上：trusted 下缺失项目 = drop） |
| 8 | 请求失败后恢复 | B: 快照 500 → unknown → 重试成功 | unknown → verified | 失败期间不允许 | 失败期间不允许 |
| 9 | 两窗口同时变更 | A: add(P)；B: add(Q) | Host `mutating` 全局单飞：后到者 409/`ERR_PROJECT_BUSY`；快照最终含 P、Q | 各自按最新快照 | 不得 drop 任一 |
| 10 | 根降级与重连 | A: 根不可用 → Host 降级；B: 断线重连 | key 变化 → 重连后快照 unknown 或新 key | 重连成功前不允许 | 不允许 |

> 表里"允许"指"可以调用 writer"；最终是否真的写由 `planMarkSet` 的 `alive` 与预算决定。
> **关键**：`partitionMarks` 在 `alive.kind === 'trusted'` 时，`ids` 之外的项目标记进
> `drop` 桶（`unsaved-mark-plan.ts:247`、`:256-258`）；只有 `unknown` 才进 `deferred`
> （`:260`，随后整份计划被拒）。这解释了为什么"伪造的可信空集"（D1）是破坏性的：
> 它把 `deferred` 变成了 `drop`。

---

## 11. 失败与恢复策略

1. **一次触发一次核验**：连接、添加、移除、resync 各自在结束点核验一次；
   失败即 unknown，**不自动重试**（避免用重试掩盖不确定性）。
2. **mutating 不重试**：`mutating:true` 只是"等一下"，等的是**该操作自己的完成事件**
   （它结束时会触发下一次核验），不是定时轮询。
3. **恢复条件**：下一次成功快照、或下一次成功的 `connectWorkspace`。
   两者都会把 unknown 覆盖为 verified。
4. **写入门禁联动**：unknown 期间 `gate` 不必额外合上——`aliveForWrite` 已经
   让 marks 走 `alive-unknown` 拒绝路径；V1 快照写入仍按原有 key 逻辑进行
   （本轮不改变这一点）。
5. **绝不**：把 unknown 当"空集合"、把失败当"项目已移除"、把旧 verified 留着继续用。

---

## 12. 预计修改文件与改动范围

| 文件 | 改动 | 估计 |
|---|---|---|
| `apps/server/src/server.ts` | 新增 `GET /api/workspace/state`（只读，同步取 list+key+revision+mutating） | +18 行 |
| `apps/shell/src/client/client-api.ts` | `workspaceSnapshot(): Promise<WorkspaceSnapshot>`；**非 200 / 形状不合法一律 throw**；demo 客户端返回 `unsupported` | +30 行 |
| `apps/shell/src/state/verified-projects.ts`（新增） | 纯状态机 + 快照校验（`isWorkspaceKey`、数组形状、mutating） | +70 行 |
| `apps/shell/src/state/DocumentActionsContext.tsx` | 用状态机替换 `verifiedProjects` ref；`connectWorkspace` / add / remove / resync / switchMode 五处接上核验 | ±40 行 |
| `apps/shell/src/state/unsaved-mark-runtime.ts` | **不改**（`aliveForWrite` 已够用；仅把 `VerifiedProjects` 注释更新指向新状态机） | 0-3 行 |
| `tests/suites/132-*.test.ts`（新增） | 状态机单测 + 并发矩阵（用假 client 精确驱动时序） | +300 行 |
| `apps/server` 既有测试 | 新端点：200 形状、legacy 404、空工作区 key=null | +60 行 |

**明确不改**：`project-runtime.ts`（revision 语义、downgrade）、V1 存储协议、
marks 顺序、896 KiB、正文保存链、Suite 126–131。

---

## 13. 风险与兼容性

| 风险 | 说明 | 缓解 |
|---|---|---|
| 新端点扩大攻击面 | 只读、无路径泄漏（沿用 `ProjectSummary`） | 与 `/api/projects` 同级鉴权；不返回 root/token |
| 空工作区语义 | `key:null` 会让"空工作区"永远 unknown | 明确接受（现状即如此）；若产品要求"空工作区也能清理标记"，需另行设计 ∅ 摘要，风险高 |
| Legacy / 静态模式 | 无 runtime → 404 | Shell 侧保持 unknown（现状） |
| 旧 Host + 新 Shell | 端点 404 → unknown → marks 全部暂停 | **兼容但降级**：需在发布说明中写清"marks 通道需要新 Host"；或提供 `listProjects` + `workspaceKey` 的**降级路径**（方案 C），但必须禁止 key=null 登记 |
| 新 Shell + 旧 Host 的破坏性 | 若误用 C 且允许 null，会重现 D1 | 状态机硬性规则：`key` 必须 `isWorkspaceKey` 通过 |
| 快照开销 | 每次 `list()` 会 `inspect()` 每个项目根（同步 fs） | 与现有 `/api/projects` 同量级；一次调用替代两次请求 |
| 竞态残留 | 快照后、写入前身份再变 | `aliveForWrite` 的 key 比对兜底（现状）；写入记录挂在旧 key 上 → 下次启动不匹配（非破坏） |
| 测试夹具 | 现有很多用例用 `listProjects/workspaceIdentity` 双请求 | 新方法独立，旧方法保留，夹具不必大改 |

---

## 14. 后续实施任务拆分

| 任务 | 内容 | 依赖 |
|---|---|---|
| **3E-1（Host）** | 新增 `GET /api/workspace/state`；契约测试（multi/legacy/空/mutating） | 无 |
| **3E-2（Client）** | `workspaceSnapshot()`；失败必须 throw；demo 返回 unsupported | 3E-1 |
| **3E-3（Shell 状态机）** | `verified-projects.ts` + Suite 132 单测（状态转移、不变量 1–5） | 3E-2 |
| **3E-4（接线）** | `connectWorkspace` / add / remove / resync / switchMode 五处接核验；删除 `:1085` 旧登记 | 3E-3 |
| **3E-5（并发矩阵）** | Suite 132 补齐 §10 十项（假 client 精确控制时点） | 3E-4 |
| **3E-6（客户端输入健壮性）** | `listProjects()` 的 `404/非数组 → []` 修正（改成 throw 或返回 `{ok:false}`）；先加红测 | 可独立，优先级高（D1 直接受害者是界面列表，不只是 marks） |

> 3E-6 与 marks 无关但同源：界面把"列表读取失败"显示成"没有项目"本身就是一次
> 误导。建议与 3E-1 并行。

---

## 15. 已验证事实 vs 待实验事项

### 15.1 已验证（本轮读代码、核对行号，可复查）

1. `createWorkspaceStore` 无关；本条针对 Host —— `list()` / `workspaceKey()` 均为
   同步函数，且都读同一个 `entries`（`project-runtime.ts:829-832`、`:978-994`）。
2. Host 是单进程单 `createServer`，无 cluster/worker（`server.ts:4150`）。
3. `/api/health` 与 `/api/projects` 是两个独立请求，响应中无关联字段
   （`server.ts:1801-1811`、`:2064-2078`）。
4. `workspaceKey()` 在 `entries.size === 0` 时返回 `undefined`，`/api/health` 因此
   **省略**该字段（`project-runtime.ts:978-979`、`server.ts:1810`）。
5. `listProjects()` 把 404 与非数组响应映射成 `[]`，**不抛错**
   （`client-api.ts:1354-1359`）；`request()` 吞掉 JSON 解析失败（`:1049-1054`）。
6. `workspaceIdentity()` 对非 200 / 非 `APPLIED` **抛错**（`:1334-1344`）。
7. `revision` 只在 4 处递增（`:809`、`:1046`、`:1067`、`:1140`），
   `downgrade()`/`denyEntry()` **不递增**（`:533-546`）。
8. `revision` **没有任何 HTTP 出口**（`server.ts` 全文只有 `:130` 类型与 `:1086` 文档 revision）。
9. `summaryOf` 把 `QUIESCING`/`REMOVING` 映射为 `READY`（`:817-826`），因此移除
   进行中的项目在列表里仍显示为可用。
10. `loadWorkspace` 的读取顺序是 key → list → 逐项目 listTree（
    `workspace-load.ts:158`、`:234`、`:250-256`），且每个项目加载后都会
    `refreshProjectStatuses` 再次覆盖 projects（`:334`）。
11. `verifiedProjects` 全仓只有一处写入（`DocumentActionsContext.tsx:1085`），
    条件为 `loaded && loaded.workspaceKey`。
12. `switchMode('live')` 直接调用 `loadWorkspace`（`:2357`），不经过 `connectWorkspace`。
13. `removeProject` 成功路径**不重新拉取** `/api/projects`；`listProjects` 只在
    结果未知分支使用（`remove-project.ts:215-217`、`:174-179`）。
14. `add-project.ts` 的 `settleApplied` 在同一作用域内先后拿到 Host 列表
    （`:210-214`）与 key（`:239-242`），但两者之间隔着 `loadRoot`（`:232-238`）。
15. `partitionMarks` 在 `alive.kind === 'trusted'` 时把 `ids` 之外的项目标记放入
    `drop` 桶（`unsaved-mark-plan.ts:247`、`:256-258`），`unknown` 才放 `deferred`
    （`:260`）——因此"可信空集"必然导致项目标记被删。
16. `aliveForWrite` 的 trusted 判据是"key 相等 ∧ ids 集合完全相等"
    （`unsaved-mark-runtime.ts:104-106`）；`planMarkSet` 在 `deferred > 0` 时拒绝
    （`unsaved-mark-plan.ts:417-419`）。

### 15.2 待实验 / 需在实施任务中验证

| 编号 | 事项 | 为什么现在不能断言 |
|---|---|---|
| E1 | "同步块内两次调用之间不会有其它请求插入" | 依据 Node 单进程单线程模型与 `createServer` 单实例；**未写测试证明**，应在 3E-1 用一个并发测试钉住（同时发 `/api/workspace/state` 与 `/api/projects/remove`） |
| E2 | `refreshProjectStatuses` 在 `loadWorkspace` 循环中改写 projects 的**最终值**是否可能比 key 新很多 | 代码路径清楚，但"差多少次/多大窗口"需实测 |
| E3 | 根降级后 `workspaceKey` 的变化是否**必然**发生（`refreshEntry` 的 catch 分支） | `workspaceKey()` 外层有 `try/catch` 返回 `undefined`，降级与异常两种路径的区分需实测 |
| E4 | 两个窗口同时 add 的 HTTP 层表现（409 还是排队） | `mutating` 是全局标志，第二个请求会拿到 `ERR_PROJECT_BUSY`（`:1005`），但客户端如何呈现未测 |
| E5 | 新端点在 Legacy/静态模式下返回 404 是否与现有客户端"404=空列表"习惯冲突 | 新方法将独立实现（throw），但需确认没有共用 `request()` 的降级逻辑 |

> 以上 E1–E5 都标注为"未验证"，本文档中任何依赖它们的结论均已就地标注。
> （原 E2「plan 对未知项目是 drop 还是 carry」已在收尾复核中确认，见 §15.1 第 15 条。）

---

## 附录 A：与既有任务的关系

| 任务 | 结论如何被本设计使用 |
|---|---|
| TASK-3C（运行时接入） | `verifiedProjects` 的唯一写入点与 `aliveForWrite` 判据来自此处 |
| TASK-3D（§6 D2 只读评估） | 本轮把它升级为完整的契约设计与状态机；D2 的"最小修复"被方案 A 取代 |
| TASK-3D-R1 | 与身份无关；不影响本设计（存储侧双阶段写入） |
| TASK-4 / TASK-7 | 启动发现与迁移推进仍独立；本设计不依赖它们，也不阻塞它们 |
