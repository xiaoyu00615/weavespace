# T6（04 UI）终端界面收口汇总与门禁评审材料

日期：2026-12-23
分支：`wip/terminal-t5-03-closure-20261219`
状态：**T6-0..T6-5 实现、负对照、回归与证据完成，建议 T6 门禁评审通过；终端仍默认关闭、未合并 `main`、未发布、DSH 关闭。**
依据：`docs/evidence/terminal/t6-04-ui-design.md` §9、`t6-0-implementation-pre.md` §10、各切片证据文档。

## 1. 结论摘要

T6 按“先写计划并提交 git、再先红后绿实现、固定 SHA 证据”的流程完成 6 个切片：独立 origin 安全外壳（T6-1）、Host 终端 API 与会话控制器（T6-2）、xterm 核心与真实 CMD/PS5.1 交互（T6-3）、生命周期/恢复/停用守卫/小尺寸可访问性（T6-4）、T13 完整负对照/日志存储扫描/T6 汇总（T6-5）。所有实现提交均有固定 SHA 的自动化与真实 Chrome 证据；全量 P0 保持 3561 项（0 失败）；CI 终端工作流在推送后补记。

未合并 `main`、未发布、终端默认不启用（显式偏好 + Host `--terminal` 才可用）；AI/DSH 未接入，DSH 保持关闭。

## 2. 切片提交链

| 切片 | 计划提交 | 固定实现/证据提交 | 结论 | 证据文档 |
| --- | --- | --- | --- | --- |
| T6-0 实现 PRE | `bb7e87c6` | 同左（仅文档） | 冻结独立 origin、Host wire、错误码、文件/测试清单 | `t6-0-implementation-pre.md` |
| T6-1 安全表面与外壳 | `63e39c8c`（计划修订） | `758b3f55` / 证据 `733fefaa` / CI `69d00ad8` | 独立回环 origin、精确安全头、Shell 仅 iframe；真实 Chrome 4 项负对照 | `t6-1-security-surface-shell.md` |
| T6-2 Host API 与会话控制器 | `9841eae4` | `93fe5d44` / 证据 `77d872e3` / CI `441e11b8` | 9 端点、Origin/Sec-Fetch-Site/令牌/项目授权校验、审批门禁、64 KiB 环形缓冲、guard；真实 CMD 进程通过 | `t6-2-host-api-console.md` |
| T6-3 xterm 核心 | `2ad7d686` | 依赖审计 `82c540d8` → 固定依赖 `118a5383` → 实现 `fceb8e29` → 测试稳定 `f1a503ca` → 证据 `0e85c387` / CI `74dff567` | 锁定 xterm 5.5.0/fit 0.10.0；真实客户端/输入队列/控制器/多会话/CMD+PS5.1 交互/resize/Ctrl+C/中断/关闭 | `t6-3-xterm-core.md` |
| T6-4 生命周期与恢复 | `33153fa2` | `98895f26` / 证据 `a144efac` / CI `12f6f8c2` | 停用守卫、重挂/刷新重新接入与缺口、项目撤销/会话丢失/主机关闭/清理未确认、88px 与可访问性 | `t6-4-lifecycle-recovery.md` |
| T6-5 安全与收尾 | `6f08c02c` | `64a3520e`（测试+Worker 流控修复+CI） | T13 完整负对照、日志/存储扫描、修复大输出导致 PTY Worker 退出的真实缺陷、全套回归 | `t6-5-security-closeout.md` |

## 3. 设计 §9.1 功能验收逐项映射

| # | 验收项 | 实现位置 | 验证证据 | 结论 |
| --- | --- | --- | --- | --- |
| 1 | 默认关闭；启用后 Dock 出现终端、不自动建会话 | `plugins/terminal/manifest.json`、`apps/shell/src/capabilities/registry.ts`、`plugins/terminal/ui/terminal-frame.tsx` | T6-1 静态/浏览器；T6-4 L01（默认无 iframe、启用后空态、Host 0 会话）；165 `T02BA-terminal-UI-enable-reload-disable` | PASS |
| 2 | 新建流程：项目/配置、默认项可改、本机审批、拒绝/取消/超时/关闭不启动 | `apps/terminal/src/App.tsx`、`NewSessionPanel.tsx`、`plugins/terminal/host/terminal-console.ts`、`terminal-local-approval.ts` | T6-3 U02–U04；T6-2 wire/console/真实进程（注入确认端口）；T5 门禁 4 真实人工弹窗 | PASS（真实人工弹窗证据归 T5 门禁 4） |
| 3 | CMD 与 PS5.1 输入输出、中文/Unicode、resize、Ctrl+C、粘贴/复制、滚动 | `terminal-client.ts`、`terminal-input.ts`、`xterm-controller.ts`、`TerminalViewport.tsx` | T6-3 U05–U09（真实 CMD/PS5.1、中文、resize 101×37、Ctrl+C/工具栏中断、显式复制/ClipboardEvent 粘贴）；T6-5 S01–S04 | PASS |
| 4 | 多会话并存、切换隔离、关闭一个不影响另一个 | `App.tsx`、`SessionTabs.tsx`、`TerminalViewport.tsx` | T6-3 U06/U10（CMD/PS 两窗格互不串流、关闭 CMD 后 PS 可继续交互并最终释放） | PASS |
| 5 | 折叠/切换页面/重挂/刷新不杀会话、重新接入、缺口提示、无自动新建/重放 | `TerminalViewport.tsx`、`App.tsx`、`xterm-controller.ts`、Host `terminal-console.ts` 64 KiB 环形缓冲 | T6-4 L03（iframe 卸载重挂）、L04（整页刷新）；T6-5 S04（200 KiB 输出后重挂，gap、buffer 65536、尾部标记 1 次） | PASS |
| 6 | 结束/中断、关闭后拒绝输入、清理未确认诊断 | `App.tsx`、`TerminalViewport.tsx`、`StatusBar.tsx`、Host `terminal-console.ts`/`terminal-shutdown-policy.ts` | T6-3 U08/U10；T6-4 静态 `StatusBar` 锚点；T6-2 控制器契约（`unconfirmed` 诊断、关闭幂等、late write 拒绝） | PASS |
| 7 | 停用守卫：运行/等待审批/关闭中拒绝；无会话允许；未知 fail-closed | `apps/shell/src/capabilities/terminal-guard.ts`、`registry.ts`、`CapabilityContext.tsx`、Host `/api/terminal/guard` | T6-4 纯测试 6 项；T6-4 L02（运行中拒绝且不改偏好/插件）、L07（Host 关闭 fail-closed）；165 注入空闲守卫保持原生命周期断言 | PASS |
| 8 | 不可用/错误：平台/build/原生缺失/服务未启用/项目撤销/会话丢失均有固定中文且无崩溃 | `App.tsx`、`TerminalViewport.tsx`、`terminal-input.ts`、`apps/server/src/terminal-startup.ts` | T6-2 startup 测试；T6-4 L05（项目撤销）、L07（Host 关闭）；T6-3 U04；T6-5 S05（无异常/无原始堆栈） | PASS |

## 4. 设计 §9.2 安全验收逐项映射

| # | 安全验收项 | 实现/约束 | 验证证据 | 结论 |
| --- | --- | --- | --- | --- |
| 1 | 终端与 Shell 不同源；精确 CSP/头；无 ACAO、终端无 XFO | 独立回环 origin；`terminalSecurityHeaders` / `shellSecurityHeaders`；`apps/terminal/vite.config.ts`、`apps/shell/vite.config.ts` | T6-1 真实 Chrome 4/4（dev/preview 精确头、受信嵌入、不可信 origin 拒绝、Shell 禁用兜底）；T6-5 全套重跑 | PASS |
| 2 | 真实 Chrome 负对照：受信嵌入、不可信拒绝、Shell 读不到 DOM、无令牌、跨源 API 403、postMessage 无桥、无外部导航 | Shell 仅 iframe；Host Origin/Sec-Fetch-Site/令牌校验；无 postMessage/桥/存储 | T6-1 4/4；T6-5 S02（window.open/历史/位置/点击无效果）、S05（仅两个回环 origin、Shell 存储仅偏好 key、无令牌/路径/标记）；T6-2 跨 origin/令牌/重放 403/409 测试 | PASS |
| 3 | T13 渲染安全：注入不执行、OSC52 不自动读写剪贴板、无自动链接、超长行/超长输出有界、无隐藏 IO/日志/存储 | xterm 仅文本渲染；无 WebLinks/Clipboard/Search；Host 64 KiB 缓冲与 gap；Worker pause/resume 背压；静态扫描 | T6-5 S01（6 类载荷仅文本、0 脚本/元素/请求）、S02（剪贴板/外链/执行 0）、S03（24k 长行无溢出）、S04（>200 KiB 输出后会话保持 running、buffer 65536、gap、重挂 1 次）、S05（存储/cookie/IndexedDB/Cache 均空、Host 日志 0 行、API 无泄漏）；T6-3 U09 | PASS |
| 4 | 审批安全：渲染页不能伪造批准；并发/重放不建多个；能力绑定会话/generation；不顶替父提示 TRUST | Host 仅以本机确认端口批准；`terminal-approval-gate.ts`、`terminal-wire.ts`、`terminal-extension.ts`；每请求 Origin/Sec-Fetch-Site/令牌/项目授权 | T6-2 wire 4、console 5、startup 3、HTTP 4、真实进程 1；T6-3 U03/U04；T5 门禁 4 父提示与审批通道独立负对照 | PASS |
| 5 | 关闭/清理安全：关闭后输入拒绝、未确认不显示成功、停用/卸载不能绕过 Host 关闭策略 | Host 关闭策略/幂等 close/`unconfirmed` 诊断；Shell 停用守卫；UI 状态以 Host 为准 | T6-3 U10；T6-2 控制器/关闭策略测试（unconfirmed、late write 拒绝）；T6-4 L02/L05/L07；T6-5 S04（重挂不杀会话、不重放） | PASS |

## 5. 设计 §9.3 质量与回归

- 真实 Windows 11 x64 build 26200 + 真实 Chrome `159.0.8154.60` 完成 T6-1/T6-3/T6-4/T6-5 全套浏览器负对照与功能矩阵；CI 固定 Node 22.23.5。
- 固定提交 `64a3520e` 上：T6-5 扫描 **6/6**、T6-5 Chrome **5/5**、T6-1 **4/4**、T6-3 **11/11**、T6-4 **8/8**、165 生命周期 **16/16**、终端纯测试本地可执行集 **287/287**（全量 296 中仅 1 项 Node 版本固定断言 v22.23.5 vs 本机 v22.23.4 失败，已保留原始 TAP）、T6-2 真实进程 **1/1**、开发配置/启动器 **9/9**。
- `typecheck`、`typecheck:apps`、终端 typecheck、`build:shell`、`build:terminal`、`git diff --check` 全部 exit 0；`npm run test:p0` **3561 项 = 3558 过 / 0 失败 / 2 跳过 / 1 待办**（固定提交单次通过）。
- CI：`TERMINAL-T6 04 UI security surface` **#11（`38bb4b24`）completed / success**（`run 51214035368`，T6-1/T6-2/T6-3/T6-4/T6-5 全部步骤及新增步骤 16、17 均 `success`；该提交树包含 `64a3520e` 全部代码/测试及证据文档）。
- 测试文化：每切片计划先于代码提交；红测/首败/通过 TAP 与真实 Chrome summary 原样归档；固定 SHA 记录在证据文档；无跳过/放宽安全断言。详见各切片证据文档 §5–§6 与本轮 `t6-5-security-closeout.md`。

## 6. 相对计划的设计偏离与缺陷修复（均已记录）

1. **CSP `style-src 'self' 'unsafe-inline'`**：xterm 5.5 运行时写入内联样式，冻结 `style-src 'self'` 使真实 Chrome 报 CSP 并触发 `Viewport.syncScrollArea` TypeError；仅最小放宽 `style-src`，其余 `script-src`/`connect-src`/`frame-ancestors`/`default-src` 等未放宽（T6-3 §2.1）。
2. **终端应用不包 `<StrictMode>`**：避免 xterm 开发态双挂载后在 dispose 上抛错；生产本无双挂载（T6-3 §2.2）。
3. **显式复制用 `execCommand('copy')`**：跨源 iframe 保持无 `allow`，Clipboard API 被 Permissions Policy 阻止；仅允许用户手势 `Ctrl+Shift+C` 调 copy，无 Clipboard API（T6-3 §2.3）。
4. **T6-4 守卫读取真实 guard 五字段**：真实 `/api/terminal/guard` 的 `activity` 含 `state:'known'`；按“精确四字段或精确五字段且 state=known”校验，额外/畸形字段仍 fail-closed（T6-4 §2）。
5. **T6-5 修复 PTY Worker 大输出退出缺陷**：原实现在未确认输出达到 131072 字节时直接退出 Worker，导致真实 >200 KiB 输出会话 `failed`；改为高水位 64 KiB `terminal.pause()`、低水位 32 KiB `terminal.resume()` 的流控背压，硬越界仍 fail-closed，不丢输出、不落盘、不改 Host 缓冲/wire 契约（T6-5 §1–§2）。
6. **PowerShell 提示符目录显示**：原生 shell 提示符会在终端视口内显示当前工作目录；T6-5 的“无路径泄漏”检查限定 UI chrome/标签/标题/URL/存储/日志/Host API，终端视口内 shell 正常输出不当作泄漏（T6-5 §2.4）。
7. **测试审批端口**：浏览器自动化使用确定性注入审批端口；真实原生人工弹窗由 T5 门禁 4（Windows Sandbox 8/8 operator-observed）覆盖；T6 不冒充人工弹窗。
8. **项目撤销存储**：浏览器用例使用测试允许的 memory store（`allowEphemeralRevocation:true`）；持久化 Store 撤销由既有 project-runtime 套件覆盖。

## 7. 已接受的残余风险与 V0.1 不做项

- **方案 A 残余风险 R1–R5 不变**：不宣称敌对受信父页面隔离；同 Windows 用户恶意进程/调试器、shell 以当前用户权限运行、同源受信 Shell 脚本被注入后覆盖/伪造 UI 等仍按 T5 门禁 5 接受范围处理。
- **不做跨 Host 重启恢复**：Host 重启后旧会话丢失只显示固定不可用/会话丢失提示，不自动重建；V0.1 不做跨设备/跨用户共享。
- **不承诺屏幕逐字节还原**：重新接入只恢复 Host 64 KiB 有界缓冲并明确提示缺口，不重放输入/中断/关闭。
- **不做**：分屏/最大化/搜索/主题切换/命令历史解析/AI 执行/终端输出转发 AI 或 DSH/PS7 承诺（仅保留契约类型，T6 不提供）/Git Bash/WSL；不新增全局快捷键。
- 生产默认关闭，本轮未合并 `main`、未发布、DSH 关闭；最终启用与合并需后续 T7/T8/T9 或用户明确批准。

## 8. 门禁评审结论建议

- 对照设计 §9.1（8 项）、§9.2（5 项）、§9.3（质量）均有实现文件、自动化/真实 Chrome/Windows 证据与固定 SHA，无未解释红线项；T6-5 发现并修复 1 个真实大输出缺陷后回归全绿。**建议判定 T6（04 UI）门禁通过**，可进入 T7（05 项目绑定与设置）。
- 仍需用户确认：是否同意 T6 结论并继续 T7；是否在后续阶段安排固定 Node 22.23.5 CI 上复跑 `terminal-native-owner` 全套（终端专用 CI 当前未包含该历史原生 owner 套件）；真实人工审批仍以 T5 门禁 4 证据为准。
- 下一步（T7 之前先写计划并提交 git）：项目绑定、设置页、启停策略细化、重载/关闭/外部修改冲突、复杂设置；之后 T8（06）、T9（FINAL 独立审计/批准合入 main/本机验收）。

## 9. 工程交接索引（2026-12-23 补充）

> 用途：T6 完成后接手、或进入 T7 时快速定位代码/契约/测试/证据。各切片结果文档末尾均有“工程交接注记”，给出该切片代码落点、不变量、复现命令与注意点；本节只做总索引。

- **当前状态**：T6-1..T6-5 完成并固定 SHA 归档；T7 总计划 `t7-05-project-binding-settings-plan.md` 已提交；**T7-1 项目绑定提示通道已完成**（`t7-1-project-binding.md`），**T7-2 设置与持久化尚未开始**；未合并 `main`、未发布、DSH 关闭、终端默认仍关闭。
- **按主题找代码**：
  - 安全头/origin/项目提示契约：`packages/contracts/terminal-origin.ts`、`terminal-binding.ts`、`terminal.ts`；Shell 壳与 Vite：`plugins/terminal/ui/terminal-frame.tsx`、`plugins/terminal/client.tsx`、`apps/shell/vite.config.ts`、`apps/terminal/vite.config.ts`。
  - Host 接口/控制器/启动：`plugins/terminal/host/terminal-extension.ts`、`terminal-console.ts`、`terminal-wire.ts`、`terminal-startup.ts`、`apps/server/src/{startup-args.ts,server.ts,main.ts,local-host-extensions.ts}`。
  - 终端页：`apps/terminal/src/{App.tsx,terminal-client.ts,terminal-input.ts,xterm-controller.ts,components/*,styles.css}`。
  - Shell 守卫/面板白名单：`apps/shell/src/capabilities/{terminal-guard.ts,registry.ts,bottom-panels.ts}`、`apps/shell/src/components/dock/{BottomDock.tsx,BottomPanelContent.tsx}`。
  - 开发启动器：`tools/dev/{v01-config.mjs,v01-launcher.mjs}`。
- **按层次跑测试**：
  - 纯/静态：`tests/spikes/terminal/contracts/*.test.mjs`（排除本机 Node 版本固定断言 `terminal-native-owner.test.mjs`）、`tests/spikes/terminal/ui/{terminal-client,terminal-input,t6-3-terminal-ui-static,t6-4-terminal-lifecycle-static,t7-1-project-binding-static}.test.mjs`、`tests/spikes/terminal/security/t6-5-log-storage-scan.test.mjs`、`tests/suites/156-ui-f04-02-bottom-panel.test.ts`。
  - 真实进程：`tests/native/terminal-host-extension-process.test.mjs`（需先 `node tools/build-terminal-launcher-native.mjs`）。
  - 真实 Chrome：`tests/spikes/terminal/security/t6-1-terminal-surface-browser.mjs`、`tests/spikes/terminal/ui/{t6-3-terminal-ui-browser,t6-4-terminal-lifecycle-browser,t7-1-project-binding-browser}.mjs`、`tests/spikes/terminal/security/t6-5-t13-render-browser.mjs`（均需 `SPIKE_CHROME`、`SPIKE_EVIDENCE`）。
  - 165 生命周期：`tools/browser/run-ui-f06-03a-lifecycle.ps1`（Windows PowerShell 5.1 + `GITHUB_*`/`RUNNER_TEMP`；跑前清理 `apps/shell/**/__lifecycle_fixture.*`）。
  - 全量：`npm run test:p0`（本机设 `TEMP/TMP/TMPDIR` 为 Windows 临时目录）；类型/构建：`npm run typecheck`、`typecheck:apps`、`npm --prefix apps/terminal run typecheck`、`build:shell`、`build:terminal`、`git diff --check`。
- **证据约定**：每个切片的 `*-verification/` 保留 `red-first.tap`、通过 TAP、Chrome summary/stdout、`gates.txt`、`p0-excerpts.txt`；固定实现 SHA 记录在结果文档头部与验证表中；首败/缺陷（如 T6-5 大输出、T7-1 上下文重建、CI #14）必须保留并在文档说明。
- **继续 T7 前读三份**：`t7-05-project-binding-settings-plan.md`（特别是 §3.2 设置契约与 §6 既有测试等价影响、§9 执行状态）、`t7-1-project-binding.md` §8、`t6-5-security-closeout.md` §8（扫描规则与唯一待开放例外）。
- **红线复述**：不改安全头/审批/权限/CSP（除已记录的最小 `style-src` 放宽）；不加 `postMessage`/存储/日志；不默认启用、不合并 `main`、不发布；每切片先写并提交计划。
