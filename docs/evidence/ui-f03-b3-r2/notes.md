# UI-F03-B3-R2 证据

分支 `wip/ui-f03-b3-r2-production-closure`，父提交 `253af17`（R1）。

## 1. 测试

| 套件 | 例数 | 结果 |
|---|---|---|
| 116（B3） | 26 | 未改，全绿 |
| 117（R1） | 22 | 未改，全绿 |
| **118（本轮）** | **13**（E01–E13） | 全绿 |

`test:p0`：1771 例 / 1769 pass / 0 fail / 2 skipped（既有的两条 skip 未动）。

## 2. 变异（8 个，全部被咬住）

`node docs/evidence/ui-f03-b3-r2/mutate.mjs` → `mutation-report.txt`

| 变异 | 改坏的东西 | 咬住 |
|---|---|---|
| M-R2A | 打开入口只转发两个参数 | E01 |
| M-R2B | 恢复入口不转发选项 | E01 |
| M-R2C | 激活资格退回发起时的布尔值 | E03 |
| M-R2D | 关闭不检查保存锁 | E05 |
| M-R2E | 关闭不刷编辑队列 | E13 |
| M-R2F | 绑定响应不看模式代次 | E10 |
| M-R2G | 绑定响应不看关闭事务 | E06 |
| M-R2H | 关闭不看文档代次 | E07 |

每次改完都用 SHA-256 确认源码**逐字节**还原。工作区是 CRLF，脚本按原文件换行
风格写回（否则 `restored=false` 会直接抛错）。

## 3. 真实 Chrome + Host（新增 4 个场景）

`node docs/evidence/ui-f03-b3-r2/verify-b3r2.mjs` → `browser-verification.json`

| 场景 | 事实 |
|---|---|
| S1 双窗格快照恢复 | 刷新恢复后两格都显示同一文档；关闭时发出**两次** close（`view-2`、`view-3`），同一 `session-1` |
| S2 恢复期间用户接管 | 按住第二个 open，用户打开另一份文件后放行：窗格仍显示用户选的文件；迟到的 View 有明确去处（`bound-not-shown`），不留悬空 |
| S4 切模式期间的打开请求 | 按住 open → 切到演示 → 放行：请求被页面取消（`continued=false`），且先前的 View 被释放（`s4Closes` 含 `view-7`/`view-6`） |
| S5 关闭全部 View | 关闭请求全部 `APPLIED`；用同一 `sessionId+viewId` 再关一次得到 **403**，证明 Host 里已无该 View |

**未在浏览器取证**：S3（关闭响应延迟期间编辑）、S6（关闭失败后仍可用）。
原因：点标签的关闭按钮会顺带激活该标签并把窗格切回预览，测"编辑器仍在"不稳定；
硬凑一条弱断言只会让证据失真。这两条语义由 E04 / E12 在**真实 Host + 真实动作层**
上覆盖（先红后绿）。`browser-verification.json` 的 `skipped` 字段如实记录。

注入点：CDP `Fetch` 域。`Fetch.enable` 拦截 `*/api/open*` 与 `*/api/close*`，
在 `Fetch.requestPaused` 上选择 continue / 挂起（=慢网络） / `failRequest`（=失败）。
只改浏览器侧时序，不动产品代码。

## 4. 本轮修掉的三个真实缺陷

1. **生产装配丢选项**（A）：`openInGroup` / `openViewInGroup` 内联只转发两个参数，
   `isCurrent` / `activateWhen` 从未到达动作层。夹具传了、生产没传。
2. **`dispatch` 不是同步可见**（C）：恢复时 `applyPanes` 读不到刚派发的标签记录，
   第二格绑定得到 `ERR_DOCUMENT_NOT_FOUND`，双窗格快照恢复**只剩一个 Host View**。
   修法：Provider 的 `dispatch` 同拍套一次纯 reducer 到 `stateRef` 镜像。
   （这一类问题 R1 只修了两处调用点，本轮把它变成提交契约。）
3. **关闭顺序**（B）：pending 格先被摘除，界面在 Host 未定前就空了；改为先关已绑定
   的格子，pending 最后。

## 5. lockfile

R1 提交里 `apps/shell/package-lock.json` 的 `s9a→s9b` 两处版本元数据在本轮恢复为
`s9a`（B3 基线值）。只有这两个字符串，依赖表未变，不影响真实依赖契约；
`package.json` 仍是 `s9b`（这是 B3 之前就存在的既有差异，本轮不改）。

## 6. 仍未解决

- S3 / S6 的浏览器取证（见 §3），语义已由 E04 / E12 覆盖。
- 多窗格拖动、快捷键、超过两组的分屏没有浏览器证据。
- 真实 Windows 原生目录对话框仍未覆盖（沿用既有记录）。
