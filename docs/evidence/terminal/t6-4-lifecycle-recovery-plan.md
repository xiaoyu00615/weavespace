# T6-4 生命周期与恢复实施计划

日期：2026-12-23
分支：`wip/terminal-t5-03-closure-20261219`
基线提交：`74dff567ad7187dd5a5ffeb91593cc31b5c90adc`（T6-3 证据与 CI 记录完成；工作区干净）
依据：`docs/evidence/terminal/t6-04-ui-design.md` §3.2/FR-06–FR-12/§8/§9、`t6-0-implementation-pre.md` §4.3/§5/§8/§10、`t6-3-xterm-core.md`
状态：**先写计划并提交 git，再动代码；本切片不改 `main`、不发布、DSH 保持关闭，终端仍默认关闭。**

## 1. 目标

把 T6-3 已能真实交互的终端补齐到「可长期使用、出错可解释、不偷偷重放」的生命周期收口：

1. 折叠/切页/iframe 卸载重挂/整页刷新后：Host 会话不终止，终端页能重新接入已有会话，显示 Host 有界缓冲；若有缺口明确提示；**不自动新建、不自动重放输入/中断/关闭**。
2. Shell 停用守卫：`setEnabled('weavespace.terminal', false)` 前调用 Host `POST /api/terminal/guard`；有会话/等待审批/关闭中拒绝停用并给出固定中文原因；未启用服务允许；未知/超时/异常一律 fail-closed 拒绝；拒绝时偏好和插件状态都不能先被改掉。
3. 生命周期边界状态：项目撤销/授权失效、Host 关闭、清理未确认、会话丢失（Host 重启后账本为空）都有固定中文反馈，不假装成功、不静默失败。
4. 空态/错误/小尺寸 88px/窄宽/可访问性收口：可滚动查看、按钮不重叠溢出、焦点环可见、Tab/Enter 可操作、标签/面板语义补齐。
5. 全程保留静态安全约束（无桥/无存储/无令牌外泄/无日志敏感内容/无远程资源），同步更新证据并跑全套回归。

## 2. 现状核对（基于 `74dff567`）

已具备（T6-1–T6-3）：

- 独立终端 origin（默认 5196）、精确安全头、Shell 仅 iframe；Host 扩展 9 端点 + 每次 Origin/`Sec-Fetch-Site`/令牌校验。
- 终端 UI 主体 key 在 Host 进程内稳定（`sha256('weavespace-terminal-ui-v1:'+actorId+':'+terminalOrigin)`），iframe 重载后仍能看到/接入原会话。
- `POST /api/terminal/guard` 已在 Host 注册（只读四项计数，未启用 404，Host 关闭/异常 503）。
- 终端页已能：bootstrap → status → projects/sessions → 对已有活跃会话 `attach`；断流后有重连循环；`gap` 提示锚点 `terminal-gap-notice` 已存在；清理未确认锚点 `terminal-cleanup-warning` 已存在。
- T6-3 真实 Chrome 验证了 CMD/PS5.1 输入输出、多会话隔离、resize、Ctrl+C/中断、关闭释放、OSC52/XSS/存储/网络基线。

本切片需要补齐的缺口：

| 缺口 | 现状 | 风险/表现 |
| --- | --- | --- |
| 停用守卫未接入 Shell | `setEnabled('weavespace.terminal', false)` 直接停用，不查 Host guard | 有运行/等待审批会话时也能停用，违反 FR-09/PRE §4.3 |
| 同页断流重连会重复追加缓冲 | 重连收到 `attached` + `buffer` 后直接写入原 xterm | 屏幕出现重复输出；旧待发输入可能跨断线重放 |
| 断线期间仍可输入 | 仅按 `phase==='running'` 开放输入 | 断流/重连窗口内排队，可能违背“不重放输入” |
| 断流时 pending 输入未清 | 只在阶段变化/关闭时清队列 | 重连后可能补发断线前的旧输入 |
| 会话丢失静默 | attach `ERR_TERMINAL_NOT_FOUND` 后直接停止重连，标签仍显示旧状态 | Host 重启后界面像“还在运行”，写入失败也不说清 |
| 关闭后项目撤销无提示 | `closed` 帧不带新项目标签；UI 不刷新 sessions | 项目授权失效后只显示「会话已结束」，不知道原因 |
| 重载后已结束会话的清理诊断丢失 | 初始会话若已是 `closed/failed`，UI 直接跳过 attach | `unconfirmed` 重启提示在刷新后消失；最终只读输出也看不到 |
| 小尺寸/可访问性未完整实测 | 有基础样式和 tab 语义，但无 88px/窄宽/焦点/Tab 自动化断言 | 无法证明 FR-10 达标 |
| T6-4 无专属测试/证据 | 只有 T6-3 与既有回归 | 生命周期结论无固定 SHA 原始证据 |

## 3. 冻结实现决策（本计划提交后按此实施）

### 3.1 Shell 停用守卫

- 新增 `apps/shell/src/capabilities/terminal-guard.ts`（无 Node 内建依赖，可在浏览器/Node 测试）：
  - `createTerminalDeactivationGuard({ fetchImpl?, timeoutMs = 1500, isActive? })`。
  - `check()`：先 `GET /api/session-token`（`credentials:'same-origin'`、`cache:'no-store'`、`redirect:'error'`），再 `POST /api/terminal/guard`（JSON `{}`、`content-type: application/json`、`x-ws-token: <session token>`），总超时 1.5 s；令牌只留在调用局部，不写 DOM/日志/存储/返回值。
  - 判定（严格按 PRE §4.3）：
    - guard `404` → 视作终端服务未启用，允许停用（`decision:'allow', reason:'disabled'`）；
    - `200` 且 `{status:'ok', state:'known', activity}` 四项均为非负安全整数且全 0 → 允许（`idle`）；
    - `200` 且合法但任一项 >0 → 拒绝：`errorCode='ERR_TERMINAL_DEACTIVATE_BLOCKED'`，`reason='终端仍有会话或等待审批，请先在终端面板结束全部会话'`；
    - 其余情况（token 失败、非 200/404、JSON 形状/字段非法、网络异常、超时、被取消）→ fail-closed 拒绝：`errorCode='ERR_TERMINAL_GUARD_UNAVAILABLE'`，`reason='无法确认终端会话状态，已拒绝停用，请稍后重试'`。
  - 同步 `canDeactivate()`：从未启用且当前不活跃 → `true`；否则仅当最近一次已知快照为 `idle` 才 `true`；`noteActivated()` 在启用成功后把状态置为 `unknown`。用于阻止绕过 UI 直接 `runtime.deactivate`。
- `apps/shell/src/capabilities/registry.ts`：
  - 选项新增受信端口 `terminalDeactivationGuard?`（默认用上面的真实 fetch 实现；仅用于测试夹具注入受控端口）。
  - 注册终端插件时附加 `canDeactivate: () => guard.canDeactivate()`；不改变 `BUILTIN_PLUGINS` 既有终端注册行与默认关闭事实。
  - `setEnabled` 在 `pluginId==='weavespace.terminal' && enabled===false` 时，**先**执行 `await guard.check()`；拒绝则立刻返回 `{ok:false,errorCode,reason}`，不写偏好、不调用 `runtime.deactivate`。允许后再走原偏好写入与停用；启用终态成功后调用 `noteActivated()`。
  - 失败原因原样返回给 UI（现有 `CapabilityProvider.notice` / 插件管理页已有错误展示链路）。
- 既有 165 生命周期浏览器夹具（无 Host、离线隔离环境）通过 `CapabilityProvider` 新增可选受信 prop / registry 选项注入“受控空闲守卫”，保持“启用→刷新保持→停用→Tab 消失”原断言不变；真实 fetch 守卫由 T6-4 的 Node 纯测试 + 真实 Host/Chrome 测试覆盖，不冒充。

### 3.2 终端页重新接入与恢复（`apps/terminal/src`）

- `xterm-controller.ts` 新增 `reset()`：调用 `terminal.reset()`（清屏/重置终端状态，随后由 Host 缓冲重建画面），用于收到 `attached` 时避免同页断流重连把缓冲重复追加。
- `TerminalViewport.tsx`（`SessionTerminal`）：
  1. 移除“初始已 closed/failed 就不 attach”的跳过逻辑：对任何仍在 Host 会话列表中的会话执行只读 attach，接收 `attached/buffer/closed` 以恢复最终只读输出、`cleanup` 诊断（含 `unconfirmed`）；收到 `closed` 后结束，不进入重连循环。
  2. `attached` 事件：先 `reset()` 再清空待发队列，按 `gap` 更新缺口提示；不自动重放输入/中断/关闭。
  3. 进入重连（流断开/错误）时：清空待发队列、禁用该会话输入（`setInteractive(false)`）、显示 `reconnecting` 提示；`attached` 后按 Host 阶段重新决定可输入。
  4. `close`/`closed/failed` 之后调用一次 `client.sessions()` 刷新标签与状态（PRE §4.2 允许的唯一一次刷新），保留 `cleanup`；若 `projectLabel === '项目已不可用'`，界面显示固定提示「项目已不可用或授权已撤销，会话已关闭。」，禁止继续输入。
  5. attach `ERR_TERMINAL_NOT_FOUND`（Host 重启/账本丢失）或重连刷新找不到会话：把该会话标为 `failed`、停止重连、显示固定提示「会话已不存在（应用可能已重启），请移除该标签后重新新建。」；不自动新建。
  6. `ERR_TERMINAL_DISABLED`/`ERR_TERMINAL_FORBIDDEN`：停止重连，标记失败并显示对应固定中文；不静默。
  7. 写入/尺寸请求遇到 `ERR_TERMINAL_UNAVAILABLE`/`ERR_TERMINAL_FORBIDDEN`/`ERR_TERMINAL_DISABLED` 时显示固定中文提示（`NOT_RUNNING`/`NOT_FOUND` 仍由状态流接管，避免噪声）。
- `terminal-input.ts` 文案新增（冻结）：
  - `projectRevokedNotice: '项目已不可用或授权已撤销，会话已关闭。'`
  - `sessionLostNotice: '会话已不存在（应用可能已重启），请移除该标签后重新新建。'`
  - `unavailableNotice: '终端当前不可用'`（复用错误码映射 `ERR_TERMINAL_UNAVAILABLE` 的既有文案）
- `StatusBar.tsx` 新增 `projectRevoked`、`sessionLost` 展示（稳定锚点 `terminal-project-revoked`、`terminal-session-lost`），仍保留 `terminal-gap-notice`、`terminal-cleanup-warning`、`terminal-approval-closed`、`terminal-reconnect-notice`。
- `App.tsx` 初始加载不调用 `create`；仅 `sessions` 已有会话 attach。空态继续显示「会话由应用持有，关闭页面不会自动结束」。

### 3.3 小尺寸与可访问性

- `SessionTabs.tsx`：标签增加 `id`/`aria-controls`，`SessionTerminal` 窗格增加 `id`、`role="tabpanel"`、`aria-labelledby`；保留 `role=tablist/tab`、`aria-selected` 与关闭按钮 `aria-label`。
- `styles.css`：小尺寸下保持纵向可滚动、标签栏横向可滚动、按钮可换行不溢出；head 摘要最大宽度收窄；`:focus-visible` 焦点环保持 2px 可见。
- 真实 Chrome 断言：容器 360×88 时终端页可滚动（`scrollHeight > clientHeight`）、无页面级横向溢出、按钮/标签不互相重叠且可点击、Tab 可聚焦按钮并出现可见焦点环、可滚动到视口。若实测不合格再最小调整 CSS，不隐藏控件。

## 4. 测试计划（先红后绿）

### 4.1 新增纯/静态测试

1. `tests/spikes/terminal/contracts/terminal-shell-guard.test.mjs`
   - 空闲允许（校验 token 与 guard 请求方法/路径/头/凭据/缓存/重定向）；
   - 四项分别非 0 → 拒绝 + 固定原因 + `canDeactivate=false`；
   - guard 404 → 允许（未启用）；token 404/非 200/坏 JSON、guard 403/500/坏 JSON/缺字段/负数/非整数/`state!=='known'`、网络抛错、超时 → 全部 fail-closed 拒绝且原因固定；
   - 返回值/错误文案不含令牌；`noteActivated`/`canDeactivate` 状态流转；`timeoutMs` 小值测试超时。
2. `tests/spikes/terminal/ui/t6-4-terminal-lifecycle-static.test.mjs`
   - `xterm-controller.ts` 暴露 `reset` 且调用 `terminal.reset()`；
   - 终端页源码：`attached` 前 reset/清队列、重连清队列、`closed` 后刷新一次 sessions、`projectLabel==='项目已不可用'` 展示固定提示、`NOT_FOUND` 标记失败并停止重连且无自动 create；不新增桥/存储/日志/远程 URL；
   - `Shell registry.ts`：终端停用前调用守卫、拒绝时不改偏好、不调用 `runtime.deactivate`，`capabilities/terminal-guard.ts` 含 1500ms 超时、固定错误码/原因、无 console/存储/日志；
   - `StatusBar` 新锚点、标签 `aria-controls`/tabpanel、关键文案齐全。
3. 更新既有测试（仅必要的等价适配）：
   - `tools/browser/ui-f06-03a-lifecycle-fixture.tsx`：给 `CapabilityProvider` 与直接构造的 `terminalRegistry` 注入受控空闲守卫（仅测试夹具），保持 165 断言不变。
   - 若静态扫描/构建因新增文件触发精确清单变化，按等价安全断言更新并记录，不放宽禁止项。

### 4.2 真实 Chrome + 真实 Windows Host 浏览器测试

新增 `tests/spikes/terminal/ui/t6-4-terminal-lifecycle-browser.mjs`，并新增 Shell 夹具 `apps/shell/test-fixtures/t6-4-lifecycle.{html,tsx}`（真实 `createShellCapabilityRegistry` + 真实 `TerminalFrame` + 受信本地 preference；无测试后门绕过守卫）：

- `L01` 启用与挂载：初始禁用无 iframe；点击启用后出现 iframe 与真实终端页空态；无自动会话、无令牌/路径泄露。
- `L02` 运行中停用守卫：真实 CMD/PS5.1 会话运行 + 输出标记；Shell 点击停用 → 返回 `ERR_TERMINAL_DEACTIVATE_BLOCKED` + 固定原因，偏好仍为 true，iframe/标签仍在；Host guard 为 running=1。
- `L03` 折叠卸载/重挂 + 缺口：先输出 >64 KiB + 尾部唯一标记；卸载 iframe（模拟 Dock 收起）后 Host 会话仍 `running`、guard 不变；重新挂载后新终端页重新 attach：显示「仅显示最近输出…」缺口提示、尾部标记仅出现 1 次（未重放命令）、标签 1 个且运行中、无自动新建。
- `L04` 整页刷新：Shell 顶部页面 `Page.reload`，iframe 重载 + 新页面令牌；仍映射同一 UI 主体，重新接入同一会话；缺口提示与只读缓冲正确，无自动新建/无命令重放。
- `L05` 项目撤销：通过测试侧 `runtime.removeProject('project-a')` 撤销项目；Host 生命周期刷新关闭运行中会话；界面标签显示已结束、出现「项目已不可用或授权已撤销，会话已关闭。」、拒绝继续输入、guard 归零且不自动重建。
- `L06` 小尺寸/可访问性：夹具按 360×88 渲染终端；检查可纵向滚动到视口、无横向溢出、按钮/标签不重叠可点、Tab 键盘焦点可见、tab/tabpanel 语义与标签文案正确。
- `L07` Host 关闭与 fail-closed：关闭 Host 后：
  - Shell 停用请求返回 `ERR_TERMINAL_GUARD_UNAVAILABLE` 固定原因且偏好保持 true（不因 Host 不可用而误放行）；
  - 重载终端 iframe 显示确定性不可用页（固定中文，无崩溃、无原始异常/路径/令牌）；
  - 全程浏览器 console/log/exception/网络请求审计：仅两个回环 origin，无令牌/项目根/测试标记泄露，无存储写入（终端页 localStorage/sessionStorage 为 0）。

### 4.3 回归与门禁

- 新增纯测试 + 静态测试全绿；既有终端 77 项回归全绿；`npm run test:dev-launcher` 全绿。
- `typecheck`、`typecheck:apps`、`apps/terminal typecheck`、`build:shell`、`build:terminal`、`git diff --check` 全 0。
- `npm run test:p0` 全量（T6-3 基线 3561 项）。
- 真实 Chrome：T6-4 新套件全绿 + T6-3（11 项）+ T6-1（4 项）回归全绿；如本机可运行，补跑 `tools/browser/run-ui-f06-03a-lifecycle.ps1`。
- CI：`.github/workflows/terminal-04-ui.yml` 增加 T6-4 纯测试与真实 Chrome 生命周期步骤；推送固定提交后等 `TERMINAL-T6 04 UI security surface` success 并记录 run 链接。

## 5. 文件改动清单

| 区域 | 文件 |
| --- | --- |
| Shell 守卫 | `apps/shell/src/capabilities/terminal-guard.ts`（新）、`apps/shell/src/capabilities/registry.ts`、`apps/shell/src/capabilities/CapabilityContext.tsx`（可选受信守卫 prop） |
| Shell 测试夹具 | `tools/browser/ui-f06-03a-lifecycle-fixture.tsx`、`apps/shell/test-fixtures/t6-4-lifecycle.html`（新）、`apps/shell/test-fixtures/t6-4-lifecycle.tsx`（新） |
| 终端页 | `apps/terminal/src/xterm-controller.ts`、`apps/terminal/src/terminal-input.ts`、`apps/terminal/src/App.tsx`、`apps/terminal/src/components/TerminalViewport.tsx`、`apps/terminal/src/components/StatusBar.tsx`、`apps/terminal/src/components/SessionTabs.tsx`、`apps/terminal/src/styles.css` |
| 测试 | `tests/spikes/terminal/contracts/terminal-shell-guard.test.mjs`（新）、`tests/spikes/terminal/ui/t6-4-terminal-lifecycle-static.test.mjs`（新）、`tests/spikes/terminal/ui/t6-4-terminal-lifecycle-browser.mjs`（新） |
| CI/证据 | `.github/workflows/terminal-04-ui.yml`、`docs/evidence/terminal/t6-4-lifecycle-recovery.md`（新）、`docs/evidence/terminal/t6-4-lifecycle-recovery-verification/`（新） |

## 6. 非目标与约束

- 不改变 Host 冻结 wire 字段/错误码/限额；不新增端点；不改 `BottomDock` 业务分支；不改 AI/DSH 契约。
- 不提供跨 Host 重启恢复；Host 重启后旧会话只能显示丢失/不可用，不自动重建。
- 不宣称断线/重挂后屏幕逐字节还原；明确显示缺口提示，不重放输入/中断/关闭。
- 不承诺敌对父页面隔离（方案 A 已接受的 R1–R5 不变）。
- 不新增依赖、不放宽 `script-src`/`connect-src`/`frame-ancestors`；不合并 `main`、不发布。

## 7. 退出条件

- 计划文档先提交（本文件）→ 红测 TAP 保存 → 实现绿 → 固定提交 → 真实 Chrome/回归/CI 证据归档。
- 所有 §4 测试与门禁通过；若失败先保留首败与原始日志，再最小修复并重跑；不得跳过或放宽安全断言。
