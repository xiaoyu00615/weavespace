# T6-2 Host 终端接口与会话控制器证据

日期：2026-12-23
分支：`wip/terminal-t5-03-closure-20261219`
计划提交：`9841eae4`（`docs/evidence/terminal/t6-2-host-api-console-plan.md`，先于代码）
固定代码提交：`93fe5d44e893c3b63132302a8ce90ca50e9a95f5`（父 `9841eae4`）
状态：**T6-2 自动化与真实 Windows CMD 进程链路 PASS（注入确认端口，非人工弹窗）；终端仍未默认开启、未合并 `main`、未发布、DSH 关闭。**

## 1. 完成内容

- **纯 wire 契约**：`packages/contracts/terminal.ts` 追加 T6-2 常量（上限 8/64、64 KiB 缓冲、4096/131072 字节、60 s 审批、15 s 关闭）、T6 profiles、错误码与固定中文文案、exact 请求解码器；`plugins/terminal/host/terminal-wire.ts` 精确分发 9 个 action，拒绝 `powershell-7`、多余/缺字段/getter。
- **控制器 `plugins/terminal/host/terminal-console.ts`**：组合 `createTerminalRuntimeBinding` + `createTerminalLocalApproval` + `createSessionSupervisor` + `createTerminalApprovalGate`（注入真实每会话 PTY 适配器操作端口）+ `createTerminalLifecycle` + `createTerminalShutdownPolicy`。
  - 稳定终端 UI 主体 `clientKey = sha256('weavespace-terminal-ui-v1:' + actorId + ':' + terminalOrigin)`，`contextId` 为 Host 进程内随机 UUID；窄 `clients` 端口按计划 §2 提供，不接收渲染层标识。这是对 T6-0 PRE §5/§6 连接租约的实现收窄（T6 请求为逐请求 token+Origin+SecFetchSite + NDJSON attach，不是 T5 长期单连接）。
  - 输出泵每 16 ms（可注入）对所有 `running` 会话 `drain`，不依赖页面 attach；每会话 64 KiB 有界缓冲、累计输出字节与 `gap = 累计字节 > 缓冲字节` 精确判定；UTF-8/代理对安全截断。
  - attach 固定帧序 `attached → buffer → output/state → closed`，`output.seq` 每会话单调正整数；关闭/自然退出/未确认清理均带固定 cleanup 诊断；`close` 幂等，未确认保留 `restartRequired:true` 诊断。
  - `projects` 只返回 READY 且 read+write 授权的项目显示名（控制字符/格式字符清理，空为 `未命名项目`）；`sessions` 的 `projectLabel` 在项目不可用/撤销后为 `项目已不可用`；响应与非流式错误不含路径、token、命令或输出。
- **扩展 `plugins/terminal/host/terminal-extension.ts`**：校验 `request.origin === configuredTerminalOrigin`、`request.secFetchSite === 'same-origin'`、`request.isAuthorized()`、未 abort；unknown action 404 `ERR_TERMINAL_NOT_FOUND`；attach 的流写入逐帧用受信守卫包裹（token 失效即断流）；异步 create/close 后复核授权；`close()` 委托 shutdownPolicy（未确认抛错）。
- **Host 接线**：
  - `apps/server/src/startup-args.ts`：成对 `--terminal`/`--terminal-origin`，managed-only、精确 `http://127.0.0.1:<1024-65535>`、端口不得等于 Host；错误码 `ERR_STARTUP_INVALID_TERMINAL`；未传时返回形状不变。
  - `apps/server/src/terminal-startup.ts`：可用性探测（非 Windows/x64→`unsupported-platform`、build<26100→`unsupported-build`、原生启动器或 node-pty 缺失→`native-launcher-missing`）；`factory` 在收到 deps 后才创建控制器；`guard` 只暴露只读计数，未创建/关闭后抛错。
  - `apps/server/src/main.ts`：仅 managed + terminal 时把终端工厂与 AI 工厂（如有）组合为 `localExtensionFactories` 并传 `terminalGuard`；无 terminal 时保持原 AI legacy 路径不变。
  - `apps/server/src/server.ts`：扩展请求注入受信 `origin`/`secFetchSite`；`POST /api/terminal/guard` 仅在有 guard 时启用（token + 允许 Origin + Sec-Fetch-Site 非跨站 + 精确 `{}`，异常/关闭 503）；终端命名空间未启用/未获取时统一 404 `{status:'unavailable'}`；流式扩展支持 `streamHandled:true` 后不再追加 AI 的 `result` 帧。
  - `tools/dev/v01-launcher.mjs`：`--terminal` 时向 Host 追加成对参数。
  - 根依赖锁定 `node-pty@1.1.0`（既有版本，仅从 `tests/spikes/terminal` 提升为根运行时依赖；未新增其它包）。
- **CI**：`.github/workflows/terminal-04-ui.yml` 新增原生启动器构建、T6-2 纯/HTTP 测试与真实 CMD 进程测试步骤，并归档原始 TAP。

## 2. 验证结果（固定代码提交 `93fe5d44`，本机 Windows 11 x64 build 26200，Node 22.23.4 本机 / 根依赖 node-pty 1.1.0 / 已构建原生启动器）

| 验证 | 结果 | 原始证据 |
| --- | --- | --- |
| 红测（实现前） | 4 个测试文件全部因缺模块失败（0 过 / 4 失败） | `t6-2-host-api-console-verification/red-first.tap` |
| T6-2 新测试 | **17/17 PASS**（wire 4、console 5、startup 3、HTTP 4、真实进程 1） | `new-tests.tap` |
| 真实 Windows 进程（T62-P01） | PASS：真实 `createShellServer` + 生产 `createWindowsPtyAdapter` 启动 CMD；HTTP create→pending→注入确认→running→attach NDJSON→write `echo`→读标记→resize 101x37→close released→closed 帧→late write 409→guard 0；917.8 ms | `new-tests.tap` 第 1–7 行 |
| 既有终端/Host 回归 | **55/55 PASS**（contract/frame/origin/host-extension-lifecycle/approval-gate/runtime-binding） | `existing-regression.tap` |
| 开发配置 + 启动器 | **9/9 PASS**（`--terminal` 真实启动 Host+Shell+Terminal；经终端 Vite 代理 POST `status` 得到 200 与合法 reason，证明 Host 收到成对参数） | `dev-config-launcher.tap` |
| `test:p0` | 固定提交第二次运行 **3561 项 = 3558 过 / 0 失败 / 2 跳过 / 1 待办**（较 T5 的 3560 增加 Suite 39 R1-09 终端参数用例） | `gates.txt` / `p0-excerpts.txt` |
| `typecheck` / `typecheck:apps` / `build:shell` / `build:terminal` | 全部退出码 0 | `gates.txt` |
| `git diff --check` | 干净 | 提交前检查 |
| CI（推送后） | `TERMINAL-T6 04 UI security surface` **#4 (`93fe5d44`) success**、**#5 (`77d872e3`) success**（含新增步骤 7 构建原生启动器、步骤 8 T6-2 Host wire/console/startup/HTTP、步骤 9 真实 Windows CMD 进程测试；全部 success）；03B-B #179/#180、H07/H08 #44/#45、gate5 #10/#11 success；03C-B1 #174/#175 当时仍在运行（以 GitHub 为准） | GitHub Actions API；`git log` 见最终提交 |

### 保留的首败与波动

- **P0 首跑失败（保留，未改断言）**：`G0-10c [INJECT] C3（rename 前）根被替换：不得提交` 返回 `ERR_PERMISSION_DENIED` 而非 `ERR_ROOT_CHANGED`（`tests/suites/23-s11a-g0-root-continuity.test.ts`，存储根连续性注入用例）；单独运行套件 23 为 **30/30 PASS**，后续整跑 P0 通过。固定提交后第一次 P0 整跑再次出现同一失败，第二次整跑通过。该失败不在终端代码路径，未修改该测试或存储代码；如实保留为环境波动/未决偶发项（`p0-excerpts.txt`）。
- 本机默认 Node 为 v22.23.4；新增测试均用当前 Node 直接运行（测试不错误断言 v22.23.5）；根 `node-pty` 通过 `--ignore-scripts` 安装后预编译产物可加载。
- T62-P01 使用**注入确认端口**自动批准，只验证生产 Host 接口、真实原生启动链与 CMD I/O；**不冒充真实人工弹窗审批**，人工弹窗属于 T6-3 及既有 T5 门禁证据。

## 3. 安全边界核对

- 未传 `--terminal`：不创建控制器/不加载原生模块；`/api/extensions/terminal/*` 与 `/api/terminal/guard` 返回 404 `{status:'unavailable'}`（测试 T62-H01）。
- 终端请求无客户端提供的 root/cwd/command/env/PID/审批字段；错误响应固定文案表，不返回原始异常；测试断言响应不含 token、根路径。
- 跨 origin 请求即使 token 有效也 403 `ERR_TERMINAL_FORBIDDEN`；缺失/错误 Sec-Fetch-Site 由扩展或服务层拒绝；缺失/错误 token 403；未知 action 404；public `powershell-7` 被 400 拒绝。
- attach 流响应无尾随 `result` 帧；流结束由实际 `closed` 帧触发；token 失效/断开即解除订阅。
- 生产默认关闭：`main` 保持 `04ffbe13`；未发布、DSH 关闭、未开放默认终端路由。真实 Chromium 中的终端页交互/安全负对照属于 T6-3/T6-5，本轮未开始。

## 4. 下一步

1. 等待 `93fe5d44`（及本证据提交）的 CI 运行结论并补记（尤其 `TERMINAL-T6 04 UI` 中新增的原生构建与真实进程步骤）。
2. 进入 **T6-3 xterm 核心**：终端页安装并接入 xterm/fit（依赖许可/完整性审计）、真实 API 客户端、会话标签/新建/审批等待/输入输出/resize/Ctrl+C/粘贴复制/重连展示与样式锚点；真实 Chrome 与 Windows CMD + PowerShell 5.1 验证。

## 5. 工程交接注记（后续维护/接手用）

### 5.1 代码落点（已实现）

| 关注点 | 文件/函数 | 说明 |
| --- | --- | --- |
| 精确请求解码 | `packages/contracts/terminal.ts` | `TERMINAL_UI_LIMITS`、`TERMINAL_BUFFER_BYTES`、`TERMINAL_INPUT_BYTES`、`TERMINAL_OUTPUT_BYTES`、`TERMINAL_APPROVAL_TTL_MS`、`TERMINAL_SHUTDOWN_MS`；`decodeTerminalCreateIntent/EmptyRequest/AddressRequest/WriteRequest/ResizeRequest/CloseRequest`；`exactData`、`opaqueId`、`validTerminalInput`、`validTerminalSize`；`TERMINAL_ERROR_MESSAGES`、`terminalErrorMessage` |
| action 分发与 HTTP 映射 | `plugins/terminal/host/terminal-wire.ts`：`decodeTerminalAction`、`terminalOk`、`terminalFail`、`terminalHttpStatus` | `create` 只接受 `cmd`/`windows-powershell-5.1`（`powershell-7` 返回 400 `INVALID`）；未知 action 404 `NOT_FOUND` |
| 控制器 | `plugins/terminal/host/terminal-console.ts`：`createTerminalConsole` | 组合既有 `createSessionSupervisor`、`createTerminalApprovalGate`、`createTerminalLocalApproval`、`createTerminalRuntimeBinding`、`createTerminalLifecycle`、`createTerminalShutdownPolicy`；`principalKey = sha256('weavespace-terminal-ui-v1:' + actorId + ':' + terminalOrigin)`；输出泵 16 ms；`appendOutput`/`tailByBytes` 维护 64 KiB 缓冲；`ensureClose` 的 `closeJob` 幂等；`shutdownConsole` 广播终态后释放订阅者；`close()` 在 `unconfirmed` 时抛错 |
| 扩展鉴权 | `plugins/terminal/host/terminal-extension.ts`：`createTerminalExtension` | 每个请求校验 `origin === configuredTerminalOrigin && secFetchSite === 'same-origin' && isAuthorized() && !signal.aborted`；`create`/`close` 在 `await` 后复核；`attach` 用受信 `request.stream(event)`，返回 `streamHandled:true` 后服务端不再追加 result 帧 |
| 启动装配 | `apps/server/src/terminal-startup.ts`：`createTerminalHostStartup` | 可用性探测（平台/build/原生启动器/node-pty）；`factory` 在收到 deps 时创建控制器；`guard.activity()` 只读；`resolvePtyModuleEntry` 优先显式注入，否则 `createRequire(import.meta.url).resolve('node-pty')` |
| 启动参数 | `apps/server/src/startup-args.ts` | `--terminal`/`--terminal-origin` 成对、仅 managed、精确回环 origin、端口与 Host 不同；错误码 `ERR_STARTUP_INVALID_TERMINAL` |
| 服务端接线 | `apps/server/src/server.ts`、`local-host-extensions.ts`、`main.ts` | 扩展请求填受信 `origin`/`secFetchSite`；`POST /api/terminal/guard` 校验 token、允许 Origin（默认 `http://<Host>` + `VITE_DEV_ORIGINS`）、`Sec-Fetch-Site`（缺失允许，出现则仅 `same-origin`/`none`）、精确 `{}`；终端命名空间未启用统一 404 `{status:'unavailable'}`；`stream()` 帧 ≤512 KiB、写缓冲 >256 KiB 触发背压中止 |
| 本机审批 | `plugins/terminal/host/terminal-local-approval.ts` | 标题「WeaveSpace - 终端执行授权」、按钮「允许本次启动」、消息含「以当前操作系统用户权限运行，项目目录不是安全沙箱」；单飞（`active` 未结算前拒绝新审批）；批准前/后都校验项目根身份（`rootIdentity/contextId/canonicalRoot`）一致 |

### 5.2 关键行为与不变量

- **会话状态机**（`session-state.ts`）：`pendingApproval → starting → running → closing → closed|failed`；`generation` 从 1 起、请求必须匹配；状态与 `faulted` 通过 `state` 帧通知。
- **创建语义**：同 `operationId` 同项目/配置 → `replayed`；不同项目/配置 → 409 `CONFLICT`；已有待审批 → 409 `BUSY`；`maxActive=8` 满或账本满 → 409 `CAPACITY`；项目不可用/无 read 或 write 授权 → 403 `PROJECT_UNAVAILABLE`；`projects` 列表同样按 READY + read/write 授权实时计算，绝不返回路径。
- **attach 帧序**：`attached(session, gap)` → `buffer(text)` → `output(seq,text)`/`state(phase,faulted)`* → `closed(phase,cleanup)`。`gap = 累计输出字节 > 缓冲保留字节`；缓冲快照 ≤65536 UTF-8 字节；`seq` 每会话从 1 递增；流断开不杀会话、不重放输入。
- **关闭**：`closeSession` 任何阶段可调用；`ensureClose` 复用同一 `closeJob`；结果为 `released` 或 `unconfirmed`（`restartRequired:true, code:'terminal-cleanup-unconfirmed'`）；关闭后写/中断/resize 因阶段非 `running` 返回 409 `NOT_RUNNING`；重复 `close` 返回同一 cleanup。
- **Host 关停**：`shutdownConsole()` 先置 `sealed`、清泵、等 `policy.shutdown()`（15 s），再向所有订阅者发终态 `closed`；`close()` 清理未确认抛错由 Host 记录，不假装成功。
- **可用性**：`status` 在 `available:false` 仍 200 返回 reason；其余会话端点在非 `ready` 时返回 501（`unavailableSessionReply`），封存/关闭 503。

### 5.3 复现与验证

```bash
# 纯契约/控制器/启动/HTTP
node --experimental-strip-types --test --test-timeout=45000 \
  tests/spikes/terminal/contracts/terminal-wire.test.mjs \
  tests/spikes/terminal/contracts/terminal-console.test.mjs \
  tests/spikes/terminal/contracts/terminal-startup.test.mjs \
  tests/spikes/terminal/contracts/terminal-host-extension.test.mjs

# 真实 Windows 进程（需先构建原生启动器；根 node-pty 已锁定 1.1.0）
node tools/build-terminal-launcher-native.mjs
node --experimental-strip-types --test --test-timeout=120000 tests/native/terminal-host-extension-process.test.mjs
```

- 证据目录 `t6-2-host-api-console-verification/`：`red-first.tap`、`new-tests.tap`、`existing-regression.tap`、`dev-config-launcher.tap`、`gates.txt`、`p0-excerpts.txt`。
- 真实进程用例 `T62-P01` 走真实 `createShellServer` + 生产 `createWindowsPtyAdapter` 启动 CMD；**审批用注入确认端口自动批准**，不冒充人工弹窗。

### 5.4 交接注意

- 新增终端 action 必须：加入 `terminal-wire.ts` 的 `decodeTerminalAction` 与 `terminal-extension.ts` 的 `ACTIONS`，复用同一鉴权链（Origin/Sec-Fetch-Site/token/授权），错误只返回固定码；不得在请求体里接受 cwd/命令/env/PID/审批标志。
- 不要把审批 TTL（60 s）、关停等待（15 s）、缓冲（64 KiB）、输出上限（128 KiB）改大来“避免超时/缺口”；改变这些属于契约变更，需先改计划与证据。
- `stream()` 的 512 KiB 帧上限与 256 KiB 写缓冲背压由 `server.ts` 统一控制；`attach` 的 `streamHandled:true` 是流式扩展结束标记，不要删。
- 扩展在 `await` 之后必须复核 `request.isAuthorized()`/`request.signal.aborted`；这是 T6-2 已测安全不变量。
- 真实进程测试依赖已构建的原生启动器产物与根 `node-pty`；CI 中由 `node tools/build-terminal-launcher-native.mjs` 步骤完成构建；本机 Node 版本变化时不要改测试里的固定版本断言来掩盖。
