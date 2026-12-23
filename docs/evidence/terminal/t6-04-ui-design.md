# T6（04 UI）终端界面设计文档（需求整理 · 已确认）

日期：2026-12-22
分支：`wip/terminal-t5-03-closure-20261219`（基线 `774b37b6`，T5/03 收口已完成）
文档性质：**需求与设计整理**；用户于 2026-12-22 确认「都同意开发」，§11 六项均按建议默认采用，进入实现切片。
状态：**设计已确认；T6-0 实现 PRE 见 `docs/evidence/terminal/t6-0-implementation-pre.md`（冻结端口/origin、Host wire 契约、错误码、文件与测试清单）；生产路由仍默认关闭，未合并 `main`、未发布、DSH 关闭。**

依据：`docs/evidence/terminal/pre.md` §3–§5（04 范围）、`01c-security.md`、`02-pre.md` §2（方案 A）、`t5-03-gate5-surface-a-threat-model.md`（T01–T16、R1–R5、§6 六条约束）、`t5-03-closure-summary.md`，以及现有 Shell/Dock/插件运行时代码。

## 1. 目标与范围

### 1.1 目标

在底部 Dock 提供可实际使用的内置终端插件：

- 支持 Windows CMD 与 Windows PowerShell 5.1 的真实交互终端（PS7 仅在 Host 检测到已安装时列出，不承诺首版）。
- xterm 渲染 VT/ANSI、Unicode/中文/IME、resize、Ctrl+C；真实输入输出走 Host 侧已完成的原生 PTY 链路。
- 新会话必须经本机可信审批（已有原生对话框）；不使用 renderer 自称批准。
- 会话由 Host 持有，不因 Dock 折叠、切换页面、切换 Tab 而终止。
- 灰白风格、可见快捷键、在较小 Dock 高度/宽度下仍可操作。

### 1.2 T6 范围内（In scope）

1. 终端渲染页（独立 loopback origin）与 Shell Dock 的嵌入壳。
2. 终端最小 Host 路由/会话控制器装配（在既有 `terminal-approval-gate`、`session-supervisor`、`windows-pty`、`windows-owner` 之上接线；**默认关闭，显式开发开关才启用**）。
3. xterm 界面：会话标签/列表、新建/选择/切换、关闭、中断、等待审批/失败/退出状态。
4. 折叠/导航后的重新进入与重新接入；停用守卫提示；撤销/主机关闭等错误反馈。
5. 安全负对照（含 T13 DOM/行为级）、真实 Chrome/Windows 测试、文档与 CI。

### 1.3 不在 T6 范围（Out of scope / 后续）

- T7（05）：项目绑定设置页、启停策略细化、重载/关闭/外部修改冲突、复杂设置。
- T8（06）/ T9（FINAL）：完整 Host/Chrome/Windows 集成、发布审计、批准合入、本机最终验收。
- 分屏、最大化、多窗格布局（除非复用现有通用布局且验收确实需要，不为终端改 Core Dock）。
- 命令补全、AI 执行工具、命令历史解析、远程/SSH、Git Bash/WSL/Linux/macOS、PS7 验证（仅“检测到才列出”）。
- 第三方不受信插件、敌对父页面隔离（方案 A 明确不做，见 §2.2）。
- 生产默认启用：T6 结束时终端仍不默认激活，最终激活由后续批准决定。

## 2. 不可违反的硬约束

### 2.1 方案 A 安全边界（来自门禁 5 威胁模型）

1. **独立 loopback origin**：终端页面（HTML/JS/样式）与 Shell（5178 或发布端口）不同源；不得把终端页塞回 Shell 同源，不得共享 localStorage/cookie/令牌。
2. **Shell 侧零凭据**：终端 bootstrap 令牌、会话 capability 只在终端 origin 的 JS 闭包内；Shell 的 HTML/JS/DOM/存储里不得出现令牌或终端凭据；终端 iframe URL 不带令牌/capability。
3. **无通用 bridge**：Shell 与终端页之间**不使用 `postMessage` 传输命令、输入、输出、令牌或控制指令**；终端页不注册 `message` 监听；不提供 `window.parent` 写桥。
4. **精确 frame 策略**：终端响应必须带精确 `frame-ancestors <Shell origin>` 的 CSP（无通配）；**不加 `X-Frame-Options: DENY`**（会破坏合法 Dock 嵌入）；Shell 自身保持 `frame-ancestors 'none'` + `X-Frame-Options: DENY`，如设置 `frame-src` 只允许精确的终端 origin（无通配）；终端页另带 `Cross-Origin-Opener-Policy: same-origin`、`Cross-Origin-Resource-Policy: same-origin`、`X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer`、`Cache-Control: no-store`。
5. **服务端独立校验**：终端 API 必须校验 `Origin` 精确等于终端 origin、`Sec-Fetch-Site: same-origin`、有效 bootstrap 令牌与会话 capability；**不依赖 Shell 自己的 CSP**；响应无 CORS 许可；错误 Host 一律 403。
6. **不可信嵌入方被拒**：非精确 Shell origin 嵌入终端页必须被浏览器以 `frame-ancestors` 拒绝并留下安全日志，且不加载终端脚本；测试不得只看“取不到 DOM”。
7. **无远程脚本与危险渲染**：CSP `default-src 'none'; script-src 'self'; connect-src 'self'`；无 CDN、无内联脚本、无 `eval`；xterm 只把输出当终端数据，禁止 `innerHTML`、DOM 注入、自动打开链接（不引入 WebLinksAddon 等自动链接插件）、OSC52 自动读写剪贴板。
8. **审批只在 Host/本机**：渲染页只能发起 create 意图并观察状态/pending；批准只能来自 Host 原生对话框/可信本机通道；拒绝、取消、超时、重复请求、不可用一律 fail-closed。
9. **无隐式执行**：插件启用、页面加载、项目切换、Dock 展开、刷新、恢复都不得自动新建会话或自动重放写/中断/关闭。
10. **不接 AI/DSH**：终端不注册 AI/工具能力，不向 AI/DSH 转发输入输出，AI/DSH 不能触发终端执行；DSH 保持关闭。
11. **不落盘敏感内容**：命令、输入、输出、cwd、路径、凭据不进日志、不写工作区快照、不进诊断历史；诊断只允许会话数、状态码、耗时等脱敏字段。

### 2.2 已接受的残余风险与非宣称

- 方案 A 假设 **Shell 是第一方可信父页面**：Shell 自身被注入恶意脚本时，仍可在 Dock 上覆盖/挪动/伪造终端 UI 或进行社会工程（R1，产品已接受）。本设计不宣称能防止恶意受信父页面，也不做“敌对父页面隔离”测试。
- 同 Windows 用户的本机进程/调试器/恶意软件不在防护范围（R2）。
- 终端 shell 以当前用户权限运行，项目目录不是文件系统或网络沙箱（R3）。
- 若未来要支持第三方不受信插件，必须停止并改独立沙箱架构，本设计失效。

### 2.3 仓库结构约束

- **不改 Core Dock 业务分支**：复用 `BottomDock`、`workspace.bottom-panel` 能力、`BottomPanelCapability.render`、Dock 折叠/高度/Tab 机制；终端只作为一个 provider。
- **业务状态不绑 React 视图生命周期**：Host 持有真实会话；终端页控制器持有连接/缓冲；Dock 折叠/页面切换只影响展示，不杀会话。
- **不改 AI/项目/存储既有契约与行为**；旧 P0、AI、项目权限、launcher、release 测试必须继续通过。

## 3. 用户与核心场景

### 3.1 角色

- **普通用户**：在项目工作台开发/调试，需要本机 CMD/PS5.1 终端。
- **测试者/审计者**：验证安全边界、审批、失败清理、恢复行为。

### 3.2 关键场景

1. **首次启用**：插件管理页看到「终端」（默认关闭）→ 打开 → Dock 出现「终端」Tab；此时**不自动创建**任何会话。
2. **新建会话**：在终端面板点「新建终端」→ 选项目（默认当前项目）与配置（CMD / PowerShell 5.1）→ 本机弹出审批对话框（项目/配置/当前 OS 账户/风险警示）→ 用户点「允许本次启动」→ 会话启动并可输入。
3. **拒绝/取消/超时**：审批被拒/取消/关闭/超时（约 60 秒）→ 不启动，面板给出明确失败原因；不自动重试。
4. **多会话**：同一面板多个会话并存，各自独立标签；切换标签不中断后台会话。
5. **折叠/切页面**：折叠 Dock 或去其他页面再回来 → 会话仍在运行；重新进入能重新接入，连接有缺口时明确提示（不声称屏幕逐字节还原，也不自动重放命令）。
6. **中断与结束**：Ctrl+C 发送中断到终端（不退出应用）；点「结束会话」关闭该会话；关闭后拒绝输入，状态清晰。
7. **停用插件**：有等待审批/启动中/运行中/关闭中会话时，停用被拒绝并提示先处理；没有会话时停用成功；未知状态 fail-closed；停用不是强杀后门。
8. **权限撤销/主机异常**：项目根被撤销/失效，Host 关闭对应会话并在界面显示原因；Host 关闭后界面显示不可用；清理未确认时显示固定诊断（需重启），不假装已释放。

## 4. 信息架构与界面设计

### 4.1 总体结构（单 provider + 内部 iframe）

```
Shell（可信第一方，origin S，如 http://127.0.0.1:5178）
 └─ BottomDock（现有，不改业务分支）
     └─ BottomPanelCapability "weavespace.terminal:terminal"（标题「终端」）
         └─ TerminalFrame（本插件的最小 React 壳：仅 iframe，无终端按钮/无桥）
             └─ <iframe src="<terminal origin T>/...">  ← 独立 loopback origin
                 └─ 终端页（xterm + 会话栏 + 新建/关闭/中断，全在 T 内）
                     └─ same-origin fetch → Host 终端 API（Origin=T）
```

要点：

- Shell 侧只有 Dock 现有 Tab 与一个 iframe；**所有终端控件放在 iframe 内**，因此 Shell 不需要向终端发送“新建/关闭/切换”消息，也不存在 postMessage 写桥。
- Dock 折叠、拖动高度通过 CSS 布局改变 iframe 尺寸；终端页内部用 `ResizeObserver` + xterm `FitAddon` 自适应并把自己的 cols/rows 上报给 Host，不需要父页面消息。
- iframe 只设置必要的 `title` 与来源，不传递任何令牌；不启用把终端 origin 暴露给父页面的属性。

### 4.2 终端页布局

```
┌─ 会话栏（高约 32px，灰白）─────────────────────────────────┐
│ [会话 1 · PowerShell 5.1 · 项目A ●] [会话 2 · CMD ×]  [+ 新建] │
│                                                   [中断] [结束] │
├─ 终端视口（xterm，占据全部剩余高度，可滚动）─────────────────┤
│ PS C:\project> _                                              │
└──────────────────────────────────────────────────────────────┘
```

- 选中会话的标签高亮；状态用文字/小圆点（运行中/等待审批/启动中/关闭中/已结束/失败），不只靠颜色区分。
- 会话栏在窄宽度时可横向滚动或折叠为下拉选择；高度很小时优先保留视口与「新建/结束」入口。
- 终端页内所有按钮为普通可聚焦按钮，带 `aria-label` / 可见文字，颜色对比满足可读性；焦点环明显。
- 终端视口使用等宽字体与浅色主题；选中文本有清晰背景；`xterm` 的 `cursorBlink` 等可选设置不强制动画。

### 4.3 空态与状态提示（全部中文、直白）

| 状态 | 展示 |
| --- | --- |
| 无会话 | 说明文字 + 「新建终端」按钮 + 可见快捷键提示 |
| 终端不可用 | 具体原因：非支持 Windows/无原生启动器/启动支持不满足（build < 26100）/未启用终端服务 等；不显示无意义重试 |
| 等待本机审批 | 标签显示「等待本机确认」，提示用户查看本机弹出的审批对话框；可取消（取消即请求拒绝/关闭该 pending 记录，不留下悬挂） |
| 启动中 | 标签显示「启动中」，输入区禁用并说明 |
| 运行中 | 正常输入；背压/写入未被接受时在状态栏短暂提示「输入过于频繁，已限制」并保留输入安全（不假装成功） |
| 已关闭/已退出 | 显示「会话已结束」，保留有限只读输出（如有），不再接受输入；可关闭标签 |
| 已失败 | 显示错误码/中文原因；不自动重建；可移除标签 |
| 连接缺口 | 重新接入后显示「连接中断期间可能有输出未显示」之类的固定提示，不声称完整还原 |
| 清理未确认 | 显式警告：终端清理未确认，需要重启 Host/应用；不显示“已释放” |
| 项目授权失效 | 显示「项目已不可用/授权已撤销，会话已关闭」，禁止继续写入 |

## 5. 功能需求清单（FR）

- **FR-01 插件启停与偏好**
  - 终端插件默认关闭（现有 `activate: false` 与偏好覆盖保留）；仅当用户显式启用后 Dock 才出现「终端」Tab。
  - 启用/停用走现有插件管理页与偏好存储（`weavespace.terminal` 扩展偏好），不新增偏好 key 语义；不把偏好当执行权限。
  - 任何启用/页面加载都不自动创建会话。
- **FR-02 Dock 嵌入与外壳**
  - 以单个 `workspace.bottom-panel` provider 注册（`WORKBENCH_PANEL_IDENTITIES.terminal`），不改 `MAX_BOTTOM_PANELS`、不改 `BottomDock` 业务分支。
  - Shell 壳只渲染 iframe；不得在 Shell 侧读取终端 DOM、令牌或调用终端 API。
  - 现有针对“终端插件当前仅惰性占位”的测试（`terminal-registry.test.mjs` 的 P02/R 项、浏览器 165 中 `终端执行功能尚未开放` 文案断言等）在 T6 实现时按新行为更新，但必须保留等价安全断言（默认关闭、启用需显式偏好、无隐性执行）；不得直接删测试。
- **FR-03 新建会话（意图 → 本机审批 → 会话）**
  - 终端页「新建终端」打开选择面板：项目下拉（只列出 Host 判定可用的授权项目；T6 约束：跨 origin 无当前项目信道，默认选中列表第一项并要求用户确认/可更改，见 `t6-0-implementation-pre.md` §6）与配置下拉（由 Host 返回可用配置：T6 为 `cmd`、`windows-powershell-5.1`；`powershell-7` 因本机审批模块当前只支持前两者，T6 不提供，仅保留契约类型，见 `t6-0-implementation-pre.md` §6）。
  - 不提供自由输入可执行文件、cwd、环境变量、参数、PID、owner 或审批标志。
  - 每次点击生成新的 `operationId`；同类操作进行中禁用重复点击，避免重复创建。
  - 提交 `create` 意图后进入 `pendingApproval`；Host 走既有 `terminal-local-approval` 原生对话框（gate 4 已验证），UI 不能自行批准。
  - 批准后转 `starting` → `running`；拒绝/取消/关闭/超时/忙碌/不可用转为明确失败并清理记录；不自动重试。
- **FR-04 会话列表与切换**
  - 支持多会话（遵循 Host 上限；初始建议沿用全 Host ≤8，UI 不做超出 Host 的假设）。
  - 每个标签/列表项展示：配置简称（CMD / PowerShell 5.1 / PowerShell 7）、项目显示名或短标识、状态；不显示根路径/令牌。
  - 切换会话只切换展示与输入目标，不影响后台会话运行；不同会话的输出严格隔离，不串流。
  - 标签可关闭（等价于请求 `close`）；已结束/失败会话可移除。
- **FR-05 xterm 交互**
  - 使用锁定版本 `@xterm/xterm` 与 `@xterm/addon-fit`（01A spike 验证候选 `5.5.0` / `0.10.0`；引入前按依赖准入做完整性/许可/审计，不升浮动版本）。
  - 输入：按键、粘贴、IME/中文输入转终端字节/文本发送；不做命令解析或本地执行。
  - 输出：按顺序渲染；仅接受有界帧/缓冲；超限/缺口按 Host 契约处理并提示。
  - resize：容器尺寸变化后用 FitAddon 计算 cols/rows，合法范围内（现行 `validSize`：cols 2–500，rows 2–200）并去抖上报；不发送非法尺寸。
  - 只读/未就绪状态：`pendingApproval`/`starting`/`closing`/已结束/断连时不允许输入或明确不发送。
- **FR-06 中断与结束**
  - 「中断」调用独立 interrupt 操作（零字节、不受输入预算令牌限制，具备最高可用性）；不依赖发送 Ctrl+C 字符；同时保留用户在终端里按 Ctrl+C 的正常语义（转中断）。
  - 「结束会话」请求 Host `close`；关闭期间禁用输入；只有 Host 报告 `released` 才显示已释放；`unconfirmed` 显示清理未确认诊断。
- **FR-07 折叠、切页与重新接入**
  - Dock 折叠/展开、拖动高度不杀会话；若组件保持挂载则保留 xterm 实例与视口，仅 resize。
  - 页面切换/Dock 卸载后返回：向 Host 拉取会话列表与状态；仍存活的会话可重新 attach；重新接入必须带序号/有界缓冲语义；若中途有输出缺口，界面明确提示可能丢失内容，不假装逐字节完整，不重放写/中断/关闭。
  - Host 重启/会话已结束时，不自动重建；仅显示为空态/历史会话不可恢复提示（V0.1 不做跨重启恢复）。
- **FR-08 权限与失败反馈**
  - 项目根授权被撤销/失效时，显示原因并更新会话状态；不再允许对已关闭会话操作。
  - Host 扩展不可用（404/501/503）、未启用终端服务、原生模块缺失、Windows build 不支持等情况给出一致的不可用文案。
  - 所有错误使用固定错误码 + 中文提示，不把原始异常堆栈/路径/内容展示给用户或写入日志。
- **FR-09 停用与关闭守卫**
  - 插件停用前查询/接收 Host 的终端活动快照（已有 `TerminalActivitySnapshot` / `canDeactivateTerminal`）：`pendingApprovals`、`starting`、`running`、`closing` 任一 >0 则拒绝，并提示先在终端面板结束会话；状态未知/请求失败 fail-closed 拒绝。
  - 不允许通过强制停用绕过 Host 准入；关闭 Host 时由 Host 自身关闭策略处理，UI 不得自行宣称清理完成。
- **FR-10 视觉、响应式与可访问性**
  - 灰白风格与现有 Shell 一致（复用现有 CSS 变量/中性色）；不新增高饱和主题。
  - 小尺寸：Dock 高度下限 88px 时仍能滚动查看会话栏与视口；宽度较窄时按钮不重叠、不溢出遮挡；焦点环可见；支持键盘 Tab 导航按钮。
  - 文本中文为主，错误/按钮文案可被测试稳定断言（`data-testid` 或语义角色可查，避免只靠样式）。
- **FR-11 偏好与持久化边界**
  - 仅持久化非敏感 UI 偏好：插件启用状态（现有）、可选的“上次选择的配置/profileId”（不含项目路径/命令/会话内容）。
  - 不持久化：会话列表/会话内容/输入输出/滚动缓冲/cwd/令牌/capability/审批状态；刷新或重启后不自动恢复执行。
- **FR-12 日志与诊断**
  - 仅允许记录脱敏事件：会话计数、状态迁移、错误码、耗时；不得含命令、按键字节、输出文本、项目路径、令牌、capability、对话框正文。
  - 诊断页不新增展示终端输入输出；屏幕/测试证据只用合成标记（如 `WS-T6-*`），不得录真实敏感内容。

## 6. 键盘与鼠标交互

| 操作 | 行为 | 说明 |
| --- | --- | --- |
| 点击终端视口 | 聚焦 xterm；按键送入终端 | 非聚焦时页面快捷键不截获 |
| `Ctrl+C`（终端聚焦，无选中文本或按终端惯例） | 发送中断到 shell（0x03 / interrupt） | 不退出应用、不关闭 Dock |
| `Ctrl+V` / `Shift+Insert`（终端聚焦） | 粘贴剪贴板内容（用户显式手势） | 不自动读取剪贴板；空/超长按输入规则处理 |
| `Ctrl+Shift+C` | 复制当前选中文本 | 无选中时不动作 |
| 点击「新建终端」 | 打开新建面板 | 纯点击/键盘可达，不设易与浏览器冲突的全局组合键 |
| 点击标签 | 切换会话 | 可用 Tab/Enter 操作 |
| 点击「中断」/「结束会话」 | 发送 interrupt / 请求 close | 发送中禁用并显示状态 |
| `Escape`（新建面板/下拉打开时） | 关闭浮层，不作用于终端 | 终端聚焦时按键原样送终端 |

不新增 Shell 全局快捷键；不占用 `Ctrl+T`/`Ctrl+W`/`Ctrl+Shift+N` 等浏览器常用键。可见快捷键提示放在空态与按钮 `title`/`aria-keyshortcuts`。

## 7. 技术架构与数据流

### 7.1 组件划分（建议）

- **Shell 侧（`plugins/terminal/client.tsx` 及 `plugins/terminal/ui/` 或 `apps/terminal`）**
  - `TerminalFrame`：终端页 URL 由 Shell 的**受信启动配置**注入（与 Shell/Host 地址同级的启动参数或构建期配置，经校验必须是 loopback 精确 origin），不在 `client.ts` 中 `fetch` 终端 API、不携带秘密；Shell 壳只渲染 iframe，无终端业务逻辑。
  - 不可用时由终端页自己展示具体原因；Shell 壳只在 iframe 加载失败时显示通用兜底文案，不调用终端 API 探测。
  - 插件模块仍只注册 `workspace.bottom-panel`；不直接 `fetch` Host、不 import Node/PTY、不读写 localStorage。
- **终端渲染页（独立 Vite 应用，独立 origin）**
  - `TerminalApp`、`SessionTabs`、`NewSessionDialog`、`TerminalViewport`（xterm + FitAddon）、`StatusBar`。
  - `terminalClient`：同源 fetch 封装（bootstrap 令牌只存内存；请求带令牌；API 校验/结果解码；状态订阅或轮询/流式）。
  - 所有文案、焦点、样式放在终端页；不读取 Shell 的任何 DOM/存储。
- **Host 侧（在现有 `plugins/terminal/host/` 之上接线）**
  - 终端 UI 静态资源/入口：提供在与 Shell origin 不同的独立回环 origin（开发/预览统一的启动器配置，具体端口/路由在实现 PRE 冻结）；终端 API 单独按终端 origin 做认证策略，不复用 Shell 的 token/Origin 授权。
  - 终端扩展命名空间 `terminal`（`LocalHostExtension` 分发）：仅终端 origin + 同源校验；映射到既有 gate/supervisor/approval/operations；无通用 exec；无 AI/DSH 路由。
  - 启动/关闭与 Host 生命周期绑定；默认关闭，仅显式 `--terminal` / 开发开关启用；关闭走既有 `terminal-shutdown-policy` 语义。

### 7.2 端到端流程

1. Shell 启动时已由受信启动配置获得终端页 origin（与 Host/Shell 启动参数同源；不通过终端 API 查询）；Dock 壳直接以 iframe 加载该 origin 的终端页；终端页在自己的 origin 内完成 bootstrap，不可用时由终端页展示具体原因。
2. 用户在终端页点新建 → 终端页调用同源 Host 终端 API `create`（项目、配置、operationId）。
3. Host 校验来源/项目根/配置 → `approvalGate.begin` → 原生本机审批对话框（含项目、配置、OS 账户、风险警示）。
4. 用户允许 → `approvalGate`/`supervisor.start` → 原生 owner/worker/PTY 链路；UI 轮询/订阅到 `running` 后 attach。
5. 输入 `write`、尺寸 `resize`、`interrupt`、`close` 均走终端能力校验（sessionId/generation/client/project/root）；输出按序号/有界缓冲回传渲染；背压/拒绝按 Host 契约显示。
6. 关闭/撤销/异常：Host 权威状态变化 → UI 展示并禁用对应操作；清理未确认显示固定诊断。

### 7.3 建议的 Host API 面（语义，非最终 wire format）

- `status`/`availability`：终端是否可用、原因、支持的 profile 列表、活动快照（用于停用守卫）。
- `projects`：可选授权项目列表（由 Host 按当前会话主体过滤；不回传根路径给不可信方，仅显示名/opaque projectId）。
- `sessions/list`：当前客户端可见会话快照（sessionId、profileId、project 显示信息、phase、generation；不含 capability）。
- `create`：`{projectId, profileId, operationId}` → 返回 pending/session 标识；审批由 Host 侧完成。
- `attach`/输出流：按 sessionId/generation 绑定当前客户端 capability；有界缓冲/序号/缺口语义；断线可重连，不重放输入。
- `write`/`resize`/`interrupt`/`close`：与既有 `decodeOperation`/`dispatchOperation` 的授权与 generation 规则一致。
- 所有写接口均需一次性/绑定能力；同一 Host 进程内不提供跨 client/跨 project 操作；错误码固定。

> wire 级字段、HTTP/NDJSON 或 SSE 形式、超时与分页细节在 T6 实现 PRE 中按现有 `LocalHostExtension`/`LocalHostExtensionRequest.stream` 约束冻结；本设计只固定安全属性与用户可见行为。

### 7.4 独立 origin 的落地方式（实现 PRE 确认）

- **开发模式（建议）**：终端渲染页作为单独 Vite 应用跑在独立回环端口（例如 5176，避开 5177/5178/5179），`/api` 代理到 Host 5177；Shell 在 5178 嵌入该 origin；Host 侧 `allowedOrigins`/精确终端 origin 由启动器配置传入。
- **预览/发布模式（建议）**：终端 UI 构建产物由 Host 或独立静态服务在单独回环 origin 提供（与 Shell 5178 不同）；Shell 5178 只通过 iframe 引用；不得为了省事改成同源或加 postMessage 桥。
- 无论哪种模式：终端页 API 请求必须同源到它自己的 origin（通过 Host 或同源代理），Host 按该 origin 校验；`frame-ancestors` 精确等于当前 Shell origin，端口/host/scheme 任一不匹配即拒绝。

## 8. 状态模型与错误处理映射

沿用 Host 权威状态机：`pendingApproval → starting → running → closing → closed | failed`。

- UI 不自行推进状态，不乐观显示 running；所有操作结果以 Host 响应/快照为准。
- 映射：
  - `pendingApproval`：等待本机确认；可取消；
  - `starting`：禁用输入，显示启动中；
  - `running`：允许输入/中断/关闭；
  - `closing`：禁用输入，显示正在结束；
  - `closed`：只读/不可输入，可移除；
  - `failed`：显示失败原因，可移除；
  - 断线/连接缺口：保留已有显示并显示缺口提示，按协议重新 attach 或等待恢复；不重放输入。
- 错误分类文案：审批拒绝、审批超时、审批不可用/忙、配置不存在、项目不可用/授权撤销、终端服务不可用、清理未确认（需重启）、输入受限、连接中断。每类有稳定错误码供测试断言；不暴露原始异常细节。

## 9. 验收标准（T6 完成定义）

### 9.1 功能验收（必须全部通过）

1. 默认关闭：未显式启用时 Dock 无终端 Tab；启用后 Dock 出现「终端」Tab；启用不自动创建会话。
2. 新建流程：项目/配置选择正确；默认当前项目；无授权项目/无可用配置时不可创建并有说明；点击后本机真实弹出审批对话框；允许后真实 shell 启动并可交互；拒绝/取消/关闭/超时均不启动。
3. 交互：CMD 与 PS5.1 均可输入/输出；中文/Unicode 往返正确；resize 后 xterm 尺寸与 Host cols/rows 同步；Ctrl+C 中断且可继续输入；粘贴为显式操作；滚动显示正常。
4. 多会话：同时存在 ≥2 个会话（受 Host 上限）；切换标签互不串流；关闭其中一个不影响另一个。
5. 折叠/导航：折叠/展开不杀会话；切换页面再回来会话仍在并可重新接入；缺口有提示；无命令重放；不自动新建。
6. 结束/中断：结束会话后拒绝输入并显示结束；中断不影响其他会话；清理未确认显示重启提示（按可注入故障/契约测试）。
7. 停用守卫：运行中/等待审批/关闭中拒绝停用并提示；无会话停用成功；未知状态拒绝。
8. 错误与不可用：非支持 Windows/build、原生启动器缺失、服务未启用、项目授权失效均有明确中文提示且无崩溃/无静默失败。

### 9.2 安全验收（对应门禁 5 威胁模型与 04 约束）

1. 终端页与 Shell origin 不同；终端页静态资源和 API 的真实响应头精确符合 §2.1（CSP/frame-ancestors/COOP/CORP/nosniff/无 ACAO/无 XFO DENY 于终端、Shell 有 XFO DENY）。
2. 真实 Chrome 负对照（生产实现，不是仅惰性夹具）：
   - 受信 Shell 能嵌入并工作（正向控制）；
   - 不可信 origin 嵌入被 `frame-ancestors` 明确拒绝（有浏览器安全日志/拦截事件，不请求终端脚本）；
   - Shell 读 `contentDocument`/`location` 失败；Shell 资产与 DOM 无终端令牌/capability；
   - Shell 即使拿到泄露凭据，跨 origin 调终端 API 被服务端按 Origin 拒绝；
   - 父页面 `postMessage` 各种指令对终端无影响（无桥）；
   - 未受信任的 `window.opener`/外部导航不能获得能力；令牌不在 URL/Referer/缓存中。
3. 渲染安全（T13）：
   - 终端输出含 `<script>`、`<img onerror>`、HTML、控制序列（含 OSC52 剪贴板尝试）、超长行/超长输出时，只按文本/VT 渲染，不执行脚本/不请求外部 URL/不自动写剪贴板/不自动打开链接；
   - 内存/缓冲有界；输入/输出在日志、localStorage/sessionStorage、诊断页、错误提示中不可见（除用户视口）；
   - 无远程脚本/CDN；静态扫描 + 真实浏览器网络请求记录证明。
4. 审批安全：renderer 不能伪造批准；并发/重复请求不会启动多个会话；创建后 capability 绑定会话与 generation，重放/换项目/换 client 被拒；与父提示 `TRUST` 通道互不顶替。
5. 关闭/清理安全：关闭后输入拒绝；假清理/未确认不被 UI 显示为成功；停用/卸载不绕过 Host 关闭策略。

### 9.3 质量与回归

- 真实 Windows 11 x64 环境 + 真实 Chrome（版本记录在证据里）跑通功能与安全用例；CI 固定 Node 22.23.5。
- 原有 P0（`npm run test:p0`）、typecheck、`build:shell`、终端既有纯/原生测试与门禁 5 负对照全部保持通过；新增测试不得靠跳过或放宽断言变绿。
- 固定提交证据：每个实现切片给出提交 SHA、测试日志与真实浏览器证据；首败保留（见仓库既有证据文化）。

## 10. 建议实施切片（待确认后进入实现）

| 切片 | 内容 | 退出条件 |
| --- | --- | --- |
| T6-0 实现 PRE | 冻结独立 origin 的开发/预览落地方式、Host 终端 API wire 契约、错误码、CSS/组件文件清单；列出现有测试需更新的准确清单 | 设计评审通过；无代码改动 |
| T6-1 安全表面与外壳 | 独立 origin 终端页骨架 + 精确安全头 + Shell `TerminalFrame` iframe + 默认关闭接线；生产等价负对照（嵌入允许/拒绝、无令牌、无桥） | 安全头与真实 Chrome 负对照全绿；未进任何终端写路径 |
| T6-2 Host 接口与会话控制器 | 终端 API 最小接线（availability/profiles/projects/sessions/create/attach/write/resize/interrupt/close）+ 审批弹窗 + capability/Origin 校验；opt-in 开关 | 纯契约 + 真实进程测试；重放/跨 origin/审批失败用例全绿 |
| T6-3 xterm 核心 | xterm/fit、多会话标签、新建选择、等待审批、输入/输出/resize/Ctrl+C、粘贴/复制 | CMD 与 PS5.1 真实交互通过；多会话隔离通过 |
| T6-4 生命周期与恢复 | 折叠/切页/重新接入与缺口提示、停用守卫、撤销/主机关闭/清理未确认、空态/错误/小尺寸/可访问性 | 功能矩阵全绿；无隐性执行/无重放 |
| T6-5 安全与收尾 | T13 XSS/OSC52/超长输出/无隐藏 IO、日志脱敏扫描、真实 Chrome 全套负对照、P0/typecheck/build 回归、T6 汇总文档 | 全部验收标准通过；T6 门禁评审 |

## 11. 待确认决策（请产品负责人拍板）

> **2026-12-22 已确认**：用户回复「都同意开发」，以下 6 项全部按建议默认采用。冻结细节（端口默认 5196、精确 origin、稳定终端 UI 主体、T6 仅提供 CMD 与 PowerShell 5.1 等）见 `t6-0-implementation-pre.md`。
> 另外 GUI 测试与用户操作以冻结的端口默认值 5196 为准（§11 第 1 项示例中的 5176 仅示意，未采用）。

1. **独立 origin 落地方式**：建议采用「开发：终端 Vite 独立端口（如 5176）+ 同源代理；预览/发布：Host 或独立回环静态服务在单独 origin 提供」；是否同意在 T6-0 冻结具体端口/启动参数？
2. **重新接入的屏幕还原**：建议 V0.1 为「Host 保有会话 + 终端页有界缓冲 + 缺口明确提示，不承诺断线/重挂后屏幕逐字节还原」；是否接受？
3. **多会话上限**：建议沿用全 Host ≤8（与已有 Host 资源约束一致），UI 只显示/操作 Host 返回的会话；是否接受？
4. **快捷键范围**：建议只承诺终端内 `Ctrl+C` / `Ctrl+V` / `Shift+Insert` / `Ctrl+Shift+C`，不新增全局快捷键；是否接受？
5. **依赖引入**：建议使用已 spike 的固定版本 `@xterm/xterm@5.5.0` 与 `@xterm/addon-fit@0.10.0`（许可/完整性/审计按既有依赖准入），是否同意在 T6-2/T6-3 前完成依赖审计？
6. **首版不做**：分屏/最大化/搜索/主题切换/命令历史/PS7 验证/Git Bash/WSL 等放入 T7 或更后；是否有必须提前纳入的项目？

## 12. 下一步

- 你确认本设计（尤其是 §11 六项）后，我按 §10 从 **T6-0 实现 PRE** 开始：只冻结协议/wire/CSS/测试改动清单，不写生产代码；再逐切片先红后绿实现并保留固定 SHA 证据。
- T6 完成并评审后进入 T7（05 项目绑定与设置）。

## 13. 实现状态与工程索引（2026-12-23 更新）

> 本设计已在 2026-12-22 获用户确认六项默认决策并作为 T6 冻结依据；下面记录截至 2026-12-23 的实现状态，细节见各切片证据文档末尾的“工程交接注记”。

- **T6（04 UI）**：T6-0 PRE → T6-1 安全外壳 → T6-2 Host API/控制器 → T6-3 xterm 核心 → T6-4 生命周期/停用守卫 → T6-5 安全收尾与汇总全部完成；结论见 `t6-closeout-summary.md`（建议门禁通过）。真实 Chrome 159 / Windows 11 26200 证据与固定 SHA 见各切片文档。
- **T7（05）**：总计划 `t7-05-project-binding-settings-plan.md` 已提交；**T7-1 项目绑定提示通道已完成**（`t7-1-project-binding.md`）；**T7-2 设置与持久化、T7-3 启停细化、T7-4 外部修改提示收口尚未开始**（以 `t7-05…` §9 状态表为准）。
- **设计 §9 验收项 → 证据入口**：
  - 功能 8 项 → `t6-closeout-summary.md` §3（每项列实现位置与验证证据）。
  - 安全 5 项 → `t6-closeout-summary.md` §4；T13 负对照细节 → `t6-5-security-closeout.md` §8.2。
  - 质量/回归 → `t6-closeout-summary.md` §5；首败/偏离 → 各切片结果文档及 `t6-closeout-summary.md` §6–§8。
- **关键工程约定**（后续改动必须维持）：
  - 独立终端 origin（默认 5196）+ 精确安全头；终端页无 `X-Frame-Options`/无 ACAO，Shell 有 `X-Frame-Options: DENY`；唯一已记录的 CSP 放宽是终端 `style-src 'self' 'unsafe-inline'`（xterm 运行时要求）。
  - 无 `postMessage` 桥、无 Shell 侧终端令牌、无 web 存储/日志；终端令牌只存在 `terminal-client.ts` 闭包。
  - 每请求鉴权：token → `Origin` → `Sec-Fetch-Site: same-origin` → 授权复核；写操作还需会话归属 + `generation` + 阶段为 `running`。
  - 会话由 Host 持有；V0.1 不做跨 Host 重启恢复；64 KiB 有界缓冲 + `gap` 提示；不落盘、不重放。
  - T6 不提供 PowerShell 7 / Git Bash / WSL / 分屏 / 搜索 / 主题 / 历史解析 / AI 执行 / DSH 集成；默认关闭（插件 `activate:false` + Host 显式 `--terminal`）。
- **后续阅读顺序**：`t6-0-implementation-pre.md` → `t6-1` → `t6-2` → `t6-3` → `t6-4` → `t6-5` → `t6-closeout-summary.md` → `t7-05` → `t7-1`。每篇结果文档末尾的“工程交接注记”给出代码落点、不变量、复现命令和注意点；源码入口优先看 `apps/terminal/src/`、`plugins/terminal/host/`、`packages/contracts/terminal*.ts`、`apps/shell/src/capabilities/{registry,terminal-guard,bottom-panels}.ts`。
