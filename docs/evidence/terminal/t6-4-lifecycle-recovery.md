# T6-4 生命周期与恢复实现与验证证据

日期：2026-12-23
分支：`wip/terminal-t5-03-closure-20261219`
计划提交：`33153fa2`（`docs/evidence/terminal/t6-4-lifecycle-recovery-plan.md`，先于代码提交）
固定实现提交：`98895f260b63c7f7ea3250c31ed2ca9e4d5cacaf`（生产代码 + 测试 + 夹具 + CI）
状态：**T6-4 纯测试、真实 Chrome 生命周期与守卫、165 生命周期回归、既有终端回归、全量 P0 与门禁 PASS；终端仍默认关闭、未合并 `main`、未发布、DSH 关闭。**

## 1. 完成内容

- **Shell 停用守卫**：新增 `apps/shell/src/capabilities/terminal-guard.ts`
  - `createTerminalDeactivationGuard({ fetchImpl?, timeoutMs=1500, isActive? })`：先同源 `GET /api/session-token`（`credentials:'same-origin'`、`cache:'no-store'`、`redirect:'error'`），再 `POST /api/terminal/guard`（`content-type: application/json`、`x-ws-token` 仅在局部变量、`{}`）；总超时 1.5 s，超时/外取消均 abort 并 fail-closed。
  - 判定：guard 404 → 允许（终端服务未启用）；`200` 且 `{status:'ok', state:'known', activity}` 四项计数合法且全 0 → 允许；任一项 >0 → 拒绝 `ERR_TERMINAL_DEACTIVATE_BLOCKED` +「终端仍有会话或等待审批，请先在终端面板结束全部会话」；其他状态/坏 JSON/缺字段/额外字段/负数/非整数/网络异常/超时 → 拒绝 `ERR_TERMINAL_GUARD_UNAVAILABLE` +「无法确认终端会话状态，已拒绝停用，请稍后重试」。
  - `activity` 同时兼容冻结的四字段计数对象与真实 Host 返回的五字段（含 `state:'known'`），其余形状全部拒绝。
  - 同步 `canDeactivate()`：从未激活且当前不活跃 → true；否则仅最近一次已知快照为 `idle` 才 true；`noteActivated()` 将快照重置为 `unknown`，阻止绕过 UI 直接 `runtime.deactivate`。
- **Shell 注册表接入**：`apps/shell/src/capabilities/registry.ts`
  - 新增受信选项 `terminalDeactivationGuard?`（默认真实 fetch 守卫）；终端插件注册副本附加 `canDeactivate` 钩子（保持 `BUILTIN_PLUGINS` 原行与默认 `activate:false` 不变）。
  - `setEnabled('weavespace.terminal', false)` 在写偏好和 `runtime.deactivate` **之前**执行 `await terminalDeactivation.check()`；拒绝即返回 `{ok:false,errorCode,reason}`，不修改偏好、不改变插件状态、不卸载 iframe。启用成功后调用 `noteActivated()`。
  - `CapabilityContext` 接受可选受信 `terminalDeactivationGuard` prop（仅组合/测试注入）；既有 165 离线夹具显式注入空闲守卫端口，保持原“启用→刷新保持→停用→Tab 消失”断言不变。
- **终端页重新接入与恢复**：`apps/terminal/src`
  - `xterm-controller.ts` 新增 `reset()` → `terminal.reset()`；重挂/重连收到 `attached` 时先清屏清待发队列，再写 Host 64 KiB 有界缓冲，避免重复追加与旧输入重放。
  - `TerminalViewport.tsx`：
    - 已结束/失败会话也会只读 attach 一次，恢复最终只读缓冲与 `cleanup`（含刷新后的清理未确认警告），收到 `closed` 后结束不重连。
    - 断流/重连：清空待发队列、禁用输入、展示 `reconnecting`；`attached` 后按 Host 阶段恢复输入；不自动重放输入/中断/关闭。
    - `closed/failed` 后调用一次 `client.sessions()` 刷新标签与项目标签（PRE 允许的唯一一次刷新），保留 `cleanup`。
    - 项目撤销/不可用：`projectLabel === '项目已不可用'` 时显示「项目已不可用或授权已撤销，会话已关闭。」并保持输入拒绝。
    - 会话丢失（attach `ERR_TERMINAL_NOT_FOUND` 或重连找不到）：标记 `failed`、停止重连、提示「会话已不存在（应用可能已重启），请移除该标签后重新新建。」；不自动新建。
    - `ERR_TERMINAL_DISABLED`/`FORBIDDEN` 停止重连并显示固定错误码文案；写入/尺寸遇到不可用/禁止/禁用会显示固定中文提示。
  - `terminal-input.ts` 新增固定文案 `projectRevokedNotice`、`sessionLostNotice`；`StatusBar.tsx` 新增 `terminal-project-revoked`、`terminal-session-lost` 稳定锚点，保留缺口/清理未确认/重连/审批关闭提示。
  - `App.tsx`：初始加载仍不调用 `create`；新增 `projectRevoked`/`sessionLost` 状态派生；重载后的已结束会话不再误报“本机审批未通过”。
- **小尺寸与可访问性**：
  - `SessionTabs.tsx` 标签增加 `id`/`aria-controls`；`TerminalViewport.tsx` 窗格增加 `id`、`role="tabpanel"`、`aria-labelledby`。
  - `styles.css`：`.ws-terminal` 设 `overflow-x:hidden; overflow-y:auto`，header/tabs `min-width:0`/`max-width:100%`，viewport/pane/xterm `overflow:hidden`；修复 88px 高度时 xterm 内部溢出把根滚动高度撑大、根出现横向滚动条导致视口滚不到的问题。360×88 实测可纵向滚动到视口（可见 31px）、无横向溢出、按钮不重叠、焦点环可见（2px solid）、Tab 可移焦。
- **测试与夹具**：
  - 新增 `tests/spikes/terminal/contracts/terminal-shell-guard.test.mjs`（6 例）、`tests/spikes/terminal/ui/t6-4-terminal-lifecycle-static.test.mjs`（4 例）、`tests/spikes/terminal/ui/t6-4-terminal-lifecycle-browser.mjs`（8 例真实 Chrome + 真实 Host/Windows）。
  - 新增 Shell 夹具 `apps/shell/test-fixtures/t6-4-lifecycle.{html,tsx}`：真实 `createShellCapabilityRegistry` + 真实本地偏好 + 真实 `TerminalFrame` + 真实 Host guard fetch；按钮只驱动生产 `setEnabled` 与 iframe 挂载路径，无绕过守卫后门。
  - CI `.github/workflows/terminal-04-ui.yml` 增加 T6-4 纯测试与真实 Chrome 生命周期步骤。

## 2. 相对计划的实现说明

- 守卫解析真实 Host `activity` 时发现其含 `state:'known'`（五字段），实现按“精确四字段 或 精确五字段且 `state:'known'`”校验；额外字段仍拒绝，并补真实形状单测。
- 静态测试 `T64-S01` 最初把 `projectLabel` 断言写在 `TerminalViewport.tsx`，实际项目标签刷新来自 `client.sessions()`，撤销文案由 `App.tsx` 依据 `projectLabel === '项目已不可用'` 派生并传给 `StatusBar`；已把断言移到对应职责文件，无误放宽安全禁止项。
- `toUi` 对重载后非 `pendingApproval` 会话置 `everActive:true`，避免新页面把普通已关闭会话误显示为“审批未通过”；实时新建/取消/拒绝路径仍保持“审批未通过、已取消或超时，会话未启动”提示（T6-3 U03/U04 回归通过）。
- 紧凑布局修复只调整终端页自身 `overflow`/`min-width` CSS，未改 `BottomDock`、未改安全头或 CSP。

## 3. 验证结果（固定实现提交 `98895f26`）

| 验证 | 结果 | 原始证据 |
| --- | --- | --- |
| 红测（实现前） | **10 项 = 0 过 / 10 失败**（守卫模块与生命周期静态要求未实现） | `t6-4-lifecycle-recovery-verification/red-first.tap` |
| T6-4 纯测试 | **10/10 PASS**（守卫 6 + 静态 4） | `new-tests.tap` |
| 既有终端回归 | **91/91 PASS**（frame/origin/registry/contract/wire/console/startup/host-extension/lifecycle/approval-gate/runtime-binding + client/input/T6-3 静态） | `existing-regression.tap` |
| 开发配置 + 启动器 | **9/9 PASS** | `dev-config-launcher.tap` |
| `typecheck` / `typecheck:apps` / `apps/terminal typecheck` | 全部 exit 0 | `gates.txt` |
| `build:shell` / `build:terminal` | 全部 exit 0 | `gates.txt` |
| `git diff --check` | exit 0 | `gates.txt` |
| `npm run test:p0` | **3561 项 = 3558 过 / 0 失败 / 2 跳过 / 1 待办**（固定提交单次通过） | `p0-excerpts.txt` |
| 真实 Chrome T6-4 生命周期 | **8/8 PASS**，Chrome `159.0.8154.60`，Windows 11 x64 build 26200，真实 CMD/PS5.1 Host 与真实 Shell registry guard fetch | `t6-4-ui-browser-summary.json`、`t6-4-browser-stdout.txt` |
| 真实 Chrome T6-3 回归 | **11/11 PASS**（多会话隔离、中文 I/O、resize、Ctrl+C/中断、OSC52/XSS、剪贴板路径保持） | `t6-3-ui-browser-summary.json`、`t6-3-browser-stdout.txt` |
| 真实 Chrome T6-1 安全表面回归 | **4/4 PASS**（精确头、受信嵌入、不可信嵌入拒绝、Shell 读不到跨域 DOM、禁用兜底保持） | `t6-1-surface-summary.json`、`t6-1-browser-stdout.txt` |
| 165 Shell 生命周期浏览器回归 | **16/16 PASS**（含 `T02BA-terminal-UI-enable-reload-disable`；离线夹具注入受信空闲守卫端口） | `lifecycle-165-stdout.txt` |
| CI（推送后） | `TERMINAL-T6 04 UI security surface` **#9（`a144efac57a045d0b88689daa03627e27a918b64`）completed / success**；步骤 12（T6-4 纯测试）、15（T6-4 真实 Chrome 生命周期）及既有 T6-1/T6-2/T6-3 步骤全部 `success` | GitHub Actions API `run 51126799186`，`https://github.com/xiaoyu00615/weavespace/actions/runs/51126799186` |

### 3.1 真实 Chrome T6-4 用例摘要（`t6-4-ui-browser-summary.json`）

| 用例 | 结果要点 |
| --- | --- |
| L01 默认关闭与启用挂载 | 初始无 iframe、Host 0 会话；启用后真实 `TerminalFrame` 加载终端页空态；无自动建会话；Shell/终端 DOM 与 Shell localStorage 无 Host token/项目根 |
| L02 运行中停用被守卫拒绝 | PS5.1 运行；真实 Shell 调用 `POST /api/terminal/guard`；返回 `ERR_TERMINAL_DEACTIVATE_BLOCKED` + 固定原因；偏好仍 true、插件仍启用、iframe 仍在；Host guard running=1 |
| L03 卸载/重挂 + 缺口 | 输出 >64 KiB 并产出尾部唯一标记；卸载 iframe 后 Host 会话仍 `running`、guard running=1；重挂后同 sessionId 重新接入、显示「仅显示最近输出…」、标记仅出现 1 次、标签 1 个、无自动新建/重放 |
| L04 整页刷新重新接入 | Shell 顶部 `Page.reload` 后新页面/新令牌仍命中同一 Host UI 主体；重新 attach 同一运行中会话；缺口提示与只读缓冲恢复；标记仅 1 次；无自动新建 |
| L05 项目撤销 | `runtime.removeProject('project-a')` 后 Host 生命周期刷新关闭运行中会话；标签显示「会话已结束」「项目已不可用」；出现「项目已不可用或授权已撤销，会话已关闭。」；输入被拒绝；guard 归零；不自动重建 |
| L06 360×88 紧凑与可访问性 | 可纵向滚动、无页面级横向溢出、按钮/标签不重叠且可点、滚动后视口可见 31px；焦点环 2px solid 且 `:focus-visible`；Tab 移到下一按钮；tab/tabpanel 的 `aria-controls`/`aria-labelledby` 精确对应 |
| L07 Host 关闭 fail-closed | Host 关闭后 Shell 停用请求返回 `ERR_TERMINAL_GUARD_UNAVAILABLE` + 固定原因且偏好保持 true；重载终端 iframe 显示确定性「终端当前不可用」；无崩溃、无原始异常/路径/令牌 |
| L08 无隐藏 IO | 请求仅两个回环 origin；终端页 localStorage/sessionStorage 均为 0；Shell 仅保存插件偏好 key；console/log/exception 无 token、项目根与测试标记；`exceptions: []` |

### 3.2 已知限制（如实记录，不伪造）

- **人工原生审批弹窗**：T6-4 审批使用确定性注入 allow 端口；真实原生对话框继续由 T5 门禁 4 与 T6-2 Host 测试覆盖。
- **项目撤销存储**：T6-4 真实 Chrome 用例使用测试允许的 memory store（`allowEphemeralRevocation:true`）；持久化 Store 撤销流程由既有 project-runtime 套件覆盖。
- **剪贴板往返**：T6-4 不重复 OS 剪贴板往返；显式复制/粘贴与 OSC52 自动调用检查仍由 T6-3 套件覆盖。
- **跨 Host 重启恢复**：按设计 V0.1 不做；Host 重启后会话丢失只显示固定失败/不可用提示，不自动重建。
- **CI 范围**：终端专用工作流在 `a144efac` 上 #9 通过；本机 165 回归与 P0 全量在固定实现 `98895f26` 的同一代码树上完成（证据提交仅新增文档/日志）。

## 4. 安全边界核对

- 终端页仍为独立 loopback origin；Shell 仍仅 iframe，无 postMessage 桥、无令牌/能力传递；T6-1 安全表面 4/4 回归保持。
- 守卫只在 Shell 主页面同源 fetch Host 只读 guard；令牌只在调用局部变量，不写 DOM/日志/存储/返回值；未新增桥、未新增依赖。
- T6-4 浏览器审计确认终端页无 web storage、无远程请求、无控制台/日志敏感内容、无未捕获异常。
- Host wire/错误码/限额未改；`BottomDock` 业务分支未改；AI/DSH 未接入；终端默认关闭、生产路由未开放、未合并 `main`、未发布。

## 5. 首败与修正记录

1. 红测按计划先保存（10 项 0 过/10 失败）；实现后 10/10 通过。
2. 静态测试首跑 1 项失败：把 `projectLabel` 断言误放在 `TerminalViewport.tsx`；实现职责在 `App.tsx` 派生撤销提示，按等价职责修正测试断言，未放宽任何安全禁止项。
3. 首次真实 Chrome L02 失败：真实 Host guard 返回的 `activity` 含 `state:'known'`（五字段），守卫解析只接受四字段导致误判 `ERR_TERMINAL_GUARD_UNAVAILABLE`；修复为精确四字段或精确五字段且 `state:'known'`，额外/畸形字段仍 fail-closed，并增补真实形状与畸形 `state` 单测。
4. 首次 L03 失败：测试命令把尾部标记直接写在命令行里，PowerShell 回显命令行使等待提前命中、命令尚未输出完就卸载 iframe；改为命令行不出现完整标记（运行时拼接），等待真实输出标记后再卸载/重挂。
5. 首次 L06 失败：88px 下 xterm 内部溢出使根容器 `scrollHeight=778` 且出现横向滚动条，滚到底看不到视口；按 §1 最小调整终端页 overflow/min-width CSS 后通过（视口可见 31px、无横向溢出、按钮无重叠）。
6. L06 断言曾把 `aria-controls` 与 `aria-labelledby` 互相比较；改为检查 `tab[aria-controls] === pane.id` 且 `pane[aria-labelledby] === tab.id`，实现本身关系正确。
7. L07 失败：重挂/刷新后测试按“最新上下文号”选择执行上下文命中了已销毁旧上下文；测试增加 `executionContextDestroyed`/`executionContextsCleared` 跟踪与“不同于旧 id”的选择方式（仅测试脚本修复，产品代码未改）。
8. 上述浏览器中间失败运行的原始 summary 已被后续通过运行覆盖，未单独保留原始文件；红测首败 `red-first.tap`、最终通过 summary 与日志均保留。P0 本轮固定提交单次通过无首败；165 首次运行因本地缺少 `GITHUB_SHA`/`RUNNER_TEMP` 与遗留夹具文件失败，清理环境变量/夹具后 16/16 通过，产品代码未改。

## 6. 下一步

1. CI 已在 `a144efac` 通过（`run 51126799186`，#9 success，T6-4 两个新步骤均 success），结论已补记于上表；不合并 `main`。
2. 进入 **T6-5 安全与收尾**：T13 DOM/行为完整负对照（`<script>`/`<img onerror>`/OSC52/超长输出/无隐藏 IO）、日志与存储扫描、完整 Chrome 套件、T6 汇总文档与门禁评审；先写计划文档并提交 git。
3. 之后 T7（05 项目绑定与设置）→ T8（06）→ T9（FINAL 独立审计、批准合入 main、本机验收）。

## 7. 工程交接注记（后续维护/接手用）

### 7.1 代码落点（已实现）

| 关注点 | 文件/导出 | 行为 |
| --- | --- | --- |
| 停用守卫 | `apps/shell/src/capabilities/terminal-guard.ts`：`createTerminalDeactivationGuard`、`TERMINAL_GUARD_TIMEOUT_MS=1500`、`TERMINAL_DEACTIVATE_BLOCKED*`、`TERMINAL_GUARD_UNAVAILABLE*` | `check()`：取 token → `POST /api/terminal/guard`；404（未启用）→ 允许 `disabled`；200 且 `state==='known'` 且四计数全 0 → 允许 `idle`；任一非 0 → `busy` 拒绝；超时/网络/解析失败/未知状态/畸形结构 → `unavailable` 拒绝（fail-closed）。`canDeactivate()`：从未启用时返回 `isActive() !== true`，否则仅最近快照为 `idle`；`noteActivated()` 置 `everActivated=true`、快照 `unknown` |
| 正确解析 guard 响应 | 同上 `idleActivity` | 精确接受“四字段计数”或“五字段 `state:'known'` + 四计数”；其它键、负数、非整数、getter、非普通对象均视为未知 → 拒绝停用 |
| 注册表接线 | `apps/shell/src/capabilities/registry.ts` | 终端插件默认 `activate:false`；`setEnabled('weavespace.terminal', false)` 先 `await terminalDeactivation.check()`，失败直接返回 `{ok:false, errorCode, reason}`，**不写偏好、不改插件状态**；启用成功时 `noteActivated()`；`canDeactivate` 选项供同步判断；`CapabilityContext.tsx` 支持注入 `terminalDeactivationGuard`（测试用） |
| 终端页重挂/刷新/丢失 | `apps/terminal/src/components/TerminalViewport.tsx`、`App.tsx` | 新页面 `bootstrap/status/projects/sessions` 自动挂载会话并 `attach`；`attached` 时先 `reset` 再写 `buffer/output`；断线标 `reconnecting` 并每 800 ms 复查；`ERR_TERMINAL_NOT_FOUND` 且列表无此会话 → `lost` + 固定提示；`ERR_TERMINAL_DISABLED`/`FORBIDDEN` → failed；`closed` 后刷新一次列表；`everActive` 区分“审批未通过关闭”和普通结束；`projectRevoked` 在 `projectLabel==='项目已不可用'` 且 closed/failed 时提示 |
| 小尺寸与可访问性 | `apps/terminal/src/styles.css`、`SessionTabs.tsx`、`StatusBar.tsx` | 88px 高时容器 `overflow-y:auto`、无横向溢出；按钮不重叠；焦点环可见；标签 `role="tab"`/`aria-selected`，面板 `role="tabpanel"` + `aria-labelledby`；Tab 可移焦 |
| 测试夹具 | `apps/shell/test-fixtures/t6-4-lifecycle.{html,tsx}`、`tools/browser/ui-f06-03a-lifecycle-fixture.tsx` | 受控空闲守卫端口注入（165 回归需要）；不修改生产逻辑 |

### 7.2 关键不变量

- 停用守卫是 **fail-closed**：只有明确读到“未启用 404”或“空闲且所有计数为 0”才允许停用；网络异常、1.5 s 超时、畸形 JSON、额外字段、`state` 非 `known` 都拒绝。
- 守卫拒绝时 Shell 偏好与插件 ZUSTAND 均保持原样（测试断言偏好未被写入）。
- 打开/关闭审批、`starting`、`running`、`closing` 任一 >0 都阻塞停用；项目撤销、会话丢失、Host 关闭只显示固定文案，不自动新建/重放。
- 终端页不会自行判定“已释放”：清理状态只来自 Host 的 `closed` 帧/`close` 响应；`unconfirmed` 显示“终端清理未确认，请重启应用”，不显示成功。
- 88px 布局的验证方法：真实 Chrome 视口设为 360×88，断言无水平滚动、`scrollHeight > clientHeight`、焦点元素可见、ARIA 关联成立；修改 `styles.css`/标签结构后需重跑。

### 7.3 已知边界与后续扩展

- 当前 `setEnabled(false)` 只做**一次**守卫检查；“检查通过后到 iframe 卸载之间又出现新会话”的极窄竞态尚未消除。T7-05 总计划 §3.3 安排 T7-3 增加停用后二次复核与回滚（新错误码 `ERR_TERMINAL_DEACTIVATE_RACE` / `ERR_TERMINAL_DEACTIVATE_ROLLBACK_FAILED`）；实现前不要把这当成已有保护。
- 插件停用仅移除 Dock 入口，不会关闭 Host 终端服务；Host 服务生命周期由 `--terminal` 决定。
- 浏览器用例使用内存项目存储（`allowEphemeralRevocation:true`）验证项目撤销；持久化 Store 的撤销由 `project-runtime` 既有套件覆盖。
- 跨 Host 重启不做恢复（V0.1）。

### 7.4 复现与验证

```bash
# 纯测试（守卫 + 静态）
node --experimental-strip-types --test --test-timeout=30000 \
  tests/spikes/terminal/contracts/terminal-shell-guard.test.mjs \
  tests/spikes/terminal/ui/t6-4-terminal-lifecycle-static.test.mjs
```

- 真实 Chrome 8 项：`SPIKE_EVIDENCE=<证据目录> SPIKE_CHROME=<chrome.exe> node --experimental-strip-types tests/spikes/terminal/ui/t6-4-terminal-lifecycle-browser.mjs`。
- 165 生命周期 16 项：`tools/browser/run-ui-f06-03a-lifecycle.ps1`（需 `GITHUB_SHA`/`GITHUB_RUN_ID`/`GITHUB_RUN_ATTEMPT`/`RUNNER_TEMP`，且跑前清理 `apps/shell/**/__lifecycle_fixture.*`）。
- 修改注册表停用逻辑后，至少重跑：守卫纯测试、T6-4 真实 Chrome、165 生命周期、`npm run test:p0`。
