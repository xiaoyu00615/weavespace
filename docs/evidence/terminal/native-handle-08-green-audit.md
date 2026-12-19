# NATIVE-HANDLE-08 最终裁决：GREEN（两项遗留裁决 + H09/H10 任务书）

日期：2026-12-19
状态：**H08 GREEN（仅原型/集成边界范围）**；H02 生产迁移仍 HOLD，需另行任务书与批准。
本页只做裁决与任务书面，不改生产启动器、Host、插件、`main` 或发布通道。

证据基线：

- H08 集成候选：`6d1c30affdeff7aa74e46a4e5e3fde2a2b33b592`（分支 `wip/terminal-native-handle-h07`）
- 独立 Windows 证据：`8100020e2accae4b0dd9ccf62985bef329e6a447`（分支 `wip/terminal-h08-independent-windows`）
- 本机 build 26200 补测：`bc56d5d1`（同分支当前 HEAD，工作区干净）

## 1. 已闭环的 H08 门禁（引用既有证据）

| 门禁 | 证据 | 结果 |
|---|---|---|
| RED-01 继承外层 Job + Host 唯一外层句柄 last-close | Run 50204290679（windows，`6d1c30af`） | PASS |
| RED-02 私有管道 + HANDLE_LIST 帧协议 | 同上 | PASS |
| RED-03 异步原生/取消/迟到结果 + 30 秒 watchdog | 同上 | PASS |
| RED-04A 精确帧上限 256 KiB / 4096 B、128 KiB 队列、句柄金丝雀、最小环境 | 同上 | PASS |
| RED-04B Owner/Worker 强制退出 4→2→1→0 | 同上 | PASS |
| RED-04C 组合命令行 32767（含 NUL）精确接受 / 超限在 CreateProcessW 前拒绝；环境块 32767 精确 / 超限拒绝 / 非允许项秘密金丝雀不传入子进程 | 同上 + 独立 Windows | PASS |
| 同 SHA 全回归 | Run 50204290525：Windows 187/187、Ubuntu 187/187；Run 50204290679：Windows 专项 48 次 | PASS |
| 独立 Windows x64 桌面（Windows Sandbox） | `8100020e`：H07 3/3 ×2 引擎、H08 拓扑 2/2 ×2 引擎，四次均 `independentMode=true`、`supervisorInAnyJob=false` | PASS |
| 独立 Windows 证据的 CI 回归 | Run 50346850064、Run 50433271010 | success |

## 2. 裁决一：声明的支持矩阵

- 产品目标（`docs/09`）：Windows 11（本机验收目标）。
- 已实测构建：
  - **build 26100**：Windows Sandbox 独立模式（H07 3/3 ×2、H08 拓扑 2/2 ×2）；CI 同为 26100。
  - **build 26200**：本机交互桌面非独立模式补测（`bc56d5d1`），四组运行 H07 3/3、H08 拓扑 2/2，均 0 失败；`independentMode=false`、`supervisorInAnyJob=true`（本机宿主在 Job 内，属环境事实，不当作独立证据）。摘要见 [build 26200 合并摘要](native-handle-08-build-26200-local/combined-summary.json)。
- **裁决：原生句柄启动路径的受支持矩阵收窄为 Windows 11 x64，build ≥ 26100。**
  - 26100 有独立 + CI 证据；26200 有本机非独立拓扑/生命周期证据。
  - Windows 10、build < 26100 的 Windows 11、非 x64、非 Windows：**不支持**，由 H09 在启动前 fail-closed 拒绝，不回退到旧 PID 路径。
  - build 22000–26100 之间未测，不进入受支持矩阵；如要扩大矩阵，需逐构建补 H07/H08。
  - 26200 目前只做过 H07/H08 拓扑与生命周期，未做独立模式复验；不宣称为独立证据。

## 3. 裁决二：原型超时首败

- Run 50098626659（SHA `4508b009`，`wip/terminal-native-handle-h07`）：Windows 作业出现既有无关用例（root-security / volume-probe）的 PowerShell 启动超时；Ubuntu 187/187 通过；失败作业重跑后 Windows 187/187 通过，未放宽任何断言。
- 30 秒 fail-closed 原生 watchdog 在 `ad914721` 加入；含 watchdog 的候选 `f027f72b`：Run 50099850169（Windows/Ubuntu 各 187/187）、Run 50099850170（原生 48/48、H08-RED-03 7/7）通过，watchdog 未被触发。
- **裁决：该首败是既有无关测试在 CI 上的偶发启动超时，不是本原型缺陷。** 原始首败保留；不修改、不放宽断言；watchdog 行为以 `f027f72b` 的通过证据为准。

## 4. H08 结论

H08 = **GREEN**（原型/集成边界范围）。不包含、也不代表：

- H02 生产迁移（仍 HOLD，需另行任务书、红测与批准）；
- H09（不支持平台/构建/绑定失败 fail-closed）与 H10（同 SHA 全回归）；
- 03C-C 真实 ConPTY shell 树证据（按 03C-C 自己的退出判据单独审计）；
- 不宣称创建者在 CreateProcessW 内核执行中途死亡具备事务原子性。

## 5. H09 任务书：不支持平台/构建/绑定失败一律 fail-closed，无 PID 回退

### 5.1 能力审计（实现前）

| 需求 | 现有模块 | 现有接口 / 测试 | 缺口 | 决策 |
|---|---|---|---|---|
| 平台/架构不支持时拒绝 | `plugins/terminal/host/windows-owner.ts`、`windows-owner-process.ts`、`windows-lifetime-guard.ts`、`windows-lifetime-guard-thread.ts`、`windows-pty-worker.ts` | 五处内联 `process.platform!=='win32' \|\| process.arch!=='x64'`；`terminal-guarded-owner`、`terminal-native-owner` 契约 | 无单一权威判定；无 OS build 门禁 | EXTEND：抽出 `windows-launch-support.ts` 单一判定，五处改用它 |
| 不支持的 Windows 构建拒绝 | 无 | 无 | 声明矩阵为 build ≥ 26100，但代码不检查构建号 | 同上 |
| 原生绑定缺失/形状错误拒绝 | `windows-owner-process.ts`、`windows-lifetime-guard-thread.ts` | `binding.supported!==true \|\| typeof binding.Job!=='function'` → fault/failed | 检查内联、无显式负对照说明不调用 `job.assign(pid)` | 保留现有检查；门禁先于 spawn 判定平台/构建，失败即不启动任何进程 |
| 无 PID 回退 | 生产 owner / guard 只走自有对象 | 原型 `H05-H09-native-failure-no-fallback` | 需明确“不支持的构建/平台时 adapter 直接 not-acquired”的负对照 | 新增套件 260 断言拒绝结果且不产生通知 |

### 5.2 红测清单（先红后绿）

新增 `tests/suites/260-terminal-launch-support.test.ts`：

1. 非 win32 → `{supported:false, reason:'unsupported-platform'}`；
2. 非 x64 → `{supported:false, reason:'unsupported-architecture'}`；
3. `osRelease` 缺失/畸形/低于 26100（如 `10.0.19045`）→ `{supported:false, reason:'unsupported-windows-build'}`；
4. `10.0.26100`、`10.0.26200` → `{supported:true, windowsBuild}`；
5. 非法输入（非对象/多字段/非字符串）→ 抛错（内部契约，不静默通过）；
6. `createWindowsOwnerAdapter` 注入 `supported:false` 判定 → `{status:'not-acquired'}`，不发通知、不启动 owner；
7. 本次通过判定仍走原有正向路径（不改变现有契约）。

### 5.3 变更预算

- 新增 `plugins/terminal/host/windows-launch-support.ts`（纯判定，≤ 90 行）；
- 修改 `windows-owner.ts`、`windows-owner-process.ts`、`windows-lifetime-guard.ts`、`windows-lifetime-guard-thread.ts`、`windows-pty-worker.ts`：仅把内联平台/架构判断替换为统一门禁（不改协议、不新增状态、不改生命周期）；
- 新增 `tests/suites/260-terminal-launch-support.test.ts`；
- 证据 `docs/evidence/terminal/native-handle-09-launch-support.md`。

退出判据：套件 260 先红后绿；`test:p0`、`typecheck`、`typecheck:apps`、`build:shell`、`git diff --check` 通过；未改 `main`、未改发布通道、未启用终端执行。

## 6. H10 任务书（H09 之后）

- 固定同一 SHA 重跑：原生全套（含 H07/H08-04C、PTY 重跑）、双平台各 187、既有契约；保留首败、0 fail/0 skip/0 TODO 才算通过。
- 复用既有 CI 工作流，只加本次分支触发条件；不改断言、不改超时预算。

## 7. 下一步

单一下一步：执行 H09（先红测后实现），完成本地门禁并推送；随后进入 H10 同 SHA 全回归。
