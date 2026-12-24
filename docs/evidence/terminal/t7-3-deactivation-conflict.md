# T7-3 启停细化与冲突矩阵实施结果与证据

日期：2026-12-24
分支：`wip/terminal-t5-03-closure-20261219`
计划提交：`e9217518`（`docs(terminal): plan T7-3 deactivation detail and conflict matrix`）、`205b45f8`（`docs(terminal): clarify T7-3 pure test seam before tests`）
实现提交：`cffdd326`（`feat(terminal): add T7-3 deactivation recheck, rollback and conflict matrix`）
基线：`92b65c76`（T7-2 证据与 CI 记录完成）
状态：**T7-3 已完成本地验证与固定提交验证；证据在本目录保留；CI 结论见 §6。未改 `main`、未发布、DSH 关闭、终端默认仍关闭。**

## 1. 交付内容

在方案 A（独立 loopback origin、无 postMessage 桥、Shell 侧零令牌、无危险渲染、偏好不是执行授权）与 T6-4 既有 fail-closed 停用守卫不变的前提下，本切片交付：

1. **Shell 停用守卫常量**（`apps/shell/src/capabilities/terminal-guard.ts`）：
   - 新增只读常量：
     - `TERMINAL_DEACTIVATE_RACE_CODE = 'ERR_TERMINAL_DEACTIVATE_RACE'`
     - `TERMINAL_DEACTIVATE_ROLLBACK_FAILED_CODE = 'ERR_TERMINAL_DEACTIVATE_ROLLBACK_FAILED'`
     - `TERMINAL_DEACTIVATE_RACE_REASON = '停用期间检测到终端会话或状态无法确认，已取消停用，请核对后重试'`
     - `TERMINAL_DEACTIVATE_ROLLBACK_FAILED_REASON = '停用结果未确认，请刷新并核对插件状态与终端会话'`
   - 既有 `TERMINAL_GUARD_TIMEOUT_MS = 1500`、`ERR_TERMINAL_DEACTIVATE_BLOCKED` / `ERR_TERMINAL_GUARD_UNAVAILABLE`、固定原因、四项活动计数判定、`canDeactivate()` 保守逻辑、无日志/无存储/无桥/无 `postMessage` 约束全部保持。
   - 新错误码只属于 Shell 本地停用结果，不进入 `packages/contracts/terminal.ts` 的 HTTP 线错误枚举；`/api/terminal/guard` 的请求与响应形状未改。
2. **纯复核与回滚模块**（新文件 `apps/shell/src/capabilities/terminal-deactivation.ts`）：
   - 导出 `confirmTerminalDeactivation(options)`，接收 `pluginId`、`wasActive`、`previousPreference`、最小 `runtime.activate` 端口、可选最小 `preferenceStore.set` 端口与真实 `TerminalDeactivationGuardPort`；无 DOM/React/网络/存储/日志。
   - 停用成功后再次调用 `guard.check()`（异常按不通过处理）：
     - 第二次 `ok:true` → 返回 `{ok:true}`；
     - 第二次 busy/unavailable/异常 → 恢复偏好为 `previousPreference`（失败也继续尝试插件恢复）；仅当 `wasActive` 为真时 `runtime.activate(pluginId)` 并要求返回状态为 `'ACTIVE'`；成功恢复时调用 `guard.noteActivated()` 重置守卫快照为未知/保守；
     - 偏好与插件均恢复成功 → 固定 `ERR_TERMINAL_DEACTIVATE_RACE` + 固定原因；
     - 任一恢复失败（含先前不是 `ACTIVE` 无法确认原状态）→ 固定 `ERR_TERMINAL_DEACTIVATE_ROLLBACK_FAILED` + 固定原因；
     - 不返回令牌、会话 ID、项目路径、异常文本。
3. **注册表接线**（`apps/shell/src/capabilities/registry.ts`）：
   - 终端停用流程保持：首次 guard 检查（写偏好前）→ 写偏好 `false` → `runtime.deactivate(pluginId)`；停用失败仍按既有逻辑恢复偏好并返回错误。
   - 在 `runtime.deactivate(pluginId)` 前捕获 `const wasActive = record.status === 'ACTIVE'`；仅在终端插件 `deactivate` 成功后 `return confirmTerminalDeactivation({...})`；非终端插件与启用路径行为不变。
   - 不调用 `runtime.deactivate(pluginId, {force:true})`，不关闭 Host 终端服务，不自动新建/重放/结束用户会话。
4. **测试与夹具**：
   - 新纯测试 `tests/spikes/terminal/contracts/terminal-shell-toggle.test.mjs`（`T73-T01..T07`）：真实 `createTerminalDeactivationGuard`（stub `fetch`）+ 真实 `createPluginPreferenceStore`（内存存储）+ 注入 `runtime.activate` 端口，覆盖 idle→busy、idle→unavailable/抛出、idle→idle、偏好回滚失败、插件恢复失败/抛出、首次拒绝与非 ACTIVE 前态、两 Shell 页面共享 Host 计数与独立偏好。
   - 新静态测试 `tests/spikes/terminal/ui/t7-3-deactivation-static.test.mjs`（`T73-S01..S04`）：固定常量/原因、最小纯模块、注册表二次确认顺序与无强制停用、线契约/终端页/设置面板边界不变。
   - 新真实 Chrome 夹具 `apps/shell/test-fixtures/t7-3-deactivation-conflict.{html,tsx}`：真实 `createShellCapabilityRegistry` + 真实偏好存储 + 真实 Host guard fetch + 生产 `BottomPanelContent`（`activeProjectId` 白名单）→ 终端贡献 → 真实 `TerminalFrame` → 真实终端页；无测试自身 fetch/存储/桥。
   - 新真实 Chrome 矩阵 `tests/spikes/terminal/ui/t7-3-deactivation-conflict-browser.mjs`：`D01`–`D06`（见 §3.3）。

## 2. 与计划的对照及偏离

- `t7-3-deactivation-conflict-plan.md` §3.1–§3.4 的决策均按计划落地；唯一计划增补是 §3.2 第 6 条/§4.1 的“纯逻辑接缝”：Node 纯测试无法直接导入含 `.tsx`/JSON 的 `registry.ts`，因此在写测试前通过 `205b45f8` 明确将复核/回滚抽成无 React 依赖的 `terminal-deactivation.ts`，纯测试驱动该模块；真实注册表接线由 `T73-S03` 静态断言与真实 Chrome 夹具覆盖。未改变任何安全边界或行为目标。
- 既有测试**无需等价修改**：`terminal-shell-guard.test.mjs`、`terminal-registry.test.mjs`、`t6-4-terminal-lifecycle-static.test.mjs`、`t6-4-terminal-lifecycle-browser.mjs`、`165-ui-f06-03a-lifecycle.test.mjs` 与夹具均保持原样通过；未删除或放宽任何既有断言。
- **测试侧首败/修正（如实记录，非生产缺陷）**：
  1. 实现前在基线代码上试跑新浏览器矩阵时，`D01/D05/D02/D03` 通过，`D04` 失败于测试自身的审计假设：真实 PowerShell 提示符会合法地在 xterm 屏幕子树显示项目目录。修正为“完整 DOM 不得含令牌；UI chrome（排除 xterm 屏幕子树）不得含项目根路径”，并把该边界写入用例限制；原始输出保存在 `pre-implementation-browser-trial.txt`。
  2. 实现后首次运行浏览器矩阵时，`D05` 的“重载后输出标记仅出现一次”断言失败：测试把标记直接写进 PowerShell 命令，终端回显命令与输出各出现一次。改为 `Write-Output ('WS-T73-REL-' + 'OK')` 使输入命令不含连续标记、仅输出含标记后通过；该次失败日志被后续通过运行覆盖，未保留原始文件。
  3. 红测 TAP 在写测试阶段修正过两处测试自身脚本错误（纯测试误把 registry 的首次 guard 检查放进 helper 的 stub 序列、静态测试切片未包含 `return` 关键字），修正后先红（10 项失败）再实现转绿；未放宽安全断言。
- 未发现生产代码缺陷；实现后 T7-3 浏览器矩阵重跑全绿。

## 3. 本地验证结果（固定提交 `cffdd326`）

| 项目 | 结果 | 证据文件 |
| --- | --- | --- |
| 红测（未改生产代码，基线 `92b65c76`/计划提交 `205b45f8`） | 21 项 = 11 过 / 10 失败（退出码 1；失败均为 `TERMINAL_DEACTIVATE_RACE*` 常量缺失、`terminal-deactivation.ts` 不存在或注册表未接二次确认；既有 T64 守卫/静态用例保持通过） | `red-first.tap` |
| T7-3 聚焦纯/静态测试 | **27/27** 通过（T73-T01..T07、T73-S01..S04 及既有 T02BA、T64-G、T64-S） | `t7-3-pure.tap` |
| 终端纯回归（全部 `tests/spikes/terminal/**/*.test.mjs` + `156-ui-f04-02-bottom-panel.test.ts`） | 345 项 = 344 过 / 1 失败；唯一失败为已知本机 Node 版本断言 `terminal-native-owner.test.mjs` T03CB1-P01（本机 `v22.23.4`，断言/CI 为 `v22.23.5`），与本切片无关 | `terminal-pure-regression.tap` |
| 架构测试（`11-architecture.test.ts`） | 6/6 通过（未新增插件 fs 访问） | `gates.txt` |
| 开发配置/启动器 | 9/9 通过 | `gates.txt` |
| 真实 Chrome T7-3 矩阵 | 6/6 用例通过（D01–D06） | `t7-3-deactivation-conflict-browser-summary.json`、`t7-3-deactivation-conflict-browser-stdout.txt`、`t7-3-browser-stdout.txt` |
| 真实 Chrome 回归 T6-1 / T6-3 / T6-4 / T6-5 / T7-1 / T7-2 | T6-1 4/4、T6-3 11/11、T6-4 8/8、T6-5 5/5、T7-1 5/5、T7-2 4/4 全部通过 | 各 `*-summary.json` / `*-stdout.txt` |
| 165 Shell 生命周期真实 Chrome | 16/16 PASS，JSON `exit:0` | `lifecycle-165-stdout.txt` |
| 全量 P0 | **3561 项 = 3558 过 / 0 失败 / 2 跳过 / 1 待办**（长路径 `TEMP/TMP/TMPDIR`） | `p0-excerpts.txt` |
| typecheck（root / apps / terminal） | 全部 exit 0 | `gates.txt` |
| `build:shell` / `build:terminal` | 全部 exit 0 | `gates.txt` |
| `git diff --check` | exit 0 | `gates.txt` |

### 3.1 红测失败清单

- `T73-T01..T07`：`terminal-deactivation.ts` 不存在/无导出（导入失败）。
- `T73-S01`：`terminal-guard.ts` 尚无 race/rollback 常量与固定原因。
- `T73-S02`：`terminal-deactivation.ts` 尚未创建。
- `T73-S03`：注册表尚未 import/调用二次确认。
- `T73-S04` 与既有 T64 用例红测时已通过（守卫线契约/终端页边界本就不应有新错误码）。

### 3.2 真实 Chrome T7-3 用例摘要（固定提交 `cffdd326`）

- `D01-idle-disable-reenable`：默认关闭→启用挂载真实终端 iframe、空态、Host `sessions` 为空、guard 四项为 0、偏好写 `true`；空闲停用经两次 idle guard 确认成功（返回 `{ok:true}`、偏好变 `false`、iframe 卸载、Host 计数 0、无会话）；重启用后空态、无自动新建、Host 会话仍 0。
- `D05-reload-consistency`：保存默认配置 `windows-powershell-5.1`、跟随 true、字号 16、光标闪烁 true；新建面板默认项目 `project-b`、默认配置 PS5.1、提示「默认跟随当前项目，可更改」；重载 Shell 页后设置、提示与默认项一致；创建 PS5.1 会话并输出 `WS-T73-REL-OK`；再次整页重载后同一 `sessionId` 重连为运行中、输出标记仅出现 1 次、xterm 属性与内联字号仍为 16/true/16px、终端 iframe `src` 精确为 `terminalOrigin + '/#project=project-b'`（无 query/令牌）、设置与新建面板默认项一致、guard.running=1、Host 仅 1 个 running 会话。
- `D02-second-shell-page-blocked`：第二 Shell 页面（同夹具、共享浏览器存储）就绪且终端启用；第一页运行中会话时第二页停用→真实 Host 守卫返回 `running=1`，第二页得到 `ERR_TERMINAL_DEACTIVATE_BLOCKED` 与固定原因「终端仍有会话或等待审批，请先在终端面板结束全部会话」，第二页偏好仍为 true、插件仍 active；第一页仍 active 且会话仍运行。
- `D03-pending-approval-blocks-then-cancel`：关闭运行中会话后，用受控暂停的审批端口创建会话→标签「等待本机确认」、Host `pendingApprovals=1`；Shell 停用被固定阻塞拒绝且偏好不变；在终端页取消待审批会话→Host 会话 `closed` 且未启动、显示固定提示「本机审批未通过、已取消或超时，会话未启动。」、guard 四项归零；空闲停用成功。
- `D04-closing-blocks-then-release`：重启用后创建运行中会话；启用 PTY release 延迟门并点击结束会话→真实 Host 进入 `closing=1`；Shell 停用被固定阻塞拒绝且偏好不变；放行真实 cleanup 后 Host 返回 released、guard 归零、会话 `closed`、标签「会话已结束」；空闲停用成功。审计终端页 `localStorage/sessionStorage` 为 `[0,0]`，UI chrome 不含项目根路径。
- `D06-no-token-leak-or-hidden-io`：停用后台 Shell 无 iframe；`sessionStorage` 为空；Shell `localStorage` 仅既有偏好键 `ws:preferences:v1:plugin-extensions`，不含令牌/项目根；DOM、控制台、异常、日志不含令牌/项目根/`WS-T73-` 标记；网络请求 731 条仅到 Shell 与终端两个回环 origin；无未捕获页面异常（`exceptions: []`）。

### 3.3 预算与限额核对

- 未改 `maxActive=8`、`maxRecords=64`、缓冲/输入/输出/审批/关闭/队列/NDJSON 限额；未新增依赖；未改 CSP/Origin/`Sec-Fetch-Site`/令牌/审批/T13 约束；Secrets 不入结果。

## 4. 测试与断言变更清单

| 类型 | 文件 | 说明 |
| --- | --- | --- |
| 新增纯测试 | `tests/spikes/terminal/contracts/terminal-shell-toggle.test.mjs` | `T73-T01..T07`：二次复核、回滚、失败码与无泄漏；真实守卫/偏好存储驱动 |
| 新增静态测试 | `tests/spikes/terminal/ui/t7-3-deactivation-static.test.mjs` | `T73-S01..S04`：常量/纯模块/注册表顺序/线契约边界 |
| 新增夹具/浏览器测试 | `apps/shell/test-fixtures/t7-3-deactivation-conflict.{html,tsx}`、`tests/spikes/terminal/ui/t7-3-deactivation-conflict-browser.mjs` | `D01`–`D06` 真实 Chrome 矩阵 |
| 既有测试 | 无修改 | 守卫、注册表、T6-4 静态/浏览器、165 夹具/用例、T6/T7 纯与 Chrome 回归均按原断言通过 |

## 5. 限制与如实边界

- 审批使用确定性测试注入端口（可暂停/放行或由 abort 取消），用于稳定产生真实 Host `pendingApproval` 状态，不是原生人工弹窗；真实原生确认仍由 T5 门禁 4 证据与既有 T6/T7 进程测试覆盖。
- `closing` 窗口通过包装真实 `createWindowsPtyAdapter` 的 owner `release()` 证明注入受控延迟实现；Host 会话状态仍由真实审批门禁/监督者状态机产生，放行后仍执行真实 node-pty 清理并返回 released，不伪造阶段。
- 真实 Chrome 夹具使用测试允许的内存项目 store + 两个真实临时项目根；持久项目撤销与跨 Host 重启设置持久化由既有 T6/T7-2 真实进程测试覆盖。
- 终端 UI 审计排除 xterm 屏幕子树：真实 shell 提示符/输出合法显示会话 cwd；UI chrome、属性、存储、DOM 其他区域不得含项目根或令牌。
- 纯测试驱动抽出的 `terminal-deactivation.ts`，真实 `createShellCapabilityRegistry` 接线由静态断言与真实 Chrome 夹具验证（Node 纯测试无法直接导入含 `.tsx`/JSON 的注册表）。
- 本机 Node 为 `v22.23.4`，与 CI 固定的 `22.23.5` 不同，导致纯回归既有 `terminal-native-owner.test.mjs` 版本断言失败；其余 344 项通过，CI 以 `22.23.5` 运行。
- 未合并 `main`、未发布、未打 tag、未改版本号；DSH 关闭；终端生产默认仍关闭。

## 6. CI 与远端记录

- 计划提交 `e9217518`（CI #23，run `51394742695`）与计划澄清 `205b45f8`（CI #24，run `51394955272`）：`TERMINAL-T6 04 UI security surface` 均 **success**（当时仅有文档/既有步骤）。
- 实现与证据推送后 CI #25（run `51397655461`，提交 `381d632c`，包含 `cffdd326` 实现与全部 T7-3 测试/证据/工作流）：`TERMINAL-T6 04 UI security surface` **success**（Node 22.23.5）。关键步骤结果：
  - `T7-1 project binding pure, allowlist and static tests`：success
  - `T6-1 real Chrome header and embedding negative controls`：success
  - `T6-3 real Chrome terminal UI interaction (CMD and PowerShell 5.1)`：success
  - `T6-4 real Chrome terminal lifecycle, guard and recovery (PowerShell 5.1)`：success
  - `T7-1 real Chrome project binding hint test`：success
  - `T7-2 settings contract, store, wire and static tests`：success
  - `T7-2 real Chrome settings persistence test`：success
  - `T7-3 deactivation toggle, guard and static tests`：success
  - `T7-3 real Chrome deactivation conflict matrix test`：success
- 本证据提交仅为文档补记（不改生产代码/测试）；推送后触发的文档提交 CI 结果不改变上述固定提交结论。
- 未合并 `main`、未发布、未打 tag、未改版本、DSH 关闭、终端默认关闭。
