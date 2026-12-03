# TASK-3E-4-R1 门禁日志清单

运行环境：Windows / Git Bash，`TEMP`=`TMPDIR`=`TMP`=`C:/Users/Administrator/AppData/Local/Temp`
（三条独立赋值，避免 8.3 短路径让 `inspectProjectRoot` 判 REPARSE_POINT）。
时间：2026-12-03 23:26–23:31。

> `*.log` 被 `.gitignore:27` 忽略，因此本目录只提交本清单与变异驱动脚本；
> 日志本体留在本地工作副本，下面逐份记录**命令、退出码与决定性输出**，
> 便于复审按同一命令复算。

## 1. 全量门禁 `npm run test:p0`（连续三次）

| 运行 | 日志 | 退出码 | tests | pass | fail | cancelled | skipped | todo |
|---|---|---|---|---|---|---|---|---|
| run1 | `p0-run1.log` | 0 | 2401 | 2398 | 0 | 0 | 2 | 1 |
| run2 | `p0-run2.log` | 0 | 2401 | 2398 | 0 | 0 | 2 | 1 |
| run3 | `p0-run3.log` | 0 | 2401 | 2398 | 0 | 0 | 2 | 1 |

三次运行 `grep -c "^not ok"` 均为 `0`（没有任何失败用例行）。

参考基线（TASK-3E-4 交付时）：`2347 / 2344 / 0 / 0 / 2 / 1`。
本轮 `+54` = Suite 136 由 39 项增至 93 项。**未**新增 skip / todo，无 cancelled。

## 2. 定向套件

| 套件 | 日志 | 退出码 | tests | pass | fail | cancelled |
|---|---|---|---|---|---|---|
| 136（本轮主力） | `suite-136.log` | 0 | 93 | 93 | 0 | 0 |
| 132（listProjects fail-closed） | `suite-132.log` | 0 | 23 | 23 | 0 | 0 |
| 133（workspace/state 端点） | `suite-133.log` | 0 | 10 | 10 | 0 | 0 |
| 134（快照客户端协议） | `suite-134.log` | 0 | 39 | 39 | 0 | 0 |
| 135（状态机） | `suite-135.log` | 0 | 83 | 83 | 0 | 0 |
| 54（添加项目） | `suite-54.log` | 0 | 54 | 54 | 0 | 0 |
| 57（移除编排） | `suite-57.log` | 0 | 16 | 16 | 0 | 0 |
| 60（本地阻断 / 单例） | `suite-60.log` | 0 | 9 | 9 | 0 | 0 |
| 61（R2E 边界） | `suite-61.log` | 0 | 8 | 8 | 0 | 0 |
| 62（并发） | `suite-62.log` | 0 | 7 | 7 | 0 | 0 |
| 66（持久化恢复） | `suite-66.log` | 0 | 4 | 4 | 0 | 0 |
| 68（身份交错） | `suite-68.log` | 0 | 2 | 2 | 0 | 0 |
| 33（恢复工作流） | `suite-33.log` | 0 | 21 | 21 | 0 | 0 |
| 79（恢复接管） | `suite-79.log` | 0 | 5 | 5 | 0 | 0 |
| 80（恢复回收） | `suite-80.log` | 0 | 8 | 8 | 0 | 0 |
| 119（模式切换事务终态） | `suite-119.log` | 0 | 12 | 12 | 0 | 0 |
| 120（切换后恢复收口） | `suite-120.log` | 0 | 8 | 8 | 0 | 0 |

## 3. 其它门禁

| 命令 | 日志 | 退出码 | 说明 |
|---|---|---|---|
| `npm run typecheck` | `typecheck.log` | 0 | `tsc -p tsconfig.json` 无输出 |
| `npm run typecheck:apps` | `typecheck-apps.log` | 0 | shell + server 两侧均无输出 |
| `npm run build:shell` | `build-shell.log` | 0 | `✓ built in 1.91s`；仅有既有的 chunk > 500 kB 提示 |
| `git diff --check` | `diff-check.log` | 0 | 无空白错误 |

## 4. 变异探针

驱动：`probes.py`（`python probes.py [M1 M2 …]`）。每个探针的流程是
**读原字节 → 断言目标片段恰好出现一次 → 写入变异 → 跑定向用例 → 按字节写回 → 校验 SHA-256**；
任何一次恢复失败会打印 `RESTORE-FAILED` 并终止。本轮 21 个探针全部恢复成功，
5 个被变异文件（coordinator / machine / add-project / unsaved-mark-runtime /
workspace-identity-sync）的指纹逐字节回到变异前。

结果：**20 BITTEN / 1 SURVIVED（M8）**。逐条明细与 M8 的纵深防御解释见
`task3e-4-provider-wiring-report.md` §18.11。

## 5. 失败堆栈

本轮三次全量、全部定向套件与四个门禁命令**均无失败**，因此没有失败堆栈可留存。
仍在跟踪但本轮未复现的两个既有项：

- `RISK-FS-IDENTITY-01`：Suite 89 `P2-01t`（Windows `dev:ino` 复用抖动），未修、未跳过；
- INT-01 轮 `run2` 的那次 `fail 1`：日志无 `not ok` 行，用例名不可追，维持"未定位"。
