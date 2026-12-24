# T7-4 外部修改提示与 T7 收口实施计划

日期：2026-12-24
分支：`wip/terminal-t5-03-closure-20261219`
基线提交：`c07a93b00183970b595210c5420f27bc58c3e8bc`（T7-3 完成并记录 CI，工作区干净）
依据：`docs/evidence/terminal/t7-05-project-binding-settings-plan.md` §1/§3.4/§4/§5/§6、`t6-closeout-summary.md`、`t6-4-lifecycle-recovery.md`、`t7-1-project-binding.md`、`t7-2-settings-persistence.md`、`t7-3-deactivation-conflict.md`
状态：**T7-4 切片计划；先提交本计划到 git，再写红测、实现、固定提交验证与证据；完成后归档 T7 总收口文档。本阶段不改 `main`、不发布、不合并，DSH 保持关闭，终端生产默认仍关闭。**

## 1. 目标

在方案 A 与 T6/T7-1..T7-3 已冻结边界不变的前提下，收口 05 切片最后一组要求：

1. **明确的外部修改提示**：新增固定文案 `TERMINAL_COPY.externalChangeHint = '提示：终端命令直接读写项目目录，不经过回收区，也不会自动同步编辑器草稿；外部修改可能触发编辑器的冲突或刷新提示。'`，在终端空态与新建会话面板以稳定锚点 `terminal-external-hint` 显示；纯文本、无路径/命令/令牌、不声称拦截/自动合并/自动回收；不修改原生审批对话框文案与 T5 门禁 4 证据。
2. **真实终端改文件 + Shell 冲突/刷新/回收区集成证据**：新增 Windows 真机集成测试 `tests/native/t7-05-terminal-external-conflict.test.mjs`，使用真实 Host + 真实 Windows PowerShell 5.1 会话 + Shell 生产 `createLiveClient` 文档流程，证明：
   - 终端 shell 改写 Shell 已打开且含草稿的文件后，Shell 保存返回既有 `CONFLICT` / `ERR_DOCUMENT_VERSION_CONFLICT`，磁盘保留终端写入内容、不被草稿覆盖、会话保持 dirty；
   - Shell 只读刷新路径能读到终端写入后的版本（`readDisk` / `reloadDocument` 明确丢弃草稿后内容一致）；
   - 终端创建/删除的文件不会进入回收区（`listTrash` 记录不变、不含这些路径）；不声称应用会拦截或自动回收终端命令。
3. **真实 Chrome 提示验证与全套回归**：新增最小真实 Chrome 用例验证空态与新建面板中的 `terminal-external-hint` 文案、无泄漏与无额外请求；执行 T6-1/T6-3/T6-4/T6-5/T7-1/T7-2/T7-3/T7-4 真实 Chrome、终端纯测试、真实进程、165 生命周期、开发启动器、全量 P0、typecheck/build/diff check 与 CI。
4. **T7 收口归档**：完成 `docs/evidence/terminal/t7-4-external-hint-closure.md`（T7-4 结果与证据）和 `docs/evidence/terminal/t7-05-project-binding-settings.md`（05 切片/T7 总收口：范围、交付、固定 SHA、证据索引、首败/偏离、限制与 CI）；更新总计划 §9 状态行。

本切片**不实现**：自动拦截终端命令、自动合并/同步编辑器草稿、自动把终端删除的文件移入回收区、新增终端端点/错误码/设置字段/依赖或放宽 CSP/Origin/审批/T13；不改 T7-1 iframe hash 形态、T7-2 设置存储、T7-3 停用守卫；不合并 `main`、不发布、不打 tag、不改版本号。

## 2. 现状与缺口（基线 `c07a93b0`）

- `apps/terminal/src/terminal-input.ts` 的 `TERMINAL_COPY` 无 `externalChangeHint` 键；`apps/terminal/src` 无 `terminal-external-hint` 锚点或专门提示组件。
- `TerminalViewport.tsx` 空态只显示 `emptyTitle`/`emptyHint`/`shortcutsHint`/`pageOwnedHint`；`NewSessionPanel.tsx` 无外部修改提示。
- 既有真实终端集成测试（`terminal-host-extension-process.test.mjs`、T6-4/T7-3 浏览器）只验证会话/守卫/设置/启停，不覆盖“真实终端改写项目文件 → Shell 保存冲突/刷新/回收区”的真实文件互操作。
- 尚无 `t7-05-project-binding-settings.md` 与 T7-4 证据目录；原生审批对话框文案（`plugins/terminal/host/terminal-local-approval.ts`）与 T5 门禁 4 证据未包含“不经回收区/不同步草稿”的外部修改说明，按计划保持其原样不改。

## 3. 冻结实现决策

### 3.1 文案与 UI（仅终端页，不新增权限/网络/存储）

1. **`apps/terminal/src/terminal-input.ts`**：`TERMINAL_COPY` 追加唯一新键：
   - `externalChangeHint: '提示：终端命令直接读写项目目录，不经过回收区，也不会自动同步编辑器草稿；外部修改可能触发编辑器的冲突或刷新提示。'`
   - 其余既有键值全部不变。
2. **新组件 `apps/terminal/src/components/ExternalChangeHint.tsx`**：
   - 纯展示组件，无 props/状态/网络/存储/日志/桥/`innerHTML`/远程 URL；只渲染：
     `<p className="ws-terminal__external-hint" data-testid="terminal-external-hint" role="note">{TERMINAL_COPY.externalChangeHint}</p>`（文本直接来自冻结常量）。
   - 固定中文文案，不包含项目名/路径/命令/令牌；不声称会拦截、自动合并或自动回收。
3. **显示位置**：
   - `TerminalViewport.tsx` 的 `empty` 分支在既有提示之后渲染 `<ExternalChangeHint />`（空态可见）；
   - `NewSessionPanel.tsx` 在项目/配置提示与操作区之间渲染 `<ExternalChangeHint />`（新建面板可见）；
   - 两者同时可见（空态且新建面板打开）时出现两条相同锚点文本，属预期纯文本提示；不新增关闭按钮、不写入偏好、不影响表单校验/焦点顺序（新面板仍优先聚焦项目/配置选择）。
   - `styles.css` 仅追加 `.ws-terminal__external-hint` 的常规字号、换行与留白规则，不改 88px 布局、按钮尺寸、focus-visible 规则或 xterm 容器约束。
4. **不改**：`NewSessionPanel` 默认项目/配置逻辑、`SettingsPanel`、`TerminalViewport` 会话/重连逻辑、`App.tsx` 状态机、`terminal-client.ts`、`terminal-input.ts` 输入队列/文案、xterm 控制器与 CSP；不修改原生审批对话框 `terminal-local-approval.ts` 文案与 T5 门禁 4 证据。

### 3.2 真实终端 + Shell 冲突/刷新/回收区集成测试（Windows 真机）

新增 `tests/native/t7-05-terminal-external-conflict.test.mjs`（`skip: process.platform !== 'win32' || process.arch !== 'x64'`）：

1. **真实装配**：
   - 临时项目根（`mkdtemp` + `inspectProjectRoot`）与一个 `project-a` 内存项目记录；
   - 真实 `createShellServer`（`managed` + `createProjectRuntime` 内存 store、`grantSource:'os-dialog'`、`allowEphemeralRevocation:true`）+ 真实 `createTerminalHostStartup({ terminalOrigin, storeDir, runConfirmation: () => true, pumpIntervalMs: 10 })`，`allowedOrigins: [terminalOrigin, shellOrigin]`；`startup.availability === 'ready'`；
   - `shellOrigin` 为本测试固定的回环 origin 字面量（如 `http://127.0.0.1:5998`），仅用于声明 Host 允许的来源；所有请求经真实回环 `host.url` 发出。
2. **真实 PowerShell 5.1 终端会话**：
   - 复用 `terminal-host-extension-process.test.mjs` 的真实 Host 终端 HTTP 方式：取 `/api/session-token`，`POST /api/extensions/terminal/create`（`profileId:'windows-powershell-5.1'`）→ 轮询 `sessions` 至 `phase==='running'` → `attach` 读取 NDJSON 输出 → `write` 发送 PowerShell 命令并等待文件系统/输出标记 → 结束时 `close` 并断言 `cleanup.status === 'released'`、guard 归零；
   - 审批使用测试注入的确定性允许端口（`runConfirmation:()=>true`），不冒充原生人工弹窗，不修改原生对话框。
3. **Shell 生产 live client 与测试传输边界**：
   - 使用真实 `createLiveClient(host.url)` 的 `openDocument` / `applyEdit` / `saveDocument` / `readDocument` / `readDisk` / `reloadDocument` / `listTrash` / `closeDocument`；
   - 由于 Node 环境不会像浏览器自动附加 `Origin`/`Sec-Fetch-Site`，测试在调用期间用测试侧 `globalThis.fetch` 包装器仅对发往 `host.url` 的请求补 `Origin: shellOrigin`、`Sec-Fetch-Site: same-origin`（若调用方未设置）；不修改 `client-api.ts` 生产代码、不绕过 Host 令牌/项目授权/路径校验；结束时恢复全局 `fetch`，并在 finally 清理临时目录与 Host。
   - 如 live client 在 Node 无 `sessionStorage` 时不需要页面实例即普通打开；测试不为回收视图伪造页面归属，不触碰生产“恢复回收 View”路径。
4. **场景步骤与断言（`T74-CONFLICT-01`）**：
   - 预置 `conflict.txt`（原内容 `base`）、`removed-by-terminal.txt`；Shell `openDocument('conflict.txt','project-a')` 取得 `sessionId`/`viewId`/`baseVersion`，`applyEdit` 写入草稿文本（如 `SHELL-DRAFT-...`）形成 dirty 会话；
   - 终端 shell 在项目目录执行命令（UTF-8 输出标记）：改写 `conflict.txt` 为 `TERMINAL-WRITE-...`、创建 `created-by-terminal.txt`、删除 `removed-by-terminal.txt`；轮询文件系统与终端输出确认完成；
   - Shell `saveDocument(sessionId, baseVersion, viewId)`：断言 `status==='CONFLICT'`、`errorCode==='ERR_DOCUMENT_VERSION_CONFLICT'`；读取磁盘 `conflict.txt` 仍为终端内容（草稿未覆盖）；`readDocument` 仍返回 Shell 草稿内容且 `dirty===true`；
   - 刷新：`readDisk(sessionId, viewId)` 返回 `APPLIED` 且内容为终端写入版本；`reloadDocument(sessionId, viewId)`（生产 Shell 的显式丢弃草稿重载路径，`discardDraft:true`）返回 `APPLIED`，`document.content` 为终端版本、`previousDraft` 为 Shell 草稿、之后 `readDocument` 的 `dirty===false`；磁盘保持终端内容；
   - 回收区：`listTrash('project-a')` 返回 `APPLIED` 且 `entries` 不含 `created-by-terminal.txt`/`removed-by-terminal.txt`（`count` 为 0 或与操作前一致）；断言磁盘上 `created-by-terminal.txt` 存在、`removed-by-terminal.txt` 不存在；不声称终端命令被拦截或自动回收；
   - 会话与守卫：终端会话关闭返回 `released`，guard 四项归零；Shell 文档操作不创建额外终端会话、不触发新审批（`approvalCalls`/sessions 记录一致，可按实际调用计数断言无额外会话）。
   - 若环境缺少原生 launcher/node-pty 导致 `availability !== 'ready'`，与既有 native 测试同口径明确失败/跳过策略（Windows CI/本机应构建就绪；不伪造结果）。

### 3.3 真实 Chrome 提示用例（`H01`）

新增夹具 `apps/shell/test-fixtures/t7-4-external-hint.{html,tsx}` 与 `tests/spikes/terminal/ui/t7-4-external-hint-browser.mjs`：

- 夹具直接复用生产 `BottomPanelContent`（同 T7-2 夹具链路）承载终端贡献/真实 `TerminalFrame`/终端页，并连接真实 Host + `createTerminalHostStartup`（同 T7-2 方式，一个临时项目，`runConfirmation:()=>true`）；不注入测试守卫，不修改偏好，不写存储。
- `H01-external-hint-empty-and-new-panel`：
  - 加载夹具后终端空态可见，`[data-testid="terminal-external-hint"]` 存在且文本精确等于冻结文案；无令牌/项目根路径出现在页面文本/DOM/存储/控制台；
  - 点击 `terminal-new` 打开新建会话面板，面板内出现 `terminal-external-hint` 且文本精确一致；打开面板不创建会话/不触发审批/guard 全 0；
  - 审计：终端页 `localStorage/sessionStorage` 为 `[0,0]`；Shell 夹具无额外存储键（或仅既有内容）；请求仅到 Shell/终端回环 origin；无未捕获异常；无外部网络/远程资源；iframe `src` 仍为 `terminalOrigin + '/'`（无 query/hash/token）。
- 证据写入 `docs/evidence/terminal/t7-4-external-hint-closure-verification/`（summary JSON、stdout）。

### 3.4 T7 收口文档

- `docs/evidence/terminal/t7-4-external-hint-closure.md`：T7-4 计划/实现/证据、红测 TAP、固定 SHA、集成/浏览器结果、首败与限制、CI 记录。
- `docs/evidence/terminal/t7-05-project-binding-settings.md`：05 切片总收口。索引 T7-0–T7-4 的计划/结果/证据目录与固定 SHA、T7-1..T7-4 交付摘要、安全断言等价保留说明、全套回归与 CI 最终结论、残余风险/不能声称的事项、交接结论。
- 更新 `docs/evidence/terminal/t7-05-project-binding-settings-plan.md` §9：T7-4 完成行、总状态说明、T7 全部完成备注；不改写历史计划原文与既有 T6 结论。

## 4. 测试计划（先红后绿）

### 4.1 新增测试与文件

| 测试 | 内容 |
| --- | --- |
| `tests/spikes/terminal/ui/t7-4-external-hint-static.test.mjs` | `TERMINAL_COPY.externalChangeHint` 精确串；`ExternalChangeHint.tsx` 存在、纯展示、锚点 `terminal-external-hint`、无 fetch/存储/日志/`postMessage`/`innerHTML`/远程 URL；`TerminalViewport.tsx` 空态与 `NewSessionPanel.tsx` 均渲染该组件；`styles.css` 仅普通提示样式；原生审批文案与既有安全/设置/启停断言保持；T6-5 扫描仍不放宽 |
| `tests/spikes/terminal/ui/t7-4-external-hint-browser.mjs` + `apps/shell/test-fixtures/t7-4-external-hint.{html,tsx}` | `H01` 真实 Chrome 空态与新建面板提示、文案精确、无泄漏/无会话/无额外请求 |
| `tests/native/t7-05-terminal-external-conflict.test.mjs` | `T74-CONFLICT-01` 真实 Host + 真实 PS5.1 会话 + 真实 `createLiveClient` 保存冲突/刷新/回收区断言（Windows x64 真机） |

### 4.2 既有测试影响与等价约束

- 预期既有测试无需修改；新增文案/组件应不破坏 T6-3 静态、T6-4 88px/守卫、T7-1/T7-2/T7-3 静态与真实 Chrome 断言。
- 若既有测试因新增锚点/文案有等价影响，仅允许保持全部安全/功能断言不变的最小等价更新并记录，禁止删除断言或放宽扫描/Origin/CSP/存储禁令。
- 红测先写并运行于基线 `c07a93b0`（未改生产代码）：静态/浏览器用例因缺 `externalChangeHint`/组件/锚点失败；集成测试可在基线运行作为“既有行为对照”（若因缺 UI 不受影响），但实现后须在固定提交验证；红测 TAP 保存至证据目录。

### 4.3 固定提交验证顺序

1. 先提交本计划到 git（先于任何 T7-4 生产代码/测试）。
2. 写新增测试与夹具；在基线运行并保存红测 TAP（`red-first.tap`）；保留任何首败。
3. 实现 §3.1 文案/组件/显示与样式；运行聚焦静态/纯测试、T6-5 扫描、T6-3/T6-4/T7-1..3 静态与浏览器回归验证无回归；运行真实 Chrome `H01` 与真实集成测试 `T74-CONFLICT-01`。
4. 固定提交（实现+测试）；在该提交上保存完整证据并运行：
   - 聚焦测试 TAP、终端纯测试全集 + `156-ui-f04-02-bottom-panel.test.ts`、`11-architecture.test.ts`、开发启动器；
   - 真实 Chrome：T7-4 `H01`、T7-3、T7-2、T7-1、T6-1、T6-3、T6-4、T6-5；
   - 真实进程：`tests/native/terminal-host-extension-process.test.mjs`（含既有 T62-P01/T72-P01）与新集成测试；
   - 165 Shell 生命周期（按既有环境变量方式与 UTF-8 证据整理）；
   - 全量 P0（长路径 `TEMP/TMP/TMPDIR`）；
   - `npm run typecheck`、`npm run typecheck:apps`、`npm --prefix apps/terminal run typecheck`、`npm run build:shell`、`npm run build:terminal`、`git diff --check`；
   - 更新 `.github/workflows/terminal-04-ui.yml`，在既有步骤后追加 T7-4 纯/静态、真实 Chrome H01、真实进程集成步骤；提交证据/收口文档并推送，等待 `TERMINAL-T6 04 UI security surface` CI 成功并记录运行号与结论。
5. 首败若出现：原样保留日志与上下文，最小修复后重跑；不删除首败证据，不将未运行证据写成通过。

## 5. 文件改动清单

| 区域 | 文件 |
| --- | --- |
| 终端页文案/UI | `apps/terminal/src/terminal-input.ts`、`apps/terminal/src/components/ExternalChangeHint.tsx`（新）、`apps/terminal/src/components/TerminalViewport.tsx`、`apps/terminal/src/components/NewSessionPanel.tsx`、`apps/terminal/src/styles.css` |
| 测试/夹具 | 新 `tests/spikes/terminal/ui/t7-4-external-hint-static.test.mjs`、`tests/spikes/terminal/ui/t7-4-external-hint-browser.mjs`、`apps/shell/test-fixtures/t7-4-external-hint.{html,tsx}`、`tests/native/t7-05-terminal-external-conflict.test.mjs`；预期不改既有测试，若必要仅等价更新并记录 |
| 证据/收口 | 新 `docs/evidence/terminal/t7-4-external-hint-closure.md`、`docs/evidence/terminal/t7-05-project-binding-settings.md`、`docs/evidence/terminal/t7-4-external-hint-closure-verification/`；更新 `docs/evidence/terminal/t7-05-project-binding-settings-plan.md` §9；`.github/workflows/terminal-04-ui.yml` 追加 T7-4 步骤，不改既有步骤 |
| 生产不变量 | 不改 `packages/contracts/*`、`plugins/terminal/*`、`apps/server/*`、`apps/shell/src/*`、`terminal-client.ts`、`xterm-controller.ts`、`SettingsPanel.tsx`、`ExternalChangeHint` 以外终端页逻辑；不改原生审批文案/门禁 |

## 6. 非目标与边界

- 不合并 `main`、不发布、不打 tag、不改版本、DSH 保持关闭、终端默认关闭。
- 不新增依赖、远程资源或 CDN、不新增 `postMessage` 桥/跨源存储/父页面写桥、不放宽 CSP/Origin/`Sec-Fetch-Site`/令牌/审批/T13 默认关闭断言。
- 不实现终端命令拦截、自动合并/同步编辑器草稿、自动回收/移入回收区、自动刷新编辑器或覆盖冲突、不修改原生审批对话框文案、不改变 T5 门禁 4 证据。
- 不新增/修改 HTTP 端点、错误码、`TerminalSettings`/设置文件、T7-1 提示 hash 形态、T7-3 停用守卫/回滚或 Host 生命周期；不实现跨 Host 重启会话恢复/输入重放/屏幕逐字节还原。
- 方案 A 的 R1–R5 残余风险不变；不宣称敌对父页面隔离。

## 7. 退出条件

- 本计划先于任何 T7-4 代码/测试提交并推送；红测 TAP、固定提交验证与证据目录完整。
- `TERMINAL_COPY.externalChangeHint` 精确文案与 `terminal-external-hint` 锚点在空态与新建面板通过真实 Chrome 验证且无泄漏/无额外会话/请求；真实 Host + 真实 PowerShell 5.1 + 真实 `createLiveClient` 集成测试证明冲突保留磁盘、刷新读到终端版本、终端创建/删除文件不进回收区。
- T6/T7 全套真实 Chrome、终端纯测试、真实进程、165 生命周期、开发启动器、全量 P0、typecheck/build、`git diff --check` 全绿；CI 成功并记录。
- `t7-4-external-hint-closure.md`、`t7-05-project-binding-settings.md` 与证据归档完成；总计划 §9 状态更新；工作区干净，`main` 未动，未发布，DSH 关闭，终端默认关闭。
