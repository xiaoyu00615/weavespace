# UI-F03-B4-R2 证据与说明

分支 `wip/ui-f03-b4-02-instance-close-arbitration`，父提交 `a4d9e0c`
（B4-R1）。本轮关闭 B3-DEBT-02：**单格关闭与编辑请求仲裁**。

## 1. 文件

| 文件 | 作用 |
|---|---|
| `apps/shell/src/state/edit-dispatch.ts`（新） | 发送前仲裁：归属/生命周期复核 → 选 View → 使用租约 → 发送前可用性复核 → 有界改选 → 真实结论 |
| `apps/shell/src/state/doc-arbiter.ts` | `beginViewUse/endViewUse/isViewInUse/awaitViewIdle`；`beginClose` 增加保存互斥（`ERR_SAVE_IN_PROGRESS`） |
| `apps/shell/src/state/workspace-view-instances.ts` | `HostViewUsability` + `instanceHostViewAvailable`；`hostViewIdForDoc` 按可用性选择 |
| `apps/shell/src/state/view-instance-actions.ts` | `isHostViewUsable`；`closeOne` 等 View 空闲；最后一格改走整份契约；迟到绑定 `targetClosing`/`targetGone`；最终清理核生命周期 |
| `apps/shell/src/state/DocumentActionsContext.tsx` | `closeDocumentFlow` 抽出（两个关闭入口共用）；`closeView`；保存持有使用租约；编辑改走 `dispatchEdit`；DEV-only `__wsCloseView` / `__wsOpenViewInGroup` |
| `apps/shell/src/state/types.ts`、`workspace-reducer.ts` | 只改 `UNBIND_VIEW_INSTANCE` 的用途注释（行为不变） |

## 2. 红 / 绿

套件 `tests/suites/122-s11uif03b4r2-instance-close-arbitration.test.ts`（15 例）：

| 编号 | 断言的真实内容 |
|---|---|
| R2-01 | 关左格期间选 View 自动避开正在释放的那个（`view-a--secondary`） |
| R2-02 | Host 已关左格但响应未返回时，编辑只走右格 |
| R2-03 | 编辑在飞时关闭同一格：close 等到编辑结束才发 |
| R2-04 | 选完到发出之间该 View 开始关闭：改选右格、不用失效身份 |
| R2-05 | 右格 pending：补绑到右格后照常同步，草稿不丢 |
| R2-06 | 最后一格有未同步草稿：Host 拒绝关闭，文档与草稿都在 |
| R2-07 | 单格关闭最后一格被输入打断：不撤记录、不丢草稿、实例留 pending |
| R2-08 | 保存持锁时关闭被拒，且一个 close 请求都不发 |
| R2-09 | 关闭事务持有时保存被拒，结束后可重试 |
| R2-10 | Host 拒绝后原实例可用，继续编辑并保存成功 |
| R2-11a/b/c/d | 迟到绑定不挂回已关闭实例 / 正在关闭的格拒绝新绑定 / 重复关闭只发一次 / 旧关闭响应不影响新实例 |
| R2-12 | 关一格后右格保存；最后关干净时 **托管 Runtime** 的 `ACTIVE_VIEWS` 门禁解除 |

红证的口径要说清楚：**套件与实现是同批写的**（B4-R2 是一次修复而非"先有独立
失败用例仓库"）。真正的判别力由变异证明——把每处修复单独拆掉，对应用例立刻变红：

- R2-11a、R2-12 在实现补完之前**确实先红**（前者缺"目标实例已消失"判据，后者
  用静态工作区 Host 拿到 501），补齐后转绿。
- 其余 13 例的"红"由 7 个变异探针各自制造（见下）。

## 3. 变异（7/7 咬住，逐字节 SHA-256 还原）

`node docs/evidence/ui-f03-b4-r2/mutate.mjs` → `mutation-report.txt`

| 变异 | 改坏的东西 | 咬住 |
|---|---|---|
| M-B4R2A | 允许选择正在关闭的实例 | R2-01、R2-02 |
| M-B4R2B | 删除发送前的可用性复核 | R2-04 |
| M-B4R2C | 关闭方忽略在途编辑 | R2-03 |
| M-B4R2D | 最后一格绕过草稿保护 | R2-07 |
| M-B4R2E | 忽略保存锁 | R2-08 |
| M-B4R2F | 拒绝也当成功 | R2-06、R2-10 |
| M-B4R2G | 迟到绑定挂回正在关闭的实例 | R2-11a |

M-B4R2B 曾经 SURVIVED：当时"选完立刻复核"与"发送前复核"是同一件事写了两遍，
拆掉后者不影响结果。按契约把重复的那一次删掉（只保留发送前那一次，它才是
`await` 之后唯一的判据），探针随即咬住 R2-04——这是**重构去掉冗余**，不是
为了让探针变绿而加断言。

M-B4R2D 只咬住 R2-07 而不是 R2-06：R2-06 的"Host 拒绝"在单格路径下同样会
得到 `blocked`，两条路殊途同归；R2-06 的判别力由 M-B4R2F 提供。如实记录。

## 4. 真实浏览器（E5 / E6 / E7）

`node docs/evidence/ui-f03-b4-r2/verify-b4r2.mjs` → `browser-verification.json`（30/30）

- **E5**（12 项）：`session-1` 共享、`view-1`/`view-2` 各自真实绑定 → CDP 在
  `/api/close` **响应阶段**按住左格（`{"status":"APPLIED"}`，页面 close 响应数 0）
  → 右格输入 → `/api/edit` 一条、`view-2`、APPLIED → 放行 → 左格实例消失、右格保留
  → 保存 COMMITTED（`view-2`）、磁盘与草稿一致、`orphanViews` 为空。
- **E6**（10 项）：全新干净文件、零队列 → 按住 close 响应 → 输入 → 中止 → 记录与
  pending 实例都在、窗格不空、保存按钮可用 → **不再输入**直接保存 → `open` +1
  （`view-4`）、一条 APPLIED、COMMITTED、磁盘一致。
- **E7**（7 项）：CDP 让 `/api/close` 返回 500（一条，不重发）→ 实例仍持 `view-5`、
  记录还在 → 继续编辑（`view-5` APPLIED）与保存（COMMITTED）成功 → 解除故障后
  重新关闭 APPLIED，实例与记录清理。
- 装配说明：`__wsCloseView` / `__wsOpenViewInGroup` 是 **DEV-only** 的转发入口
  （`import.meta.env.DEV` 在生产构建里是常量 false）；不是用户入口，也没复制任何
  关闭/打开实现。E5 必须先有第二个真实绑定，而"左右分屏"只会产生 pending 实例。

## 5. 门禁

- 套件 113～122 逐个通过。
- `npm run test:p0`：1816 例 / 1814 pass / 0 fail / 2 skipped（两个 skipped 原样保留）。
- `npm run typecheck`、`npm run typecheck:apps`、`npm run build:shell`、
  `git diff --check`、`git diff --cached --check` 全通过。

## 6. 剩余风险

1. 保存与单格关闭互斥而非并行：后到的一方被明确拒绝。产品可用，但不是最优体验。
2. `closeView` 的"最后一格"判断基于当前实例数；若在判定与执行之间有新格子打开，
   会走整份契约（更保守，结果仍正确，只是可能多拒一次）。
3. E5 的关闭入口是 DEV-only 转发；正式窗格关闭按钮留给 B4-R3/R4。
4. `awaitViewIdle` 的超时是固定 2s：慢网下关闭可能得到 `ERR_EDIT_IN_FLIGHT`
   （明确拒绝，可重试），不会误删状态。
