# UI-F03-B3-R4.1 证据说明（关闭中首次编辑的保存完整性）

分支 `wip/ui-f03-b3-r4.1-close-edit-first-save`，基线 `b770677`（R4）。

| 文件 | 内容 |
|---|---|
| `verify-b3r41.mjs` | 真实 Windows Chrome + 真实 Host 的 E3 场景，可重跑 |
| `browser-verification.json` | 本轮实际运行结果（17/17） |
| `01-e3-after-save.png` | E3 保存后的画面：live、标签干净、`已与磁盘一致 · 上次保存: COMMITTED` |
| `mutate.mjs` / `mutation-report.txt` | 10 个探针（本轮新增 2 个，R4 的 8 个重跑），全部咬住并逐字节还原 |

## 缺陷

`saveTab` 在"这份文档没有编辑队列"时直接返回了一个**假的同步结论**：

```ts
sync: async () => (queue ? flushLatest(queue, buffer) : { ok: true, lastSynced: buffer })
```

而关闭事务期间 `editDoc` 只更新缓冲、**不排队列**；关闭被这次输入打断之后，也没有
任何人补建队列。于是用户在关闭途中敲的那段内容一个字节都没发到 Core，保存却把
Core 里的**旧内容**写进磁盘，还把标签标成干净。

## 修复

`doc-queues.ts` 新增 `syncDraftForSave(...)`，`saveTab` 只认它的结论：

| 现场 | 结论 |
|---|---|
| 已有队列 | `flushLatest(queue, buffer)`（自己核对 `lastSynced === buffer`） |
| 没有队列 + 标签脏 | 按**当前生命周期**新建一条队列，把完整缓冲发到 Core，返回真实 `EditFlushResult` |
| 没有队列 + 标签干净 | 缓冲就是 Core 返回的那一份，没有未同步的编辑（`dirty` 为真时走不到这一支） |

新建的队列登记在同一个 `DocumentQueues` 上，因此 R4 的生命周期隔离照旧生效
（换记录必换队列、关闭收尾只清自己那一代）。失败（抛错 / `ok:false` /
`lastSynced` 与草稿不一致）原样交给 `runSaveFlow`，`saveDocument` 不会被发起。

## 是否"关闭中止后主动重排草稿"

**没有实现**，理由：

1. 保存路径已经能保证正确性（D08 / E3 证明"不需要第二次输入"）；
2. 中止的语义是"用户要关掉这个文档，但输入优先"，此时立刻新建一个 Host View 与
   用户意图相反；下一次真正的需要（保存 / 再次关闭）都会经过同一条队列；
3. 关闭路径上的 `settleEditsBeforeClose` 已经会在真正关之前把队列刷干净，主动重排
   等于把这份工作提前到"用户还没决定"的时刻。

## 浏览器 E3（17/17）

全新干净文件（`note.md`，只此一行），全程零编辑：

1. 打开 → `view-1`、`dirty:false`、`/api/edit` 计数 **0**；
2. CDP 在 **Response** 阶段按住 `/api/close`：读到的响应体是 `{"status":"APPLIED"}`
   ——Host 真的执行了关闭，Shell 还没收到（`Network.responseReceived` 为 0）；
3. 键入 `E3 关闭途中第一次输入`：缓冲可见、标签转脏、`/api/edit` 仍是 **0**
   （第一次输入没有使用旧 View）；
4. 放行 → Shell 收到 `APPLIED` → 关闭因新输入中止：文档记录保留、草稿完整、
   实例表为空（旧 View 已解除绑定）、仍然 **0** 条编辑请求（没有队列）；
5. 重新激活标签（**不输入任何字符**）：实例回到 pending（`hostViewId: null`），
   仍然 **0** 条编辑请求 —— 队列依旧不存在；
6. 点「保存」：`/api/open` +1（绑定 `view-2`）、`/api/edit` 恰好 **1** 条且带
   `view-2`、`APPLIED`、`/api/save` 带 `view-2` 且 `COMMITTED`、标签转干净；
7. 磁盘内容与编辑器缓冲**逐字节一致**；`orphanViews` 为空、`report.problems` 为空。

## 如实记录的限制

- **关闭被编辑打断后窗格会空掉**：那个格子已经被 Host 真正关掉（R2/R3 的既有语义：
  "已经关掉的格子不再回滚"），`panes.primary.docId` 变 null，保存按钮随 `activeTab`
  禁用。真实用户必须先点回标签（激活产生一个 pending 实例，**不产生** Host View），
  才能点保存。这是可用性缺口，不属于本轮"保存完整性"的范围；要修就得在中断时把
  实例回滚成 pending（改动 ViewInstance 模型），建议单独一轮处理。
- E3 的"第一次输入"发生在关闭事务在途时，产品此刻不会排队列（R4 的 C 项纪律）；
  这条路径正是缺陷的入口，也是本轮唯一需要"保存时补建队列"的场景。
