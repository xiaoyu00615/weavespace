# TASK-3E-4-R2 · 门禁与证据清单

分支：`wip/ui-f03-b4-04-01-dr01-task3e-4-r2-lifecycle-closure`
基线：`2bb01778f77ea8314afb841c0ca9ea610e90fcd3`

> 说明：目录内 `*.log` 被 `.gitignore:27` 忽略，**不入库**；本文件记录每次运行的
> 命令、运行编号（进程号 / 序号）、退出码与关键输出行。真正入库的原始证据是
> `*.txt`（基线探针输出、边界用例摘录等）。

## 1. 全量 `npm run test:p0`（共 5 次）

| 次 | 退出码 | tests | pass | fail | cancelled | skipped | todo | 失败用例 |
|---|---|---|---|---|---|---|---|---|
| run1 | **1** | 2451 | 2447 | 1 | 0 | 2 | 1 | Suite 103 `R1-B03`（`'none' !== 'moved'`） |
| run2 | 0 | 2451 | 2448 | 0 | 0 | 2 | 1 | — |
| run3 | **1** | 2451 | 2447 | 1 | 0 | 2 | 1 | Suite 103 `R1-B03`（同一条） |
| run4 | 0 | 2451 | 2448 | 0 | 0 | 2 | 1 | — |
| run5 | 0 | 2451 | 2448 | 0 | 0 | 2 | 1 | — |

原始日志：`p0-run1.log` … `p0-run5.log`（本地文件，未入库）。

**基线对照**（`git archive 2bb0177` 到仓库外临时目录，零本轮改动）：

| 次 | 退出码 | tests | pass | fail | 失败用例 |
|---|---|---|---|---|---|
| base run1 | **1** | 2401 | 2397 | 1 | Suite 103 `R1-B03` |
| base run2 | 0 | 2401 | 2398 | 0 | — |
| base run3 | **1** | 2401 | 2397 | 1 | Suite 86 `R1-02c` |

→ 全量运行的文件身份抖动是**既有**问题（同一份字节不同结果），详见报告 §19.14。
原始摘要：`baseline-clone-runs.txt`。

Suite 103 单独连跑 10 次：**10 / 10 pass**（同一份字节，单进程单文件）。原始日志
`/tmp/s103-*.log`（本地，未入库）。

## 2. 定向套件

| 套件 | 退出码 | tests | pass | fail | cancelled |
|---|---|---|---|---|---|
| 136 | 0 | 127 | 127 | 0 | 0 |
| 137 | 0 | 16 | 16 | 0 | 0 |
| 132 | 0 | 23 | 23 | 0 | 0 |
| 133 | 0 | 10 | 10 | 0 | 0 |
| 134 | 0 | 39 | 39 | 0 | 0 |
| 135 | 0 | 83 | 83 | 0 | 0 |
| 119 | 0 | 12 | 12 | 0 | 0 |
| 109 | 0 | 34 | 34 | 0 | 0 |
| 54 / 57 / 60 / 61 / 62 / 66 / 68 | 0 | 54/16/9/8/7/4/2 | 同 tests | 0 | 0 |
| 33 / 79 / 80 / 120 | 0 | 21/5/8/8 | 同 tests | 0 | 0 |

## 3. 静态门禁

| 命令 | 退出码 | 备注 |
|---|---|---|
| `npm run typecheck` | 0 | `tsc -p tsconfig.json`（含 tests / probes） |
| `npm run typecheck:apps` | 0 | shell + server |
| `npm run build:shell` | 0 | 仅既有 chunk 体积提示 |
| `git diff --check` | 0 | 无空白错误 |

## 4. 基线行为探针

| 文件 | 内容 |
|---|---|
| `baseline-probes-before.txt` | 修复前 10 条 RED（缺陷复现），exit 1 |
| `baseline-probes-after.txt` | 修复后 10 条 GREEN，exit 0 |
| `baseline-probes.ts` | 修复前版本源码（当时存在的公开接口） |
| `baseline-probes-after.ts` | 修复后版本源码（改用生产接线） |
| 仓库内 | `tests/probes/baseline-3e4r2.ts`（可重跑） |

## 5. 变异探针

| 文件 | 内容 |
|---|---|
| `probes.py` | 驱动脚本（每个探针独立还原 + SHA-256 校验；`cancelled` 记为 HANG 不算 BITTEN） |
| `mutation-probes.txt` | 14 次运行结果（12 BITTEN / 2 SURVIVED / 0 HANG / restore 全 OK） |

## 6. 冻结文件指纹（修复前）

`pre-r2.sha256`：`sync-store.ts`、`WorkspaceContext.tsx`、`verified-projects-coordinator.ts`、
`DocumentActionsContext.tsx`、`verified-projects.ts`、`add-project.ts`、`remove-project.ts`、
`mode-switch.ts`、`workspace-reducer.ts` 的 SHA-256（修复前）。
