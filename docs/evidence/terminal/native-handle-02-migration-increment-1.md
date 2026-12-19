# NATIVE-HANDLE-02 生产迁移 · 增量 1：生产原生启动模块（创建期绑定 + 租约 + 边界）

日期：2026-12-19
分支：`wip/terminal-h08-independent-windows`（父提交 `5ea066a1`，T4 任务书）
状态：增量 1 本地门禁 PASS；同 SHA CI 三条工作流 success（Run 50447491364 原生（含新步骤 step 5 success）/ 50447491266 双平台 / 50447491329 harness，SHA `092c69a2`）；**尚未接线到 owner/pty**，旧 PID 路径仍在，H02a/H02b 仍为预期 RED。

## 1. 新增/改动

- 新增 `plugins/terminal/native/windows/binding.gyp`、`terminal_launcher.cc`（C++17 / Node-API v8，沿用既有原生模块构建模式）。
  - `createJob()`：kill-on-close Job 租约，`close()` 幂等。
  - `launch({application, args, cwd, environment, jobs})`：校验全部输入后 `CreateProcessW(CREATE_SUSPENDED | CREATE_UNICODE_ENVIRONMENT | EXTENDED_STARTUPINFO_PRESENT | CREATE_NO_WINDOW)`；`jobs` 非空时用 `PROC_THREAD_ATTRIBUTE_JOB_LIST`，创建后立刻用原始 `hProcess` 校验 `IsProcessInJob`，失败即终止+等待+关闭后抛错；返回挂起的进程租约（`inJob/resume/waitExit/terminate/close`）。原始 HANDLE 不进入 JS；无 PID 打开/终止路径。
  - 边界：命令行含 NUL ≤ 32767（`measureCommandLine` 与 `launch` 共用同一构造/校验）；环境块 ≤ 32767，键只接受白名单（与 `ownerEnvironment` 一致的 24 个键），未知键、重复键（忽略大小写）、含 `=`/NUL 一律拒绝；`args` ≤ 64 项、无引号/NUL；`cwd`/`application` 必须是存在的绝对路径。
- 新增 `tools/build-terminal-launcher-native.mjs`（非 Windows x64 直接退出 2，不回退；`npx node-gyp@13.1.0 rebuild`）。
- 新增契约 `tests/spikes/terminal/contracts/terminal-native-launch.test.mjs`（6 例，H02-N01…N06）。
- `.github/workflows/terminal-03c-b1-native-owner.yml`：在原生 job 增加一步「构建生产启动模块 + 跑新契约」（仅 h07 / h08 收口分支）。

未改：`windows-owner.ts`、`windows-owner-process.ts`、`windows-lifetime-guard*.ts`、协议、会话/生命周期、PTY；旧 `job.assign(pid)` 两处仍在。

## 2. 先红后绿

- 红：新契约首次运行 `MODULE_NOT_FOUND`（尚无 `terminal_launcher.node`）。首次红时测试内模块相对路径写错，修正为 `plugins/terminal/native/windows/build/Release/terminal_launcher.node` 后仍红（未构建）。
- 绿：本地用 MSVC BuildTools（`D:\code_software\vs\tools\BuildTools`）+ node-gyp 13.1.0 编译通过（仅 NOMINMAX 重定义与 /std 版本覆盖两条警告），6/6 PASS。
- 转绿过程中修正过一处测试夹具：N05 初始只给 `TEMP` 一个环境变量，Node 子进程未写出报告；改为同时给 `SystemRoot` 并按块长公式 `SystemRoot + TEMP + 19` 精确到 32767，断言未放宽。

## 3. 变异探针（每个都重新编译，测完还原并重建，最终 6/6 复绿）

| 探针 | 变异 | 结果 | 咬住 |
|---|---|---|---|
| A | 跳过 `PROC_THREAD_ATTRIBUTE_JOB_LIST` 属性 | pass 5 / fail 1 | 仅 H02-N02（成员校验/挂起语义） |
| C | 命令行上限放宽到 65536 | pass 5 / fail 1 | 仅 H02-N04（精确 32767/32768） |
| D | 环境块上限放宽到 100000 | pass 5 / fail 1 | 仅 H02-N05（精确 32767/32768/金丝雀键） |

## 4. 本地门禁（提交前，Node v22.23.4，本机 Windows 11 x64 build 26200）

| 门禁 | 结果 |
|---|---|
| 新契约 `terminal-native-launch.test.mjs` | 6 pass / 0 fail |
| `npm run test:p0` | 3534 tests：3531 pass / 0 fail / 2 skipped / 1 todo，exit 0 |
| `npm run typecheck` | 通过 |
| `npm run typecheck:apps` | 通过 |
| `npm run build:shell` | 通过 |
| `git diff --check` | 通过 |

## 5. 本增量边界（如实）

- 只是生产原生启动**原语**；`terminal-native-owner` / `pty` / 旧 owner 尚未调用它；`native-handle-legacy-boundary` 的 H02a/H02b 仍为预期 RED（两处 `assign(pid)` 未删）。
- 未做异步 `napi_async_work` 与超时/迟到 `unconfirmed` 语义（任务书第 5 条）：接线增量在 adapter 层用既有 Worker Thread 边界承载阻塞调用，或后续迁移到异步工作；本增量 `launch/resume/waitExit` 为同步有界调用。
- 未定/未做：Host 与 owner/worker 替换 `fork()` IPC 的传输（任务书未决问题 1）——下一增量先出传输设计。
- 未改 `main`、未启用终端执行、H02 仍按任务书由后续增量闭环。

## 6. 下一步（增量 2）

先定并记录 owner/worker 的传输方案（任务书未决问题 1），再把外层 Host→owner 改走 `terminal_launcher`（含真实成员校验、失败清理、abort/超时 unconfirmed），随后内层 owner→worker，最后删除两处 `assign(pid)` 与旧守卫。
