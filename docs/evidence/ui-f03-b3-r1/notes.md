# UI-F03-B3-R1 证据

分支 `wip/ui-f03-b3-r1-lifecycle-closure`，基线 `043fe7b`（B3）。

## 1. 测试

- 套件 116（B3）：26 例，未改。
- 套件 117（本轮）：**22 例**（F01–F22）。前 20 例覆盖审查 A–E，
  后 2 例覆盖真实浏览器才暴露的时序缺陷（见 §3）。

## 2. 变异（10 个，全部被咬住）

`node docs/evidence/ui-f03-b3-r1/mutate.mjs` → `mutation-report.txt`

| 变异 | 改坏的东西 | 咬住的用例 |
|---|---|---|
| M-R1A | 已有文档向另一组打开不补绑 | F01 / F12 / F17 |
| M-R1B | 去掉同组同文档绑定单飞 | F03 |
| M-R2 | 不核对响应自己的会话 | F07 / F15 |
| M-R3 | 不核对文档记录代次 | F06 |
| M-R4 | 关闭单格后不复核身份 | F10 |
| M-R5 | 去掉关闭期间的绑定守卫 | F09 |
| M-R6 | 允许重新绑定已关闭的 View | F13 |
| M-R7 | 释放失败不留痕 | F15 |
| M-R8 | 绑定后用 `getState` 复核 | F21 |
| M-R9 | 关闭整份时按"再读状态"判进度 | F22 |

每次改完都用 SHA-256 确认源码**逐字节**还原（脚本内置断言，不通过直接抛错）。

M-R6 第一版存活：F13 原来那条路径被"该组已有绑定"短路，`claimHostViewId`
根本没被调用。补了一条"另一份文档带着同一个残留 viewId 从兼容字段进来"的断言
后才真正咬住。

## 3. 真实 Windows Chrome + 真实 Host

`node docs/evidence/ui-f03-b3-r1/verify-b3r1.mjs` → `browser-verification.json`，
截图 `01-after-close-doc.png`。**23/23 通过**。

| 场景 | 用户动作 | 观察到的事实 |
|---|---|---|
| G1 | 打开 → 分屏 → 聚焦右格 → 再点同一文件 | 两次 `/api/open`：`session-1` + `view-1`/`view-2`；分屏本身不发 open |
| G2 | 右格输入 → 保存 | 两格共享同一缓冲；保存 `COMMITTED`；回到干净 |
| G3 | 切单视图 | 右格消失，**零** `close`（休眠组不释放 View） |
| G4 | 单视图下弄脏再关标签 | 界面先行拒绝（Live 脏标签无 discard 语义），文档与草稿都在 |
| G5 | 恢复干净 → 再分屏 → 关标签 | 两个 View 各关一次、都 `APPLIED`，文档与标签消失 |

### 本轮真正修掉的两个缺陷（只有浏览器能暴露）

两个都是**把 React 的 `dispatch` 当成同步可见**：

1. `bindOnce` 绑定后立刻 `getState()` 复核 → 读到派发前的旧状态 → 误判
   "绑定被拒" → 把刚建好并已绑定的 Host View 释放掉。
   证据：`closesSoFar` 里出现 `view-2`（200 APPLIED），调用栈
   `bindOnce → releaseOwned → releaseViewOrRecord → closeDocument`。
   后果：界面两份、Host 一份；关标签时 403 `viewId 与 sessionId 不匹配`。
2. `closeDoc` 每轮靠"再读一次状态"判断进度 → 同一个 View 被关两次，
   第二次 403，关标签变成假失败。

修法：纯 reducer 投影（`workspaceReducer(state, action)`）+ 按 `viewInstanceId`
记账，都不依赖渲染时机。

## 4. 未验证 / 已知限制

- 真实 Windows 原生目录对话框仍未覆盖（与本轮无关，沿用 TREE 阶段的记录）。
- 多窗格拖动、快捷键、超过两组的分屏没有浏览器证据。
- G4 走不到 Host 的"最后一个脏视图"分支（界面先行拒绝）；该分支由 F14 覆盖。
