# T6-1 安全表面与外壳：实现与证据

日期：2026-12-23（工作于 2026-12-22 夜开始）
分支：`wip/terminal-t5-03-closure-20261219`
固定提交：**`758b3f5548381716b9d6b6bf28845f40814edfaf`**（代码+测试+CI；计划 `d5d82dd9`、计划修订 `63e39c8c`）
状态：**T6-1 PASS（纯契约/静态测试、开发启动器联调、真实 Chrome dev+preview 负对照、P0 回归与 165 浏览器回归均通过）；终端仍默认关闭，未接 Host API、未引入 xterm、未合并 `main`、未发布、DSH 关闭。**

## 1. 本片交付

| 项 | 内容 |
| --- | --- |
| 纯契约 | `packages/contracts/terminal-origin.ts`：`parseLoopbackOrigin`（仅精确 `http://127.0.0.1:<1024-65535>`）、`resolveTerminalOrigin`（必须合法且不等于 Shell origin）、`terminalSecurityHeaders`（精确 6 头）、`shellSecurityHeaders`（`X-Frame-Options: DENY` + 精确 `frame-src`），非法即抛错 |
| 终端骨架 | 新应用 `apps/terminal`：React 19.3.1 + Vite 8.3.8（精确版本、`package-lock.json` 提交），默认端口 5196；只含静态占位页「终端界面（骨架）」，无网络请求/无存储/无 postMessage/无内联脚本/无远程资源；Vite dev 与 preview 响应头由 `WS_SHELL_ORIGIN` 生成，缺/非法即拒绝启动；`hmr:false`、无 React 插件 preamble |
| Shell 外壳 | `plugins/terminal/client.tsx`（由 `client.ts` 迁移，与 dock-status 同惯例）只返回 `workspace.bottom-panel` 贡献并渲染 `<TerminalFrame />`；`plugins/terminal/ui/terminal-frame.tsx` 读取受信 meta/define，经 `resolveTerminalOrigin` 校验后仅渲染 `<iframe title="终端" src="<origin>/">`，否则渲染 `data-testid="terminal-frame-unavailable"` 兜底；Shell 侧无令牌/无桥 |
| Shell 头与 meta | `apps/shell/vite.config.ts`：dev 用 `transformIndexHtml`、preview 用 `configurePreviewServer` 中间件按运行期 `WS_TERMINAL_ORIGIN` 注入 `<meta name="ws-terminal-origin" content="...">`（未配置不注入）；Shell 响应加 `X-Frame-Options: DENY` + `Content-Security-Policy: frame-ancestors 'none'; frame-src <精确终端 origin 或 'none'>` |
| 启动器 | `tools/dev/v01-config.mjs`：`--terminal`（仅 `all`/`preview`）、`--terminal-port`（默认 5196，须与 Host/Shell 端口不同且非保留端口，须与 `--terminal` 同用）、`childEnv` 清除继承的 `WS_TERMINAL_ORIGIN`/`WS_SHELL_ORIGIN` 并按目标注入；`tools/dev/v01-launcher.mjs`：启动/探测/停止终端 Vite（dev/preview）、传终端与 Shell origin 给 Shell、不向 Host 传终端参数（T6-2 再接）、输出 `Terminal URL:/Terminal PID:`、`doctor` 增加 `terminalEnabled/terminalPort/terminalOrigin/terminalUiBuilt` |
| 测试更新 | `tests/browser/165-ui-f06-03a-lifecycle.test.mjs` 占位文案断言改为 `[data-testid="terminal-frame-unavailable"]`；`terminal-registry.test.mjs`、`259-plugin-catalog-hierarchy.test.ts` 路径改 `client.tsx`（无 fetch/Node/存储等断言保留）；`terminal-contract.test.mjs` 的 `T02A-V02` 按 §7 计划修订改为源码契约 + 同形 panel 运行时注册断言；`tests/dev/v01-config.test.mjs`、`v01-launcher.test.mjs` 增终端开关/环境/真实联调用例 |
| 新测试 | `tests/spikes/terminal/contracts/terminal-origin.test.mjs`（4 例）、`terminal-frame.test.mjs`（4 例）、`tests/spikes/terminal/security/t6-1-terminal-surface-browser.mjs`（真实 Vite dev+preview + Chrome CDP 4 用例） |
| 测试夹具 | `apps/shell/test-fixtures/t6-1-terminal-frame.{html,tsx}`：仅在 Shell origin 渲染真实 `TerminalFrame`，无业务状态/无凭据 |
| CI | 主工作流 `shell-build` 增加 `apps/terminal` 安装/类型检查/构建；新增 `.github/workflows/terminal-04-ui.yml`（Windows + 固定 Node 22.23.5：安装、类型/构建、纯测试、启动器联调、真实 Chrome 安全负对照并上传证据） |

## 2. 精确响应头（真实服务器实测，dev 与 preview 一致）

终端页（`http://127.0.0.1:<terminalPort>/`）：

```
Content-Security-Policy: default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors http://127.0.0.1:<shellPort>
Cross-Origin-Opener-Policy: same-origin
Cross-Origin-Resource-Policy: same-origin
X-Content-Type-Options: nosniff
Referrer-Policy: no-referrer
Cache-Control: no-store
```

无 `X-Frame-Options`、无 `Access-Control-Allow-Origin`。

Shell（dev 与 preview）：

```
Content-Security-Policy: frame-ancestors 'none'; frame-src http://127.0.0.1:<terminalPort>
X-Frame-Options: DENY
```

未启用终端（无 `WS_TERMINAL_ORIGIN`）时 Shell 为 `frame-ancestors 'none'; frame-src 'none'`，HTML 不含 `ws-terminal-origin` meta。

## 3. 真实 Chrome 验证（`Chrome/159.0.8154.60`，headless + CDP）

原始记录：`t6-1-security-surface-verification/chrome-surface-summary.json`、`chrome-surface.log`。4/4 PASS：

1. `headers-and-meta-dev-preview`：dev 与 preview 两端 6 头/Shell 头逐字符一致；终端 dev HTML 无内联脚本/内联样式/远程 URL；Shell dev HTML 含精确终端 origin meta；Shell preview（构建产物）由中间件运行期注入同一 meta；禁用实例不暴露 meta。
2. `trusted-shell-embeds-real-skeleton`：真实 `TerminalFrame` 在 Shell origin 渲染唯一 `iframe`，`src=http://127.0.0.1:<tport>/`（无查询串），`title=终端`；Shell DOM 无 `x-ws-token`/token/capability；在终端 origin 的执行上下文确认 `[data-testid="terminal-root"]` 渲染出「终端界面（骨架）」；Shell 侧 `contentDocument===null`、读 `contentWindow.location.href` 得 `SecurityError`；父页面 `postMessage` 5 类指令后终端请求数与 DOM 均不变。
3. `untrusted-origin-framing-blocked`：不可信 origin 页面嵌入终端 `/` 被浏览器 `net::ERR_BLOCKED_BY_RESPONSE` 拒绝并留下 `frame-ancestors` 诊断；被拒帧未请求终端脚本（`/src/main.tsx` 请求 0 次）。
4. `shell-disabled-fallback`：未配置终端 origin 的 Shell 实例渲染 `[data-testid="terminal-frame-unavailable"]` 文案（含「终端服务未启用」），无 iframe。

## 4. 自动化与门禁结果（固定提交 `758b3f55`）

| 项 | 结果 | 证据 |
| --- | --- | --- |
| 红测（实现前） | 12 例：3 过 / 9 失败（`ERR_MODULE_NOT_FOUND` 等，符合预期） | `red-first.tap` |
| 纯契约 + 静态 + 配置测试 | **30/30 PASS**（含 `terminal-origin` 4、`terminal-frame` 4、`terminal-registry` 7、`terminal-contract` 10、`v01-config` 5） | `pure.tap` |
| 启动器（`tests/dev/v01-config` + `v01-launcher` 全量） | **9/9 PASS**，其中 `T6-1 opt-in terminal dev server...` 真实起 Host+Shell+终端 Vite、校验两端头与 meta、代理健康检查、`q` 停止含 `Terminal shutdown confirmed`（约 1.6 s） | `dev-launcher.tap` |
| P0 全量（`tests/run-all.ts`） | **3560 项：3557 过 / 0 失败 / 2 跳过 / 1 待办**，退出码 0 | `p0-regression.tap` |
| 165 浏览器生命周期（工具脚本） | **16/16 PASS**（含 `T02BA-terminal-UI-enable-reload-disable`：启用后终端 Tab 显示兜底、刷新保持、停用后 Dock 消失） | 本机运行输出（2026-12-23） |
| 类型检查 | 根 `npm run typecheck`、`apps/shell typecheck`、`apps/terminal typecheck` 均通过 | `gates.txt` |
| 构建 | `npm run build:shell`、`npm run build:terminal` 均通过（终端产物含 CSS/JS，无内联脚本） | `gates.txt` |
| 真实 Chrome | **4/4 PASS** | `chrome-surface-summary.json` |

CI（GitHub Actions，head `733fefaa`）：`TERMINAL-T6 04 UI security surface` #1 **success**、`TERMINAL-03B-B` #176 **success**、`H07/H08` #41 **success**、`gate 5` #7 **success**；`TERMINAL-03C-B1` #171 仍在运行（最终以 GitHub 运行页为准）。

## 5. 保留的首败与修订（均先记录文档/原样保留）

1. **T02A-V02 旧 Node 直载预期**：首批绿灯时 `terminal-contract.test.mjs` 失败 `Cannot find package 'react' imported from plugins/terminal/client.ts`，随后发现旧断言要求 `render()` 返回字符串；原因是 T6-1 将占位字符串换为 React iframe 外壳，Node 无法直接导入 TSX/CSS。先在计划文档追加 §7 修订（提交 `63e39c8c`）再改：按 dock-status 惯例迁移为 `client.tsx`，测试改为源码契约 + 同形 panel 运行时注册；默认关闭/不自动 ACTIVE/无 Host 权限断言保留。
2. **终端应用首轮 typecheck 失败**：`src/main.tsx(4,8) TS2882`（缺 CSS 副作用类型）与 `vite.config.ts(25,29)`（Vite 8 `esbuild` 选项不接受 `jsx:'automatic'` 字面量）。修复：新增 `apps/terminal/src/vite-env.d.ts`（`vite/client`），移除显式 `esbuild` 覆盖，改用 Vite 默认 TSX 处理（构建成功、Chrome 内实际渲染验证通过）。
3. **红测首次运行**：新增纯测试 12 例中 9 例因目标模块尚不存在失败（预期首红，`red-first.tap`）；实现后全部转绿，仅修正测试自身三处笔误（文件数阈值、Windows 路径分隔符、错误文案大小写）。
4. **165 运行环境提示**：本机首次执行 `tools/browser/run-ui-f06-03a-lifecycle.ps1` 被 Windows PowerShell 的 `Invoke-WebRequest` 首次使用提示/脚本执行策略拦住（非代码失败）；清理残留夹具后以进程级 Bypass 与 `UseBasicParsing` 重跑，16/16 PASS（测试夹具已由脚本 finally 清理）。

## 6. 未做 / 下一片

- 本片未实现任何 Host 终端 API/会话控制器/guard 路由（T6-2），未引入 xterm（T6-3），Shell 停用守卫与生命周期恢复属 T6-4，完整 T13 套件与收尾属 T6-5。
- 终端页仍为静态骨架；启用终端仅在显式 `--terminal` 的 dev/preview 下出现 iframe，默认关闭。
- 生产路由未开放、未合并 `main`、未发布、DSH 关闭。下一步 T6-2 按 PRE §4 契约实现 Host 接口与会话控制器（同样先写计划文档并提交）。
