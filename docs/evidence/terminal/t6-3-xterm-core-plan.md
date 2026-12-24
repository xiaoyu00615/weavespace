# T6-3 xterm 核心实施计划（动手前文档）

日期：2026-12-23
分支：`wip/terminal-t5-03-closure-20261219`
基线：`441e11b8f9cb2a4213f92d64754467d08c2dccee`（T6-2 代码/证据与 CI 记录已推送，工作区干净）
依据：`docs/evidence/terminal/t6-0-implementation-pre.md`（§3.1/§4/§5/§6/§7.1/§8/§10）、`t6-04-ui-design.md`（FR-03～FR-06、§6 交互、§9.1）、`t6-2-host-api-console.md`、`t6-1-security-surface-shell.md`。
状态：**T6-3 实施计划已冻结；本文件先于依赖变更与生产代码提交到 git。实现前不改代码、不装 xterm。**

## 1. 目标与不变量

本切片把 T6-1 的独立 origin 骨架变成**真实可用的 xterm 终端界面**，全部走 T6-2 已冻结的 Host 接口：

- 终端页（`apps/terminal`，独立回环 origin）取得同源会话令牌并只在内存闭包持有；同源 `fetch` 调 `/api/session-token` 与 `/api/extensions/terminal/*`，渲染 xterm + FitAddon。
- Shell 壳（`plugins/terminal/client.tsx` / `ui/terminal-frame.tsx`）本切片**不改**；仍只有 iframe、无桥、无令牌。
- 支持：新建选择（项目/配置）、等待本机审批状态、取消、输入/输出/Unicode/粘贴/复制、resize、中断、结束、多会话标签与隔离、关闭诊断显示。
- 不变量：
  1. 不新增 Host API/字段；严格使用 T6-2 冻结的 9 个端点与错误码；不修改 `plugins/terminal/host/**`、`apps/server/**`（除非验证发现 T6-2 缺陷，则单列首败并另行记录）。
  2. 终端页无 `postMessage`/`message` 监听/`window.parent`、无 `localStorage`/`sessionStorage`、无 `innerHTML`/`dangerouslySetInnerHTML`/`eval`/`Function`、无 WebSocket/EventSource、无远程 URL/CDN、无自动打开链接、无 OSC52 自动剪贴板、不接 AI/DSH；令牌不进 URL/日志/存储/错误文案。
  3. 不自动新建/重放：页面加载、项目切换、标签切换、重新接入都不发送 `write`/`interrupt`/`close`；写失败/背压不假装成功。
  4. 不落盘命令/输出；诊断只用固定中文文案与错误码。
  5. 默认关闭、未合并 `main`、未发布、DSH 关闭；生产路由仍仅 `--terminal` 显式启用。

## 2. 对上游文档的必要实现冻结（动手前写明）

1. **依赖与许可审计（T6-3 第一步，先于代码）**：在 `apps/terminal` 精确固定 `@xterm/xterm@5.5.0`、`@xterm/addon-fit@0.10.0`（不带 `^`/`~`，锁文件提交）；写出 `docs/evidence/terminal/t6-3-xterm-dependency-audit.md`：`npm view` 的 version/license/integrity、tarball 与 `package-lock.json` SRI 对照、传递依赖、`npm audit --prefix apps/terminal --omit=dev` 输出（只记录不自动修复）、安装后的包体文件清单。不新增其他运行时依赖，不引入 `@xterm/addon-web-links`、`@xterm/addon-clipboard`、`@xterm/addon-search` 等。
2. **CSP `style-src` 待实测**：先保持 `packages/contracts/terminal-origin.ts` 冻结的 `style-src 'self'`。真实 Chrome 验证若 xterm 运行时必须动态注入 `<style>` 元素而被 CSP 拦截，仅允许最小放宽为 `style-src 'self' 'unsafe-inline'`，须同时：写清触发元素/原始 CSP 日志、更新 `terminal-origin.test.mjs` 精确断言、T6-1 浏览器测试头断言，并在 `t6-3-xterm-core.md` 记录理由；**永不**放宽 `script-src`/`connect-src`/`frame-ancestors`/`default-src`，不新增 `X-Frame-Options`/`ACAO`。
3. **T6-1 既有测试的等价更新（必须保留安全断言）**：
   - `tests/spikes/terminal/contracts/terminal-frame.test.mjs`：T61-S03 现在断言 `apps/terminal/src/**` 全部无 `fetch(` 且无 `/token|capability/i`。T6-3 起只允许 `apps/terminal/src/terminal-client.ts` 出现 `fetch(`，且该文件源码必须仅以 `/api/session-token` 与 `/api/extensions/terminal/` 为请求目标、无绝对 URL/存储/日志/桥；其余源文件仍禁止 `fetch(`；所有文件仍禁止 `postMessage`/`message` 监听/`window.parent`/`WebSocket`/`EventSource`/`localStorage`/`sessionStorage`/`innerHTML`/`dangerouslySetInnerHTML`。T61-S04 仍要求 `hmr:false`、无 React 插件、`terminalSecurityHeaders`。
   - `tests/spikes/terminal/security/t6-1-terminal-surface-browser.mjs`：不再断言骨架文案 `终端界面（骨架）`，改为断言终端 iframe 执行上下文出现 `data-testid="terminal-root"` 且为真实终端页；其余安全用例（不可信 origin 被 `frame-ancestors` 拒绝且不请求终端脚本、Shell 读不到 DOM、postMessage 无增请求、Shell 禁用兜底）逐项保留，头断言按 §2 第 2 项同步。
   - 保留 `tests/browser/165-ui-f06-03a-lifecycle.test.mjs`、`terminal-registry.test.mjs`、`259`、`ai-chat-managed` 现有断言使其通过；不删测试。
4. **终端页结构**：单页 React 应用；每个会话一个独立 xterm 实例（懒创建、切换隐藏、切换回来 `fit()`），**不**用单实例重放拼接，保证多会话输出严格隔离与各自滚动缓冲；xterm 配置 `scrollback: 500`、`cursorBlink: false`、`allowProposedApi: false`、浅色主题；`xterm.css` 由 Vite 打包为同源样式文件（或 src 内 import），不引入内联 `<style>`/CDN。`scrollback` 由内部有界缓冲限制；控制台中 xterm 实例在会话被移除时 `dispose()`。
5. **输入与背压**：`onData` 收到文本按 UTF-8 字节切块（每块 ≤4096 字节、不切坏代理对/UTF-8 码点），每会话串行 `write`；`accepted:false` 保留该块并短延迟重试（不向用户报成功）；单会话待发队列上限 65536 字节，超限拒绝新输入并在状态栏显示「输入过于频繁，已限制」；会话进入 `closing`/`closed`/`failed` 或标签移除时清空待发队列，**不**在重连/切标签后重放。Ctrl+C 作为终端输入正常送 PTY（0x03），工具栏「中断」调独立 `interrupt` 端点。
6. **流式 attach**：`terminal-client.ts` 用 `fetch` + `ReadableStream` 逐块 `TextDecoder(stream:true)` 解析 NDJSON；单帧上限 512 KiB、解析缓冲 1 MiB，超限/坏 JSON 中断流并显示固定错误（不保留半帧、不崩溃）；只接受 `attached`/`buffer`/`output`/`state`/`closed` 已知帧并校验字段形状；`seq` 校验单调（乱序/重复丢弃该帧并提示连接异常，不崩溃）；`attached.gap===true` 显示固定缺口提示 `data-testid="terminal-gap-notice"`（「仅显示最近输出，更早内容可能未显示」）；流断开不杀会话、不自动重放输入；`AbortController` 在标签移除/页面卸载时中止。
7. **审批等待与取消**：`create` 成功返回 `pending` 后立即选中新会话并 attach，状态栏提示「请在本机弹出的确认窗口中操作」；`pendingApproval` 时可点「取消」→ 调 `close`（不伪装已批准）；`closed` 且未运行过的 pending 会话显示「本机审批未通过、已取消或超时，会话未启动」（是否未启动以创建后观察到的 phase 判断：仅 pending/starting 后直接 closed 且未见 running 时成立）；`failed` 显示「会话启动或清理失败」+ 固定错误码中文；清理 `unconfirmed` 显示「终端清理未确认，请重启应用」（`terminal-cleanup-warning` 锚点，不显示“已释放”）。
8. **错误文案**：统一复用 `packages/contracts/terminal.ts` 的 `terminalErrorMessage`；404 未启用/不可用响应映射为 `ERR_TERMINAL_DISABLED`「终端服务未启用」；`status.available=false` 显示 `terminal-unavailable` 及固定原因文案（`unsupported-platform`：当前系统不支持终端/仅支持 Windows x64；`unsupported-build`：需要 Windows 11 24H2（build 26100）及以上；`native-launcher-missing`：本机终端组件不可用/缺失）；不显示原始异常、路径、token、输出。
9. **默认选项目确认**：继续执行 T6-0 PRE §6 冻结：新建面板默认选 Host `projects` 第一项（标注“默认第一项，可更改”），不通过 iframe URL/跨源消息传当前项目；项目/配置为空时禁用提交并说明原因。
10. **验证夹具边界**：真实 Chrome 浏览器脚本在测试进程内直接用真实 `createShellServer` + `createTerminalHostStartup({terminalOrigin, runConfirmation: 可控 Promise})` + 真实 `node-pty`/原生启动器启动真实 CMD 与 PowerShell 5.1；`runConfirmation` 是**注入确认端口**（可控自动同意/拒绝/挂起），**不冒充人工原生弹窗**，人工弹窗由既有 T5 门禁证据覆盖并在证据文档注明。
11. **CI**：更新 `.github/workflows/terminal-04-ui.yml`：新增 T6-3 纯测试步骤、真实 Chrome T6-3 浏览器脚本步骤（Windows + 真实 Chrome + 根 `node-pty` + 原生启动器构建，已有步骤复用）；保留 T6-1/T6-2 全部既有步骤；归档原始 TAP/浏览器 summary。

## 3. 文件变更清单

### 3.1 依赖与文档

| 文件 | 变更 |
| --- | --- |
| `apps/terminal/package.json` | dependencies 加精确 `@xterm/xterm: "5.5.0"`、`@xterm/addon-fit: "0.10.0"` |
| `apps/terminal/package-lock.json` | 提交锁定的 SRI/版本 |
| `docs/evidence/terminal/t6-3-xterm-dependency-audit.md`（新） | 许可/完整性/审计/包体记录（先于 xterm 代码） |
| `docs/evidence/terminal/t6-3-xterm-core.md`（新，最后写） | 实现/首败/验证/提交证据 |

### 3.2 终端应用（`apps/terminal/src`）

| 文件 | 变更 |
| --- | --- |
| `src/terminal-client.ts`（新） | 同源 API 客户端：令牌闭包、`status/projects/sessions/create/attach/write/resize/interrupt/close`、错误码→固定文案、NDJSON 有界解析与帧校验、AbortSignal；无存储/日志/桥 |
| `src/terminal-input.ts`（新，纯函数/队列） | UTF-8 分块（≤4096、码点安全）、会话待发队列（≤64 KiB、背压保留/重试、超限拒绝、清空）、相位可输入/可中断/可关闭判定、状态文案映射；无 DOM/网络 |
| `src/xterm-controller.ts`（新） | xterm + FitAddon 实例管理：严格 CSP 兼容选项、输出写入、输入回调、ResizeObserver 150ms 去抖 + 合法范围（2–500 / 2–200）、显式复制（Ctrl+Shift+C）与粘贴透传、只读切换、dispose；无 WebLinks/OSC52/自动 URL |
| `src/App.tsx` | 顶层状态机：bootstrap→status→projects/sessions→attach；新建/取消/中断/结束/移除、标签切换、状态与错误提示、缺口/清理未确认；锚点齐全 |
| `src/components/SessionTabs.tsx`（新） | 会话标签（配置简称 + 项目显示名 + 状态文字/圆点、`aria-selected`、键盘可达、关闭/移除按钮） |
| `src/components/NewSessionPanel.tsx`（新） | 项目/配置下拉 + 确认按钮（pending 禁用）、默认第一项说明、空态禁用、Escape 关闭、错误文案 |
| `src/components/TerminalViewport.tsx`（新） | 承载当前会话 xterm 容器并保持其它会话 DOM 隐藏；`ResizeObserver`；空态/未就绪覆盖层 |
| `src/components/StatusBar.tsx`（新） | 状态/错误/缺口/清理未确认/输入受限提示（`terminal-status`、`terminal-gap-notice`） |
| `src/styles.css` | 灰白布局：头部/标签/视口/状态栏；88px 高度下可滚动不重叠、窄宽可横向滚动、焦点环可见、等宽字体、打印/隐藏无关 |
| `src/main.tsx` | import `@xterm/xterm/css/xterm.css`（同源打包） |

不新增 `apps/terminal/src/**` 的 `postMessage`/`storage`/`WebSocket`/`innerHTML`；不 import Shell/plugins 运行时源码；仅可 import `packages/contracts/terminal.ts` 纯类型/纯函数。

### 3.3 测试与工作流

| 文件 | 变更 |
| --- | --- |
| `tests/spikes/terminal/ui/terminal-client.test.mjs`（新） | 注入 fetch/流：bootstrap 令牌不泄露、请求路径/方法/头/体精确、错误码固定文案、NDJSON 分块/多帧/坏帧/超限/seq 乱序、abort；静态断言客户端唯一 fetch 入口 |
| `tests/spikes/terminal/ui/terminal-input.test.mjs`（新） | 分块 UTF-8 码点安全、4096 边界、64 KiB 队列、accepted:false 保留重试不假成功、关闭/切标签清空不重放、相位/文案映射、resize 合法范围 |
| `tests/spikes/terminal/ui/t6-3-terminal-ui-static.test.mjs`（新） | 源文件安全静态扫描（禁止桥/存储/危险渲染/eval/远程 URL/自动链接/OSC52/WebLinksAddon）、依赖精确版本与 lock SRI、锚点与 aria 文案存在、xterm 选项（scrollback 有界、allowProposedApi false） |
| `tests/spikes/terminal/ui/t6-3-terminal-ui-browser.mjs`（新，真实 Chrome CDP + 真实 Host/CMD/PS5.1） | 见 §5 浏览器用例 |
| `tests/spikes/terminal/contracts/terminal-frame.test.mjs` | T61-S03 等价更新（见 §2.3）；T61-S04 保留 |
| `tests/spikes/terminal/security/t6-1-terminal-surface-browser.mjs` | 骨架文案断言改为 `terminal-root` 存在（见 §2.3）；其余负对照保留 |
| `.github/workflows/terminal-04-ui.yml` | 新增 T6-3 纯测试与真实 Chrome 交互步骤，保留全部既有步骤与原始证据归档 |

## 4. 红测与验证计划（先红后绿，保留首败）

1. **依赖审计**：查询并写 `t6-3-xterm-dependency-audit.md`，然后 `npm install` 精确版本并提交锁文件。
2. **红测**：先写 §3.3 三个纯测试文件 + 更新两个 T6-1 测试（T6-1 静态更新为允许 `terminal-client.ts` 单点 fetch、浏览器改为 `terminal-root`），在实现/装 xterm 前运行保存 `red-first.tap`；预期失败原因：缺 `terminal-client.ts`/`terminal-input.ts`、缺 xterm 依赖/锚点、T61-S03 源文件仍无客户端实现等。保留原始输出，不放宽断言取绿。
3. **实现后绿测**：
   - `node --experimental-strip-types --test tests/spikes/terminal/ui/terminal-client.test.mjs tests/spikes/terminal/ui/terminal-input.test.mjs tests/spikes/terminal/ui/t6-3-terminal-ui-static.test.mjs`；
   - T6-1 纯测试（`terminal-frame`、`terminal-origin` 等）与 T6-2 回归（`terminal-wire`、`terminal-console`、`terminal-host-extension`、`terminal-startup`）保持通过；若 CSP `style-src` 放宽，`terminal-origin.test.mjs` 精确更新并记录；
   - 真实 Chrome 浏览器脚本（Windows 11 x64、真实 Chrome、根 `node-pty`、原生启动器已构建）：按 §5 全部通过，输出 `t6-3-ui-browser-summary.json` 与日志；记录 Chrome 版本。
4. **门禁**：`npm run typecheck`、`npm run typecheck:apps`、`npm --prefix apps/terminal run typecheck`、`npm run build:shell`、`npm run build:terminal`、`npm run test:dev-launcher`、`npm run test:p0`（记录新的总数与 P0 结果；TEMP 环境注意沿用本机记录方式）；`git diff --check`。
5. **证据与提交**：实现代码与测试固定提交（不含 docs 证据？按既有惯例：代码/测试/CI 一个固定提交，随后证据文档固定提交；计划已先提交）；保存 `docs/evidence/terminal/t6-3-xterm-core.md` 与 `t6-3-xterm-core-verification/`（red-first.tap、new-tests.tap、t6-1-regression.tap、browser.log、browser-summary.json、gates.txt、p0-excerpts.txt）；推送后等 CI 补记。不合并 `main`、不发布、DSH 关闭。

## 5. 真实 Chrome 浏览器用例（`t6-3-terminal-ui-browser.mjs`）

环境：测试进程内真实 Host（`createShellServer` + `createTerminalHostStartup`，注入可控 `runConfirmation`，真实 `createWindowsPtyAdapter`/`node-pty`/原生启动器）；Shell Vite dev（提供 T6-1 受信嵌入夹具）与 Terminal Vite dev（`/api` 代理到 Host，精确头）；无头真实 Chrome（CDP，记录 `Browser` 版本与网络/控制台/日志事件）。项目用临时目录，写入可控测试文件，不写真实仓库。

| 用例 | 断言 |
| --- | --- |
| U01 嵌入与空态 | 受信 Shell 夹具嵌入终端页；`terminal-root` 出现；无会话时 `terminal-empty` 与 `terminal-new`；无 CSP 违规/远程请求/页面错误；`postMessage` 无副作用 |
| U02 新建面板 | 点击 `terminal-new` 出现 `terminal-new-panel`；项目下拉仅 Host 项目显示名且默认第一项；配置下拉仅 `CMD`、`Windows PowerShell 5.1`；无路径/令牌文本；Escape 可关闭 |
| U03 等待审批与取消 | 确认 Promise 挂起时：`create` 后会话标签显示「等待本机确认」，状态栏提示本机窗口，输入禁用；点取消 → 调 `close` → 标签/状态显示未启动说明，Host guard 活动为 0 |
| U04 审批拒绝 | 令确认 Promise 返回 false → 会话进入 `failed`；显示固定失败文案；无会话启动；可移除标签 |
| U05 CMD 输入输出 | 确认允许 → 状态 `running`；聚焦 xterm 输入 `chcp 65001>nul & echo WS-T6-3-CMD-中文-OK` + Enter；`.xterm-rows` 出现 `WS-T6-3-CMD-中文-OK`（中文/Unicode 往返）；标签切回可见 |
| U06 PowerShell 5.1 与中文 | 新建 PS5.1 会话；输入 `[Console]::OutputEncoding=[Text.Encoding]::UTF8; Write-Output 'WS-T6-3-PS-中文-OK'`；输出出现标记；与 CMD 标签互不串流 |
| U07 resize | CDP `Emulation.setDeviceMetricsOverride` 改变视口尺寸；等待 xterm `.xterm-screen` 尺寸更新（fit 生效），无错误提示；单元测试另有 `resize` cols/rows 合法范围与 150ms 去抖断言 |
| U08 Ctrl+C 与中断 | 运行长任务（PS5.1 `Start-Sleep 30` 或 CMD `ping -t`）后向终端发送 `Ctrl+C`（按键事件）→ 回到提示符、可继续输入标记；另测工具栏「中断」按钮；会话仍为 running |
| U09 复制/粘贴与安全 | 注入 `navigator.clipboard.readText/writeText` 监视器：终端输出含 OSC52 序列时监视器调用 0；粘贴/复制仅用户显式手势触发（可测则用剪贴板权限真实粘贴，受限则单元测试 + 监视器记录，不伪造）；页面无 `postMessage` 监听 |
| U10 多会话与关闭 | CMD 与 PS5.1 同时运行；切换标签输出互不串；点「结束会话」→ Host `close` → 显示已结束、输入不再接受；另一会话仍 running；后关闭全部 → Host `/api/terminal/guard` 四计数为 0 |
| U11 无隐藏 IO/日志 | 页面 `console`/日志/错误摘要不含命令、输出、项目路径、令牌；本地无存储写入（`localStorage`/`sessionStorage` 长度 0）；网络请求只含同源 `/api/session-token`、`/api/extensions/terminal/*`、Vite 静态模块与 xterm 资源，无跨源/CDN |

> 说明：U03/U04/U08 的确认端口为测试注入（可控），不宣称人工原生弹窗；U09 若 Chrome 无头权限限制导致真实剪贴板不可用，则保留监视器与纯函数断言并如实记入证据，不伪造通过。

## 6. 退出条件

- 依赖审计文档已记录且锁文件固定；`@xterm/xterm@5.5.0`、`@xterm/addon-fit@0.10.0` 精确版本。
- 红测已保留；纯测试、T6-1/T6-2 回归、真实 Chrome T6-3 用例全绿；`typecheck`/`typecheck:apps`/`build:shell`/`build:terminal`/`test:p0` 通过。
- 终端页源文件无桥/无存储/无危险渲染/无远程资源；令牌只在闭包；多会话隔离、审批等待/拒绝/取消、CMD/PS5.1 中文交互、Ctrl+C/中断、resize、结束释放均按上表通过。
- CSP 若放宽仅限 `style-src` 且有原始证据与同步断言；否则保持冻结值不变。
- 未合并 `main`、未发布、DSH 关闭、终端默认关闭；下一片 T6-4 处理折叠/切页/刷新重新接入、停用守卫与小尺寸/空态/可访问性收口。
