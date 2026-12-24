# T8 完整 Host / 真实 Chrome / Windows 端到端集成验收计划

日期：2026-12-24
分支：`wip/terminal-t8-integration-20261224`（从 `main` 切出）
基线提交：`78c5d36b5ecccd8c8fe84cb7664207710cbb1498`（`main`，标签 `v0.1.5-rc.1`；工作区仅有未跟踪的 `docs/evidence/terminal/t5-t7-change-summary.md`）
依据：`docs/evidence/terminal/pre.md` §5（06 / FINAL）、`t7-05-project-binding-settings-plan.md` §9、`t7-05-project-binding-settings.md`、`t5-03-closure-summary.md`、`t6-closeout-summary.md`、各切片结果文档与验证目录
状态：**T8（06 集成验收）计划。按用户要求，本计划、已有变更说明与后续实现/证据在最终验收通过后一起提交，不在计划阶段单独提交或推送；不合并 `main`、不发布、不打 tag、不改版本号，DSH 保持关闭，终端生产默认仍关闭。**

## 1. 目标

T5（03 安全/审批/所有权）、T6（04 独立终端页/xterm/生命周期/守卫/T13）、T7（05 项目绑定/设置持久化/启停细化/外部提示）已分别完成并合入 `main`，但端到端证据仍主要由“夹具 + 分段测试”组成。T8 按路线图 06 的要求，做**集成验收**，不新增产品功能：

1. **真实产品链路 E2E**：不用测试夹具，真实启动 Host（终端扩展已装配）、真实 Shell 应用（`apps/shell` 完整入口而非 `test-fixtures`）、真实独立终端页（`apps/terminal`）与真实 Chrome，在真实 Shell 界面中启用终端插件、打开底部终端、创建真实 Windows PowerShell 5.1 / CMD 会话并交互；同时验证重载、设置、停用守卫与无敏感信息泄漏。
2. **构建产物路径冒烟**：对 `npm run build:shell`、`npm run build:terminal` 产出的 `dist` 用 `vite preview` 启动 Shell 与终端页，验证生产构建下 CSP/安全头、终端 origin 注入、iframe 挂载、xterm 渲染与会话交互仍可用（不只是 Vite dev 源码路径）。
3. **极限与故障注入矩阵**：在真实 Host + 真实 shell 子进程上验证容量上限、超大输出/背压、异常退出、Host 关闭清理、项目权限撤销、审批取消/拒绝、设置文件损坏/写入失败与并发保存等边界（细目见 §3.3）。
4. **既有门禁全套回归与验收归档**：运行终端全部纯/静态/真实进程/真实 Chrome 测试、165 Shell 生命周期、P0 全量、类型检查/构建等可用门禁；完成 `t8-integration-acceptance.md` 与证据归档，并把未提交的 `t5-t7-change-summary.md` 一并纳入最终提交；为 T9（独立审计、最终批准、合入 `main` 与用户本机验收）提供完整证据包。

T8 **不新增**终端功能、端点、错误码、设置字段、依赖或权限模型；**不合并 `main`、不发布/打 tag/改版本、不打开 DSH**。T9 仍是独立最终审计与用户本机验收，T8 通过不等于最终发布批准。

## 2. 现状与缺口（基线 `78c5d36b`）

已具备：

- T6/T7 真实 Chrome 测试已覆盖终端安全表面、xterm 交互、生命周期、项目绑定、设置、停用冲突和外部提示，但浏览器侧均使用测试夹具（`apps/shell/test-fixtures/t6-*`、`t7-*` 或 `tools/browser/ui-f06-03a-lifecycle-fixture.tsx`），通过受控注入的组件/端口装配终端面板。
- 真实进程测试已有 `tests/native/terminal-host-extension-process.test.mjs`（真实 Host + 真实 CMD/PS5.1、设置持久化与重启读回）与 `tests/native/t7-05-terminal-external-conflict.test.mjs`（真实终端改文件 + `createLiveClient` 冲突/刷新/回收区）。
- 开发启动器已有 `T6-1` 测试验证 `all --terminal` 启动 Host/Shell/终端三服务及安全头；165 生命周期、`test:p0`（3561 项）、`test:dev-launcher`、类型检查与构建均已有既有通过记录。

缺口：

1. **没有真实 Shell 应用产品链路的 Chrome E2E**：现有 Chrome 夹具没有经过真实 `App → ShellLayout → GlobalNav → PluginPanel（插件目录启停）→ ProjectWorkbenchPage → BottomDock → TerminalFrame → 终端页` 全链路，也没有在真实 Shell UI 中从零启用终端插件并操作会话。
2. **没有构建产物（`dist` + `vite preview`）路径的终端集成验证**：当前浏览器测试都跑 Vite dev server；生产构建后 `configurePreviewServer` 注入的终端 origin meta、安全头与终端页构建资源未做真实 Chrome 验证。
3. **极限/故障矩阵未在真实 Host 上集中验证**：容量 8/第 9 个拒绝、大输出背压与输入上限、真实 shell 子进程异常退出、`host.close()` 清理、权限撤销触发关闭、审批取消/拒绝、设置文件损坏/只读/并发保存等多数在纯契约或单元测试中覆盖，尚未形成一份真实 Host/真实进程的统一验收证据。
4. **变更说明与验收归档未闭环**：`docs/evidence/terminal/t5-t7-change-summary.md` 目前仅在工作区未提交；尚无 T8 集成验收结果文档与验证目录；最终 T9 需要的“全套回归 + 证据索引”尚未整理。

## 3. 冻结决策

### 3.1 真实 Shell 产品链路 E2E（`H01`–`H05`）

新增 `tests/spikes/terminal/ui/t8-real-shell-e2e-browser.mjs`（Windows x64；需要 `SPIKE_EVIDENCE`、`SPIKE_CHROME` 或显式 Chrome 路径，与既有测试同口径）：

- **Host 装配**：在测试进程内调用真实 `createShellServer`（`managed` + 真实 `createProjectRuntime` 的内存项目 store + 临时项目根、`grantSource:'os-dialog'`、`allowEphemeralRevocation:true`），并注入真实 `createTerminalHostStartup({ terminalOrigin, storeDir, runConfirmation: () => true, pumpIntervalMs: 10 })` 的 `factory` 与 `guard`，`allowedOrigins: [shellOrigin, terminalOrigin]`；断言 `startup.availability === 'ready'`。审批使用测试侧受信注入的确定性允许端口（与 T6/T7 同口径），**不冒充真实人工弹窗**。
- **真实前端服务**：启动真实 `apps/shell` Vite dev server 与真实 `apps/terminal` Vite dev server（使用根仓库既有 Vite 配置与 `WS_API_TARGET` / `WS_SHELL_ORIGIN` / `WS_TERMINAL_ORIGIN` / `WS_TERMINAL_PORT` 环境变量，不修改生产配置），真实 Chrome 通过 CDP 连接，方式参考既有 `166/179` 真实 Shell 测试。
- **真实 Shell 操作路径**：
  - 打开 `shellOrigin/` 的真实 Shell 应用，确认无终端偏好时终端插件未激活且底部 Dock 不出现终端标签（`weavespace.terminal` manifest 默认关闭）；
  - 通过真实导航 `#workbench-nav-plugins` → 插件目录 `[data-plugin-select="weavespace.terminal"]` → 真实启停按钮 `[data-plugin="weavespace.terminal"]` 启用终端插件；断言真实偏好存储 `ws:preferences:v1:plugin-extensions` 写入 `overrides['weavespace.terminal'] === true`；
  - 打开真实已授权项目，底部 Dock 出现终端标签，`terminal-iframe` 的 `src` 精确为 `terminalOrigin + '/'`（带项目提示时为 `terminalOrigin + '/#project=<编码后的项目 opaque id>'`），不携带令牌或其他参数；
  - 在真实终端页中用新建会话面板创建真实 `windows-powershell-5.1`（以及至少一次真实 `cmd`）会话，等待运行并发送带唯一标记的 UTF-8 输出命令；断言 xterm 屏幕出现标记、状态栏/会话标签更新、输出仅来自本会话；审批调用次数由测试侧注入端口记录（不暴露给页面）。
- **`H01` 真实 Shell 启用并交互**：完成上述启用 → 打开终端 → 新建 PowerShell 5.1 会话 → 输入命令/输出标记 → 多会话标签隔离；断言无令牌/项目根路径泄漏到 Shell DOM、终端 DOM、`localStorage`/`sessionStorage`、控制台或未预期网络请求。
- **`H02` 真实 Shell 重载与设置**：通过真实终端页设置面板修改 `fontSize`、`cursorBlink`、`defaultProfileId`、`followActiveProject` 并保存；断言返回成功且 `<storeDir>/terminal-preferences-v1.json` 为固定 5 字段 JSON（`version:1` + 四字段，≤512 B）；刷新真实 Shell 页面后偏好、设置与运行中会话重连（输出标记仍在）保持；字号/光标闪烁在刷新后仍应用。
- **`H03` 真实 Shell 停用守卫**：在会话运行中通过真实插件目录尝试停用终端插件，断言被真实 Shell 注册表的终端停用守卫拒绝并显示固定原因文案（`终端仍有会话或等待审批，请先在终端面板结束全部会话`），终端插件仍启用；在终端页结束全部会话（等待清理归零）后再次停用成功，iframe 卸载、终端标签消失且偏好写为 `false`；刷新后仍保持停用。
- **`H04` 真实 Shell 不依赖终端模式可用**：在不启用终端插件（或未配置 `WS_TERMINAL_ORIGIN` 的真实 Shell 夹具/实例）时，真实 Shell 正常启动、项目页面可用、底部 Dock 不出现终端标签、无终端相关请求；验证终端默认关闭不影响既有应用；若直接提供 `WS_TERMINAL_ORIGIN` 且插件被启用但终端 origin 非法/缺失，则按既有 `terminal-frame-unavailable` 固定文案降级（不新增实现）。
- **`H05` 泄漏与网络审计**：汇总 H01–H03 期间 CDP Network/Console/Storage 审计：所有请求仅发往 `shellOrigin`、`terminalOrigin` 回环地址（以及 Vite HMR/资源，若有需匹配本机回环）；无 `postMessage` 桥数据、无 `x-ws-token` 出现在页面文本/DOM/存储/URL、无项目根路径出现在终端页，终端页 `localStorage`/`sessionStorage` 长度为 `[0,0]`；Shell 偏好存储只含预期键。

约束：优先用真实 Shell 现有稳定锚点/文本定位；不为测试放宽任何生产边界；如真实 UI 选择器确实需要稳定锚点，只允许无敏感语义的 `data-testid` 或沿用既有属性，并在结果文档记录改动原因。测试使用临时目录与内存项目 store，不读写用户真实工作区。

### 3.2 构建产物预览路径（`H06`）

新增 `tests/spikes/terminal/ui/t8-built-preview-browser.mjs`：

- 前置：已执行 `npm run build:shell` 与 `npm run build:terminal`（CI 对应步骤在测试前执行；本地缺失 `dist/index.html` 时明确失败并提示先构建）。
- 启动 `vite preview` 的真实 Shell 与终端页（相同回环 origin 与 `WS_*` 环境变量），连接真实 Chrome：
  - 校验 Shell 响应头 `X-Frame-Options: DENY`、`Content-Security-Policy: frame-ancestors 'none'; frame-src <terminalOrigin>`，HTML 含精确 `ws-terminal-origin` meta；终端页响应头无 `X-Frame-Options`、CSP 仍为既有冻结值（只允许 `style-src 'self' 'unsafe-inline'` 放宽）；
  - 真实 Shell 构建版加载成功，通过插件目录启用终端并打开终端面板；真实终端页构建资源加载（`xterm` 样式/脚本来自本 origin，无外部资源），新建会话并输出标记成功；关闭清理成功；
  - 检查构建产物中无未预期的外部 fetch/远程脚本/新增加密或调试泄露；本轮不改变构建配置与产物内容（只需验证既有产物）。
- 如发现生产构建路径存在与 dev 不一致的真实缺陷，按 §5 缺陷处理流程保留首败并最小修复，不借此扩展功能范围。

### 3.3 极限与故障注入矩阵（`T8-F01`–`T8-F07`）

新增 `tests/native/t8-terminal-fault-matrix.test.mjs`（Windows x64，真实 Host + 真实 Windows PowerShell 5.1/CMD + 受信测试注入审批，使用临时项目根与 `storeDir`）：

| 用例 | 场景 | 关键断言 |
| --- | --- | --- |
| `T8-F01-capacity` | 一次 Host 内顺序创建 8 个真实会话（CMD/PS5.1 混合） | 前 8 个均为受控 pending/running；第 9 个创建返回 HTTP 409 `ERR_TERMINAL_CAPACITY`；关闭 1 个后再次创建成功；全部关闭后 guard `running=0` 且清理均为 `released` |
| `T8-F02-large-output-backpressure` | 真实 PowerShell 5.1 会话连续输出超过终端缓冲（例如循环输出多行并超过 64 KiB 高水位/数 MiB 总量），期间通过真实 `attach` 流消费；随后写入超长输入与非法 resize | 会话不崩溃/不 `failed`，输出流事件单帧不超过既有 512 KiB 限制、缓冲保持有界并出现 `gap`/继续输出；超 4096 B 输入返回 400 `ERR_TERMINAL_INVALID`，非法 cols/rows 返回 400；关闭返回 `released` |
| `T8-F03-host-close-active` | 2 个运行中会话 + 1 个待审批会话时调用真实 `host.close()` | close 完成且终端清理不抛错；内存项目/临时目录可清理，`workspace.lock` 释放，同一 `storeDir` 可重新启动新 Host；真实 shell 进程停止（通过定时写标记文件在 close 后不再更新验证，不暴露 PID） |
| `T8-F04-project-revoke` | 通过测试装配捕获的真实 `permission` 对项目执行撤销（等价于项目不可用/权限撤销），后台周期刷新运行 | 对应项目会话被关闭（不再 running，后续 `write` 返回 409 `ERR_TERMINAL_NOT_RUNNING` 或会话 `closed`），标记文件停止更新；另一项目的独立会话保持可交互；`projects`/新 `create` 对撤销项目拒绝（`ERR_TERMINAL_PROJECT_UNAVAILABLE`/`ERR_TERMINAL_INVALID`，以实际既有契约为准并记录） |
| `T8-F05-abrupt-shell-exit` | 真实 PowerShell 会话中执行 `Stop-Process -Id $PID -Force` 使自身异常退出；另开一个 CMD 会话作为对照 | 该会话进入 `failed`/`closed` 且不自动复活，后续 `write` 被拒绝，guard 对应计数下降；CMD 会话继续可交互并能正常关闭；不出现未捕获异常/未处理拒绝 |
| `T8-F06-approval-cancel-deny` | 分别用注入审批端口返回 `false`（拒绝）与在等待中触发取消/超时（测试可用注入短审批超时/取消信号，不改生产默认 60 s） | 会话进入 `closed`（无 `running`），真实 shell 未启动（标记文件不存在），guard `pendingApprovals`/`running` 归零，随后新会话可正常创建 |
| `T8-F07-settings-resilience` | 真实 Host 设置端点 + 固定文件：损坏 JSON、超过 512 B 文件、并发保存（多个不同合法值同时请求）、只读/不可替换目标导致保存失败 | 损坏/超限文件读取回退默认值且不崩溃；并发保存串行完成，最终文件为完整合法 5 字段 JSON 且等于某次成功响应值（无半写/损坏）；保存失败返回 503 `ERR_TERMINAL_SETTINGS_SAVE_FAILED`、固定文案，原文件内容保留，响应不含路径/令牌/异常细节；无日志输出 |

说明：测试使用受信测试端口（注入审批/短超时/定时调度）只用于自动化，均不进入生产默认值与发布配置；真实 Windows 原生审批对话框仍由 T5 门禁 4 与本机人工验收覆盖，本切片不宣称已实测人工弹窗交互。

### 3.4 既有门禁回归

在最终固定提交上运行（结果原样写入 `t8-integration-acceptance-verification/`）：

- 终端全部测试：`tests/spikes/terminal/**`（契约、静态、纯、真实 Chrome、安全扫描）与真实进程测试（`tests/native/terminal-host-extension-process.test.mjs`、`tests/native/t7-05-terminal-external-conflict.test.mjs`、新增 `t8-terminal-fault-matrix.test.mjs`）。
- 165 Shell 生命周期：`tools/browser/run-ui-f06-03a-lifecycle.ps1`（沿用既有 `GITHUB_SHA` / `RUNNER_TEMP` 与 UTF-8 证据整理方式）。
- 全量 P0：`npm run test:p0`（长路径 `TEMP/TMP/TMPDIR`；预期 3561 项 = 3558 通过 / 0 失败 / 2 跳过 / 1 待办；本机 Node 版本差异按既有说明如实记录，不改断言）。
- 架构与开发门禁：`tests/suites/11-architecture.test.ts`、`npm run test:dev-launcher`；`npm run test:dev-ai` 在本地依赖满足时运行，否则如实标注由主线 CI/T9 覆盖，不伪造结果。
- 类型与构建：`npm run typecheck`、`npm run typecheck:apps`、`npm --prefix apps/terminal run typecheck`、`npm run build:shell`、`npm run build:terminal`、`node tools/build-terminal-launcher-native.mjs`、`git diff --check`；`npm run check:package` 若本机 Python 可用则运行并记录，否则明确标注未在本机执行。
- 真实 Chrome 全套回归：T6-1、T6-3、T6-4、T6-5、T7-1、T7-2、T7-3、T7-4 与新增 T8 真实 Shell 产品链路、构建预览路径。
- CI：更新 `.github/workflows/terminal-04-ui.yml`，在 `on.push.branches` 加入 `wip/terminal-t8-integration-20261224`，在既有 T7-4 步骤后追加 T8 静态/纯测试、真实 Shell 产品链路 Chrome、构建预览 Chrome、真实进程故障矩阵步骤，不改既有步骤；推送分支后等待 `TERMINAL-T6 04 UI security surface` 全部成功并记录运行号与结论。主线其它工作流（`v01-ai-chat-release-r1.yml` 的 `p0-regression`/AI 套件、`windows-ci.yml` 等）在 T9 合入 `main` 后由 `main` 推送再次触发，T9 必须等待 `main` 全部工作流成功后才算最终通过；T8 不冒充这些工作流已在本分支运行。

### 3.5 文档与提交方式（按用户最新要求）

- 本计划、已有 `t5-t7-change-summary.md`、新增测试与（如有）最小修复、`t8-integration-acceptance.md` 与验证证据在 **T8 本地验收全部通过后一起提交**；在此之前不单独 commit/push 计划或中间产物。
- 提交顺序：本地全部绿灯 → 提交实现/测试/计划/变更说明/首版结果 → 在该固定提交上重跑关键门禁并把固定 SHA 结果与 CI 结论补记到 `t8-integration-acceptance.md`（如需仅追加证据的文档提交）→ 推送分支并等待终端 CI 成功 → 补记 CI 结论。若用户要求严格单提交，则以最终验收后的单提交为准并在结果文档记录实际提交号与后续 CI 记录方式。
- 不改写 T5/T6/T7 历史结果文档的既有结论；只新增 T8 文档、必要的索引更新与等价追加记录。

## 4. 测试计划（先写测试，保留首次结果）

### 4.1 新增/改动文件

| 区域 | 文件 |
| --- | --- |
| 测试/辅助 | 新 `tests/spikes/terminal/ui/t8-integration-helpers.mjs`（回环端口、Vite 启动、CDP、临时目录/主机装配辅助）、`tests/spikes/terminal/ui/t8-real-shell-e2e-browser.mjs`、`tests/spikes/terminal/ui/t8-built-preview-browser.mjs`、`tests/native/t8-terminal-fault-matrix.test.mjs`、`tests/spikes/terminal/ui/t8-integration-static.test.mjs` |
| 文档/证据 | 新 `docs/evidence/terminal/t8-integration-acceptance-plan.md`（本文）、新 `docs/evidence/terminal/t8-integration-acceptance.md`、新 `docs/evidence/terminal/t8-integration-acceptance-verification/`；一并提交已有未跟踪的 `docs/evidence/terminal/t5-t7-change-summary.md` |
| CI | `.github/workflows/terminal-04-ui.yml` 增加分支触发与 T8 步骤（不改既有 T6/T7 步骤断言与命令） |
| 生产代码 | **预期不改**。只有集成验证发现真实产品缺陷时才做最小修复，保留首败日志、说明原因并重新跑全套回归；不顺手重构/新增能力 |

### 4.2 首跑与红绿口径

- T8 属于**集成验收切片**，多数行为已由 T5–T7 实现。先在基线 `78c5d36b` 上编写并运行新增测试，保存原始输出为 `first-run.tap` / `first-run-*.log`；若全部通过，按“既有行为对照”记录（不伪造失败）；若失败，原样保留为首败证据，再分析是真缺陷还是测试自身问题（如测试假设错则只改测试并保留原失败日志）。
- 静态测试 `t8-integration-static.test.mjs` 应覆盖：现有 manifest `activate:false` 且默认关闭、DSH `shouldActivatePlugin` 恒为 false、T5 门禁 4 审批脚本文案未被改动、既有安全扫描规则未被放宽、工作流包含 T8 步骤与分支触发、计划/变更说明/结果文档路径存在或待补记；使后续改动不能悄悄破坏这些边界。
- 不新增人为的“假红测”，不删除/削弱任何既有断言，不把未运行的门禁写成通过。

### 4.3 固定提交验证

1. 完成新增测试后，在基线上跑首跑并保存证据；按发现修复/完善测试。
2. 本地跑通 §3.4 全部可用门禁与新增 E2E/故障矩阵，保存原始 TAP/日志/摘要/退出码。
3. 按 §3.5 提交（计划、变更说明、测试、结果、证据、工作流）；在该固定提交上重跑关键门禁并保存固定 SHA 记录。
4. 推送分支，等待 `terminal-04-ui.yml` 成功，记录 run ID / 结论到结果文档。
5. 结果文档包含：范围与不做事项、基线与最终提交、首跑/首败记录、每项测试命令与退出码、真实 Chrome/真实进程输出、极限故障矩阵结果、泄漏审计、限制、已知环境差异（本机 Node 版本）、T9 后续要求。

## 5. 缺陷处理

若任一集成场景发现真实产品缺陷：

1. 不掩盖、不先改断言；保留失败输出、时间与复现命令到证据目录（`first-failure-*`）。
2. 仅做让既有冻结边界成立的最小生产修复，不新增功能/端点/权限/依赖，不放宽 CSP/Origin/审批/T13/扫描规则。
3. 修复后重跑该场景、相关切片测试与全套回归，在 `t8-integration-acceptance.md` 记录根因、修复文件、提交号与回归结果；不删除首败证据。

## 6. 非目标与边界

- 不合并 `main`、不发布、不打 tag、不改版本号、不打开 DSH、不改变终端默认关闭（`manifest.json` 仍 `activate:false`）。
- 不新增依赖、不新增/修改 HTTP 端点、不新增设置字段/错误码/存储文件；不修改方案 A 的 origin/CSP/令牌/审批边界。
- 不自动化真实 Windows 原生审批对话框的点击，不宣称人工弹窗已在自动化中验证；真实弹窗以 T5 门禁 4 证据与 T9 本机用户验收为准。
- 不声称终端命令可被拦截、编辑器草稿会自动同步/合并、终端创建/删除文件会自动进入回收区，也不实现这些能力；不实现跨 Host 重启的会话恢复/输入重放。
- 不修改 T5–T7 历史证据文件的既有结论；不把本分支 CI 冒充 `main` 全套工作流（T9 合入后由 `main` 重新跑全部门禁）。

## 7. 退出条件

- 新增 T8 测试与辅助落入仓库；真实 Shell 产品链路真实 Chrome 测试、构建产物预览测试、真实 Host/真实 Windows shell 极限与故障矩阵全部通过；全程无未解释失败、无未保留首败。
- 终端全套测试、165 生命周期、P0 全量、架构测试、开发启动器（及可用环境下的 AI/打包检查）、三处 typecheck、Shell/终端构建、原生启动器构建、`git diff --check` 全部通过或如实标明本机环境差异且不影响结论。
- 固定提交上保存完整证据；`.github/workflows/terminal-04-ui.yml` 新增 T8 步骤在分支上 CI 成功并记录。
- `t8-integration-acceptance.md` 与证据目录完整，`t5-t7-change-summary.md` 一并提交；工作区干净；`main` 与标签 `v0.1.5-rc.1` 未被改动；未发布、DSH 关闭、终端默认关闭。
- 满足后再进入 T9（独立审计、最终批准合并 `main`、等待 `main` 全部 CI 成功、用户本机验收）。
