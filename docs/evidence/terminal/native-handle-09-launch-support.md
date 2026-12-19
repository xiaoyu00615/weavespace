# NATIVE-HANDLE-09 启动支持门禁：fail-closed、无 PID 回退

日期：2026-12-19
分支：`wip/terminal-h08-independent-windows`（父提交 `bc56d5d1`）
状态：**本地门禁 PASS**；同 SHA CI 三条工作流 success（Run 50443974358 / 50443974346 / 50443974448，见 [H10 记录](native-handle-10-full-regression.md)），Artifact 原始计数待有凭据复核。

## 1. 范围（EXTEND，非新架构）

按 [H08 最终裁决与 H09 任务书](native-handle-08-green-audit.md) 第 5 节执行：

- 新增 `plugins/terminal/host/windows-launch-support.ts`：唯一判定入口
  `evaluateWindowsLaunchSupport({platform, arch, osRelease})`，返回冻结的
  `{supported:true, windowsBuild}` 或 `{supported:false, reason}`，
  reason ∈ `unsupported-platform` / `unsupported-architecture` / `unsupported-windows-build`。
  支持矩阵：Windows 11 x64，build ≥ 26100。
- 五处内联平台判断改为调用该门禁：
  `windows-owner.ts`（adapter，支持注入判定以便负对照）、
  `windows-owner-process.ts`、`windows-lifetime-guard.ts`、
  `windows-lifetime-guard-thread.ts`、`windows-pty-worker.ts`。
- 门禁只做前置拒绝：不支持的平台/架构/构建在创建 owner、Job 或加载原生绑定之前就返回拒绝，
  不存在任何 PID 回退路径；协议、会话生命周期、守卫超时与 `windows-pty` 均未改动。

## 2. 先红后绿

红测：`tests/suites/260-terminal-launch-support.test.ts`（6 个用例）。

- 首次运行（实现前）：`ERR_MODULE_NOT_FOUND` 指向不存在的
  `plugins/terminal/host/windows-launch-support.ts`，`pass 0 / fail 1`。
- 实现后：`tests 6 / pass 6 / fail 0 / cancelled 0 / skipped 0 / todo 0`。
- 后来修正测试一处类型（`notify` 返回 `boolean`），属测试夹具类型，不改变断言。

| 用例 | 断言 |
|---|---|
| H09-01 | linux/darwin → `unsupported-platform`；arm64/ia32 → `unsupported-architecture`；平台优先于架构 |
| H09-02 | `parseWindowsBuild` 仅接受 `10.0.<build>`（可带第 4 段）；畸形值全部拒绝；19045、22631、26099 均 `unsupported-windows-build` |
| H09-03 | 26100、26200 接受；当前主机真实环境判定与公式一致 |
| H09-04 | 畸形输入（缺字段/多字段/非字符串平台或架构/数组/null/字符串）抛 `Invalid launch support input`，不静默放行 |
| H09-05 | 注入拒绝判定时 `createWindowsOwnerAdapter` 返回 `{status:'not-acquired'}`，不发通知，不触碰缺失的 worker/绑定路径 |
| H09-06 | 注入通过判定时，已中止上下文仍返回 `not-acquired`（保持原有行为） |

## 3. 变异探针（验证测试判别力，均已还原）

| 探针 | 变异 | 结果 | 咬住的用例 |
|---|---|---|---|
| A | 去掉构建号下限比较（`build < 26100` 不再拒绝） | `pass 5 / fail 1` | 仅 H09-02 |
| B | adapter 忽略 `support.supported`（只保留中止判断） | `pass 5 / fail 1` | 仅 H09-05 |

## 4. 本地门禁（提交前，Node v22.23.4，本机 Windows 11 x64 build 26200）

| 门禁 | 结果 |
|---|---|
| `npm run test:p0` | 3534 tests：3531 pass / 0 fail / 2 skipped / 1 todo，exit 0（约 82 s） |
| `npm run typecheck` | 通过 |
| `npm run typecheck:apps` | 通过 |
| `npm run build:shell` | 通过 |
| `git diff --check` | 通过 |

## 5. 边界与未验证

- 未改 `main`、发布通道、DSH、终端启用状态；H02 生产迁移仍 HOLD。
- 未在本提交上重跑独立 Windows 沙盒与 GitHub CI 全量回归（属 H10）。
- 门禁只覆盖平台/架构/构建；原生绑定缺失/形状错误的现有拒绝逻辑保留（owner 进程
  `binding.supported!==true || typeof binding.Job!=='function'` → `stop('fault')`，
  guard 线程同理），本次未改动其行为。
- 26200 的 H07/H08 拓扑证据是非独立模式（宿主在 Job 内），不当作独立门禁。
- 不宣称创建者在 CreateProcessW 内核执行中途死亡具备事务原子性。

## 6. 下一步

推送本提交并触发 H10：同一固定 SHA 重跑原生全套、双平台各 187 与既有契约；
保留首败，0 fail/0 skip/0 TODO 才判 GREEN。
