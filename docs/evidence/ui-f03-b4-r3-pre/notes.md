# UI-F03-B4-R3-PRE 证据与说明

分支 `wip/ui-f03-b4-03-preflight`，父提交 `c64dca0`（B4-R2）。
本轮是**正式多窗格接入前的安全收尾**：只收敛关闭入口、补底层兜底、补响应回填判据，
不重建事务管理器，不动 LayoutTree / Host 安全策略 / 持久化协议 / 依赖 / lockfile。

## 1. 文件

| 文件 | 作用 |
|---|---|
| `apps/shell/src/state/close-view.ts`（新） | `decideCloseView`（同步判定：保存锁 / 切换租约 / 在途关闭 / 剩余格数 / 草稿与模式）+ `closeViewInOrder`（一次判定、一条路执行） |
| `apps/shell/src/state/doc-identity.ts` | 新增 `editResponsePatch`：归属 + **文档生命周期** + revision 单调，决定编辑响应能否回填 |
| `apps/shell/src/state/view-instance-actions.ts` | `closeInstanceWithinTransaction` 最后一格先核**本地** live 脏草稿（`ERR_DRAFT_UNSAVED`）；单格分支固定 `keepRecord: true` |
| `apps/shell/src/state/DocumentActionsContext.tsx` | `closeView` 只做装配；`closeDocumentFlow(docId, expectedLifecycle?)` 在第一个 await 前核代次；`applierFor` 回填改走 `editResponsePatch`；`closeErrorText` 增加 `ERR_DRAFT_UNSAVED` |
| `tests/suites/122-…` | 追加 PRE-01～PRE-06（R2 的 15 例原样保留） |
| `tests/suites/116-…` | B3-D03 按新契约收紧（见 §2） |

被删掉的正是缺陷本身：`closeView` 里那段 `await syncDraftForSave(...)`（事务之外的关闭前置同步）。

## 2. 红 / 绿

套件 **122**（21 例）：R2-01～R2-12（15）+ PRE-01～PRE-06（6）。

| 编号 | 断言的真实内容 |
|---|---|
| PRE-01 | 保存锁在手上时关闭最后一格：`blocked/ERR_SAVE_IN_PROGRESS`、`entryCalls` 为空、零 `/api/edit`、零 close，保存锁不被顺手解掉 |
| PRE-02 | Shell 脏、Core 干净、零队列：入口拒绝（`ERR_DRAFT_UNSAVED`）且零请求；**绕过入口**直接 `closeInstance` 也必须拒绝；记录 / 草稿 / Host View 原样 |
| PRE-03 | 两格时关闭左格（close 在飞）期间右格被别的路径关掉：记录与草稿必须留下（单格意图不扩大为整份），只发出一条 `close:view-a` |
| PRE-04 | 关闭 → 重开（同 docId、同 sessionId、新生命周期）：旧响应的 revision 不回填；同记录正常前进可回填；revision 倒退 / 记录已不在 / 会话被换都不回填 |
| PRE-05 | 干净的最后一格：走整份契约（`close-document`），代次与判定时一致，一条 `close:view-a`，记录与实例清理，生命周期自洽 |
| PRE-06 | demo 未保存草稿：取消 → `dismissed` 且什么都不动；确认 → 才关；全程零 Host 请求 |

套件 **116** B3-D03 的变更口径：该用例原本让 Host 回 `ERR_DOCUMENT_DIRTY`
（fake client 返回 REJECTED）。新契约下最后一格的本地脏草稿由 Shell 先拒，
于是断言改为 `ERR_DRAFT_UNSAVED` + **`closes === 0`**（更强的结论：本地能判定的事
不发请求）。Host 的脏拒绝仍由套件 122 的 R2-06 / R2-10 覆盖，没有减少覆盖面。

红证口径（与 R2 一致，如实记录）：**用例与实现是同批写的**，先跑通再逐项回退验证
判别力——6 个变异探针各自咬住本轮的一条修复（§3）。上一轮那种"某个用例在实现
补完前真的先红"的情况，本轮只有 PRE-04 具备（`editResponsePatch` 不存在时导入即失败），
其余四条的红由探针制造。

## 3. 变异（6/6 咬住，逐字节 SHA-256 还原）

`node docs/evidence/ui-f03-b4-r3-pre/mutate.mjs` → `mutation-report.txt`

| 变异 | 改坏的东西 | 咬住 |
|---|---|---|
| M-PRE1 | 入口忽略保存锁 | PRE-01 |
| M-PRE2 | 入口忽略 live 未保存草稿（改走 demo 确认分支） | PRE-02 |
| M-PRE3 | 底层最后一格只信 Host 的脏判据 | PRE-02 |
| M-PRE4 | 单格关闭恢复 `keepRecord: false` | PRE-03 |
| M-PRE5 | 响应回填不核文档生命周期 | PRE-04 |
| M-PRE6 | demo 未保存草稿绕过丢弃确认 | PRE-06 |

M-PRE2 与 M-PRE3 都咬 PRE-02：这一条用例刻意同时覆盖**入口**与**底层**两道门禁
（任务书要求底层不能只依赖 Host），因此两条修复各自有独立的判别力。

## 4. 真实浏览器（E5 / E6 / E7 原样复验 + 新增 E8）

`node docs/evidence/ui-f03-b4-r3-pre/verify-b4r3pre.mjs` → `browser-verification.json`（37/37）

- **E5**（12 项，原样）：`session-1` 共享、`view-1`/`view-2` 各自真实绑定 → CDP 在
  `/api/close` **响应阶段**按住左格 → 右格输入（`/api/edit` 一条、`view-2`、APPLIED）
  → 放行 → 左格实例消失、右格保留 → 保存 COMMITTED（`view-2`）、磁盘一致、`orphanViews` 空。
- **E6**（10 项，原样）：全新干净文件、零队列 → 按住 close 响应 → 输入 → 中止 →
  pending 实例与窗格保留、保存按钮可用 → 不再输入直接保存 → `open` +1（`view-4`）、
  一条 APPLIED、COMMITTED、磁盘一致。
- **E7**（7 项，原样）：CDP 让 `/api/close` 返回 500（一条，不重发）→ 实例仍持
  `view-5`、记录还在 → 继续编辑（`view-5` APPLIED）与保存（COMMITTED）→ 解除故障后
  重新关闭 APPLIED，实例与记录清理。
- **E8**（7 项，新增）：`entry.md` 单实例干净（`view-6`）→ 输入一行（dirty、Core 已同步
  但未落盘）→ `__wsCloseView` 返回 **`blocked/ERR_DRAFT_UNSAVED`，`/api/close` 计数 0**，
  记录 / 草稿 / `view-6` 原样 → 保存 COMMITTED、标签转干净 → 同一入口 `closed`，
  一条 close APPLIED，记录与实例清理、`report.problems` 为空。

E8 是本轮唯一新增场景，正因为"入口拒绝"这件事必须在真实装配里可观测（单元测试里
`entryCalls` 只是依赖边界，浏览器里是**真的零 HTTP 请求**）。
`__wsCloseView` 仍是 DEV-only 转发（生产构建剔除），正式窗格按钮留给 B4-R3。

## 5. 门禁

- 套件 113～122 逐个通过：45 / 23 / 28 / **26** / 22 / 13 / 12 / 8 / 10 / 21。
- `npm run test:p0`：1822 例 / 1820 pass / 0 fail / 2 skipped。
- `npm run typecheck`、`npm run typecheck:apps`、`npm run build:shell`、
  `git diff --check`、`git diff --cached --check` 全通过。
- `package.json` / lockfile 未动。

## 6. 剩余风险

1. 单格关闭遇到"兄弟格在此期间消失"时会**保留**文档记录（fail-safe），代价是可能
   留下一条没有窗格的标签；草稿完整、可重新打开。这是有意的取舍（草稿 > 界面整洁）。
2. live 未保存草稿一律拒绝关闭（不提供丢弃契约），与 `closeTab` 保持一致；用户必须
   先保存。产品上够用，但不是"另存后关闭"那种体验。
3. 入口的 `expectedLifecycle` 核对是同步的，因此只能挡住"判定快照已经过期"的调用方
   （例如排队的事件）；真正的竞态仍由 `closeDocInternal` 的 `lifecycleAtStart` 守护。
4. 本轮不重建事务管理器：`doc-arbiter.ts` / `doc-operations.ts` 行为未改，只是入口
   不再绕过它们。下一阶段（LayoutTree 驱动的递归多窗格）会重新审视关闭的事务边界。
