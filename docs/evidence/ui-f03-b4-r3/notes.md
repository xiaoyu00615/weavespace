# UI-F03-B4-R3 证据：递归工作区 + 多窗格接线

**分支**：`wip/ui-f03-b4-03-recursive-workspace`
**基线**：`317d83c4e6afa8333f7db71d9f33f1e07a9b568e`（`wip/ui-f03-b4-03-preflight`）
**日期**：2026-11-30（UTC）

> **REVIEW-FIX 追加（2026-11-30 晚）**：GPT 复审后开独立分支
> `wip/ui-f03-b4-03-review-fix`（基线 `f27ba4d`）修 FIX-01 / FIX-02 / FIX-03，
> 本目录新增 E13 / E14 两段浏览器场景、`05`/`06` 两张截图，套件 123 扩到 21 例，
> 变异报告重跑（M7 由咬 1 例变咬 2 例）。见文末「REVIEW-FIX 追加」一节。

## 目录内容

| 文件 | 内容 |
|---|---|
| `verify-b4r3.mjs` | 真实 Windows Chrome + 真实 Host 的 E9~E14 复验脚本（可重复执行） |
| `browser-verification.json` | 该脚本产出的**原始**证据：每项断言的 detail、真实 Host 请求、LayoutTree 快照、localStorage 快照 |
| `01-e9-four-panes.png` | E9 结束时：四格 2×2 递归布局 |
| `02-e10-four-docs.png` | E10 结束时：四格各一份不同文档 |
| `03-e11-restored.png` | E11 恢复休眠组之后 |
| `04-e12-restored-two-panes.png` | E12 刷新后按 V1 快照恢复成两格 |
| `05-e13-single-pane-restored.png` | E13 单窗格快照恢复后：一格、只显示 alpha、无"高级布局"提示 |
| `06-e14-identity-after-collapse.png` | E14 收起最左格之后：提升的窗格是 charlie，右侧未受影响的 bravo 保留编辑标记 |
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

---

# REVIEW-FIX 追加（FIX-01 / FIX-02 / FIX-03）

**分支**：`wip/ui-f03-b4-03-review-fix`（从 `f27ba4d` 起，不合并 main）
**跑法不变**，仍是上面两条命令；脚本现在跑到 **48 项断言**、约 2 分钟。

## 新增的两段浏览器场景

### E13 V1 单窗格方向映射（6 项）

这是 FIX-01 的**真实场景**，按复审给出的路径逐步点出来，全程真实鼠标：

1. 用 `Page.addScriptToEvaluateOnNewDocument` 注入 `localStorage.clear()` 后 reload，
   起点确定是"一格、零标签、零实例"（直接 `clear()` + reload 会被卸载时的
   `pagehide` autosave 写回，第一版脚本就栽在这里）；
2. 点「左右分屏」→ 两格，**左格保持空白**；
3. 点右格 → 文件树打开 `alpha.md`：文档只进焦点组，左格仍空白；
4. 点左格「收起窗格」→ 只剩一格，树根是 PaneNode，可见组是**原来的第二格**；
5. 读 `localStorage` 原文：`layout='single'`、`primary.tabIndex=0`、
   **`secondary.tabIndex=null`** —— 同一份文档不再被写进两个槽；
6. 刷新：一格显示 alpha、**单条实例、单个 Host View、`/api/open` 只发生一次**。

### E14 递归身份与拖动监听（7 项）

FIX-02 的三个可观测后果，全部在真实 DOM 上取证：

| 断言 | 做法 | 期望 |
|---|---|---|
| E14-01 | 三格三文档 alpha / charlie / bravo，各自 `setSelectionRange(5/7/3)` | 三份内容、三个光标互不相同 |
| E14-02 | 收起最左格（alpha） | 提升的窗格显示 **charlie**，不是 alpha |
| E14-03 | 同上 | 提升窗格的光标从 0 开始，**不是** alpha 的 5 |
| E14-04 | 给 bravo 格打 `data-probe=keep-bravo` | 收起后标记还在、光标还是 3（**没有被重挂载**） |
| E14-05 | 三格 → 按下根分隔条并移动（比例真的变了）→ **不发 pointerup**，用真实按钮 `click()` 收起一格 | 根节点身份从 `split:1` 变成 `split:2`（结构真的换了） |
| E14-06 | 继续把指针推出去 240px 再松手 | 各层 ratio 与"结构刚变完"时**逐个字节相同**（旧监听已被摘掉） |
| E14-07 | 点新的根分隔条按方向键 | 仍能 −2%，交互没被卡死 |

E14-05/06 的关键是时序：结构变化必须发生在 pointer 被按下、还没松开的中间态，
否则拖动会自己结束，测不到"旧监听继续派发"。这里用**同一个真实按钮**的 DOM
`button.click()` 触发收起——走的是真实 reducer 路径，只绕过指针。这是本目录唯一
一处"不经过鼠标"的结构变化，已在脚本头注释里标明理由。

## 套件 123 扩到 21 例

| 用例 | 覆盖 |
|---|---|
| H19（新） | 单窗格只剩 secondary：两槽不同组、第二槽是空休眠组；快照 `primary.tabIndex=0` / `secondary.tabIndex=null`；真机恢复后一格、单实例、只 open 一次；反向场景与"两个带内容休眠组 → null" |
| H20（新） | 1% 量化：`0.3333→33`、`NaN→25`、`0.2449` 不可表达、`0.245` 可表达、往返字节幂等、`33.5`/`76` 被整体丢弃 |
| H21（新） | 篡改 `localStorage` 造出修复前的"两槽同文档"记录 → 恢复只有一格、单实例、不多 open |
| H16（增强） | 要求 ≥2 处 `key={node.nodeId}`、禁止下标 key、禁止 `key={groupId}`、要求 `[node.nodeId]` 依赖与 `stopRef.current?.()` 收尾 |

## 变异重跑的变化

| 变异 | R3 | REVIEW-FIX |
|---|---|---|
| M3 不给新组登记 | fail=11 | **fail=12**（H19 也被咬住） |
| M7 照旧写入有损快照 | fail=1 | **fail=2**（H13 + H19：单窗格两槽同组也被这次破坏踩中） |
| 其余 9 个 | — | 咬住的用例集合完全一致 |

M6 / M9 仍 SURVIVED，原因与 R3 相同（同一不变量三层实现）；M11 继续证明
H18 / H11 的"View 各自独立"断言有判别力。

## 截图重拍的说明

`04-e12-restored-two-panes.png` 在第一次整理 E14 时被错误地挪到了脚本末尾，
结果被 E14 的收尾画面覆盖（两张图 SHA-256 曾完全相同）。本轮把 E12 的截图调用移回
E12 段末尾、把 E14 的截图移到"刚收起完"那一刻，全套重拍后六张图哈希两两不同，
E12 那张与提交里的旧图**逐字节一致**（同一状态、确定性渲染）。

---

# REVIEW-FIX2 追加（FIX2-01 / FIX2-02）

**分支**：`wip/ui-f03-b4-03-review-fix2`（从 `a671142` 起，不合并 main）
**跑法不变**，脚本现在跑到 **60 项断言**（E9~E16）、约 1 分 40 秒。

## FIX2-01：窗格数量守卫

`planLegacySlots` 现在第一行就写死形状：

```ts
if (panes.length !== 1 && panes.length !== 2) return null;
```

之前写完"两格"分支后直接落到"单格"，三/四格会掉进去：可见的第一格写 primary、某个休眠
组写 secondary，剩下两格的归属静默消失，还会**覆盖**存储里原本有效的快照（写入是"成功"
的，没有任何提示）。

### E15 空白多窗格不得覆盖有效快照（4 项）

1. 干净起点 → 真实点击分屏到**两格空布局**，先 flush 出基线快照
   （`layout=vertical`、两槽 `tabIndex: null`）；
2. 再分割成三个空白窗格（全空、零实例），再分割成四个；
3. flush：`record` 键不变、**逐字节不变**、也没有多出新键（写入被跳过）；
4. 刷新：回到基线那两格，不是残留的四格。

**第一版写错了，如实记录**：一开始把基线取成"一格"，结果两格阶段本来就会写一份**合法**
的两格快照（V1 表达得了），于是"逐字节不变"必然失败（466 → 467 字节）。问题不在实现，
在断言前提——基线必须是"最后一个**可表达**的布局"。改成两格基线后就对了。

### 截图

`07-e15-multipane-refused.png`：四格空白窗格 + 工具栏「高级布局 · 暂不支持跨页面恢复」，
旧布局按钮禁用。

## FIX2-02：撤回恢复侧的推断式过滤

上一轮在 `workspace-restore.ts` 加过 `redundantSecondary`：单视图下两槽指向同一标签就
丢弃第二槽。**这个推断是错的，已删除**：V1 里只有 `tabIndex` 与 `mode`，没有任何字段能
区分"历史错误映射"与"合法的同文档休眠组"；判断不了就不能丢，丢掉第二槽等于把用户的两格
状态压成一格（文档关联 + preview 模式一起消失）。

现在的语义：第二槽照字面恢复成休眠组，实例允许 `hostViewId: null`（pending），真正显示/
编辑时由生产绑定动作 `openInGroup` 去拿 Host View，因此**不复用**可见组已占用的 View。

### H21 契约调整（原因）

旧断言"单视图里重复的 secondary 槽不产生第二条实例"只能证明"实例少了不少"，拿不到
"这个槽本来该有内容"的证据——**它区分不了合法快照与历史错误记录**，守着的其实是一个会
丢数据的实现。新 H21 用真实 Host 走完整往返：

两个不同的组打开同一份 Live 文档、模式 editor / preview → 收起第二组 → 写 V1（两槽同
`tabIndex`、模式各自不同）→ 重新恢复 → 断言两组的文档关联、活动实例、模式都在；共享文档
只有一条记录；只有一个真实 Host View（休眠实例 pending）；`/api/open` 只一次 → 把休眠组
放回树、走生产绑定动作拿第二个 View、编辑并保存到磁盘。

### E16 同文档休眠组保存/刷新/恢复（8 项）

两格同一份 `alpha.md`（一条记录、两个不同 View）→ 第二格切预览 → 收起 → 快照
`primary{0,editor}` / `secondary{0,preview}` / `tabs.length=1` → 刷新后一格显示 alpha，
休眠组 `legacy-group:secondary` 仍记着这份文档（`hostViewId: null`、`mode=preview`）、
只 open 一次 → 点「恢复窗格」后两格各有真实 View（`view-23` / `view-24`，一个源码一个
预览）→ 在恢复出来的那格里编辑并保存，磁盘内容更新。

`08-e16-same-doc-dormant-restored.png`：左格源码、右格预览，同一份 alpha。

## 变异：新增 M12 / M13

| 变异 | 咬住 |
|---|---|
| M12 删掉窗格数量守卫 | **只** H22 |
| M13 把推断式过滤加回去 | **只** H21 |

各自只咬住自己那一条，说明新用例是专为这两个判据写的。汇总 **11/13**，全部逐字节
SHA-256 还原。

## 截图全量重拍

E9~E16 共八张，哈希两两不同。E11 / E13 三张因真实运行的时间戳文本变化而重新生成
（内容仍是同一场景），E12 与上一轮提交逐字节一致。
