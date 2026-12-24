# T7（05 项目绑定与设置）实施计划

日期：2026-12-23
分支：`wip/terminal-t5-03-closure-20261219`
基线提交：`f9f1e4fdf185c5df50e4a9fc2b6d61144f18b521`（T6-5 与 T6 收口证据完成，工作区干净）
依据：`docs/evidence/terminal/pre.md` §1/§4/§5（05 行）、`t6-04-ui-design.md` §1.3/FR-03/FR-11/§12、`t6-0-implementation-pre.md` §5/§6/§8、`t6-closeout-summary.md` §7、`t6-4-lifecycle-recovery.md`
状态：**T7 总计划；先提交本计划到 git，再按切片分别先提交切片计划、后动代码。本阶段不改 `main`、不发布、不合并，DSH 保持关闭，终端生产默认仍关闭。**

## 1. 目标与范围（05 切片）

把 T6 已实现但有意留到 05 的四类问题补齐，仍遵守方案 A（独立 loopback origin、无 postMessage 桥、无 shell 侧令牌、无危险渲染、偏好不是执行授权）：

1. **项目绑定**：新建终端默认使用 Shell 当前活动项目（多项目不明确时用第一项）；已有会话绑定创建时的项目，导航/切换项目不改 cwd；项目撤销继续按 T6-4 关闭并提示。
2. **设置**：终端页内提供精简设置面板，仅保存非敏感 UI 偏好（默认配置、是否跟随当前项目、字号、光标闪烁），由 Host 在受信 store 目录持久化；不保存项目路径、命令、输出、会话、令牌、审批状态。
3. **启停策略细化**：保留 T6-4 的 fail-closed 停用守卫与固定文案；补齐停用后的竞态复核与回滚，理顺停用、重启用、多 Shell 页面与等待审批/关闭中场景。
4. **重载/关闭/外部修改冲突**：补齐重载/关闭/待审批取消的冲突矩阵；明确提示“终端命令直接读写项目目录，不经过回收区、不自动同步编辑器草稿”；用真实终端与现有 Shell 保存/刷新链路验证既有 CONFLICT/refresh/dirty guard 正常生效，不承诺拦截或自动回收。

本计划不新增依赖、不改 Core Dock 业务分支、不放宽 CSP/Origin/审批/T13 安全约束、不改原生审批对话框文案。

## 2. 现状核对（基线 `f9f1e4fd`）

T6 已完成并可复用：

- T6-1：独立终端 origin（默认 5196）、精确安全头、Shell 仅 iframe；`plugins/terminal/ui/terminal-frame.tsx` 目前只接受 `src = origin + '/'`。
- T6-2：Host 9 个冻结端点、逐请求 Origin/`Sec-Fetch-Site`/令牌/项目授权校验、审批门禁、64 KiB 环缓冲、`/api/terminal/guard`。
- T6-3：xterm 5.5.0/fit 0.10.0、多会话、新建面板（默认项目为 Host `projects` 第一项）、审批等待、输入输出、resize、Ctrl+C/中断、关闭、真实 CMD/PS5.1。
- T6-4：重新接入与缺口、`createTerminalDeactivationGuard` 停用守卫、项目撤销/会话丢失/主机关闭/清理未确认、88px 与小尺寸可访问性。
- T6-5：T13 完整负对照、日志/存储静态扫描、PTY 大输出背压修复；扫描禁止 Host 终端模块任何文件读写与终端页任何 web 存储。

T7 需要处理的缺口：

| # | 缺口 | 现状 | 风险/表现 |
| --- | --- | --- | --- |
| 1 | 新建默认项目不是 Shell 当前项目 | Shell 状态有 `activeProjectId`，但 `BottomPanelInput` 仅 `visiblePaneCount`；终端跨 origin 拿不到；T6 PRE 收窄为“选列表第一项” | 用户在多项目间切换后新建会话仍默认第一项，需要每次手选 |
| 2 | 无终端设置与偏好持久化 | 无设置 UI、无设置读写端点；FR-11 的“上次选择配置/展示偏好”可选未做 | 每次重开都回到默认配置；字号/光标等不可调；与“项目绑定设置”要求不符 |
| 3 | 停用存在极窄竞态窗口 | 守卫只在 `runtime.deactivate` 前检查一次；检查通过到 iframe 卸载之间若有请求正在创建会话，可能出现“已停用但 Host 新会话已启动且没有 UI 入口” | 用户以为停用成功，实际会话在后台存活且只能在 Host 清理/重新启用后才能结束 |
| 4 | 重启用与冲突矩阵缺浏览器证据 | T6-4 覆盖运行中停用被拒、Host 关闭拒绝、重挂/刷新；未覆盖停用→重启用、第二 Shell 页面共享计数、待审批/关闭中停用与取消、重载时设置/默认项目一致性 | 05 要求的启停/关闭/重载冲突没有完整回归证据 |
| 5 | 外部修改冲突无明确提示与真实终端证据 | 审批对话框只说明“以当前系统用户权限运行、目录不是沙箱”，未明确“不经回收区、不自动同步编辑器草稿”；无“真实终端改文件 → Shell 冲突/刷新”测试 | 用户可能误以为 Shell 会拦截、回收或自动合并终端对项目文件的修改/删除 |
| 6 | 安全扫描与既有断言需按 T7 等价更新 | T6-5 扫描禁止 Host 终端模块任何 fs 读写；T6 测试断言 iframe `src` 只能是 `origin + '/'`、页面 URL 无 hash | 若不显式修订并保留等价负对照，T7 会破坏冻结安全断言或留下未声明的新面 |

## 3. 冻结实现决策（本计划提交后按此实施）

### 3.1 项目绑定：非凭据、单向提示

原则：项目 ID 不是凭据、也不是授权；它只用于新建面板的默认选中。真正的授权仍在 Host `create` 项目可用性/根身份校验与每会话本机审批。

1. **通用面板输入最小扩展**（`packages/contracts/types.ts`、`apps/shell/src/capabilities/bottom-panels.ts`、`apps/shell/src/components/dock/BottomPanelContent.tsx`、`apps/shell/src/components/dock/BottomDock.tsx`）：
   - `BottomPanelInput` 增加可选只读字段 `activeProjectId?: string | null`（非敏感不透明 ID，不是路径/名称/令牌）。
   - `renderBottomPanelSafely` 只白名单传递 `visiblePaneCount` 与“合法时”的 `activeProjectId`（其余字段一律丢弃，保持既有冻结语义）；合法规则：字符串、去空白后等于原值、长度 1–128、不含控制字符及 `/ \ :`（与 `opaqueId` 同口径）。非法/缺失则不传该键（既有 provider 收到的对象形状完全不变）。
   - `BottomDock` 把工作区状态中的 `activeProjectId` 传给 `BottomPanelContent`，仅当 `mode==='live' && workspaceMode==='multi'` 且 id 合法时提供；其它 Dock 面板忽略该字段，不新增业务分支。
2. **Shell 壳把提示交给终端页**（`plugins/terminal/client.tsx`、`plugins/terminal/ui/terminal-frame.tsx`）：
   - `createTerminalClientModule().capabilities['workspace.bottom-panel'].render(input)` 把 `input.activeProjectId` 传给 `<TerminalFrame activeProjectId={...} />`。
   - `TerminalFrame` 仍先做 origin 校验；`iframe src` 只允许两种形态：
     - 无合法提示：`origin + '/'`（与 T6 完全一致）；
     - 有合法提示：`origin + '/#project=' + encodeURIComponent(projectId)`。
   - **不使用 query、token、capability、路径或 `postMessage`**；不设置 `allow`/`sandbox`；`title="终端"` 不变；片段不发送到服务器、`Referrer-Policy: no-referrer` 已冻结。
3. **终端页解析为只读提示**（`apps/terminal/src`）：
   - 新增纯解析函数（如 `terminal-binding.ts`，无 DOM/网络/存储）：只接受 `#project=<单个 opaqueId>`；解码失败、多余参数、非法字符或超长一律返回 `null`；不读取其它片段参数，不接受 profile/命令/路径。
   - 页面启动与 `hashchange` 只更新 `shellProjectHint` 状态；不发起额外请求、不写存储、不自动新建。
   - 拿到 Host `projects` 后校验：仅当 `settings.followActiveProject === true` 且提示 ID 在可用项目列表中才作为默认；否则回退第一项。伪造、过期、无权限或已撤销的项目 ID 只被忽略。
   - 新建面板打开时按上述规则预设项目；若面板已打开且用户尚未手动改选，提示变化时同步默认项；用户手动改选后不被覆盖。选择仍可为任意 Host 返回的可用项目。
   - 已有会话不因 `activeProjectId`/hash 变化而改变项目、cwd 或生命周期；界面只显示 Host 返回的 `projectLabel`，不显示路径。
4. **真实 Chrome 验证前提**：T7-1 必须实测在 `iframe src` 仅 hash 变化时 Chrome 不重新加载终端文档（页面内标记/执行上下文/attach 计数保持，焦点与滚动不丢）。若实测会重载，则先保留首败，不按“切换项目即重载终端页”放行，需改为“仅在下次加载生效”的最小降级并更新本计划后再实现。

### 3.2 设置：非敏感偏好、Host 持久化

1. **契约（`packages/contracts/terminal.ts` 增补，不改既有导出语义）**：
   - `TerminalSettings` 精确四字段：
     - `defaultProfileId: 'cmd' | 'windows-powershell-5.1' | null`（`null` 表示使用可用配置第一项）
     - `followActiveProject: boolean`
     - `fontSize: number`（整数 `12–20`）
     - `cursorBlink: boolean`
   - 默认值：`{defaultProfileId: null, followActiveProject: true, fontSize: 13, cursorBlink: false}`；范围常量 `TERMINAL_SETTINGS_LIMITS`。
   - 精确解码器 `decodeTerminalSettingsSaveRequest(raw)`：只接受上述四个自有可枚举字段；多/少/非法/非整数/越界返回 `null`。
   - 新增错误码 `ERR_TERMINAL_SETTINGS_SAVE_FAILED`（HTTP 503），固定文案 `终端设置无法保存，请稍后重试`；其余既有错误码/文案不变。
2. **Host 设置存储（新文件 `plugins/terminal/host/terminal-settings.ts`）**：
   - 只负责读取/保存四个非敏感字段；文件路径只能由受信启动参数派生：managed 模式 `join(storeDir, 'terminal-preferences-v1.json')`，文件名固定，不接受请求或环境传入路径。
   - 文件内容为固定 JSON：`{"version":1,"defaultProfileId":...,"followActiveProject":...,"fontSize":...,"cursorBlink":...}`，字节上限 512；读取时严格校验，缺失/损坏/超限/额外字段一律回退默认值且不崩溃、不记录文件内容或异常细节。
   - 写入串行队列，临时文件固定 `.tmp` 后替换/清理；失败只返回固定错误，不把路径/错误文本写入日志或响应。
   - `storeDir` 缺失（部分纯测试启动）时使用内存存储，不落盘；`apps/server/src/main.ts` 把受信 `args.storeDir` 传给 `createTerminalHostStartup`。
   - 全局约束不变：设置不含 cwd、项目 ID/名称、路径、命令、按键、输出、会话、令牌、审批状态；修改默认配置不会造成任何自动审批或执行。
3. **端点（在终端命名空间追加两个动作；全部复用 Origin + `Sec-Fetch-Site: same-origin` + `x-ws-token` + `isAuthorized` 校验）**：
   - `POST /api/extensions/terminal/settings`，请求 `{}` → `{status:'ok', settings:{...四字段}}`。服务封存/关闭返回 `503 ERR_TERMINAL_UNAVAILABLE`；读取文件失败回退默认值仍 200。
   - `POST /api/extensions/terminal/settings-save`，请求即四个字段 → 成功 `{status:'ok', settings:{...}}`（Host 校验后的规范值）；非法 → `400 ERR_TERMINAL_INVALID`；写入失败 → `503 ERR_TERMINAL_SETTINGS_SAVE_FAILED`；封存 → `503 ERR_TERMINAL_UNAVAILABLE`。
   - 设置端点在终端不可用（如原生启动器缺失）时仍可读写非敏感偏好（不授予任何执行能力）；其余端点可用性规则不变。
4. **终端页设置 UI 与应用**：
   - `terminal-client.ts` 增加 `settings()` 与 `saveSettings(settings)`；客户端只允许既有路径与 `/api/extensions/terminal/settings`、`/settings-save`。
   - 新组件 `apps/terminal/src/components/SettingsPanel.tsx`：按钮锚点 `terminal-settings`，面板锚点 `terminal-settings-panel`，字段锚点 `terminal-settings-default-profile`、`terminal-settings-follow-project`、`terminal-settings-font-size`、`terminal-settings-cursor-blink`，保存/关闭/错误锚点 `terminal-settings-save`、`terminal-settings-close`、`terminal-settings-error`；全部普通可聚焦控件、固定中文文案、`Escape` 关闭且不影响终端聚焦时的按键。
   - 启动时读取设置；读取失败（非停用/拒绝）不阻塞终端，使用默认值并显示固定提示 `终端设置读取失败，已使用默认设置。`（锚点 `terminal-settings-read-warning`）。保存中禁用保存；只有 Host 返回成功后才应用新设置；失败保持旧值并显示固定错误，不乐观生效。
   - 应用效果：
     - 新建面板默认配置：`settings.defaultProfileId` 若在可用配置中则预选，否则第一项；用户仍可改选，不自动记住未保存的临时选择。
     - 新建面板默认项目：按 §3.1 第 3 条使用 `followActiveProject` + 提示。
     - 字号与光标闪烁：所有现有与新建 xterm 控制器即时应用（`fontSize`、`cursorBlink`，应用后 `fit()`）；不改 scrollback 500、内存/缓冲/PTY 限额。
   - **仍不写 web 存储、不写 cookie、不写日志、不发 `postMessage`**；设置只在终端页内存与 Host 设置文件中。
5. **T6-5 安全扫描的等价修订（必须显式记录，不得静默放宽）**：
   - `t6-5-log-storage-scan.test.mjs` 的 Host 文件规则改为：仅 `plugins/terminal/host/terminal-settings.ts` 允许导入 `node:fs`/`node:path` 与执行固定设置文件读写；`terminal-console.ts`、`terminal-extension.ts`、`terminal-wire.ts`、`terminal-startup.ts` 等仍完全禁止文件读写；任何终端源仍禁止 console/日志/敏感内容。
   - 增加断言：设置模块只出现固定文件名 `terminal-preferences-v1.json`、临时后缀 `.tmp` 与 `storeDir` 参数，不出现 `project`/`command`/`output`/`token`/`cwd`/`root` 字段写入；设置文件解析只接受四字段。
   - 终端页/Shell 壳无 web 存储与日志的断言保持不变；设置 UI 不得引入 `localStorage`/`sessionStorage`。

### 3.3 启停策略细化

1. **保持既有 fail-closed 与固定文案**：T6-4 的 `check()` 判定、`ERR_TERMINAL_DEACTIVATE_BLOCKED` / `ERR_TERMINAL_GUARD_UNAVAILABLE` 及固定原因、1.5 s 总超时、`canDeactivate()` 同步保守判断全部不变；不改变 `/api/terminal/guard` 只返回四项计数的语义。
2. **停用后复核与回滚**（`apps/shell/src/capabilities/registry.ts`）：
   - 仅在 `pluginId === 'weavespace.terminal' && enabled === false` 且首次 guard 允许（idle/disabled）后，完整执行“写偏好 false → `runtime.deactivate` 成功 → 再次调用 `guard.check()`”。
   - 第二次复核仍允许 → 正常返回 `{ok:true}`。
   - 第二次复核不允许（busy 或 unavailable）：立即回滚——恢复停用前偏好（`previousPreference`）、`runtime.activate('weavespace.terminal')` 恢复插件（若此前是 ACTIVE）；若恢复成功，返回 `{ok:false, errorCode:'ERR_TERMINAL_DEACTIVATE_RACE', reason:'停用期间检测到终端会话或状态无法确认，已取消停用，请核对后重试'}`；若偏好恢复或插件恢复失败，返回 `{ok:false, errorCode:'ERR_TERMINAL_DEACTIVATE_ROLLBACK_FAILED', reason:'停用结果未确认，请刷新并核对插件状态与终端会话'}`。整个路径不记录令牌/会话/异常细节。
   - 新建纯测试用注入守卫序列（idle→busy、idle→unavailable、idle→idle、idle→回滚失败）覆盖；165 夹具的受控空闲守卫与 T6-4 真实浏览器用例保持兼容。
3. **明确边界（如实记录）**：Shell 插件偏好只控制 Dock UI 入口，不充当 Host 执行授权；Host 终端服务生命周期仍由受信启动参数 `--terminal` 决定，不会因插件停用而关闭（最终用户启用仍受 `--terminal` 与本机审批双重约束）。停用成功要求 Host 空闲且复核仍空闲；禁止用强制停用绕过 Host 准入或强杀用户工作。
4. **场景收口**：
   - 停用成功（空闲）→ 重启用：重新激活后终端页可加载、空态无自动会话，设置与项目绑定提示恢复，Host 会话计数仍 0。
   - 多 Shell 页面：第二页面停用同样被 Host 全局计数拒绝（固定原因），不依赖本页状态。
   - 等待审批/启动中/关闭中：停用被拒；取消待审批后变 `closed` 且未启动；运行中关闭请求在 `closing` 期间仍阻塞停用，确认 `released` 后放行；清理未确认诊断保持。
   - 重载/刷新：Host 存活时重新接入原会话；Host 关闭/会话丢失沿用 T6-4 固定不可用/丢失提示，不自动新建/重放。

### 3.4 外部修改冲突与重载/关闭

1. **明确提示（不改原生审批弹窗）**：
   - `TERMINAL_COPY.externalChangeHint = '提示：终端命令直接读写项目目录，不经过回收区，也不会自动同步编辑器草稿；外部修改可能触发编辑器的冲突或刷新提示。'`
   - 在空态与新建会话面板显示（稳定锚点 `terminal-external-hint`），纯文本、无路径/命令/令牌；不声称会拦截、自动合并或自动回收。保留既有审批对话框与 T5 门禁 4 证据对应关系。
2. **重载/关闭冲突矩阵**：
   - 运行中重载/整页刷新：沿用 T6-4/T6-5 真实 Chrome 断言（重连、缺口、无重放、无自动新建），并追加“设置与默认项目提示在重载后一致”。
   - 设置保存失败/设置文件损坏：默认值回退、固定错误提示、不影响会话与审批；设置文件持久化跨终端 iframe 重载与 Host 重启（同 store 目录）通过。
   - 关闭/取消：待审批中发起关闭/取消 → 不启动、无悬挂 pending、guard 归零；关闭中 guard 仍阻塞停用；关闭后拒绝输入与重复关闭幂等保持。
3. **外部修改验证（不改变现有 Guard 契约）**：
   - 新增真实 Host + 真实 Windows PowerShell 5.1 会话 + Shell 真实 `createLiveClient`/文档流程的集成测试：终端 shell 在项目目录中改写一个已在 Shell 打开的文件、创建/删除文件；断言 Shell 保存该文件得到既有 CONFLICT（磁盘不被草稿覆盖）、刷新能读到终端写入后的内容、终端创建/删除的文件不会进入回收区；不声称拦截终端命令或自动回收。
   - 仅验证既有 refresh/conflict/dirty guard 行为未被终端集成破坏；如发现真实缺陷先保留首败再最小修复并记录。

## 4. 实施切片与退出条件

每个实施切片开始前先提交该切片的 `t7-N-*-plan.md`（或在本计划基础上明确的增量计划），再写红测、再实现；本文件是 T7 总计划与冻结边界。

| 切片 | 内容 | 退出条件 |
| --- | --- | --- |
| T7-0 | 本计划提交 git；无生产代码改动 | 本文件提交；工作区干净、未改 main |
| T7-1 项目绑定通道 | `BottomPanelInput.activeProjectId` 白名单传递、`TerminalFrame` hash 提示、终端页解析/校验/默认选中、新建面板跟随；纯/静态/真实 Chrome 用例（默认当前项目、切换项目不重载不杀会话、非法/伪造提示忽略、已有会话不改项目） | 契约/静态/真实 Chrome 全绿；T6 回归全绿；无 query/token/路径/桥/存储；iframe 仍 origin + `/` 或无提示时形态不变 |
| T7-2 设置与持久化 | 设置契约/错误码、`terminal-settings.ts`、启动注入 `storeDir`、`settings`/`settings-save` 端点、终端客户端/设置面板/字号光标应用、T6-5 扫描等价修订；纯/wire/Host 测试、真实进程持久化、真实 Chrome 设置流程 | 设置读写/持久化/损坏回退/保存失败固定错误/鉴权全绿；终端页仍无存储/日志；T6-5 扫描更新后其余负对照仍全绿 |
| T7-3 启停细化与冲突矩阵 | 停用后复核与回滚、错误码/原因；注入守卫序列测试；真实 Chrome 停用→重启用、多 Shell 页面守卫、待审批取消/关闭中阻塞/重载一致性 | 新纯测试与真实 Chrome 冲突矩阵全绿；T6-4 守卫/恢复用例回归全绿；无强制停用/无自动重放/无自动新建 |
| T7-4 外部修改提示与收口 | `terminal-external-hint` 文案与 UI、真实终端改文件 + Shell 冲突/刷新/回收区集成测试、全套回归、T7 证据文档与 CI | 提示与集成测试全绿；真实 Chrome T6-1/T6-3/T6-4/T6-5/T7 全套回归、终端纯测试与全量 P0、typecheck/build、CI 成功并记录；`t7-05-project-binding-settings.md` 与证据归档 |

## 5. 测试与证据计划

新增/更新的主要测试：

- 契约/存储（Node）：`tests/spikes/terminal/contracts/terminal-settings.test.mjs`（默认值/精确解码/范围/错误码/文案）；在既有 wire/extension 测试中补充 `settings`/`settings-save` 的 Origin/`Sec-Fetch-Site`/令牌/400/403/503 与不可用/封存行为；`terminal-startup.test.mjs` 增加 `storeDir` 注入与缺省内存路径。
- Shell/守卫（Node）：新增注册表层 `tests/spikes/terminal/contracts/terminal-shell-toggle.test.mjs`（注入守卫序列 idle→busy/idle→unavailable/idle→idle/回滚失败、偏好与插件状态、第二页面共享计数语义）；核对并等价更新 `terminal-shell-guard.test.mjs` 既有断言。
- 面板/Dock（Node）：`tests/suites/156-ui-f04-02-bottom-panel.test.ts` 增加 `activeProjectId` 合法传递与非法/额外字段丢弃用例；旧 offered 字段仍全被丢弃。
- 真实进程（Windows）：扩展 `tests/native/terminal-host-extension-process.test.mjs` 验证真实 Host `settings-save` → 文件仅含四字段 → 重启 Host 同 store 目录读回；设置保存失败路径在存储单测注入。
- 静态/UI：新增 `tests/spikes/terminal/ui/t7-05-project-binding-settings-static.test.mjs`；等价更新 `tests/spikes/terminal/contracts/terminal-frame.test.mjs`（允许可选合法 hash）、`terminal-contract.test.mjs` T02A-V02（`render(input)` 签名）、`tests/spikes/terminal/ui/t6-3-terminal-ui-static.test.mjs`（新锚点/新客户端方法/控制器默认选项，保留全部禁用项）、`tests/spikes/terminal/security/t6-5-log-storage-scan.test.mjs`（仅允许 `terminal-settings.ts` 固定文件读写）。
- 真实 Chrome：新增 `tests/spikes/terminal/ui/t7-05-project-binding-settings-browser.mjs` 与最小夹具 `apps/shell/test-fixtures/t7-05-binding-settings.{html,tsx}`（真实 `createShellCapabilityRegistry`/受控偏好/真实 `TerminalFrame`/真实终端页，可切换 Shell 活动项目提示并渲染真实 BottomPanel 内容路径）：
  - `P01` 默认跟随当前项目；`P02` 切换项目仅更新 hash 提示、不重载终端页/不杀会话/不重复 attach，新建面板默认跟随新项目；`P03` 非法或未知项目提示被忽略并回退第一项，Host 仍拒绝未授权 create。
  - `S01` 打开设置面板修改四项并保存：新建面板默认配置、字号、光标闪烁、跟随开关即时生效；`S02` 重载终端 iframe / Host 重启后同 store 目录设置保留；`S03` 保存失败走固定错误（用注入/受控存储失败路径，不冒充真实只读目录）且不产生存储/日志/令牌/路径泄露。
  - `G01` 运行中停用被拒（T6-4 回归）；`G02` 空闲停用成功→重启用后空态、无自动会话、设置保留；`G03` 第二 Shell 页面停用被同一 Host 活跃会话拒绝。
  - `C01` 等待审批中停用被拒；取消审批后未启动且可停用；`C02` 运行中关闭请求 `closing` 期间停用被拒、确认释放后允许；重载后设置/默认项目/会话重连一致；`H01` 外部修改提示在空态与新建面板可见且固定文案。
- 真实终端 + Shell 冲突集成：新增 `tests/native/t7-05-terminal-external-conflict.test.mjs`（真实 Host + 真实 PowerShell 5.1 终端会话 + Shell 生产 live client/文档保存/刷新/回收区链路）。
- 证据与 CI：新增 `docs/evidence/terminal/t7-05-project-binding-settings.md` 与 `t7-05-project-binding-settings-verification/`（红测/首败/固定 SHA 的测试 TAP、Chrome summary/stdout、P0 摘要、门禁与 CI 记录）；`.github/workflows/terminal-04-ui.yml` 追加 T7 纯/真实 Chrome/真实进程步骤；每切片固定提交并推送后等 CI success 再补记。
- 全套回归：真实 Chrome T6-1/T6-3/T6-4/T6-5/T7、终端纯测试、165 Shell 生命周期（受控守卫适配后）、开发配置/启动器、`npm run test:p0`（T6 基线 3561 项）、`typecheck`、`typecheck:apps`、终端 typecheck、`build:shell`、`build:terminal`、`git diff --check`。

## 6. 对既有测试的等价影响清单（只允许等价更新并记录，不得删除/放宽安全断言）

| 测试文件 | T7 引起的变化 | 等价更新要求 |
| --- | --- | --- |
| `tests/spikes/terminal/contracts/terminal-frame.test.mjs` | `TerminalFrame` 增加可选 `activeProjectId`，src 允许 `origin + '/'` 或带合法 `#project=` | 仍断言无 query/token/capability/allow/sandbox；无提示时 src 必须仍是字面 `origin + '/'` |
| `tests/spikes/terminal/contracts/terminal-contract.test.mjs` | `createTerminalClientModule` 的 `render(input)` 签名变化 | 断言 `render` 只把 `input.activeProjectId` 传入 `TerminalFrame`，无 fetch/storage/postMessage |
| `tests/spikes/terminal/ui/t6-3-terminal-ui-static.test.mjs` | 新设置组件/锚点/客户端方法；xterm 控制器选项改为可配置默认值 | 增加新锚点与 `settings/saveSettings` 断言；保留全部禁止项与 `scrollback:500`/`allowProposedApi:false`/默认 `cursorBlink:false` |
| `tests/spikes/terminal/security/t6-5-log-storage-scan.test.mjs` | Host 设置文件需要唯一受控 fs 访问 | 只对 `terminal-settings.ts` 放行固定文件读写并加结构断言；其它文件仍禁止；浏览器存储/日志禁令不变 |
| `tests/suites/156-ui-f04-02-bottom-panel.test.ts` | `renderBottomPanelSafely` 白名单增加可选 `activeProjectId` | 新增合法 hint 透传与非法/额外字段丢弃用例；原有字段丢弃断言保持 |
| `tests/browser/165-ui-f06-03a-lifecycle.test.mjs` 与夹具 | `setEnabled` 停用会二次调用守卫；夹具/注册表注入序列需兼容 | 保持 165 全部启用/刷新/停用/偏好断言不变；不放松守卫 |
| `tests/spikes/terminal/security/t6-5-t13-render-browser.mjs` | T6-5 夹具无活动项目提示，URL 应仍无 hash | 原断言保持不变；T7 新浏览器用例单独断言唯一允许的 hash 形态且无 token/路径/query |
| `tests/spikes/terminal/contracts/terminal-registry.test.mjs`、`tests/suites/259-plugin-catalog-hierarchy.test.ts` | 仅新增文件/描述不改路径 | 保持路径与默认关闭断言；如触及则按等价更新 |
| `tests/suites/11-architecture.test.ts`（`CT-11e`） | 既有规则禁止任何 `plugins/**` 导入 `node:fs`；T7-2 固定设置存储位于 `plugins/terminal/host/terminal-settings.ts` | 仅对该文件做与 T6-5 扫描同口径的最小豁免并断言“插件中仅它导入 fs”，其它插件仍禁止；其余架构断言不变（T7-2 实施时补充） |

## 7. 非目标与如实边界

- 不合并 `main`、不发布、不打 tag、不改版本、DSH 保持关闭、终端默认关闭（插件偏好默认关闭且 Host 需 `--terminal`）。
- 不新增依赖、不引入 CDN/远程资源、不放宽 `script-src`/`connect-src`/`frame-ancestors`（`style-src 'self' 'unsafe-inline'` 是 T6-3 已记录的唯一最小放宽）。
- 不新增 `postMessage` 桥/父页面写桥/跨源存储；项目提示与设置都不作为授权；所有 create/write/resize/interrupt/close 仍逐请求校验 Origin、`Sec-Fetch-Site`、令牌、会话/项目授权。
- 不实现跨 Host 重启会话恢复、不重放输入/中断/关闭、不宣称屏幕逐字节还原。
- 不实现“一键结束全部会话并停用”、不强杀用户会话、不把插件偏好当执行许可或 Host 生命周期开关。
- 不实现分屏/最大化/搜索/主题切换/命令历史/PS7/Git Bash/WSL；不改变 scrollback 500 与内存/缓冲上限；设置面板只包含上述四项。
- 不修改原生审批对话框文案，不改变 T5 门禁 4 证据；不拦截或自动回收终端命令对项目文件的外部修改，只明确提示并验证既有 Shell guard 行为。
- 方案 A 接受的 R1–R5 残余风险不变；不宣称敌对父页面隔离。

## 8. 退出条件

- 本计划已作为独立提交进入 git（先于任何 T7 代码）；每个实施切片均有先提交的切片计划、红测 TAP、固定提交证据与推送后的 CI 结论。
- T7-1..T7-4 退出条件全部满足；T6 全套回归与 P0 保持通过；所有安全断言等价保留；首败如出现必须保留并说明修复。
- 未合并 `main`、未发布、DSH 关闭、终端默认关闭；`t7-05-project-binding-settings.md` 如实记录偏离、限制与固定 SHA 证据。

## 9. 执行状态与交接索引（截至 2026-12-24）

> 本文档是**计划与冻结边界**；已实现内容以对应切片结果文档与仓库代码为准。截至 2026-12-24，T7-0..T7-4 已全部完成，总收口见 `t7-05-project-binding-settings.md`。

| 切片 | 状态 | 计划/结果/证据 | 备注 |
| --- | --- | --- | --- |
| T7-0 总计划 | 完成（`7a5c369e`） | 本文 | 先于 T7 代码 |
| T7-1 项目绑定通道 | **完成**（计划 `85500730` → 实现 `aeaff9c8` → 证据 `a8f1dd22` → CI 记录 `c6e5713e`） | `t7-1-project-binding-plan.md`、`t7-1-project-binding.md`、`t7-1-project-binding-verification/` | 真实 Chrome 5/5（P01–P05）；若提示变为非法/无提示，iframe 会导航到无 hash 文档（Host 会话仍存活，按 T6-4 重连）；CI #14 首败已保留、#15 成功 |
| T7-2 设置与持久化 | **完成**（计划 `11a03a68` → 实现 `b34de727` → 架构测试等价修订 `68c5a4c9` → 证据见 `t7-2-settings-persistence.md`） | `t7-2-settings-persistence-plan.md`、`t7-2-settings-persistence.md`、`t7-2-settings-persistence-verification/` | 四字段 `TerminalSettings`、`terminal-settings.ts` 固定文件（512 B/`.tmp`/串行写/损坏回退/内存回退）、`settings`/`settings-save` 端点、设置面板与 xterm 应用；T6-5 扫描与 `CT-11e` 仅放行该模块固定文件读写；真实 Chrome S01–S04、真实进程 T72-P01、P0 3561/3561 全通 |
| T7-3 启停细化与冲突矩阵 | **完成**（计划 `e9217518`/澄清 `205b45f8` → 实现 `cffdd326` → 证据见 `t7-3-deactivation-conflict.md`） | `t7-3-deactivation-conflict-plan.md`、`t7-3-deactivation-conflict.md`、`t7-3-deactivation-conflict-verification/` | 二次 guard 复核与回滚（`ERR_TERMINAL_DEACTIVATE_RACE` / `ERR_TERMINAL_DEACTIVATE_ROLLBACK_FAILED`，纯模块 `terminal-deactivation.ts` + 注册表接线）；真实 Chrome 6/6（空闲停用→重启用、第二 Shell 页面、待审批取消、`closing` 阻塞/释放、重载设置与项目一致、无泄漏）；T6 全套/T7-1/T7-2/165/P0 回归全绿 |
| T7-4 外部修改提示与收口 | **完成**（计划 `51f1ea1d` → 实现 `054fd887` → 证据/收口见 `t7-4-external-hint-closure.md` 与 `t7-05-project-binding-settings.md`） | `t7-4-external-hint-closure-plan.md`、`t7-4-external-hint-closure.md`、`t7-05-project-binding-settings.md`、`t7-4-external-hint-closure-verification/` | `externalChangeHint` + `ExternalChangeHint.tsx` + 空态/新建面板锚点 `terminal-external-hint`；真实 Chrome H01 1/1；真实 Host + PowerShell 5.1 + `createLiveClient` 集成 `T74-CONFLICT-01` 1/1（保存 CONFLICT 保留磁盘终端内容、显式重载读终端版本、回收区不含终端文件）；全套回归与 CI 步骤 |

**T7-2 开工前必须知道的现状**（历史记录，T7-2 已完成；当前状态见上表与 `t7-2-settings-persistence.md`）：

- 当前 `packages/contracts/terminal.ts` 尚无 `TerminalSettings`/`ERR_TERMINAL_SETTINGS_SAVE_FAILED`；`plugins/terminal/host/` 无设置模块；`terminal-client.ts` 无 `settings`/`saveSettings`；终端页无设置 UI。
- 当前 `apps/server/src/terminal-startup.ts` 的 `TerminalHostStartupOptions` 没有 `storeDir`；`apps/server/src/main.ts` 尚未向它传 `args.storeDir`。T7-2 需要从受信启动参数注入（与 §3.2 一致），**不能**从 HTTP 请求或环境变量读取路径。
- 当前 T6-5 扫描禁止所有 Host 终端模块文件读写；T7-2 必须按 §3.2 第 5 条做**显式、最小**的等价修订并在证据中记录，不得删掉其它文件的禁令。
- 改设置端点时复用 `terminal-extension.ts` 的逐请求 Origin/`Sec-Fetch-Site`/token/授权校验；不要新开未鉴权路由。
- T7-2 起仍不新增依赖、不放宽 CSP/Origin/审批/T13 约束，不合并 `main`、不发布、终端默认关闭。

**T7-2 收口补记**：实施中额外发现 `tests/suites/11-architecture.test.ts` 的 `CT-11e` 禁止所有插件导入 `fs`；已按同口径仅放行 `terminal-settings.ts` 并保留首败与等价断言（`68c5a4c9`）。T7-3 起请保持该文件是唯一可导入 `node:fs` 的插件文件，并继续把设置视为非授权偏好。

**T7-3 收口补记**：停用后二次复核与回滚抽成无 DOM/React 的纯模块 `apps/shell/src/capabilities/terminal-deactivation.ts`（纯测试可直接导入；真实注册表接线由 `T73-S03` 静态断言与真实 Chrome 夹具覆盖），该模块从 `apps/shell/src/capabilities/terminal-guard.ts` 读取新错误码/固定原因；`terminal-guard.ts`/`registry.ts` 之外未改 Host/终端页/设置链路。真实 Chrome 夹具的审批暂停与 PTY release 延迟均为受信测试注入端口，真实状态机与真实 PTY 清理仍执行；T7-4 不得复用这些测试端口作为生产能力，也不得放宽 `terminal-external-hint` 以外的安全边界。

**T7-4 收口补记**：T7 全部切片完成；最终交付与证据索引见 `t7-05-project-binding-settings.md`，T7-4 细节见 `t7-4-external-hint-closure.md`。外部修改提示仅为固定纯文本说明，不拦截命令、不自动同步草稿、不自动回收文件，原生审批对话框与 T5 门禁 4 证据未改；真实终端互操作由 `tests/native/t7-05-terminal-external-conflict.test.mjs` 在 Windows x64 真机验证。未合并 `main`、未发布、未打 tag、未改版本号、DSH 关闭、终端默认仍关闭。
