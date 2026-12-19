# NATIVE-HANDLE-02 生产迁移 · 增量 2c：内层（owner → worker）原生接线与 H02 闭环

日期：2026-12-19
分支：`wip/terminal-h02-inner-native-20261219`（从 `main` `17df42d5` 起；实现 `3001834f`）
状态：增量 2c 本地门禁 PASS；同 SHA 三条 CI 成功（`3001834f`）。H02 两处 PID 边界均已迁移（H02b 转绿），H02 代码迁移闭环。

## 1. 范围与结果

| 边界 | 迁移后 |
|---|---|
| owner → worker（内层终端 Job） | owner 进程用同一个原生模块 `createJob()`，`launch(CREATE_SUSPENDED + PROC_THREAD_ATTRIBUTE_JOB_LIST [inner])`：worker 自动继承外层 Job 并显式进入内层 Job；先 `lease.inJob(job)` 证明成员才 `resume()`，未证明则用保留的原始句柄终止、关 Job、失败关闭 |
| owner ↔ worker 通信 | 每次启动生成全新随机命名管道 + 32 字节令牌，只经 `WEAVESPACE_TERMINAL_CHANNEL` 注入 worker；`windows-pty-worker.ts` 与所有夹具改为 `connectChannel`，不再使用 `fork`/`process.send`/`disconnect` |
| 环境隔离 | `workerEnvironment()` 只保留允许列表进程环境 + worker 自己的新通道凭据；外层通道令牌不会进入 worker（纯构造断言 + 运行时夹具双证）；PTY 里的 shell 环境仍不含任何 `WEAVESPACE_*` |
| 清理与证明 | 原生 Job 新增 `terminate()`（`TerminateJobObject`）替代旧 `job.terminate`；owner 清理顺序：内层 Job `terminate(1)` → 轮询保留的原始进程 `waitExit(0)` 观察 worker 退出 → `job.activeCount()===0` 证明内层 Job 清空 → `close()` 恰好一次 → 发送 `released` 并 `flush(2000)` → 退出码 0；任一环不成立均为 `unconfirmed` |
| 自然退出分类 | 私有管道随进程退出关闭；沿用旧 IPC 的 100ms 宽限，以保留的原始进程句柄退出状态分类 `exited`/`fault`，不把自然退出误报为协议故障 |
| 旧路径删除 | `git grep` 在 `apps/packages/plugins` 中 `job.assign(`、`assign(pid`、`@seydx/win-job`、`win-job` 为 0；终端插件内 `fork(`、`child_process`、`process.send` 为 0（其余 `child_process` 命中为既有原生确认弹窗模块，与终端无关）；`@seydx/win-job` 只保留在 `tests/spikes/terminal` 的旧基线对照（`T03CB1-P01/P02`）与 H0x 原型夹具 |

H02 迁移闭环：外层（增量 2b）+ 内层（本增量）都只走“创建期绑定 + 原始句柄 + 私有通道”，无 PID 回退开关。

## 2. 变更文件

- `plugins/terminal/native/windows/terminal_launcher.cc`
  - Job 租约新增 `terminate(code=1)`：校验未关闭后调用 `TerminateJobObject(handle, code)`，失败抛错。
- `plugins/terminal/host/windows-native-launcher.ts`
  - `TerminalNativeJob` 新增 `terminate(code?)`；`wrapJob` 校验参数为安全整数（0..0xffffffff）并返回布尔。
- `plugins/terminal/host/windows-owner-protocol.ts`
  - 拆分 `decodeOwnerOptions(raw)`（Host 侧原始配置，字段：`workerEntry/workerArgs/startupMs/cleanupMs/pty?`）与 `decodeOwnerConfig(raw)`（发往 owner 的线配置，另含必填 `nativeLauncherEntry`）；移除旧 `jobModuleEntry`。
  - `ownerEnvironment(pty, source=process.env)` 支持注入来源；新增 `workerEnvironment(pty, spec, source)`：合并允许列表环境与 worker 自己的通道凭据，外层凭据被过滤。
- `plugins/terminal/host/windows-owner.ts`
  - 使用 `decodeOwnerOptions` 并构造 `OwnerConfig`（把可信 `launcherEntry` 作为 `nativeLauncherEntry` 传给 owner 进程）；外层逻辑不变。
- `plugins/terminal/host/windows-owner-process.ts`（重写内层启动/通信/清理）
  - 启动：`loadTerminalNativeLauncher(nativeLauncherEntry)` 缺失/`createJob` 失败/开通道失败/launch 失败/成员校验失败/resume 失败 → 均 `fault` 且不放行；成功路径 `launch({args:['--experimental-strip-types', workerEntry, ...workerArgs], jobs:[job], environment: workerEnvironment(...)})`。
  - 接受 worker 通道连接后发送 `go`（PTY 版带 `identity`）；PTY 仍要求 `shell` 通知后回 `admit`，再收 `ready`；worker 发来的 PTY 帧只允许 `output/inputAck`（Host→worker 帧只允许 `write/resize/interrupt/outputAck`，方向校验与旧实现一致）。
  - 清理/释放/退出码/`released` flush 语义与旧版一致，但全部改用原生 Job 租约与原始进程句柄；进程退出轮询 20ms 不阻塞事件循环；管道关闭 100ms 宽限后仍未见退出才判 `fault`。
- `plugins/terminal/host/windows-pty-worker.ts`
  - 私有通道启动：解码 `WEAVESPACE_TERMINAL_CHANNEL`、`connectChannel`、`onMessage/onFault`；`send()` 改为 `channel.send()`；PTY 自然退出先 `channel.flush(2000)` 再退出；shell/PTY spawn 与有界输出/信用协议不变。
- `plugins/terminal/host/windows-pty.ts`
  - PTY 配置去掉 `jobModuleEntry`；`createWindowsPtyAdapter(raw, launcherEntry?)` 可注入可信原生模块入口（仅测试故障注入使用）。
- 测试夹具（`tests/spikes/terminal/`）
  - 新增 `native-channel-worker-fixture.mjs`（ready/early-exit/wait/bad-ready/natural-exit 私有通道握手）、`outer-env-worker-fixture.mjs`（替换 `.cjs`，记录收到的 `WEAVESPACE_*` 键并完成握手）、`fault-launcher-fixture.cjs`（替换 `fault-job-fixture.cjs`，在 owner 上下文包装原生 Job/租约注入 terminate 阻塞与 close 证明丢失）、`missing-inner-launcher-fixture.cjs`（owner 上下文内层绑定不可用）、`false-membership-launcher-fixture.cjs`（owner 上下文成员校验恒 false 并记录调用序列）。
  - `tree-host-fixture.mjs` 去 `jobModuleEntry`，故障模式通过 `createWindowsPtyAdapter` 注入故障原生入口。
  - 保留 `native-owner-fixture.cjs` 仅供旧基线 `T03CB1-P02`。
- 测试
  - `terminal-native-launch.test.mjs` 增 `H02-N09`（Job terminate 终止活成员、activeCount 清空、关闭后拒绝）→ 9 例。
  - `terminal-outer-native.test.mjs` 去 `jobModuleEntry`；`H02-O05` 改为“worker 只收到自己的新通道凭据、不含其它 `WEAVESPACE_*`”，并增加 `workerEnvironment` 含外层金丝雀键的纯构造断言；`H02-O07` 假模块补 `terminate`；8 例。
  - `terminal-guarded-owner.test.mjs` 重写为真实内层原生链路：O01 真实运行→释放、O02 真实 CMD shell、O03 启动超时仍证明清理、O04 畸形/旧字段拒绝、O05 内层绑定缺失失败关闭、O06 内层成员校验失败绝不 resume（记录调用）→ 6 例。
  - `terminal-native-owner.test.mjs` 适配私有通道 worker 夹具（保留 P01/P02 旧包基线），9 例；`terminal-pty-integration.test.mjs` 去 `jobModuleEntry`，7 例；`tests/suites/260-terminal-launch-support.test.ts` 去 `jobModuleEntry`。
  - `native-handle-legacy-boundary.test.mjs`：P01 真实嵌套 owner 释放需证明内层 Job 清空；H02a 外层源码无旧 PID 路径；H02b **转绿**：内层源码无 `fork/child_process/assign/win-job/@seydx/process.send`、使用原生启动且 `jobs:[job]`，PTY worker 无 `process.send` 且使用私有通道。
- 工作流（仅分支触发条件）
  - `terminal-03c-b1-native-owner.yml`、`terminal-03b-b-owner.yml`、`terminal-h07-independent-harness.yml` 加入 `wip/terminal-h02-inner-native-20261219`，其余断言/超时未改。

## 3. 先红后绿与过程中真实失败

- **O02 首次失败（真实缺陷）**：新 `dispatchWorker` 对 worker→Host 的 PTY 帧方向条件写反（`!toWorker(frame)` 应为 `toWorker(frame)`），导致 shell 初次输出即被判 fault；会话先 running 后 failed。修正后 O02 通过。
- **V03 首次失败（真实缺陷）**：worker 自然退出关闭私有管道早于 20ms 退出轮询，被误分类 `fault`（期望 `exited`/最终 `closed`）。加入 100ms 宽限并以保留句柄退出码分类后 V03 通过。
- **进程树故障注入首轮失败（测试夹具缺陷）**：故障夹具只包装 Job，导致原生封装把包装对象传给真实租约 `inJob` 失败，三个故障用例在启动阶段即 `closing`。夹具改为同时包装租约并做 Job 令牌映射后，故障 3/3 通过（故障注入本身语义未放宽）。
- **H02-O05 预期更新**：旧断言“内层 worker 无任何 `WEAVESPACE_*`”在私有通道下改为“仅有自己的新 `WEAVESPACE_TERMINAL_CHANNEL` 且外层凭据不泄漏”，并保留外层金丝雀构造断言；不是放宽。
- `H02-N09` 随 `Job.terminate` 一并加入（未单独记录实现前红跑）；其判别力由探针 D 与 O02 释放证明覆盖。
- 最终：受影响 7 个契约文件 **51/51**（native-launch 9、channel 9、outer-native 8、boundary 3、native-owner 9、guarded-owner 6、pty-integration 7）；本地真实进程树默认 **5/5**、故障注入 **3/3**、生命周期 **2/2**。

## 4. 变异探针（全部还原）

| 探针 | 变异 | 结果 |
|---|---|---|
| A | `windows-owner-process.ts` 跳过内层成员校验（`if (false && !member)`） | H02-G2-O06 失败：`worker must never resume before membership proof` |
| B1 | 去掉 launch 的 `jobs: [job]`（内层创建期绑定） | HANDLE-H02b 失败：真实 owner 不能完成释放（`owned` 实际 `not-acquired`） |
| B2 | 在 owner 源码重新引入 `@seydx/win-job` / `job.assign(pid)` 标记 | HANDLE-H02b 失败：`inner owner source still contains legacy fork/PID path` |
| C | `workerEnvironment` 不再过滤来源环境 | H02-O05 失败（`owned` 实际 `not-acquired`，非白名单/超限环境被拒；纯构造断言同样覆盖） |
| D | 清理阶段跳过内层 `job.terminate(1)` | H02-G2-O02 失败：PTY 关闭 `released` 实际 `unconfirmed` |

还原后复跑：七契约 51/51 全绿；`grep -c "jobs: \[job\]"` 为 1，源码与还原前一致。

## 5. 本地门禁（Node v22.23.5，本机 Windows 11 x64 build 26200）

| 门禁 | 结果 |
|---|---|
| 受影响终端契约 | 51 pass / 0 fail |
| 真实进程树 / 故障 / 生命周期 | 5/5、3/3、2/2 |
| `npm run test:p0` | 3560 tests：3557 pass / 0 fail / 2 skipped / 1 todo，exit 0 |
| `npm run typecheck` | 通过 |
| `npm run typecheck:apps` | 通过 |
| `npm run build:shell` | 通过 |
| `git diff --check` | 通过 |

## 6. CI 记录（同分支，固定 SHA `3001834f`）

三条工作流全部 `success`（无失败步骤）：

| 工作流 | Run | 结果 |
|---|---|---|
| TERMINAL-03C-B1 Windows native owner | `50462224289` | `native-owner` 全步骤成功：构建+启动契约（步骤 5）、通道契约（6）、owner 生命周期（7）、PTY 集成（8）、独立重复（9）、真实进程树（10）、Ctrl+C 独立重复（11）、PS5.1 锁定安装（12）、故障注入（13）、生命周期对照（14）、外层契约（15）、G2 guarded owner 新 6 例（16）、AI/终端确认回归（17/18）、H07/H08 原型步骤（22–27） |
| TERMINAL-03B-B 双平台 owner 回归 | `50462224282` | `focused (windows-latest)` 与 `focused (ubuntu-latest)` 均成功（步骤 4–18 全部成功） |
| H07/H08 独立验收回归 | `50462224317` | `h07-harness (pwsh)` 与 `(powershell)` 均成功 |

### 文档提交 `e83d29ec` 的 CI 记录（仅文档变更）

- `50462786420`（H07/H08 独立回归）成功；`50462786540`（双平台）成功；`50462786480`（native-owner）**失败**于步骤 26「H08-RED-04B forced Owner/Worker exit and nested Job cleanup」。
- 该步骤是未改动的 H08 原型 C#/PowerShell 夹具（`run-handle-owner-worker-crash.ps1`），与 2c 代码无关：同一代码树 `3001834f` 的步骤 26 在 Run `50462224289` 已成功；本地以 pwsh 7 与 Windows PowerShell 5.1 按工作流同样参数复跑该脚本均 2/2 PASS。匿名 API 无法下载 job 日志（403），根因未能从 CI 日志确认；首败记录保留，未放宽任何断言。
- 记录本首败的文档提交 `61c4c1df` 触发三条工作流 `50463399104` / `50463399105` / `50463399140` 全部 `success`（native-owner 含步骤 26 成功），与本地复跑一致，支持将其判为 CI 阶段性偶发。

## 7. 边界与下一步

- 未合并 `main`、未发布、未启用 DSH；未开启终端 UI/执行（04/05/06 未做）；未改 AUTH/发布通道。
- H02 代码迁移与边界测试闭环；下一步进入 **T5（03 收口复验）**：在同一固定 SHA 上按 03 验收清单复核真实 shell 树、审批/撤销/中断恢复、失败清理证据，并更新对应文档与评审；随后才是 04 UI（G-TERM 方案 A：Dock 内嵌、独立 loopback、第一方可信父页面，需先写威胁模型）。
- 另：`main` 在合并 AUTH-03 后 `p0-regression` 因 CI 未构建原生存储模块失败（`tests/suites/263` 顶层 require `ai_session_native.node`），已在独立分支 `fix/main-p0-native-addon-20261219`（`f36ecc32`、`02849490`）修复并由发布工作流 Run `50461055086` 全 job 成功验证，等用户建 PR/合并。
