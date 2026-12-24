# T6-1 实施计划：安全表面与外壳（先写文档，后写代码）

日期：2026-12-22
分支：`wip/terminal-t5-03-closure-20261219`（基线 `bb7e87c6`，T6-0 PRE 已冻结）
文档性质：**T6-1 实施计划（PLAN_ONLY）**。按用户 2026-12-22 23:41 的长期要求：**动手之前先列计划写文档，文档先提交到 git，再写代码；以后任何内容都先写文档。**
状态：**计划已写并提交；本文件提交前/时不写任何生产代码。** 确认后进入 T6-1 编码（先红后绿）。

依据：`t6-04-ui-design.md`（已确认）、`t6-0-implementation-pre.md`（冻结契约）、`t5-03-gate5-surface-a-threat-model.md` §6、现有 `apps/shell` / `plugins/terminal` / `tools/dev` 代码。

## 1. T6-1 目标与不做什么

### 1.1 目标（切片退出条件）

1. 新建独立终端渲染应用骨架 `apps/terminal`（默认端口 `5196`，独立回环 origin），**只加载静态占位页面**，响应头逐字符符合 PRE §3.1。
2. Shell 的终端插件贡献改为渲染最小 `TerminalFrame`：读取受信启动配置中的终端 origin，校验为精确回环且不等于 Shell 自身 origin，合法才渲染唯一 iframe；非法/缺失渲染确定性兜底文案；Shell 侧零令牌、零 `postMessage`、零终端网络调用。
3. Shell 响应加最小安全头（`X-Frame-Options: DENY` + CSP `frame-ancestors 'none'; frame-src <精确终端 origin 或 'none'>`），不破坏现有 Shell 与浏览器测试。
4. 开发启动器支持 `--terminal` / `--terminal-port`，`all`/`preview` 模式启动并探测终端 Vite/preview 服务器，传递受信环境变量；不带开关时行为与现在完全一致。
5. 更新受影响的既有测试，新增纯契约/静态/真实 Chrome 负对照测试；CI 可跑。
6. 写入 T6-1 证据文档（固定提交、TAP、Chrome 原始输出、首败记录）。

### 1.2 明确不做（留给后续切片）

- **不写**任何终端 Host API（`/api/extensions/terminal/*`、`/api/terminal/guard`）、不注册 Host 终端扩展、不改 `apps/server/src/main.ts` / `startup-args.ts` / `server.ts` / `local-host-extensions.ts`（Host 侧全部留给 T6-2）。
- 启动器 T6-1 **不向 Host** 传 `--terminal*`（Host 尚不认识），只把 `WS_TERMINAL_ORIGIN` / `WS_SHELL_ORIGIN` 传给 Shell 与终端 Vite。
- **不引入 xterm**、不建会话/输入输出/审批 UI、不写 `fetch`（终端页 T6-1 不发任何 API 请求）。
- 不改 `BottomDock`、`bottom-panels.ts`、插件运行时、偏好存储语义。
- 不合并 `main`、不发布、DSH 关闭、终端默认关闭。

## 2. 文件与改动计划

### 2.1 新增纯契约：`packages/contracts/terminal-origin.ts`

统一供 Shell 浏览器、两端 Vite 配置（Node）与测试使用的**纯函数**（不碰 DOM/Node API/环境变量），避免三处校验逻辑漂移：

- `parseLoopbackOrigin(raw: unknown): { readonly origin: string; readonly port: number } | null`
  - 仅接受精确 `http://127.0.0.1:<port>`（小写字面量、显式端口、1024–65535、无尾斜杠、无路径/查询/片段/用户信息、无空白）。
  - 拒绝 `localhost`、`[::1]`、`https:`、任何其他主机、`0.0.0.0`、带端口前导零（如 `05196`）等。
- `resolveTerminalOrigin(raw: unknown, currentShellOrigin: unknown): string | null`
  - 先 `parseLoopbackOrigin`；再要求与合法 Shell origin 不同（两者都解析成功且端口相同即拒绝）；返回精确 origin。
- `terminalSecurityHeaders(shellOrigin: unknown): Readonly<Record<string, string>>`
  - 校验 Shell origin 合法，否则抛 `Error('Invalid shell origin')`（fail-closed）；
  - 返回 PRE §3.1 冻结头，CSP 逐字符为：
    `default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors <shellOrigin>`
  - 另带 `Cross-Origin-Opener-Policy: same-origin`、`Cross-Origin-Resource-Policy: same-origin`、`X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer`、`Cache-Control: no-store`；**不含** `X-Frame-Options`、`Access-Control-Allow-Origin`。
- `shellSecurityHeaders(terminalOrigin?: unknown): Readonly<Record<string, string>>`
  - `terminalOrigin` 为空/`undefined` → `frame-src 'none'`；给出值必须通过 `parseLoopbackOrigin`，否则抛错；
  - 返回 `X-Frame-Options: DENY` 与 CSP `frame-ancestors 'none'; frame-src <origin|'none'>`（T6-1 只加这两项，不动 Shell 其余 CSP/脚本策略；现有页面资源不受影响）。

### 2.2 新增独立终端应用骨架：`apps/terminal/`

| 文件 | 内容 |
| --- | --- |
| `apps/terminal/package.json` | `private`、`type:module`；deps：`react@19.3.1`、`react-dom@19.3.1`；devDeps：`vite@8.3.8`、`typescript@7.0.2`、`@types/react@19.3.0`、`@types/react-dom@19.3.0`；scripts `dev`/`build`/`preview`/`typecheck`。**T6-1 不引入 xterm**（xterm 在 T6-3 审计后加入） |
| `apps/terminal/package-lock.json` | 锁定安装生成并提交（精确版本，无 `^`/`~`；与 Shell 同版本 React/Vite/TS） |
| `apps/terminal/tsconfig.json` | 同 Shell 严格口径（`strict`、`verbatimModuleSyntax`、`noUnused*`、`types:[]`，`jsx: react-jsx`，`paths` 指向本应用 `node_modules` types） |
| `apps/terminal/vite.config.ts` | `defineConfig(({command,isPreview}) => ...)`：仅在 `command==='serve'`（dev/preview）读取并校验 `WS_SHELL_ORIGIN`（缺失/非法直接抛错 → 服务器起不来）；`port = WS_TERMINAL_PORT ?? 5196`（整数校验 1024–65535 且不等于 Shell 端口）；`strictPort:true`、`host:'127.0.0.1'`；`preview.host/port/strictPort` 同值；`server.proxy['/api'] = WS_API_TARGET ?? 'http://127.0.0.1:5177'`（`changeOrigin:false`；preview 同样 `preview.proxy`）；`server.hmr:false`；**不用** `@vitejs/plugin-react`（dev 无内联 preamble），显式 `esbuild:{jsx:'automatic'}`；`server.headers` 与 `preview.headers` 均设为 `terminalSecurityHeaders(WS_SHELL_ORIGIN)`；`server.fs.strict:true`、`allow:[repoRoot]`（仅用于后续 T6-2/T6-3 引用纯契约，不引入 Shell 源码） |
| `apps/terminal/index.html` | `lang="zh-CN"`、UTF-8、无内联脚本/内联事件/外部 CDN；`<div id="root"></div><script type="module" src="/src/main.tsx"></script>` |
| `apps/terminal/src/main.tsx` | React `createRoot` 挂载 `App` |
| `apps/terminal/src/App.tsx` | **仅静态骨架**：`data-testid="terminal-root"`，页面文字「终端界面（骨架）」+ 一行「T6-1 安全表面骨架，尚未接入会话」；**无 fetch、无 EventSource、无 WebSocket、无 postMessage/message 监听、无 storage、无 innerHTML/dangerouslySetInnerHTML** |
| `apps/terminal/src/styles.css` | 灰白基础（白底、浅灰边框、深灰文字、等宽字体回退），仅本应用 |

### 2.3 Shell 侧

| 文件 | 改动 |
| --- | --- |
| `plugins/terminal/ui/terminal-frame.tsx`（新） | 纯展示组件：读取终端 origin（先 `document.querySelector('meta[name="ws-terminal-origin"]')?.content`，再回退全局 `__WS_TERMINAL_ORIGIN__`，两者都经 `resolveTerminalOrigin(raw, window.location.origin)` 校验）；合法 → `<iframe data-testid="terminal-iframe" title="终端" src={origin + '/'} className="ws-terminal-frame__iframe" />`；非法/缺失 → `<div role="status" data-testid="terminal-frame-unavailable" className="ws-terminal-frame__unavailable">终端服务未启用（未以终端模式启动，或终端页面地址无效）</div>`。无 fetch、无 storage、无 postMessage/message 监听、不读 `window.parent`、不设 `allow`/`sandbox` |
| `plugins/terminal/ui/terminal-frame.css`（新） | `.ws-terminal-frame` 占满可用区域；iframe `display:block;width:100%;height:100%;border:0;min-height:88px`；兜底文案样式 |
| `plugins/terminal/client.ts`（改） | **保留路径**；`import { createElement } from 'react'` 与 `import { TerminalFrame } from './ui/terminal-frame.tsx'`，`render: () => createElement(TerminalFrame)`；文件内仍无 `fetch`/`node-pty`/`WebSocket`/`localStorage`（保护既有 `terminal-registry.test.mjs` T02BA-P02） |
| `plugins/terminal/manifest.json` | 更新 `description` 为「底部终端面板（默认关闭；显式启用与 Host 终端模式启用后可用）。」；`id`/`provides`/`requestedPermissions`/`activationEvents`/`entrypoints.client` 全部不变，`entrypoints.host` 仍不存在 |
| `apps/shell/vite.config.ts` | 读取 `WS_TERMINAL_ORIGIN`（空=未启用）与 `WS_SHELL_ORIGIN ?? http://127.0.0.1:<实际端口>`；使用 `shellSecurityHeaders` 生成响应头（dev `server.headers` 与 `preview.headers`）；增加 `terminalOriginMetaPlugin`：dev 通过 `transformIndexHtml` 注入 `<meta name="ws-terminal-origin" content="...">`（仅当终端 origin 校验通过且不等于 Shell 自身 origin）；preview 通过 `configurePreviewServer` 中间件对 `index.html` 响应注入同一 meta 并带安全头（保证预览产物运行期按启动 env 生效、无需为端口重构建）；`define.__WS_TERMINAL_ORIGIN__` 同时提供回退值。Shell `preview` 端口沿用现有 `--port`（5179 或启动器传入） |
| `apps/shell/src/vite-env.d.ts` | 增加 `declare const __WS_TERMINAL_ORIGIN__: string;` |

Shell 侧**不**改 `registry.ts`（停用守卫 T6-4）、不改 `setEnabled`、不改 BottomDock/偏好。

### 2.4 开发启动器

| 文件 | 改动 |
| --- | --- |
| `tools/dev/v01-config.mjs` | 参数解析改为支持布尔 `--terminal`（仅 `all`/`preview`；其他模式报错 `Terminal mode is available only for dev / dev:preview`）、`--terminal-port <n>`（仅与 `--terminal` 同用；默认 `5196`；1024–65535；不得等于 host/shell 端口；不得为 5177/5178/5179）。返回值增加 `terminalEnabled:boolean`、`terminalPort:number`（未启用时仍返回默认 5196，不影响既有字段）。`childEnv(env, hostPort, aiConfig, extra?)`：`reserved` 基础清理大小写不敏感加入 `WS_TERMINAL_ORIGIN`、`WS_SHELL_ORIGIN`；`extra` 可选 `{terminalOrigin?, shellOrigin?}`，仅显式提供时注入（保持旧调用两/三参数完全兼容）。 |
| `tools/dev/v01-launcher.mjs` | 1) `withTerminal = c.terminalEnabled`（仅 `all`/`preview`）；2) `requireFile` 校验 `apps/terminal/node_modules/vite/bin/vite.js`（提示 `npm ci --prefix apps/terminal`），`preview` 还要求 `apps/terminal/dist/index.html` 与 `apps/shell/dist/index.html`；3) 端口检查 `portFree(c.terminalPort)`；4) 计算 `terminalOrigin = 'http://127.0.0.1:'+c.terminalPort`、`shellOrigin = 'http://127.0.0.1:'+c.shellPort`，用 `childEnv(process.env, c.hostPort, aiRaw, {terminalOrigin, shellOrigin})` 启动 Shell；用 `childEnv(process.env, c.hostPort, undefined, {shellOrigin})` 启动终端 Vite（`server` 或 `preview`，`--host 127.0.0.1 --port <terminalPort> --strictPort`）；**不向 Host** 传终端参数（T6-2 再接）；5) 就绪探测追加终端 origin `GET /` 必须 200 且 `content-type` 含 `text/html`，超时/失败按现有规则报错并停止子进程；6) 输出 `Terminal URL: http://127.0.0.1:<terminalPort>/`、`Terminal PID: ...`（仅启用时）；7) `stop()` 同时结束终端子进程（非零退出码/`Shell ternary` 语义）；`finally` 中 `waitForOwnedExit('Terminal', terminal)`；8) `doctor` 输出增加 `terminalEnabled`、`terminalPort`、`terminalOrigin`、`terminalUiBuilt`（只读观测，不修复）。 |
| 不加 `--terminal` 时 | 不启动终端 Vite、不注入相关 env、不探测、不打印终端行；现有启动器测试的断言与输出保持通过。 |

## 3. 测试计划（先红后绿；保留首败）

### 3.1 新增测试

1. **`tests/spikes/terminal/contracts/terminal-origin.test.mjs`**（纯契约，`node --experimental-strip-types --test`）：
   - 合法：`http://127.0.0.1:5196`/`http://127.0.0.1:1024`/`65535`；非法：`localhost`、`[::1]`、`https:`、`http://127.0.0.2:5196`、`0.0.0.0`、缺端口、`1023`/`65536`、前导零、尾斜杠、路径、`?x`、`#x`、`user@`、前/后空白、大写 `HTTP://`、非字符串。
   - `resolveTerminalOrigin` 拒绝与 Shell 同端口；`terminalSecurityHeaders` 逐字符断言 6 个响应头、CSP 完整字符串、无 `X-Frame-Options`、无 `ACAO`、非法 shell origin 抛错；`shellSecurityHeaders` 启用/未启用/非法终端 origin 三态。
2. **`tests/spikes/terminal/contracts/terminal-frame.test.mjs`**（静态边界）：
   - `plugins/terminal/client.ts` 与 `plugins/terminal/ui/terminal-frame.tsx` 源码：无 `postMessage`、无 `addEventListener('message'`、无 `window.parent`、无 `fetch(`、无 `WebSocket`、无 `localStorage`/`sessionStorage`、无 `innerHTML`/`dangerouslySetInnerHTML`；
   - `terminal-frame.tsx` 仅用 `resolveTerminalOrigin` 结果拼 `origin + '/'`（正则未发现查询串/令牌拼接）、iframe 有固定 `title`、兜底锚点存在；
   - manifest `requestedPermissions=[]`、`entrypoints.host` 不存在、`activationEvents=[]`；
   - `apps/terminal/src/**`：无 `fetch(`/`WebSocket`/`EventSource`/`postMessage`/`localStorage`/`sessionStorage`/`innerHTML`/`dangerouslySetInnerHTML`；`index.html` 无内联 `<script>`（除唯一 `type="module" src=`）、无 `http(s)://` 外部资源。
3. **`tests/dev/v01-config.test.mjs` 扩展**：`--terminal` 与 `--terminal-port` 解析默认/显式；`all`/`preview` 允许，`host`/`shell`/`ai` 拒绝；`--terminal-port` 无 `--terminal` 拒绝；重复/未知/缺值拒绝；端口冲突（等于 host/shell/保留/越界/前导零）拒绝；`childEnv` 清除继承的 `WS_TERMINAL_ORIGIN`/`WS_SHELL_ORIGIN`（大小写）且仅在 extra 提供时注入；3 参数旧调用不变。
4. **`tests/spikes/terminal/security/t6-1-terminal-surface-browser.mjs`**（真实 Chrome + 真实 Vite 服务器，需 `SPIKE_CHROME`、明确环境）：
   - 启动真实 `apps/shell` Vite dev（独立端口）+ 真实 `apps/terminal` Vite dev（独立端口）+ 一个本地不可信 origin 夹具服务（仅嵌入终端页）；
   - 用例 A（头逐字符）：真实 HTTP 拉取终端 `/` 与 Shell `/`，断言 §3.1/§3.3 全部头与无 XFO/无 ACAO；断言终端 HTML 无内联脚本与外部 URL。
   - 用例 B（合法嵌入）：Chrome 打开 Shell（CDP 预置 `localStorage` 启用 `weavespace.terminal` 偏好）→ 展开 Dock、选中「终端」Tab → 出现 `terminal-iframe`，iframe `src` 精确等于终端 origin + `/`（无查询串）→ 终端页在独立 origin 加载出 `terminal-root` 静态文字（通过 CDP frame tree 确认，不依赖 Shell DOM 可读）。
   - 用例 C（跨源隔离）：Shell 执行读取 iframe `contentDocument` 得 `null`、`contentWindow.location.href` 抛 `SecurityError`；Shell DOM/HTML/localStorage 不含终端 token（T6-1 终端页无令牌，断言无任何 `token`/`capability` 字段）。
   - 用例 D（不可信 origin 嵌入被拒）：夹具页面创建指向终端 `/` 的 iframe → CDP 捕获控制台/安全日志含 `frame-ancestors` 违规且 `Network.loadingFailed` 有 `ERR_BLOCKED_BY_RESPONSE`；被拒帧未请求 `/src/main.tsx`（终端 Vite 请求日志/网络事件确认未加载终端脚本）。
   - 用例 E（Shell 非默认）：运行器分别用「不带 WS_TERMINAL_ORIGIN」的配置启动 Shell？为控制复杂度：用两个 Shell 端口或在纯静态/契约层覆盖兜底（`terminal-frame.test.mjs` 静态 + 设置 `WS_TERMINAL_ORIGIN=''` 的第二个 Shell dev 实例，断言 `terminal-frame-unavailable` 文案）。**本用例可拆成独立脚本参数**，编码时保持简单可重复。
   - 原始输出（CDP 事件、headers JSON、加时间、Chrome 版本）写入指定证据目录。
5. **`tests/spikes/terminal/contracts/terminal-registry.test.mjs`**：不改断言，作为回归必须仍全绿；新增一条可选断言（同文件或新文件）确认 manifest 描述更新不影响安全字段（可选，优先放新测试）。

### 3.2 更新既有测试

- **`tests/browser/165-ui-f06-03a-lifecycle.test.mjs`**：把等待 `终端执行功能尚未开放` 改为等待终端面板的兜底锚点 `data-testid="terminal-frame-unavailable"`（该测试环境不启动终端服务，确定进入兜底）；保留启用→Dock 出现→刷新保持→停用→Dock 消失与 localStorage 断言，不删步骤。
- **`tests/dev/v01-launcher.test.mjs`**：现有不带 `--terminal` 的用例必须原样通过；新增可选用例「`all --terminal` 启动额外终端 Vite 并能停止（需 apps/terminal 依赖已装）」，若环境无依赖/端口则跳过逻辑（测试内先 `existsSync` 检查，与现有 Shell 依赖检查同风格），CI 安装后必跑真实用例。
- 其他测试（`259-plugin-catalog-hierarchy`、`ai-chat-managed` 等）不改，靠回归验证。

### 3.3 CI 调整（本切片）

- 主工作流 `v01-ai-chat-release-r1.yml` 的 `shell-build` job：增加 `npm ci --prefix apps/terminal`、`npm --prefix apps/terminal run typecheck`、`npm run build:terminal`（根 `package.json` 补 `build:terminal`、`typecheck` 相关脚本文本）。
- 新增 `.github/workflows/terminal-04-ui.yml`：分支包含 `wip/terminal-t5-03-closure-20261219`，Windows runner、固定 Node `22.23.5`，跑纯契约测试 + 真实 Chrome 安全脚本（用 runner 自带 Chrome 路径探测），保存证据 artifact。
- 不修改已有终端工作流逻辑（除非共享测试清单必须追加，最小改动）。

## 4. 验证命令（编码完成后按序执行并保存输出）

```bash
# 依赖安装（需网络）
npm ci --ignore-scripts
npm ci --prefix apps/shell
npm ci --prefix apps/terminal

# 类型与构建
npm run typecheck
npm --prefix apps/shell run typecheck
npm --prefix apps/terminal run typecheck
npm run build:shell
npm run build:terminal

# 纯测试
node --experimental-strip-types --test tests/spikes/terminal/contracts/terminal-origin.test.mjs tests/spikes/terminal/contracts/terminal-frame.test.mjs tests/spikes/terminal/contracts/terminal-registry.test.mjs tests/dev/v01-config.test.mjs

# 回归（按需，至少受影响集合；收尾跑 P0）
npm run test:p0

# 真实 Chrome（本机 Chrome 路径按实际；证据目录显式给出）
SPIKE_CHROME="C:\Program Files\Google\Chrome\Application\chrome.exe" SPIKE_EVIDENCE="<dir>" node tests/spikes/terminal/security/t6-1-terminal-surface-browser.mjs
```

## 5. 退出条件与提交拆分

1. 先提交本计划文档（本文件）——**完成于任何代码之前**。
2. 红测：先加新测试与更新 165/dev 测试，跑出预期失败（保存首败日志/记录）。
3. 实现 §2（按 契约 → 终端骨架 → Shell → 启动器 顺序），每步后跑对应测试直至全绿。
4. 跑 §4 验证，记录固定提交与测试/Chrome 原始输出。
5. 提交拆分建议：
   - `docs(terminal): add T6-1 security surface and shell implementation plan`（本文件）
   - `feat(terminal): add independent terminal origin skeleton and strict security headers (T6-1)`
   - `feat(terminal): embed terminal iframe in Shell with trusted origin validation (T6-1)`
   - `feat(dev): add opt-in terminal dev server to launcher (T6-1)`
   - `test(terminal): add T6-1 origin/header/Chrome negative controls` / `docs(terminal): record T6-1 evidence`
6. 新增证据文档 `docs/evidence/terminal/t6-1-security-surface-shell.md`：固定 SHA、各项头对照、Chrome 输出、测试 TAP、首败与修复、CI run 号与结论。
7. 仍不合并 `main`、不发布、DSH 关闭、终端默认关闭。

## 6. 风险与注意

- **不带 vite react 插件的 JSX**：`esbuild:{jsx:'automatic'}` 需确认 React 19 自动运行时正常渲染；如失败仅修配置，不改 CSP。
- **Shell 新响应头兼容性**：只加 XFO + 两项 CSP 指令；必须跑现有 Shell 浏览器回归（至少 `tests/browser` 中可本地运行项）确认不破坏 iframe/资源加载。
- **预览期 meta 注入**：若 `transformIndexHtml` 在 `vite preview` 不生效，用 `configurePreviewServer` 中间件注入 HTML meta；测试中显式验证 `vite preview` 与 dev 两种模式的头与 iframe 加载。
- **终端 Vite `WS_SHELL_ORIGIN` 缺失**：启动即失败，避免发出无 `frame-ancestors` 页面；启动器在未传 `--terminal` 时不启动该服务。
- **启动器测试**：新增终端子进程可能拉长/占用端口；严格 `strictPort` 与 `portFree` 前置，停止时等待实际退出。
- **首败保留**：任何测试失败原样保留日志，不先改断言；环境缺失（如未安装依赖/无 Chrome）如实记录为 NOT_RUN 并补跑，不冒充通过。

## 7. 实施中发现并先记录的修订（2026-12-22，先改文档再继续代码）

T6-1 首批红测（`/tmp/t6-1-red.tap`：9 失败 / 3 通过）与首轮绿灯中发现两处计划遗漏，先补记本文档再继续改动：

1. **`plugins/terminal/client.ts` 不能保留 Node 直载路径**：旧测试 `tests/spikes/terminal/contracts/terminal-contract.test.mjs` 的 `T02A-V02` 会在 Node 里直接 `import('plugins/terminal/client.ts')` 并调用 `render()` 断言返回字符串；新外壳需要 React 元素/TSX/CSS，Node 无法解析。修订为与 `plugins/dock-status/client.tsx` 一致的既有惯例：
   - 重命名 `plugins/terminal/client.ts` → `plugins/terminal/client.tsx`（JSX 返回 `<TerminalFrame />`），`manifest.entrypoints.client` 改 `./client.tsx`，`apps/shell/src/capabilities/registry.ts` 导入改 `.tsx`；
   - 更新 `tests/spikes/terminal/contracts/terminal-registry.test.mjs`（源码路径/导入正则改 `client.tsx`，`T02BA-P02` 的无 fetch/Node/存储断言保留）、`tests/suites/259-plugin-catalog-hierarchy.test.ts`（期望路径 `client.tsx`）；
   - `terminal-contract.test.mjs` 的 `T02A-V02` 改为：保留 manifest 校验与「注册后不自动 ACTIVE、不自动拿到 Host 权限」的运行时断言（使用同形 panel 夹具验证 registry 行为），并对真实 `plugins/terminal/client.tsx` 做源码层断言（导出 `createTerminalClientModule`、只声明 `workspace.bottom-panel`、无 `fetch`/Node/存储/消息桥）。不删该测试、不放宽既有注册/默认关闭断言。
2. **终端应用 TypeScript 细节**：Vite 8 的 `esbuild` 选项类型不接受 `jsx:'automatic'` 字面量，移除该显式覆盖，改用 Vite 默认 TSX 处理（构建产物必须确认走 `react/jsx-runtime` 自动运行时，且 dev HTML 仍无内联脚本）；新增 `apps/terminal/src/vite-env.d.ts`（`/// <reference types="vite/client" />`）以允许 `styles.css` 副作用导入。测试断言的小修正（文件数阈值 3、路径分隔符、duplicate 大小写）不影响安全断言。

以上修订在提交本文档后执行；其余 §2–§5 计划不变。
