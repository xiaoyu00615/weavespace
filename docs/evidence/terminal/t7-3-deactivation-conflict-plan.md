# T7-3 启停细化与冲突矩阵实施计划

日期：2026-12-24
分支：`wip/terminal-t5-03-closure-20261219`
基线提交：`92b65c7670f3ec1f38d6e9a939f4990d519f7b1d`（T7-2 证据与 CI 记录完成，工作区干净）
依据：`docs/evidence/terminal/t7-05-project-binding-settings-plan.md` §1/§3.3/§4/§5/§6、`t6-4-lifecycle-recovery.md`、`t6-4-lifecycle-recovery-plan.md`、`t6-closeout-summary.md`、`t7-1-project-binding.md`、`t7-2-settings-persistence.md`
状态：**T7-3 切片计划；先提交本计划到 git，再写红测、实现、固定提交验证与证据。本阶段不改 `main`、不发布、不合并，DSH 保持关闭，终端生产默认仍关闭。**

## 1. 目标

在 T6-4 既有 fail-closed 停用守卫、固定文案、1.5 s 超时与方案 A 安全边界不变的前提下：

1. **停用后二次复核与回滚**：Shell 在 `weavespace.terminal` 停用请求中，首次 guard 允许且停用流程完成后，再调用一次 `guard.check()`；第二次仍允许才算停用成功；第二次为 busy/unavailable 或异常时立即回滚偏好与插件状态，返回固定错误码与文案（`ERR_TERMINAL_DEACTIVATE_RACE` / `ERR_TERMINAL_DEACTIVATE_ROLLBACK_FAILED`），不记录令牌、会话或异常细节。
2. **冲突矩阵与真实 Chrome 证据**：用真实 Host + 真实 Shell 注册表/偏好 + 真实终端页验证：空闲停用成功→重启用（空态、无自动会话、设置保留）；多 Shell 页面共享 Host 计数时第二页面同样被拒；等待审批中停用被拒、取消审批后未启动且可停用；运行中关闭请求 `closing` 期间停用被拒、确认释放后可停用；重载后设置/默认项目/会话重连一致；全程无强制停用、无自动重放、无自动新建。
3. **契约与文档同步**：新增错误码与固定原因只进入 Shell 停用守卫/注册表层，不改 `/api/terminal/guard` 请求响应结构、不改 Host 端点、不改 `settings` 链路；完成 `t7-3-deactivation-conflict.md` 与验证证据，更新总计划 §9 状态行。

本切片**不实现**：外部修改提示 `terminal-external-hint` 与真实终端改文件 + Shell 冲突集成（T7-4）；不改变既有 11 个端点、错误码、限额、审批、PTY、CSP/Origin 与 xterm 选项；不关闭 Host 终端服务来“配合”插件停用。

## 2. 现状与缺口（基线 `92b65c76`）

- `apps/shell/src/capabilities/registry.ts` 的 `setEnabled(pluginId, enabled)` 对终端停用只在写偏好前调用一次 `terminalDeactivation.check()`；`runtime.deactivate(pluginId)` 成功后直接返回 `{ok:true}`。首次检查通过到 iframe 卸载之间若 Host 出现新会话（例如另一个 Shell 页面/并发创建），会出现“Shell 已停用但 Host 会话仍运行且无 UI 入口”的窄竞态。
- `apps/shell/src/capabilities/terminal-guard.ts` 只导出 `ERR_TERMINAL_DEACTIVATE_BLOCKED` 与 `ERR_TERMINAL_GUARD_UNAVAILABLE`；无二次复核/回滚错误码与固定原因常量。
- 既有 T6-4 真实 Chrome 覆盖运行中停用被拒、Host 关闭 fail-closed、卸载/重挂/整页重载、项目撤销与 88px；未覆盖空闲停用成功→重启用、第二 Shell 页面受阻、待审批取消、`closing` 阻塞、设置/默认项目/会话重载一致性。
- 165 生命周期夹具 `tools/browser/ui-f06-03a-lifecycle-fixture.tsx` 注入 `idleTerminalGuard`（每次 `check()` 均返回 allow idle）；165 测试中终端启用/重载/停用链路需继续通过，不允许为适配放宽断言。
- 既有测试 `terminal-shell-guard.test.mjs`、`t6-4-terminal-lifecycle-static.test.mjs`、`terminal-registry.test.mjs` 断言当前单次检查/常量/无日志边界；T7-3 只能做等价扩展，不得删除已有安全断言。

## 3. 冻结实现决策

### 3.1 守卫常量（`apps/shell/src/capabilities/terminal-guard.ts` 增补）

- 保留全部既有导出、判定、固定文案、`TERMINAL_GUARD_TIMEOUT_MS = 1500`、`canDeactivate()` 保守逻辑与无日志/无存储/无桥约束。
- 新增只读常量（导出供注册表与测试共用）：
  - `TERMINAL_DEACTIVATE_RACE_CODE = 'ERR_TERMINAL_DEACTIVATE_RACE' as const`
  - `TERMINAL_DEACTIVATE_ROLLBACK_FAILED_CODE = 'ERR_TERMINAL_DEACTIVATE_ROLLBACK_FAILED' as const`
  - `TERMINAL_DEACTIVATE_RACE_REASON = '停用期间检测到终端会话或状态无法确认，已取消停用，请核对后重试'`
  - `TERMINAL_DEACTIVATE_ROLLBACK_FAILED_REASON = '停用结果未确认，请刷新并核对插件状态与终端会话'`
- 不把上述错误码加入 Host `packages/contracts/terminal.ts` 的 `TerminalWireErrorCode`（它们是 Shell 本地停用结果，不是 HTTP 线错误码）；不改变 `/api/terminal/guard` 的四计数/五点响应形状。

### 3.2 注册表停用后复核与回滚（`apps/shell/src/capabilities/registry.ts`）

仅在 `pluginId === terminalManifest.id && enabled === false` 分支生效，沿用既有结构 `diagnostics.observeToggle(...)`：

1. **首次检查（保持现状）**：写偏好前 `const result = await terminalDeactivation.check()`；`!result.ok` 直接返回 `{ok:false, errorCode: result.errorCode, reason: result.reason}`，不写偏好、不动运行时、不调用第二次检查。
2. **停用路径**：写偏好 `false`（失败返回既有 `ERR_PLUGIN_PREFERENCE_UNAVAILABLE`）→ `runtime.deactivate(pluginId)`（失败沿用既有回滚偏好与错误返回）。
3. **停用成功后复核**：仅在终端插件且 `deactivate` 成功时再次调用 `terminalDeactivation.check()`（用 `try/catch` 包住，异常按不可用处理，不向上抛出异常文本）。
   - 第二次 `check()` 返回 `ok:true` → 返回 `{ok:true}`（停用成功）。
   - 第二次不允许（busy / unavailable / 异常）→ 执行回滚：
     - 记录停用前事实：`previousPreference`、`wasActive = record.status === 'ACTIVE'`（在 `deactivate` 前捕获）。
     - 恢复偏好：`preferenceStore.set(pluginId, previousPreference)`（无 store 视作成功）。
     - 恢复插件：`wasActive` 为真时 `await runtime.activate(pluginId)` 并要求返回状态为 `'ACTIVE'`；成功恢复后调用 `terminalDeactivation.noteActivated()` 将守卫快照重置为 `unknown`（保守，后续直接停用仍需重新证明空闲）。`wasActive` 不为真时按无法确认原状态处理，不把插件激活为比原来更宽松的状态。
     - 两项恢复都尝试（不因偏好恢复失败而跳过插件恢复），用 `try/catch` 收敛异常，不返回/记录异常文本。
     - 全部恢复成功（偏好恢复成功且 `wasActive` 恢复为 `ACTIVE`）→ `{ok:false, errorCode:TERMINAL_DEACTIVATE_RACE_CODE, reason:TERMINAL_DEACTIVATE_RACE_REASON}`。
     - 任一恢复失败 → `{ok:false, errorCode:TERMINAL_DEACTIVATE_ROLLBACK_FAILED_CODE, reason:TERMINAL_DEACTIVATE_ROLLBACK_FAILED_REASON}`。
4. **不引入强制停用**：不调用 `runtime.deactivate(pluginId, {force:true})`；不隐藏/忽略 `canDeactivate()` 判定；不关闭 Host 终端进程/服务；不自动新建/重放/清理 Host 会话。失败时已由 Host 创建的会话仍可在重新启用后看到/处理，或由 Host 正常生命周期结束。
5. **不记录详情**：回滚与新错误结果不包含令牌、会话 ID、项目路径、异常消息；不新增 `console`/存储/网络请求。
6. **可测试的纯逻辑接缝**：为避免 Node 纯测试直接导入含 `.tsx`/JSON 的注册表，将“停用成功后二次复核 + 回滚”抽成无 DOM/React/网络依赖的纯模块 `apps/shell/src/capabilities/terminal-deactivation.ts`（导出 `confirmTerminalDeactivation`，只接收 `guard`、`runtime` 的最小 `activate` 端口、`preferenceStore` 的最小 `set` 端口与 `wasActive`/`previousPreference`）；`registry.ts` 在终端停用 `runtime.deactivate` 成功后调用它，按返回值决定 `{ok:true}` 或回滚失败/竞态错误。纯测试用真实 `createTerminalDeactivationGuard`（stub `fetch`）+ 真实 `createPluginPreferenceStore`（内存存储）驱动该模块；真实 `createShellCapabilityRegistry` 的完整接线由静态测试与真实 Chrome 夹具覆盖。

### 3.3 既有边界

- Shell 插件偏好只控制 Dock UI 入口，不是 Host 执行授权；Host 终端服务生命周期仍由受信启动参数 `--terminal` 与 `createTerminalHostStartup` 决定，不会因插件停用而关闭。
- 停用成功仍要求 Host 空闲且复核仍空闲；等待审批、启动中、运行中、关闭中都会阻塞停用。禁止用强制停用绕过 Host 准入或强杀用户工作。

### 3.4 真实 Chrome 冲突矩阵（新夹具）

新增 `apps/shell/test-fixtures/t7-3-deactivation-conflict.{html,tsx}`：
- 真实 `createShellCapabilityRegistry({preferences: createPluginPreferenceStore(window.localStorage)})`，不注入守卫（走真实 `/api/terminal/guard`）；
- 通过真实 `BottomPanelContent`（含 `activeProjectId` 白名单）→ 终端贡献 → 真实 `TerminalFrame` 挂载终端页，仅当插件 `isActive('weavespace.terminal')` 时渲染；
- 控件：启用/停用按钮、`project-a`/`project-b` 提示切换、输出 `active` 与 `guard-result`；无自身 fetch/存储/令牌。

新增 `tests/spikes/terminal/ui/t7-3-deactivation-conflict-browser.mjs`（真实 Host 启动使用 `createTerminalHostStartup`，带受控注入端口：`runConfirmation` 可暂停/放行以产生真实 `pendingApproval`；`createAdapter` 包装真实 `createWindowsPtyAdapter(config)`，仅在需要 `closing` 窗口时延迟真实 owner 的 `release()` 完成信号，其余仍执行真实 PTY/真实 Host 状态机；审批为确定性注入允许/暂停端口，不冒充原生人工弹窗）：

- `D01-idle-disable-reenable`：默认关闭→启用（空态、无自动会话、Host `sessions` 为空）→空闲停用成功（第二次复核仍 idle，偏好保存为 `false`、插件 inactive、iframe 卸载、Host 计数 0）→重启用后空态、无自动新建、Host 会话仍 0。
- `D02-second-shell-page-blocked`：启用并保存一组非默认设置；第一页创建真实运行中会话（PS5.1 或 CMD，留下输出标记）；打开第二 Shell 页面（同 fixture、同浏览器存储）等待其就绪且终端启用；第二页点击停用→真实 Host 守卫返回 `running=1`，固定显示 `ERR_TERMINAL_DEACTIVATE_BLOCKED` 与原因「终端仍有会话或等待审批，请先在终端面板结束全部会话」，第二页偏好仍为 `true`、插件仍 active；第一页会话仍在运行、计数为 1。
- `D03-pending-approval-blocks-then-cancel`：在同页启用（如已停用则先重启用，保持设置持久化）；设置 `runConfirmation` 暂停后新建会话→标签/状态显示「等待本机确认」，Host 守卫 `pendingApprovals=1`；Shell 停用→固定阻塞原因且偏好不变；点击取消/关闭该待审批会话→Host 会话变 `closed` 且从未启动（`everActive=false` 对应固定提示「本机审批未通过、已取消或超时，会话未启动。」），守卫归零；随后空闲停用成功（二次复核 idle）。
- `D04-closing-blocks-then-release`：重启用；暂停审批关闭（正常允许）创建运行中会话；启用 release 延迟门并点击结束会话→Host 守卫 `closing >= 1` 期间 Shell 停用被固定阻塞原因拒绝且偏好不变；放行真实 cleanup→Host 返回 `released`、守卫四项全 0、会话 `closed`；随后停用成功。
- `D05-reload-consistency`：启用状态与一组保存设置下（默认配置为 PS5.1、跟随当前项目 `true`、字号 `16`、光标闪烁 `true`），夹具提示切换为 `project-b`；创建会话前/后整页重载：偏好保持启用、终端 iframe 重新加载并重连/显示空态或原会话（按用例顺序无自动新建），设置面板回显保存值、新会话面板默认项目为 `project-b` 且默认配置为 PS5.1；现有会话重载后仍为同一 `sessionId`、输出标记不重复/不重放；Host 会话计数不增。设置本身跨 Host 重启持久化沿用 T7-2 真实进程证据，本用例不重复重启 Host。

审计：每个用例/结尾检查无未捕获异常、无禁止网络 origin、无令牌/项目根/命令输出泄漏到 DOM/存储/控制台；终端页仍无 `localStorage`/`sessionStorage` 写入；Shell 存储只保存既有偏好键且不含令牌/路径/命令。若注入延迟/暂停导致测试不稳定，保留首败并如实记录，不把未发生状态写成通过。

### 3.5 165 兼容

- 165 夹具注入的 `idleTerminalGuard` 每次 `check()` 返回 allow idle，满足“首次允许→停用→二次允许”；预期既有 165 断言无需修改。若实际受影响，只允许按既有行为做等价适配并保留全部启用/重载/停用/存储/偏好断言（不放松守卫）。

## 4. 测试计划（先红后绿）

### 4.1 新增纯测试：`tests/spikes/terminal/contracts/terminal-shell-toggle.test.mjs`

使用真实 `createTerminalDeactivationGuard`（stub `fetch`，真实 `check()` 与 `noteActivated()`/`canDeactivate()` 状态机）、真实 `createPluginPreferenceStore`（内存存储）与注入的 `runtime.activate` 端口驱动 `confirmTerminalDeactivation`（真实注册表接线由 §4.2 静态断言与 §4.3 真实 Chrome 覆盖）：

- `T73-T01 idle→busy`：默认启用终端（偏好 true）；守卫第一次 allow idle，第二次 `check()` 返回 busy（四计数任一）；断言：`check` 调用 2 次；偏好从 true 写 false 后恢复为 true；运行时先 `deactivate` 后 `activate`；结果为 `{ok:false, errorCode:'ERR_TERMINAL_DEACTIVATE_RACE', reason:固定原因}`；插件恢复 ACTIVE；`noteActivated`/`canDeactivate` 回到保守（再次直接停用仍需检查）；结果 JSON 不含令牌/秘密。
- `T73-T02 idle→unavailable（含抛异常）`：第二次返回 `unavailable`/抛异常同样回滚并返回 `ERR_TERMINAL_DEACTIVATE_RACE`，偏好/状态恢复，不泄漏异常文本。
- `T73-T03 idle→idle`：两次 allow idle；偏好 false、插件 INACTIVE、`check` 调用 2 次、结果 `{ok:true}`；停用后再启用时 `noteActivated()` 生效、不调用第二次检查。
- `T73-T04 rollback-preference-fails`：第二次 busy；偏好 `set` 在回滚时失败→结果 `ERR_TERMINAL_DEACTIVATE_ROLLBACK_FAILED` 与固定原因；插件仍尝试恢复 ACTIVE；偏好保留 false（如实）；无异常/秘密。
- `T73-T05 rollback-reactivate-fails`：第二次 busy；注入/包装运行时使恢复 `activate` 返回非 ACTIVE 或抛错→结果 `ERR_TERMINAL_DEACTIVATE_ROLLBACK_FAILED`；偏好已恢复；不抛出。
- `T73-T06 first-check-denied-untouched`：首次 busy/unavailable 直接返回既有 `ERR_TERMINAL_DEACTIVATE_BLOCKED`/`ERR_TERMINAL_GUARD_UNAVAILABLE` 与固定原因；只调用 1 次 `check`、偏好未写、运行时未 `deactivate`；启用路径与非终端插件停用不触发二次检查。
- `T73-T07 two-pages-shared-count`：两个独立偏好存储 + 各自守卫实例（真实 `createTerminalDeactivationGuard`，共享同一“Host 计数”stub `fetch`，模拟第二页面/共享 Host 会话）首次 busy 分别返回既有固定阻塞错误且偏好不变；空闲后各自停用/回滚行为一致。

### 4.2 新增静态测试：`tests/spikes/terminal/ui/t7-3-deactivation-static.test.mjs`

- `terminal-guard.ts` 含四个新常量与精确固定原因、保留既有错误码/原因/`1500`/无日志/无存储/无桥断言；
- `registry.ts`：终端停用分支包含两次 `await terminalDeactivation.check()`，第一次位于偏好写入之前、第二次位于 `runtime.deactivate` 成功之后；回滚恢复 `previousPreference`、仅在停用前 ACTIVE 时 `runtime.activate` 并要求 ACTIVE、成功后 `noteActivated()`；返回 `TERMINAL_DEACTIVATE_RACE_CODE`/`TERMINAL_DEACTIVATE_ROLLBACK_FAILED_CODE`；无 `force` 停用、无新增 console/存储/日志；
- 不变式：`/api/terminal/guard` 线契约未改、终端页与 T7-2 `settings` 文件/端点断言保持、`T7-1/T7-2` 既有静态断言仍通过。

### 4.3 真实 Chrome：`tests/spikes/terminal/ui/t7-3-deactivation-conflict-browser.mjs`

按 §3.4 的 `D01`–`D05` 与审计要求执行；证据写入 `docs/evidence/terminal/t7-3-deactivation-conflict-verification/`（`summary.json`、stdout/日志、截图可按需）并在结果文档记录摘要。

### 4.4 既有测试回归与等价影响

| 测试 | 预期/要求 |
| --- | --- |
| `terminal-shell-guard.test.mjs`、`terminal-registry.test.mjs`、`t6-4-terminal-lifecycle-static.test.mjs` | 应无需修改即通过；若仅因新常量/二次调用静态匹配受影响，只做等价扩展并保留全部既有安全断言 |
| `t6-4-terminal-lifecycle-browser.mjs` | 全量回归（运行中阻塞、卸载/重挂/重载、项目撤销、88px、Host 关闭 fail-closed）；不得降低断言 |
| `165-ui-f06-03a-lifecycle.test.mjs` | 按既有环境变量方式运行；预期 16/16 通过；如需修改夹具，仅保持注入 idle guard 原语义 |
| 终端纯测试全集、T7-2 聚焦测试、T6-5 扫描 | 全部回归；扫描规则不放宽 |
| `npm run test:p0` | 全量 3561 项保持通过（本机环境使用长路径 TEMP 变量） |
| typecheck / build / `git diff --check` | 全部退出码 0 |

### 4.5 文件改动清单

| 区域 | 文件 |
| --- | --- |
| Shell 守卫/注册表 | `apps/shell/src/capabilities/terminal-guard.ts`、`apps/shell/src/capabilities/terminal-deactivation.ts`（新纯模块）、`apps/shell/src/capabilities/registry.ts` |
| 测试/夹具 | 新 `tests/spikes/terminal/contracts/terminal-shell-toggle.test.mjs`、`tests/spikes/terminal/ui/t7-3-deactivation-static.test.mjs`、`tests/spikes/terminal/ui/t7-3-deactivation-conflict-browser.mjs`、`apps/shell/test-fixtures/t7-3-deactivation-conflict.{html,tsx}` |
| 证据/CI/计划 | 新 `docs/evidence/terminal/t7-3-deactivation-conflict.md`、`docs/evidence/terminal/t7-3-deactivation-conflict-verification/`；更新 `docs/evidence/terminal/t7-05-project-binding-settings-plan.md` §9 状态行；`.github/workflows/terminal-04-ui.yml` 在既有步骤之后追加 T7-3 纯/静态与真实 Chrome 步骤（不改旧步骤） |

## 5. 验证顺序与门禁

1. 先提交本计划到 git（先于任何 T7-3 生产代码）。
2. 先写新增测试与必要的等价测试更新，在未改生产代码的固定基线上运行并保存红测 TAP（`t7-3-deactivation-conflict-verification/red-first.tap`），保留导入/缺功能失败为首败记录。
3. 实现 §3.1/§3.2 后，在固定提交上运行：
   - 新增纯/静态测试、既有守卫/注册表/T6-4 静态/客户端/设置/扫描测试；
   - 真实 Chrome：T7-3（D01–D05）与 T6-1（4）、T6-3（11）、T6-4（8）、T6-5（5）、T7-1（5）、T7-2（4）回归；
   - 165 生命周期（按既有环境变量方法与 UTF-8 记录整理）、`npm run test:dev-launcher`；
   - `npm run typecheck`、`npm run typecheck:apps`、`npm --prefix apps/terminal run typecheck`、`npm run build:shell`、`npm run build:terminal`、`git diff --check`；
   - `npm run test:p0`；
   - 推送固定提交并等待 `TERMINAL-T6 04 UI security surface` CI 成功，记录运行号与结论。
4. 首败若出现：原样保留日志与上下文，最小修复后重跑；不删除首败证据，不把未运行证据写成通过。
5. 证据文档 `t7-3-deactivation-conflict.md` 记录：固定 SHA、红测/首败、等价更新、纯测试与真实进程/浏览器结果、注入端口边界（审批暂停与关闭延迟用于确定性触发真实状态，不冒充原生人工确认）、已知本机 Node 版本差异、未合并 `main`/未发布/DSH 关闭/终端默认关闭；完成后更新总计划 §9 的 T7-3/T7-4 状态表。

## 6. 非目标与边界

- 不合并 `main`、不发布、不打 tag、不改版本、DSH 保持关闭、终端默认关闭。
- 不新增依赖、不放宽 CSP/Origin/`Sec-Fetch-Site`/令牌/审批/T13 约束；不新增 `postMessage` 桥/跨源存储/父页面写桥；不修改 Host 端点集合与 `/api/terminal/guard` 响应结构。
- 不实现强制停用、不关闭 Host 终端服务、不自动结束用户会话绕过守卫、不重放输入/审批/关闭、不自动新建会话。
- 不改 `settings` 四项契约/固定文件/T7-1 iframe hash 形态；不实现 `terminal-external-hint` 与真实终端改文件集成（T7-4）。
- 方案 A 残余风险 R1–R5 不变；不宣称敌对父页面隔离。

## 7. 退出条件

- 本计划已先于任何 T7-3 代码提交并推送；红测 TAP、固定提交证据与结果文档完整。
- 新增纯/静态测试、`D01`–`D05` 真实 Chrome 冲突矩阵、T6-4/T6-1/T6-3/T6-5/T7-1/T7-2 回归、165、开发启动器、全量 P0、三处 typecheck、Shell/终端构建与 `git diff --check` 全绿；CI 成功。
- 工作区干净、`main` 未动、未发布、DSH 关闭、终端默认仍关闭。
