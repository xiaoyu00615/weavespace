# UI-F03-B4-R3 证据：递归工作区 + 多窗格接线

**分支**：`wip/ui-f03-b4-03-recursive-workspace`
**基线**：`317d83c4e6afa8333f7db71d9f33f1e07a9b568e`（`wip/ui-f03-b4-03-preflight`）
**日期**：2026-11-30（UTC）

## 目录内容

| 文件 | 内容 |
|---|---|
| `verify-b4r3.mjs` | 真实 Windows Chrome + 真实 Host 的 E9~E12 复验脚本（可重复执行） |
| `browser-verification.json` | 该脚本产出的**原始**证据：每项断言的 detail、真实 Host 请求、LayoutTree 快照、localStorage 快照 |
| `01-e9-four-panes.png` | E9 结束时：四格 2×2 递归布局 |
| `02-e10-four-docs.png` | E10 结束时：四格各一份不同文档 |
| `03-e11-restored.png` | E11 恢复休眠组之后 |
| `04-e12-restored-two-panes.png` | E12 刷新后按 V1 快照恢复成两格 |
| `mutate.mjs` | 11 个变异探针（改坏 → 跑套件 123 → 还原并 SHA-256 比对） |
| `mutation-report.txt` / `mutation-report.json` | 变异结论：9/11 BITTEN，2 个 SURVIVED 附原因 |

## 怎么跑

```bash
# 需要 Google Chrome 与 npm install 完成的仓库
export TEMP="C:/Users/Administrator/AppData/Local/Temp"
export TMPDIR="$TEMP"; export TMP="$TEMP"     # 三条独立赋值，别写成一行整串
node docs/evidence/ui-f03-b4-r3/verify-b4r3.mjs     # 约 1.5 分钟
node docs/evidence/ui-f03-b4-r3/mutate.mjs          # 约 2 分钟
```

脚本自己起 `apps/server`（真实 Host）、`vite dev`、headless Chrome，全部落到
`D:/Workspace/projects/weavespace-test/f03b4r3-<run>/` 隔离临时工作区；结束时关掉
所有子进程。端口：Host 5507 / App 5508 / CDP 9407。

## 场景与断言口径

### E9 递归布局（8 项）

单格 → 点「向右分屏」→ 两格 → 点左格「向下分屏」→ 三格 → 点右格「向下分屏」→ 四格。
每一步都对照**真实 LayoutTree**（`window.__wsLifecycle()` 只读快照里的 `tree`）与 DOM：

- 窗格数 == 树的 PaneNode 数 == `data-panes`；
- DOM 窗格顺序 == 树的中序（`listPanes`）；
- `nodeId` / `groupId` 全局唯一；
- 几何排列与方向一致（根 horizontal → 两列；内层 vertical → 同列上下）；
- 分隔条 `aria-orientation` 按层级各自正确（根竖、内层横）。

**没有用开发钩子制造多窗格**：每次结构变化都是真实鼠标点击窗格标题栏按钮。

### E10 多窗格资源（9 项）

四格分别打开 `bravo / charlie / delta / alpha`：

- 每次文件树打开只改**当前聚焦组**，标签总数 +1；
- 四格活动文档互不相同，标题一一对应（第三、四格不再是 primary 的副本）；
- 只把第 2 格切「预览」：只有该组 `mode === 'preview'`；
- 同一文件（bravo.md）在两组：一条 DocTab、两个实例、两个不同 `hostViewId`、同一 `sessionId`；
- 在第 3 格输入：恰好一条 `/api/edit`，两格看到同一份缓冲，只有一条记录变脏；
- 保存：`COMMITTED`，磁盘 `bravo.md` 写入，`alpha/charlie/delta` 逐字节不变；
- 全部 Live 实例的 `hostViewId` 两两不同。

### E11 分隔条 / 收起 / 恢复（9 项）

- 拖**根**分隔条向右：只有根的 ratio 变，两个内层 split 一个字节没动；
- `aria-valuenow` 跟树走；三条分隔条朝向各自正确；
- 分隔条可被鼠标按下聚焦（真实缺陷修复，见下），方向键两次 = -4%；
- 拖到最左被夹在 25%（UI 区间），模型区间 10%~90% 未被改动；
- 收起第 2 格：树少一格、兄弟提升、该组变休眠组（实例/活动实例/模式全保留）、
  **零 `/api/close`**、焦点收敛到可见组、标签一份没少；
- 点「恢复窗格：<标题>」：回到四格，组身份与实例原样，**零 open、零 close**。

### E12 持久化兼容（8 项）

- 两格阶段自动写下过有效 V1 快照 → 作为"不许被覆盖"的基线；
- 四格布局下有「高级布局 · 暂不支持跨页面恢复」提示，旧布局按钮禁用；
- 触发真实 flush（`pagehide`）后：旧快照**逐字节不变**，也没有新 key；
- 刷新：只按旧的有效快照恢复成两格（不是残留四格、不是坏布局）；
- 恢复出来的文档仍可编辑（暂停快照不影响真实保存）；
- 把布局调回两格后再次 flush：`savedAt` 前进、`panes` 两槽（V1 正常写入）；
- 再刷新：两格完整恢复，且不再是"高级布局"。

## 浏览器验证发现的两个真实缺陷（已在本轮修复）

1. **分隔条无法用键盘微调**：`pointerdown` 里的 `event.preventDefault()` 连带阻止了
   "按下即聚焦"，鼠标拖完再按方向键时焦点还在别处。修复：`preventDefault` 后显式
   `event.currentTarget.focus()`。E11-03 现在同时断言"点击后 `document.activeElement`
   就是分隔条"。
2. **窄窗格（25%）里窗格头部按钮被挤到可视区外**：`收起窗格` 点不到（脚本第一版
   静默失败，什么也没发生）。修复：`.pane__header` 允许换行，`.pane__title` 先让位
   （`min-width: 0` + 省略号）。脚本的 `clickAt` 现在先做**命中测试**
   （`elementFromPoint` 必须是目标本身或其后代），把"点不到"变成立即失败。

## 一个如实记录的取舍

编辑请求是**会话级**的：队列按 `docId` 建、按会话选"第一个可用 Host View"，所以
在第 3 格输入时请求可能挂着第 1 格的 `viewId`。它确实属于这份文档与同一个
`DocumentSession`（内容按会话生效），但**不是**"窗格级路由"。E10-07 因此断言可观察
的正确性（恰好一条请求、viewId 属于本文档已绑定实例、两格共享缓冲、只有一条记录
变脏），而不是"必然用第 3 格的 viewId"。改成 `(docId, groupId)` 队列会同时产生两条
对同一会话的写队列，属 B4-R4 范围。

## 变异验证结论

9/11 BITTEN。两个 SURVIVED 均附原因（`mutation-report.txt` 与 ADR 16.9）：

- **M6**（新实例抄源组 `hostViewId`）：被第二层的 `claimHostViewId` 拦住（纵深防御）；
  把两层同时改坏的 **M11** 立刻被 H01/H08/H11/H15/H18 咬住。
- **M9**（reducer 不看窗格上限）：冻结模型 `splitPane` / `validateLayoutTree` 自身
  强制 `MAX_LAYOUT_PANES = 16` 并 fail-closed，reducer 的检查是重复的不变量。

所有变异跑完都用 SHA-256 确认源码**逐字节还原**（脚本内断言，失败即抛错）。
