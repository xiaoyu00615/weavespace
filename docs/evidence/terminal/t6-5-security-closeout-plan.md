# T6-5 安全收尾与 T6 汇总实施计划

日期：2026-12-23
分支：`wip/terminal-t5-03-closure-20261219`
基线提交：`12f6f8c2280b2ee242c1e230704a40a79b36290f`（T6-4 证据与 CI 结果已提交，工作区干净）
依据：`docs/evidence/terminal/t6-04-ui-design.md` §9（验收标准）、`t6-0-implementation-pre.md` §10（T6-5 退出条件）、`t5-03-gate5-surface-a-threat-model.md`（T13 要求）、`t6-3-xterm-core.md`、`t6-4-lifecycle-recovery.md`
状态：**先写计划并提交 git，再写测试/证据；本切片不改 `main`、不发布、DSH 保持关闭，终端仍默认关闭。**

## 1. 目标

把 T6 从「功能已实现」收口为**可验收、可审计、可交付**的完整切片：

1. **T13 完整负对照**：在真实 Chrome + 真实 Windows Host + 真实 xterm 渲染页上，系统验证 `<script>`/`<img onerror>`/`<svg onload>`/HTML/CSS 注入只作文本显示；OSC 52 不自动读写剪贴板；OSC 8/超链接不自动打开；超长行/超长输出不破坏布局、不无界留在页面、重新接入仍受 Host 64 KiB 缓冲与缺口约束。
2. **日志与存储脱敏扫描**：静态扫描终端全部生产源（终端页、Shell 壳、Host 适配/控制器、原生源码）与动态验证——无 `console.*`/调试输出/敏感日志、无 web storage/IndexedDB/cookie、无桥/远程资源/危险 DOM API；真实运行期采集浏览器 console/log/exception、网络请求、Host 进程 stdout/stderr，均不含令牌、项目根、命令或输出标记。
3. **全套回归**：在固定提交上跑完 T6-5 新测试、T6-1/T6-3/T6-4 真实 Chrome 全套、既有终端纯测试与 165 Shell 生命周期回归、开发配置/启动器、全量 `test:p0`、typecheck/build/空白检查。
4. **T6 汇总与门禁评审材料**：按设计 §9 逐项给出「验收项 → 实现位置 → 验证证据 → 结论」，列全 T6-0..T6-5 固定提交、依赖审计、安全边界、已知限制与未做事项，供用户/审计者决定是否进入 T7。

## 2. 现状与缺口（基于 `12f6f8c2`）

已具备：

- T6-1：独立 loopback 终端 origin、精确 CSP/`frame-ancestors`/COOP/CORP/nosniff/`no-referrer`/`no-store`、Shell `X-Frame-Options: DENY`、Shell 仅 iframe、真实 Chrome 4 项负对照。
- T6-2：Host 9 个冻结端点、逐请求 Origin/`Sec-Fetch-Site`/令牌/项目授权校验、审批门禁与会话控制器、`/api/terminal/guard`、默认关闭。
- T6-3：xterm 5.5.0 + fit 0.10.0（锁定/审计）、真实客户端/输入队列/控制器/多会话/CMD+PS5.1 I/O/resize/Ctrl+C/中断/关闭、部分 T13 负对照（OSC52、`<img onerror>`、剪贴板 API 计数、显式复制/粘贴路径、网络/存储基线）。
- T6-4：重挂/刷新重新接入与缺口、停用守卫、项目撤销/会话丢失/主机关闭/清理未确认、88px 布局与可访问性、真实 Chrome 8 项。

缺口：

| 缺口 | 现状 | 风险/表现 |
| --- | --- | --- |
| T13 注入面不完整 | 真实浏览器只覆盖 `<img onerror>` 一条；无 `<script>`、`<svg onload>`、HTML/CSS 标签注入、表格/属性等负对照 | 无法证明输出始终不被当 HTML 执行 |
| 自动外联/链接未覆盖 | 无 OSC 8 超链接、DDE/OSC 52 查询、`window.open`/导航监视 | 恶意输出可能自动打开链接或触发外部请求而未被发现 |
| 超长行/超长输出未实测 | 无长行换行、横向溢出、滚动与重挂后 64 KiB 缓冲上限的真实浏览器/API 证据 | 无法证明 T13「内存/缓冲有界」与布局不崩 |
| 无专门日志/存储扫描 | 仅零散静态断言（终端页禁止部分 API）；未扫描 Host/原生/Shell 壳；未采集 Host 进程输出 | 后续改动可能误加日志/存储而绕过旧断言 |
| 无 T6 汇总 | 各切片分散在 `t6-1..t6-4`，未逐条映射设计 §9 验收项 | 无法做 T6 门禁评审与后续 T7 交接 |

## 3. 冻结实现决策

### 3.1 不预设生产代码改动

本切片首先视为**审计与负对照补证**：预计不改终端/Shell/Host 生产行为；若新负对照暴露真实缺陷，必须先保留失败日志，再做最小修复并同步精确断言。不得通过放宽安全断言、跳过测试或降低限额来变绿；任何偏离记入证据文档「相对计划说明」。

### 3.2 新增静态/日志/存储扫描测试

文件：`tests/spikes/terminal/security/t6-5-log-storage-scan.test.mjs`

扫描范围（生产源）：

- `apps/terminal/src/**/*.{ts,tsx,css}`、`apps/terminal/index.html`、`apps/terminal/vite.config.ts`；
- `plugins/terminal/client.tsx`、`plugins/terminal/ui/**`、`plugins/terminal/host/*.ts`（含 `terminal-*.ts`，含原生启动器 TS/JS 入口，不含 `native/windows/build` 生成物与 `node_modules`）；
- `plugins/terminal/native/windows/terminal_launcher.cc`；
- `packages/contracts/terminal.ts`、`packages/contracts/terminal-origin.ts`；
- `apps/server/src/terminal-startup.ts`、`apps/server/src/startup-args.ts` 的终端逻辑；
- `apps/server/src/main.ts` / `local-host-extensions.ts` 中终端/扩展相关固定日志行。

断言：

1. **无日志输出**：终端页/Shell 壳/Host 终端模块/原生源码无 `console.*`、`process.stdout.write`、`process.stderr.write`、`printf`/`std::cout`/`OutputDebugString` 等；`apps/server/src/main.ts` 仅允许既有固定字面量 `[terminal] startup configuration unavailable; terminal remains disabled\n` 与 `[extension] optional local extension unavailable\n`，不得拼接错误对象/请求体/项目路径/令牌。
2. **无存储/持久化**：终端页源无 `localStorage`/`sessionStorage`/`indexedDB`/`document.cookie`/`caches`/`window.name`；Shell 壳无终端数据存储；Host 终端模块无文件/存储写入 API（不落盘输出/命令/cwd/令牌）。
3. **无桥/危险渲染/远程资源**：全范围无 `postMessage`、`message` 监听、`window.parent`/`opener` 通信、`innerHTML`/`outerHTML`/`insertAdjacentHTML`/`document.write`/`eval`/`new Function`/字符串定时器/`WebSocket`/`EventSource`/`XMLHttpRequest`/`sendBeacon`/`importScripts`；无 `https?://` 远程地址（固定回环校验与文案除外）；无 `window.open`/`location` 赋值/自动导航；仅允许 `xterm-controller.ts` 的 `document.execCommand('copy')`；无 `navigator.clipboard`/ClipboardAddon/WebLinksAddon/搜索插件。
4. **凭据边界**：令牌/能力只出现在 `terminal-client.ts` 闭包与 Host 校验代码；Shell 壳与终端 UI 组件不得出现 `x-ws-token`/`session-token` 拼接；生产终端代码不得将 `token`/`rootToken`/`canonicalRoot` 写入日志、存储、URL 或响应错误文案（保留既有精确 host-extension 测试）。
5. **依赖仍精确固定**：`package.json`/lockfile 与审计记录一致；无新增 WebLinks/Clipboard/xterm 附加包。

### 3.3 新增 T13 真实 Chrome 负对照

文件：`tests/spikes/terminal/security/t6-5-t13-render-browser.mjs`

复用 T6-4 的真实 Windows 夹具路径：真实 `createShellServer` + 生产 `createWindowsPtyAdapter` + 真实 Windows PowerShell 5.1 会话 + 真实 Shell 示例控制器/iframe；审批仍用可控注入确认端口（不冒充原生人工弹窗）；复用 `apps/shell/test-fixtures/t6-4-lifecycle.{html,tsx}` 的启用/挂载/TerminalFrame 路径。若夹具语义需要，允许为 T6-5 新增最小测试夹具或调整测试辅助，但不得改变生产壳。

新增 5 个用例（名称冻结）：

- **S01-html-script-injection**：通过 PowerShel 5.1 输出多组 Base64 解码后的载荷：`<script>window.__wsScript=1</script>`、`<img src=x onerror="window.__wsImg=1">`、`<svg onload="window.__wsSvg=1">`、`<iframe src="https://example.invalid/t65"></iframe>`、`<style>body{display:none}</style>`、`<a id="ws-xss-link" href="https://example.invalid/t65-link">WS-T65-LINK</a>`。断言：所有标记以字面文本出现在 xterm 行中；`window.__wsScript/__wsImg/__wsSvg` 均未定义/为 0；终端视口内无由输出产生的 `script/img/svg/iframe/style/a[href]` 元素；无 `example.invalid` 请求；页面样式未被注入（终端仍可见、`body` 未隐藏）；无异常。
- **S02-osc52-osc8-no-auto-io**：安装剪贴板、`window.open`、点击/导航与 `document.execCommand` spy；输出 OSC 52 写入/查询（`ESC]52;c;...BEL`、`ESC]52;c;?BEL`）、OSC 8 超链接（`ESC]8;;https://example.invalid/t65-osc8ESC\WS-T65-OSC8ESC]8;;ESC\`）、BEL/CSI 清屏类序列与尾部标记。断言：剪贴板 API 读写计数 0；`window.open` 0；无 OSC8 生成的可点击 `a[href]`；即使点击输出区域也不发生导航/新窗口/外联请求；`location.href` 不变；终端仍显示标记并可继续交互。
- **S03-long-line-layout**：输出单行约 20,000 字符（头尾唯一标记，中间填充 `L`）；断言：不产生页面级横向溢出（`document.documentElement.scrollWidth <= innerWidth + 1`）、终端视口/行宽保持在面板内、尾部标记最终在行缓冲中可见（可滚动）、无异常/无存储增长；xterm DOM 行数受视口约束（不随输出增长）。
- **S04-bounded-output-reattach**：输出超过 64 KiB（约 200 KiB，多行 + 尾部唯一标记），断言：
  1. 实时输出后会话仍 `running`，页面布局/交互正常，xterm DOM 行数有限；
  2. 直接以 Host 令牌调用一次 `POST /api/extensions/terminal/attach` 并读取首帧：`attached.gap === true`、`buffer.text` UTF-8 字节数 ≤ 65,536、无单帧超过 131,072 字节；尾部标记仅出现在有界缓冲/尾部，不能得到完整 200 KiB；读取后 Abort 流（不杀会话）；
  3. 重载/重挂终端页后缺口提示出现，尾部标记只出现一次，标签仍只有 1 个、不自动新建。
- **S05-no-hidden-io-log-storage**：
  1. 全程网络请求 origin 仅 Shell 与终端两个回环 origin；无 `example.invalid`、无第三个 origin、无 `data:`/`blob:` 外联；
  2. 终端页 `localStorage.length === 0`、`sessionStorage.length === 0`、索引库/缓存为空、`document.cookie === ''`、`window.name === ''`；Shell 存储只有插件偏好 key，且无令牌/项目根/测试标记；标签/标题/URL 无令牌或路径；
  3. 浏览器 console/log/未捕获异常中无 `x-ws-token`、Host 令牌值、项目根绝对路径、命令文本与 `WS-T65-*` 输出标记；`exceptions: []`；
  4. 运行期间临时包裹 `process.stdout.write`/`process.stderr.write` 采集 Host（同进程）输出，排除测试自身 `T6-5` PASS 行后，无令牌、项目根、命令、输出标记或原始异常；
  5. Host `sessions`/`status`/`guard` 响应体不含令牌、项目根、命令或输出文本。

用例失败时在 summary 写入诊断尾部（仅测试标记上下文，不含真实敏感内容），并照常退出非 0；证据写入 `SPIKE_EVIDENCE` 目录：`t6-5-t13-summary.json`、`t6-5-browser-stdout.txt`。

### 3.4 文档与 CI

- `docs/evidence/terminal/t6-5-security-closeout.md`：记录范围、固定提交、测试结果（含首跑真实结果）、T13 用例摘要、日志/存储扫描规则与结果、真实 Chrome 全套回归、全量 P0、门禁与 CI 运行号、首败/修正、已知限制。
- `docs/evidence/terminal/t6-closeout-summary.md`：T6 总汇总与门禁评审材料：
  - T6-0..T6-5 提交链、各切片一句话结论；
  - 设计 §9.1 功能验收 8 项、§9.2 安全验收 5 项、§9.3 质量验收逐项映射到实现文件与具体证据；
  - 已接受的残余风险 R1–R5、V0.1 不做项（跨 Host 重启恢复、PS7 承诺、分屏/搜索等）；
  - 终端默认关闭、未合并 `main`、未发布、DSH 关闭的边界声明；
  - 门禁评审结论建议（待用户批准后进入 T7）。
- `.github/workflows/terminal-04-ui.yml`：新增 T6-5 静态日志/存储扫描与 T6-5 真实 Chrome T13 步骤，保留全部既有步骤与证据归档；推送固定提交后等待并记录 CI 运行号/步骤结论。

### 3.5 验证与证据顺序

1. 本计划提交 git（先于任何测试/代码）。
2. 新增测试，先在现有生产代码上运行并保存原始结果（`first-run.tap` / `first-run` 日志）。若失败即首败，保留并最小修复；若首跑即通过，如实记录「审计型负对照首跑通过，无产品改动」，不伪造红灯。
3. 固定实现/测试提交（如无生产代码改动则为测试+文档提交）；在该提交上重跑：
   - T6-5 静态扫描 + T13 真实 Chrome；
   - T6-1（4 项）、T6-3（11 项）、T6-4（8 项）真实 Chrome 回归；
   - 既有终端纯测试全部文件；
   - `npm run test:dev-launcher`；
   - `npm run typecheck`、`npm run typecheck:apps`、`npm --prefix apps/terminal run typecheck`、`npm run build:shell`、`npm run build:terminal`、`git diff --check`；
   - `npm run test:p0`（T6 基线 3561 项）；
   - 条件允许时补跑 165 生命周期回归（若环境缺 `GITHUB_SHA`/`RUNNER_TEMP`，沿用 T6-4 的环境变量方法，不修改测试放水）。
4. 提交证据文档与原始日志（清理 `chrome-profile-*` 临时目录），推送；等 CI 成功后补记运行号并再次推送。

## 4. 文件改动清单

| 区域 | 文件 |
| --- | --- |
| 新测试 | `tests/spikes/terminal/security/t6-5-log-storage-scan.test.mjs`、`tests/spikes/terminal/security/t6-5-t13-render-browser.mjs` |
| 可选测试夹具 | 优先复用 `apps/shell/test-fixtures/t6-4-lifecycle.{html,tsx}`；仅当无法驱动时新增 `t6-5-*` 测试夹具，不改生产 |
| CI | `.github/workflows/terminal-04-ui.yml` |
| 文档 | `docs/evidence/terminal/t6-5-security-closeout.md`、`docs/evidence/terminal/t6-closeout-summary.md` |
| 证据 | `docs/evidence/terminal/t6-5-security-closeout-verification/`（首跑日志、固定提交测试/回归/门禁/P0 摘要、Chrome summary 与 stdout、CI 记录） |
| 生产代码 | 原则上不改；若 T13/扫描发现真实缺陷，先记录失败再最小修复并更新证据说明 |

## 5. 非目标与边界

- 不改 Host 冻结 wire/错误码/限额、不改 `BottomDock` 业务分支、不改 AI/项目/权限契约、不接 AI/DSH。
- 不宣称敌对父页面隔离（方案 A R1 已接受）；不宣称 OS 级剪贴板往返（无头跨源 iframe 限制沿用 T6-3 记录）；T6-5 审批仍用注入确认端口，原生人工弹窗由 T5 门禁 4 覆盖；项目撤销沿用测试允许的内存存储（持久化撤销由 project-runtime 套件覆盖）。
- 不新增依赖、不改 CSP（`style-src 'self' 'unsafe-inline'` 为 T6-3 已记录最小放宽，不改 `script-src`/`connect-src`/`frame-ancestors`）。
- 不合并 `main`、不发布、不默认启用终端；T7（05 项目绑定与设置）留给下一阶段。

## 6. 退出条件

- 计划提交在先；T6-5 静态日志/存储扫描全绿；T13 真实 Chrome 5 项全绿；T6-1/T6-3/T6-4 Chrome 回归全绿；既有终端纯测试与启动器测试全绿；typecheck/build/P0 全绿；CI 终端工作流 success 并记录。
- `t6-5-security-closeout.md` 与 `t6-closeout-summary.md` 完成，设计 §9 验收项逐条有证据或明确「不在范围/已知限制」；所有证据固定 SHA、原始日志保留；工作区干净、分支已推送、`main` 未动。
