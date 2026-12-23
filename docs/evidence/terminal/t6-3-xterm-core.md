# T6-3 xterm 核心实现与验证证据

日期：2026-12-23
分支：`wip/terminal-t5-03-closure-20261219`
计划提交：`2ad7d686`（`docs/evidence/terminal/t6-3-xterm-core-plan.md`，先于依赖与代码）
依赖审计提交：`82c540d8`（安装前记录）、`118a5383`（固定 `@xterm/xterm@5.5.0`、`@xterm/addon-fit@0.10.0` 与锁文件）
固定实现提交：`fceb8e2969b4d1a86a4f32a46854335e6eafc285`（生产代码 + 测试 + CI）
测试稳定性提交：`f1a503caaa83b5f74af13a38bb6c5555ed5c11e3`（仅浏览器脚本在中断后等待 shell 提示符再输入，避免固定 sleep 竞态；不改生产代码）
状态：**T6-3 纯契约、真实 Chrome 终端交互与回归 PASS；终端仍默认关闭、未合并 `main`、未发布、DSH 关闭。**

## 1. 完成内容

- **依赖准入**：`apps/terminal` 精确固定 `@xterm/xterm@5.5.0`、`@xterm/addon-fit@0.10.0`（MIT，SRI 与 `package-lock.json` 一致，安装前后 `npm audit --omit=dev` 均 0 漏洞）；未引入 WebLinks/Clipboard/Search 附加组件。见 `t6-3-xterm-dependency-audit.md`。
- **真实 API 客户端 `apps/terminal/src/terminal-client.ts`**：同源 `fetch`，令牌只在闭包；仅访问 `/api/session-token` 与 `/api/extensions/terminal/*`（9 个冻结端点）；固定错误码→中文文案；严格解码状态/项目/会话/创建/清理；流式 `attach` 逐块 `TextDecoder` 解析 NDJSON（单帧 512 KiB、解析缓冲 1 MiB、帧形状严格校验、`seq` 乱序/重复丢弃并 `onFault`、坏帧/超限中止流、外部 Abort 静默取消）；无存储/日志/桥/绝对 URL。
- **输入与纯逻辑 `apps/terminal/src/terminal-input.ts`**：UTF-8 码点安全分块（≤4096 B，不切坏代理对）、每会话 64 KiB 待发队列（`accepted:false` 保留重试、超限拒绝并提示、清空不重放）、尺寸夹取（2–500 / 2–200）、阶段标签/交互门禁/关闭按钮文案/固定中文文案表。
- **xterm 控制器 `apps/terminal/src/xterm-controller.ts`**：`Terminal` + `FitAddon`（`scrollback: 500`、`disableStdin`、`allowProposedApi: false`、`cursorBlink: false`）；`ResizeObserver` 150 ms 去抖 + 尺寸变化上报；`Ctrl+Shift+C` 显式复制选中文本（用户手势 → `execCommand('copy')` 的临时只读代理文本域，随后焦点归还终端）；`Ctrl+C`/`Ctrl+V`/`Shift+Insert` 不拦截、按终端原生语义处理；无 WebLinks/OSC52/自动链接/DOM 注入。
- **终端界面（灰白）**：`App.tsx`（bootstrap→status→projects/sessions→自动 attach 已有活会话；不自动新建/不重放写/中断/关闭）、`SessionTabs`（配置·项目·状态文字/圆点、`role=tab`/`aria-selected`、关闭/移除按钮）、`NewSessionPanel`（项目/配置下拉、默认第一项与说明、Escape 关闭、提交中禁用、空态禁用、固定错误文案）、`TerminalViewport`/`SessionTerminal`（每会话独立 xterm 实例，切换隐藏保留滚动缓冲，互不串流；缺口提示与清理未确认诊断）、`StatusBar`（状态/审批提示/背压/缺口/重连/清理未确认）、`styles.css`（88px 高度可滚动、窄宽可横向滚动、焦点环可见）；锚点与固定文案齐全。
- **审批与关闭**：create → `pendingApproval` 显示「等待本机确认」+「请在本机弹出的确认窗口中操作」，按钮变「取消」调 `close`；拒绝 → Host 置 `closed`，显示未启动说明；成功 → attach 状态流转 `starting→running`；工具栏「中断」调独立 `interrupt`；「结束会话」调 `close`，显示已结束且拒绝输入；`unconfirmed` 显示「终端清理未确认，请重启应用」。
- **壳与安全边界**：Shell `TerminalFrame`、`plugins/terminal/client.tsx` 未改，仍只有 iframe、无桥、无令牌；终端页源文件静态保证无 `postMessage`/`message` 监听/`window.parent`/存储/`innerHTML`/`dangerouslySetInnerHTML`/`eval`/`Function`/`WebSocket`/`EventSource`/`console.`/远程 URL/`navigator.clipboard`；仅 `terminal-client.ts` 可 fetch 且仅冻结端点；`xterm` 运行时选项与依赖精确版本/SRI 锁定。
- **CI**：`.github/workflows/terminal-04-ui.yml` 新增 T6-3 纯测试步骤与真实 Chrome 交互步骤（保留 T6-1/T6-2 全部既有步骤与原始证据归档）。

## 2. 对 T6-0 PRE 的已记录偏离（仅两处，均由真实 Chrome 首跑暴露）

### 2.1 CSP `style-src` 最小放宽为 `'self' 'unsafe-inline'`

- 首次真实 Chrome 运行（`style-src 'self'`）时，Chrome 日志报多条 `Applying inline style violates the following Content Security Policy directive 'style-src 'self''`（原始摘录见 `t6-3-xterm-core-verification/t6-3-csp-first-failure-excerpt.txt`），随后 xterm 5.5 `Viewport.syncScrollArea` 读取 renderer dimensions 抛 `TypeError`。
- 原因：xterm.js 5.5 运行时向行/视口/滚动区设置内联 style 属性；终端开发/预览由 Vite 提供样式，dev 模式也会注入 `<style>`。按 `t6-3-xterm-core-plan.md` §2.2 与 `t6-0-implementation-pre.md` §3.1 允许的最小放宽执行：`packages/contracts/terminal-origin.ts` 仅将 `style-src 'self'` 改为 `style-src 'self' 'unsafe-inline'`。
- **未放宽**：`default-src 'none'`、`script-src 'self'`、`connect-src 'self'`、`base-uri 'none'`、`form-action 'none'`、精确 `frame-ancestors`、`img-src 'self' data:`、`font-src 'self'`；仍无 `X-Frame-Options`（终端页）、无 `Access-Control-Allow-Origin`、`Cache-Control: no-store`。精确断言同步更新于 `tests/spikes/terminal/contracts/terminal-origin.test.mjs`、`tests/spikes/terminal/security/t6-1-terminal-surface-browser.mjs`、`tests/dev/v01-launcher.test.mjs`；`t6-1-surface-summary.json` 复跑 4/4 PASS。

### 2.2 终端应用不包 `<StrictMode>`

- 首次真实 Chrome 开发模式中出现未捕获异常 `TypeError: Cannot read properties of undefined (reading 'dimensions')`（xterm 5.5 `Viewport.syncScrollArea` 的 `setTimeout` 在 StrictMode 双挂载/立即 dispose 后触发），并导致一次审批拒绝用例等待标签超时。
- `apps/terminal/src/main.tsx` 改为直接 `createRoot(...).render(<App />)`；生产构建本就不会双调用 effect，现开发与生产均为单挂载行为，同时避免开发态重复请求 token/status/projects/sessions。最终真实 Chrome 运行 `exceptions: []`。

### 2.3 显式复制实现改用 `execCommand('copy')`（不使用 Clipboard API）

- 浏览器实际测试发现：跨 origin iframe 未设置 `allow="clipboard-write"`（PRE 冻结 iframe 不带 `allow`）时，Permissions Policy 阻止 `navigator.clipboard.writeText`（`NotAllowedError` / clipboard policy）。
- 因此控制器仅保留用户显式手势 `Ctrl+Shift+C` → 临时只读代理文本域 + `document.execCommand('copy')`，并归还终端焦点；全应用静态禁止 `navigator.clipboard`、`execCommand('paste')` 或其它命令（仅允许 `execCommand('copy')` 一处）。真实 Chrome 实测复制命令返回 `true`、复制到 922 字符选区文本、未调用 Clipboard API（`t6-3-ui-browser-summary.json` U09）。

### 2.4 其他实现决策（未改变契约）

- `T6-1` 静态/浏览器断言按计划等价更新：`T61-S03` 允许仅 `terminal-client.ts` 同源 fetch 冻结端点并继续禁止桥/存储/危险渲染；`t6-1-terminal-surface-browser.mjs` 将骨架文案断言改为真实终端页 `terminal-root` + 不可用状态（无 `骨架`），其余负对照全部保留。
- 浏览器测试用**可控注入确认端口**（hold/allow/deny）驱动审批，不冒充真实原生对话框；真实弹窗由既有 T5 门禁 4 证据覆盖。T6-2 真实 Windows 进程测试不在本轮重复人工弹窗。
- `T6-3` 浏览器脚本两次连续运行均 11/11 PASS；`f1a503ca` 之后中断用例改为等待 shell 新提示符再输入，避免固定 500 ms 与 PowerShell `Start-Sleep` 中断处理竞态。

## 3. 验证结果（固定实现提交 `fceb8e29`；浏览器稳定性复跑 `f1a503ca`）

| 验证 | 结果 | 原始证据 |
| --- | --- | --- |
| 红测（实现/装依赖前） | **18 项 = 6 过 / 12 失败**（`terminal-client.ts`、`terminal-input.ts` 缺模块；静态 UI 缺文件/锚点；既有 T6-1 断言按计划更新后仍红灯） | `t6-3-xterm-core-verification/red-first.tap` |
| T6-3 新测试（纯） | **14/14 PASS**（client 6、input 4、static 4） | `new-tests.tap` |
| 既有终端回归 | **77/77 PASS**（T6-1 frame/origin/contract/registry + T6-2 wire/console/startup/host-extension + host-extension-lifecycle/approval-gate/runtime-binding） | `existing-regression.tap` |
| 开发配置 + 启动器 | **9/9 PASS**（含 T6-1 `--terminal` 真实启动与更新后的精确安全头/代理 status） | `dev-config-launcher.tap` |
| `typecheck` / `typecheck:apps` / `apps/terminal typecheck` | 全部 exit 0 | `gates.txt` |
| `build:shell` / `build:terminal` | 全部 exit 0（终端产物 537 kB JS / 8.4 kB CSS，仅 500 kB 体积提示，非错误） | `gates.txt` |
| `git diff --check` | exit 0 | `gates.txt` |
| `npm run test:p0` | **3561 项 = 3558 过 / 0 失败 / 2 跳过 / 1 待办**（固定提交单次通过，无需重试） | `p0-excerpts.txt` |
| 真实 Chrome T6-3 交互 | **11/11 PASS**，Chrome `159.0.8154.60`，Windows 11 x64 build 26200，根 `node-pty@1.1.0` + 已构建原生启动器 | `t6-3-ui-browser-summary.json`、`t6-3-browser-stdout.txt` |
| T6-1 安全表面浏览器回归 | **4/4 PASS**（更新精确头后；不可信嵌入拒绝、Shell 读不到 DOM、postMessage 无副作用、禁用兜底均保持） | `t6-1-surface-summary.json`、`t6-1-browser-stdout.txt` |
| CI（推送后） | `TERMINAL-T6 04 UI security surface` **#7（`0e85c387`）completed / success**；T6-3 新步骤 11（纯测试）与 13（真实 Chrome CMD/PS5.1 交互）及既有步骤 1–14/29 全部 `success` | GitHub Actions API `run 51116734620`，`https://github.com/xiaoyu00615/weavespace/actions/runs/51116734620` |

### 3.1 真实 Chrome T6-3 用例摘要（`t6-3-ui-browser-summary.json`）

| 用例 | 结果要点 |
| --- | --- |
| U01 嵌入与空态 | 受信 Shell 夹具嵌入真实终端页；`terminal-root`、`terminal-empty`；终端 DOM 无 host token/项目根/`x-ws-token`；本地存储均 0 |
| U02 新建面板 | 项目仅 `项目甲` 且默认第一项；配置仅 `CMD`、`Windows PowerShell 5.1`；含「默认选中第一项，可更改」；Escape 关闭；无路径/令牌 |
| U03 等待审批与取消 | 标签「等待本机确认」、状态栏「请在本机弹出的确认窗口中操作」、按钮「取消」；取消后 `closed` + 未启动文案；guard 四项为 0 |
| U04 审批拒绝 | Host `closed`（faulted=false），界面显示未启动说明；guard 归零 |
| U05 CMD 输入输出 | 真实 CMD 经 `chcp 65001>nul & echo WS-T6-3-CMD-中文-OK`，输出中文标记；标签「运行中」 |
| U06 PS5.1 与多会话隔离 | `[Console]::OutputEncoding=[Text.Encoding]::UTF8; Write-Output 'WS-T6-3-PS-中文-OK'` 输出；CMD/PS 两窗格互不含对方标记；切换回 CMD 滚动输出仍在 |
| U07 resize | 视口 1280×800 → 980×620：xterm 屏幕 1244×680 → 943×510、rows≈30；会话仍运行 |
| U08 Ctrl+C 与中断 | 真 Ctrl+C 与工具栏「中断」均让 `Start-Sleep 20` 中断并返回新提示符，随后命令成功；会话保持 `running` |
| U09 渲染/剪贴板安全 | OSC 52 载荷输出后 Clipboard API 写/读计数 0；`<img onerror>` 仅文本不执行；`Ctrl+Shift+C` 调用 `execCommand('copy')` 成功（922 字符选区）；显式 `ClipboardEvent('paste')` 文本进入会话输入；存储 0 |
| U10 多会话关闭 | 关闭 CMD 后输入被忽略、PS 仍运行并可交互；全部关闭后 Host guard 四项为 0；可移除标签回空态 |
| U11 无隐藏 IO | 网络请求仅 Shell/终端两个回环 origin；浏览器 console/log/exception 无 token/项目根/测试标记；`exceptions: []`；无 localStorage/sessionStorage |

### 3.2 已知限制（如实记录，不伪造）

- **OS 剪贴板往返**：无头 Chromium 跨 origin iframe 在未给 `allow="clipboard-write"` 时阻止 Clipboard API（设计保持 iframe 无 `allow`）；T6-3 用真实鼠标选区 + `Ctrl+Shift+C` 验证 `execCommand('copy')` 成功，用真实 `ClipboardEvent('paste')` 分发验证 xterm 粘贴路径，并确认自动 Clipboard API/OSC52 调用为 0。真实系统剪贴板读回不在无头自动化内宣称；已记入 `limitations`。
- **人工原生审批弹窗**：浏览器脚本使用注入确认端口（可控 hold/allow/deny），不宣称真实人工弹窗；原生弹窗由 T5 门禁 4 覆盖。
- **开发依赖提示**：Vite dev 控制台出现 React DevTools 提示与 shell fixture 的 favicon 404（非安全/功能错误；生产构建无内联脚本，T6-1 头断言覆盖 dev/preview）。
- **未在 T6-3 范围**：折叠/刷新后重新接入与缺口实测、停用守卫、空态/小尺寸/可访问性完整矩阵、T13 完整 XSS/OSC52/超长输出负对照与日志脱敏扫描由 T6-4/T6-5 完成；生产路由仍默认关闭。

## 4. 安全边界核对

- 终端页仍为独立 loopback origin（默认 5196），Shell 仍仅 iframe；`TerminalFrame`/`client.tsx` 本切片未改，无 postMessage 桥、无令牌/能力传递。
- 终端页静态扫描（`T63-S01`、`T61-S03`）与真实 Chrome（U11）均确认：无桥/无存储/无 `innerHTML`/无 `eval`/无远程 URL/无 `navigator.clipboard`；仅 `terminal-client.ts` fetch 冻结端点；令牌只在客户端闭包，DOM/console/log/storage 无令牌。
- 所有操作只走 T6-2 Host 冻结端点（Origin/`Sec-Fetch-Site`/令牌/项目授权/Host 审批）；界面不自行批准；失败只显示固定中文文案/错误码对应文案，不显示原始异常或路径。
- 无自动新建/无输入重放：挂载只 attach 既有活跃会话；阶段非 `running` 清空待发队列；关闭/失败后拒绝输入；发送 `accepted:false` 不假装成功。
- 不接 AI/DSH；不落盘命令/输出；未合并 `main`、未发布、DSH 关闭。

## 5. 首败与修正记录

1. 红测按计划先保存（18 项 6 过/12 失败），无跳过/放宽安全断言；实现后纯测试 14/14 通过。
2. 首轮纯测试运行暴露两处**测试自身的预期错误**：`splitInputChunks('中文abc', 4)` 正确输出 `['中','文a','bc']`（按 UTF-8 字节边界累计），以及 64 KiB 队列 `peek()` 返回首个分块而非整段；修正测试预期后通过，代码字节/队列逻辑未放宽。
3. 首次真实 Chrome：CSP `style-src 'self'` 阻断 xterm 内联样式并导致 `Viewport.syncScrollArea` TypeError；按 §2.1 最小放宽并同步三个精确头断言。原始摘录见 `t6-3-csp-first-failure-excerpt.txt`。
4. StrictMode 开发双挂载使 xterm 在 `open`/`dispose` 同 tick 后异步 `syncScrollArea` 抛错；移除终端应用 StrictMode 包装（§2.2），最终真实 Chrome `exceptions: []`。
5. 初版显式粘贴使用 OS 剪贴板在无头 Chrome 被 Permissions Policy 阻断；改为真实选区 + `execCommand('copy')` 与 `ClipboardEvent` 分发验证，并把限制写入 summary，不伪造通过（§2.3/§3.2）。
6. 一次工具栏中断用例等待固定 500 ms 后输入命令超时（中断请求已发出，PowerShell 返回提示符与后续输入存在竞态）；测试改为等待 shell 新提示符后再输入，连续两次浏览器运行 11/11 通过（`f1a503ca`，仅测试脚本）。
7. `p0` 在固定实现提交上单次整跑通过（3561 项，3558 过/0 失败/2 跳过/1 待办），本轮无首败。

## 6. 下一步

1. CI 已在 `0e85c387` 通过（run `51116734620`，#7 success，T6-3 两个新步骤均 success），结论已补记于上表；不合并 `main`。
2. 进入 **T6-4 生命周期与恢复**：Dock 折叠/切页/刷新重新接入与缺口提示、停用守卫（`/api/terminal/guard` + Shell `setEnabled` 拒绝）、项目撤销/主机关闭/清理未确认、空态/错误/小尺寸 88px/可访问性完整矩阵；先写计划文档并提交 git。
3. 之后 T6-5 安全与收尾（T13 完整负对照、日志/存储扫描、全套回归、T6 汇总）→ T7(05) → T8(06) → T9(FINAL 审计/合入/验收)。

## 7. 工程交接注记（后续维护/接手用）

### 7.1 代码落点（已实现）

| 模块 | 文件/导出 | 职责与关键行为 |
| --- | --- | --- |
| 同源 API 客户端 | `apps/terminal/src/terminal-client.ts`：`createTerminalClient`、`TerminalClientFailure`、`decodeAttachEvent`、`TERMINAL_CLIENT_LIMITS` | token 仅存闭包（`bootstrap()` 调 `GET /api/session-token`）；请求统一 `credentials:'omit'`、`cache:'no-store'`、`redirect:'error'`；响应 `exactData` 精确解码；非 200 读 `errorCode` 并映射固定文案，404 兜底 `ERR_TERMINAL_DISABLED`；`attach` 逐行解码，单帧 ≤512 KiB、累积缓冲 ≤1 MiB、`output.seq` 必须 `lastSeq+1`（否则 `onFault`），`closed` 后正常结束 |
| 输入队列与文案 | `apps/terminal/src/terminal-input.ts`：`splitInputChunks`、`TerminalInputQueue`、`normalizeTerminalSize`、`canWritePhase`/`canInterruptPhase`/`canRequestClose`/`closeButtonLabel`、`TERMINAL_COPY` | 4096 字节分块不拆代理对；队列上限 64 KiB，`ack()` 才出队；尺寸夹到 2–500 × 2–200；所有文案固定中文常量，UI 不拼接原始异常 |
| xterm 控制器 | `apps/terminal/src/xterm-controller.ts`：`createXtermController` | xterm 5.5.0 + FitAddon 0.10.0；`allowProposedApi:false`、`scrollback:500`、`cursorBlink:false`、`convertEol:false`、`disableStdin:true`、字号 13、行高 1.15；`ResizeObserver` 去抖 150 ms 后 `fit` 并回调；仅 `interactive` 时转发 `onData`；`Ctrl+Shift+C` 在选中文本时用隐藏只读 textarea + `document.execCommand('copy')`；不加载 WebLinks/Clipboard/Search |
| 页面与组件 | `apps/terminal/src/App.tsx`、`components/TerminalViewport.tsx`、`SessionTabs.tsx`、`NewSessionPanel.tsx`、`StatusBar.tsx`、`styles.css` | `App`：`bootstrap→status→projects/sessions`，`pendingApproval` 提示/取消，错误码与空态/不可用屏；`SessionTerminal`：`attach` 首帧 `reset` 后写 `buffer/output`、输入泵串行写并在 `accepted:false` 时 60 ms 重试、断线 800 ms 重连、`closed` 后刷新一次；新建面板默认项目/配置、`Escape` 取消 |
| 入口与构建 | `apps/terminal/index.html`、`src/main.tsx` | 无内联脚本/事件/远程资源；**不包 `<StrictMode>`**；Vite 8 默认 TSX 变换（不装 `@vitejs/plugin-react`，`hmr:false`） |

### 7.2 关键不变量

- `attach` 帧到达顺序固定 `attached → buffer → output/state* → closed`；`buffer` 是快照，前端收到 `attached` 先 `controller.reset()`，避免重挂后旧行残留导致重复追加。
- `write`/`resize`/`interrupt` 必须带当前 `generation`；阶段不是 `running` 时按钮禁用且客户端队列清空；`accepted:false` 只表示背压，不显示成功也不丢弃待发文本。
- 终端页与 Shell 壳禁止：`localStorage`/`sessionStorage`/`postMessage`/`innerHTML`/`dangerouslySetInnerHTML`/`console.*`/`WebSocket`/`EventSource`/`XMLHttpRequest`/`sendBeacon`/`window.open`/绝对 URL；`fetch` 只允许出现在 `terminal-client.ts`。
- 绝对不启用 WebLinksAddon（自动链接可造成外链/恶意链接）、不接 OSC52 剪贴板、不引入 `@xterm/addon-search` 等额外插件。
- 真实 Chrome 交互测试要求先聚焦终端（`focusActiveTerminal()`）再发按键；Ctrl+C 与工具栏中断后要等 shell 提示符恢复再输入，避免测试时序误判。

### 7.3 复现与验证

```bash
# 客户端 / 输入队列 / 静态 UI 断言
node --experimental-strip-types --test --test-timeout=30000 \
  tests/spikes/terminal/ui/terminal-client.test.mjs \
  tests/spikes/terminal/ui/terminal-input.test.mjs \
  tests/spikes/terminal/ui/t6-3-terminal-ui-static.test.mjs
```

真实 Chrome（真实 CMD 与 PowerShell 5.1，11 项）：

```powershell
$env:SPIKE_CHROME = 'C:\Program Files\Google\Chrome\Application\chrome.exe'
$env:SPIKE_EVIDENCE = 'D:\Workspace\projects\weavespace\docs\evidence\terminal\<切片>-verification'
node --experimental-strip-types tests/spikes/terminal/ui/t6-3-terminal-ui-browser.mjs
```

- 审批在浏览器脚本中使用**注入确认端口**（可控允许/拒绝），不冒充人工弹窗；真实弹窗证据归 T5 门禁 4 与 `terminal-local-approval-process.test.mjs`。
- 滑块/视口变化需等待去抖（150 ms）后再断言 `cols/rows`；xterm 内部两个 `<style>` 由 xterm 自己创建，T13 负对照已将其与注入样式区分。

### 7.4 交接注意

- **CSP `style-src` 已是 `'self' 'unsafe-inline'`**（PRE §3.1 允许的唯一放宽）；不要因此放宽 `script-src`/`connect-src`。
- **不要给 `apps/terminal` 重新包 StrictMode**：xterm 在双挂载 dispose 后会异步回调抛错；生产单挂载不受影响。
- **不要把手势复制改成 `navigator.clipboard.writeText`**：跨源 iframe 没有 `allow="clipboard-write"`，控件策略会拒绝；当前 `execCommand('copy')` 已被真实 Chrome 验证。
- 修改 `TerminalViewport` 的重连/缓冲逻辑时，保持“不自动新建、不重放输入/中断/关闭、不重复追加输出”；重连与缺口相关断言在 T6-4/T6-5 真实 Chrome 中延续验证。
