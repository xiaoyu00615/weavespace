# UI-F03-B4-R1 证据说明（关闭中断后的 Pending ViewInstance 保留）

分支 `wip/ui-f03-b4-01-close-abort-pending-view`，基线 `c23c097`（R4.1）。

| 文件 | 内容 |
|---|---|
| `verify-b4r1.mjs` | 真实 Windows Chrome + 真实 Host 的 E4 场景，可重跑 |
| `browser-verification.json` | 本轮实际运行结果（15/15） |
| `01-e4-after-save.png` | E4 保存后的画面：窗格仍是 `左 · note.md`、`已与磁盘一致 · 上次保存: COMMITTED` |
| `mutate.mjs` / `mutation-report.txt` | 6 个变异探针与结果（6/6 咬住，逐字节还原） |

## 债务（B3-DEBT-01）

整份关闭期间 Host 释放某个 View 成功后，`closeOne` 立刻派发 `CLOSE_VIEW_INSTANCE`，
实例被从实例表与 ViewGroup 删掉。接着用户输入让事务中止：文档与草稿还在，但那一格
没了——`panes.primary.docId` 变 null、保存按钮随 `activeTab` 禁用，用户必须先点回
标签（重建实例、再开一个 Host View）才能继续。

## 修复

- `closeOne` 新增 `retainInstance` / `commit`：整份关闭成功后派发
  `UNBIND_VIEW_INSTANCE`（实例留成 pending，旧 viewId 进 `retiredViewIds`），
  状态提交走调用方的 `apply`，投影与真实状态来自同一个动作（不再重复派发）。
- `closeDocInternal` 改两段式：逐个释放（成功即 pending）→ 中止则原样返回；全部释放
  成功才把这些 pending 实例整份摘掉并删除记录。判定从"还有没有实例"改为"还有没有
  **绑着 Host View** 的实例"。
- 单格关闭（`closeInstance`）仍然摘掉那一格。

## 浏览器 E4（15/15，全程不点标签）

1. 打开 `note.md`（`view-1`、干净、`/api/edit` = 0）；
2. CDP 在 `/api/close` 的 **Response 阶段**按住：读到的响应体 `{"status":"APPLIED"}`，
   而页面 `Network.responseReceived` 的 close 数仍为 0 —— Host 已关、Shell 未闻；
3. 交付前键入 `E4 关闭途中第一次输入`：缓冲可见、标签转脏、`/api/edit` 仍为 **0**
   （没有拿旧 View 发编辑）；
4. 放行：Shell 收到 APPLIED，关闭因新输入中止；`__wsLifecycle()` 显示
   `instances` 里仍有该实例、`hostViewId: null`、`groupId` 不变；
   窗格 `{"title":"左 · note.md","empty":false,"editor":true}`、`saveDisabled:false`；
5. **不点标签**直接点「保存」：`/api/open` +1（`view-2`）、`/api/edit` 恰好一条且带
   `view-2`、`APPLIED`、`/api/save` 带 `view-2`、`COMMITTED`、标签转干净；
6. 磁盘内容与编辑器缓冲逐字节一致；旧 `view-1` 没有出现在任何 edit/save 请求里；
   `orphanViews` 为空、`report.problems` 为空。

R4.1 的 E3 在同一时序下窗格会变空（必须先点回标签）；E4 是本轮修复的直接验收。

## 变异探针

| 变异 | 改坏的东西 | 咬住 |
|---|---|---|
| M-B4A | 恢复"关闭即删除实例"（忽略 `retainInstance`） | R1-01 / 03 / 06 / 07 / 08 |
| M-B4B | 摘绑时不退役旧 Host View | R1-01 / 06 |
| M-B4C | 摘绑时顺手删掉 ViewGroup 引用 | R1-01 / 03 / 08 |
| M-B4D | 最终关闭不清理 pending 实例 | R1-05 |
| M-B4E | Host 拒绝也当作释放成功 | R1-03 / 04 |
| M-B4F | 迟到响应误删新实例（服务层身份复核 + reducer 归属核对） | R1-10 |

每个变异跑完都按 SHA-256 逐字节还原（`restored=true`）。

**M-B4F 的说明**：它必须同时拆掉两道防线才咬得住——服务层在身份不符时返回
`stale`，reducer 再按 `expectedHostViewId` 拒绝。只拆一道时另一道仍然兜住，这
说明产品有两层保护，而不是 R1-10 没有判别力。报告里按"两处一起改"记录。

## 与既有用例的关系

- 116 的 **B3-D04** 原本断言"关掉的那些已摘除"——它编码的正是这条债务。已按新契约
  改写并加强（两格都在、左格 pending、旧 View 退役、`panes.primary.docId` 仍是文档）。
- 120 的 **D06** 由"实例表清空"改为"留成 pending + 旧 View 退役"。
- 117 的 **F22**、118 的 **E08**（提交尚未落地时不得重复关）一字未改仍然通过——
  判定里的 `handled` 过滤继续排除"已确认释放但状态未提交"的实例。

## 如实记录的边界

- `legacy-close-tab`（裸 `CLOSE_TAB`）不变：它不关 Host View，只记待清理项。
- 单格关闭仍是"摘掉那一格"：把它也改成 pending 会让"关掉这个窗格"失去意义。
- 本轮不动 LayoutTree / ViewGroup 结构、不改 V1 协议、不改 Host 契约。
