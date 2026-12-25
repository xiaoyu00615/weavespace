# T10 人工验收问题修复计划（PATCH）

日期：2026-12-25
分支：`wip/terminal-t10-manual-fixes-20261225`（从 `main` `08b47b89` 切出）
基线：`08b47b89`（T9 最终文档提交；标签 `v0.1.5-rc.1` 仍指向 `78c5d36b`）
状态：**T10 修复计划，尚未写红测与改代码。用户完整人工验收尚未完成；本轮仅处理用户已反馈的两个问题。**

## 1. 用户反馈（2026-12-25 本机人工验收过程中）

1. **运行中的终端刷新网页后无法继续输入**：刷新后底部状态先显示「终端当前不可用」，过一会标签变为运行中；此时点击终端输入，状态立即又变「终端当前不可用」，输入无输出。用户截图显示 Windows PowerShell 5.1 会话仍在运行、历史输出仍在，但底部状态为「终端当前不可用」。
2. **已结束会话移除后会复活**：点「结束会话」后标签保留并显示「会话已结束」；点标签右侧 `×` 可移除，但刷新页面或收起再展开底部面板后，已结束会话标签又出现。

## 2. 初步根因（先记录，红测确认）

- **问题 1（刷新后输入不可用）**：`apps/terminal/src/terminal-client.ts` 的 `attach` 每次连接都把 `lastSeq` 初始化为 `0`，要求首个 `output` 事件 `seq === 1`；而 Host `terminal-console.ts` 的 `nextSeq` 是**每会话跨连接单调递增**的。刷新/重挂载后，新连接收到的第一条输出已是 `seq > 1`，客户端触发 `onFault('ERR_TERMINAL_UNAVAILABLE')`（界面显示「终端当前不可用」）并跳过输出；之后每条输出都因序号不等于 `lastSeq + 1` 继续被丢弃，PTY 本身仍在运行。刷新后窗口尺寸变化导致的提示符重绘/输出即可触发，用户点击输入后的回显再次触发。
- **问题 2（已结束会话刷新复活）**：`apps/terminal/src/App.tsx` 首次加载直接 `sessionList.map(toUi)`，把 Host `sessions()` 返回的全部历史会话（含 `closed` / `failed`）恢复到标签栏；点 `×` 只是在当前页面本地 `handleRemove`，没有 Host 侧删除语义，因此刷新或 Dock 卸载后重挂载重新拉取时再次出现。
- 二者均为前端客户端/页面缺陷，不是原生审批、PTY 或安全边界失效。

## 3. 冻结修复方案

1. **attach 序号基线**：每个 attach 流的第一条 `output` 作为该流基线（接受其 `seq`，之后每条必须等于上一条 +1）；流内乱序/跳号仍按原行为触发固定故障并丢弃该帧（保留 T63-C05 语义）。不改 Host、不改 NDJSON 契约、不新增端点/错误码/存储。
2. **首次加载过滤已终结会话**：终端页首次挂载/重载拉取 `sessions()` 时只恢复仍活动（`pendingApproval` / `starting` / `running` / `closing` 等非 `closed`/`failed`）的会话；当前页面内自然结束或关闭的会话仍保留只读「会话已结束」标签，直到用户点 `×` 移除；刷新、收起再展开 Dock 后不再复活。Host 契约与列表响应不改。
3. **不改设计**：「结束会话」仍只结束进程并保留只读标签，`×` 仍为移除标签；不改停用守卫、审批、安全头、CSP、默认关闭、DSH 关闭；不新增依赖、版本号、标签或发布。

## 4. 测试与证据计划（红测先行）

- `tests/spikes/terminal/ui/terminal-client.test.mjs` 新增 **T10-C01**：attach 首个 `output` 的 `seq` 从非 1（如 `41`）开始时正常接收 `41`、`42`，不触发故障；随后重复/跳号仍触发故障并丢弃；修复前预期红。
- `tests/spikes/terminal/ui/t6-4-terminal-lifecycle-browser.mjs` 扩展真实 Chrome 用例：
  - **L04** 页面刷新重挂载后，向原会话输入一条新命令（如 `Write-Output ('WS-T10-REFRESH-' + 'INPUT')`），预期出现新输出、状态不出现「终端当前不可用」、底部为运行中；修复前预期红。
  - 新增 **L04b**：结束一个会话后点 `×` 移除，再刷新页面，预期该已结束会话不再出现在标签栏且 Host `sessions()` 仍保留其历史记录（不改 Host 语义）；修复前预期红。
- 红测输出保存到 `docs/evidence/terminal/t10-manual-acceptance-fixes-verification/red-first.tap`（及浏览器首败摘要），修复后重跑全绿并保存 TAP/摘要。
- 结果文档 `docs/evidence/terminal/t10-manual-acceptance-fixes.md` 记录根因、红测、修复、验证结果与残余边界；完成后才考虑合入 `main`（需用户确认）。

## 5. 回归范围

- 定向：`terminal-client.test.mjs`、`terminal-input.test.mjs`、T6-4 真实 Chrome 生命周期、T6-3 xterm 核心、T8 真实 Shell E2E / 故障矩阵（至少刷新与重连相关项）；
- 安全/静态：T6-5 日志存储扫描、T8 静态、T9 审计静态、架构测试 `11-architecture.test.ts`；
- 基础：三处 typecheck、`build:shell`、`build:terminal`、`git diff --check`；
- 日常全量：`npm run test:p0`（长路径 TEMP）。

## 6. 非目标

- 不新增会话历史持久化、不新增 Host 删除接口、不引入 Web Storage/postMessage 桥；
- 不改原生审批、PTY、停用守卫、设置持久化语义；
- 不将未测完的人工清单写成通过；不改版本号、不移动标签、不发布，DSH 保持关闭，终端默认关闭。
