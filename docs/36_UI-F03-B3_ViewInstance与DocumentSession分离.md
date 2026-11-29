# UI-F03-B3：ViewInstance 与 DocumentSession 分离

**状态**：已实现（等待独立复审）
**前置**：UI-F03-A-R4（`1cfd48d`）、UI-F03-B1（`22dd831`）、UI-F03-B2（`ad50b5e`）
**本轮基线**：`ad50b5ed9145ab45d2f2c36a1997467d15f96f6b`

---

## 1. 要解决的问题

B2 把"组"建成了真身份（`LayoutTree → ViewGroup → DocTab`），但同一份 `DocTab`
只有一个 `viewId`。当左右两个窗格显示同一份文档时：

- 两个组共用**同一个 Host View** —— 关左边，右边跟着失效；
- 关标签只关掉一个 View，另一个继续在 Host 里活动，Shell 以为关了；
- Host 的"项目还有活动编辑会话"门禁因此永久拦住改名/移动。

这不是"UI 少画了一个窗格"，而是状态模型缺一层：文档与会话是**一份**，视图必须是**多份**。

## 2. Host 的真实契约（实测，不是假设）

| 项 | 结论 | 依据 |
|---|---|---|
| 同 `resourceId` 多次 `openSession` | **同一个** `sessionId`；每次生成**新的** `viewId`；`session.views` 是 `Set` | `packages/document/document-service.ts:331-458` |
| 缓冲 / revision / dirty | 全在 `Session` 上，与视图数量无关 | 同上 `applyEdit` / `save` |
| `closeView(viewId)` | 只移除**这一个**视图；仅当 `views.size <= 1 && dirty` 时拒绝（`protectedDirty`） | 同上 `460-484` |
| `/api/close` | 必带 `sessionId + viewId`，先 `requireView(sessionId, viewId)` 核验归属 | `apps/server/src/server.ts:4080` |
| `/api/open` 的 `reclaimPrevious` | 只有**页面恢复**才传；它按 `clientInstanceId + actor + session + resource` 四连回收旧 View | 同上 `3820-3862` |
| Demo 客户端 | `viewId = demo-view:${id}`（**确定性**），`closeDocument` 是空操作 | `apps/shell/src/client/client-api.ts:2632` |

结论：**Host 早已支持"一会话多视图"**，缺的只是 Shell 的记账。Demo 无法提供两个不同的
`viewId`，因此模型只要求"不共用同一个非空 hostViewId"，不要求 Demo 也有两个。

## 3. 数据模型

```
LayoutTree（哪些组在什么位置）
  → PaneNode.groupId
    → ViewGroupState { viewInstanceIds, activeViewInstanceId, mode }
      → ViewInstanceState { viewInstanceId, docId, groupId, hostViewId }
        → DocTab（共享 DocumentSession：buffer / sessionId / baseVersion / revision / dirty）
```

- `tabs` 保留原名但语义收紧为**文档记录**：每个文档一份，绝不为第二个视图复制。
- `DocTab.viewId` 保留为**兼容投影**（该文档最初打开时的 Host View），文档级操作
  （edit / save / readDisk / reload）只需要"一个属于这个会话的有效 View"，因此可以用它；
  **关闭**绝不使用它——关闭走实例。
- 实例身份由调用方注入（`viewInstanceIdOf(groupId, docId)`），模块内无随机数、无时间戳。

### 不变量（`viewInstanceProblems` / `viewGroupProblems` 检查，测试逐条钉住）

1. 键与 `viewInstanceId` 一致；`docId` 非空；`hostViewId` 只能是 `null` 或非空串。
2. **两个实例不得共享同一个非空 `hostViewId`** —— 这条就是本轮消灭的缺陷本身。
3. 同一 (组, 文档) 最多一个实例。
4. 组内实例不重复；活动实例必须属于本组；每个引用都指向真实存在的实例与文档。
5. 组的活动实例必须可见（休眠组拿不到焦点）；`panes` 是投影，不是第二真相。

## 4. ADR：后台 / 迟到响应的 Host View 怎么办

**问题**：异步打开在 Host 里建了 View，响应回来时用户已经切走。若 Shell 不记账，
那个 View 就成了孤儿——它会永久把"该项目还有活动编辑会话"顶在门禁上。

两种安全处理：

- **A. 保留为 ViewInstance**（记录在案、可关闭、可被回收的 keep 列表保护）；
- **B. 立刻释放该 View，只保留文档记录**（下次需要时重新 open）。

**决定：采用 A，并按"发起时的目标组"分组；只有连目标组都没有时才未分组。**

理由：
1. B 释放后会留下"文档开着、但没有 Host View"的中间态，编辑/保存必须再开一次视图，
   等于把一次失败重试藏进用户的下一次输入；而 A 的状态是自洽的（有记录就有主）。
2. A 让"项目还有活动 View"的计数与 Shell 的认知一致，改名/移动门禁不会因为
   "幽灵视图"被永久拦住。
3. 分组归属用**发起时**的 `targetGroupId`，不是响应回来时的 `focusedGroupId`：
   用户切走了，文档仍然落回他当初指的那一格，只是**不激活**——显示不被抢走。

复现路径（`tests/suites/116` B3-E03）：请求期间切组 → 实例记录在发起组、
`activeViewInstanceId` 不变；B3-E01（同文档并发向两组打开）→ 两个 Host View、
一条会话。

## 5. 关闭语义

- **关一格**（`CLOSE_VIEW_INSTANCE`）：只关它的 `hostViewId`，只从它所属组里摘掉；
  若这是该文档的最后一个实例，文档记录一并清理（没有视图的文档记录只会变成幽灵标签）。
- **关标签**（全局标签栏 `closeTab(docId)`）：关闭该文档在**所有**组里的实例。
  逐个关闭、逐个摘除：
  - 先关掉的那些，Host 与 Shell 同时消失；
  - 被 Host 拒绝的那一格（最后一个脏视图）原样保留，**不回滚**已关的，也不删状态；
  - 因此不存在"Shell 以为全关了、Host 还留着一个"的分叉。
- 最后一个脏视图的 `ERR_DOCUMENT_DIRTY` 是结论，不是可重试的错误。
- **R1 补充**：关闭进度**不允许**靠"再读一次状态"判断。Provider 的 `dispatch` 是
  `useReducer`，状态要等 React 提交才可见；同一个文档有两格时，第二轮会再次看见
  已关掉的那一格并发第二次 `close`，Host 回 403（`viewId 与 sessionId 不匹配`），
  于是"关标签"变成一个假失败。现在按 `viewInstanceId` 记账（`handled` 集合），
  与提交时机无关。
- **R1 补充**：Live 标签有未保存修改时，界面在发请求**之前**就拒绝关闭
  （没有 discard 契约）。因此浏览器里走不到 Host 的"最后一个脏视图"分支；
  那条分支由套件 117 F14 用可控 Host 行为钉住。

## 6. V1 恢复兼容（不升级协议）

- `PERSIST_VERSION` 仍为 1，`PersistedPane.tabIndex/mode` 不变，本地存储键不变。
- 每个恢复出来的视图各自获得一个 `ViewInstance`。
- **两个 Pane 指向同一 `docId`** 时：先让 Host 真开第二个 Window
  （`openViewInGroup`），拿到的 `viewId` 记在第二个实例上；开不出来就退化为
  `hostViewId: null`（显示正确、没有第二个 Host View），**绝不复制**第一个 viewId。
- **B2-R2（休眠 secondary）**：单视图快照里 `panes.secondary.tabIndex` 可能是非空的
  （那是合并前留在右窗格的东西）。既然 V1 已经写下来了，恢复时把它放回**休眠组**：
  不可见、拿不到焦点，但重新分屏时原样回来。没有新增任何持久化字段。

## 7. 已知限制

1. `DocTab.viewId` 仍存在（兼容投影）。所有关闭路径已改为走实例；但它是"可以误用"的
   字段，B4 接多窗格 UI 时应移除，改为 selector。
2. ViewGroup 仍只映射两个保留身份（`legacy-group:primary` / `secondary`），
   更多组的旧 UI 表达尚未定义。
3. 同文件的两个 View 共享同一个 `DocumentSession`：滚动位置、光标等**视图局部状态**
   仍由组件自己管，没有进状态模型。
4. Demo 模式没有真实 View 生命周期，"两个视图"在 Demo 下只是两条记录。
5. 浏览器验证见 §8：只覆盖"打开 → 分屏第二格 → 编辑保存 → 单视图 → 关标签"这条
   主干，多窗口拖动、快捷键等交互仍未覆盖。

## 8. R1 生命周期闭环（审查 A–E）与真实浏览器复验

### 8.1 五项缺陷对应

| 缺陷 | 症状 | 现在 |
|---|---|---|
| A | 文档已开着时向另一组打开，只建 pending 实例，返回"成功" | `openInGroup` 真开第二个 View 并绑定；并发同组单飞；绑不上就明确失败 |
| B | 迟到响应不看自己的 `sessionId`、不看文档是否已关闭重开 | `captureOwnership` 五元票据 + `verifyOwnership` 逐项核验；不通过就按响应**自己的**身份释放，失败留痕 |
| C | 关闭期间新绑上来的实例被漏掉；旧响应删掉被替换的新实例 | `closingDocs` 拦截新绑定；`closeOne` 捕获身份、响应回来再复核；关闭整份按身份记账 |
| D | `DocTab.viewId` 被当成 View 权威 | 降级为投影；实例表是唯一来源；退役表拒绝复活 |
| E | 没有统一不变量 | `viewLifecycleReport`：重复 View、活动实例越组、待清理项被引用、pending 假成功 |

### 8.2 两个只有真实浏览器才暴露的缺陷

两个都是同一个根因的两种表现：**把 React 的 `dispatch` 当成同步可见**。
测试里的 store 是同步的，所以 116/117 全绿；真实 `useReducer` 要等提交。

1. `bindOnce` 绑定后立刻 `getState()` 复核，读到旧状态 → 判定"绑定被拒" →
   把刚建好、已经绑上的 Host View **释放掉**。界面两份、Host 一份，之后那次
   关闭必然 403。
2. `closeDoc` 每轮靠"再读一次状态"判断还剩几格 → 同一个 View 被关两次。

修法：用**纯 reducer 投影**（`workspaceReducer(state, action)`）取"这个动作会产生
什么状态"，以及按 `viewInstanceId` 记账。两者都与渲染时机无关。
回归用例：F21（不得误释放）、F22（不得重复关）；变异 M-R8/M-R9 各自咬住。

### 8.3 证据

- 套件 117：22 例（F01–F22），覆盖 A–E 与上面两个时序缺陷。
- 变异：10/10 被咬住（`docs/evidence/ui-f03-b3-r1/mutation-report.txt`），
  每次改完都用 SHA-256 确认逐字节还原。
- 真实 Windows Chrome + 真实 Host：23/23 通过
  （`docs/evidence/ui-f03-b3-r1/browser-verification.json`），
  观察到两次 `open` 共享 `session-1` 且 `viewId` 不同、关整份文档时两个 View
  各被释放一次、切单视图不发任何 `close`。

## 9. R2：生产接线、事务仲裁与同步提交

### 9.1 生产装配（A）

`openInGroup` / `openViewInGroup` 的转发搬到 `workspace-wiring.ts`（纯 TS，可测）。
R1 的缺陷是这两个入口在 Provider 里内联只转发两个参数，`isCurrent` / `activate`
被静默丢掉——夹具传了、生产没传，单测全绿而真实页面从不生效。

两条配套规则：

- **激活资格在响应回来时重新求值**（`activateWhen`）。发起时的布尔值只是"那一刻
  用户在哪一格"，请求期间焦点可能已经切走；拿它当整个请求期间的授权，就是迟到
  响应抢显示。
- **模式代次同步推进**（`arbiter.beginModeSwitch`）。`SET_MODE` 要等 React 提交，
  在途绑定只看 `getMode()` 会在这一拍读回旧值。

### 9.2 文档操作仲裁（B）

`doc-arbiter.ts` 持有三类**同步可见**的状态：关闭事务、保存锁、模式代次。
关闭的编排抽到 `doc-operations.ts`（`closeDocumentInTransaction`）：

1. 事务在**第一个 await 之前**立起（`beginClose`），窗口期内新绑定/新编辑都会被挡；
2. 保存未结束（`isSaving`）不关；编辑队列未刷完（`flush` 失败）不关；
3. Host 拒绝 / 网络失败 / 队列失败都解除事务锁，真实状态与草稿原样保留；
4. 只有 `closed` / `missing` 才清理本地编辑队列（否则草稿会跟着队列一起没）。

`closeTab` 不再有裸删除分支；demo 与 live 走同一条事务路径。

### 9.3 同步提交契约（C）

Provider 的 `dispatch` 现在在**同一拍**把 action 套到 `stateRef` 镜像上，再交给
`useReducer`。同一个纯 reducer、同一个前置状态、同一个 action，因此结果一致；
渲染提交后 `stateRef` 再对齐一次，任何偏差自我修正。

这不是第二套权威：没有独立历史、没有旁路写入，只是把**已经发生的**提交提前到
同一拍可见。它修掉的是浏览器里真实存在的缺陷——恢复时 `applyPanes` 读不到刚
派发的标签记录，第二格绑定直接 `ERR_DOCUMENT_NOT_FOUND`，双窗格快照恢复因此
只剩一个 Host View（套件在同步 store 上永远看不到）。

关闭结论同时核对**投影**（我们自己派发的动作）与**真实状态**（别处新绑上来的
实例），并检查 `REMOVE_DOC_RECORD` 是否真的生效（被拒绝时返回
`ERR_DOC_RECORD_KEPT`，不宣告成功）。

### 9.4 关闭顺序

先关**真的绑了 Host View** 的格子，pending 的最后处理。反过来的话：pending 那格
会立刻从状态里摘掉，界面先变空；紧接着某一格被 Host 拒绝、事务中止，用户就看到
"文档没了、草稿还在标签里"的中间态。

### 9.5 证据

- 套件 118（E01–E13，13 例）；116/117 全部保留（26 + 22）。
- 变异 8/8 被咬住（`docs/evidence/ui-f03-b3-r2/mutation-report.txt`），逐字节还原。
- 真实 Chrome + Host：S1 双窗格快照恢复（两个 View、同一 session）、S2 恢复期间
  用户接管、S4 切模式期间的打开请求、S5 关闭全部后同一 viewId 再关得 403。
  S3（关闭响应延迟期间编辑）与 S6（关闭失败后仍可用）在浏览器里**未取到稳定证据**，
  由 E04 / E12 用真实 Host 覆盖，如实记为 skipped。
- 门禁：`test:p0` 1771 例 / 1769 pass / 0 fail / 2 skipped。

## 10. R3：真实事务契约（编辑队列结论 / 打开代次 / 切换租约 / 单一提交入口）

R2 把生命周期接进了生产，但几处"结论"仍然是假的。R3 只关四个洞。

### 10.1 编辑队列的结论必须被读取（A）

`EditQueue.flush()` 返回 `EditFlushResult`（`ok:false` = 最新草稿没有落到 Core）。
R2 在 Provider 里写成 `queue.flush().then(() => undefined)`——结论被吞掉，队列失败
时关闭照样进 Host，用户看到"关掉了"而 Core 里还是旧内容。

现在 `doc-operations.ts` 用 `settleEditsBeforeClose(queue, draftOf)`：

1. `flushLatest(queue, draft)` 刷队列并核对 `lastSynced` 是否等于目标草稿（必要时
   再提交一次最新缓冲）；
2. 抛错 → `ERR_EDIT_QUEUE_PENDING`；
3. `ok:false` → `ERR_EDIT_QUEUE_PENDING`；
4. 刷新期间又输入（`draftOf()` 变了）→ `ERR_EDIT_UNSYNCED`。

三种都**在进 Host 之前**返回，文档、草稿、队列原样保留。`reloadFromDisk` 用同一把尺子。

### 10.2 打开的"世界代次"（B）

`createDocumentOpener` 新增 `workspaceEpoch()`（Provider 注入 `loadEpoch.current()`），
与 `mode` / `workspaceMode` / `workspaceKey` 一起构成 `OpenWorld`：

| 维度 | 能识别什么 |
|---|---|
| `mode` | Live/Demo 之分 |
| `workspaceMode` + `workspaceKey` | 换根、换项目集合 |
| `epoch` | 三者都回到原值的往返：`Live→Demo→Live`、`A→B→A` |

**首次打开**（记录还不存在，`ViewOwnership` 用不上）与**单飞等待方**各自捕获一份
`OpenWorld`；响应回来先比世界，再走原有的文档归属核验。不匹配就按响应自己的
`sessionId/viewId` 释放。

单飞等待方还补了一条：补绑（`openInGroup`）的 `rejected/failed` **不得**被报告成
打开成功——R2 只 `await` 不看结论，那一格会永远停在 pending。

### 10.3 模式切换租约（C）

`doc-arbiter.ts` 增加 `ModeLease`，`mode-switch.ts` 是它的编排：

```
前置检查（同步）→ 立租约 + 推进模式代次 → 逐格归还 Host View → 全部成功才提交 SET_MODE
```

- 前置检查：有脏草稿 / 保存中 / 关闭中 / 已有租约 → `blocked`，一个请求都不发；
- 租约期间：新打开 `ERR_MODE_SWITCHING`、`beginSave` 返回 false、`beginClose` 拒绝；
- 等待 Host 期间被编辑：**中止**（`ERR_EDITED_DURING_SWITCH`），已归还的 View 用
  `UNBIND_VIEW_INSTANCE` 从实例上摘下（只摘绑定，不删实例、不删记录），脏草稿重新
  排进队列，因此下一次编辑/保存会通过 `ensureHostView` 重新绑定；
- Host 拒绝关闭：同样中止（R2 是记一条待清理项然后继续清空草稿——那正是丢草稿）；
- 任何出口都 `endModeSwitch`。

`editDoc` 在租约期间只更新缓冲、不排队列：排队列会去 `ensureHostView`，在拆除窗口里
再建一个马上就要被拆掉的 View。

### 10.4 唯一的同步提交入口（D）

R2 的镜像活在 `DocumentActionsProvider` 里，而组件直接 `useWorkspace().dispatch`
绕过它——那之后读 `stateRef` 就是上一次渲染的快照。R3 把权威上移到
`WorkspaceProvider`：

- `sync-store.ts`：`getState()` / `dispatch()` / `applied()`，纯 TS、同步可见；
- `WorkspaceProvider`：`dispatch` 先落 store 再交给 `useReducer`；上下文暴露
  `getState`，`state` 只是渲染投影；
- `DocumentActionsProvider` 不再自己维护镜像，`stateRef.current` 是一个**getter**，
  永远指向权威；
- 渲染时**不**把 `state` 反写回 store：那会让一次更早的渲染覆盖尚未提交的事务状态。

`onClosed` 清理编辑队列前先核验 `docLifecycle`：关闭期间文档被关掉又重开时，那条队列
属于**新**文档，删掉它会让新文档的第一批编辑永远不同步。

### 10.5 证据

- 套件 119（E01–E12）；116/117/118 全部保留。
- 变异 9/9 被咬住，逐字节 SHA-256 还原（`docs/evidence/ui-f03-b3-r3/mutation-report.txt`）。
- 真实 Chrome + Host：F1 恢复接管（精确到被挂住那次请求的 viewId，判"释放/归属/待清理"
  恰好命中一个）、F2 关闭途中编辑（草稿保留 + 真实保存 COMMITTED）、F3 关闭失败后
  继续编辑保存并重试成功、F4 有活动 View 时改名被 `ACTIVE_VIEWS` 挡下、全部关闭后通过。
- 门禁：`test:p0` 1783 例 / 1781 pass / 0 fail / 2 skipped。
