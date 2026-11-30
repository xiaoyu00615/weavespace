# UI-F03-B3-R4 证据说明（队列清理与事务中止恢复）

分支 `wip/ui-f03-b3-r4-recovery-closure`，基线 `8b818f5`（R3）。

| 文件 | 内容 |
|---|---|
| `verify-b3r4.mjs` | 真实 Windows Chrome + 真实 Host 的两个场景（E1/E2），可重跑 |
| `browser-verification.json` | 本轮实际运行结果（24/24） |
| `01-e2-during-switch.png` | E2：归还视图途中已键入、模式仍是 live 的画面 |
| `02-e2-after-save.png` | E2：保存后 live 模式、标签干净、内容落盘 |
| `mutate.mjs` / `mutation-report.txt` | 8 个变异探针与结果（8/8 咬住，逐字节还原） |

## 浏览器场景

两台真实浏览器之外的"注入"只有 CDP `Fetch`：按目标 `viewId` 挂住 `/api/close`。
它是**慢网络**，不是伪造响应——Host 侧真的收到了 close 并真的关掉了那个 View，
只是响应被延迟。

### E1 关闭 → 重开同一真实文件

1. 打开 `note.md`，键入 `E1 第一代内容`，保存 → `COMMITTED`，磁盘含该行；
2. 关闭标签：`/api/close` `APPLIED`，标签与实例都清空；
3. 重开同一文件：拿到 **`view-2`**（`session-1` 不变——Host 复用了会话，这正是
   "只能靠 `docLifecycle` 区分文档记录"的现场证据）；
4. 再键入 `E1 第二代内容`：`/api/edit` 全部带 `view-2`，没有一条带 `view-1`，
   全部 `APPLIED`；
5. 保存 → `COMMITTED`，磁盘两代内容都在。

如果旧队列被复用（R3 的真实行为），第 4 步会带着 `view-1` 发出去 → 403，
`lastSynced` 留在 null，保存被阻断。

### E2 切换归还最后一个 View 途中输入

1. 单视图干净文档（`view-2`）；
2. CDP 挂住 `view-2` 的 `/api/close`，点击「演示」→ 切换进入"逐格归还"；
3. 此时模式仍是 `live`（`SET_MODE` 未提交），编辑器可用，真实键入一行 → 缓冲可见、
   标签转脏；
4. 放行 close：Host `APPLIED`，切换因新输入**中止**；
5. 收尾：租约解除 → 重新绑到 `view-3`（`/api/open` +1）→ 编辑带 `view-3` 且
   `APPLIED`；
6. 直接点「保存」（不再输入任何字符）→ `COMMITTED`，标签干净，磁盘内容与草稿一致，
   `orphanViews` 为空，`report.problems` 为空。

R3 的顺序（重排 → 解租约）会在这里失败：补绑被自己的租约拒绝，队列 `lastSynced`
停在 null，保存只能报"尚未同步"。

## 变异探针

| 变异 | 改坏的东西 | 咬住的用例 |
|---|---|---|
| M-R4A | 恢复 R3 的清理判据（比"现在的生命周期"） | D01 |
| M-R4B | 允许复用上一代生命周期的队列 | D02、D03 |
| M-R4C | 关闭收尾无条件删队列 | D03 |
| M-R4D | 租约未解就重排脏草稿 | D04 |
| M-R4E | 首次同步失败后不再重试 | D05 |
| M-R4F | 后台恢复绕过切换租约 | D07 |
| M-R4G | 无条件归还编辑代次 | D03 |
| M-R4H | 关闭事务期间仍排队列 | D06（源码级断言） |

每个变异跑完都按 SHA-256 逐字节还原（`mutation-report.txt` 里 `restored=true`）。

## 如实记录的限制

- **D06 的行为断言**证明的是"草稿保留、旧 View 真的被 Host 关掉、重新绑定后能保存
  并写盘"，与 R3 的 E09 同形；它**额外**不允许旧 View 参与编辑这一条，靠的是
  `editDoc` 源码里的顺序断言（M-R4H 咬住）。原因是 `DocumentActionsContext.tsx`
  是 `.tsx`，`node:test` 无法 import；把它拆成模块只为了测试，会改变生产结构。
- **单格关闭**（`closeInstance`）期间的输入仍会排队列：文档还开着，另一格不受影响，
  用户继续写是正常的；那条路径上若碰上"正在被关的那一格恰好是发请求用的 View"，
  仍可能出现一次 403（`lastError` 记录，保存会重试）。本轮只处理"整份关闭"。
- 测试里 apply 的装配（`hostViewIdOf` → `ensureHostView` → 非 APPLIED 抛错）是
  Provider 的三行同构复刻，不是 import 生产代码；它的判定全部来自生产模块
  （`doc-queues` / `doc-operations` / `mode-switch` / `flushLatest`）。
