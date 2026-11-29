# UI-F03-B3-R3 证据与结论

基线 `4eb96eb`（R2），分支 `wip/ui-f03-b3-r3-transaction-final`。

## 1. 本轮到底修了什么

| 项 | R2 的真实行为 | R3 |
|---|---|---|
| A 编辑队列结论 | Provider 写 `queue.flush().then(() => undefined)`，`ok:false` 被吞掉，关闭照样进 Host | `settleEditsBeforeClose` 读结论 + 核对 `lastSynced` 与当前草稿；三种失败都在进 Host 前返回 |
| B 首次打开代次 | 只比 `mode` 与 `workspaceKey`，`Live→Demo→Live` 与 `A→B→A` 都看不出来 | `OpenWorld`（mode + workspaceMode + workspaceKey + epoch）在同步段捕获；等待方与临时刷新同样适用 |
| B 单飞等待方 | `await openInGroup(...)` 后不看结论，补绑失败被报告成打开成功 | 读 `rejected/failed` 并返回失败；那一格保持 pending |
| C 模式切换 | 裸循环：无租约、`queues.clear()` + `SET_MODE` 清空草稿、Host 拒绝也继续 | `ModeLease` + `mode-switch.ts`：前置检查、租约、逐格归还、失败/编辑→中止并回滚绑定 |
| C7 保存锁 | `arbiter.beginSave(docId)` 返回值被丢弃 | 两处入口都处理返回值，请求在拿锁之后 |
| D 提交入口 | 镜像只在 `DocumentActionsProvider`，组件直连 dispatch 绕过它 | 权威上移到 `WorkspaceProvider`（`sync-store.ts`），`stateRef` 变成指向权威的 getter |

## 2. 关键设计：中止模式切换为什么是"回滚绑定"而不是"回滚状态"

切换期间每一格都要把一个 Host View 还给 Host。Host 一旦 `APPLIED`，那个 View 就真的
没了——这部分**不能**回滚。所以中止时：

1. 对已归还的 View 派发 `UNBIND_VIEW_INSTANCE`（只把实例摘成 pending，不删实例、
   不删文档记录，草稿还在用户眼前）；
2. 把脏草稿重新排进编辑队列（中止期间 `editDoc` 刻意不排队列）；
3. 下一次编辑/保存走 `ensureHostView` 重新绑定。

`SET_MODE` 从未派发，所以工作区身份、标签、缓冲一个都没动。

## 3. 变异（9/9）

`mutation-report.txt`，每项改完用 SHA-256 确认逐字节还原。

| 变异 | 咬住的用例 |
|---|---|
| M-R3A 吞掉 EditFlushResult | E01 / E02 |
| M-R3B 首次打开不看代次 | E03 |
| M-R3C 切换不落租约 | E05 / E06 / E07 |
| M-R3D 忽略 beginSave 结论 | E07 |
| M-R3E 绕过权威入口 | E08 |
| M-R3F 等待方忽略补绑结论 | E04 |
| M-R3G 中止后不回滚绑定 | E06 |
| M-R3H 中止后不重排草稿 | E06 |
| M-R3I Host 拒绝仍继续切换 | E11 |

## 4. 浏览器验证（F1–F4）

`browser-verification.json`。注入点是 CDP `Fetch` 域（只拦 `/api/open` 与
`/api/close`）；状态观测用开发构建里的只读 `window.__wsLifecycle()`
（`import.meta.env.DEV` 为假时不会进产物，不提供写入通道）。

- **F1**：精确取到被挂住那一次 open 的 `viewId`（按 `requestId` 匹配，不靠顺序），
  然后判"释放 / 合法归属 / 待清理"恰好命中一个；若判为释放，再用 Host 直连关一次
  得到 403 交叉验证。窗格标题**不**参与这个判定。
- **F2**：按住 close 请求（Request 阶段），期间真实键入；断言缓冲里有那行字、关闭
  结论真实、随后 `/api/save` 得到 `COMMITTED` 且标签转干净。
- **F3**：`Fetch.failRequest` 制造一次确定性失败 → 文档仍在 → 继续写 → 保存
  `COMMITTED` → 重试关闭 `APPLIED` 且标签与实例清空。
- **F4**：有活动 View 时 `/api/files/rename` 返回 409 且 `blockedBy` 含
  `ACTIVE_VIEWS`；关闭全部实例后同一改名通过（并改回原名）。

## 5. 仍未解决 / 未取证

- 多窗格拖动改比例、快捷键、超过两组分屏仍无浏览器证据（沿用既有记录）。
- 真实 Windows 原生"添加项目"对话框仍未验证（沿用既有记录）。
- `mode-switch` 的中止路径在浏览器里没有做确定性复现（要同时按住 close 并在窗口内
  键入，时序窗口只有几十毫秒）：该语义由 E06 用真实动作编排覆盖，浏览器侧只验证了
  "切换期间的打开被拒绝"（S4 保留在 R2 证据里）。

## 6. 实测事实（`browser-verification.json`，18/18）

| 事实 | 值 |
|---|---|
| F1 被挂住那次 open | `status=APPLIED`，`viewId=view-4`，`sessionId=session-1` |
| F1 该 View 的去处 | `close view-4 → APPLIED`；实例表里没有任何实例持有它；`orphanViews=[]` |
| F1 交叉验证 | 直连 Host 再关一次 → **403 `viewId 与 sessionId 不匹配`** |
| F1 窗格 | `["左 · note.md", "右 · other.md"]`（接管的那份在右格，没被迟到结果顶掉） |
| F2 关闭结论 | **409 `REJECTED` / `ERR_DOCUMENT_DIRTY`**（Host 保护最后一个脏视图） |
| F2 草稿 | `buffer` 含"关闭途中敲进去的一行"，`dirty=true`，`instances` 仍持有 view-2 |
| F2 随后保存 | `200 / COMMITTED`，`dirty=false` |
| F3 关闭失败后 | 标签仍在；保存 `COMMITTED`；重试关闭 `APPLIED`，标签与实例清空 |
| F4a 有活动 View | 改名 `409`，`blockedBy=["ACTIVE_VIEWS"]` |
| F4b 全部关闭后 | 改名 `200 / APPLIED`（返回新的 `contentSha256`），`instances={}`、`orphanViews=[]` |

## 7. 一个只影响复验脚本的坑（记下来避免下次重踩）

`tab.on('Fetch.requestPaused', ...)` 注册的监听器**无法摘除**。第二个拦截器装到同一个
tab 上时，第一个拦截器的处理器仍在运行，并且会对新拦截器挂住的请求执行
`continueRequest`——表现是"我明明挂住了 `view-2` 的 close，请求却照样返回 200，文档
被关掉了"。一开始误判成产品缺陷，加了拦截器自检才发现是脚本自身的问题（现在每个
拦截器都有 `disabled` 开关，`releaseAll()` 时先置位）。
