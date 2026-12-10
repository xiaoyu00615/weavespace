# UI-F03-B4-R4-01 证据说明：独立视图组标签栏与单实例操作

> **时效声明（G-STRICT-GUARD 之后）**：本目录的证据采集于 `be86c9f`，当时组内多标签
> 仍会照常覆盖 V1 快照。产品负责人批准严格方案 A 后，该行为已改为 `'skipped'`，
> 因此 **E20-07~E20-12 不再代表当前实现**；严格策略的证据见
> `docs/evidence/ui-f03-b4-r4-01-g/` 与 `docs/36` §18.13。E17~E19 与关闭/激活语义
> 不受影响。

对应文档：`docs/36_UI-F03-B3_ViewInstance与DocumentSession分离.md` 第 18 节。
基线：`cd04139f5eb96166cc1a9f48060b235ae02d91af`（`wip/ui-f03-b4-03-review-fix2`），
本阶段分支 `wip/ui-f03-b4-04-01-group-tabs`。

## 目录内容

| 文件 | 内容 |
| --- | --- |
| `verify-b4r4-01.mjs` | 真实 Windows Chrome + 真实 Host 复验脚本（E17–E20，36 项断言） |
| `run-2026-11-30.txt` | 该脚本一次完整运行的 stdout（逐条 `PASS` 与 `FACT` 明细） |
| `report-b4r4-01.json` | 同一轮运行的结构化结果：`checks` / `detail` / `facts` / `dialogs` |
| `01-e17-three-group-tab-strips.png` | E17：三格各有自己的标签栏，活动高亮正确 |
| `02-e18-close-one-view.png` | E18：右格 × 后右格空状态、左格标签与 View 身份原样 |
| `03-e19-dirty-close.png` | E19：最后一个脏标签被拒绝关闭，草稿与标签都在 |
| `04-e20-reactivated-and-v1-guard.png` | E20：文档从「已打开文档」放回聚焦组；组内两标签时的 V1 披露 |
| `mutate-b4r4-01.mjs` | 变异探针脚本（M1–M9） |
| `mutations-b4r4-01.json` | 变异结果：`bitten 9 / survived 0 / broken 0 / allRestored true` |
| `mutations.txt` | 变异运行 stdout（每次改前后 SHA-256 与失败用例） |
| `notes.md` | 本文件 |

## 场景与断言依据

所有多窗格布局、标签激活、标签关闭、文档重新放回，**全部由真实点击正式界面入口**产生，
不调用任何 DEV-only 控制入口（`window.__wsOpenView` / `__wsCloseView` 等一律不用）。
`window.__wsLifecycle()` 只用于**读**权威状态。

| 场景 | 做法 | 断言依据 |
| --- | --- | --- |
| E17 三组独立标签栏 | 打开 alpha → 分屏 → 右格开 bravo → 再分屏 → 三格 | DOM `.gtabs` / `.gtab` 的 `dataset` 与 `__wsLifecycle().groups` / `viewInstances` **逐项对照**；`.tabs` 必须不存在 |
| E18 单实例关闭 | 同一文档在左右两格各有一个真实 Host View → 点右格 × | `/api/open` `/api/close` `/api/edit` `/api/save` 请求计数与 `viewInstances`；磁盘内容 |
| E19 关闭最后一个脏标签 | 编辑 → 点 × → 保存 → 再点 ×；再制造保存失败后点 × | 请求计数、`tabs[].dirty` / `documentState`、磁盘内容 |
| E20 无实例文档复活 + V1 保护 | 关左格视图 → 收起右格 → 菜单放回 → 保存 → 开第三个文件 → 刷新 | 快照原文（版本 1、8 个白名单字段）、`/api/open` 次数、刷新前后 `tabs` 集合、磁盘 |

`report-b4r4-01.json` 的 `dialogs` 记录了 1 次 `beforeunload`（E19 故意留下未保存草稿后
`Page.navigate` 触发，脚本自动 `accept`）。

## 如何复跑

前置：Windows 上已装 Chrome（`C:/Program Files/Google/Chrome/Application/chrome.exe`），
仓库已 `npm install`，`D:/Workspace/projects/weavespace-test` 可写。

```bash
# 真实浏览器复验（约 2~4 分钟；RUN 只用来区分夹具目录，可用任意短标签）
B4R4_01_RUN=r1 node docs/evidence/ui-f03-b4-r4-01/verify-b4r4-01.mjs

# 变异探针（约 3~5 分钟，会临时修改并逐字节还原生产文件）
node docs/evidence/ui-f03-b4-r4-01/mutate-b4r4-01.mjs
```

两个脚本都会把结果写回本目录（覆盖同名 JSON 与日志）。端口固定为
**HOST 5517 / APP 5518 / CDP 9417**，与 B4-R3 的脚本完全分开，可并存。

## 装配纪律（为什么这么写）

1. **端口与夹具独立**：B4-R3 脚本用 5515/5516/9416，本脚本用 5517/5518/9417，
   夹具目录 `weavespace-test/f03b4r4-01-<RUN>`，互不干扰。
2. **清空 localStorage 必须用注入后 reload**：直接 `localStorage.clear()` 再 reload 会被
   卸载时的 autosave 写回旧记录。做法是
   `Page.addScriptToEvaluateOnNewDocument` 注入清理 → `Page.reload` → `removeScriptToEvaluateOnNewDocument`。
3. **每个 CDP 命令加 45s 超时**：`Promise.race` 包一层，避免原生对话框或渲染进程卡住时
   整个脚本无声挂死（第一版就这么挂了 9 分 19 秒）。
4. **原生对话框自动接受并记录**：`Page.javascriptDialogOpening` → `Page.handleJavaScriptDialog { accept: true }`，
   同时写进 `report.dialogs`，这样"有对话框"本身也是一条证据。
5. **`__wsLifecycle().tabs` 没有 `path`**：只有 `{docId, dirty, buffer, sessionId, documentState}`，
   路径由 `docId.replace(/^doc:[^/]+\//, '')` 派生。
6. **等标签落定再刷新**：`hadUnsavedChanges` 一旦写成 `true`，下次启动按 DR-01 跳过重开。
   E20 刷新前有界轮询（40 × 250ms）等到所有标签 `dirty === false` 且不在
   `SAVING` / `OUTCOME_UNKNOWN`。
7. **E20 用 `charlie.md`**：E19 故意让 `bravo.md` 保存失败，同一 Host 进程会把它留在
   `FAILED` + 脏，用来测 V1 保护会变成测 DR-01。

## 变异探针

每个探针只改一处判据，跑套件 124（M6 同时需要 123 的上下文），然后按原始字节还原并核对
SHA-256。结果见 `mutations-b4r4-01.json`：M1–M9 **全部 BITTEN**，`allRestored: true`。

| 探针 | 攻击 | 被咬住 |
| --- | --- | --- |
| M1 | 标签集合读全局实例表 | H01 H02 H08 H11 H13 |
| M2 | 激活改所有组 | H01 H02 H03 H11 H13 H14 |
| M3 | 单实例关闭误调整份关闭 | H06 H08 |
| M4 | Host 失败当成成功 | H10 |
| M5 | 关活动标签永远选第一个 | H07 |
| M6 | `closeInstanceIn` 忽略 `keepRecord` | H12 H14 |
| M7 | V1 成员关系判据恒 `true` | H14 |
| M8 | `openedDocuments` 隐藏无实例记录 | H12 |
| M9 | `groupTabRows` 的 `active` 取第一行 | H01 H15 |

**映射勘误（REVIEW-FIX，2026-12-01）**：上表初版把 M9 记成"H02 H13"、M6 只记 H12，
与 `mutations-b4r4-01.json` 的 `failedTests` 不符。现按 JSON 逐条对齐：**M9 → H01 H15**、
**M6 → H12 H14**。JSON 未修改，也未重跑变异（本轮不碰生产行为）。M9 之所以不是 H02：
H02 的两个标签里活动标签恰好就是第一行，变异与正确实现输出相同。

M5 与 M6 在首轮分别 SURVIVED / BROKEN-PROBE，都是**测试或脚本**缺陷，已修正（详见
`docs/36` 第 18.10 节），生产代码未因它们改动。

## 与生产无关的已知告警

- `DocumentActionsContext.tsx` 提交时 git 报 `CRLF will be replaced by LF`（仅行尾，
  无内容变化）。
- `npm run build:shell` 有 >500 kB chunk 体积告警，为既有问题，本轮未引入。
