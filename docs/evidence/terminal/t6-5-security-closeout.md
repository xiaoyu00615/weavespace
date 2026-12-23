# T6-5 安全收尾与验证证据

日期：2026-12-23
分支：`wip/terminal-t5-03-closure-20261219`
计划提交：`6f08c02c`（`docs/evidence/terminal/t6-5-security-closeout-plan.md`，先于测试/代码）
固定实现提交：`64a3520e833e5cbe0556324d4945e4590d54825e`（新增 T6-5 测试、PTY 背压修复、CI 步骤）
状态：**T6-5 静态扫描、T13 真实 Chrome 负对照、T6-1/T6-3/T6-4 Chrome 回归、T6-2 真实进程、终端纯测试、165 生命周期、开发启动器、门禁与全量 P0 PASS；终端仍默认关闭、未合并 `main`、未发布、DSH 关闭。**

## 1. 完成内容

- **静态日志/存储/依赖扫描** `tests/spikes/terminal/security/t6-5-log-storage-scan.test.mjs`（6 例）：
  - `T65-SCAN-01`：终端页、Shell 壳、Host 终端模块与原生 C++ 源码无 `console.*`、`process.stdout/stderr.write`、`printf`/`std::cout`/`OutputDebugString`；`apps/server/src/main.ts` 终端启动失败只允许固定字面量 `[terminal] startup configuration unavailable; terminal remains disabled`，`local-host-extensions.ts` 只允许固定 `[extension] optional local extension unavailable`，且 catch 不绑定/插值异常或参数。
  - `T65-SCAN-02`：终端页/Shell 壳无 localStorage/sessionStorage/IndexedDB/cookie/CacheStorage/`window.name`；Host 终端模块无文件读写 API、无 URL/history 凭据写入。
  - `T65-SCAN-03`：全审计范围无 `postMessage`/message 监听/`window.parent|opener|top`/`innerHTML`/`outerHTML`/`insertAdjacentHTML`/`document.write`/`eval`/`new Function`/字符串定时器/WebSocket/EventSource/XMLHttpRequest/sendBeacon/importScripts/`window.open`/自动导航/Clipboard API/WebLinks/Clipboard/Search Addon；终端页无 `http://` 以外远程 URL；HTML 无内联脚本、无 `<link>`、无远程地址；CSS 无 `@import`/远程 `url()`；仅允许 `xterm-controller.ts` 的 `document.execCommand('copy')`。
  - `T65-SCAN-04`：令牌/会话路径/项目根只允许出现在 `terminal-client.ts` 闭包及 Host 校验代码；Shell 壳/终端 UI 其余源码无 `x-ws-token`、`/api/session-token`、`rootToken`、`canonicalRoot`、`hostToken`；Shell iframe `src` 仅 `origin + '/'`；Host 终端模块不输出日志。
  - `T65-SCAN-05`：`apps/terminal` 依赖精确固定，仅 `@xterm/xterm@5.5.0`、`@xterm/addon-fit@0.10.0` 两个 xterm 包，与锁文件和依赖审计一致。
  - `T65-SCAN-06`：锁定本次 PTY 背压修复——Worker 暴露 node-pty `pause()/resume()`，高水位为上限 1/2、低水位为 1/4，输出累积到高水位暂停 PTY、Host ack 降到低水位恢复；硬上限仍 `fail()`，Host 端 `pty-host-port` 仍拒绝超上限输出。
- **真实 Chrome T13 负对照** `tests/spikes/terminal/security/t6-5-t13-render-browser.mjs`（5 例，复用真实 Shell 启用路径、生产 `TerminalFrame`、真实 Host 控制器、真实 Windows PowerShell 5.1）：
  - `S01-html-script-injection`：6 组载荷（`<script>`、`<img onerror>`、`<svg onload>`、`<iframe>`、`<style>` 隐藏 body、`<a href>`）经真实 PTY 输出；仅作为字面文本渲染，`window.__wsScript/__wsImg/__wsSvg` 均为 0，xterm 内除其自身 2 个受信内部 `<style>` 外无 `script/img/svg/iframe/style/a[href]`，无 `#ws-xss-link`，body 仍 `display:block`，无 `example.invalid` 请求。
  - `S02-osc52-osc8-no-auto-io`：输出 OSC 52 写入/查询、OSC 8 超链接、BEL 后点击输出行；剪贴板写/读 0、`window.open` 0、历史记录变更 0、`execCommand` 调用 0（仅显式复制用户手势才允许）、xterm 内 `a[href]` 0、URL 未变、无 `example.invalid` 请求；随后会话仍可执行新命令。
  - `S03-long-line-layout`：单行 24,000 字符；页面无横向溢出、终端根无横向溢出、xterm 屏幕宽 1244px（pane 1280px）、DOM 行数 39（≤120）、尾部标记可见、存储 0。
  - `S04-bounded-output-reattach`：PowerShell 输出 4000×50 字符（含 CRLF 后 >200 KiB）加尾部标记；会话保持 running（修复后耗时约 3.6 s），实时 xterm DOM 行数仍 39；直接以令牌调 `POST /api/extensions/terminal/attach` 读首两帧：`attached.gap=true`、`buffer.text` UTF-8 字节数 **65,536**、buffer 帧原始 68,095 字节（≤131,072）、`attached` 帧 270 字节、仅保留尾部有界窗口且含尾部标记；重挂后显示「仅显示最近输出…」、尾部标记仅 1 次、标签 1 个、Host 会话 1 个且 running、guard running=1。
  - `S05-no-hidden-io-log-storage`：终端页 localStorage/sessionStorage 0、cookie 0、IndexedDB 0、CacheStorage 0、`window.name` 空；Shell 仅 1 个偏好 key `ws:preferences:v1:plugin-extensions`，无令牌/项目根/标记；标签/标题/URL（无 query/hash）与终端 UI chrome（剔除 xterm 输出区）无令牌/项目根；网络请求仅 Shell 与终端两个回环 origin（250 次请求）；浏览器 console/log 无令牌/项目根/终端标记/命令，`exceptions=[]`；进程内 Host stdout/stderr 采集过滤测试自身 PASS 行后 **0 行**，无泄漏；Host `sessions/status/guard` 响应无令牌/项目根/命令/输出；会话数保持 1。
- **PTY Worker 大输出缺陷修复** `plugins/terminal/host/windows-pty-worker.ts`：
  - 原实现累计尚未 ack 的输出字节达到 `PTY_OUTPUT_BYTES=131072` 时直接 `fail()` 退出，导致真实 PowerShell 快速输出约 200 KiB 时 Worker 退出、会话变成 `failed/faulted`、guard running=0。
  - 修复：使用 node-pty 原生流控 `terminal.pause()` / `terminal.resume()`，在未确认输出达到 64 KiB（高水位）时暂停 PTY，Host drain 并 ack 后降到 32 KiB（低水位）恢复；输出队列/在途字节上限仍为 131072，若仍越界则 `fail()`；退出时清 `paused`。不丢弃输出、不落盘、不改 Host 64 KiB 环形缓冲与 wire 契约。
- **CI** `.github/workflows/terminal-04-ui.yml` 增加 T6-5 静态扫描与真实 Chrome T13 两个步骤，保留既有 T6-1/T6-2/T6-3/T6-4 全部步骤与证据归档。

## 2. 相对计划的实现说明

1. **不预设生产代码改动 → 实测发现 1 个真实缺陷并最小修复**：S04 首次运行在 200 KiB 输出后观察到 Host 会话 `phase='failed', faulted=true`、UI「会话启动或清理失败」、guard 计数归零；保留原始失败摘要 `t6-5-s04-first-defect-summary.json` 与 stdout。修复仅限 Worker 流控；未改契约、上限、错误码或日志。
2. **S04 输出形态**：计划写“超过 64 KiB（约 200 KiB）”；实际为 `4000 × 50` 字符加 4000 个 CRLF（>200 KiB），并在每次运行中实时计数 `outputChars=200000`、缓冲区字节 65536。首轮曾用 `1200 × 180` 长行/短行混合形态，暴露同一故障后改为等价的 `4000 × 50` 形态以稳定复现并保留诊断。
3. **S01 断言修正**：首次运行把 xterm 自身创建的 2 个内部 `<style>`（主题/尺寸样式，位于 `.xterm-screen`）计为“输出产生元素”而失败；测试改为允许且仅允许这 2 个 xterm 内部样式，继续断言其余 `script/img/svg/iframe/style/a[href]` 为 0、无注入 `display:none`、无脚本执行。未放宽任何安全要求。
4. **S05 DOM 检查修正**：首次运行发现项目根字符串出现在完整终端 DOM；定位为原生 PowerShell 提示符 `PS <cwd>` 在当前目录显示，属于终端视口内正常 shell 输出，不是 UI 标签/标题/错误/存储/日志泄漏。测试改为剔除 `.ws-terminal__xterm` 输出后检查 UI chrome 不含项目根，同时继续要求标题/URL/存储/日志/Host API 无项目根，并记入限制。
5. **静态扫描测试自身首轮失败**：第一轮因引用不存在的 `apps/terminal/vite-env.d.ts`（实际在 `src/vite-env.d.ts`）和一个把 `terminal-console.ts` 路径误当 `console.` 的正则、随后又因 `stderr` 包含子串 `err` 的过粗断言失败；均为测试代码缺陷，已修正扫描边界，未触碰生产代码；原始 TAP 保留（`scan-first-run.tap`、`scan-first-run-fixed.tap`）。

## 3. 验证结果（固定实现提交 `64a3520e`，本机 Windows 11 x64 build 26200，Node v22.23.4，Chrome 159.0.8154.60）

| 验证 | 结果 | 原始证据 |
| --- | --- | --- |
| T6-5 静态日志/存储/依赖扫描 | **6/6 PASS** | `t6-5-security-closeout-verification/t6-5-scan.tap` |
| T6-5 真实 Chrome T13 负对照 | **5/5 PASS**（S01–S05；S04 200 KiB 输出、buffer 65,536 B、gap=true、重挂尾部标记 1 次） | `t6-5-t13-summary.json`、`t6-5-browser-stdout.txt` |
| T6-1 真实 Chrome 安全表面回归 | **4/4 PASS** | `t6-1-surface-summary.json`、`t6-1-browser-stdout.txt` |
| T6-3 真实 Chrome 交互回归 | **11/11 PASS** | `t6-3-ui-browser-summary.json`、`t6-3-browser-stdout.txt` |
| T6-4 真实 Chrome 生命周期/守卫回归 | **8/8 PASS** | `t6-4-ui-browser-summary.json`、`t6-4-browser-stdout.txt` |
| 165 Shell 生命周期浏览器回归 | **16/16 PASS**（含 `T02BA-terminal-UI-enable-reload-disable`） | `lifecycle-165-stdout.txt` |
| 终端纯测试/契约回归（本地可执行集） | 首轮全量 **296 项 = 295 过 / 1 失败**（仅 `T03CB1-P01` 断言 Node v22.23.5，本机为 v22.23.4）；排除该 Node 版本固定断言后 **287/287 PASS** | `terminal-pure-regression.tap`、`terminal-pure-regression-local.tap` |
| T6-2 真实 Windows 进程链路 | **1/1 PASS** | `t6-2-process-test.tap` |
| 开发配置 + 启动器 | **9/9 PASS** | `dev-config-launcher.tap` |
| `typecheck` / `typecheck:apps` / 终端 typecheck | 全部 exit 0 | `gates.txt` |
| `build:shell` / `build:terminal` | 全部 exit 0 | `gates.txt` |
| `git diff --check` | exit 0 | `gates.txt` |
| `npm run test:p0` | **3561 项 = 3558 过 / 0 失败 / 2 跳过 / 1 待办**（固定提交单次通过） | `p0-excerpts.txt` |
| CI（推送后） | `TERMINAL-T6 04 UI security surface` **#11（`38bb4b24`）completed / success**；新增步骤 16（T6-5 静态扫描）、17（T6-5 真实 Chrome T13）及既有 T6-1/T6-2/T6-3/T6-4 与构建步骤全部 `success` | GitHub Actions API `run 51214035368`，`https://github.com/xiaoyu00615/weavespace/actions/runs/51214035368` |

## 4. 安全边界核对

- 方案 A 边界保持：终端页独立回环 origin；Shell 仅 iframe 且 `src=origin + '/'`；无 postMessage 桥、无 window.parent 访问、无令牌/能力传递；T6-1 4 项与 T6-5 S02/S05 实测确认。
- 渲染安全：T6-5 S01 证明 6 类 HTML/JS/CSS 载荷仅文本显示；S03 证明 24k 长行不产生页面溢出且 DOM 行数受视口约束；S04 证明实时大输出与重挂均受 Host 64 KiB 缓冲、`gap=true`、单调 seq 与 xterm scrollback 500 约束；无自动外链/自动复制/自动导航。
- 输出背压：Worker 在 64 KiB 高水位暂停 PTY、32 KiB 低水位恢复，不丢输出、不落盘；Host 端输出端口上限 131072、硬越界仍 fail-closed，未放宽任何限额。
- 日志/存储：静态扫描 + 浏览器 console/log/exception + Host 进程输出 + Host API 响应联合验证，无令牌、项目根、命令、输出标记或原始路径落日志/存储；唯一例外为原生 PowerShell 提示符在用户视口内显示当前目录（终端正常输出，非元数据）。
- 无 AI/DSH 接入；终端默认关闭、未合并 `main`、未发布、DSH 关闭。

## 5. 已知限制（如实记录，不伪造）

- T6-5 浏览器审批使用确定性注入 allow 端口，不冒充原生人工弹窗；人工弹窗由 T5 门禁 4 证据与 T6-2 Host 测试覆盖。
- 同进程 Host stdout/stderr 捕获覆盖 JS Host 日志；Vite 子进程 HTTP 访问日志不属终端内容，未计入 Host 日志扫描。
- 内存有界采用结构化证明（xterm `scrollback:500`、DOM 行数 ≤120、Host 64 KiB attach 缓冲与缺口、静态扫描），不宣称测量精确 V8 堆字节。
- 本机 Node v22.23.4 与仓库/CI 固定 v22.23.5 不同，`terminal-native-owner.test.mjs` 的 P01 版本断言本机失败，已在原始 TAP 保留；CI 使用 Node 22.23.5。
- OS 剪贴板往返限制沿用 T6-3（跨源 iframe 保持无 `allow`，复制用显式 `execCommand('copy')`，粘贴用真实 `ClipboardEvent` 验证 xterm 路径）。
- `style-src 'self' 'unsafe-inline'` 为 T6-3 记录的最小 CSP 放宽，T6-5 未再改动安全头。

## 6. 首败与修正记录

1. 扫描测试首轮/次轮失败均为测试自身路径与正则边界问题，已保留 TAP 并修正测试，无生产改动。
2. S01 首跑因未排除 xterm 内部 2 个 `<style>` 失败；按 xterm 受信内部样式精确排除后通过，未放宽注入检查。
3. S04 首跑真实失败：200 KiB 输出导致 Worker `fail()`、会话 `failed/faulted`、guard 0；修复 Worker 使用 pause/resume 高/低水位后通过。首败摘要与 stdout 保留。
4. S05 首跑因把 PowerShell 提示符路径当 UI 泄漏而失败；收窄到 UI chrome/标题/URL/存储/日志/Host API 并记录限制后通过。
5. 固定提交 `64a3520e` 上 P0 单次通过；165 本地使用环境变量与 `UseBasicParsing` 运行 16/16 通过，无产品改动。

## 7. 下一步

1. CI 已在证据提交 `38bb4b24` 上通过（run `51214035368`，#11 success；该提交树包含固定实现 `64a3520e` 的全部代码/测试，仅新增证据文档），T6-5 新增两个步骤（16、17）均 `success`；不合并 `main`。
2. T6 汇总与门禁评审材料见 `docs/evidence/terminal/t6-closeout-summary.md`；在用户批准前不合并 `main`、不发布、不默认启用终端。
3. 下一步进入 **T7（05 项目绑定与设置）**：先写计划文档并提交 git。

## 8. 工程交接注记（后续维护/接手用）

### 8.1 安全扫描（`tests/spikes/terminal/security/t6-5-log-storage-scan.test.mjs`）

- 审计范围：`apps/terminal/src/**`、`apps/terminal/index.html`、`apps/terminal/vite.config.ts`、`plugins/terminal/{client.tsx,ui/**,host/**,manifest.json}`、`packages/contracts/terminal.ts`、`terminal-origin.ts`、`terminal-binding.ts`（T7-1 新增纳入）、`apps/server/src/terminal-startup.ts`、`startup-args.ts` 等。
- 当前规则（T6-5 时点）：Host 终端模块**禁止** `node:fs`/文件写入/`process.stdout|stderr`/`console.*`；终端页与 Shell 壳**禁止** `fetch`（`terminal-client.ts` 例外）、`localStorage`/`sessionStorage`/`postMessage`/`innerHTML`/`eval`/`WebSocket`/绝对 URL 等；依赖固定版本且无额外运行时依赖；Host 固定日志仅允许 `main.ts` 的固定 stderr 文案与 `local-host-extensions.ts` 的固定 unavailable 文案。
- **例外只在 T7-2 打开一处**：`plugins/terminal/host/terminal-settings.ts` 允许 `node:fs`/`node:path` 操作 `<storeDir>/terminal-preferences-v1.json`（固定文件名 + `.tmp`）；其它 Host 终端文件仍禁止一切文件读写；扫描测试必须新增结构断言（只出现固定文件名/四字段，不写 project/command/output/token/cwd/root）。必须在 T7-2 切片计划/证据中显式记录，不得静默放宽。
- 新增终端源文件/新导出模块时，应同步加入扫描文件清单；不要删除既有禁止项来“让测试过”。

### 8.2 T13 真实 Chrome 负对照（`tests/spikes/terminal/security/t6-5-t13-render-browser.mjs`）

| 用例 | 构造与断言要点 |
| --- | --- |
| `S01` 注入渲染 | PowerShell `Write-Output` 输出 `<script>`、`<img onerror>`、`<svg onload>`、`<iframe>`、`<style>`、`<a href>` 字面文本；断言 0 执行（`window.__wsScript/__wsImg/__wsSvg` 为 0）、xterm 容器内除 xterm 自有 2 个 `<style>` 外无注入元素、无全局链接/元素隐藏 |
| `S02` OSC52/OSC8/BEL | 终端输出转义序列；断言剪贴板读/写 0 次、无导航/新窗口/自动链接 |
| `S03` 超长单行 | 约 24,000 字符单行；无页面横向溢出，xterm DOM 行数保持约 39 行（有界） |
| `S04` 大输出 + 重挂 | 4000 行 × 50 字符 ≈ 200 KB；会话保持 `running`；直连 `attach` 得到 `gap=true`、`buffer` 精确 65536 字节、尾部标记仅 1 次；guard 计数正常 |
| `S05` 存储/日志/网络 | 终端页 `localStorage`/`sessionStorage`/cookie/IndexedDB/Cache 为空；Host 日志 0 行；请求仅 Shell 与终端两个回环 origin；UI chrome/标题/URL/存储/日志/API 无 token/项目根；**终端视口内 PowerShell 提示符正常显示 cwd 不算 UI 泄漏**（已记限制） |

- 首次运行 S04 曾失败：>200 KiB 输出后会话变 `failed`，首败摘要保留为 `t6-5-s04-first-defect-summary.json` / `t6-5-s04-first-defect-stdout.txt`。

### 8.3 PTY Worker 背压修复（`plugins/terminal/host/windows-pty-worker.ts`）

- 原因：旧实现未确认输出达到 131072 字节（`PTY_OUTPUT_BYTES`）时直接 `fail()` 退出 Worker → 会话 failed；真实大输出可触发。
- 现实现：
  - `PTY_OUTPUT_HIGH_WATER = PTY_OUTPUT_BYTES / 2`（65536）、`PTY_OUTPUT_LOW_WATER = PTY_OUTPUT_BYTES / 4`（32768）；
  - 收到数据后累计未确认字节达到高水位即 `pausePty()`（`terminal.pause()`），降到低水位（ack 后 `bytes` 减小）时 `resumePty()`；
  - 仍保留硬上限：`added + bytes > PTY_OUTPUT_BYTES` → `fail()`；`PTY_CREDITS=16` 在途帧上限；输出切片 ≤1024 UTF-16 单元 / ≤4096 UTF-8 字节，不拆代理对；
  - Host 侧 `terminal-console.ts` 的 64 KiB 环形缓冲与 `attach` 帧契约未改，不丢输出、不落盘。
- 复现/回归：
  ```bash
  node --experimental-strip-types --test --test-timeout=30000 tests/spikes/terminal/security/t6-5-log-storage-scan.test.mjs
  node --experimental-strip-types --test --test-timeout=120000 \
    tests/spikes/terminal/contracts/terminal-pty-integration.test.mjs \
    tests/spikes/terminal/contracts/native-handle-legacy-boundary.test.mjs \
    tests/spikes/terminal/contracts/terminal-guarded-owner.test.mjs
  ```
  再加真实 Chrome T13 脚本（`SPIKE_EVIDENCE`/`SPIKE_CHROME`）与 §8.2 的 S04。

### 8.4 交接注意

- 不要把“未确认输出上限”调大或绕过背压；这会重新引入 Worker 退出/内存增长风险。
- 内存有界性由四层共同证明：Host 64 KiB 环形缓冲、`gap`/`buffer` 字节断言、xterm `scrollback:500`、DOM 行数上界与静态扫描；**精确 V8 堆字节数未测量**，不要宣称测过。
- 修改安全扫描/安全头/渲染配置后重跑完整套件：T6-1（4）、T6-3（11）、T6-4（8）、T6-5（5）、T7-1（5）真实 Chrome、扫描测试、P0 与构建门禁。
- 证据目录 `t6-5-security-closeout-verification/`：`t6-5-scan.tap`、`t6-5-t13-summary.json`、`t6-5-browser-stdout.txt`、`t6-5-s04-first-defect-summary.json`、`t6-5-s04-first-defect-stdout.txt`、`t6-1/t6-3/t6-4-browser-stdout.txt`、`lifecycle-165-stdout.txt`、`p0-excerpts.txt`、`gates.txt`。
