# T5 门禁 5：01C/03D 安全表面 G-TERM 方案 A 威胁模型与负对照

日期：2026-12-22
分支：`wip/terminal-t5-03-closure-20261219`
固定提交：`f8822afa7a3acb452fe27b7cc65cc3825efb1831`（负对照夹具/测试/工作流）
状态：**威胁模型已冻结（供 04 UI 按此实现）；负对照本地 + CI PASS；生产终端路由仍未开放，DSH 关闭，未发布**

## 1. 决策与范围

产品负责人已裁决 **G-TERM 方案 A**（记录于 `docs/evidence/terminal/02-pre.md` §2 的 A 选项，2026-12-22 复述）：

- 保留底部 Dock 内嵌终端 UX；
- 终端渲染页放在**独立的 loopback origin**（与 Shell 不同端口/origin，或由后续 04 采用同等或更强的独立 origin）；
- Shell 是**第一方可信父页面**，只允许经审计的随包 Shell 代码；不允许不可信第三方脚本进入 Shell；
- Shell 不持有终端令牌/会话能力，**不提供通用 postMessage/input 桥**；
- 严格 origin/frame 策略：终端页只允许被精确的 Shell origin 以 frame 嵌入，其他来源一律被浏览器拒绝；终端 API 只接受终端自身 origin 的 same-origin 请求；
- 每次新建会话仍需可信本机一次性审批（03D/gate 4 已实现并实测）。

方案 A 明确**接受**的残余风险：受信第一方父页面本身被攻陷/存在恶意脚本时，能移动、遮挡、替换终端 iframe 或伪造提示（UI redress / 点击劫持 / 社会工程）。因此本方案**不宣称**通过“敌对父页面”威胁模型，也不把 iframe/DOM 隔离等同于可信输入隔离；若未来要支持不受信第三方脚本，必须停止并改用隔离架构（方案 C 方向），不能沿用本威胁模型。

本门禁是 03 收口前的**威胁模型 + 可执行负对照**，不包含 04 生产 UI/路由实现，不改动 `main`、不发布、不启用 DSH、不开放终端路由。

## 2. 资产与信任边界

| 资产 | 说明 |
| --- | --- |
| A1 OS 执行能力 | CMD / PowerShell 5.1 进程，以当前 Windows 用户权限运行；非沙箱，可访问项目外文件与网络 |
| A2 终端输入/输出 | 用户按键字节与 VT 输出（可能包含敏感信息） |
| A3 终端令牌与每会话能力 | 终端页 bootstrap 令牌、创建会话后获得的一次性绑定能力（client/project/root/profile/generation） |
| A4 项目根与审批权威 | 已授权项目根身份、root grant、一次性可信审批结果 |
| A5 Host 会话记录与原生资源 | sessionId/generation、Job Object 句柄、owner/worker 进程控制 |
| A6 父启动器 IPC | 控制台 `TRUST <码>` / `DENY` 通道；与终端审批弹窗分离 |
| A7 既有 Host 安全边界 | loopback 绑定、Origin/Sec-Fetch/Token 校验、项目权限撤销 |

信任边界与参与者：

- **B1 跨 origin 网页/其他标签页/不可信嵌入方**：不能读终端 origin 的 DOM、存储、URL，也不能冒充终端 origin 调 API。
- **B2 第一方 Shell 父页面（受信但非沙箱）**：被产品假设为可信随包代码；可能被恶意脚本注入，此时视为“受信父页面被攻陷”，对应上文已接受残余风险与凭据隔离要求（Shell 不应拿到终端凭据）。
- **B3 终端 origin 服务（Host）**：受信服务端；浏览器 origin 隔离 + Host 授权共同生效；origin 分离**不等于**独立 OS 进程或权限沙箱。
- **B4 本机同用户进程/调试器/恶意软件/浏览器扩展**：不在本威胁模型防护范围；由 OS 账户与端点安全负责。
- **B5 AI/DSH 工具通道**：终端不注册给 AI/DSH，不转发输入/输出；DSH 保持关闭。
- **B6 不受信第三方插件**：按产品假设不允许运行在 Shell 渲染进程内；插件 manifest 权限**不是**安全边界。若将来放开，必须重新做安全决策并改为独立沙箱架构。

## 3. 威胁表（含缓解与负对照映射）

| # | 威胁 | 敌手/路径 | 缓解（04 必须保持） | 负对照证据 |
| --- | --- | --- | --- | --- |
| T01 | 跨 origin 读取终端 DOM/位置/凭据 | B1 任意网页嵌入或打开终端 origin | SOP 跨 origin 不可读 `contentDocument`/`location`；终端页 `Cross-Origin-Opener-Policy: same-origin`、`Cross-Origin-Resource-Policy: same-origin`、`nosniff`；无 ACAO | 纯策略 A01；浏览器 case 1/3（`contentDocument===null`、`SecurityError`、Shell 页面无 token） |
| T02 | 跨 origin 直接取 bootstrap 令牌 | B1 用 CORS `fetch` / 表单 / 顶层导航请求 `/bootstrap` | bootstrap 仅接受 `Sec-Fetch-Site: same-origin` 且返回无 CORS 头；令牌不进 URL/HTML/静态 JS，只在终端帧同源闭包中持有；`Referrer-Policy: no-referrer`、`Cache-Control: no-store` | 纯策略 A02/A05；浏览器 case 4（`blocked:TypeError` 且服务端记录 `same-site` 拒绝） |
| T03 | 受信 Shell 拿到泄露的令牌/能力后跨 origin 写入 | B2 受信父页面被注入脚本（凭据侧信道泄露给 Shell） | 终端写接口要求 `Origin` **精确等于** 终端 origin、`Sec-Fetch-Site: same-origin`、正确 token + 能力；即使凭据泄露，Shell origin 的请求仍被服务端拒绝、无 CORS 预检放行 | 纯策略 A04（6 组拒绝 + 写入计数 0）；浏览器 case 5（`blocked`，服务端拒绝 `Origin=shellOrigin`，`writes` 保持 1） |
| T04 | 不可信页面以 iframe 嵌入终端（点击劫持/覆盖/窃取输入） | B1 第三方 origin 或恶意页面 | 终端响应 `Content-Security-Policy` 的 `frame-ancestors` **只列精确 Shell origin**（无 `*`、无通配端口）；**不使用** `X-Frame-Options: DENY`（那会挡掉方案 A 的合法 Dock 嵌入）；Shell 自身 `frame-ancestors 'none'`、`X-Frame-Options: DENY` | 纯策略 A01/A05；浏览器 case 7/8（合法 Shell 嵌入完成 create/write；不可信 origin 嵌入被 CSP 拒绝，出现 `frame-ancestors` 浏览器安全日志与 `ERR_BLOCKED_BY_RESPONSE`，被拒帧不请求终端脚本） |
| T05 | 通用 postMessage/写入桥被滥用 | B1/B2 任意脚本 postMessage 向终端帧发送 write/resize/interrupt/close | 禁止实现任何 message 写入桥；终端脚本不注册 `message` 监听、不调用 `postMessage`；命令输入只能走终端 origin 自己的 same-origin fetch/受控通道 | 纯策略 A05（静态检查）；浏览器 case 6（父页面发 5 类消息后写入计数不变） |
| T06 | 浏览器缓存/Referer/URL 泄露凭据 | 历史记录、日志、跨站引用 | 令牌不进入 URL；`Cache-Control: no-store`、`Referrer-Policy: no-referrer`；令牌只由 same-origin bootstrap 响应返回并只存内存闭包；页面无内联脚本/无远程脚本/CDN | 纯策略 A01/A05；浏览器 case 1/7；静态 CSP `script-src 'self'` |
| T07 | 终端响应头被放宽（关掉 frame-ancestors、加回 XFO DENY 或 ACAO） | 后续实现/回归误改 | 04 必须把精确头写死并经测试锁定：`default-src 'none'; script-src 'self'; connect-src 'self'; frame-ancestors <精确 Shell origin>; base-uri 'none'; form-action 'none'` | 纯策略 A01（逐字符断言）；浏览器 case 7（实时响应头） |
| T08 | 伪造/重放审批创建会话 | B1 重放旧响应、B2 伪造 renderer 审批标志 | 审批由 Node 侧可信端口注入，不来自 renderer；一次性、绑定 project/profile/client/root，过期拒绝，创建后立即消费；重放 `/create` 被拒 | 纯策略 A03；既有 03D 审批/生命周期测试；gate 4 人工实测 |
| T09 | 父提示（AI personal mode）与终端审批弹窗相互顶替/串扰 | B2 用 `TRUST <码>` 冒充满终端审批，或反过来 | 两套独立通道、独立一次性随机码、独立对话框与返回值；关闭确认粘性拒绝；终端关闭等待真实结算；跨 Host 互不串扰 | `t5-03-gate4-local-approval-parent-ipc.md` §5/§6.1（自动化 20 例 + 8 例人工实测 PASS） |
| T10 | renderer 传入 executable/cwd/env/PID/approval flag | B1/B2 调用扩展路由 | Host 只接受白名单 profileId/projectId/operationId；根目录从既有 ProjectRuntime/rootToken 解析并复核；子进程环境从最小允许列表构造；不接收任意路径/可执行文件 | 既有 02A/02B/03B/03D 契约测试及 H02 迁移证据；04 不得放宽 |
| T11 | 子进程逃逸/孤儿进程/宿主硬杀残留 | B2 崩溃注入、外部强杀 | 创建期原生 Job 绑定 + 保留原始 HANDLE，成员确认后才 resume；只信 Job/原生句柄不认 PID；终止走 `TerminateJobObject`；独立于 runner Job 的实测 | `t5-03-gate3-sandbox-package.md`（沙盒 PASS，硬杀后 80 ms 清空） |
| T12 | 输入洪泛/背压/时钟异常 | B2 快速写入或系统时钟异常 | Host 侧输入字节令牌桶（突发 64 KiB、补给 4 KiB/s、累计 8 MiB），时钟异常/倒退粘性 fail-closed；整帧拒绝不扣令牌；credit 只证明 IPC 派发不证明 shell 已读 | `t5-03-input-budget.md`（17 例含真实阻塞 PS5.1） |
| T13 | 终端输出被当作 HTML/自动链接/OSC52 剪贴板执行 | B1 恶意命令输出 | xterm 只按终端数据渲染；CSP `default-src 'none'`；禁止 `innerHTML`、远程脚本/CDN、自动打开链接、OSC52 自动剪贴板；输出/输入不写日志、不持久化、不送 AI/DSH | 本门禁锁定静态 csp/无远程脚本约束；**04 UI 落地后必须补 DOM/行为级负对照**（列在 §6） |
| T14 | 其他本机网站/端口扫描访问 loopback 终端服务 | B1 恶意网页向 `127.0.0.1` 其他端口发请求 | 只绑定 loopback；严格校验 `Host` 为精确 loopback host:port；所有敏感端点校验 Origin/Sec-Fetch-Site/same-origin；无 ACAO；无通配 frame | 纯策略 A01/A02（错误 Host/跨站/same-site 均 403）；既有 `origin-boundary.test.mjs` |
| T15 | 受信 Shell 页面被攻陷后操纵 Dock UI（覆盖/移动/伪造终端） | B2 供应链或同源注入 | 无法在浏览器层完全阻止受信父页面的 UI redress；缓解：只允许经审计随包代码、无第三方脚本/远程 JS/CDN、CSP 限制脚本源、终端凭据不在 Shell、交互审批提示包含项目/配置/OS 账户警示 | **残余风险 R1（产品已接受）**；不作敌对父页面隔离宣称 |
| T16 | 第三方/不受信插件借终端能力执行命令 | 非受信插件同进程 | 明确产品假设：仅第一方可信随包插件；manifest 权限不构成安全边界；若未来支持第三方插件，必须改隔离架构（方案 C），本威胁模型失效 | 文档约束 + 04 激活门禁；不声称已实现插件隔离 |

## 4. 残余风险（产品已明确接受，不得在后续文档中反悔式隐去）

- **R1 受信父页面 UI redress**：恶意脚本若已运行在 Shell origin 内，可在 Dock 上覆盖/挪动 iframe、伪造审批外观、诱导用户确认；这不是 iframe/独立 origin 能防的。方案 A 接受该风险，前提是 Shell 只运行经审计的第一方随包代码且不引入第三方/远程脚本。不得宣称“已通过敌对父页面测试”。
- **R2 同 Windows 用户的本机威胁**：同账户进程、调试器、恶意软件可读进程内存/键盘/文件；非浏览器边界可防。终端 shell 以完整用户权限运行，项目目录不是 OS 沙箱，网络也不受限。
- **R3 origin 隔离不等于进程/权限隔离**：终端 origin 与 Shell origin 可能由同一 Host 进程或同用户进程提供；它隔离的是浏览器 DOM/存储/凭据与 HTTP 授权，不隔离 OS 权限。
- **R4 浏览器实现依赖**：`frame-ancestors`、SOP、COOP/CORP 由浏览器执行；旧版/被篡改浏览器或恶意扩展可能削弱。04/06 必须在支持基线内用真实浏览器复验。
- **R5 无 SharedArrayBuffer/跨源隔离宣称**：本方案只依赖 SOP/CSP/Origin 校验，不宣称 `crossOriginIsolated`，也不引入 COEP 等破坏现有 Shell 资源的策略。

## 5. 负对照与证据（固定提交 `f8822afa`）

夹具与测试（均为惰性夹具，不启动 shell、不接触生产端点；刻意实现“最小正确策略”以便回归能失败）：

- `tests/spikes/terminal/security/surface-a-fixture.mjs`：两个 loopback origin（终端/受信 Shell）+ 一个不可信 origin；精确 `frame-ancestors` 允许列表、same-origin-only bootstrap、终端 origin-only create/write、一次性审批与能力、无 CORS、无 message 桥。Shell 夹具故意在 CSP 里允许 `connect-src` 到终端 origin，使跨 origin 攻击真正到达服务端并被服务端拒绝（不靠 Shell 自身 CSP 掩盖）。
- `tests/spikes/terminal/security/surface-a-policy.test.mjs`：5 个 `node:test` 用例（A01–A05）。
- `tests/spikes/terminal/security/surface-a-browser.mjs`：真实 Chrome 无头模式 8 个负对照用例，使用仓库既有 CDP 辅助，不新增依赖。
- `.github/workflows/terminal-t5-gate5-surface-a.yml`：在 `wip/terminal-t5-03-closure-20261219` 与手动触发下运行以上两项并保留原始证据 artifact。

本机实测（提交 `f8822afa` 固定树，Windows 11 x64 build 26200，Chrome 159.0.8154.60）：

- 纯策略：`node --experimental-strip-types --test tests/spikes/terminal/security/surface-a-policy.test.mjs` → **5/5 PASS**；原始 TAP 存 `docs/evidence/terminal/t5-03-gate5-surface-a-local/policy.tap`。
- 真实浏览器：8/8 PASS（`surface-a-summary.json`、`surface-a-framing-diagnostics.json` 同目录）。关键观察：
  - 合法 Shell 嵌入终端帧后，终端帧自己完成 `/bootstrap` → `/create` → `/write`，`created=1, writes=1`；
  - 跨 origin 读取 `contentDocument===null`、`location.href` 抛 `SecurityError`；
  - Shell 跨 origin 取 bootstrap 返回 `blocked:TypeError`，服务端记录 `same-site` 拒绝；
  - 故意泄露 token+capability 后 Shell 写请求被拒（服务端记录 `OPTIONS /write Origin=shellOrigin accepted=false`，`writes` 保持 1）；
  - 5 类 `postMessage` 注入后 `writes` 不变；
  - 不可信 origin 嵌入 `/evil-probe`：导航到达服务端返回带精确 `frame-ancestors` 的 200 响应头，但浏览器以 `Framing '…' violates … "frame-ancestors http://127.0.0.1:…"` + `net::ERR_BLOCKED_BY_RESPONSE` 拒绝，被拒帧未请求 `/terminal-client.js?evil-probe=1`。

CI（GitHub Actions）：
- run `50856495432`（`f8822afa…`，job `windows-surface-a`）结论 **success**（`2026-12-21T17:19:50Z` → `17:20:22Z`）；同次推送的 03B-B #170、H07/H08 #35 亦 success。
- **保留首败**：仅改文档的提交 `a2112b38…` 触发的 run `50856861489`（#2）在 step 6 “Real Chrome surface A negative controls” **failure**；公开 API 读取 job 日志返回 403（需仓库 admin），无法取得具体断言行；同脚本在本地连续 5 次运行全部 8/8 通过，代码相对 `f8822afa` 无变化，判定为 CI 冷启动/多标签时序类偶发。按“不改断言、只加固环境等待与现场记录”处理：冷启动 CDP 等待 10s→30s、标签页 `Page.bringToFront`、框定诊断等待 4s→12s、失败时也写出 `surface-a-summary.json`（含 `failedCase` 与事件）——提交 `d6a2e83d…`。加固后 run `50934395441`（#3，`d6a2e83d…`）结论 **success**，同次 03B-B #172、H07/H08 #37 success，03C-B1 #167 见 GitHub 运行列表。
- 结论：负对照断言从未放宽；`f8822afa` 与本文件所在提交均保留首败/失败记录，后续以 `d6a2e83d…` 的绿色运行作为 CI 证据。

## 6. 04/06 生产实现必须遵守的约束（激活前复验）

1. 终端渲染页必须由**独立于 Shell origin 的 loopback origin** 提供（不同端口或更强隔离）；不得把终端控制器/令牌塞回 Shell 同源页面或共享 localStorage。
2. 终端响应必须带精确 `frame-ancestors <Shell origin>` 的 CSP（无通配）、`COOP: same-origin`、`CORP: same-origin`、`nosniff`、`Cache-Control: no-store`、`Referrer-Policy: no-referrer`，且**不得**设置 `X-Frame-Options: DENY`（会破坏合法 Dock 嵌入）；Shell 响应保持 `frame-ancestors 'none'` 与 `X-Frame-Options: DENY`。
3. 终端令牌与每会话能力只在终端 origin 的 JS 闭包内；Shell 侧无终端令牌、无通用 postMessage 写入桥、无 `innerHTML` 终端输出渲染、无 OSC52 自动剪贴板/自动链接、无远程脚本/CDN。
4. 终端 API 服务端继续独立校验 `Origin` 精确匹配终端 origin、`Sec-Fetch-Site: same-origin`、token/能力、Profile/项目根权威；不得仅依赖 Shell 的 CSP。
5. 04 落地时把本文件的 T01–T15 映射到生产端点的真实浏览器测试；若选择退回同源实现、加 postMessage 桥、或允许第三方脚本，**停止激活并重新裁决**。
6. 04 UI 落地后必须补 T13 的 DOM/行为级负对照（xterm 输出含 `<script>`/HTML、OSC52、自动链接、超长输出/内存上限），并连同 04 自身门禁复核。

## 7. 边界与后续

- 本门禁只冻结威胁模型并给出惰性夹具负对照；**生产终端路由/启动装配仍未开放**，`main` 未动，未发布，DSH 关闭。
- 未做屏幕录制/人工渗透；CI 为合成夹具与真实 Chrome，不是对真实生产 UI 的证明。
- T5「03 收口」：五项门禁 + 03 收口汇总全部完成（见 `t5-03-closure-summary.md`）。
- 之后是 T6（04 UI，xterm；按本威胁模型实现）→ T7（05）→ T8（06）→ T9（FINAL）。
