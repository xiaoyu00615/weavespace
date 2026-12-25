# T10 人工验收问题修复结果（PATCH）

日期：2026-12-25
分支：`wip/terminal-t10-manual-fixes-20261225`
基线：`main` `08b47b89`
修复提交：`c938d397`（回归测试）、`51458044`（生产修复）；合并提交：`bbf9b96b`（`--no-ff` 合入 `main` 并推送）
计划：`docs/evidence/terminal/t10-manual-acceptance-fixes-plan.md`
状态：**两个用户反馈问题已定位、修复并通过本地与主线 CI 回归；`merge bbf9b96b` 已合入 `main` 并推送，8/8 工作流 success（§5）。T9 仍记为“自动化审计 PASS，人工验收仅基础部分通过、完整清单未测完”。**

## 1. 根因与修复

### 1.1 刷新/重挂载后输入立即显示「终端当前不可用」

- **根因**：`apps/terminal/src/terminal-client.ts` 的 `attach` 每次连接都把输出序号游标初始化为 `0`，要求第一条 `output` 帧 `seq === 1`。但 Host `plugins/terminal/host/terminal-console.ts` 的 `state.nextSeq` 是**按会话跨连接单调递增**的：刷新或 Dock 重挂载后，会话早已输出过数据，新连接收到的第一条新输出 `seq > 1`，客户端判定为乱序，调用 `onFault('ERR_TERMINAL_UNAVAILABLE')`（状态栏显示「终端当前不可用」）并丢弃该帧；之后每条输出继续因不等于 `lastSeq + 1` 被丢弃，PTY 实际仍在运行。刷新/调整视口触发的提示符重绘即可触发，用户输入后的回显再次触发。
- **修复**：每个 attach 流把第一条 `output` 帧的 `seq` 作为本流基线（`lastSeq = seq - 1`），之后帧仍必须严格等于上一条 + 1；流内重复、跳号继续按原逻辑触发固定故障并丢弃。不修改 Host、不修改 NDJSON 契约、不新增端点/字段/存储。

### 1.2 已结束会话点 `×` 移除后刷新或收起再展开 Dock 又出现

- **根因**：`apps/terminal/src/App.tsx` 首次加载直接 `sessionList.map(toUi)`，把 Host `sessions()` 返回的全部历史会话（包含 `closed` / `failed`）恢复到标签栏；`×` 只是在当前页面本地 `handleRemove`，Host 不删除历史记录，刷新或 Dock 卸载后重新挂载页面时重新拉取，已结束会话又出现。
- **修复**：终端页首次加载只恢复非 `closed`/`failed` 的会话（正常运行/等待审批/启动中/关闭中仍恢复并重新 attach）；当前页面内自然结束或点「结束会话」的会话仍保留只读「会话已结束」标签，直到用户点 `×` 移除。Host 契约与 `sessions()` 响应语义不变，无新增存储/桥/权限。

### 1.3 未改变的行为

- 「结束会话」仍只结束进程并保留只读标签，`×` 仍为移除标签（当前设计不变）；
- 停用守卫、原生审批、PTY、设置持久化、安全头/CSP、默认关闭、DSH 关闭均未改动；无版本号/标签/发布变更。

## 2. 首败证据（修复前，保留）

- `red-client.tap`：新增 `T10-C01` 在修复前失败，期望收到 `['续传一','续传二','续传三']`，实际为 `[]`——证明 attach 首帧 `seq` 非 1 时所有输出被丢弃。
- `red-browser-l04b.log`：在客户端已修复、`App.tsx` 尚未修复时运行 T6-4 真实 Chrome 测试：`L04-page-reload-reattach` 已通过（刷新后可继续输入输出），`L04b` 在 `closed session not restored after reload` 超时失败——证明已结束会话在刷新后确实被恢复。
- `first-failure-t6-3-browser.log`：T6-3 整轮运行出现既有已知抖动 `U07` 视口高度 `136`；保留并单独重跑通过（与本次两处改动无关，T9 文档已记录同类观察）。

## 3. 修复后验证（分支 `51458044` 工作区）

| 项目 | 结果 | 证据 |
| --- | --- | --- |
| 终端客户端单测（含 T63-C05、T10-C01） | 8/8 通过 | `client.tap` |
| 静态/输入/生命周期/T8 静态/T6-5 扫描/T9 审计静态 | 23/23 通过 | `focused-static.tap` |
| T6-4 真实 Chrome 生命周期（含新 L04 刷新后输入、新 L04b 刷新与重挂载不复活） | 9/9 通过 | `t6-4-browser.log`、`t6-4-ui-browser-summary.json` |
| T6-3 真实 Chrome 交互（首轮 U07 既有抖动后单独重跑） | 11/11 通过 | `t6-3-browser.log`、`first-failure-t6-3-browser.log` |
| T8 真实 Shell 产品路径 E2E | 5/5 通过 | `t8-real-shell-e2e.log`、`t8-real-shell-e2e-browser-summary.json` |
| 全量 P0 | 3561 = 3558 通过 / 0 失败 / 2 跳过 / 1 待办 | `p0.log` |
| 架构测试 `11-architecture.test.ts` | 6/6 通过 | `architecture.tap` |
| 根 / 终端 / apps 三处 typecheck | 全部退出码 0 | `typecheck-root.log`、`typecheck-terminal.log`、`typecheck-apps.log` |
| `build:shell`、`build:terminal` | 全部退出码 0 | `build-shell.log`、`build-terminal.log` |
| `git diff --check` | 退出码 0 | — |

## 4. 边界与待办

- 本机完整人工验收（§7 全清单，含真实 Windows 原生审批对话框逐项点击、中文输入、复制、调整大小、Ctrl+C、设置持久化、停用守卫、外部修改冲突、DSH 关闭）用户尚未全部完成，不将本轮记作 T9 人工验收最终通过。
- 已按用户确认合入 `main` 并推送（`bbf9b96b`）；该提交上 8/8 工作流 success（§5）；后续纯文档提交触发的 CI 以实际运行记录为准，不在此冒充已核对。
- 已知取舍：已结束会话的只读输出在刷新后不恢复（Host 仍保留历史记录，但页面不再展示）；如未来需要恢复历史输出，应另立切片设计受控的 Host 移除/历史接口，不在本补丁中扩大契约。
- 未改版本号（仍 `0.1.5-rc.1`）、未移动/新增标签、未发布，DSH 保持关闭，终端默认关闭。

## 5. 主线 CI 结果（`bbf9b96b`）

| 工作流 | Run ID | 结果 |
| --- | ---: | --- |
| WeaveSpace V0.1 developer launcher | `51693350219` | **success** |
| WeaveSpace V0.1 AI provider settings | `51693350215` | **success** |
| WeaveSpace DOC-TOOLS focused contracts | `51693350173` | **success** |
| WeaveSpace DOC-TOOLS native editor | `51693350235` | **success** |
| WeaveSpace MR3 startup race | `51693350191` | **success** |
| WeaveSpace REL-FINAL-03A security RED | `51693350158` | **success** |
| WeaveSpace REL-01 updater contracts | `51693350164` | **success** |
| WeaveSpace V01 AI Chat Release R1 | `51693350211` | **success** |

- 8/8 工作流 success；原始核对记录：`t10-manual-acceptance-fixes-verification/main-ci.txt`。
- 未改版本号、未移动/新增标签、未发布；DSH 关闭；终端默认关闭。
