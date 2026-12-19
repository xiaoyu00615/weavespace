# NATIVE-HANDLE-02 生产迁移 · 增量 2b：外层（Host → owner）原生接线

日期：2026-12-19
分支：`wip/terminal-h08-independent-windows`（父提交 `625aec37`；实现 `0d00c312`；进程树夹具修复 `0ced54e9`）
状态：增量 2b 本地门禁 PASS；同 SHA 三条 CI 成功（`0ced54e9`）。**内层（owner → worker）仍为旧 `fork + assign(pid)`**，H02b 仍为预期 RED，H02 仍 HOLD。

## 1. 范围与结果

只迁移外层 Host → owner 边界，内层 owner → worker 保持旧路径（下一增量 2c）：

| 边界 | 迁移后 |
|---|---|
| Host → owner | `createJob()` + `launch(CREATE_SUSPENDED + PROC_THREAD_ATTRIBUTE_JOB_LIST[outer])`；先 `lease.inJob(job)` 证明成员再 `resume()`；Host 只持有外层 Job 与原始进程句柄的封装租约 |
| Host ↔ owner 通信 | 每次启动随机命名管道 `\\.\pipe\weavespace-terminal-<32hex>` + 32 字节随机令牌；令牌与管道名经 `WEAVESPACE_TERMINAL_CHANNEL` 环境注入 owner；owner 侧 `connectChannel` 握手后收发帧；**无旧父进程 IPC** |
| owner → worker | 暂未改（`fork` + `job.assign(worker.pid)` + 旧 IPC），增量 2c 迁移 |
| 旧外层守卫 | `windows-lifetime-guard.ts`、`windows-lifetime-guard-thread.ts` 与其旧测试 **已删除**；`windows-owner.ts` 不再引用 `fork`/`@seydx/win-job`/`assign` |

## 2. 变更文件

- `plugins/terminal/native/windows/terminal_launcher.cc`
  - 环境白名单加入内部键 `WEAVESPACE_TERMINAL_CHANNEL`（其余非白名单键仍拒绝）。
  - Job 租约新增 `activeCount()`（`QueryInformationJobObject(JobObjectBasicAccountingInformation).ActiveProcesses`）；关闭后调用抛错。
- `packages/terminal-channel/index.ts`
  - 新增 `flush(timeoutMs=5000)`：跟踪 `socket.write` 回调，全部写队列刷出后 resolve；关闭/超时 reject；不改 `send` 帧格式与 256 KiB 上限。
- `plugins/terminal/host/windows-owner-protocol.ts`
  - 新增 `TERMINAL_CHANNEL_ENV`、`createTerminalChannelSpec()`、`encodeChannelEnvironment()`、`decodeChannelEnvironment()`；严格校验管道名前缀/hex 与 64 位 hex 令牌，环境串 ≤1024。
- `plugins/terminal/host/windows-native-launcher.ts`（新增）
  - 唯一加载点与不透明租约封装：`loadTerminalNativeLauncher(entry?)` 缺失/加载失败/`supported!==true`/形状不符一律返回 `null`；`inJob` 只接受本模块产生的 Job 租约；原始 HANDLE/PID 不暴露给业务层。
- `plugins/terminal/host/windows-owner.ts`
  - 外层流程：支持门禁 → `createJob` → 起通道服务端 → 原生启动（`process.execPath --experimental-strip-types ownerEntry`，环境含通道键，注入 `[outerJob]`）→ 成员校验通过才 `resume()` → 20ms 非阻塞轮询 `waitExit(0)` 观察退出 → `server.accept(剩余 startupMs)` → 绑定 PTY（若有）→ 发送 `init`。
  - 成员校验失败：用保留的原始句柄 `terminate(1)`、关闭 Job/服务端、`unconfirmed`，**从未 resume**。
  - 放行 `ready` 前再次用 `lease.inJob(job)` 复核成员。
  - 释放：需同时满足 owner `released` 帧、退出码 0、`job.activeCount()===0` 后关闭外层 Job 才返回 `released`；超时/异常由 watchdog 用原始句柄终止 + 关 Job + 清理超时（`unconfirmed`）；初始化前取消不发内层 close，直接关外层 Job（`KILL_ON_JOB_CLOSE`）并按实际退出收敛。
  - owner 退出后 `activeCount` 短暂等待最多 1s（50×20ms）再判定为空。
- `plugins/terminal/host/windows-owner-process.ts`
  - 启动时解码 `WEAVESPACE_TERMINAL_CHANNEL` 并连接通道；缺失/畸形/连接失败直接 `exit(1)`（无 IPC 回退）。
  - 父通道收发全部改走私有管道；清理末尾 `send('released')` 后 `channel.flush(2000)` 成功才 `exit(0)`，否则 `exit(1)`。
  - 内层 worker 仍 `fork` + `worker.send`（未改）。
- `tests/spikes/terminal/tree-host-fixture.mjs`：删除已废弃的 `guard` 配置字段（真实进程树 / 故障注入夹具仍传给 `createWindowsPtyAdapter`，首轮 CI 因此失败，见 §6）。
- `plugins/terminal/host/windows-pty.ts`
  - PTY 配置去掉旧 `guard` 字段，调用新 `createWindowsOwnerAdapter(config, bindPty)`。
- 删除：`plugins/terminal/host/windows-lifetime-guard.ts`、`plugins/terminal/host/windows-lifetime-guard-thread.ts`、`tests/spikes/terminal/contracts/terminal-lifetime-guard.test.mjs`。
- 测试与工作流：
  - `terminal-native-launch.test.mjs` 增 H02-N07（`activeCount` 活成员/清空/关闭拒绝）、H02-N08（通道键白名单放行且其他 `WEAVESPACE_*` 仍拒绝）→ 8 例。
  - `terminal-channel.test.mjs` 增 H02-C09（`flush` 刷出完成、关闭/非法超时拒绝）→ 9 例。
  - 新增 `terminal-outer-native.test.mjs`（8 例）：通道环境编解码、原生封装形状/缺模块、缺模块不启动任何进程、拒绝支持门禁、内层 worker 无 `WEAVESPACE_*` 泄漏、成员校验失败绝不 resume（假模块记录调用）、缺通道环境 owner 直接非零退出、配置 getter 零读取。
  - 改写 `terminal-guarded-owner.test.mjs`（5 例）：真实原生外层 + 旧内层 stub 的 supervisor 全链路释放/内层 Job 空证明、真实 CMD PTY 集成、启动超时未 ready 不发布 running 且仍证明清理、旧 guard 字段/畸形配置拒绝、内层绑定缺失不发布 running。
  - `terminal-native-owner.test.mjs` 去掉旧 guard 参数，9 例沿用真实 owner 验证（全部通过）。
  - `terminal-pty-integration.test.mjs` 去掉旧 guard 字段，7 例真实 CMD/PS5.1 通过。
  - `native-handle-legacy-boundary.test.mjs`：P01 通过；H02a 改为断言外层源码不再含旧 PID 路径（通过）；H02b 内层仍为数字 PID **预期失败**。
  - 工作流 `terminal-03c-b1-native-owner.yml`：把已删除的 lifetime-guard 测试步骤替换为 `terminal-outer-native.test.mjs` 步骤。

## 3. 先红后绿

- 原生模块：N07/N08 实现前 `2 fail`（`activeCount` 不存在、通道键被拒），重建后 `8/8`。
- 通道 `flush`：C09 实现前失败（`channel exposes bounded flush`），实现后 `9/9`。
- 外层接线：`terminal-native-owner` 首跑因测试仍传旧 guard 参数报配置错误（6 例失败）；更新调用签名后 9/9。此间修正两处测试自身假设（Node require 缓存需不同文件名；`canDeactivateTerminal` 仅对空闲快照为真，改用 supervisor 活动断言），未放宽既有契约断言。
- 最终受影响契约全绿：`native-launch 8`、`channel 9`、`outer-native 8`、`native-owner 9`、`guarded-owner 5`、`pty-integration 7` 共 46/46。
- H02 边界基线：P01 pass、H02a pass、H02b 预期 fail（内层未迁移）。

## 4. 变异探针（全部还原）

| 探针 | 变异 | 结果 |
|---|---|---|
| A | `windows-owner.ts` 跳过 `inJob` 成员校验（`if (false && !member)`） | H02-O07 失败：`owner must never resume before membership proof` |
| B | 缺原生模块时伪回退为 `owned` 而非拒绝 | H02-O03 失败：`Missing expected rejection` |
| C | 原生环境白名单恒接受任意键 | H02-N05、H02-N08 失败 |
| D | `activeCount` 恒返回 0 | H02-N07 失败：`suspended child is an active Job member` |
| E | owner 缺通道环境时不退出继续启动 | H02-O08 失败：`owner must fail closed without a usable channel` |

探针 C/D 期间重新编译原生模块；还原后重建并复跑 `terminal-native-launch` 8/8 通过。

## 5. 本地门禁（Node v22.23.5，本机 Windows 11 x64 build 26200）

| 门禁 | 结果 |
|---|---|
| 受影响终端契约 | 46 pass / 0 fail |
| `npm run test:p0` | 3534 tests：3531 pass / 0 fail / 2 skipped / 1 todo，exit 0 |
| `npm run typecheck` | 通过 |
| `npm run typecheck:apps` | 通过 |
| `npm run build:shell` | 通过 |
| `git diff --check` | 通过 |

## 6. CI 记录（同分支，固定 SHA）

- 首轮 `0d00c312`（Run `50452971468`，native-owner）**失败**：步骤 10「Real PTY process tree and retained handle verification」、11「Repeat independent retained-handle Ctrl+C recovery twice」、13「C2 blocked owner and lost proof guarded regression」失败。原因：`tree-host-fixture.mjs` 仍向 `createWindowsPtyAdapter` 传已删除的 `guard` 字段，配置校验直接拒绝；同轮 JS 契约（步骤 7/8/9/15/16）均已通过。
  - 修复 `0ced54e9`：删除该旧字段。本地复跑默认进程树 5/5 PASS（close/host-crash/owner-crash/worker-crash/interrupt）、故障注入 3/3 PASS（blocked-close/blocked-host-crash/close-proof-failure）。
- 修复后 `0ced54e9` 三条工作流全部 `success`：
  - `50453487427` native-owner（含步骤 10/11/13/15/16 全部成功；H07/H08 原型步骤成功）；
  - `50453487400` dual-platform owner 回归；
  - `50453487407` H07/H08 独立验收回归。
- 同轮 `0d00c312` 的 dual-platform（`50452971415`）与独立验收（`50452971434`）本身已成功，失败仅限上述原生步骤。

## 7. 边界与下一步（增量 2c）

- 本轮只改外层；内层 `windows-owner-process.ts` 仍是 `fork(workerEntry)` + `job.assign(worker.pid)` + 旧 IPC；`native-handle-legacy-boundary` 的 H02b 仍为预期 RED，`@seydx/win-job` 仍被内层引用；H02 仍 HOLD。
- 未合并 `main`、未发布、未启用 DSH；未开启终端 UI/执行（04/05/06 未做）。
- 增量 2c：内层 owner → worker 改为原生创建（继承外层 Job + 显式内层 Job）与私有管道；删除内层 `fork/assign/win-job` 与本轮保留的旧 worker IPC；之后 H02b 转绿、H02 闭环并进入 03 收口复验。
