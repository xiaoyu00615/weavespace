# T5 + T6 + T7 终端变更说明

日期：2026-12-24
合并提交：`78c5d36b5ecccd8c8fe84cb7664207710cbb1498`（`main`）
标签：`v0.1.5-rc.1`（指向该合并提交）
合并前 `main` 基线：`04ffbe13`
来源分支：`wip/terminal-t5-03-closure-20261219`
统计范围：`04ffbe13..78c5d36b`，共 72 个提交、330 个文件变化（+87,176 / -88 行，其中约 6.8 万行为证据文档与测试，生产/工具代码约 7,200 行）
说明：本文档是变更综述，具体行为以代码与各切片证据文档为准；首次失败、等价修订和残余风险均按原始记录保留。

## 1. 一句话总览

本次变更把 WeaveSpace 的终端从“预留占位”做成**可选启用、默认关闭的内嵌终端功能**：新增独立的终端页面应用与安全外壳、本机 Host 终端会话服务（真实 CMD 与 Windows PowerShell 5.1）、xterm 交互界面、本机审批与会话生命周期安全、项目绑定提示、四项设置与持久化、停用二次复核与回滚、外部文件修改提示；并补齐了真实 Windows 进程/真实 Chrome 自动化证据。

## 2. 主要变化（按使用者视角）

- **默认关闭、显式开启**：终端插件仍默认停用；Host 需显式带 `--terminal --terminal-origin <回环地址>` 且仅在托管模式（`--workspace-store`）可用；在 Shell 中启用插件后才出现终端面板。
- **独立终端页面**：新增 `apps/terminal` 页面（默认回环地址 `http://127.0.0.1:5196`），使用 `@xterm/xterm@5.5.0` + `@xterm/addon-fit@0.10.0` 渲染；支持多会话标签、新建会话面板、输入/输出、resize、中断、结束、状态栏、复制与粘贴。
- **真实本机终端会话**：Host 经 `node-pty@1.1.0` 启动本地 PTY；暴露 9 个终端扩展端点与 1 个停用守卫端点；支持 `cmd` 与 `windows-powershell-5.1` 两种配置。
- **本机审批**：新建会话先经本机审批（原生确认对话框，由 Host 受信端口驱动）；渲染页不能伪造批准；拒绝/取消/超时/关闭都不会启动会话。
- **项目绑定提示**：Shell 当前激活项目通过非敏感白名单透传到终端 iframe hash（`/#project=<编码ID>`），仅作为新建面板默认选中提示，非法或未授权提示被忽略，不授予任何权限。
- **设置与持久化**：新增设置面板（默认配置、是否跟随当前项目、字号 12–20、光标闪烁）；修改保存后立即应用到已有与新建会话；保存在受信目录下固定文件 `terminal-preferences-v1.json`（512 B 上限、临时文件替换、串行写、损坏回退默认、无日志）；保存失败显示固定错误“终端设置无法保存，请稍后重试”，旧值保持不变。
- **生命周期与恢复**：折叠/重新挂载/刷新页面后重新接入 Host 的有界输出缓冲（64 KiB），不杀会话、不自动新建、不重放输入；超出缓冲时提示“仅显示最近输出”；支持项目撤销、会话丢失、Host 不可用等固定中文提示；紧凑 88 px 布局与 ARIA。
- **停用守卫与回滚**：终端有运行中会话、等待审批或关闭中时拒绝停用；空闲停用后再做一次二次复核，若期间出现会话/状态异常则恢复偏好并重新激活插件；不使用强制停用、不关闭 Host 服务。
- **外部修改提示**：在终端空态与新建会话面板显示固定文字“提示：终端命令直接读写项目目录，不经过回收区，也不会自动同步编辑器草稿；外部修改可能触发编辑器的冲突或刷新提示。”；不拦截命令、不自动同步草稿、不自动回收文件。
- **安全约束**：独立回环 origin、无 `postMessage` 桥、终端页令牌仅存在于自身闭包、无跨源存储/日志；终端页 CSP `frame-ancestors` 限定 Shell；Shell `X-Frame-Options: DENY` + 精确 `frame-src`；所有写操作逐请求校验 Origin、`Sec-Fetch-Site`、令牌与项目/会话授权。

## 3. 分切片交付摘要

### T5（终端 03 收口）

- 致命清理策略：同步封口、粘性未确认诊断、有界关闭、不 `process.exit`、不误杀无关服务（`plugins/terminal/host/terminal-shutdown-policy.ts`）。
- 输入背压与字节预算：`packages/terminal-channel` 与 PTY 端口补齐输入预算/credit 语义；`windows-pty-worker.ts` 增加高/低水位暂停与恢复（后由 T6-5 进一步修复大输出缺陷）。
- 本机审批与父提示隔离的工具/沙盒验收脚本与负对照；G-TERM 方案 A 威胁模型与 surface-A 负对照测试（`tests/spikes/terminal/security/surface-a-*`、`tests/acceptance/fixtures/t5-gate4-*`、`tools/sandbox/Prepare-T5Gate3Sandbox.ps1`、`Prepare-T5Gate4Sandbox.ps1`）。
- 历史证据见 `t5-03-closure-summary.md`、`t5-03-*.md`；更早的 H02 原生启动链已在合并前 `main` 中。

### T6（终端 04 UI 与安全）

- **T6-1 安全表面与外壳**：终端独立回环 origin、精确安全响应头（终端页无 `X-Frame-Options` 但 CSP `frame-ancestors` 限定 Shell；Shell 为 `DENY` + 精确 `frame-src`）；Shell 仅通过 iframe 嵌入（`plugins/terminal/ui/terminal-frame.tsx`）。
- **T6-2 Host API 与控制台**：新增 `terminal-console.ts`、`terminal-wire.ts`、`terminal-extension.ts`；9 个端点 + `/api/terminal/guard`；审批门禁、64 KiB 环形缓冲、会话状态机、错误码与固定中文文案。
- **T6-3 xterm 核心**：新增 `apps/terminal` 完整应用、`terminal-client.ts`（闭包令牌、NDJSON 解码、seq 校验、abort）、`terminal-input.ts`（UTF-8 分块与 64 KiB 输入队列）、`xterm-controller.ts`；真实 CMD/PS5.1 输入输出、中文、resize、Ctrl+C、中断、关闭；唯一 CSP 最小放宽为 `style-src 'self' 'unsafe-inline'`（xterm 内联样式需要），复制使用用户手势 `execCommand('copy')`，不安装 WebLinks/Clipboard/OSC52 插件，不启用 `<StrictMode>`。
- **T6-4 生命周期与恢复**：`App.tsx` 屏幕状态机、多会话、重挂/刷新重连、缺口/丢失/撤销提示；Shell 停用守卫（超时 fail-closed、四项计数归零才允许停用）；88 px 紧凑布局与 ARIA。
- **T6-5 安全与收尾**：T13 DOM/行为级负对照（XSS 仅文本、OSC52 不生效、超长行/大输出有界、无隐藏 IO）；日志/存储静态扫描；修复真实缺陷：大输出超过 200 KiB 时 PTY Worker 原会退出导致会话 `failed`，改为 64 KiB 高水位 `pause()` / 32 KiB 低水位 `resume()` 的背压（硬上限 128 KiB 仍 fail-closed）。

### T7（终端 05 项目绑定、设置与收口）

- **T7-1 项目绑定**：`packages/contracts/terminal-binding.ts` 提示编码/归一化；`BottomPanelInput.activeProjectId` 白名单透传；iframe 仅在合法提示时带 `#project=` hash；终端页只作为默认选中提示，不重载已有合法 hash。
- **T7-2 设置与持久化**：`TerminalSettings` 四字段及默认值；`terminal-settings.ts` 固定文件存储；`/api/extensions/terminal/settings` 与 `settings-save`；`SettingsPanel.tsx` 与 xterm 字号/光标闪烁应用；新建面板默认配置接入；T6-5 扫描与架构测试 `CT-11e` 仅对 `terminal-settings.ts` 放行固定文件/`fs` 访问并加结构断言。
- **T7-3 启停细化与冲突矩阵**：Shell 停用成功后二次 `guard.check()`；失败恢复偏好并按原状态重新激活插件；新增本地错误 `ERR_TERMINAL_DEACTIVATE_RACE`、`ERR_TERMINAL_DEACTIVATE_ROLLBACK_FAILED`；纯模块 `terminal-deactivation.ts` + 注册表接线；覆盖多 Shell 页面共享 Host 计数、待审批、`closing` 阻塞与释放、重载后设置/项目/会话一致。
- **T7-4 外部修改提示与收口**：固定文案 + `ExternalChangeHint.tsx`（`terminal-external-hint`、`role="note"`）；空态与新建面板显示；真实集成测试 `T74-CONFLICT-01` 验证真实 PowerShell 5.1 改写文件后 Shell 保存返回 `CONFLICT`（磁盘保留终端内容）、`readDisk`/`reloadDocument` 读到终端版本、`listTrash` 不含终端创建/删除文件。

## 4. 对外接口、配置与数据结构变更

### 4.1 Host 启动参数（`apps/server/src/startup-args.ts`）

- 新增 `--terminal` 与 `--terminal-origin <url>`，必须成对出现，且仅在 `--workspace-store` 托管模式下允许。
- `--terminal-origin` 必须是精确的 `http://127.0.0.1:<1024-65535>`（回环 IPv4/精确 origin）；端口不能与 Host 端口相同。
- 新错误码：`ERR_STARTUP_INVALID_TERMINAL`。
- 启停端子组件仍保持默认不启用；开发启动器 `tools/dev/v01-launcher.mjs` 可通过显式 `--terminal`/`--terminal-port` 启动三端（Host 5197 / Shell 5198 / 终端页 5196）。

### 4.2 HTTP 端点（全部 POST JSON，逐请求鉴权）

扩展端点（`/api/extensions/terminal/`）：

| 端点 | 作用 |
| --- | --- |
| `status` | 终端可用性与原因、可用配置列表 |
| `projects` | 当前 Host 可用项目（仅摘要） |
| `sessions` | 会话列表（有界记录） |
| `create` | 新建会话（项目 + 配置 + 操作 ID，先审批） |
| `attach` | 接入会话输出流（NDJSON；`attached`/`buffer`/`output`/`state`/`closed`） |
| `write` | 发送输入文本 |
| `resize` | 调整行列 |
| `interrupt` | 中断当前命令（Ctrl+C） |
| `close` | 结束/取消会话并返回清理结果 |
| `settings` / `settings-save` | 读取/保存四项终端设置（T7-2 新增） |

守卫端点：`POST /api/terminal/guard`，返回 `state` 与 `pendingApprovals/starting/running/closing` 四项计数，供 Shell 停用判断。

### 4.3 设置模型与存储

- `TerminalSettings`：`defaultProfileId: string | null`、`followActiveProject: boolean`、`fontSize: 12–20`、`cursorBlink: boolean`；默认 `{null, true, 13, false}`。
- 存储文件：`<storeDir>/terminal-preferences-v1.json`（512 B 上限，`version: 1` + 四字段；`.tmp` 原子替换；串行写；损坏/缺失回退默认；`storeDir` 未提供时仅内存；无日志）。
- 错误码新增：`ERR_TERMINAL_SETTINGS_SAVE_FAILED`（HTTP 503，固定文案“终端设置无法保存，请稍后重试”）。
- 终端通用错误码：`ERR_TERMINAL_DISABLED/FORBIDDEN/INVALID/NOT_FOUND/NOT_RUNNING/PROJECT_UNAVAILABLE/CONFLICT/CAPACITY/BUSY/UNAVAILABLE`。
- Shell 本地停用错误（不入 HTTP 线枚举）：`ERR_TERMINAL_DEACTIVATE_BLOCKED`、`ERR_TERMINAL_GUARD_UNAVAILABLE`、`ERR_TERMINAL_DEACTIVATE_RACE`、`ERR_TERMINAL_DEACTIVATE_ROLLBACK_FAILED`。

### 4.4 契约与前端接口

- `packages/contracts/terminal.ts`：新增终端 profiles、错误码/固定文案、上限常量（`maxActive 8`、`maxRecords 64`、缓冲 64 KiB、输入 4096 B、单块输出 131072 B、审批 60 s、关闭 15 s）、精确请求解码器与 `TerminalSettings` 解码。
- `packages/contracts/terminal-origin.ts`、`terminal-binding.ts`：回环 origin 解析与项目提示编解码。
- `packages/contracts/types.ts`：`BottomPanelInput` 允许可选 `activeProjectId`。
- 插件清单 `plugins/terminal/manifest.json`：描述更新为“默认关闭；显式启用且 Host 以终端模式启动后可用”，入口由 `./client.ts` 改为 `./client.tsx`；仍不请求权限。
- 新增 `apps/terminal` 应用和脚本：`npm run build:terminal`、`npm run typecheck:terminal`；根依赖新增 `node-pty@1.1.0`，终端应用依赖固定 `@xterm/xterm@5.5.0` 与 `@xterm/addon-fit@0.10.0`。

### 4.5 主要新增/修改代码位置

| 区域 | 文件/目录 |
| --- | --- |
| 契约 | `packages/contracts/{terminal,terminal-origin,terminal-binding,types}.ts` |
| Host 终端核心 | `plugins/terminal/host/{terminal-console,terminal-extension,terminal-wire,terminal-settings,terminal-shutdown-policy}.ts`；修改 `pty-host-port.ts`、`pty-wire.ts`、`windows-pty-worker.ts`、`packages/terminal-channel/index.ts` |
| 服务端装配 | `apps/server/src/{terminal-startup,startup-args,main,server,local-host-extensions}.ts` |
| 终端页应用 | `apps/terminal/src/{App.tsx,terminal-client.ts,terminal-input.ts,xterm-controller.ts,styles.css,components/*}`、`apps/terminal/vite.config.ts` |
| Shell 集成 | `plugins/terminal/{client.tsx,ui/terminal-frame.tsx,ui/terminal-frame.css}`；`apps/shell/src/capabilities/{registry.ts,terminal-guard.ts,terminal-deactivation.ts,bottom-panels.ts,CapabilityContext.tsx}`；`apps/shell/vite.config.ts` |
| 开发/验收工具 | `tools/dev/{v01-config,v01-launcher,ai-mode-terminal}.mjs`、`tools/sandbox/Prepare-T5Gate{3,4}Sandbox.ps1`、`tools/browser/ui-f06-03a-lifecycle-fixture.tsx` |
| 测试 | 新增 `tests/spikes/terminal/**` 终端契约/静态/安全/浏览器/真实进程用例、`tests/native/t7-05-terminal-external-conflict.test.mjs`、Shell 夹具 `apps/shell/test-fixtures/t6-*`/`t7-*`；更新 156 底部面板、165 生命周期、架构测试 `11-architecture.test.ts` 等 |
| CI | 新增/更新 `.github/workflows/terminal-04-ui.yml`、`terminal-t5-gate5-surface-a.yml` 等 |

## 5. 安全与行为不变量

- 终端页与 Shell 不同源：默认 `http://127.0.0.1:5196` 与 Shell `http://127.0.0.1:5198`、Host `http://127.0.0.1:5197` 分离；iframe `src` 只可能是 `terminalOrigin + '/'` 或 `terminalOrigin + '/#project=<编码ID>'`（无 query/令牌）。
- 无 `postMessage` 桥、无跨源存储、终端页无 `localStorage`/`sessionStorage`/`document.cookie`/IndexedDB/Cache 使用；终端页令牌只存在客户端闭包内。
- 每次终端请求校验 `Origin`（精确匹配终端 origin）、`Sec-Fetch-Site`、`x-ws-token` 与项目/会话授权；`await` 之后复核授权/取消；失败返回固定错误码。
- 设置、项目提示、外部提示都不是授权；不会因设置/提示放宽任何创建/写入/关闭权限。
- 不自动合并/同步编辑器草稿，不拦截终端命令，不自动把终端创建/删除的文件移入回收区，不修改原生审批对话框文案。
- 终端默认关闭；DSH 关闭；未改版本号。

## 6. 兼容性与升级注意

- 现有工作区与项目存储无需迁移；新增的仅是终端设置文件 `terminal-preferences-v1.json`（可缺省，缺失回退默认）。
- 只有显式传入 `--terminal` 与 `--terminal-origin` 且启用终端插件后才会出现终端面板和 Host 路由；旧启动参数行为不变（除新增非法参数错误码）。
- Shell 底部面板白名单新增可选 `activeProjectId`；不传时终端 iframe 仍为无 hash 的 `origin + '/'`，行为兼容。
- 终端页 CSP 唯一放宽是 `style-src 'self' 'unsafe-inline'`（xterm 内联样式所需）；其余安全头未放宽。
- 既有测试断言保留：T6-5 扫描只放行 `terminal-settings.ts` 固定文件读写；`11-architecture.test.ts` 的 `CT-11e` 只对同一文件放行 `node:fs`。

## 7. 验证与证据

- 固定提交验证：T7-4 固定提交 `054fd887` 上终端纯回归 350 项中 349 通过（唯一失败为本机 Node `v22.23.4` 与既有断言/CI `v22.23.5` 不一致的已知版本断言），架构 6/6、开发启动器 9/9、真实进程 3/3、真实 Chrome T6-1 4/4、T6-3 11/11、T6-4 8/8、T6-5 5/5、T7-1 5/5、T7-2 4/4、T7-3 6/6、T7-4 1/1、165 生命周期 16/16；全量 P0 **3561 项 = 3558 通过 / 0 失败 / 2 跳过 / 1 待办**；三处 typecheck、Shell/终端构建、`git diff --check` 全部通过。
- CI：终端专用工作流 `TERMINAL-T6 04 UI security surface` 最终 **#28 success**（run `51611471386`，提交 `7f9ddf7b`）；历史失败/首败均保留在对应证据文档。
- 证据索引：
  - T5：`docs/evidence/terminal/t5-03-closure-summary.md` 及 `t5-03-*.md`、`t5-03-closure-verification/`
  - T6：`docs/evidence/terminal/t6-closeout-summary.md`、`t6-0-implementation-pre.md`、`t6-1..t6-5` 各切片文档与 `t6-*-verification/`
  - T7：`docs/evidence/terminal/t7-05-project-binding-settings.md`、`t7-05-project-binding-settings-plan.md`、`t7-1..t7-4` 各切片文档与 `t7-*-verification/`
  - 关键原始记录：`t7-4-external-hint-closure.md`、`t7-4-external-hint-closure-verification/`、`t6-5-security-closeout.md`

## 8. 已知限制与尚未包含

- 尚未开始 T8（06 完整 Host/Chrome/Windows 集成验收）与 T9（FINAL 独立审计、最终批准与本机验收）；本变更说明不等于最终发布验收。
- 不宣称敌对父页面隔离（方案 A 残余风险 R1–R5 不变）；不宣称跨 Host 重启恢复会话、输入重放或屏幕逐字节还原。
- 自动化测试的审批使用确定性测试端口（T5 门禁 3/4 的真实 Windows Sandbox 人工实测单独归档）；原生人工弹窗未在 T6/T7 浏览器自动化中重复宣称。
- 不包含分屏/最大化/搜索/主题切换/命令历史/PS7/Git Bash/WSL；不包含 AI 执行或终端输出转发 DSH。
- 正式发布流程、更新器通道与发布引用不在本次变更范围；版本号保持 `0.1.5-rc.1`。
