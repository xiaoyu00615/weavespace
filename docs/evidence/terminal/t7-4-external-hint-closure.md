# T7-4 外部修改提示与 T7 收口实施结果与证据

日期：2026-12-24
分支：`wip/terminal-t5-03-closure-20261219`
计划提交：`51f1ea1d`（`docs(terminal): plan T7-4 external hint and T7 closure`）
实现提交：`054fd887`（`feat(terminal): add T7-4 external change hint`）
基线：`c07a93b0`（T7-3 证据与 CI 记录完成）
状态：**T7-4 已完成本地验证、固定提交验证与远端 CI；证据在本目录保留；CI #28 success 见 §6。未改 `main`、未发布、DSH 关闭、终端默认仍关闭。**

## 1. 交付内容

在方案 A（独立 loopback origin、无 `postMessage` 桥、终端页零令牌暴露、无危险渲染、设置仅为非授权偏好）与 T6/T7-1..T7-3 既有边界不变的前提下，本切片交付：

1. **固定文案**（`apps/terminal/src/terminal-input.ts`）：
   - `TERMINAL_COPY.externalChangeHint = '提示：终端命令直接读写项目目录，不经过回收区，也不会自动同步编辑器草稿；外部修改可能触发编辑器的冲突或刷新提示。'`
   - 其余既有键值全部未改；`terminal-input.ts` 仍保持纯函数/常量（无 DOM、网络、存储、日志）。
2. **纯展示组件**（新文件 `apps/terminal/src/components/ExternalChangeHint.tsx`）：
   - 无 props/状态/副作用，仅渲染 `<p className="ws-terminal__external-hint" data-testid="terminal-external-hint" role="note">{TERMINAL_COPY.externalChangeHint}</p>`。
   - 文本直接来自冻结常量，不含路径、命令、令牌，不声称拦截、自动合并、自动同步或自动回收。
3. **显示位置**：
   - `TerminalViewport.tsx` 空态分支：在既有提示（`emptyTitle` / `emptyHint` / `shortcutsHint` / `pageOwnedHint`）之后渲染 `<ExternalChangeHint />`；
   - `NewSessionPanel.tsx`：在 `terminal-new-project-hint` 提示与表单操作区之间渲染 `<ExternalChangeHint />`；
   - 空态且新建面板打开时两处各显示一条（共 2 个 `terminal-external-hint`），属预期纯文本提示；未新增关闭按钮、未写偏好、未改变表单校验或默认项目/配置逻辑。
4. **样式**（`apps/terminal/src/styles.css`）：
   - 仅追加 `.ws-terminal__external-hint { margin: 0; color: var(--ws-term-muted); font-size: 12px; line-height: 1.6; overflow-wrap: anywhere; }`；
   - 未改 88px 紧凑布局、按钮尺寸、`:focus-visible` 规则或 xterm 容器约束。
5. **未改动的边界**：
   - 未改 `packages/contracts/*`、`plugins/terminal/*`、`apps/server/*`、`apps/shell/src/*`、`terminal-client.ts`、`xterm-controller.ts`、`SettingsPanel.tsx`、`App.tsx` 状态机、`NewSessionPanel` 默认项推导、iframe hash 形态（T7-1）、设置文件/端点（T7-2）、停用守卫/回滚（T7-3）；
   - 未改原生审批对话框文案 `plugins/terminal/host/terminal-local-approval.ts` 与 T5 门禁 4 证据；
   - 不拦截终端命令、不自动合并/同步编辑器草稿、不自动把终端删除/创建的文件移入回收区。

## 2. 与计划的对照及偏离

- `t7-4-external-hint-closure-plan.md` §3.1 的文案、组件、显示位置、样式与 §3.3 的真实 Chrome `H01` 均按计划实现；§3.2 集成测试 `T74-CONFLICT-01` 按计划落地。
- **测试侧首败/修正（如实记录，非生产行为偏离）**：
  1. 基线红测首次运行时，`T74-S01` 因测试自身把“自动同步”列为禁用词而误伤合法否定句“不会自动同步编辑器草稿”；`T74-S02` 因组件注释中出现英文 `props` 一词触发测试禁用词检查。二者均为测试断言/注释措辞问题，已修正测试断言（仅否定式“不会自动同步”允许出现一次）并把组件注释改为 `inputs`；生产文案与组件结构与计划一致，未放宽任何安全断言。
  2. 真实 Chrome 红测在基线 `51f1ea1d` 上按预期超时失败（缺少 `terminal-external-hint`），原始 stdout 保存为 `red-first-browser-stdout.txt`；其 summary JSON 在固定提交通过运行时被同名通过结果覆盖，失败证据以 stdout 为准。
- **既有测试无需修改**：T6-3/T6-4/T7-1/T7-2/T7-3 静态测试、T6-5 扫描、架构测试、开发启动器、165 生命周期、所有既有真实 Chrome 用例均按原断言通过；未删除或放宽任何既有断言。
- **集成测试基线对照**：`T74-CONFLICT-01` 在未改生产代码的基线 `51f1ea1d` 上已通过（`pre-implementation-native.tap`），说明该用例验证的是既有 Shell 保存冲突/刷新/回收区行为；实现后固定提交上再次运行通过，未发现生产缺陷。

## 3. 本地验证结果（固定提交 `054fd887`）

| 项目 | 结果 | 证据文件 |
| --- | --- | --- |
| 红测（基线 `51f1ea1d`，未改生产代码） | 静态 5 项 = 1 通过 / 4 失败（退出码 1；缺 `externalChangeHint`、缺 `ExternalChangeHint.tsx`、组件未接入两处、缺样式规则；S05 边界对照通过） | `red-first.tap` |
| 红测真实 Chrome | 退出码 1，按预期在“等待空态 `terminal-external-hint`”超时 | `red-first-browser-stdout.txt` |
| 集成测试基线对照 | `T74-CONFLICT-01` 1/1 通过（既有行为对照） | `pre-implementation-native.tap` |
| T7-4 聚焦静态/扫描回归 | **30/30** 通过（T7-4 静态 5 项 + T6-3/T6-4/T7-1/T7-2/T7-3 静态 + T6-5 扫描） | `t7-4-pure.tap` |
| 终端纯回归（全部 `tests/spikes/terminal/**/*.test.mjs` + `156-ui-f04-02-bottom-panel.test.ts`） | 350 项 = 349 通过 / 1 失败；唯一失败为已知本机 Node 版本断言 `terminal-native-owner.test.mjs` T03CB1-P01（本机 `v22.23.4`，断言/CI 为 `v22.23.5`），与本切片无关 | `terminal-pure-regression.tap` |
| 架构测试（`11-architecture.test.ts`） | 6/6 通过（未新增插件 fs 访问） | `architecture.tap` |
| 开发配置/启动器 | 9/9 通过 | `dev-config-launcher.tap` |
| 真实终端冲突集成 `T74-CONFLICT-01` | 1/1 通过（真实 Host + 真实 Windows PowerShell 5.1 + 生产 `createLiveClient`） | `t7-4-native-integration.tap` |
| 既有真实进程测试 | 2/2 通过（`T62-P01` CMD 会话、`T72-P01` 设置持久化/重启读回） | `existing-native-process.tap` |
| 真实 Chrome T7-4 `H01` | 1/1 通过（空态与新建面板文案精确、共 2 个锚点、无泄漏、0 会话、0 审批、打开面板 0 API 请求） | `t7-4-external-hint-browser-summary.json`、`t7-4-external-hint-browser-stdout.txt` |
| 真实 Chrome 回归 T6-1 / T6-3 / T6-4 / T6-5 / T7-1 / T7-2 / T7-3 | T6-1 4/4、T6-3 11/11、T6-4 8/8、T6-5 5/5、T7-1 5/5、T7-2 4/4、T7-3 6/6 全部通过 | 各 `*-summary.json` / `*-stdout.txt` / `t6-3-ui-browser.log` |
| 165 Shell 生命周期真实 Chrome | 16/16 PASS，JSON `exit:0` | `lifecycle-165-stdout.txt` |
| 全量 P0 | **3561 项 = 3558 通过 / 0 失败 / 2 跳过 / 1 待办**（长路径 `TEMP/TMP/TMPDIR`） | `p0-excerpts.txt` |
| typecheck（root / apps / terminal） | 全部 exit 0 | `gates.txt` |
| `build:shell` / `build:terminal` | 全部 exit 0 | `gates.txt` |
| `git diff --check` | exit 0 | `gates.txt` |

### 3.1 真实 Chrome `H01` 用例摘要（固定提交 `054fd887`，Chrome/159.0.8154.60）

- 加载夹具 `apps/shell/test-fixtures/t7-4-external-hint.html`（生产 `BottomPanelContent` → 白名单 → 终端贡献 → `TerminalFrame` → 真实终端页）：空态可见，`terminal-external-hint` 恰好 1 个，`<p role="note" class="ws-terminal__external-hint">`，文本与冻结文案逐字一致；既有“暂无终端会话/快捷键”等提示仍在。
- 点击 `terminal-new` 打开新建面板：面板内 `terminal-external-hint` 恰好 1 个且文案逐字一致；页面共 2 个（空态 1 + 面板 1）。打开面板期间新增 API 请求 **0** 条；Host `sessions` 为 0、`guard` 四项为 0、`approvalCalls=0`。
- 审计：终端页 `localStorage/sessionStorage` 为 `[0,0]`、URL 无 query、hash 为 `#project=project-a`；终端 DOM 与 Shell DOM/存储均不含 `hostToken` 或项目根路径；控制台/日志/异常无令牌或项目根泄露；请求仅到 Shell 与终端两个回环 origin；iframe `src` 为 `terminalOrigin + '/#project=project-a'`（无 query/token）。

### 3.2 真实终端冲突集成 `T74-CONFLICT-01` 断言摘要（固定提交 `054fd887`）

- 真实装配：Windows x64 真机、真实 `createShellServer`（`managedStore` 真实 `FileProjectStore` + 临时 `workspace.json`，以便 `/api/trash` 走真实文件存储）、真实 `createTerminalHostStartup`（`runConfirmation` 确定性放行并计数，仅用于替代人工弹窗）、真实 Windows PowerShell 5.1 会话（`profileId: 'windows-powershell-5.1'`）。
- Shell 侧使用生产 `createLiveClient(host.url)` 的 `openDocument` / `applyEdit` / `saveDocument` / `readDocument` / `readDisk` / `reloadDocument` / `closeDocument` / `listTrash`；Node 环境通过测试侧 `globalThis.fetch` 包装器仅对发往真实 Host 的请求补 `Origin: http://127.0.0.1:5998` 与 `Sec-Fetch-Site: same-origin`，测试结束恢复；未修改生产客户端或 Host 校验。
- 过程与结果：
  1. 预置 `conflict.txt`（`BASE-CONTENT`）与 `removed-by-terminal.txt`；Shell 打开得到 `sessionId`/`viewId`/`baseVersion`（`sha256:`），`applyEdit` 写入 `SHELL-DRAFT-*` 草稿并保持 `dirty=true`。
  2. 真实 PowerShell 会话执行命令：改写 `conflict.txt` 为 `TERMINAL-WRITE-*`、创建 `created-by-terminal.txt`、删除 `removed-by-terminal.txt`；轮询文件系统确认三项真实生效；期间 Host guard `running=1`、`approvalCalls=1`。
  3. Shell `saveDocument` 返回 `status:'CONFLICT'` + `errorCode:'ERR_DOCUMENT_VERSION_CONFLICT'`；磁盘 `conflict.txt` 仍为终端写入内容、不含 Shell 草稿；`readDocument` 仍返回 Shell 草稿且 `dirty=true`。
  4. `readDisk` 返回 `APPLIED`，内容含 `TERMINAL-WRITE-*`、不含草稿、`contentVersion` 以 `sha256:` 开头；`reloadDocument` 返回 `APPLIED`，`document.content` 为终端版本、`dirty=false`、`previousDraft` 为 Shell 草稿；其后 `readDocument` 显示 `dirty=false`。
  5. `listTrash('project-a')` 返回 `APPLIED`、`count=0`、`entries=[]`；磁盘上 `created-by-terminal.txt` 存在、`removed-by-terminal.txt` 不存在。
  6. 期间终端会话始终只有 1 个（Shell 文档操作不创建额外终端会话）；关闭终端会话返回 `{status:'ok', cleanup:{status:'released', restartRequired:false}}`，流最后一帧 `closed/released`，Host guard 四项归零，`approvalCalls` 仍为 1。

## 4. 测试与断言变更清单

| 类型 | 文件 | 说明 |
| --- | --- | --- |
| 新增静态测试 | `tests/spikes/terminal/ui/t7-4-external-hint-static.test.mjs` | `T74-S01..S05`：文案精确且不宣称拦截/自动合并/自动回收；组件纯展示；空态与新建面板两处接入；样式不破坏布局；原生审批文案/契约/Host/客户端边界不变 |
| 新增真实 Chrome 用例 | `tests/spikes/terminal/ui/t7-4-external-hint-browser.mjs`、`apps/shell/test-fixtures/t7-4-external-hint.{html,tsx}` | `H01` 空态与新建面板提示、无泄漏、无会话/审批/额外 API 请求 |
| 新增真实进程集成 | `tests/native/t7-05-terminal-external-conflict.test.mjs` | `T74-CONFLICT-01` 冲突保存/显式重载/回收区排除 |
| 生产改动 | `apps/terminal/src/terminal-input.ts`、`apps/terminal/src/components/ExternalChangeHint.tsx`（新）、`apps/terminal/src/components/TerminalViewport.tsx`、`apps/terminal/src/components/NewSessionPanel.tsx`、`apps/terminal/src/styles.css` | 仅固定文案、纯展示组件、两处显示与常规提示样式 |
| 既有测试 | 无修改 | 未改变任何既有断言；T6-5 扫描与 `CT-11e` 架构边界保持原样 |

## 5. 限制与如实边界

- 真实 Chrome `H01` 仅验证提示的静态展示面（空态 + 新建面板）与无泄漏/无额外请求；真实文件冲突/刷新/回收区行为由 `T74-CONFLICT-01` 验证，不由浏览器用例声称。
- `T74-CONFLICT-01` 的终端审批由测试注入确定性允许端口替代原生人工弹窗（`approvalCalls` 计数断言只证明审批被请求一次）；原生对话框行为仍由 T5 门禁 4 证据与既有 T6/T7 进程测试覆盖。
- `T74-CONFLICT-01` 使用真实 `FileProjectStore` + 临时项目根；Node 环境无浏览器自动 `Origin`/`Sec-Fetch-Site`，测试侧包装器仅补齐这两个头且测试结束恢复，不修改生产客户端、不绕过 Host 令牌/权限/路径校验。
- 本切片不拦截命令、不自动合并/同步编辑器草稿、不自动把终端创建/删除文件移入回收区、不修改原生审批文案或 T5 门禁 4 证据；不新增端点、错误码、设置字段、依赖或权限。
- 本机 Node 为 `v22.23.4`，与 CI 固定的 `22.23.5` 不同，导致终端纯回归既有 `terminal-native-owner.test.mjs` 版本断言失败（其余 349 项通过）；CI 以 `22.23.5` 运行。
- 未合并 `main`、未发布、未打 tag、未改版本号；DSH 关闭；终端生产默认仍关闭。

## 6. CI 与远端记录

- 计划提交 `51f1ea1d` 已推送；基线 `c07a93b0` 为 T7-3 CI 记录提交。
- 实现与测试固定提交 `054fd887`；证据、收口文档与工作流 T7-4 步骤提交 `7f9ddf7b`（`docs(terminal): record T7-4 external hint evidence and close T7`）推送后触发 `TERMINAL-T6 04 UI security surface` CI **#28**（run `51611471386`，提交 `7f9ddf7b`，Node 22.23.5）：**success**。关键步骤结果：
  - `T6-2 real Windows CMD Host process test`：success
  - `T7-1 project binding pure, allowlist and static tests`：success
  - `T6-1 real Chrome header and embedding negative controls`：success
  - `T6-3 real Chrome terminal UI interaction (CMD and PowerShell 5.1)`：success
  - `T6-4 real Chrome terminal lifecycle, guard and recovery (PowerShell 5.1)`：success
  - `T7-1 real Chrome project binding hint test`：success
  - `T7-2 settings contract, store, wire and static tests`：success
  - `T7-2 real Chrome settings persistence test`：success
  - `T7-3 deactivation toggle, guard and static tests`：success
  - `T7-3 real Chrome deactivation conflict matrix test`：success
  - `T7-4 external hint static and security regression tests`：success
  - `T7-4 real Chrome external hint test`：success
  - `T7-4 real Windows PowerShell conflict integration test`：success
- 本 CI 记录提交仅为文档补记（不改生产代码/测试）；推送后触发的文档提交 CI 结果不改变上述固定提交结论。
- 未合并 `main`、未发布、未打 tag、未改版本、DSH 关闭、终端默认关闭。
