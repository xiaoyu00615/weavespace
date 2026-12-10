# TASK-3E-4-R3 门禁与变异日志清单

- 分支：`wip/ui-f03-b4-04-01-dr01-task3e-4-r3-boundary-closure`
- 基线：`0e5fbc3c490c712f36e86571161f52deaf180c48`
- 环境：Windows（Git Bash）· Node `v22.22.2` · npm `10.9.7`
- 测试临时目录固定为三条独立赋值：`export TEMP=...; export TMPDIR="$TEMP"; export TMP="$TEMP"`
- `*.log` 被 `.gitignore:27` 忽略，故本文件记录运行编号、退出码、字节数与指纹。

## 1. 连续三次全量 `npm run test:p0`（最终字节）

| 运行 | 退出码 | tests | pass | fail | cancelled | skipped | todo | `not ok` 行 | 字节数 | sha256(前 16) |
|---|---|---|---|---|---|---|---|---|---|---|
| run1 | 0 | 2468 | 2465 | 0 | 0 | 2 | 1 | 0 | 555422 | `f77d97915e313b3f` |
| run2 | 0 | 2468 | 2465 | 0 | 0 | 2 | 1 | 0 | 555395 | `7d86db98dff4a8c6` |
| run3 | 0 | 2468 | 2465 | 0 | 0 | 2 | 1 | 0 | 555378 | `31e292b204fe45ec` |

三次是**连续执行**（run1 → run2 → run3，无挑拣、无"删掉失败那次再跑"）。

参考基线 `2451 / 2448 / 0 / 0 / 2 / 1`；本轮 `2468 = 2451 + 17`
（Suite 136 `127 → 141` 新增 14，Suite 137 `16 → 19` 新增 3）。
**未新增 skip / todo**，无 `cancelled`。

### 更早一次全量中复现过的既有抖动（如实保留）

在最终字节之前的一次三连跑里，run1 曾以 `fail 1` 失败于
`tests/suites/103-s11ux02c04r1-metadata-identity-host.test.ts:532` 的 `R1-B03`
（`expected 'moved' / actual 'none'`）。该次运行的原始日志已被最终字节的三次运行覆盖，
失败块原文与指纹保留在 `p0-identity-flake-excerpt.txt`。

- 归类 **RISK-FS-IDENTITY-02**：Host / storage / Suite 103 全部在冻结清单内，本轮零改动；
- **Suite 103 单独连跑 10 次全绿**（22/22 × 10；`suite-103-isolated-run1.log` 为其中一次）；
- 父基线 `2bb0177` 的 `git archive` 干净副本在 R2 轮跑出同一条失败
  （`logs-task3e4-r2/baseline-clone-runs.txt` run1）；
- **未修、未跳过、未改 Suite 89 / 86 / 103 或 storage 实现**；风险保持打开。
  最终字节的三连跑恰好全绿，不据此宣称风险已修复。

### Suite 103 单独连跑 10 次

| 运行 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 | 10 |
|---|---|---|---|---|---|---|---|---|---|---|
| 结果 | 22/22 | 22/22 | 22/22 | 22/22 | 22/22 | 22/22 | 22/22 | 22/22 | 22/22 | 22/22 |

即：该用例只在**全量并发负载**下偶发，单跑稳定——与 R2 的观察一致。

## 2. 定向套件（逐个 `node --test`，完整日志见同目录 `suite-*.log`）

| 套件 | tests | pass | fail | cancelled | 退出码 |
|---|---|---|---|---|---|
| 136（Provider 接线） | 141 | 141 | 0 | 0 | 0 |
| 137（同步提交订阅） | 19 | 19 | 0 | 0 | 0 |
| 132（listProjects fail-closed） | 23 | 23 | 0 | 0 | 0 |
| 133（Host 快照端点） | 10 | 10 | 0 | 0 | 0 |
| 134（Client 快照协议） | 39 | 39 | 0 | 0 | 0 |
| 135（状态机） | 83 | 83 | 0 | 0 | 0 |
| 119（事务终态 / 入口契约） | 12 | 12 | 0 | 0 | 0 |
| 109（身份与重命名归属） | 34 | 34 | 0 | 0 | 0 |
| 33（恢复工作流） | 21 | 21 | 0 | 0 | 0 |
| 79 / 80（恢复接管 / 回收） | 5 / 8 | 5 / 8 | 0 | 0 | 0 |
| 120（恢复收口） | 8 | 8 | 0 | 0 | 0 |
| 54 / 57 / 60 / 61 / 62 / 66 / 68 | 54/16/9/8/7/4/2 | 全绿 | 0 | 0 | 0 |

## 3. 其余门禁

| 门禁 | 退出码 | 关键输出 |
|---|---|---|
| `npm run typecheck` | 0 | `tsc -p tsconfig.json` 无输出 |
| `npm run typecheck:apps` | 0 | shell + server 两侧均无输出 |
| `npm run build:shell` | 0 | 仅既有 chunk 体积提示 |
| `git diff --check` | 0 | 无空白错误 |

## 4. 基线行为探针

- 修复前：`baseline-probes-before.txt`（7/7 RED）与 `baseline-probes-before.ts`
- 修复后：`baseline-probes-after.txt`（7/7 GREEN）与 `baseline-probes-after.ts`
- 工作副本：`tests/probes/baseline-3e4r3.ts`（不参与 `test:p0`，但被 `typecheck` 检查）

## 5. 变异探针

- 驱动脚本：`probes.py`（每个探针独立还原；多编辑按内存副本累加后一次落盘）
- 结果：`mutation-probes.txt`（17 次运行，逐条 `restore=OK`）
- 判定只认 `fail > 0`；`cancelled` 记为 HANG，不算 BITTEN。

## 6. 文件指纹

修复前：`pre-r3.sha256`；修复后：`post-r3.sha256`。

`apps/shell/src/state/verified-projects.ts` 修复前后同为
`b9c0284c3283566da64120f4733bda6bae4e9cdf6dca34d2669362552a4fda37`（逐字节未改）。
