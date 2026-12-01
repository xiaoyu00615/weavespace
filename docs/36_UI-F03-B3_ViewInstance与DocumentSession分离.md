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

> **R4 更正**：这条判据写错了，而且错得必然。关闭成功时文档记录已被删除，
> `docLifecycle[docId]` 那时**不存在**，`?? 0` 得到 0，与事务开始时的序号（≥1）
> 永不相等 —— 原队列永远不被清理。见 §11.1。

### 10.5 证据

- 套件 119（E01–E12）；116/117/118 全部保留。
- 变异 9/9 被咬住，逐字节 SHA-256 还原（`docs/evidence/ui-f03-b3-r3/mutation-report.txt`）。
- 真实 Chrome + Host：F1 恢复接管（精确到被挂住那次请求的 viewId，判"释放/归属/待清理"
  恰好命中一个）、F2 关闭途中编辑（草稿保留 + 真实保存 COMMITTED）、F3 关闭失败后
  继续编辑保存并重试成功、F4 有活动 View 时改名被 `ACTIVE_VIEWS` 挡下、全部关闭后通过。
- 门禁：`test:p0` 1783 例 / 1781 pass / 0 fail / 2 skipped。

---

## 11. R4：队列生命周期与事务中止恢复

R3 把"结论"读进来了，但**收尾**这一步仍然有一批"看起来做了、其实没做"的动作：
关掉的队列没清、清了又误伤新记录、中止之后草稿再也同步不上去。R4 只修这些，
不扩架构。

### 11.1 队列按文档记录登记（A）

`doc-queues.ts` 是新的**队列登记表**（纯 TS，不依赖 React）：

- `ensure(docId, lifecycle, create)`：队列属于自己的那一条文档记录。生命周期换了
  （关闭 → 重开同一个文件）就是另一条记录，必须换一条新队列；
- `settleClosedDocument(...)`：关闭真的完成时的本地收尾，只清理
  `entry.lifecycle === lifecycleAtStart` 的条目。

三条判据都取自"被关掉的那一代"，不看"现在还在不在"：

| 情况 | 队列 | `opener.forget`（编辑代次） |
|---|---|---|
| 正常关闭（记录已删） | 清掉它那一代 | 归还 |
| 关闭途中被重开（新记录） | 只清旧的一代，新队列原样保留 | **不**归还（新记录的在途读取还要靠它） |
| `missing`（另一个入口已关掉） | 只清旧的一代 | 同上 |

为什么不能"无条件删"：新记录可能已经在编辑，删掉它的队列等于让第一批输入永远
不同步。为什么不能"比现在的生命周期"：关闭成功时它已经不存在（§10.4 的更正）。

### 11.2 编辑不再使用正在被归还的 View（C）

R2/R3 的 `editDoc` 在关闭事务期间照样排队列。那时 Host 可能**已经**执行了 close
（只是响应还没回来），于是这次编辑带着一个已经失效的 viewId 发出去，只能拿 403，
队列把 `lastSynced` 留在 `null`。

现在 `editDoc` 对"关闭事务"与"模式切换"用同一条纪律：**只更新缓冲、不排队列**。
缓冲已经落地，关闭事务会看到 `interruptedByEdit` 并保留草稿；旧 View 一次都不会
被用来发编辑。

### 11.3 切换中止的收尾顺序（B）

R3 的 `abort` 是"重排脏草稿 → 返回 → `finally` 里解租约"。而重排会立刻排队列，
队列去 `ensureHostView` 补绑，绑定入口看到租约仍在 → 明确拒绝
`ERR_MODE_SWITCHING`。用户什么都没做错，草稿却永远停在本地。

固定顺序：**回滚实例绑定 → 解除租约 → 重排脏草稿**（并等首次同步的结论）。
`endModeSwitch` 幂等，`finally` 仍会再调一次。

`openNode` 的模式切换判定同时去掉了 `!background` 前缀：启动恢复也是打开，
租约不区分调用者。否则恢复流程会是租约的唯一缺口——用户在一次恢复没走完时
点切模式，剩下的每个后台打开都会在旧工作区里建出一个没人管理的 Host View。

### 11.4 首次同步失败后仍可保存（D05）

`flushLatest` 原来的条件是"这一轮成功过，或曾经同步过"才再提交一次。看起来是
避免无意义重试，实际效果是：队列第一次 apply 失败后（`lastSynced` 永远为 null），
**保存时永远不再尝试**。用户草稿还在编辑器里，点保存只会得到"尚未同步"，只有
再敲一个字符才会产生新的排队项——让用户替代码绕过缺陷。

现在无条件再试一次（最多两轮，失败仍返回 `ok:false`）。于是"解除故障 → 点保存"
就够了，不需要额外输入。

### 11.5 证据

- 套件 120（D01–D07），全部使用真实 `createEditQueue` + 生产 `doc-queues.ts` +
  生产 `closeDocumentInTransaction` / `switchModeInTransaction`；需要磁盘的用例一律
  真实 Host，并以**重新读盘**为最终判据。
- 变异 8/8 被咬住并逐字节 SHA-256 还原（`docs/evidence/ui-f03-b3-r4/mutation-report.txt`）：
  恢复 R3 的清理判据、允许复用旧队列、无条件清队列、租约未解就重排、首次失败不重试、
  后台绕过租约、无条件归还编辑代次、关闭期间仍排队列。
- 真实 Chrome + Host（`docs/evidence/ui-f03-b3-r4/browser-verification.json`，24/24）：
  - E1 编辑 → 保存 → 关标签 → 重开同一文件 → 再编辑保存：关闭 `APPLIED`、重开拿到
    `view-2`（同一 `session-1`，所以**只能**靠生命周期区分）、重开后的 `/api/edit`
    全部带 `view-2` 且 `APPLIED`、保存 `COMMITTED`、磁盘含两代内容；
  - E2 CDP 按住 `/api/close`（`view-2`）后点「演示」：归还途中真实键入 → 模式仍是
    `live`、草稿完整 → 放行后重新绑到 `view-3`、编辑带 `view-3` 且 `APPLIED`、
    直接点保存 `COMMITTED`、磁盘与草稿一致、`orphanViews` 为空。
- 门禁：`test:p0` 1790 例 / 1788 pass / 0 fail / 2 skipped。

---

## 12. R4.1：关闭中首次编辑的保存完整性

R4 把队列的生命周期管住了，但"**队列还不存在**"这件事被当成了"已经同步"。

### 12.1 缺陷

`saveTab` 的同步门禁写的是：

```ts
sync: async () => (queue ? flushLatest(queue, buffer) : { ok: true, lastSynced: buffer })
```

关闭事务期间 `editDoc` 只更新缓冲、不排队列（§11.2 的纪律）；关闭被这次输入打断
之后，实例已摘、记录还在，**没有任何人补建队列**。于是：

1. 用户在关闭途中敲的那段内容，一个字节都没发到 Core；
2. 保存拿到"同步成功"，把 Core 里的旧内容写盘；
3. 标签被标成干净——用户以为保存了，其实丢的是自己刚写的东西。

### 12.2 判据

`doc-queues.ts` 的 `syncDraftForSave(...)`，保存流程只认它的 `EditFlushResult`：

| 现场 | 结论 |
|---|---|
| 已有队列 | `flushLatest`（核对 `lastSynced === buffer`） |
| 没有队列 + 标签脏 | 按**当前生命周期**新建队列，把完整缓冲发到 Core |
| 没有队列 + 标签干净 | 缓冲就是 Core 返回的那一份（`dirty` 为真时走不到） |

第三行不是"伪造 `lastSynced`"：它只在没有任何未同步编辑时成立，而"有没有未同步
编辑"正是 `dirty` 的定义。第一行与第二行都返回队列自己的真实结论，失败原样交给
`runSaveFlow`——`saveDocument` 不会被发起。

新建的队列登记在同一个登记表上，生命周期隔离（§11.1）与关闭清理（§11.1）照旧。

### 12.3 为什么不在中止时主动重排草稿

中止的语义是"用户要关掉这个文档，但输入优先"。此刻立刻新建 Host View 与用户意图
相反；而**所有真正需要同步的时刻**（保存、再次关闭）都会经过同一条队列：保存走
`syncDraftForSave`，关闭走 `settleEditsBeforeClose`。因此不需要第三条补建路径，
也就不会出现"两套队列管理"。

### 12.4 证据

- 套件 120 新增 **D08**（全新干净文件 → 关闭中首次输入 → 中止 → 直接保存）：
  断言新建队列、`applyEdit` 只用新 View、`COMMITTED`、磁盘逐字节等于草稿。
- 变异 10/10（`docs/evidence/ui-f03-b3-r4.1/mutation-report.txt`）：本轮新增
  `M-R41A`（恢复"没有队列就回同步成功"）与 `M-R41B`（脏文档不建队列），都咬住
  D08；R4 的 8 个探针重跑，全部仍然咬住自己的用例。
- 真实 Chrome + Host：E3 17/17（`docs/evidence/ui-f03-b3-r4.1/browser-verification.json`）。
  CDP 在**响应阶段**按住 `/api/close`，读到 `{"status":"APPLIED"}` 而页面尚未收到，
  据此证明"Host 已关、Shell 未闻"的竞态是真实的。
- 门禁：`test:p0` 1791 例 / 1789 pass / 0 fail / 2 skipped。

### 12.5 已知缺口（不在本轮范围）

关闭被编辑打断后，那个已经被 Host 关掉的格子不会回滚，`panes.primary.docId` 变 null，
保存按钮随 `activeTab` 禁用。真实用户要先点回标签（激活只产生 pending 实例，
不产生 Host View）才能保存。要修就得让中断把实例回滚成 pending——那是 ViewInstance
模型的改动，留给单独一轮。

---

## 13. B4-R1：关闭中断后的 Pending ViewInstance 保留（B3-DEBT-01）

§12.5 记下的那个缺口，本轮修掉。

### 13.1 债务

整份关闭期间，Host 释放某个 View 成功后，`closeOne` 立刻派发了
`CLOSE_VIEW_INSTANCE`——实例被从实例表与 ViewGroup 里删掉。随后用户输入让事务中止，
文档记录与草稿虽然保留（§11.2），但**那个格子已经没了**：`panes.primary.docId` 变
null，保存按钮随 `activeTab` 禁用。用户只能先点回标签（重新建实例、再开一个 Host
View）才能继续，而这正是"关闭没能关掉、还把界面弄丢了"的混合态。

### 13.2 契约

| 时刻 | 实例 | 组 | 文档 / 草稿 |
|---|---|---|---|
| Host 返回 APPLIED（事务仍在进行） | **留成 pending**：`hostViewId = null`，`viewInstanceId` / `groupId` 不变 | 引用与 `activeViewInstanceId` 不变 | 全部不动 |
| 事务被编辑打断 | 已释放的保持 pending；未释放的原样绑定 | 不动 | 保留；队列不清 |
| 整份关闭真正成功 | 全部摘除 | 引用清空、活动实例清空 | 记录删除、队列清理 |
| 单格关闭（`closeInstance`） | **仍然摘掉那一格** | 该组引用清空 | 共享记录不动 |

旧 `hostViewId` 一律进入 `retiredViewIds`（`UNBIND_VIEW_INSTANCE` 自带），因此它
不可能被重新挂回任何实例；重新绑定一定是一个**新** Host View，挂回**原实例**。

### 13.3 实现

- `closeOne` 新增两个可选参数：`retainInstance`（整份关闭传 `true`，成功后派发
  `UNBIND_VIEW_INSTANCE` 而不是 `CLOSE_VIEW_INSTANCE`）与 `commit`（状态提交出口）。
  整份关闭传入自己的 `apply`，于是"投影"与"真实状态"来自**同一个**动作——不再出现
  `closeOne` 派发一次、`closeDocInternal` 再派发一次的重复提交。
- `closeDocInternal` 改成两段式：
  1. 逐个释放，成功的实例进入 `handled` 并留成 pending；
  2. 中止 → 直接返回 `blocked`（什么都不清）；全部释放成功 → 先核对"没有实例还握着
     Host View"，再把这些 pending 实例整份摘掉（`keepRecord`），最后删记录。

判定从"还有没有实例"改成"还有没有**绑着 Host View** 的实例"——pending 实例正是
本轮要保留的东西，不能算作"没关完"。真实状态那一侧仍然排除 `handled`：`dispatch`
尚未提交时（F22 / E08 的时序）它们看起来还绑着，但那个 View 已经确认释放。

### 13.4 与既有用例的关系

- 116 的 **B3-D04** 原本断言"关掉的那些已摘除"。它编码的正是本轮要修的债务，
  改名为"已释放的那格留成 pending，被拒的那格原样保留"，并加强为：两格都在、
  左格 `hostViewId === null`、旧 View 进了退役表、`panes.primary.docId` 仍是这份文档。
- 120 的 **D06** 原来断言"实例表清空"，改为"留成 pending + 旧 View 退役"。
- 117 的 F22、118 的 E08 一个字都不用改：它们测的是"提交未落地时不得重复关"，
  判定里的 `handled` 过滤仍然成立。

### 13.5 证据

- 新增套件 **121**（R1-01～R1-10）：pending 语义、窗格不空、部分释放/部分绑定、
  拒绝不动状态、成功时统一清除、旧 View 退役且拒绝重绑、新 View 挂回原实例、
  中止后直接保存（真实 Host + 真实队列）、单格关闭语义不变、迟到响应不删新实例。
- 变异 6/6 被咬住并逐字节还原（`docs/evidence/ui-f03-b4-r1/mutation-report.txt`）。
  其中 M-B4F 需要同时拆掉服务层身份复核与 reducer 的 `expectedHostViewId` 核对——
  只拆一道时另一道仍然兜住，这是**两层保护**，不是测试没有判别力。
- 真实 Chrome + Host：**E4** 15/15（`docs/evidence/ui-f03-b4-r1/browser-verification.json`）。
  CDP 在 `/api/close` 的**响应阶段**按住：Host 已算出 `{"status":"APPLIED"}` 而页面
  尚未收到，此时键入新内容；放行后关闭中止，`__wsLifecycle()` 显示实例仍在且
  `hostViewId: null`，窗格标题仍是 `左 · note.md`、`saveDisabled: false`。
  **全程不点标签**直接点保存：`/api/open` +1（`view-2`）、`/api/edit` 恰好一条且带
  `view-2`、`APPLIED`、`/api/save` 带 `view-2`、`COMMITTED`、磁盘与缓冲逐字节一致、
  `orphanViews` 为空、`report.problems` 为空。
- 门禁：`test:p0` 1801 例 / 1799 pass / 0 fail / 2 skipped。

### 13.6 边界

- `legacy-close-tab`（裸 `CLOSE_TAB` 的旧路径）不变：它不关 Host View，只记待清理项。
- 单格关闭（关闭一个窗格）保持"摘掉那一格"的语义；把它也改成 pending 会让"关掉这个
  窗格"失去意义。
- 本轮不动 LayoutTree / ViewGroup 结构、不改 V1 协议、不改 Host 契约。

---

## 14. B4-R2：单格关闭与编辑请求仲裁（B3-DEBT-02）

同一份文档在两个 ViewGroup 里各有一个 Host View、共享同一个 DocumentSession。
关闭其中一格期间用户继续在另一格写——输入必须被接受，请求必须不碰正在释放的
View，剩下的视图照常工作，关闭/同步/保存的结论都必须是真的。

### 14.1 一段话概括缺陷

"选一个 View"曾经是**一次性查询**：`hostViewIdForDoc` 返回第一个非空
`hostViewId`，不管它是不是正在被关、是不是已经交还给 Host、是不是上一代记录的。
而 `resolveViewId()` 与真正发出 `/api/edit` 之间隔着一次 await（补绑时还隔着一次
网络往返）。于是有三个独立窗口可以踩空：

1. 选中之后那个 View 开始关闭 → 请求带着失效 viewId 出去，403；
2. 关闭正在释放某个 View 时，另一个格的编辑恰好选到了它 → 同上；
3. 关闭方在编辑请求在飞的**中间**把 View 抽走 → 一次正确的请求被自己人打断。

三种都表现为"用户什么都没做错，输入就是同步不上去"。

### 14.2 A：统一的可用 View 选择规则

`hostViewIdForDoc(instances, docId, usability)` 现在按**可用性**选第一个，判据由
`HostViewUsability` 注入（事实来源不在实例表里）：

| 否据 | 来源 | 为什么不能用实例表表达 |
|---|---|---|
| 正在关闭 | 仲裁器 `isInstanceClosing` | 事务是同步立的，等渲染就晚了一拍 |
| 已确认释放 | 仲裁器 `isReleased` | 同上（提交延迟期间实例上还留着 viewId） |
| 已退役 | `retiredViewIds` | reducer 的账，属于持久事实 |
| 不是当前记录 | 文档记录是否存在 | 实例本身不带生命周期 |

`hostViewIdOf` 与 `ensureHostView` 共用同一条规则；补绑时只考虑**没有在关闭**的格子。
绝不回退到 `DocTab.viewId` 这类投影字段（那是兼容字段，不是身份）。

### 14.3 B：请求发出前的仲裁（`edit-dispatch.ts`）

`dispatchEdit(deps, text)` 是纯 TS 的发送器：

1. 归属复核（docId / sessionId / projectId / **生命周期**）——R4 的同一把尺子；
2. `resolveViewId()`（可能补绑）→ 再复核归属；
3. **领使用租约**（`arbiter.beginViewUse`）→ 复核归属 → 复核可用性（**唯一**的
   发送前判据，它到 `applyEdit` 之间只有同步代码）；
4. 不可用就换同一会话的另一个 View，最多两轮（有界）；仍不行抛
   `ERR_VIEW_RELEASED`；
5. Host 拒绝与传输异常原样抛出（带真实 `errorCode`），不重试、不当成功。

关闭方对称：`closeOne` 在发 `close` 之前 `awaitViewIdle`（有界 2s），等不到就
`ERR_EDIT_IN_FLIGHT` 明确拒绝——绝不把正在被编辑的 View 抽走，也不无限期挂在
一次慢请求后面（死锁防线）。

### 14.4 C：没有其他可用 View 时

- **C1（剩余实例是 pending）**：`ensureHostView` 只挑"没在关闭"的格子补绑；
  绑上就用它，绑不上返回 null → 编辑记为真实失败（`ERR_VIEW_NOT_BOUND`），
  草稿留在编辑器里，保存时再试。绝不重新激活用户正在关闭的那一格。
- **C2（最后一个实例）**：`closeInstanceWithinTransaction` 一旦发现这是**最后一格**，
  直接改走 `closeDocInternal`（B4-R1 的两段式整份关闭契约），而不是用一个"单格"
  事务把文档悄悄删掉。Provider 的 `closeView` 在此之前还会走 `syncDraftForSave`
  （没有队列就现建），所以"本地有草稿、Core 还没脏"时也不会被关掉。

### 14.5 D：保存与关闭的双向互斥

`beginSave` 早就拒绝"有关闭事务"；这一轮补上反方向：`beginClose` 现在也拒绝
`ERR_SAVE_IN_PROGRESS`。保存本身在拿到 `saveViewId` 之后领一份使用租约，
`finally` 归还——写盘期间任何关闭都不许拆它正在用的 View。`reloadFromDisk`
共用保存锁，因此同步受益。

互斥是**明确拒绝**（带可读提示），不是"排队等"：`agent` 侧不需要在用户点关闭时
偷偷等待一次写盘。所有事务在成功/失败/拒绝/异常四种出口都解除（`finally`）。

### 14.6 E：关闭失败与在途绑定

- Host 拒绝 / 传输失败 → **不动状态**：实例仍持有原 viewId，`markReleased` 不调用，
  用户可以继续编辑、保存，之后再关（E7 真实浏览器验证）。
- 重复点关闭 → `closingInstances` 单飞，只发一次 close。
- 关闭期间迟到的绑定 → `targetClosing`（事务仍在）与 `targetGone`（**这一格已经
  被关掉**，实例从表里消失）两条判据，命中就按响应自己的 sessionId/viewId 释放。
- 旧关闭响应 → 服务层按 `docLifecycle` + `hostViewId` 复核返回 `stale`，reducer 再用
  `expectedHostViewId` 兜一次（B4-R1 的两层保护不变）。
- 整份关闭的最终清理仍核 `docLifecycle`（`ERR_DOC_REOPENED`），不靠
  `viewInstanceId` 推断"已经释放"。

### 14.7 附带整理

`types.ts` / `workspace-reducer.ts` 里 `UNBIND_VIEW_INSTANCE` 的用途说明改成实际语义：
**Host View 已确认释放、但 ViewInstance 需要保留**（整份关闭中止、模式切换中止、
本轮的"关闭一格成功"）。行为一个字节没变。

### 14.8 证据

- 套件 **122**（R2-01～R2-12，15 例）：可用 View 选择、Host 已关但响应未回、
  在途编辑与关闭、选完到发出之间、pending 补绑、最后一格的草稿保护、被输入打断、
  保存↔关闭双向互斥、Host 拒绝后恢复、迟到绑定/重复关闭/旧响应、以及**托管 Runtime**
  上真实解除 `ACTIVE_VIEWS` 门禁。
  （R2-12 用托管 Host 是有原因的：静态工作区 Host 没有 Runtime，`removalPrecheck`
  与结构变更只会回 501，那样的"通过"不证明任何事。）
- 变异 **7/7** 咬住并逐字节 SHA-256 还原（`docs/evidence/ui-f03-b4-r2/mutation-report.txt`）：
  允许选择正在关闭的实例、删除发送前复核、关闭忽略在途编辑、最后一格绕过草稿保护、
  忽略保存锁、拒绝也当成功、迟到绑定挂回已关闭实例。
- 真实 Chrome + Host：**E5 12/12 / E6 10/10 / E7 7/7**（`browser-verification.json`）。
  - E5：两格共享 `session-1`、各有 `view-1`/`view-2`；CDP 在 `/api/close` 的**响应
    阶段**按住左格（读到 `{"status":"APPLIED"}` 而页面尚未收到）→ 在右格输入 →
    `/api/edit` **一条**、带 `view-2`、APPLIED → 放行 → 左格实例消失、右格保留 →
    保存 COMMITTED 用 `view-2`、磁盘与草稿一致、`orphanViews` 为空。
  - E6：全新干净文件（零队列）→ 按住 close 响应 → 输入 → 中止 → **不再输入**直接
    保存 → `open` +1（`view-4`）、`/api/edit` 一条 APPLIED、COMMITTED、磁盘一致。
  - E7：CDP 让 `/api/close` 返回 500（确定性失败，只发一次）→ 实例仍持有 `view-5`、
    记录还在 → 继续编辑（`view-5` APPLIED）、保存 COMMITTED → 解除故障后重新关闭
    APPLIED，实例与记录都清理。
- 门禁：`test:p0` 1816 例 / 1814 pass / 0 fail / 2 skipped。

### 14.9 已知缺口（不在本轮）

- 生产 TabStrip 只有"关闭整份文档"，没有窗格级关闭按钮；E5 通过 DEV-only 的
  `__wsCloseView` / `__wsOpenViewInGroup`（只转发生产 action，生产构建里被
  `import.meta.env.DEV` 剔除）取证。真正的入口留给 B4-R3/R4。
- 保存与单格关闭是**互斥**而非并行：并发时后到的一方得到明确拒绝。产品上够用，
  但"边写边关另一格"的最优体验需要更细的锁，不在本轮。

## 15. B4-R3-PRE：正式多窗格接入前的安全收尾

正式的多窗格工作区（LayoutTree 驱动的递归分栏）会把"关一格"变成高频操作。在那之前，
`closeView` 这条入口必须先把三件事钉死：**入口不许抢跑**、**单格不许扩大**、
**响应不许串记录**。

### 15.1 缺陷一：入口在事务之外先同步草稿

B4-R2 的 `closeView` 在"最后一格"分支上写的是：

```
快照实例 → 数一遍实例 → await syncDraftForSave(...) → await closeDocumentFlow(docId)
```

那个 `await` 在事务**之前**，于是：

- 保存已经持锁（或模式切换已立租约）时，入口照样先发一次 `/api/edit`——一次在
  `beginSave` 之后到达 Core 的编辑，结论不可信；
- "先同步再关闭"并不保护草稿：同步只是把草稿从 Shell 搬到 **Core**，随后整份关闭
  仍会丢掉**没有保存到磁盘**的缓冲。Host 的脏判据只看 Core 会话，看不见"用户还没
  保存"；
- 判定（"这是最后一格"）与执行（"关整份"）之间隔着一个 `await`，期间多开一格，
  整份关闭就会把新开的那一格一起关掉。

### 15.2 契约：判定一次、原样执行

新模块 `close-view.ts`（纯 TS）把它拆成两步：

| 步骤 | 内容 | 时序 |
|---|---|---|
| `decideCloseView(state, gates, vi)` | 目标实例 → 保存锁 → 切换租约 → 在途关闭 → 剩余格数 → 草稿/模式 | **完全同步**，零请求 |
| `closeViewInOrder(deps, vi)` | 只走判定的那一条路；整份关闭交给 `closeDocumentFlow` | 计划**原样执行**，不再重判 |

四条结论：

1. `missing`：目标实例不在，什么都不做；
2. `refuse`：`ERR_SAVE_IN_PROGRESS` / `ERR_MODE_SWITCHING` / `ERR_CLOSE_IN_PROGRESS` /
   `ERR_DRAFT_UNSAVED`，且**零请求**；
3. `close-instance`：还有别的格，只关这一格的 Host View；
4. `confirm-demo-discard` → `close-document`：最后一格按整份契约关；live 未保存直接拒绝
   （与 `closeTab` 同一策略），demo 未保存走既有 `window.confirm` 确认。

"干净文档走 `closeDocumentFlow`"因此成立：`closeDocumentFlow` 的第一条语句取
`lifecycleBefore`，紧接着 `closeDocumentInTransaction` 在里面**同步** `beginClose`——
事务在第一个 `await` 之前就立起来了，队列刷新发生在事务**之内**。

### 15.3 缺陷二：单格关闭会因实例数变化而扩大

`closeInstanceWithinTransaction` 的两条分支原本都可能越界：

- **最后一格分支**只信 Host 的脏判据。Host 只认识 Core 会话，"改了但没保存"在它
  看来可以是干净的——于是 close 一路通过、记录被摘、缓冲消失。现在这一支先核
  `tab.mode === 'live' && tab.dirty`，命中即 `ERR_DRAFT_UNSAVED`（demo 的丢弃确认在
  入口，底层不再拦第二次，否则确认过的路也走不通）。
- **单格分支**用 `keepRecord: false` 提交。如果在这条 close 的在途期间别的路径把
  另一格关掉了，"剩下的最后一格"恰好就是自己，记录（连同草稿）会被一起删掉。
  现在固定 `keepRecord: true`：多一条没有窗格的标签是 fail-safe 的方向，反过来是
  草稿永久消失。正常形态（还有别的格引用记录）行为不变。

### 15.4 缺陷三：编辑响应只比会话，不比记录

`applierFor` 的回填判据原来是 `{docId, projectId, sessionId}` + revision 单调。
但工作区恢复出来的标签会带着快照里的 `sessionId` 重建记录——"同一个会话"与
"同一条记录"并不等价。新纯函数 `editResponsePatch`（`doc-identity.ts`）加上
**文档生命周期**这一层：`current.lifecycle !== captured.lifecycle` 时一个字节都不写。
判据全部复用既有身份机制，没有新增状态权威。

### 15.5 证据

- 套件 **122** 追加 PRE-01～PRE-06（共 21 例，R2 的 15 例原样保留并全绿）：
  保存锁下零请求、Shell 脏/Core 干净时不丢草稿（入口 + 底层两道）、单格关闭不扩大、
  旧生命周期响应不回填、干净最后一格正常关闭、demo 丢弃确认。
- 套件 **116** 的 B3-D03 按新契约收紧：最后一格的脏草稿由 Shell 自己拒绝
  （`ERR_DRAFT_UNSAVED`，且**零 close 请求**），Host 的 `ERR_DOCUMENT_DIRTY` 由
  套件 122 的 R2-06 / R2-10 继续覆盖。
- 变异 **6/6** 咬住并逐字节 SHA-256 还原：入口忽略保存锁 / 入口忽略 live 草稿 /
  底层只信 Host / 恢复 `keepRecord:false` / 回填不核生命周期 / demo 绕过确认。
- 真实 Chrome + Host：E5/E6/E7 原样复验 + 新增 **E8**（未保存时入口拒绝且零
  `/api/close`；保存后同一入口关闭 APPLIED）。

### 15.6 边界

- 本轮不重建事务管理器：`doc-arbiter.ts` / `doc-operations.ts` 的行为没有改动，
  只是入口不再绕过它们。
- `closeView` 仍是 DEV-only 转发入口；正式窗格关闭按钮留给 B4-R3。
- `keepRecord: true` 的代价是极端竞态下可能留下一条没有窗格的标签（草稿完整、
  可重新打开）。这是有意的取舍。

## 16. B4-R3：递归渲染与多窗格工作区的第一次生产接线

B1~B4-R2 已经把状态模型、实例绑定与关闭事务建齐，但**界面仍然只认两个固定槽**：
`PickerWorkspace` 按 `layout === 'single' | 'vertical'` 渲染两套模板，工具栏读
`state.panes.primary/secondary`、焦点读 `state.focusedPane`。于是三、四窗格的模型
再完整，界面上也只能出现两格；点第三格保存，存的仍是 primary 的文档。

本轮把 `LayoutTree → PaneNode → ViewGroup → ViewInstance → DocTab → Editor/Preview`
这条链真正接到生产组件上，并且**不再扩建事务管理器**（`doc-arbiter` / `doc-operations`
/ `close-view` 一行未改）。

### 16.1 状态权威：三个层次，互不代读

| 层 | 唯一权威 | 派生投影（只读） |
|---|---|---|
| 结构：哪些组在什么位置 | `layoutTree`（递归 PaneNode / SplitNode） | `layout`（'single' / 'vertical'）、`splitRatio`、`panes` |
| 内容：这一格显示什么 | `viewGroups[groupId]` + `viewInstances` | `panes.primary/secondary`、`DocTab.viewId` |
| 焦点 | `focusedGroupId` | `focusedPane`（只有 primary/secondary 两个值） |

新界面的组件只读左边一列。旧投影继续由 reducer 维护（兼容桥，A5），但**不再是
布局或活动文档的权威**：任何旧接口在"非 V1 可表达布局"下都必须明确拒绝，而不是
尽力而为地改一点点。

### 16.2 递归渲染结构（B 项）

`SplitWorkspace` 只剩一条渲染路径：

```
WorkspaceLayoutNode(node)
  ├─ node.type === 'pane'  → GroupPane(groupId)            // 一格 = 一个视图组
  └─ node.type === 'split' → SplitContainer(node)          // 两个子节点 + 一条分隔条
                               ├─ child[0]（flex-basis = ratio）
                               ├─ separator（role=separator）
                               └─ child[1]（flex: 1 1 0%）
```

- **没有"两格模板"**：三格、四格、左列上下再右列左右，都是同一条递归路径的结果；
  组件里没有 `primary` / `secondary` 字样，也没有第二份 `splitRatio` 状态。
- 每个 `SplitContainer` 自己持 `containerRef`，比例按**自身容器尺寸**换算。旧实现
  拿整个工作区的宽度算，嵌套后内层拖动会按外层宽度缩放（"拖一点点，格子跳一大截"）。
- 布局容器统一 `min-width: 0` / `min-height: 0` / `overflow: hidden`，否则 flex 子项
  的默认 `min-width: auto` 会让长行文本把格子撑破。
- 身份：`nodeId`（结构）、`groupId`（内容）、`viewInstanceId`（视图）。**没有任何
  数组下标参与身份判定**。
- 一处真实代价（如实记录）：分割某一格会让它的子树挂到新的 `.ws-split__slot` 下，
  父链变化使 React 重挂载该子树，编辑器因此重建（内容来自 `DocTab` 缓冲，不丢；
  光标回到开头）。要彻底避免，需要把所有可见组平铺渲染再 CSS 定位 —— 归 B4-R4。

### 16.3 通用布局操作契约（A 项）

五个新 action，全部"判定 → 一次性原子提交"，任何一步不成立就**返回同一个 state
引用**（测试用 `assert.equal(before, after)` 钉住，不留半更新）：

| action | 语义 | 关键判据 |
|---|---|---|
| `SPLIT_GROUP` | 在指定组所在的 PaneNode 上分割（左右 / 上下 / 嵌套） | 组必须可见；窗格 < 16；新组身份必须全新 |
| `RESIZE_SPLIT` | 只改指定 `splitNodeId` 的比例 | 落在 UI 区间 0.25~0.75 |
| `COLLAPSE_GROUP` | 收起一格，兄弟提升到父位置 | 至少留一格（`last-pane` 原样返回） |
| `SHOW_GROUP` | 把休眠组放回树 | 组已存在且当前不可见；目标是真实 Pane |
| `SET_GROUP_MODE` | 改一个组的展示模式 | 与"哪个文档在前"无关 |

**身份一律由调用方注入**（`newPaneNodeId` / `newSplitNodeId` / `newGroupId`），
reducer 内没有 `Date.now()`、没有 `Math.random()`：同一条 action 重放必须得到
同一个状态。分配规则在纯模块 `layout-operations.ts` 的 `planSplitLayout` 里：
"现有同类身份的最大数字后缀 + 1"，语义身份（`legacy-pane:primary`）不参与编号。

新窗格的内容策略（C 项）：reducer 只建一个 **pending** 实例（`hostViewId: null`），
内容立刻可见；真正的第二个 Host View 由界面调用生产动作
`bindDocToGroup → openInGroup` 去开。源窗格没有活动文档时，新窗格是空窗格。

### 16.4 休眠组语义（A3 / A4）

"收起窗格"不是"关闭文档"：

- `viewGroups` 与 `viewInstances` **一个字都不动**，只让 PaneNode 从树里消失；
- 该组因此成为**休眠组**：实例集、活动实例、展示模式、草稿全部保留，但拿不到焦点
  （`visibleGroupIds` 是焦点合法性的唯一判据），也不渲染；
- 恢复时 `splitPane` 用**原 groupId** 作为新 Pane 的组，不重新分配身份、不复制实例、
  不发任何 `/api/open`（E11 实测零 open、零 close）；
- 工具栏对有内容的休眠组提供「恢复窗格：<标题>」入口 —— 没有入口就永远找不回来。

### 16.5 焦点与活动文档（E 项）

`focusedGroupId` 是唯一的逻辑焦点身份。点击窗格任意处（`onPointerDown` 落在 section
上）、点标题、或键盘进入都会 `FOCUS_GROUP`。活动文档只有一条取法：

```
focusedGroupId → viewGroups[...] → activeViewInstanceId → viewInstances → docId
```

`DocumentToolbar` 的保存按钮、`TabStrip` 的激活标记、文件树打开的目标组（
`openNode` 缺省目标 = 调用时的 `focusedGroupId`）全部走这一条。E10 实测：四格各开
四份文件，第三格输入后保存，磁盘上只有它自己的文件变化，其余三份逐字节不变。

同一份文档出现在多格时：**一条 DocTab**（缓冲 / 会话 / revision / dirty 唯一）、
**多个实例**（各自 Host View）。E10 实测两个 `viewId` 不同、`sessionId` 相同、
缓冲共享、只有一条记录变脏。

### 16.6 一个必须说清的取舍：编辑请求是"会话级"的

编辑队列按 `docId` 建、按会话选"第一个可用 Host View"（`hostViewIdForDoc`）。
所以在第 3 格输入时，请求可能挂着第 1 格的 `viewId`。这不是凭据伪造：那个 View
确实属于这份文档、属于同一个 `DocumentSession`，内容按会话生效；E10-07 因此断言
"恰好一条请求 + viewId 属于本文档的已绑定实例 + 两格看到同一份缓冲"，而不是
"请求必然用第 3 格的 viewId"。

改成按 `(docId, groupId)` 建队列会同时产生两条对同一会话的写队列，正是本轮明令
禁止的第二套事务管理器 —— 留到 B4-R4 与独立标签栏一起做。

### 16.7 V1 持久化限制（G 项）

本轮**不升级** V1 协议，也不创建 V2。要解决的是"三/四格布局被静默保存成错误旧双
窗格快照"：

- 新判据 `legacyExpressible(state)`（纯函数）四维判断：窗格数 ≤ 2、两格时必须是
  左右且 ratio 在 25~75、焦点必须在可见槽内、**槽外不得有任何带实例的组**；
- 不可表达 → `serializeWorkspace` 返回 `null` → 自动保存与主动 flush 都得到
  `'skipped'`，`localStorage` 里的旧快照**逐字节不变**（E12-04 用原文字节比对）；
- 界面给出明确提示「高级布局 · 暂不支持跨页面恢复」，并把旧布局按钮**禁用**
  （`单视图` / `左右分屏`），不让它们成为"尽力而为"的布局权威；
- 两格槽位改成按**布局树顺序**取（不再按兼容组名），修掉"新界面分屏后右边文档
  刷新不回来"；
- 恢复仍只用完整校验过的 V1 快照；暂停快照写入**不影响**真实文档保存到磁盘
  （E12-06 实测）。

### 16.8 证据

- 套件 **123**（新增 18 例，H01~H18）：分割/嵌套/原子拒绝/内层比例/收起/恢复/
  真实 Host 零 close-open/焦点收敛/第三四格活动文档独立/一文档多 View 共享会话/
  上限与非法目标/不可表达不写快照/无实例记录可复活/迟到绑定不抢焦点/组件结构守卫/
  绑定激活判定/Live 分割必须 pending。
- 套件 **32** 的夹具按"树是权威"迁移（`withPanes()` 用真实 reducer 动作构造状态），
  契约本身一字未变；套件 **113~122** 全部原样通过。
- 变异 **9/11** 咬住并逐字节 SHA-256 还原；2 个如实留作 SURVIVED（见 16.9）。
- 真实 Windows Chrome + Host：**E9**（单→两→左格上下→三→右格再分割→四；每步核对
  真实 LayoutTree 与 DOM 窗格数、几何排列、身份唯一性）、**E10**（四格四文档、
  树打开进焦点组、模式独立、共享缓冲、保存只改自己的文件）、**E11**（拖根分隔条
  不动内层、aria 四件套、25% 夹紧、键盘 2% 步进、收起零 close、恢复零 open）、
  **E12**（不可表达不写快照/刷新回到旧快照/可表达正常写入并恢复）。共 35 项断言
  全部通过，截图与 JSON 在 `docs/evidence/ui-f03-b4-r3/`。

### 16.9 变异验证里两个 SURVIVED（如实记录）

| 变异 | 结果 | 原因 |
|---|---|---|
| M6 新实例直接抄源组 `hostViewId` | SURVIVED | 第二层 `claimHostViewId` 拒绝已被占用的 `hostViewId`，抄过去也被降级为 `null`（纵深防御）。把两层同时改坏（M11）后 H18 立刻失败 —— 说明判据有效，只是有两条路 |
| M9 分割不看窗格上限 | SURVIVED | 冻结模型 `splitPane` / `validateLayoutTree` 自身强制 `MAX_LAYOUT_PANES = 16` 并 fail-closed；reducer 的检查是重复的不变量，不是唯一防线 |

### 16.10 留给 B4-R4 / B4-R5 的明确事项

1. **独立视图组标签栏**（B4-R4）：本轮全局 `TabStrip` 仍是唯一列表，点击把文档激活
   到聚焦组。
2. **编辑请求的窗格级路由**（B4-R4，见 16.6）：需要按 (docId, groupId) 建队列，
   同时保证同一会话的写序不乱。
3. **分割不重挂载编辑器**（B4-R4）：需要平铺渲染 + CSS 定位，替换当前父链变化导致的
   重挂载。
4. **高级布局的跨页面恢复**（B4-R5 → UI-F06）：V2 协议要能编码任意树、组身份与
   休眠组，本轮只做"拒绝有损写入"。
5. **真实 Windows 原生对话框**与多项目并存的布局仍沿用既有边界。

---

## 17. B4-R3 复审修复（REVIEW-FIX / FIX-01 ~ FIX-03；REVIEW-FIX2 / FIX2-01 ~ FIX2-02）

第 16 节交付后由 GPT 独立复审，指出三处"契约模糊或身份错位"。本节只修这三处：
**不重做 R3、不启动 R4、不改冻结模型**（`layout-tree.ts` 一行未改）。

第二轮复审又指出两处收尾问题（**REVIEW-FIX2**），都已在本节内修正，见 17.4（撤回一个
错误的恢复侧推断）与 17.7（补上窗格数量守卫）。为避免误读，本节按"当前有效契约"书写，
被撤回的决定在原地标注。

### 17.1 FIX-01：V1 的两个槽必须是两个逻辑槽位

这是一个**真实缺陷**，不是理论担忧。复现路径：

```
单窗格 → 左右分屏 → 左格保持空白 → 在右格打开 alpha.md → 收起左格
```

此时 `layoutTree` 只剩一个 PaneNode，可见组是**原来的第二格**（新分屏出来的那个组）。
R3 的写法按"布局树顺序"取槽：

```
orderedGroups = listPanes(root).map(p => p.groupId)   // 只剩一个：[group:1]
primarySlot   = orderedGroups[0] ?? 兼容 primary 组    // group:1
secondarySlot = 兼容 secondary 组（若该组存在）        // group:1 —— 就是它自己
```

于是 `panes.primary` 与 `panes.secondary` 写的是同一份文档，`layout` 还写 `'single'`；
`legacyExpressible` 也放行——它当时只看"窗格数、方向、比例、槽外组"四维，**没有"两槽
必须不同组"这一维**。刷新恢复时两侧各建一条实例，两条实例抢同一个 `hostViewId`，
真实 Host 只会给第一格挂上 View，第二格永久 pending。

**根因不是判断写少了，而是"槽位归属"被拆散在两处按位置二次推断**：`legacyExpressible`
判"能不能写"，`serializeWorkspace` 判"往哪写"，两者各算一次 `orderedGroups`，
谁都不对"两槽是不是同一个组"负责。

**修法**：把槽位分配、方向、比例量化、槽外内容四种判据收敛成一个纯函数的返回值。

```ts
planLegacySlots(state: WorkspaceState): LegacySlotPlan | null
// LegacySlotPlan = { primaryGroupId, secondaryGroupId, layout, splitPercent }

legacyExpressible(state) ≡ planLegacySlots(state) !== null
```

`serializeWorkspace` 只消费计划，不再自己排顺序。两条分配规则：

- **两格**（`root` 是 horizontal SplitNode）：左格进 `primary` 槽、右格进 `secondary` 槽，
  `layout = 'vertical'`，比例走 17.3 的量化；焦点必须落在这两格之一；
  **槽外任何带内容的组都判不可表达**（否则"下次分屏显示什么"会被静默丢掉）。
- **单格**：可见组一律进 `primary` 槽。V1 的单视图渲染的就是 primary，位置语义以
  "看得见"为准，**组身份根本不进 V1 记录**（所以测试里不要钉字面量组名）。第二槽按
  优先级取：唯一带内容的休眠组 → 兼容 `secondary` 组（若存在）→ 任意空休眠组 → `null`。
  **带内容的槽外组超过 1 个 → `null`**：宁可这次不写，也不写一个会丢内容的快照。

没有安全映射时返回 `null`，`serializeWorkspace` 直接放弃（旧快照逐字节不变），
而不是"尽力而为"地写一半。

这条函数还有一个**形状前提**：只有 1 个或 2 个窗格才谈得上"能不能被 V1 表达"。
第一版漏了这个守卫，导致三/四格（含全空窗格）掉进单格分支——见 17.7。

### 17.2 FIX-02：递归组件的 React 身份与拖动监听收尾

R3 的递归渲染没给递归节点 `key`。React 因此按**树中位置**复用组件实例：收起左格后，
原来渲染 `pane:2`（charlie）的槽位改为渲染 `pane:1`（bravo），实例被复用，
`Editor` 的 `selectionStart`、滚动位置、`data-*` 标记全都跟着搬到另一份文档上。
这是"内容对了、状态错了"的隐性错误，纯 DOM 文本断言抓不到。

```tsx
<GroupPane      key={node.nodeId} groupId={node.groupId} order={order} />
<SplitContainer key={node.nodeId} node={node} order={order} />
useEffect(() => () => { stopRef.current?.(); stopRef.current = null; }, [node.nodeId]);
```

- `key = nodeId` 是 React 区分"同一节点换位置"与"同一位置换节点"的唯一依据。
  **不能改用 `groupId`**：split 节点没有组，且组身份与结构身份是两套东西。
  **不能用数组下标**：下标恰恰就是"当前位置"，正是要否定的东西。
- 拖动监听的收尾绑在 `node.nodeId` 上：结构变化让实例被复用到另一个 split 节点时，
  依赖变化先跑旧 effect 的 cleanup，把 `pointermove` / `pointerup` 摘掉。否则旧监听会
  继续把比例派发给一个已经不存在的 `splitNodeId`。
- `nodeId` 在 reducer 里是结构身份（分割时新发、收起时随子树消失），所以它既稳定又准确：
  同一节点换位置不变、同一位置换节点必变。

### 17.3 FIX-03：V1 比例是 1% 量化，不是"无损"

R3 只检查 `0.25 ≤ ratio ≤ 0.75`，但 V1 写的是整数百分比。拖动产生 `0.33333`，写下去变成
`33`，恢复成 `0.33`——契约里没写这一步，属于**静默有损**。

| 方案 | 后果 |
|---|---|
| 严格无损（要求 ratio 必须能被整数百分比精确表达） | 拖一次 `0.5 → 0.5033…` 就永久失去布局持久化，等于"能拖的都不能存" |
| **1% 量化（本轮采纳）** | 最多 0.5 个百分点的误差，且可断言、可幂等 |

契约写死为：

```
v1SplitPercent(ratio)   = Math.round(ratio * 100)          // 非有限值 → 25
isV1ExpressibleRatio(r) = 量化出的整数本身落在 25..75 内
恢复                     = percent / 100
```

三个细节：

- **量化结果本身必须落在区间内**，不能"先夹紧再写"。`0.2449` 量化成 `24`，写下去就是
  另一个比例；`0.245` 量化成 `25`，才允许。判据是"量化后的整数在区间内"，
  不是"原值在区间内"。
- **量化必须幂等**：保存 → 恢复 → 再保存，字节完全一致。H20 用 `encodeSnapshot` 的
  字符串比对钉住（`0.3333 → 33 → 0.33 → 33`）。
- 恢复侧仍整体校验快照：`splitRatio` 为 `33.5` 或 `76` 都按无效快照丢弃，
  不让"差一点"的比例渗进来。

这里没有"两边都兼容"的余地：要么承认 1% 量化并写进契约，要么要求严格无损。
含糊保留就是静默有损，正是本轮要消掉的东西。

### 17.4 恢复侧不得推断过滤 V1 快照（原"挡一次历史脏记录"已撤回）

**这一节曾写着相反的决定，第二轮复审后撤回（REVIEW-FIX2 / FIX2-02），这里按当前契约重写。**

第一版修复在恢复侧加过一个推断式守卫：

```ts
// 已删除，不要加回来
const redundantSecondary =
  snapshot.ui.layout !== 'vertical' && secondaryDocId !== null && secondaryDocId === primaryDocId;
```

它的理由是"单视图 + 两槽同文档 = 修复前写下的重复记录，丢弃第二槽"。**这个推断站不住**：

- 两个**不同**的组本来就可以同时打开同一份 Live 文档（16.5 / E10：一条 DocTab、各自独立
  的 Host View）。用户把第二格收起后，那个组变成休眠组，`panes.secondary` 记的就是它——
  文档与第一格相同，但**组、实例、展示模式**都不同；
- V1 记录里只有 `tabIndex` 与 `mode`，**没有任何字段**能区分"历史错误映射"与"合法的同
  文档休眠组"。判断不了就不能丢：丢掉第二槽等于把用户的两格状态压成一格，文档关联与
  preview 模式一起消失。

当前契约分两半：

- **写入端**继续保证"两个槽是两个不同的组"（17.1 的 `planLegacySlots`，FIX-01 的修复
  保持不动），所以以后不会再写出把同一个组写两遍的记录；
- **读取端照字面恢复**，不做任何推断过滤。第二槽落到休眠组，实例允许
  `hostViewId: null`（pending）；真正的 Host View 由生产绑定动作 `openInGroup` 在需要
  显示/编辑时去开，因此**绝不复用**可见组已经占用的那个 View 身份。

代价也说清楚：历史那一版写下的"同一个组写两遍"的记录，现在会被恢复成一个可见组 + 一个
指向同文档的休眠组（多一条 pending 实例）。这是可接受的——休眠组不渲染、拿不到焦点，
用户看到的仍是一格；而误删合法休眠组会丢文档关联与模式，代价大得多。既然数据里没有区分
依据，就只能选"不丢"。

**H21 因此改写了**（契约调整，原因如实记录）：旧断言"单视图里重复的 secondary 槽不产生
第二条实例"只能证明"实例少了不少"，拿不到"这个槽本来该有内容"的证据——它区分不了合法
快照与历史错误记录，守着的其实是一个会丢数据的实现。新 H21 走完整往返：两个不同的组打开
同一份 Live 文档、模式不同（editor / preview）→ 收起第二组 → 写 V1（两槽同一 `tabIndex`）
→ 重新恢复 → 断言可见组与休眠组的文档关联、活动实例、模式都在；共享文档只有一条记录；
只有一个真实 Host View（休眠实例是 pending，不复用身份）；`/api/open` 只发生一次；再把
休眠组放回树、走生产绑定动作拿到第二个 View、编辑并保存到磁盘。

### 17.5 测试与证据

套件 123 现 **22 例**，相对第一轮新增/增强五处：

| 用例 | 内容 |
|---|---|
| **H19**（新） | 单窗格只剩 secondary：两槽必然不同组、第二槽是空休眠组；快照 `primary.tabIndex=0` / `secondary.tabIndex=null` / `layout='single'`；真机恢复后一格、单实例、只 open 一次。**反向场景**：primary 唯一可见、secondary 休眠时第二槽拿到 `tabIndex=1`。**不可表达场景**：两个带内容的休眠组 → `null` |
| **H20**（新） | 1% 量化：`0.3333→33`、`NaN→25`、`0.2449` 不可表达、`0.245` 可表达、往返幂等（字节比对）、`33.5`/`76` 被整体丢弃 |
| **H21**（改写） | 单视图 + 同文档休眠组是**合法状态**：关联/实例/模式都要保住，真实 View 不得复用；恢复的休眠组可正常编辑与保存（17.4） |
| **H22**（新） | 三格空布局、四格空布局、多格里只有第一格有文档 → 一律 `null`；自动保存与 flush 都 `skipped`、原记录逐字节不变；单格与合法左右两格仍可表达（17.7） |
| **H16**（增强） | 不再只看 `children[0]`/`children[1]`：要求 ≥2 处 `key={node.nodeId}`、禁止下标 key、禁止 `key={groupId}`、要求 `[node.nodeId]` 依赖与 `stopRef.current?.()` 收尾 |

浏览器（真实 Windows Chrome + 真实 Host）：E9~E12 全量回归 + 新增四段，共 **60 项断言**
全部通过：

- **E13**（6 项）V1 单窗格方向映射：干净起点 → 左右分屏 → 左格留空 → 右格开 `alpha.md`
  → 收起左格 → 快照 `layout=single`、`primary.tabIndex=0`、`secondary.tabIndex=null`
  → 刷新后一格显示 alpha、单实例、单 Host View、只 open 一次。
  截图 `05-e13-single-pane-restored.png`。
- **E14**（7 项）递归身份：三格三文档（alpha / charlie / bravo）光标各为 5 / 7 / 3，
  给第三格打 `data-probe=keep-bravo` → 收起最左格 → 提升的窗格显示 **charlie**（不是
  alpha）、光标从 0 开始（不是 alpha 的 5）、未受影响的窗格 `data-probe` 与光标 3 都没变
  （没有被重挂载）；随后做"**拖动中途结构变化**"：按下根分隔条并移动（比例真的变了）
  → 在不发 `pointerup` 的前提下用真实按钮 `click()` 收起一格（根节点身份从 `split:1`
  变成 `split:2`）→ 继续把指针推出去 240px → 各层 ratio 一个都没变（旧监听确实被摘掉）；
  最后新的根分隔条仍能键盘 −2%。截图 `06-e14-identity-after-collapse.png`。
- **E15**（4 项）空白多窗格不得覆盖有效快照：干净起点 → 真实点击分屏到**两格空布局**
  （这是 V1 写得出的形状，先 flush 成基线快照）→ 再分割成三个、四个空白窗格 → flush 被
  跳过（`record` 键逐字节不变、不新增键）→ 刷新只回到基线那两格。截图
  `07-e15-multipane-refused.png`。
- **E16**（8 项）同文档休眠组：两个组打开同一份 `alpha.md`（一条记录、两个不同 View）
  → 第二格切预览 → 收起 → 快照两槽同 `tabIndex`、模式 `editor`/`preview` → 刷新后一格
  显示 alpha，休眠组仍记着同一份文档（pending、`mode=preview`）、只 open 一次 → 点
  「恢复窗格」后两格各有真实 Host View（一个源码一个预览）→ 在恢复出来的那格里编辑并
  保存，磁盘内容随之更新。截图 `08-e16-same-doc-dormant-restored.png`。

变异 **11/13** 咬住并逐字节 SHA-256 还原：

| 变异 | 说明 |
|---|---|
| **M12**（新） | 删掉 `panes.length !== 1 && !== 2` 守卫 → **只**咬住 H22 |
| **M13**（新） | 把推断式过滤加回恢复侧 → **只**咬住 H21 |
| M3 / M4 / M7 / M11 | 咬住的用例数随新用例增加（14 / 4 / 3 / 6），说明修复未削弱既有判别力 |

M6 / M9 仍然 SURVIVED，原因不变（同一不变量有三层实现，见 16.9）；M11 继续证明
H18 / H11 的"View 各自独立"断言确有判别力。

全量门禁：`npm run test:p0` **1844 例 / 1842 pass / 0 fail / 2 skipped**；
`npm run typecheck`、`npm run typecheck:apps`、`npm run build:shell`、
`git diff --check`、`git diff --cached --check` 全部通过。

### 17.6 本阶段没做的事

1. **没碰冻结模型**：`layout-tree.ts` 一行未改（`MIN/MAX_SPLIT_RATIO`、
   `V1_MIN/MAX_SPLIT_RATIO`、`MAX_LAYOUT_PANES`、`splitPane` / `mergePane` /
   `setSplitRatio` 全部原样）。
2. **没重做 R3**：递归渲染、五个布局 action、休眠组语义、焦点模型、编辑请求的会话级取舍
   都按第 16 节保留；本节只修身份与契约。
3. **没启动 R4 / V2**：独立标签栏、窗格级编辑队列、平铺渲染避免重挂载、V2 协议仍是
   16.10 的清单。
4. **没动 Host / DocumentSession / 编辑队列 / 事务管理器**，也没动依赖与 lockfile。
5. **仍存在的已知限制**：撤销/重做历史仍跟 `Editor` 实例，重挂载会清掉（与 16.2 的光标
   回开头同源，归 B4-R4 的平铺渲染解决）。

### 17.7 FIX2-01：窗格数量必须显式挡住

`planLegacySlots` 只有"两格"与"单格"两个分支。第一版写完两格分支后直接落到单格，
**没有先把窗格数量挡住**——三个、四个窗格（尤其全是空窗格，或只有第一格有文档）会掉进
单格分支：可见的第一格写成 `primary` 槽、某个休眠组写成 `secondary` 槽，剩下两格的归属
静默消失；而且这份有损快照会**覆盖**存储里原本有效的记录（V1 写入是"成功"的，没有任何
提示）。

判据现在显式写在函数最前面：

```ts
if (panes.length !== 1 && panes.length !== 2) return null;
```

它和"槽外组有没有内容"是两件事：三个**全空**的窗格没有任何槽外内容，但形状本身就是 V1
写不出来的。H22 覆盖三格空布局、四格空布局、多格里只有第一格有文档三种情形，并验证自动
保存与主动 flush 都得到 `'skipped'`、原记录逐字节不变；单格与合法左右两格仍然可表达。
变异 M12 删掉这一行后**只有** H22 变红，说明这条用例是专为这个判据写的。

## 18. B4-R4-01：独立视图组标签栏与单实例操作

第 16、17 节把多窗格**渲染**接上了，但顶部仍然是 S11-UX 时代的那一条全局标签栏：它读
`state.tabs`，点一下就是"切到这份文档"，× 一下就是"关掉这份文档"。在有多个 `ViewGroup`
之后，这两个语义都错了——

- **集合错了**：`state.tabs` 是"工作区里还开着的文档记录"，它既包含**已经在某一格里
  显示的**，也包含**一个视图都没有的**（PRE 的 `keepRecord` 脏草稿、刚关掉最后一格却
  还留着记录、休眠组里的）。把后者画进标签栏，等于让标签栏声称"你看得见它"。
- **操作错了**：`closeTab(docId)` 关的是整份文档（连记录一起），而用户在某一格的标签上
  按 ×，心里想的是"把这一格里的这个视图拿掉"。同一份文档在两个格里同时存在时，
  这两个动作的结果完全不同。

本节把这层拆开：标签栏下沉到 `ViewGroup`，`×` 换成实例级关闭，"整份文档"单独给一个
入口。

### 18.1 唯一来源：一个投影函数，没有第二份状态

标签栏的每一行都由 `apps/shell/src/state/group-tabs.ts` 的 `groupTabRows()` 现算：

```ts
groupTabRows(group, instances, tabs, projects): GroupTabRow[]
```

顺序**严格**来自 `group.viewInstanceIds`（不排序、不按字母、不按文档表顺序），
`active` 严格由 `group.activeViewInstanceId` 决定，`key` 用 `viewInstanceId`
而不是 `docId`。为此还加了三条防御式过滤——组里引用了不存在的实例、实例指向的文档
记录已经不在了、同一份文档在本组出现第二次——三条都只会**少显示**一个标签，绝不虚构。

没有新增任何状态：不建第二份标签集合，不在 `ViewGroupState` 里加 `tabs`，不给
`DocTab` 加 `groupId`。`GroupTabStrip` 是纯展示组件，只读这个函数的结果；组件层用例
H16 用源码静态断言钉住两件事：不得出现 `state.tabs.map/filter/slice`（不许自己遍历
全局表），不得出现 `closeTab(`（`×` 不许走整份关闭）。变异 M1 把 `groupTabRows` 的
遍历换成 `Object.keys(instances)`（模拟"读全局实例表当标签栏"），H01/H02/H08/H11/H13
五条同时变红，说明这条投影不是装饰性的。

同一份文档可以同时出现在多个组的标签栏里——这是**允许**的，因为它是两个视图；但同一
组内 `(groupId, docId)` 仍然唯一（`openInGroup` 的既有不变量 + 上面第三道去重）。

窄窗格不挤破布局：`.gtabs` 是 `overflow-x: auto; min-width: 0; flex: 0 0 auto`，
标签自身 `max-width: 200px` 加 `text-overflow: ellipsis`；`.pane__body` 的 `min-width: 0`
保住了 flex 收缩链，三格并排时每格滚动自己的标签而不是把整行撑出窗口。

### 18.2 激活：六步、两个"不得"

`activateInstanceInGroup()`（`group-tabs.ts`）的顺序是固定的：

1. 先 `gate` 校验：实例存在、`instance.groupId === groupId`、文档记录存在，
   否则返回 `missing`/`rejected`，**不改任何状态**；
2. `FOCUS_GROUP`：把工作区逻辑焦点落到这一格；
3. `ACTIVATE_VIEW_INSTANCE`：**只改这一格**的 `activeViewInstanceId`；
4. 若实例尚未绑定 Host View（`hostViewId === null`），交给生产绑定动作
   `openInGroup(..., { activateWhen })`，绑定完成后由
   `shouldActivateOnBind({ group, expectedViewInstanceId, visible })` 在**响应回来的
   那一刻**再判一次；
5. 已绑定的标签**零请求**（不重开 Host View，`hostViewId` 原样）；
6. 任何一步失败都不回滚已成功的聚焦（焦点是用户意图，不是事务产物），但也不越过
   失败去改活动实例。

两个"不得"：

- **不得改其他组**。变异 M2 让激活把**所有**组的活动实例都改掉，H01/H02/H03/H11/H13/H14
  六条变红。
- **迟到绑定不得抢占**。H15 用真实 Host 的 `holdOpenAt` 制造迟到响应：用户点了 A 格的
  `x`，绑定还没回来又去点 `y`，`x` 的响应回来时 `shouldActivateOnBind` 求值发现
  `expectedViewInstanceId !== group.activeViewInstanceId`，于是只登记 `hostViewId`
  而不改活动标签。E17-06/E17-07 在真实浏览器里复验了"切一格不影响另一格"。

保留的既有语义：文件树里打开文件仍然进入 `focusedGroupId` 那一格；Quick File 的
"离开即清空"没有被标签栏绕开（`GroupTabStrip` 的 label 点击先 `quick.deactivate()`
再激活）。

### 18.3 单实例关闭：`x` 只调 `closeView(viewInstanceId)`

`×` 的唯一动作是 `actions.closeView(row.viewInstanceId)`，它走的是既有事务
`closeViewInOrder()`（`close-view.ts`）→ `decideCloseView()` 五分支：

| 分支 | 条件 | 结果 |
| --- | --- | --- |
| `missing` | 实例或文档记录已不在 | 什么都不做 |
| `refuse` | 最后一实例 + Live 脏草稿（`ERR_DRAFT_UNSAVED`） | 明确拒绝，零请求 |
| `confirm-demo-discard` | 最后一实例 + Demo 模式 + 有编辑 | 走既有确认对话框 |
| `close-instance` | `instancesOfDoc(docId).length > 1` | **只**摘掉这一个实例 |
| `close-document` | 最后一实例且可关 | 走整份关闭事务 |

关键点：

- `removeInstance(groups, viewInstanceId, adoptWhenEmptied?)` 的相邻选择是
  `activeViewInstanceId = remaining[index] ?? remaining[index - 1] ?? null`
  （先右邻、再左邻、越界才置空）；`CLOSE_VIEW_INSTANCE` 这条路径**不传**
  `adoptWhenEmptied`，所以"关掉组内最后一个标签后自动收养别组文档"这条兼容行为
  在新入口上不会被触发——H11 与 E18-04 都验证了右格变空、窗格还在、左格的实例与
  View 身份原样。
- 关闭事务内部一律 `keepRecord: true`（`closeInstanceIn` 的
  `stillReferenced || keepRecord ? state.tabs : filter(...)`），记录由事务末尾单独
  `REMOVE_DOC_RECORD` 决定去留。H08 与 H13 验证"关一格后仍是一条 `DocTab`"。
- Host 拒绝或网络失败**不得误删**：`closeOne` 的失败分支
  `catch { return { status: 'failed', errorCode: 'ERR_STORAGE_IO' } }` 一律不动状态；
  Host 返回非 `APPLIED` 记为 `blocked`，同样不动。H10 与变异 M4（把 `catch` 当作
  `APPLIED`）咬合；E19-06 在真实浏览器里用"把文件换成同名目录"制造 `422 FAILED
  ERR_STORAGE_IO`，标签与草稿都留着。
- 没有复制任何关闭逻辑：`closeView` 本来就是 B4-R3 窗格关闭按钮用的同一个入口，
  本节只是给它加了一个更细的调用点。

### 18.4 三种操作必须长得不一样

| 操作 | 动作 | 改什么 | 入口 |
| --- | --- | --- | --- |
| 关闭此视图 | `closeView(viewInstanceId)` | 组内成员关系（可能连带记录） | 组标签栏的 `×` |
| 关闭整份文档 | `closeTab(docId)` | 文档记录 + 它的**所有**实例 | 「已打开文档」每行的"关闭整份文档" |
| 收起窗格 | `COLLAPSE_GROUP` | 只改 `LayoutTree`，变休眠组 | 窗格头部的既有按钮 |

三个入口在 DOM 上互不重叠（组标签栏里没有 `closeTab`，文档菜单里没有 `closeView`，
H16 双向静态断言），文案也不同名。**不实现**"强制丢弃 Live 草稿"——最后一实例的
脏草稿只有保存或放弃两条路，本轮不新增第三条。

### 18.5 「已打开文档」：文档管理列表，不是第二套标签栏

删掉全局标签栏后，还需要一个"我到底开着哪些文档"的入口。`OpenedDocumentsBar.tsx` 提供
`已打开文档（N）` 按钮与一份下拉列表，数据来自 `openedDocuments(state)`——

- 直接读 `state.tabs`，一个 `DocTab` 一行（**不是**一个视图一行）；
- 每行带所属项目、未保存标记，以及一句位置说明（`describeOpenedDoc`）：
  `没有视图（记录与草稿仍保留）` / `在收起的窗格中` / `在 N 个窗格`（+ `· 另有 M 个收起窗格`）；
- **包含**当前没有任何 `ViewInstance` 的文档，也**包含**只在休眠组里的文档；
- 点一行 = `activateDocument(docId)`：若文档在聚焦组已有实例则激活它，否则走
  `openInGroup` 生产绑定动作把它放进**当前聚焦组**（真的发 `/api/open`，E20-05 实测
  一次且拿到新的真实 `view-12`）；
- **不删**任何无实例记录。这是 PRE 的 `keepRecord` 契约：脏草稿记录可以没有视图，
  但它必须还能被找回来。

变异 M8 让 `openedDocuments` 过滤掉无实例记录，H12 立刻变红。

### 18.6 共享文档契约（本节不动队列）

一份文档 = 一条 `DocTab` + 一条文档级 `EditQueue`。多实例共享 `buffer` / `revision` /
`dirty` / `sessionId` / 保存状态；关掉一个实例不影响其他实例的正文。H13 直接断言
"两个标签同一份文档时，一组只剩一条记录、两边读到的 `buffer` 与 `sessionId` 相同"，
E18-01/E18-02 在真实 Host 上验证"一条 `DocTab`、两个实例、两个不同的 `viewId`"。

**严禁**按 `(docId, groupId)` 建多条竞争写队列——那会让同一份文档有两个 `revision`
来源。编辑请求的**来源实例**精细化路由（同一份文档在两个格里同时编辑时，光标/编辑
归属哪一格）留到 R4-03，本轮不做。

### 18.7 V1 兼容：判据必须分层，且成员关系**不能**进写入守卫

这是本轮唯一一次**主动纠正自己的设计**，值得单独记一段。

V1 快照只有"全局文档列表 + 最多两个窗格的活动文档"，它**没有**表达"某一格里有哪些
标签、按什么顺序"的字段。最初我把这条写进了写入守卫：只要任一组的
`viewInstanceIds.length > 1`，`serializeWorkspace` 就返回 `null`，理由是"这份布局
写不出来，就不要写"。

结果 `npm run test:p0` **31 个失败**。根因是 `s11c-harness.ts` 的 `seedEightTabs` 把
8 份文档开在**同一个窗格**里——按新守卫，"8 标签"的夹具永远写不出快照，套件
32/33/34/35/36 与 116 全线崩（`'有工作区身份时必须能序列化'`）。

再看这三条理由，它们在信息论上站不住：

1. **V1 从来没有承载这个维度**，"不写"并不会保护什么——它销毁不了本来就不存在的
   东西，只是把**本来就写得出来的部分**（窗格形状、比例、焦点、每格活动文档）
   一起丢掉；
2. 代价是"任何开两个标签的窗格**永久**失去布局持久化"，这比"标签成员关系不恢复"
   严重得多；
3. 它与 S11-C 的 `AS-01` / `DR-*` / `IX-*` 契约自相矛盾——那些契约要求"布局可恢复"，
   而新守卫会让一个非常普通的会话直接不可恢复。

所以判据拆成两层，只有第一层进写入守卫：

```ts
// 形状：能不能被 V1 的槽位表达（1 格或左右 2 格）。写入守卫 + 按钮可用性都用它。
export function legacyExpressible(state: WorkspaceState): boolean {
  return planLegacySlots(state) !== null;
}

// 成员关系：每组最多 1 个标签。**只**用于界面披露，不接写入守卫。
export function legacyTabMembershipExpressible(state: WorkspaceState): boolean {
  for (const group of Object.values(state.viewGroups)) {
    if (group.viewInstanceIds.length > 1) return false;
  }
  return true;
}

// 两层的缺口分别是什么，供工具栏分岔文案。
export function legacySnapshotGaps(state): { shape: boolean; membership: boolean } {
  return { shape: planLegacySlots(state) === null, membership: !legacyTabMembershipExpressible(state) };
}
```

**ADR（B4-R4-01 / G-STRICT-GUARD）：三个层次，三份职责**

| 层次 | 问题 | 由谁回答 | 缺口时 |
| --- | --- | --- | --- |
| A 序列化能力 | 能不能产出一份**合法**的 V1？ | `serializeWorkspace()` | 形状写不下 → `null` |
| B 可恢复性 | 这条记录能不能**完整**恢复当前布局？ | `legacySnapshotGaps()`（`shape` / `membership`） | 只作披露与写入许可的输入 |
| C 写入许可 | 允许用它**覆盖**存储里的旧快照吗？ | `isLegacySnapshotWritable()` | 任一缺口 → `false` |

- `legacyExpressible` 仍只回答形状（按钮可用性、reducer 的布局动作守卫）；
- `legacyTabMembershipExpressible` 仍只算"每组 `viewInstanceIds.length ≤ 1`"；
- 写入入口 `serializeWorkspaceForWrite()` **先问 C 再调 A**。序列化器不参与写入策略，
  因此"能写出合法 V1"（A）永远不等于"允许覆盖"（C）。

判据本身是纯函数，不含 IO，也不参与恢复决策；两级缺口同时存在时 `legacySnapshotGaps`
的 `shape` 与 `membership` 都为 `true`，文案取更严重的一档（先说形状）。

`DocumentToolbar` 据此分三档文案，但**标签一律是** `高级布局 · 暂不支持跨页面恢复`，
只有 `title` 说明缺口在哪：

- 形状缺口：`当前布局（三格以上或上下分屏）无法被旧版快照记录：自动保存不会覆盖
  已有的有效快照，刷新后回到上次保存的形状`
- 只有成员关系缺口：`某一格里的多个标签不会被旧版快照记录：这段期间布局改动不会
  覆盖已保存的快照（刷新后回到上次保存的形状），组内标签与顺序也不恢复，这些文档
  会回到「已打开文档」里（记录与磁盘文件都在，可以重新放进来）`

**严格方案 A（产品负责人已批准）的契约**：只要 B 不成立，就不覆盖有效旧快照。
成员关系缺口期间 `flush()` 返回 `'skipped'`，原记录逐字节不变；代价是这段期间新开的
文档不会进入旧版快照（刷新后只能从磁盘重新打开），界面如实披露，不报告"布局已保存"。
完整推导、影响与测试证据见 §18.13。

由此，H14 的结论拆成两句：**序列化能力不变**——组内两个标签时 `serializeWorkspace`
仍非 null、三份文档一条不少、`panes.primary.tabIndex` 指向活动标签、`panes.primary`
只有 `['mode','tabIndex']`、整份记录仍是 8 个白名单字段、不含任何 `viewInstance`、
`decodeSnapshot(encodeSnapshot(x))` 可往返；**写入许可关闭**——`isLegacySnapshotWritable`
为 `false`，`flush()` 得到 `'skipped'`，旧记录逐字节不变。把多余标签关掉后
`gaps.membership` 变 `false`，写入恢复（`tabs.length` 仍是 3，`keepRecord` 不删记录）。

> **证据时效**：E20-07~E20-12 是在**严格策略生效前**（`be86c9f`）采集的，当时组内
> 两标签仍会覆盖快照。严格策略下该分支改为跳过写入，**这批浏览器证据不再代表当前
> 行为**，需要重采（本轮不重跑浏览器，见 §18.13 的验证范围）。

**边界**：不创建 V2，不改 V1 记录格式，真实文档写盘与快照完全无关。形状与成员关系
两种缺口都走"不覆盖"：`serializeWorkspaceForWrite` 返回 `null` → 自动保存与主动
`flush` 都得到 `'skipped'` → 原记录逐字节不变。两者的差别只在披露文案与代价说明：
形状缺口本来就写不出记录；成员关系缺口写得出一份合法记录，但用它会违背 G 项
"不得覆盖有效旧快照"。

### 18.8 专项测试：套件 124（H01–H16）

`tests/suites/124-s11uif03b4r401-group-tabs.test.ts`，16 例，**先红后绿**，全部跑真实
生产 reducer / 生产动作 / 真实 Host，没有复制生产逻辑当替身：

| 用例 | 钉住的判据 | 变异 |
| --- | --- | --- |
| H01 | 集合与顺序只来自 `viewInstanceIds`，两组互不共享；活动标签是**第三**行 | M1 M2 M9 |
| H02 | 三格/四格各有自己的活动标签，焦点只有 `focusedGroupId` 一个 | M1 M2 |
| H03 | 切换只改本组，其他组字节不动 | M2 |
| H04 | 已绑定标签重复激活零 open（真实 Host 计数） | — |
| H05 | pending 标签由生产动作补绑，恰好一次 open | — |
| H06 | 关非活动标签只摘掉那一格 | M3 |
| H07 | 关活动标签按本组相邻顺序（先右后左），越界才置空 | M5 |
| H08 | 同文档两组各一 View，关一格不影响另一格与共享记录 | M1 M3 |
| H09 | 最后一实例脏草稿：拒绝、零请求、草稿与标签都在 | — |
| H10 | Host 不可达：实例/绑定/标签全保留 | M4 |
| H11 | 关最后一个标签留空窗格，不带入别组文档 | M1 M2 |
| H12 | 无实例记录保留在菜单里，可重新激活并真的写盘 | M6 M8 |
| H13 | 两个标签共享 buffer/dirty/会话，一组一条记录 | M1 M2 |
| H14 | 组内多标签：序列化仍合法，但缺口期间不得覆盖旧快照 | M2 M6 M7 |
| H15 | 迟到绑定不抢占用户后选的标签 | M9 |
| H16 | 组件层静态契约（读投影、`×` 走 `closeView`、外壳无全局标签栏） | — |

上表的 M 列**以 `mutations-b4r4-01.json` 的 `failedTests` 为准**（REVIEW-FIX 修正）。
初版文档写错了三处：把 M9 记成"H02 H13"、M6 只记 H12、H14 漏记 M2/M6。实测是
**M9 → H01 / H15**、**M6 → H12 / H14**；M1、M2、M3、M4、M5、M7、M8 的映射不变。

M9 把 `groupTabRows` 的 `active` 改成"永远第一行"（`rows.length === 0`）。

**H02 咬不住它**：H02 里那段"一组两个标签"的场景中，`b` 既是活动标签、又恰好排在第一
位，正确实现与变异输出完全相同（都是 `[b:true, e:false]`）。所以 H02 只能证明"活动
标记不得等于最后一行 / 未激活的标签不得误标"，**不证明活动标签不是第一行**。真正钉住
M9 的是：

- **H01**：三行结果是 `[false, false, true]`，活动标签是**第三**行，取第一行的变异立刻变红；
- **H15**：迟到绑定不得抢占，活动标签是用户后选的那一个（组内第二个），同样不是第一行。

因此不再声称 H02 捕获 M9。H02 中保留这一段仍是有意的（它钉住"未激活标签不得被误标"），
只是其判别力仅限于此。

H16 的第三条断言值得一提：它先在源码里把 `GroupTabStrip` 全部抹掉，再断言不剩任何
`TabStrip` 引用——否则 `GroupTabStrip` 自己会把正则顶真。

**套件 123 的 H16 有一处必要改动**，需要向复审说明：R3 的这条组件守卫原本读
`components/TabStrip.tsx`，而本轮把这个文件删了。改法是把它读的文件换成
`GroupTabStrip.tsx`，并把"必须按 `focusedGroupId` 取活动文档"这条从循环里提到
`DocumentToolbar` 单独断言（`GroupTabStrip` 拿的是 `groupId`，不是焦点）——
**契约是收紧的，不是放松的**：新增 2b 段要求标签集合必须经 `groupTabRows` 投影、
不得出现 `state.tabs.map/filter`、`key` 必须是 `viewInstanceId`、`×` 必须调
`closeView(row.viewInstanceId)` 且不得出现 `closeTab(`。套件 123 的其余全部用例
（含四个布局 action、休眠组语义、递归渲染、焦点模型）一行未改。

### 18.9 真实 Windows Chrome + 真实 Host：E17–E20（36/36 PASS）

脚本 `docs/evidence/ui-f03-b4-r4-01/verify-b4r4-01.mjs`，骨架沿用 `verify-b4r3.mjs`，
夹具 `D:/Workspace/projects/weavespace-test/f03b4r4-01-<RUN>`，端口 HOST 5517 /
APP 5518 / CDP 9417。**所有多窗格都由真实用户动作造出来**，不调用任何 DEV-only 控制
入口；`window.__wsLifecycle()` 只读。

- **E17 三组独立标签栏**（10 项）：一格一标签栏、旧 `.tabs` 在 DOM 里**不存在**、
  右格两标签左格一标签、三格逐项与 `viewInstanceIds` / `activeViewInstanceId` 对齐、
  每格恰好一个活动、三格集合互不相同、点非活动标签只改本组、其他组不变、焦点落该组、
  零 `/api/open`。
- **E18 真实单实例关闭**（6 项）：一条 `DocTab` 两实例两不同 `viewId`、同 `sessionId`、
  只发**一个** `/api/close` 且释放的是右格自己的 View、右格标签栏变空但窗格仍在、
  左格身份原样、仍一条 `DocTab`、随后左格编辑保存 `COMMITTED` 到磁盘。
- **E19 关闭最后一个脏标签**（6 项）：脏标签、`×` 被拒且零 close、提示含"未保存/草稿"、
  保存后写盘、保存后正常关闭留空窗格、制造 `422 FAILED ERR_STORAGE_IO` 后仍脏且 `×`
  继续被拒。
- **E20 无实例文档复活 + V1 保护**（13 项，含 E20-00）：先关左格视图让文档只剩右格 →
  基线快照 → 收起右格只剩休眠组 → 菜单说明"在收起的窗格中" → 点行放回聚焦组真的发
  一次 `/api/open` 拿到 `view-12` → 编辑保存 → 开第三个文件造成组内两标签 → 快照仍含
  全部文档、8 字段未扩张、披露含"组内标签"、两槽指向正确下标 → 刷新后文档一份不少且
  菜单列出全部。

截图 4 张已人工核对：`01-e17-three-group-tab-strips.png`（三格各有标签栏、活动高亮
正确）、`02-e18-close-one-view.png`（右格空状态）、`03-e19-dirty-close.png`、
`04-e20-reactivated-and-v1-guard.png`。

写这条脚本时踩到的两处**脚本自身**的坑，记下来免得下次重犯：

1. E19 结束时故意留未保存草稿，`Page.navigate` 触发 `beforeunload` 原生对话框，
   无头 Chrome 无人点 → 永久阻塞（第一次跑 9 分 19 秒无输出被 kill）。现在注册
   `Page.javascriptDialogOpening` 自动 `accept: true` 并记入 `report.dialogs`
   （实测 1 次），并给每个 CDP 命令加 45s `Promise.race` 超时。
2. E20 一开始拿 `bravo.md` 复验刷新，但它正是 E19 那一步失败保存的文档，同一个 Host
   进程把它留在 `FAILED` + 脏，重开就带回脏状态 → `hadUnsavedChanges: true` →
   按 DR-01 跳过重开。那不是 V1 保护，是 DR-01。改用 E19 没碰过的 `charlie.md`
   之后 36/36 全 PASS。

### 18.10 变异：9/9 BITTEN，逐字节还原

`docs/evidence/ui-f03-b4-r4-01/mutate-b4r4-01.mjs`，每个探针写回后重跑套件 124，
再 `writeFileSync` 还原并核对 SHA-256：

| 探针 | 攻击的判据 | 被咬住 | 状态 |
| --- | --- | --- | --- |
| M1 | 标签集合读全局实例表 | H01 H02 H08 H11 H13 | BITTEN |
| M2 | 激活改所有组 | H01 H02 H03 H11 H13 H14 | BITTEN |
| M3 | 单实例关闭误调整份关闭 | H06 H08 | BITTEN |
| M4 | Host 失败当成成功 | H10 | BITTEN |
| M5 | 关活动标签永远选第一个 | H07 | BITTEN |
| M6 | `closeInstanceIn` 忽略 `keepRecord` | H12 H14 | BITTEN |
| M7 | `legacyTabMembershipExpressible` 恒 `true` | H14 | BITTEN |
| M8 | `openedDocuments` 过滤掉无实例记录 | H12 | BITTEN |
| M9 | `groupTabRows` 的 `active` 取第一行 | H01 H15 | BITTEN |

**映射勘误（REVIEW-FIX）**：本表初版把 M9 记成"H02 H13"、M6 只记 H12，与
`mutations-b4r4-01.json` 的 `failedTests` 不符。现在按 JSON 逐条对齐：M9 实际咬住
**H01 / H15**，M6 实际咬住 **H12 / H14**。JSON 本身未改动，也没有重跑变异（本轮不碰
生产行为）；H02 与 M9 的关系见 §18.8 的说明。

`bitten 9 / survived 0 / broken 0 / allRestored true`。两个探针在写脚本时暴露了
**测试**缺陷而不是生产缺陷，都已修正：

- **M5 首轮 SURVIVED**：H07 三次打开后活动的是最后打开的 `c`，关 `b` 走的是"关非
  活动标签"路径，右邻规则从未触发。修法是在 H07 显式 `ACTIVATE_VIEW_INSTANCE`
  把 `b` 设为活动并断言这个前提（真人点击会让最后打开的标签变活动，所以这是夹具
  没还原真实时序，不是生产缺陷）。
- **M6 首轮 BROKEN-PROBE**：`workspace-reducer.ts` 是 CRLF，脚本用 `\n` 拼锚点匹配
  不上。现在按文件自身 EOL 处理：`text.includes('\r\n') ? '\r\n' : '\n'`。

### 18.11 门禁（全绿）

| 项目 | 结果 |
| --- | --- |
| `npm run test:p0` | 1860 tests / **1858 pass / 0 fail / 2 skipped**（两个既有 skip 原样） |
| 套件 113–124 显式跑 | **246 pass / 0 fail** |
| `npm run typecheck` | 通过 |
| `npm run typecheck:apps` | 通过（shell + server） |
| `npm run build:shell` | 成功（568.43 kB，仅既有 chunk 体积告警） |
| `git diff --check` / `git diff --cached --check` | 均为 0 |
| E17–E20 | **36/36 PASS** |
| 套件 124 | 16/16 |
| 变异 | 9/9 BITTEN，`allRestored` |

> 上表是 `be86c9f` 那一轮的记录。G-STRICT-GUARD 之后：`test:p0` 1866 tests /
> **1864 pass / 0 fail / 2 skipped**，套件 123–125 = 44 pass，新增变异 3/3 BITTEN，
> 详见 §18.13。

### 18.12 修改边界与剩余风险

**没做的**（越界项）：

1. 没有全局视觉重构：只删了 `.tabs*` 那一段，新增的 `.gtabs*` / `.docbar*` 各自成段，
   其余样式未动。
2. 没有跨组拖动排序、没有把标签拖到别的组（`viewInstanceIds` 只由既有动作改）。
3. 没有编辑器平铺渲染重构，没有 `(docId, groupId)` 多队列——编辑请求的来源实例
   路由留 R4-03。
4. 没有重写 `LayoutTree` / `WorkspaceProvider` / `DocArbiter`，没有改 Host API 与
   安全策略，没有创建 V2，没有动依赖与 lockfile，没有合并 `main`。
5. 没开 R4-02。

**剩余风险（如实记录）**：

- `DocumentActionsContext.tsx` 有 CRLF→LF 的 git 告警（仅行尾，无内容变化）。
- `build:shell` 的 >500 kB chunk 体积告警是既有问题，本轮未引入。
- V1 的成员关系缺口只能**披露**，不能恢复：组内两标签以上时刷新后标签成员关系与
  顺序丢失，文档回到「已打开文档」。这是 V1 记录格式的硬限制，要真正解决需要 V2
  （未做）。
- **成员关系缺口期间布局快照整体停更**（§18.7 / §18.13，G 项严格方案 A）：组内两标签
  以上时自动保存返回 `'skipped'`，旧快照不被覆盖——代价是这段期间新开的文档、改过的
  比例/焦点都不进入旧版快照，刷新后回到上次保存的形状，新文档只能从磁盘重新打开。
  这是产品负责人批准的取舍，不是缺陷；要根治需要 V2（未做）。
- 「已打开文档」是下拉菜单，文档很多时只能滚；没有搜索/过滤（任务书不要求）。
- 关闭整份文档时若该文档在多个格子里有实例，会一次性摘掉全部实例——这是
  `closeTab` 的既有语义，本轮未改，但入口换了位置，用户需要重新建立肌肉记忆。
- 真实 Windows 原生对话框（Demo discard 确认）仍只有既有验证，本轮 E19 覆盖的是
  Live 拒绝路径，没有复验原生确认框；**不得列为已验证**。

**REVIEW-FIX 记录（2026-12-01，分支 `wip/ui-f03-b4-04-01-review-fix`）**：

1. 变异映射按 `mutations-b4r4-01.json` 逐条对齐（M6 → H12/H14，M9 → H01/H15），
   §18.8 与 §18.10 同步修正；JSON 与生产代码未动。
2. 明确 H02 **不**判别 M9（活动标签在本场景恰好是第一行），并说明真正钉住 M9 的是
   H01 与 H15；`tests/suites/124` 中 H02 的注释与断言文案同步改为如实描述。
3. §18.7 增加 ADR 两层职责表；H14 的结论改为"成员关系及顺序无法完整恢复，但可表达
   的文档记录与窗格活动文档仍保存"。
4. `DocumentActionsContext.tsx` 中"生产 TabStrip 只有关闭整份文档"的过期注释改为
   当前架构（组内关闭在 `GroupTabStrip`，DEV-only 入口仅供浏览器验证）。
5. 门禁复跑：`test:p0` 1860 tests / 1858 pass / 0 fail / 2 skipped；套件 123+124
   = 38 pass；`typecheck` 与 `typecheck:apps` 通过；`git diff --check` 为 0。本轮
   不改任何生产行为，不重跑浏览器与变异实验（不涉及行为变化），原始证据保留。

### 18.13 G-STRICT-GUARD：成员关系缺口不得覆盖旧快照（方案 A，已批准）

**裁定**：R4-01 独立终审把 G 项判为 **B 类（对契约的合理收窄，需产品负责人批准）**；
产品负责人选择**按字面执行**——只要组内标签关联或顺序不能按既有 V1 契约恢复，
就**不得覆盖有效旧快照**。本节记录这条策略的实现、测试与代价，取代 §18.7 原先
"成员关系照常覆盖"的做法。

**三个层次**（三者不能互相替代，混用就会写出"为了不写而毁掉序列化"的代码）：

| 层次 | 问题 | 实现 |
| --- | --- | --- |
| A 序列化能力 | 能不能产出一份**合法** V1？ | `serializeWorkspace()`（未改） |
| B 可恢复性 | 这条记录能不能**完整**恢复当前布局？ | `legacySnapshotGaps()`（未改） |
| C 写入许可 | 允许用它覆盖旧快照吗？ | **新增** `isLegacySnapshotWritable()` |

**实现**（最小兼容保护，不动格式与树结构）：

```ts
// workspace-persistence.ts
export function isLegacySnapshotWritable(state: WorkspaceState): boolean {
  const gaps = legacySnapshotGaps(state);
  return !gaps.shape && !gaps.membership;   // 任一缺口 → 不许覆盖
}

export function serializeWorkspaceForWrite(state, options) {
  if (!isLegacySnapshotWritable(state)) return null;
  return serializeWorkspace(state, options);
}
```

- 生产装配：`DocumentActionsContext` 的 autosave `snapshot` 改用
  `serializeWorkspaceForWrite`；`createWorkspaceAutosave` 对 `null` 返回 `'skipped'`
  （既有语义），因此**不新增状态、不改 store、不删旧记录**。
- 测试夹具：`s11c-harness` 的 autosave 同步改用同一入口 —— 夹具若继续直接调
  `serializeWorkspace`，测到的就不是生产的真实写入行为。
- `serializeWorkspace` 的返回语义**一个字都没改**：它仍然会为"单窗格三份文档"产出
  合法 V1（`tabs` 三条、`tabIndex` 指向活动标签、8 字段白名单、可往返）。把它改成
  返回 `null` 是最省事但最错误的写法——变异 M3 证明那样会同时打断 `AS-01`~`AS-05`
  与套件 34 的 8 标签序列化契约。

**用户可见后果（如实披露）**：

1. 组内 ≥2 个标签期间，**整份布局快照停更**：形状、比例、焦点、活动文档、新开的
   文档都不进入旧版快照；刷新后回到**上次保存的形状**，这段期间新开的文档只能从
   磁盘重新打开。工具栏显示 `高级布局 · 暂不支持跨页面恢复`，`title` 明确说
   "这段期间布局改动不会覆盖已保存的快照"。
2. **DR-01 的"未确认内容"标记也随之停更**（新发现，必须记录）：记录不写，就不会写入
   `hadUnsavedChanges`。若用户在多标签期间产生未保存修改后直接关掉页面，旧记录里该
   文件仍是 clean，下次启动会**静默重开**它——这正是 DR-01 想避免的情形。旧策略下
   这条标记能写进去，新策略下写不进去。它不是本次实现的 bug，而是严格策略的
   直接代价；根治需要 V2（把成员关系与标记一起表达）或一条独立的、只写标记的通道。
3. 反向的语义仍然成立：真文档保存（`/api/save`）与布局快照完全无关，G-F 用真实
   Host + 磁盘内容证明"布局 skipped 时文档照常保存、dirty 正常收敛"。

**测试**（`tests/suites/125-s11uif03b4r401g-strict-guard.test.ts`，6 例）：

| 用例 | 断言 |
| --- | --- |
| G-A | 有旧快照 + 成员关系缺口 → `flush()` 两次都是 `'skipped'`，记录字符串与 SHA-256 均不变，指针不动，旧记录仍是当初那一份文档 |
| G-B | 没有旧快照 + 缺口 → `'skipped'`，存储里**一个键都不多**（不写半份布局、不写 last） |
| G-C | 单标签、以及"两格各一份" → `'written'`，记录可解码、`tabIndex` 正确 |
| G-D | 三窗格（形状缺口）→ 序列化仍 `null`、`flush()` 仍 `'skipped'`、旧记录逐字节不变 |
| G-E | 缺口状态下 `serializeWorkspace` 仍非 null：三份文档、白名单 8 字段、无 `viewInstance`、往返幂等；同时 `isLegacySnapshotWritable === false` |
| G-F | 真实 Host：缺口期间 `flush() === 'skipped'`，但 `applyEdit` + `saveDocument` 得到 `COMMITTED`，磁盘内容等于新正文，`SAVE_RESULT` 后 `dirty` 收敛为 false、缓冲不清空，再 `flush()` 仍 `'skipped'` |

**既有用例的调整（逐条说明验证的是哪一层）**：

- `124 / H14` 改名为"序列化仍合法，但成员关系缺口期间不得覆盖旧快照"：
  **保留全部序列化能力断言**（A 层），把原来 `flush() === 'written'` 与
  `recordAfter !== recordBefore` 两条**磁盘写入**预期改为 `'skipped'` + 记录逐字节不变
  （C 层）。关掉多余标签后写入恢复，仍断言 `tabs.length === 3`（`keepRecord` 不删记录）。
- `35 / DR-03` 最后一步拆成两段：打开 a.md 后同格两标签 → 断言 `'skipped'`、记录不变、
  标记仍在；收起另一份文档的视图（`keepRecord`）使布局可写 → 断言 `'written'`、
  标记才被清掉。**断言是收紧的**（多了一条"缺口期间不许写"），不是放宽。
- 其余 S11-C 用例（AS-01~AS-05、DR-01/02/04/05、IX-*、套件 34）**未改一行**，
  全部通过：它们的布局在恢复后每格 ≤1 个实例，写入许可为 true。

**变异**（3 个探针，全部 BITTEN，逐字节还原）：

| 探针 | 攻击 | 咬住的用例 |
| --- | --- | --- |
| M1 | 写入许可恒 `true`（只看形状） | H14、G-A、G-B、G-E、G-F、DR-03 |
| M2 | 写入入口绕过许可，直接序列化 | H14、G-A、G-B、G-F、DR-03 |
| M3 | 把成员关系判定塞进 `serializeWorkspace` | H14、G-E、AS-01、AS-02、AS-03、AS-04、AS-05 |

M3 是"错误修法"的反证：一旦让序列化器承担写入策略，五条恢复期契约与 8 标签序列化
一起失效。

**验证范围**：本轮只跑自动化（单测 + 真实 Host）。**没有重跑真实浏览器**：E17–E20
的脚本断言的是严格策略之前的行为（E20-07~12 期望"快照仍含全部文档"），在策略变更后
必然与实现相反；重采证据需要单独一轮（脚本要改断言），本轮不伪造。
