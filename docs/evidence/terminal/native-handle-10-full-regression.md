# NATIVE-HANDLE-10 同一固定 SHA 全回归记录

日期：2026-12-19
固定 SHA：`36b3f1b6`（分支 `wip/terminal-h08-independent-windows`；含 H08 裁决、H09 门禁实现、CI 触发接线三个提交）
状态：**三条工作流均 success**；Artifact 原始计数本轮未能下载复核（未认证 API 返回 401），按规范标为待复核，不把 workflow success 冒充逐项 TAP 计数。

## 1. 运行清单（同一 SHA `36b3f1b6`，事件 push）

| 工作流 | Run | 结果 | 说明 |
|---|---|---|---|
| TERMINAL-03C-B1 Windows native owner | 50443974358 | success | 步骤 5–16、20–26 全部 success；步骤 17–19 为其他早期分支专用（按条件 skipped，属设计内） |
| TERMINAL-03B-B inert owner supervision | 50443974346 | success | Windows 与 Ubuntu 两个矩阵 Job 均 success |
| H07 and H08 independent harness regression | 50443974448 | success | 两套引擎各跑 H07 默认模式 3 例、H08 拓扑 2 例，含独立模式拒 CI 负对照 |

Artifact（未下载，仅列出 CI 报告值）：

- 17292166887 `terminal-03cb1-windows-50443974358-1`（49,311 字节）
- 17292385093 `terminal-03bb-windows-latest-50443974346-1`（83,578 字节）
- 17292375287 `terminal-03bb-ubuntu-latest-50443974346-1`（81,273 字节）

## 2. 本轮能确认 / 不能确认

可确认：

- 三条工作流在 `36b3f1b6` 上 conclusion=success；各步骤脚本内含 `if ($rc -ne 0) { throw }`，步骤 success 即该步骤 TAP 退出码为 0。
- 原生工作流 Steps 20–25（H07 双引擎、H08-RED-01、04A、03、04B、04C）在本 SHA 上全部 success；此前 04C/H07/H08 只跑在 `wip/terminal-native-handle-h07` 分支，本次是首次在 H08 收口分支一次性跑齐。
- 双平台 owner 工作流 Windows / Ubuntu 均 success（含既有契约与 47/48/188 套件步骤）。

不能确认（待有凭据后复核）：

- Artifact 原始 TAP 的逐项 pass/skip/todo 计数（本会话未认证下载返回 401）。因此“0 skip / 0 todo / 精确 187 或 60 项”只按 CI 报告引用，本轮未独立重算；不得写成已下载校验。

## 3. 边界

- 本分支未合并 `main`、未发布、未启用 DSH、未启用终端执行；H02 生产迁移仍 HOLD。
- 独立 Windows 门禁仍以 Windows Sandbox build 26100 的 `8100020e` 证据为准；本轮 CI 不是独立证据。
- 推送本次记录文档会产生一个仅文档变更的新 SHA，其 CI 结果属补充，不替换 `36b3f1b6` 的回归记录。

## 4. 下一步

H10 的 Artifact 逐项计数复核（需要 GitHub 凭据下载 Artifact 并重算 SHA-256）；复核通过后 H08–H10 闭环，可按排期进入 T4（H02 生产迁移任务书与批准），仍不直接改生产启动器。
