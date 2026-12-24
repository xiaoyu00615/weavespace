# T6-0 实现 PRE：冻结独立 origin、Host wire 契约、错误码与文件/测试清单

日期：2026-12-22
分支：`wip/terminal-t5-03-closure-20261219`（基线 `774b37b6`）
依据：`docs/evidence/terminal/t6-04-ui-design.md`（用户 2026-12-22 已确认全部 6 项默认方案）、`t5-03-gate5-surface-a-threat-model.md` §6、`01c-security.md`、`02-pre.md`。
状态：**T6-0 PRE 冻结完成；本切片刻意不改生产代码、不新增依赖、不启用终端路由。** 下一步 T6-1 起按本文契约先红后绿实现。

## 1. 用户已确认的 6 项决策（原文默认方案）

| # | 决策 | 冻结结果 |
| --- | --- | --- |
| 1 | 独立 origin 落地 | 新建独立 Vite 应用 `apps/terminal`：开发与预览都跑在独立回环端口（默认 `5196`），`/api` 同源代理到 Host；Shell（默认 `5198`）只嵌入 iframe。具体参数见 §2 |
| 2 | 重新接入的屏幕还原 | V0.1：Host 保留会话 + 终端页有界输出缓冲（≤64 KiB）+ 缺口明确提示；**不承诺**断线/重挂后屏幕逐字节还原，不自动重放输入 |
| 3 | 多会话上限 | 全 Host 同时活跃会话上限沿用 `maxActive=8`（`maxRecords=64`）；UI 只展示/操作 Host 返回的会话 |
| 4 | 快捷键范围 | 仅终端内 `Ctrl+C` / `Ctrl+V` / `Shift+Insert` / `Ctrl+Shift+C`；不新增 Shell 全局快捷键，不占用 `Ctrl+T/W/Shift+N` 等浏览器键 |
| 5 | xterm 依赖 | 固定版本 `@xterm/xterm@5.5.0`、`@xterm/addon-fit@0.10.0`；引入前完成许可/完整性/审计记录 |
| 6 | 首版不做 | 分屏、最大化、搜索、主题切换、命令历史、PS7 验证、Git Bash、WSL 等全部后置；T6 不新增这些能力 |

## 2. 独立 origin、端口与启动参数（冻结）

### 2.1 端口与 origin

| 角色 | 开发默认 | 预览默认 | 绑定/来源 | 说明 |
| --- | --- | --- | --- | --- |
| Host API | `5197` | `5197`（预览用 `--host-port` 指定） | `http://127.0.0.1:<hostPort>` | 沿用 `v01-config` 既有默认 `5197` |
| Shell | `5198` | `5198`（或 `--shell-port`） | `http://127.0.0.1:<shellPort>` | Shell 为第一方可信父页面 |
| 终端页 | `5196` | `5196` | `http://127.0.0.1:<terminalPort>` | 新增；必须与 Host/Shell 端口**互不相同** |

保留端口 `5177/5178/5179` 仍禁止在开发启动参数里使用（`tools/dev/v01-config.mjs` 既有规则不放开）。

### 2.2 开发启动器参数（冻结）

- 新增开关 `--terminal`（仅 `all` / `preview` 模式允许；`host`/`shell` 单独模式拒绝并提示用 `all` 或 `preview`）。
- 新增 `--terminal-port <n>`（仅与 `--terminal` 同时出现；默认 `5196`；规则同其他端口：1024–65535、非保留端口、与 hostPort/shellPort 不同、与二者冲突时拒绝）。
- `all --terminal` 启动顺序/就绪探测：
  1. Host（带 `--terminal --terminal-origin http://127.0.0.1:<terminalPort>`）；
  2. Shell Vite（开发默认 `shellPort`），env 增加 `WS_TERMINAL_ORIGIN=http://127.0.0.1:<terminalPort>`、`WS_SHELL_ORIGIN=http://127.0.0.1:<shellPort>`；
  3. 终端 Vite（`apps/terminal`，`--host 127.0.0.1 --port <terminalPort> --strictPort`），env 含 `WS_API_TARGET=http://127.0.0.1:<hostPort>`、`WS_SHELL_ORIGIN=http://127.0.0.1:<shellPort>`。
- `preview --terminal`：Shell 用 `vite preview`、终端用 `vite preview`，端口与 env 规则相同；`preview` 要求 `apps/shell/dist` 与 `apps/terminal/dist` 均已构建，否则给出明确构建提示。
- **不带 `--terminal` 时**：不启动终端 Vite，也不向 Host 传终端参数；Shell 的 `WS_TERMINAL_ORIGIN` 为空 → 终端 Tab 显示确定性兜底「终端服务未启用」，不加载 iframe。
- `childEnv` 必须清除继承的 `WS_TERMINAL_ORIGIN` / `WS_SHELL_ORIGIN`（大小写不敏感），再按目标子进程显式注入，避免环境污染。
- `doctor` 输出增加 `terminalEnabled`、`terminalPort`、`terminalOrigin`、`terminalUiReady`（只做观测，不修任何东西）。

### 2.3 Host 启用参数（冻结）

- 仅 `managed` 模式接受 `--terminal --terminal-origin <url>`；两者必须**成对出现**，缺一或重复 → 启动参数错误（`exit 2`）；`legacy`/`multi` 模式出现任一 → 启动参数错误。
- `--terminal-origin` 值必须精确为 `http://127.0.0.1:<port>`：仅 `http`、主机字面量 `127.0.0.1`、显式端口 1024–65535、无路径/查询/片段/用户信息、无尾斜杠差异；不合法 → `exit 2`（不静默回退）。
- 未传 `--terminal`：**不注册** `terminal` 扩展命名空间，`POST /api/extensions/terminal/*` 由既有分发返回 `404 {status:'unavailable'}`，`POST /api/terminal/guard` 返回 `404 {status:'unavailable'}`；终端页把 404 映射为「终端服务未启用」。
- 启用时：Host 在可信启动编排中按 §7 装配 `terminal` 扩展；`terminal-origin` 只经可信启动参数传入，永不从 HTTP 请求读取或覆盖。

### 2.4 Shell 如何获得终端地址（冻结）

- Shell 只从受信启动配置读取精确 `WS_TERMINAL_ORIGIN`（Vite `define` 注入常量 `__WS_TERMINAL_ORIGIN__`，构建/预备服务器启动时求值）。
- `plugins/terminal/ui/terminal-frame.tsx` 渲染前校验：必须匹配 `^http:\/\/127\.0\.0\.1:(\d{4,5})$`，端口 1024–65535，且**不得等于 Shell 自身 `location.origin`**；不合法/为空 → 渲染 `data-testid="terminal-frame-unavailable"` 的兜底说明，不创建 iframe。
- 终端 iframe 的 `src` 只由该校验后的 origin + `/` 组成，**不带任何查询参数、令牌或 capability**；iframe 设置 `title="终端"`，不设置 `allow`、`sandbox`（保留同源终端页脚本与 fetch 能力；安全边界依赖独立 origin + frame-ancestors），不使用 `postMessage`。

## 3. 终端页安全头（冻结精确值）

### 3.1 终端页（`apps/terminal` 的 dev/preview server 响应头，预览与生产等价）

必带：

```
Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors http://127.0.0.1:<shellPort>
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Resource-Policy: same-origin
X-Content-Type-Options: nosniff
Referrer-Policy: no-referrer
Cache-Control: no-store
```

**不得**带 `X-Frame-Options`（任何值，尤其 `DENY`）；**不得**带 `Access-Control-Allow-Origin`。`frame-ancestors` 只含精确 Shell origin（无 `*`、无通配端口、无多个值）。

与 T5 夹具静态策略的差异仅限补齐静态资源所需的 `style-src 'self'` / `img-src 'self' data:` / `font-src 'self'`；`default-src 'none'`、`script-src 'self'`、`connect-src 'self'`、`base-uri 'none'`、`form-action 'none'`、精确 `frame-ancestors` 保持不变。若 T6-3 实测 xterm 运行时必须内联样式，只能对 `style-src` 补 `'unsafe-inline'` 并在提交/证据中记录原因；**永远不得**放宽 `script-src`。

### 3.2 终端 Vite 配置的严格性（冻结）

- 不启用 `@vitejs/plugin-react` 的 dev 内联 preamble（终端应用用 Vite 内置 esbuild JSX 变换 + 自动 JSX runtime；如必需 React 插件，只在 `build` 阶段启用且 dev HTML 不得出现内联脚本）；`server.hmr` 关闭（不引入额外 WebSocket/内联脚本）。
- 终端页 `index.html` 不得有内联 `<script>`、内联事件属性、外部 CDN 资源；所有静态资源相对/同源。
- 响应头在 `vite.config.ts` 的 `server.headers` 与 `preview.headers` 同时设置；`WS_SHELL_ORIGIN` 缺失或非法时终端 Vite 服务器启动失败（fail-closed，不生成无 `frame-ancestors` 的页面）。

### 3.3 Shell 侧响应头（冻结最低要求）

- Shell（`apps/shell` dev 与 preview 服务器）响应必须包含 `X-Frame-Options: DENY` 与 CSP 中的 `frame-ancestors 'none'`。
- CSP 的 `frame-src`：启用终端时精确等于终端 origin（如 `frame-src http://127.0.0.1:5196`）；未启用时 `frame-src 'none'`。不得出现 `*` 或宽通配。
- Shell 其余 CSP 指令（script/style/connect/img 等）在 T6-1 先清点现有页面与既有浏览器测试实际资源需求后冻结并逐字符锁定；`style-src` 仅按 Vite dev 实际需要允许 `'unsafe-inline'`，不放开 `script-src`。不得因新增头破坏既有 Shell 页面与浏览器测试。

## 4. Host 终端 API wire 契约（冻结）

### 4.1 共同规则

- 命名空间：`/api/extensions/terminal/<action>`，全部为 `POST`，请求体 JSON object（`Content-Type: application/json`）；除 `{}` 外字段一律用 `exactData` 精确匹配，多字段/缺字段/类型不符 → 400。
- 鉴权（每个请求、无例外）：
  1. 既有服务器层 `requireSessionToken` 校验 `x-ws-token`（Host 通过同源 `GET /api/session-token` 发给终端页，令牌只存终端页内存闭包，不进 URL/存储/日志/Shell DOM）；
  2. 请求来源事实由 `apps/server/src/server.ts` 以**受信字段**补充进 `LocalHostExtensionRequest`：`origin: string | undefined`（原始 `Origin` 头）、`secFetchSite: string | undefined`（原始 `Sec-Fetch-Site` 头）；扩展处理器严格校验 `origin === configuredTerminalOrigin` 且 `secFetchSite === 'same-origin'`；缺失/其他值 → `403 ERR_TERMINAL_FORBIDDEN`（不依赖 Shell 的 CSP，不靠 `Sec-Fetch-Site` 服务器全局宽松规则）；
  3. 处理中间每次 `await` 后如需继续使用特权状态，重新检查 `isAuthorized()` 与未闭锁；Host 关闭/服务 sealed → `501/503 ERR_TERMINAL_UNAVAILABLE`。
- `clientKey` / UI 主体（见 §5）：所有通过上述检查的终端页请求映射到同一个 Host 内稳定终端 UI 主体 key；不把原始 token 写入任何响应/日志/诊断。
- 响应：
  - 成功：HTTP 200，`{status:'ok', ...}`；
  - 失败：HTTP 4xx/5xx，`{status:'error', errorCode:'ERR_TERMINAL_...'}`（不返回原始异常、路径、堆栈、命令/输出、token）；
  - 错误码全集（冻结，新增必须改本 PRE 并留证据）：

| errorCode | HTTP | 含义 |
| --- | --- | --- |
| `ERR_TERMINAL_DISABLED` | —（客户端映射） | 终端服务未启用（命名空间 404 或 Shell 未拿到合法终端 origin） |
| `ERR_TERMINAL_FORBIDDEN` | 403 | Origin/Sec-Fetch-Site/token/所有权不符 |
| `ERR_TERMINAL_INVALID` | 400 | 请求体形状/字段非法（含非法 profile/端口/尺寸） |
| `ERR_TERMINAL_NOT_FOUND` | 404 | 会话不存在或不属于当前 UI 主体 |
| `ERR_TERMINAL_NOT_RUNNING` | 409 | 会话当前阶段不允许该操作，或 generation 不匹配 |
| `ERR_TERMINAL_PROJECT_UNAVAILABLE` | 403 | 项目不可用、未授权或根身份已变化 |
| `ERR_TERMINAL_CONFLICT` | 409 | 同一 operationId 携带不同项目/profile |
| `ERR_TERMINAL_CAPACITY` | 409 | 活跃会话已达上限（`maxActive=8`）或账本满 |
| `ERR_TERMINAL_BUSY` | 409 | 已有 `pendingApproval` 会话，暂不允许再发起新审批 |
| `ERR_TERMINAL_UNAVAILABLE` | 501/503 | Host 被关闭/封存，或终端运行条件不满足（原生启动器缺失、Windows build 不支持） |

- 终端页对 `status`（可用性）之外的业务错误只按 errorCode 展示固定中文文案（§8），不展示原始 message。

### 4.2 端点定义

所有端点都要求 §4.1 鉴权；下表只写业务字段。

| 端点 | 请求体（精确字段） | 成功响应（HTTP 200） |
| --- | --- | --- |
| `POST /api/extensions/terminal/status` | `{}` | `{status:'ok', available:boolean, reason:'ready'\|'unsupported-platform'\|'unsupported-build'\|'native-launcher-missing', profiles:[{profileId,label}], activity:{state:'known',pendingApprovals,starting,running,closing}}`。T6 只提供 `cmd`（`CMD`）与 `windows-powershell-5.1`（`Windows PowerShell 5.1`）；`powershell-7` 不在 T6 提供（本机审批模块当前只支持前两者）。`available=false` 时其余会话端点返回 `501 ERR_TERMINAL_UNAVAILABLE`，但 `status` 本身仍返回 200 供 UI 显示原因 |
| `POST /api/extensions/terminal/projects` | `{}` | `{status:'ok', projects:[{projectId, displayName}]}`：仅 Host 当前可用且读+写授权的项目；`displayName` 取项目 `name`（去除控制字符，空则 `未命名项目`），**绝不**返回根路径/canonicalRoot/rootToken |
| `POST /api/extensions/terminal/sessions` | `{}` | `{status:'ok', sessions:[{sessionId, profileId, projectId, projectLabel, profileLabel, phase:'pendingApproval'\|'starting'\|'running'\|'closing'\|'closed'\|'failed', faulted:boolean, generation:number}]}`；只列当前 UI 主体、仍在账本中的会话（含已结束/失败，供 UI 显示与移除；`maxRecords=64`）；`projectLabel` 取当前项目显示名，项目已不可用时为 `项目已不可用`（不含路径） |
| `POST /api/extensions/terminal/create` | `{projectId, profileId, operationId}`（`decodeTerminalCreateIntent` 精确校验） | 成功 `{status:'ok', outcome:'pending'\|'replayed', session:{sessionId, profileId, projectId, projectLabel, profileLabel, phase, faulted, generation}}`；`replayed` 仅同 operationId 同项目/profile，返回既有会话；`conflict`→409 `ERR_TERMINAL_CONFLICT`；`capacity`→409 `ERR_TERMINAL_CAPACITY`；存在 `pendingApproval`→409 `ERR_TERMINAL_BUSY`；项目不可用/未授权→403 `ERR_TERMINAL_PROJECT_UNAVAILABLE`；`sealed`→503 `ERR_TERMINAL_UNAVAILABLE`。批准只能由 Host 原生审批对话框产生（`createTerminalLocalApproval`，文案/行为不变） |
| `POST /api/extensions/terminal/attach` | `{sessionId, generation}` | **NDJSON 流**（`Content-Type: application/x-ndjson; charset=utf-8`、`Cache-Control: no-store`、`X-Content-Type-Options: nosniff`），复用既有 `LocalHostExtensionRequest.stream`（单帧 ≤512 KiB、写缓冲背压上限沿用服务器现有 256 KiB）。先校验归属/generation/阶段（不匹配按错误 JSON 返回，不进入流）；进入流后帧顺序固定：① `{type:'attached', session:{...同 sessions[] 元素}, gap:boolean}`；② `{type:'buffer', text}`（Host 每会话有界输出缓冲快照，`Buffer.byteLength(text,'utf8') ≤ 65536`，可能为空）；③ 持续 `{type:'output', seq:number, text:string}`（`seq` 单调递增正整数，`text` 单块 ≤`PTY_OUTPUT_BYTES=131072` 字节）；阶段变化时 `{type:'state', phase, faulted}`；结束前 `{type:'closed', phase, cleanup:{status:'released',restartRequired:false}\|{status:'unconfirmed',restartRequired:true,code:'terminal-cleanup-unconfirmed'}}` 然后结束流。`gap=true` 的精确定义：**本次 attach 的快照不能覆盖会话自开始以来的全部输出**（即累计输出字节数 > 缓冲内保留字节数），UI 必须显示「仅显示最近输出，更早内容可能未显示」。未 attach 时 Host 仍持续 drain 并写入 64 KiB 有界环形缓冲（防止 PTY 输出信用耗尽），不落盘、不写日志。流断开不杀会话、不重放输入 |
| `POST /api/extensions/terminal/write` | `{sessionId, generation, text}` | `{status:'ok', accepted:true\|false}`：`true`=已派发至 PTY 端口；`false`=背压/预算拒绝（不假装成功，UI 保留待发队列重试）；仅 `running` 且 generation 相符才准入，否则 409 `ERR_TERMINAL_NOT_RUNNING`；文本须为 UTF-8 ≤4096 字节（`validInput`），非法→400 |
| `POST /api/extensions/terminal/resize` | `{sessionId, generation, cols, rows}` | `{status:'ok', accepted:boolean}`；`cols 2–500`、`rows 2–200` 且为整数，否则 400；阶段/gen 不符→409 `ERR_TERMINAL_NOT_RUNNING`（`accepted:false` 表示端口背压，不叫失败） |
| `POST /api/extensions/terminal/interrupt` | `{sessionId, generation}` | `{status:'ok', accepted:boolean}`；零字节操作，不受输入字节预算限制；阶段/gen 不符→409 `ERR_TERMINAL_NOT_RUNNING` |
| `POST /api/extensions/terminal/close` | `{sessionId}` | 等待 Host 关闭确认后返回 `{status:'ok', cleanup:{status:'released',restartRequired:false}}` 或 `{status:'ok', cleanup:{status:'unconfirmed',restartRequired:true,code:'terminal-cleanup-unconfirmed'}}`（与 T5 固定诊断同形）；未知/不归属→404 `ERR_TERMINAL_NOT_FOUND`。`close` 幂等（重复调用返回同一关闭结果）；关闭中/已关闭会话的写/中断/resize 返回 409 `ERR_TERMINAL_NOT_RUNNING` |

说明：

- `attach` 流是唯一长连接；其余端点短请求。UI 不轮询 `sessions` 作为主通道（仅在连接断开、Dock 重新挂载、流收到 `closed` 后刷新一次；可选 4 秒低频刷新仅更新状态标签）。
- 所有写操作都不接受客户端提供的命令/可执行文件/cwd/环境变量/args/PID/审批标志/profile 之外参数；`decodeOperation` 规则原样复用。

### 4.3 Shell 停用守卫端点（非终端扩展，冻结）

- `POST /api/terminal/guard`（Host 核心路由，仅启用 `--terminal` 时注册；需 `x-ws-token` + 写请求既有同源 Origin/Sec-Fetch-Site 校验）。
- 请求 `{}` → HTTP 200 `{status:'ok', state:'known', activity:{state:'known', pendingApprovals, starting, running, closing}}`；Host 关闭/封存或状态不可读时 fail-closed，返回 `503 {status:'error', errorCode:'ERR_TERMINAL_UNAVAILABLE'}`（不回退成“空闲”）；未启用（路由不存在）→ 404 `{status:'unavailable'}`。
- 该端点只返回计数，不含 sessionId、项目、输出、令牌或任何写能力；Shell 不拿它做终端控制，只用于停用守卫。
- Shell `setEnabled('weavespace.terminal', false)` 逻辑（T6-4 实现）：先异步取 guard：
  - 200 且 `state==='known'` 且四项全 0 → 允许停用；
  - 404（终端服务未启用）→ 视作无会话，允许停用；
  - 200 任一非 0 → 拒绝停用，提示「终端仍有会话或等待审批，请先在终端面板结束全部会话」；
  - 其他状态/网络失败/解析失败/超时（1.5 s）→ fail-closed 拒绝停用。
- 同时 `canDeactivate`（同步）保持保守：仅当最近一次已知 guard 快照为空闲或从未启用时为 true，否则 false；防绕过。

## 5. UI 主体与会话持久性（冻结，修正实现细节）

- 问题：iframe 在 Dock 折叠/Tab 切换/页面切换时会被卸载重载，新页面会拿到新的 Host 会话令牌；若 `clientKey` 按 token 派生，刷新即失去会话，违反「会话由 Host 持有、不因折叠/切页终止」。
- 冻结裁决：**终端 UI 主体 key 在 Host 进程内稳定**，`clientKey = sha256('weavespace-terminal-ui-v1:' + actorId + ':' + terminalOrigin)`（仅存在于 Host 内存，不回传、不写日志）。任何通过 §4.1 Origin + `Sec-Fetch-Site` + Host 会话令牌校验的终端页请求都映射到这个主体。理由：终端页只能由本 Host 在精确终端 origin 提供；同一终端 origin 的页面本来同属受信终端 UI（与 Shell 多标签同权），跨 origin 请求仍被 Origin 检查拒绝；Shell 页面（Shell origin）即使拿到 token 也因 Origin 不符被拒。
- 由此：
  - Dock 折叠/切页/刷新后重新 Load 终端页 → 新的页面令牌 → 仍是同一 UI 主体 → `sessions` 可看到全部仍存活会话 → 凭 sessionId + 当前 generation `attach` 重新接入（缓冲 + 缺口提示）。
  - 页面关闭不自动杀会话（Host 持有；用户可重新打开终端页看到并结束会话）；Host 正常关闭/Host 崩溃走既有 `terminal-lifecycle`/`shutdown-policy` 清理；项目根失效或授权撤销由 gate 的 `refresh`/`revoke` 关闭会话。
  - 切换项目/越权 sessionId：不属于账本或 generation 不符一律 404/409，不泄露存在性。
  - V0.1 **不**做跨 Host 重启恢复；Host 重启后账本清空。
- 终端页令牌仍只存内存闭包，每次页面加载通过同源 `GET /api/session-token` 获取；不进 URL/Referer/缓存/localStorage/sessionStorage/console。

## 6. Profile、审批与可用性（冻结）

- T6 可选配置（profileId）：`cmd`（显示 `CMD`）、`windows-powershell-5.1`（显示 `Windows PowerShell 5.1`）。`powershell-7` 虽在契约类型内，但原生审批脚本 `decodeBinding` 目前只支持前两者，T6 不展示、不允许创建；传入 `powershell-7` → 400 `ERR_TERMINAL_INVALID`。
- 可用性判断（Host 可信侧，`status` 返回）：
  - `unsupported-platform`：非 Windows x64（`evaluateWindowsLaunchSupport` 判定）；
  - `unsupported-build`：Windows build < 26100；
  - `native-launcher-missing`：`loadTerminalNativeLauncher` 返回 null（模块缺失/校验失败）；
  - `ready`：以上均通过；`profiles` 非空。
- 审批：继续使用 `createTerminalLocalApproval` 的既有原生对话框（标题「WeaveSpace - 终端执行授权」、按钮「允许本次启动」、含项目/配置/初始目录/风险警示）；审批结果只来自 Host 进程内该对话框，渲染页无任何批准接口。审批超时沿用 gate 的 `approvalTtlMs`（冻结为 60 000 ms）。
- **“默认当前项目”的实现约束（PRE 发现，设计 FR-03 的实际落地）**：Shell 与终端页是独立 origin，禁止 postMessage 桥、CSP 不允许跨源查询；且插件不 import Shell 状态，T6 不改 `BottomPanelInput` 核心契约。因此终端页无法获知 Shell 的“当前选中项目”。冻结：新建面板默认选中 Host `projects` 列表第一项（由用户在下拉中确认/更改），不通过 iframe URL 传项目 ID（iframe `src` 仍严格为 origin + `/`，无查询参数）。这是对设计文档“默认当前项目”的明确收窄，已同步写入 `t6-04-ui-design.md` FR-03；后续若要支持真正“当前项目”，需单独评审一个非凭据的受信启动参数或核心面板输入扩展。
- 架构装配（T6-2 实现，不改变既有模块契约）：
  - `createSessionSupervisor({limits:{maxActive:8,maxRecords:64}, acquire: windowsOwnerAdapter.acquire, scheduleDeadline, scheduleStartupDeadline})`；
  - `createTerminalApprovalGate({supervisor, now, approvalTtlMs:60000, resolveContext: runtimeBinding.resolveContext, requestApproval: localApproval.requestApproval, scheduleApprovalDeadline, operations: adapter 端口})`；
  - operations 端口来自生产 Windows 适配器（`createWindowsPtyAdapter` / `createWindowsOwnerAdapter` 的真实 `write/resize/interrupt/drainOutput`，与 T4 已验证链路一致）；
  - `createTerminalLifecycle` 负责周期 `sweep/refresh` 与关闭协调；Host 退出/`close()` 走 `createTerminalShutdownPolicy`（`shutdownMs` 冻结 15 000 ms），`unconfirmed` 时扩展 `close()` 抛错让 Host 记录清理未完成（不 `process.exit`）。
  - Host 侧装配只在 `apps/server/src/main.ts` 的可信启动代码中完成（新增 `terminal-startup.ts`），不接受 HTTP 请求传入任何装配项。

## 7. 冻结的文件与组件清单

### 7.1 新增：独立终端应用 `apps/terminal`

| 文件 | 职责 |
| --- | --- |
| `apps/terminal/package.json` / `package-lock.json` | 独立依赖：`react@19.3.1`、`react-dom@19.3.1`、`@xterm/xterm@5.5.0`、`@xterm/addon-fit@0.10.0`；devDeps `vite@8.3.8`、`typescript@7.0.2`、`@types/react@19.3.0`、`@types/react-dom@19.3.0`（版本与 Shell 对齐，锁文件提交） |
| `apps/terminal/tsconfig.json` | 严格 TS（同 Shell 口径），`types: []` |
| `apps/terminal/vite.config.ts` | `host 127.0.0.1`、`port` 来自 `WS_TERMINAL_PORT`/默认 5196、`strictPort`；`/api` 代理到 `WS_API_TARGET`；`define` 注入 `__WS_TERMINAL_ORIGIN__`；`server.headers`/`preview.headers` 按 §3.1 生成（`frame-ancestors` 取 `WS_SHELL_ORIGIN`，缺失即抛错）；关闭 HMR；不启用内联 preamble |
| `apps/terminal/index.html` | 无内联脚本/无 CDN；`lang="zh-CN"` |
| `apps/terminal/src/main.tsx` | 挂载 `App` |
| `apps/terminal/src/App.tsx` | 顶层状态机：bootstrap token → `status` → `projects`/`sessions`；空态/不可用/主界面 |
| `apps/terminal/src/terminal-client.ts` | 同源 fetch 封装：令牌只存闭包；**只**访问 `/api/session-token` 与 `/api/extensions/terminal/*`；解码 NDJSON（单帧上限与总缓冲有界）；错误码映射；`AbortController`；不读写 storage、不写日志、不 `postMessage` |
| `apps/terminal/src/xterm-controller.ts` | xterm 实例 + FitAddon；`ResizeObserver` 去抖（150 ms）计算 cols/rows 且夹在合法范围；`onData` 按 ≤4096 UTF-8 字节分块、串行 `write`、背压重试（待发队列上限 64 KiB，超出拒绝新输入并提示）；`Ctrl+Shift+C` 复制选中，`Ctrl+V`/`Shift+Insert` 用户手势粘贴；不启用 WebLinksAddon/自动链接、不接 OSC52、不 `innerHTML`、不自动打开 URL |
| `apps/terminal/src/components/SessionTabs.tsx` | 会话标签（配置简称 + 项目显示名 + 状态文字/圆点，可键盘 Tab/Enter 切换，标签可关闭） |
| `apps/terminal/src/components/NewSessionPanel.tsx` | 项目/配置下拉 + 「新建终端」；T6 默认选中 Host 项目列表第一项（见 §6 说明；不走 query/跨源消息）；提交中禁用重复提交；取消关闭面板；项目/配置为空时明确说明不可创建 |
| `apps/terminal/src/components/TerminalViewport.tsx` | 承载 xterm 容器、`ResizeObserver`、只读/未就绪禁用输入 |
| `apps/terminal/src/components/StatusBar.tsx` | 状态/错误/缺口/清理未确认/输入受限提示（固定中文文案） |
| `apps/terminal/src/styles.css` | 灰白样式；仅本应用 token；小尺寸（高度 88px、窄宽）可滚动不重叠；焦点环可见 |

`apps/terminal` 不 import `apps/shell`、`plugins/**` 的运行时源码；只可 import `packages/contracts/terminal.ts` 的纯类型/纯函数（或复制只读常量，实现时优先共享纯契约）。不引入任何 CDN/远程字体。

### 7.2 Shell 侧

| 文件 | 变更 |
| --- | --- |
| `plugins/terminal/client.ts` | **保留原路径**（既有测试按此路径检查）；只返回 `workspace.bottom-panel` 贡献；`render` 返回 `TerminalFrame` 元素；文件内仍无 `fetch`/`node-pty`/`WebSocket`/`localStorage`/`postMessage` |
| `plugins/terminal/ui/terminal-frame.tsx` | 仅 iframe 壳 + origin 校验 + 加载失败兜底（`data-testid="terminal-frame-unavailable"`）；不发 postMessage、不 fetch、不读 storage |
| `plugins/terminal/ui/terminal-frame.css` | iframe 撑满面板（`width/height:100%`、`border:0`、`display:block`、最小高度 88px 约束由 Dock 现有布局给出） |
| `plugins/terminal/manifest.json` | 更新 `description`（说明终端面板，默认关闭，需显式启用与 Host 开关）；`requestedPermissions`/`activationEvents`/`provides` 不变，`entrypoints.host` 保持不存在 |
| `apps/shell/vite.config.ts` | `define: { __WS_TERMINAL_ORIGIN__: ... }`（读 `WS_TERMINAL_ORIGIN`）；`server.headers`/`preview.headers` 按 §3.3 输出（`frame-src` 精确终端 origin，未启用 `'none'`） |
| `apps/shell/src/capabilities/registry.ts` | `setEnabled` 对 `weavespace.terminal` 停用前执行 §4.3 守卫（调用 `POST /api/terminal/guard`）；不改 BottomDock/插件注册表结构 |
| `apps/shell/src/vite-env.d.ts` | 声明 `__WS_TERMINAL_ORIGIN__` 常量类型 |

不改 `BottomDock.tsx`、`BottomPanelContent.tsx`、`bottom-panels.ts` 的业务逻辑；若不改无法完成收起后重新接入，则先在证据中说明再单独评审（预期不需要）。

### 7.3 Host 侧

| 文件 | 变更 |
| --- | --- |
| `packages/contracts/terminal.ts` | 追加纯 wire 常量/类型/解码器（错误码枚举、请求体 exact 解码、响应类型、默认值 `TERMINAL_UI_LIMITS={maxActive:8,maxRecords:64}`、缓冲 `TERMINAL_BUFFER_BYTES=65536`、审批 TTL/关闭期限常量）；不改既有导出语义 |
| `plugins/terminal/host/terminal-wire.ts`（新） | 请求体精确解码、错误响应构造、固定文案码表（纯函数，无 IO） |
| `plugins/terminal/host/terminal-console.ts`（新，名字可调） | 单个 Host 内终端服务控制器：组合 gate/localApproval/lifecycle/runtimeBinding + 输出 pump（16 ms 定时 drain、64 KiB 环形缓冲、累计字节/gap 判定、attach 订阅者集合、阶段变化通知、关闭后 `closed` 帧）；纯注入端口，可单测 |
| `plugins/terminal/host/terminal-extension.ts`（新） | `LocalHostExtension` 实现：Origin/`Sec-Fetch-Site`/`isAuthorized` 检查、路由分发（§4.2）、NDJSON `attach` 流、`close()` 委托 shutdownPolicy、错误码映射 |
| `apps/server/src/terminal-startup.ts`（新） | 可信启动装配：`--terminal/--terminal-origin` 解析校验、可用性探测（launch support + 原生启动器）、构建控制器与扩展工厂、提供 guard 计数读取；不读请求数据 |
| `apps/server/src/local-host-extensions.ts` | `LocalHostExtensionRequest` 增加受信字段 `origin?: string`（或 `origin: string \| undefined`）与 `secFetchSite?: string`，由 `server.ts` 从请求头填写（不做校验逻辑在此） |
| `apps/server/src/server.ts` | 1) 构造扩展 request 时填 `origin`/`secFetchSite`；2) 接收可信 `terminalGuard` 选项并注册 `POST /api/terminal/guard`（仅启用时，需 token + 既有同源校验，返回纯计数）；3) `close()` 时既有 `localExtensions.close()` 会调用终端扩展 `close()` 触发 shutdownPolicy |
| `apps/server/src/startup-args.ts` | 解析 `--terminal` 与 `--terminal-origin <url>`（成对、仅 `managed`、URL 校验），新增 `StartupArgsError` 错误路径 |
| `apps/server/src/main.ts` | 启动时调用 `terminal-startup`；成功则把终端扩展工厂与 `terminalGuard` 传给 `createShellServer`；失败/未启用则不注册（不留半启用状态） |
| `tools/dev/v01-config.mjs` | `--terminal`、`--terminal-port` 解析与校验；`childEnv` 清除/注入 `WS_TERMINAL_ORIGIN`、`WS_SHELL_ORIGIN`；端口冲突/保留端口规则 |
| `tools/dev/v01-launcher.mjs` | 启动/等待/停止终端 Vite（dev 用 `server`，preview 用 `preview`）；传 `--terminal --terminal-origin` 给 Host；启动日志与 doctor 字段；任一子进程退出按现有规则失败退出 |

### 7.4 依赖与许可审计（T6-1/T6-3 前完成并记录）

- 新增运行时依赖仅在 `apps/terminal`：`@xterm/xterm@5.5.0`（MIT）、`@xterm/addon-fit@0.10.0`（MIT）。
- 记录：`npm view` 元数据（version/license/integrity）、`package-lock.json` 的 SRI、`npm audit --prefix apps/terminal --omit=dev` 输出（仅记录，不自动修复升级）。
- 禁止使用 `^`/`~` 浮动版本；锁文件必须提交。

## 8. 界面状态、文案与测试锚点（冻结）

- 终端页根节点 `data-testid="terminal-root"`；必须提供以下稳定锚点（未列出可自由补充）：

| 锚点 | 位置/含义 |
| --- | --- |
| `terminal-unavailable` | 不可用/禁用/服务未启用时的说明区（含原因文字） |
| `terminal-empty` | 无会话空态 + 快捷键提示 |
| `terminal-session-tab` | 会话标签（带 `aria-selected`、状态文字） |
| `terminal-new` | 「新建终端」按钮 |
| `terminal-new-panel` | 新建选择面板 |
| `terminal-project-select` / `terminal-profile-select` | 新建面板下拉 |
| `terminal-create-submit` | 确认新建按钮（pending 时禁用） |
| `terminal-toolbar-interrupt` / `terminal-toolbar-close` | 中断 / 结束会话按钮 |
| `terminal-status` | 状态栏（错误、背压提示、审批提示） |
| `terminal-gap-notice` | 重新接入缺口提示 |

- 状态映射（Host 权威 phase → UI）：
  - `pendingApproval`：标签「等待本机确认」，提示「请在本机弹出的确认窗口中操作」；可「取消」→ 调 `close`；
  - `starting`：「启动中」，禁用输入/中断；
  - `running`：允许输入/中断/结束；`accepted:false` 显示「输入过于频繁，部分内容可能尚未发送」并按队列重试；
  - `closing`：「正在结束」，禁用输入；
  - `closed`：「会话已结束」，只读输出，可点标签 × 移除；若会话是在 `pendingApproval` 状态下未经用户点「取消」而关闭，显示「本机审批未通过、已取消或超时，会话未启动」；
  - `failed`：「会话启动或清理失败」，显示错误码对应中文；清理未确认时显示「终端清理未确认，请重启应用」并使用固定诊断（不显示“已释放”）；
  - 流断开：状态栏「连接已断开，正在重新接入…」；重新 attach 后若有 `gap:true` 显示缺口提示；不自动重放输入/中断/关闭。
- 错误码固定中文文案（不展示原始异常）：`ERR_TERMINAL_DISABLED`「终端服务未启用」、`ERR_TERMINAL_UNAVAILABLE`「终端当前不可用」、`ERR_TERMINAL_PROJECT_UNAVAILABLE`「项目已不可用或授权已撤销」、`ERR_TERMINAL_BUSY`「已有待确认的终端请求，请先完成本机确认」、`ERR_TERMINAL_CAPACITY`「终端会话数量已达上限」、`ERR_TERMINAL_NOT_RUNNING`「会话当前无法操作」、`ERR_TERMINAL_FORBIDDEN`「请求被拒绝」、其他「操作未完成，请稍后重试」。
- 终端页不得出现 `postMessage`/`message` 事件监听/`window.parent` 访问/`innerHTML`/`document.write`/`localStorage`/`sessionStorage`。

## 9. 现有测试影响清单（准确列出，T6 各切片按此更新）

| 测试文件 | 现状 | T6 处理 |
| --- | --- | --- |
| `tests/spikes/terminal/contracts/terminal-registry.test.mjs` | T02BA-P02 断言 `plugins/terminal/client.ts` 无 `fetch`/`node-pty`/`WebSocket`/`localStorage`，manifest `entrypoints.host` 不存在、`requestedPermissions=[]`；R01 断言 registry 导入 `plugins/terminal/client.ts` 行；R02–R04 偏好 | **保持不变通过**（`client.ts` 路径与无网络/存储约束保留）；新增测试检查 `terminal-frame.tsx` 同样无 fetch/storage/postMessage，且默认 `activate:false` 不变 |
| `tests/browser/165-ui-f06-03a-lifecycle.test.mjs` | 第 81 行等待占位文案 `终端执行功能尚未开放` | T6-1/T6-4 改为断言启用后出现终端面板兜底/iframe 锚点（该测试环境无终端服务 → 断言 `terminal-frame-unavailable` 与固定兜底文案），保留启用→Dock 出现→刷新保持→停用→Dock 消失全部步骤与 localStorage 断言 |
| `tests/suites/259-plugin-catalog-hierarchy.test.ts` | 第 182 行断言 manifest/client 路径与目录层级 | 路径不变则无需改；manifest `description` 变更不影响该断言 |
| `tests/browser/ai-chat-managed.test.mjs` 第 95 行 | 期望插件列表包含 `weavespace.terminal` | 不变（插件 id 不变） |
| `tests/dev/v01-config.test.mjs` | 现有端口/childEnv 断言 | 追加 `--terminal`/`--terminal-port` 解析、与 host/shell 端口冲突、保留端口、`childEnv` 清除/注入 `WS_TERMINAL_ORIGIN`/`WS_SHELL_ORIGIN` 用例 |
| `tests/dev/v01-launcher.test.mjs` | 启动器参数/输出相关 | 按新增启动行为补充或调整（若断言启动日志/子进程数量） |
| `tests/spikes/terminal/contracts/terminal-contract.test.mjs` | 既有契约解码断言 | 保持不变；新增 wire 契约测试文件（下） |
| `tests/acceptance/fixtures/t5-gate4-*.mjs` | 直接 import 既有模块 | 不改；如新模块复用它们已覆盖的端口签名须保持兼容 |

新增测试（切片归属见 §10）：

- `tests/spikes/terminal/contracts/terminal-wire.test.mjs`：错误码/请求体精确解码/响应形状/常量（纯函数）。
- `tests/spikes/terminal/contracts/terminal-console.test.mjs`：控制器组合（假 supervisor/gate 端口、输出泵与 64 KiB 环形缓冲/gap 精确判定、attach 帧顺序、close 诊断、BUSY/CAPACITY）。
- `tests/native/terminal-host-extension.test.mjs`（真实 Windows + 原生启动器）：extension 路由 Origin/`Sec-Fetch-Site`/token 拒绝、真实 Windows 进程 create→pending→本地审批无法自动弹窗故用注入审批端口的控制器契约为主；真实进程见 T6-2 的 `terminal-extension-process.test.mjs`。
- `tests/spikes/terminal/security/t6-shell-frame.test.mjs`：Shell 壳静态检查（无桥、origin 校验、iframe 无 secret）+ 真实 Chrome 负对照脚本 `tests/browser/t6-terminal-ui.test.mjs`（T6-1 起搭建，T6-5 完成全套：独立 origin 嵌入、不可信 origin 拒绝、Shell 读 DOM 失败、Shell 无令牌、跨 origin API 403、frame-ancestors/头逐字符、xterm 渲染 T13 注入/OSC52/超长输出、无隐藏 IO）。

CI 工作流调整（T6-1 起）：主工作流 `shell-build` 增加 `npm ci --prefix apps/terminal`、`npm --prefix apps/terminal run typecheck`、`npm run build:terminal`；新增终端专用工作流 `terminal-04-ui.yml`（Windows + 真实 Chrome + 原生模块构建 + 浏览器测试，固定 Node 22.23.5）；分支触发包含 `wip/terminal-t5-03-closure-20261219`。

## 10. 实施切片与退出条件（承接设计 §10，具体化）

| 切片 | 最小改动 | 退出条件（先红后绿） |
| --- | --- | --- |
| T6-0（本文件） | 仅文档 | 本 PRE 提交；无生产代码改动 |
| T6-1 安全表面与外壳 | `apps/terminal` 骨架（无 xterm/无会话逻辑，只静态页 + 启动/安全头）、终端 Vite 配置、Shell `TerminalFrame`、`registry.ts` iframe 渲染、启动器 `--terminal` 基础、`vite.config` define/头、manifest 描述、165 测试更新 | `terminal-frame` 静态检查 + 真实 Chrome：合法 Shell 嵌入成功、不可信 origin 被 `frame-ancestors` 拒绝且不请求脚本、Shell 读不到跨源 DOM、头逐字符断言（终端无 XFO/无 ACAO、Shell 有 XFO DENY）；无任何终端写路径/会话 |
| T6-2 Host 接口与会话控制器 | contracts wire、`terminal-wire/console/extension`、`terminal-startup`、`server.ts` 受信字段 + guard 路由 + startup-args/main 接线、Host 端不暴露渲染 UI 之外的任何通用 exec | 纯契约/控制器测试 + 真实 Windows 子进程集成：Origin/Sec-Fetch-Site/token 拒绝、跨 origin API 403、重放/换 project/profile 409、create→pending→（注入审批或真实窗口）→running→write/read/drain→close released，`--terminal` 关闭时 404 且 Shell 无法调用写路径 |
| T6-3 xterm 核心 | `apps/terminal` 真实 UI：xterm/fit、会话标签、新建选择、审批等待、输入/输出/resize/Ctrl+C/粘贴复制、流 attach 重连、样式与锚点 | 真实 Windows + Chrome 自动化（用可控审批替身或真实弹窗测试脚本）：CMD 与 PS5.1 输入输出、中文 Unicode、resize 101×37、Ctrl+C 后恢复、多会话不串流、关闭释放；依赖审计记录；无 postMessage 桥 |
| T6-4 生命周期与恢复 | 重新接入下次 unfold/页面返回、缺口提示、停用守卫（§4.3）、撤销/项目失效/关闭中/清理未确认、空态/错误/小尺寸/可访问性 | 折叠/切页/刷新后会话仍在并可 attach；guard：运行中拒绝停用、空闲允许、未知 fail-closed；DOM 级可访问性与 88px 高度检查；无自动重放/无隐性创建 |
| T6-5 安全与收尾 | T13 DOM/行为负对照（`<script>`/`<img onerror>`/OSC52/超长输出/无隐藏 IO）、日志与存储扫描、完整 Chrome 套件、P0/typecheck/build 回归、T6 汇总文档 | 设计 §9 全部验收项通过；原始证据固定 SHA 归档；首败保留；`npm run test:p0`、typecheck、typecheck:apps、build:shell、build:terminal、新浏览器套件全绿 |

## 11. 边界与未决项

- 本 PRE 不改 `main`、不合并、不发布、DSH 关闭；终端生产路由默认关闭，只有显式 `--terminal` 才在 dev/preview 启用。
- 方案 A 残余风险 R1（受信 Shell 被注入后覆盖/伪造终端 UI）继续接受；本设计不宣称敌对父页面隔离。
- 不提供跨 Host 重启恢复、不提供跨设备/跨用户共享、不做 PS7、Git Bash、WSL、分屏/搜索。
- 若 T6-3 实测 xterm 在冻结 CSP（无 `'unsafe-inline'` style）下无法完整渲染，只允许按 §3.1 记录并最小放宽 `style-src`，不得放宽 `script-src`/`connect-src`/`frame-ancestors`。
- 终端页面关闭后 Host 会话持续运行直到用户结束或 Host 关闭（§5）；UI 在空态与状态栏提示「会话由应用持有，关闭页面不会自动结束」。

## 12. 工程交接注记（实现落点与后续变更索引）

> 本 PRE 是 T6 开工前的冻结文档，正文保留当时的契约原文；实际落地以当前代码/测试与各切片结果文档为准。下列对照帮助新接手者从 PRE 跳到代码和已记录的变更。

### 12.1 PRE 契约 → 代码落点

| PRE 条目 | 落点文件/符号 |
| --- | --- |
| §2 端口与启动参数 | `tools/dev/v01-config.mjs`、`tools/dev/v01-launcher.mjs`、`apps/server/src/startup-args.ts`、`apps/server/src/terminal-startup.ts`、`apps/server/src/main.ts` |
| §3 安全头与 Vite 严格性 | `packages/contracts/terminal-origin.ts`（`terminalSecurityHeaders`、`shellSecurityHeaders`）、`apps/terminal/vite.config.ts`、`apps/shell/vite.config.ts` |
| §4 wire 契约、错误码、端点 | `packages/contracts/terminal.ts`、`plugins/terminal/host/terminal-wire.ts`、`terminal-extension.ts`、`terminal-console.ts`；`apps/server/src/server.ts`（guard 与命名空间 404） |
| §5 UI 主体与 principalKey | `plugins/terminal/host/terminal-console.ts`：`sha256('weavespace-terminal-ui-v1:' + actorId + ':' + terminalOrigin)` 与 `contextId` |
| §6 Profile、审批、可用性 | `terminal-console.ts`、`terminal-local-approval.ts`、`terminal-startup.ts`、`windows-launch-support.ts` |
| §7 文件与组件清单 | `apps/terminal/**`、`plugins/terminal/**`、`packages/contracts/**`、`apps/server/src/**`、`tools/dev/**`（实际文件名与职责见各切片证据文档） |
| §8 界面状态、文案、锚点 | `apps/terminal/src/terminal-input.ts`（`TERMINAL_COPY`）、`App.tsx`、`components/*`、`styles.css` |
| §9 既有测试影响清单 | 实际落点：`tests/spikes/terminal/**`、`tests/suites/156-ui-f04-02-bottom-panel.test.ts`、`tests/dev/v01-*.test.mjs`、`tests/browser/165-ui-f06-03a-lifecycle.test.mjs` |
| §10 切片与退出条件 | 各切片计划/结果文档：`t6-1-*` … `t6-5-*`；收口汇总：`t6-closeout-summary.md` |

### 12.2 已记录的契约调整（不改写 PRE 正文）

| PRE 原约定 | 实际变化 | 记录位置 |
| --- | --- | --- |
| §3.1 终端 `style-src 'self'` | 实测 xterm 5.5 运行时写内联样式，按 §3.1 的“仅允许放宽 `style-src`”条款改为 `style-src 'self' 'unsafe-inline'`；其余指令不变 | `t6-3-xterm-core.md` §2、`t6-5-security-closeout.md` |
| §6 “默认当前项目”收窄为默认 `projects` 第一项 | T7-1 通过 `BottomPanelInput.activeProjectId` + `origin + '/#project=<id>'` 重新恢复“默认跟随 Shell 当前项目”，仍为非凭据提示、不改变授权；`TerminalFrame` 在无提示/非法提示时仍输出 `origin + '/'` | `t7-05-project-binding-settings-plan.md` §3.1、`t7-1-project-binding.md` |
| §4.3 停用守卫（T6-4 实现） | `apps/shell/src/capabilities/terminal-guard.ts` 解析真实 `/api/terminal/guard` 的 `activity`（含 `state:'known'` 或兼容四字段），其它畸形仍 fail-closed；Shell 注册表在 `setEnabled(false)` 前检查 | `t6-4-lifecycle-recovery.md` §2 |
| §6/T6-2 关闭与清理 | `terminal-console.ts` 的 `close()` 在清理未确认时抛错；`close` 端点幂等返回 `released`/`unconfirmed` 诊断 | `t6-2-host-api-console.md`、`t6-4-lifecycle-recovery.md` |
| T6-5 大输出（T6-2 下层 Worker） | `windows-pty-worker.ts` 增加 64 KiB 高水位 `pause()` / 32 KiB 低水位 `resume()`，保留 128 KiB 硬上限 | `t6-5-security-closeout.md` |
| 计划中的 T7 设置/启停/外部修改 | **尚未实现**，见 `t7-05-project-binding-settings-plan.md` §3.2–§3.4 与 §9 状态表（T7-2..T7-4 未开始） | `t7-05-project-binding-settings-plan.md` |

### 12.3 交接注意

- 若 PRE 正文与代码/结果不一致，以结果文档 §“工程交接注记”和当前代码为准；新增变更请同步更新对应切片的结果文档，而不是回改 PRE 原文。
- 后续切片（T7-2 起）若需改变端口、头部、错误码、常量或审批文案，属于契约变更，必须先写计划文档并说明影响与等价测试更新，再提交代码。
