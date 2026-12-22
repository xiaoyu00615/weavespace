# T6-2 Host 终端接口与会话控制器实施计划（动手前文档）

日期：2026-12-23
分支：`wip/terminal-t5-03-closure-20261219`
基线：`69d00ad8e6b455669e3edc4ba789793d34261e13`（T6-1 代码/证据与 CI 记录已推送，工作区干净）
依据：`docs/evidence/terminal/t6-0-implementation-pre.md` §4–§7、`t6-04-ui-design.md`、`t6-1-security-surface-shell.md`、`t5-03-gate5-surface-a-threat-model.md`、`native-handle-02-production-migration-task-book.md`。
状态：**T6-2 实施计划已冻结；本文件先于生产代码提交到 git。实现前不改代码。**

## 1. 目标与不变量

本切片把 T6-0 冻结的 Host wire 契约变成**真实、默认关闭、失败封闭**的终端服务：

- 仅当 `--workspace-store <dir> --terminal --terminal-origin http://127.0.0.1:<port>` 成对出现（managed 模式）时，Host 才注册 `terminal` 扩展命名空间与 `POST /api/terminal/guard`。
- 不传 `--terminal` 时：不创建终端控制器、不启动任何原生进程、不加载原生模块；`/api/extensions/terminal/*` 与 `/api/terminal/guard` 均返回 404 `{status:'unavailable'}`。
- 任何 HTTP 请求都不能传入 origin、root、cwd、命令、可执行文件、环境变量、PID、profile 之外的新能力或审批决定。
- 审批只来自 Host 进程内 `createTerminalLocalApproval` 的原生对话框；T6-2 测试用**注入的确认端口**替代人工点击，不冒充真实弹窗。
- 保留既有模块契约与断言：不修改 `session-registry` / `session-supervisor` / `terminal-approval-gate` / `terminal-lifecycle` / `terminal-local-approval` / `windows-*` 的安全语义；不改 `main`；不发布；DSH 保持关闭；不开放默认终端路由。

## 2. 对 T6-0 PRE 的必要实现冻结（在动手前写明）

1. **生产 `node-pty` 解析**：T4 生产迁移后 `windows-pty-worker` 仍按入口加载 `node-pty`，但根 `package.json` 尚未声明该依赖（只在 `tests/spikes/terminal` 中）。T6-2 将既有固定版本 `node-pty@1.1.0` 作为**根运行时依赖**加入 `package.json`/`package-lock.json`（不新增包、不改版本、不加第二个包管理器；`npm ci --ignore-scripts` 可安装并保留预编译产物）。`terminal-startup.ts` 用 `createRequire(import.meta.url).resolve('node-pty')` 得到绝对路径并传给 `createWindowsPtyAdapter`。
2. **可用性原因不新增 wire 枚举**：`status.reason` 仍为 `'ready' | 'unsupported-platform' | 'unsupported-build' | 'native-launcher-missing'`。其中 `native-launcher-missing` 统一表示原生启动器或 `node-pty` 运行时缺失/不可解析；`unsupported-platform` 覆盖非 Windows 与非 x64（按 PRE §6「非 Windows x64」）；`unsupported-build` 表示 build < 26100。不可用时 `profiles: []`，其余会话端点为 501 `ERR_TERMINAL_UNAVAILABLE`。
3. **稳定终端 UI 主体与生命周期端口**：`clientKey = sha256('weavespace-terminal-ui-v1:' + actorId + ':' + terminalOrigin)` 在 Host 进程内稳定；`contextId` 为进程内随机 UUID。因为 T6 是「每请求 token+Origin+SecFetchSite 校验 + NDJSON attach 连接」而不是 T5 的长期单连接，`terminal-console` 给 `createTerminalLifecycle` 提供一个窄的 Host 内部 `clients` 端口：`resolveClientContext(key)` 仅在未封存且非 disposed 时返回该稳定主体的 `contextId`；`sweep()`/`shutdown()` 返回精确 `{status:'released'}`；`attach/heartbeat/invalidate` 为无授权副作用的占位函数（不接收渲染层数据）。真正的活性和授权由每个 HTTP 请求的 token/Origin/SecFetchSite 检查、gate 的 `resolveContext` 每次重新核对根身份+读写授权，以及周期 `refresh` 保证。该收窄在 T6-2 证据文档中说明，不宣称它替代 T5 的客户端连接租约。
4. **流式结束标记**：`LocalHostExtension.handlePost` 返回类型新增可选 `streamHandled?: true`。仅当扩展已经自行写出最终帧（终端 `attach` 的 `closed` 帧）时返回；`server.ts` 看到该标记后不再追加既有 AI 扩展的 `{type:'result'}` 帧，直接 `res.end()`。既有 AI 流与所有非流式扩展行为不变。
5. **`--terminal` 启动参数**：`parseStartup` 新增成对 `--terminal` + `--terminal-origin <url>`；仅 managed 模式允许；origin 必须精确匹配 `http://127.0.0.1:<1024-65535>`（复用 `packages/contracts/terminal-origin.ts` 的 `parseLoopbackOrigin`），端口还不得等于 Host 端口；错误统一抛 `StartupArgsError('ERR_STARTUP_INVALID_TERMINAL')`（`main.ts` 自然 `exit 2`）。开发启动器在 `--terminal` 时把这两个参数传给 Host；不带 `--terminal` 不传。
6. **未知 action**：`/api/extensions/terminal/<未知>` 返回 404 `{status:'error', errorCode:'ERR_TERMINAL_NOT_FOUND'}`，不泄露内部信息；不返回 `null`（避免与禁用命名空间混淆）。

## 3. 文件变更清单

### 3.1 契约与纯 wire

| 文件 | 变更 |
| --- | --- |
| `packages/contracts/terminal.ts` | 追加纯常量：`TERMINAL_UI_LIMITS={maxActive:8,maxRecords:64}`、`TERMINAL_BUFFER_BYTES=65536`、`TERMINAL_INPUT_BYTES=4096`、`TERMINAL_OUTPUT_BYTES=131072`、`TERMINAL_APPROVAL_TTL_MS=60000`、`TERMINAL_SHUTDOWN_MS=15000`、`TERMINAL_PROFILES`；追加错误码/原因/档案/会话 DTO 类型、固定中文错误文案表；追加 exact 请求体解码器（空、close、address、write、resize）。既有两个解码器语义不变 |
| `plugins/terminal/host/terminal-wire.ts`（新） | `decodeTerminalAction(action, body)` 精确分发；`terminalOk/terminalFail` 响应体构造；`terminalHttpStatus(code)`；拒绝 PS7（T6 不提供）作为 `invalid`；纯函数无 IO/无全局状态 |

### 3.2 控制器与扩展

| 文件 | 变更 |
| --- | --- |
| `plugins/terminal/host/terminal-console.ts`（新） | 单个 Host 内终端控制器：稳定 UI 主体、`createTerminalRuntimeBinding`、`createTerminalLocalApproval`、`createSessionSupervisor`、`createTerminalApprovalGate`（注入真实每会话适配器操作端口）、窄 clients 端口、`createTerminalLifecycle`、`createTerminalShutdownPolicy`。持有：已知会话表（创建/重放/关闭顺序）、每会话 PTY 适配器（WeakMap，按 handle 身份）、64 KiB 环形输出缓冲+累计字节/gap 精确判定、16 ms 输出泵、attach 订阅者与单调 `seq`、状态变化广播、关闭结果诊断、BUSY/CAPACITY/CONFLICT 判定、项目显示名净化。方法返回 `{httpStatus, body}` 或 attach 流 Promise；不接触 HTTP/header |
| `plugins/terminal/host/terminal-extension.ts`（新） | `LocalHostExtension`：严格校验 `request.origin === configuredTerminalOrigin`、`request.secFetchSite === 'same-origin'`、`request.isAuthorized()`、未 abort；分发 `/api/extensions/terminal/{status,projects,sessions,create,attach,write,resize,interrupt,close}`；attach 复用 `request.stream` 写 NDJSON 并在结束后返回 `streamHandled:true`；`close()` 委托 shutdownPolicy（未确认时抛错）。普通请求每个 `await` 后复核授权；不打印 token/路径/命令/输出 |

### 3.3 Host 可信启动接线

| 文件 | 变更 |
| --- | --- |
| `apps/server/src/local-host-extensions.ts` | `LocalHostExtensionRequest` 增受信只读字段 `origin?: string`、`secFetchSite?: string`（由 `server.ts` 从请求头填写）；`handlePost` 结果类型允许 `streamHandled?: true`。不改工厂选择/fallback/关闭失败隔离逻辑 |
| `apps/server/src/server.ts` | 1) 构造扩展 request 时填 `origin`/`secFetchSite`；2) `ShellServerOptions` 增加可信 `terminalGuard?: { activity(): TerminalActivitySnapshot }`；POST `/api/terminal/guard`：无 guard 时（token 校验后）404 `{status:'unavailable'}`；有 guard 时要求 token + 显式 Origin 在允许来源 + `Sec-Fetch-Site` 缺省或 `same-origin` + 精确空对象 `{}`，成功 200 `{status:'ok',state:'known',activity}`，异常/已关闭 503 `{status:'error',errorCode:'ERR_TERMINAL_UNAVAILABLE'}`；3) 流式分支识别 `streamHandled` 不加 result 帧 |
| `apps/server/src/terminal-startup.ts`（新） | 可信启动装配：校验 origin、探测可用性（launch support → native launcher → node-pty 路径）、构造 `{factory:{namespace:'terminal',create(deps)}, guard}`；`factory.create` 才用 deps 的 actorId/runtime/permission 构造控制器与扩展；guard 只读计数，未构造/已关闭/失败抛错 |
| `apps/server/src/startup-args.ts` | 解析成对 `--terminal`/`--terminal-origin`，managed-only、精确回环 URL、端口不同；新增错误码 `ERR_STARTUP_INVALID_TERMINAL`；`StartupArgs` managed 变体可选 `terminal:{origin:string}`；无 terminal 时返回形状不变 |
| `apps/server/src/main.ts` | managed 且解析到 terminal 时调用 `createTerminalHostStartup`，把 terminal 工厂与 AI 工厂组合：仅 AI 保持 legacy `createLocalExtension` 形状；有 terminal 时用 `localExtensionFactories`（AI 若存在包装为 `{namespace:'ai',create}` + terminal 工厂），并传 `terminalGuard`；无 terminal 行为不变 |
| `node_modules`/`package.json`/`package-lock.json` | 根新增精确 `node-pty@1.1.0`（运行时依赖，锁文件提交） |
| `tools/dev/v01-launcher.mjs` | 当 `withTerminal` 时 Host 参数追加 `--terminal --terminal-origin http://127.0.0.1:<terminalPort>`；其余启动/探测/log/清理不变 |

### 3.4 不改

`apps/terminal`（T6-3 才装 xterm/接 API）、`plugins/terminal/client.tsx`、Shell 能力注册与 Dock、`plugins/terminal/host/windows-*.ts`、`session-*.ts`、`terminal-approval-gate.ts`、`terminal-local-approval.ts`、`terminal-lifecycle.ts`、`terminal-shutdown-policy.ts`。

## 4. Wire 行为冻结（实现断言）

- 共同响应：成功 `200 {status:'ok', ...}`；失败 `{status:'error', errorCode}`；固定中文文案表进入 contracts（UI T6-3 复用），响应不返回原始异常/路径/命令/输出/token。
- `status`：`{status:'ok', available, reason, profiles:[{profileId,label}], activity:{state:'known',pendingApprovals,starting,running,closing}}`；不可用时 `profiles:[]`。
- `projects`：仅 `runtime.list()` 中 READY 且 `assertUsable` 成功且 read+write 授权通过的项目；`displayName` 去除控制/格式字符，空则 `未命名项目`；不返回任何路径/令牌。
- `sessions`：按创建顺序返回已知且仍在账本的会话：`{sessionId,profileId,projectId,projectLabel,profileLabel,phase,faulted,generation}`；项目不可用/撤销时 `projectLabel='项目已不可用'`。
- `create`：精确 `{projectId,profileId,operationId}`；`powershell-7`→400 INVALID；同 operationId 同项目/profile →200 `outcome:'replayed'`（先于 BUSY 判断）；同 operationId 不同项目/profile →409 CONFLICT；存在 `pendingApproval` →409 BUSY；项目不可用/未授权 →403 PROJECT_UNAVAILABLE；容量/记录满 →409 CAPACITY；成功/重放返回 `{status:'ok',outcome,session}`（session DTO 同 sessions 元素）；已封存 →503 UNAVAILABLE。
- `attach`：精确 `{sessionId,generation}`；未知/不归属→404 NOT_FOUND；generation 不符→409 NOT_RUNNING；不匹配不进入流。进入流顺序固定：`attached` → `buffer` → 持续 `output`/`state` → `closed` 后结束。`gap = 会话累计输出字节 > 当前缓冲保留字节`。`output.seq` 每会话单调正整数；单块 ≤ 131072 UTF-8 字节；`buffer` ≤ 65536 UTF-8 字节且不切坏代理对/UTF-8。`closed.cleanup` 为 `{status:'released',restartRequired:false}` 或 `{status:'unconfirmed',restartRequired:true,code:'terminal-cleanup-unconfirmed'}`。
- `write`：精确 `{sessionId,generation,text}`，`text` 非空且 ≤4096 UTF-8 字节；未知→404；阶段非 running 或 generation 不符→409 NOT_RUNNING；成功 `{status:'ok',accepted:true|false}`（false=背压，不假装成功）。
- `resize`：精确 `{sessionId,generation,cols,rows}`，整数 cols 2–500、rows 2–200，否则 400；未知→404；非 running/gen 不符→409 NOT_RUNNING；`{status:'ok',accepted}`。
- `interrupt`：精确 `{sessionId,generation}`；零字节不受输入预算限制；未知→404；非 running/gen 不符→409 NOT_RUNNING；`{status:'ok',accepted}`。
- `close`：精确 `{sessionId}`；未知/不归属→404；幂等，重复调用返回同一诊断形状；`running`/`pendingApproval` 等均可关闭；返回 `{status:'ok',cleanup}`；关闭后写/中断/resize →409 NOT_RUNNING。
- `guard`：见 §2/§3；仅计数，绝不返回会话 id、项目、输出或令牌。
- 输出泵：每 16 ms 对 running 会话调用 `gate.operate(...,{kind:'drain'})`；任何已创建/重放会话均计入已知表；自然退出/错误导致进入 `closing` 时，若尚无关闭结果则调用 `gate.close` 取回实际释放/未确认诊断；`closed/failed` 阶段仅可能由已确认释放到达，因此 `cleanup.status='released'`。

## 5. 红测与验证计划（先红后绿）

新增测试（纯函数/夹具必须可在无原生模块环境跑；真实进程测试只在 Windows 运行）：

1. `tests/spikes/terminal/contracts/terminal-wire.test.mjs`：错误码/HTTP 映射/文案表；每个请求体精确表单（多字段、缺字段、getter、原型污染、非法 profile/PS7、非法尺寸/空/超长文本、非法 generation）零 getter 读取；固定响应形状；常量与 T6-0 PRE 一致。
2. `tests/spikes/terminal/contracts/terminal-console.test.mjs`：用假 runtime/permission/binding 与假 PTY 适配器（注入 acquire/write/resize/interrupt/drain、fake 时钟/调度器/approval 端口）验证：
   - status 可用性与三个不可用原因；projects 过滤与显示名；profile 限制；
   - create pending→自动审批→running；replay 不重复审批；冲突/容量/BUSY/项目不可用/封存；projects/sessions 标签无路径；
   - 64 KiB 缓冲、gap 精确边界（含多字节 UTF-8 截断）、attach 帧顺序与 seq 单调、多订阅者、关闭/自然退出/清理未确认的 closed 帧；
   - 输出泵在无 attach 时也持续 drain；write/resize/interrupt 在阶段不符时拒绝；close 幂等。
3. `tests/spikes/terminal/contracts/terminal-host-extension.test.mjs`（真实 HTTP + `createShellServer`）：
   - 未启用时 `/api/extensions/terminal/*` 与 `/api/terminal/guard` 404；
   - Origin 不符、`Sec-Fetch-Site` 缺失/cross-site/same-site、无/坏 token、未知 action、body 多余字段等拒绝；
   - 通过真实 HTTP 走完整 create→pending→注入审批→running→attach（NDJSON 帧顺序）→write→输出→resize/interrupt/backpressure→close→guard 计数；跨 origin 写 403；重复/换 project/profile 409；并发 BUSY/CAPACITY；guard 只含计数且关闭后归零；
   - 通过 `createTerminalHostStartup` 注入平台/launcher/pty 端口验证可用性原因和 guard 在无工厂/失败时 fail-closed。
4. `tests/native/terminal-host-extension-process.test.mjs`（Windows + 原生启动器 + 真实 `node-pty`）：真实 `createShellServer` + 终端工厂（仅注入自动确认端口，不装人工弹窗），生产 `createWindowsPtyAdapter` 启动真实 CMD：create→running→attach→write `echo`→读到标记→close `released`→closed 帧→写/中断 409→guard 0；收尾验证无遗留子进程/临时目录清理。此测试不宣称真实人工审批。
5. 现有测试回归：`tests/suites/39-s11ux00-host-startup-args.test.ts`、`tests/spikes/terminal/contracts/terminal-contract.test.mjs`、`terminal-approval-gate`、`terminal-lifecycle`、`terminal-runtime-binding`、`local-host-extensions` 相关 `host-extension-lifecycle`、`tests/dev/v01-config.test.mjs`、`tests/dev/v01-launcher.test.mjs`（启动器 `--terminal` 真实联调增加 Host 已接收并 `status.available` 或 reason 断言不可用情况下的输出；保持现有 9 例通过）。
6. 本地门禁：`npm run typecheck`、`npm run typecheck:apps`、`npm run test:p0`（记录新的总数）、`npm run test:dev-launcher`、上述新测试；如新增 P0 套件覆盖启动参数/纯契约，则计入 P0 总数。
7. CI：更新 `.github/workflows/terminal-04-ui.yml`（或新 `terminal-t6-2-host.yml`）在 Windows 上 `npm ci --ignore-scripts`、安装 shell/terminal、构建 `terminal-launcher` 原生模块，运行 T6-2 纯/HTTP/真实进程测试并保留原始 TAP 证据；保持 `terminal-04-ui.yml` 原有 T6-1 步骤仍在。
8. 证据与提交：代码固定提交 + 证据文档 `docs/evidence/terminal/t6-2-host-api-console.md` + 原始 TAP/Chrome 证据归档；保留首败（不先改断言）。文档提交推送后再等 CI 结论补记。

## 6. 退出条件

- 上述新测试先出现预期 RED（缺模块/缺字段），实现后全部 GREEN；既有测试断言不降级。
- `--terminal` 未传时无任何终端命名空间/guard/原生加载路径；传参不合法时 `exit 2`；传参合法但平台/原生组件不可用时 `status` 如实报告，`create` 等返回 501，绝无回退启动。
- Host 代码中终端请求不读取客户端提供的 origin/root/cwd/command/env/PID/审批；所有 `terminal` 请求错误响应固定且不含原始异常/路径/输出/token。
- 真实 Windows CMD 链路测试在固定 Node/原生启动器并通过 `close` 释放；未合并 `main`、未发布、DSH 关闭、终端默认关闭。
