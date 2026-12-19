# NATIVE-HANDLE-02 生产迁移任务书（T4）

日期：2026-12-19
状态：**任务书（待批准）**。本轮只写文档，不改生产启动器、Host、插件、`main`、发布通道。
前置：H08 GREEN（[08 最终裁决](native-handle-08-green-audit.md)）、H09（[启动支持门禁](native-handle-09-launch-support.md)）、H10（[同 SHA 回归](native-handle-10-full-regression.md)）。
实施记录（2026-12-19）：增量 1 [原生启动模块](native-handle-02-migration-increment-1.md)、增量 2a [私有通道方案](native-handle-02-transport-design.md)、增量 2b [外层接线](native-handle-02-migration-increment-2b.md)、增量 2c [内层接线与 H02 闭环](native-handle-02-migration-increment-2c.md)。两处 PID 边界已迁移且旧路径清零；下一步 T5（03 收口复验）。

## 1. 目标

把生产终端启动路径里的**两处按 PID 的 Job 绑定**，换成“创建时就绑定 + 保留原始进程句柄”的方式，并删除旧路径，不保留回退开关：

| # | 边界 | 现状 | 目标 |
|---|---|---|---|
| 1 | Host → owner（外层清理 Job） | `windows-owner.ts`：`fork` 起 owner，再由 Worker Thread 里的 `@seydx/win-job` `job.assign(pid)` 事后绑定 | 创建期 `CreateProcessW + PROC_THREAD_ATTRIBUTE_JOB_LIST [outer]`，保留原始 `hProcess/hThread`，校验成员后才显式恢复；外层 Job 句柄只归 Host 持有 |
| 2 | owner → worker（内层终端 Job） | `windows-owner-process.ts`：`fork` 起 worker，再 `job.assign(worker.pid)` | 创建期 `JOB_LIST [inner]`（继承外层 + 显式内层，H08-RED-01 已证），校验成员后才 `go`/恢复；不把外层句柄复制给 owner |

非目标（本任务不做）：开启终端执行/UI（04）、项目绑定与设置（05）、06 终审与合并；不改 `main`、不发版、不启用 DSH；不宣称创建者在 `CreateProcessW` 内核中途死亡具备事务原子性；不新增渲染层能力、不暴露原始句柄/PID。

## 2. 已有能力审计（动手前必读）

| 需求点 | 现有模块/路径 | 现有 API / 扩展点 | 当前证据 | 缺口 | 决策 |
|---|---|---|---|---|---|
| 外层创建期绑定 + 保留原始句柄 | `plugins/terminal/host/windows-owner.ts`、`windows-lifetime-guard.ts`、`windows-lifetime-guard-thread.ts` | `createWindowsOwnerAdapter`、`attachWindowsLifetimeGuard`（Worker Thread 内 `new Job(...).assign(pid)`） | `terminal-guarded-owner` 8 例、`native-handle-legacy-boundary`（H02a/H02b 预期 RED） | 无创建期 `JOB_LIST`、无原始句柄；按 PID 打开 | **NEW** 生产原生模块 + **EXTEND** adapter 接线 |
| 内层创建期绑定 | `plugins/terminal/host/windows-owner-process.ts` | owner 进程 `start()`：`fork(workerEntry)` → `job.assign(worker.pid)` → `pids()` 校验 → `go` | `terminal-native-owner` 9 例 | 同上 | 同上 |
| Shell 进程与继承边界 | `windows-pty.ts`、`windows-pty-worker.ts`（node-pty / ConPTY，固定 `cmd` 或 Windows PowerShell 5.1，PID 仅作成员观察） | `createWindowsPtyAdapter` | `terminal-pty-integration` 7 例、tree/fault/lifetime 证据、03C-C 单独审计 | 迁移后须在真实 shell 下重证继承与清理（不改 shell 选取逻辑） | **REUSE**（仅在迁移后复验） |
| 会话/生命周期/注册表 | `session-supervisor.ts`、`worker-lifecycle.ts`、`session-registry.ts` | 既有单一权威，`AbortSignal` + 代次 | 9/8/6 例 | 无 | **REUSE**，不新建第二套 |
| 帧协议/背压 | `pty-wire.ts`（4096 B 输入、256 KiB 控制帧、128 KiB 队列、16 credits） | `ptyEnvelope/readPtyEnvelope` | 7 例 + H08-04A 原型 | 迁移到私有管道后帧语义不变 | **REUSE**（协议）、传输层随原生模块替换 |
| 启动支持门禁 | `plugins/terminal/host/windows-launch-support.ts` | `evaluateWindowsLaunchSupport`（Win11 x64 build ≥ 26100，否则拒绝） | 套件 260（6 例）+ 两探针 | 无 | **REUSE**，五个边界继续调用 |
| 原生模块构建模式 | `packages/ai/native/windows/binding.gyp`、`packages/storage/native/windows/`、`tools/build-*-native.mjs` | C++17 / Node-API v8 / `node-gyp@13.1.0`，`NAPI_VERSION=8` | 既有 AI/storage 原生模块 | 终端没有自己的原生目录 | **复用模式，NEW 目录**：`plugins/terminal/native/windows/` |
| 原型能力（只读参考） | `tests/spikes/terminal/native/windows/terminal_async_probe.cc`、`SpikeHandleLaunch.cs`、`SpikePipeLaunch.cs` | 导出 `start/cancel/measureCommandLine`，测试夹具 | H01–H08 全部门禁 | 是测试用 C#/C++ 探针，**不是生产依赖**；无生产 API 形状、无加载/打包路径 | **NEW** 生产 Node-API 模块，不复制 C# 夹具 |
| 旧 PID 路径删除 | 上述两处 `job.assign(pid)`、`windows-lifetime-guard(-thread).ts` | — | H02a/H02b RED | 需明确删除条件与防双写 | **EXTEND**（替换并删除） |

## 3. 变更预算（预计文件，超出需先改任务书）

新增：

- `plugins/terminal/native/windows/binding.gyp`、`terminal_launcher.cc`（一个原生启动/租赁模块，单一职责）
- `plugins/terminal/host/windows-native-launcher.ts`（Node 侧唯一加载与不透明租约封装：`launch`/`resume`/`waitExit`/`terminate`/`queryMembership`/`close-once`，不把原始句柄/PID 交给 JS 业务层、不进日志/会话记录）
- `tools/build-terminal-launcher-native.mjs`（沿用既有 build 脚本模式，非 Windows/失败即拒绝，不回退）
- 新契约测试 `tests/spikes/terminal/contracts/terminal-native-launch.test.mjs`

修改（最小接线）：

- `plugins/terminal/host/windows-owner.ts`：外层改走原生创建，删除 `fork(ownerEntry)` 路径依赖
- `plugins/terminal/host/windows-owner-process.ts`：内层改走原生创建，删除 `job.assign(worker.pid)`
- `plugins/terminal/host/windows-lifetime-guard.ts`、`windows-lifetime-guard-thread.ts`：迁移后删除（旧外层 PID 守卫不再存在）
- `plugins/terminal/host/windows-owner-protocol.ts`：消息 schema 不变；仅传输通道与句柄租赁接口调整

不做：`session-supervisor.ts`、`worker-lifecycle.ts`、`session-registry.ts`、`pty-wire.ts`、`windows-pty*.ts` 的逻辑改动。

## 4. 原生边界要求（冻结为验收项）

1. **创建期绑定**：`CreateProcessW + STARTUPINFOEXW`，`PROC_THREAD_ATTRIBUTE_JOB_LIST`；保留原始 `hProcess/hThread`；成员校验通过前不恢复、不放行；显式 `ResumeThread`。
2. **句柄白名单**：`PROC_THREAD_ATTRIBUTE_HANDLE_LIST` 只传私有管道句柄；`bInheritHandles=true`；不泄漏其它可继承句柄；`stdin/stdout` 只走控制通道或 NUL。
3. **不透明租约**：JS 只见不透明对象；原始句柄值不出原生层；PID 仅诊断，禁止 `OpenProcess(pid)` / 按 PID 终止 / 按 PID 绑定。
4. **有界**：命令行 ≤ 32767 UTF-16（含 NUL，精确边界接受、超限在 `CreateProcessW` 前拒绝）；环境块 ≤ 32767 且仅允许白名单键（非允许项秘密金丝雀不传入）；控制帧 ≤ 256 KiB、PTY 帧 ≤ 4096 B、队列 ≤ 128 KiB、16 credits。
5. **异步与迟到结果**：阻塞 Win32 不占 Host 事件循环；超时/取消返回 `unconfirmed`，迟到成功的挂起子进程用保留的原始句柄清理，不得被接纳。
6. **无回退**：原生模块缺失/加载失败/形状不符/构建不支持 → 直接拒绝启动（`not-acquired`/fault），**不得**回退到旧 `job.assign(pid)`。
7. **失败清理**：创建/绑定/恢复/管道任一阶段失败，不留已接纳进程、不执行标记；实例关闭后句柄只关一次。

## 5. 红测清单（先红后绿）

- `native-handle-legacy-boundary.test.mjs` 的 H02a/H02b 由“预期 RED”转为通过（或旧路径删除后对应断言以“无此路径”形式保留）；P01 正向对照保持通过。
- 新契约（Node 侧）：原生创建期绑定成员校验先于放行；原始句柄终止替代 PID 终止；超时/迟到清理；关闭幂等；`binding` 缺失/形状错误拒绝且不 spawn；只读环境金丝雀；命令行/环境超限拒绝。
- 移植 H08 原型断言到生产模块的同一组边界值（32767 / 32768、4096 / 4097、256 KiB、128 KiB、16 credits）。
- 既有契约全部重跑：`terminal-native-owner` 9、`terminal-guarded-owner` 8、`terminal-pty-integration` 7（含独立重复）、`terminal-lifetime-guard`、`terminal-session-*`、`terminal-contract`，以及 03C-C 真实 shell 树 / 故障 / 中断恢复。
- 同 SHA CI：原生全套 + 双平台既有回归，0 fail。

## 6. 迁移顺序、删除条件与兼容

1. 新增原生模块与构建脚本（未接线，默认行为不变）。
2. 外层 Host→owner 改走原生创建；旧 `attachWindowsLifetimeGuard` 仅保留在**未被调用**的旧测试对照中，随后删除。
3. 内层 owner→worker 改走原生创建；删除 `windows-owner-process.ts` 的 `fork + assign(pid)` 与 `windows-lifetime-guard-thread.ts`。
4. 删除 `@seydx/win-job` 在生产 path 的引用（测试夹具可保留）；不允许保留“失败自动回退旧路径”的开关。
5. 兼容与复验：H07/H08 回归、03C-C、03D 仲裁、H10 全回归同 SHA 通过；独立 Windows 沙盒复验一次。

**删除条件**：两处 `assign(pid)` 在 `apps/ packages/ plugins/` 生产代码中 `git grep` 为 0；新契约与既有契约全绿；无回退分支。

## 7. 未决问题（实施前需评审拍板）

1. **Node 侧私有管道接入**：H08 原型只证明了 C# 侧管道；生产要在 Node 里接收/发送有界帧，需确定原生模块是否直接提供双工流（或给 `net.Socket` 一个受控 fd），并给出负对照（不读 Node 私有 `_handle`/`_channel`）。
2. **原生模块打包**：用户机器不应现场编译；需确定预编译二进制随包分发、加载失败即拒绝（H09 已定），以及 Node ABI（当前 22.23.5 / N-API 8）。
3. **默认参数**：startup/cleanup 超时、credit/队列上限沿用现有候选值还是产品默认值。
4. **测试覆盖范围**：是否要求 Windows 多构建各跑一次独立复验，还是沿用 26100 独立 + 26200 非独立。

## 8. 退出判据

- 第 5 节红测先红后绿，变异探针至少覆盖“成员校验前恢复”“PID 回退”“超限不拒绝”三处；
- 第 4 节 7 条全部有对应用例与原始证据；
- 本地门禁（P0、typecheck、typecheck:apps、build:shell、diff check）与同 SHA CI 通过；
- 单独提交任务批准后再动生产代码；未批准前 H02 仍 HOLD。

## 9. 下一步

等用户/审核对第 3、7 节拍板后，进入 T4 实施：先写红测与任务书确认，再改生产代码。
