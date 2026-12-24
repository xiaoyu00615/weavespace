# T7-2 设置与持久化实施结果与证据

日期：2026-12-24
分支：`wip/terminal-t5-03-closure-20261219`
计划提交：`11a03a68`（`docs(terminal): plan T7-2 settings persistence`）
实现提交：`b34de727`（`feat(terminal): add T7-2 settings persistence and settings panel`）
等价测试修订提交：`68c5a4c9`（`test(architecture): allow only terminal-settings fixed file fs access`）
基线：`48ac4bf4`（T7-1 文档收口）
状态：**T7-2 已完成本地验证；代码与测试已提交，证据本目录保留；未改 `main`、未发布、DSH 关闭、终端默认仍关闭。**

## 1. 交付内容

在方案 A（独立 loopback origin、无 postMessage 桥、Shell 侧零令牌、无危险渲染、偏好不是执行授权）不变的条件下，本切片交付：

1. **共享契约**（`packages/contracts/terminal.ts`）：
   - `TerminalSettings` 四字段：`defaultProfileId`（`'cmd' | 'windows-powershell-5.1' | null`）、`followActiveProject`（boolean）、`fontSize`（整数 12–20）、`cursorBlink`（boolean）。
   - `TERMINAL_SETTINGS_LIMITS = {fontSizeMin: 12, fontSizeMax: 20}`、`TERMINAL_SETTINGS_DEFAULTS = {defaultProfileId: null, followActiveProject: true, fontSize: 13, cursorBlink: false}`、`TERMINAL_SETTINGS_FILE_MAX_BYTES = 512`。
   - 精确解码器 `decodeTerminalSettings(raw)` 与 `decodeTerminalSettingsSaveRequest(raw)`：普通对象、恰好四个自有可枚举数据字段、拒绝 getter/符号键/额外字段/越界/非整数/非法 profile。
   - 错误码 `ERR_TERMINAL_SETTINGS_SAVE_FAILED`，固定文案「终端设置无法保存，请稍后重试」，HTTP 映射 503。
2. **Host 设置存储**（新文件 `plugins/terminal/host/terminal-settings.ts`）：
   - 固定文件名 `terminal-preferences-v1.json`、临时后缀 `.tmp`、512 字节上限；路径只由受信 `storeDir` 派生（`isAbsolute`、非空、<=32767、无 `\0`）。
   - 文件格式 `{"version":1,"defaultProfileId":...,"followActiveProject":...,"fontSize":...,"cursorBlink":...}`；字段顺序固定、紧凑 JSON。
   - 读取缺失/损坏/超限/版本不符/字段不精确统一回退默认值且不改写文件、不抛错、不写日志。
   - 保存先精确解码（非法返回 `false` 不落盘），再串行队列写 `.tmp` → `rename` 替换；失败清理 `.tmp` 并返回 `false`，保留旧文件。
   - `storeDir` 缺失或非法时退化为按实例隔离的内存存储，不触碰文件系统。
   - 仅本文件导入 `node:fs/promises` 与 `node:path`；不接触请求、项目、命令、输出、令牌、会话、审批数据。
3. **Host 控制台/路由/启动**：
   - `terminal-console.ts`：`TerminalConsoleOptions.settingsStore?`（缺省内存 store）；新增 `settings()` / `saveSettings()`；`sealed || disposed` 返回 `503 ERR_TERMINAL_UNAVAILABLE`；保存失败返回 `503 ERR_TERMINAL_SETTINGS_SAVE_FAILED`；**不调用** `unavailableSessionReply()`，`availability !== 'ready'` 时仍可读写非敏感偏好。
   - `terminal-wire.ts`：`TerminalAction` 增加 `settings`、`settings-save`；前者空对象精确解码、后者四字段精确解码，非法返回 `ERR_TERMINAL_INVALID`。
   - `terminal-extension.ts`：`ACTIONS` 增加两动作；复用入口 Origin/`Sec-Fetch-Site`/`isAuthorized`/未中止校验；两个 `await` 之后按既有模式复核 `request.isAuthorized()`/`aborted`，未授权返回 `403 ERR_TERMINAL_FORBIDDEN`。
   - `apps/server/src/terminal-startup.ts`：`TerminalHostStartupOptions.storeDir?`；合法绝对路径才启用文件 store，否则内存 store；经 `createTerminalConsole` 注入。
   - `apps/server/src/main.ts`：managed + `--terminal` 时传 `storeDir: resolve(args.storeDir)`；固定 stderr 文案与 catch 结构保持 T6-5 扫描要求。
4. **终端客户端/页面**：
   - `terminal-client.ts`：`settings()` / `saveSettings(settings)`，严格解码 `{status:'ok', settings}`；仍只访问 `/api/session-token` 与 `/api/extensions/terminal/*`，无存储/日志/桥。
   - `terminal-input.ts`：新增固定文案 `settingsButton`、`settingsTitle`、`settingsDefaultProfileLabel`、`settingsProfileAuto`、`settingsFollowLabel`、`settingsFontSizeLabel`、`settingsCursorBlinkLabel`、`settingsSaveButton`、`settingsCloseButton`、`settingsSaving`、`settingsReadWarning`。
   - 新 `components/SettingsPanel.tsx`：冻结锚点 `terminal-settings-panel`、`terminal-settings-default-profile`、`terminal-settings-follow-project`、`terminal-settings-font-size`、`terminal-settings-cursor-blink`、`terminal-settings-save`、`terminal-settings-close`、`terminal-settings-error`；普通表单控件、固定中文文案、Escape 关闭、保存中禁用；无 fetch/存储/日志/危险渲染/远程 URL。
   - `App.tsx`：顶栏按钮 `terminal-settings`（`creating` 时禁用）；启动就绪阶段读取设置；读取失败仅非 `ERR_TERMINAL_DISABLED`/`ERR_TERMINAL_FORBIDDEN` 时保持默认并显示 `terminal-settings-read-warning`（`role="status"`）；保存成功应用 Host 返回规范值并关闭面板，失败保留旧值、保持面板打开、显示固定错误；设置面板与新建面板互斥；`followActiveProject=true` 才让 T7-1 项目提示参与默认项目推荐，否则回退第一项；`recommendedProfileId` 按 `defaultProfileId` 是否可用计算；向 `SessionTerminal` 传 `fontSize`/`cursorBlink`。
   - `NewSessionPanel.tsx`：新增 `recommendedProfileId` 与 `profileTouched`，未手动改选时跟随设置，手动改选后不被覆盖；关闭即卸载，下次打开重新按当前设置计算。
   - `xterm-controller.ts`：`XtermControllerOptions` 新增 `fontSize?`/`cursorBlink?`，默认仍为 13/false；新增 `applySettings({fontSize, cursorBlink})`，防御性把字号收敛到 12–20 并更新 `terminal.options` 后 `fit()`；`scrollback: 500`、`allowProposedApi: false`、复制/键盘处理与其余配置不变。
   - `TerminalViewport.tsx`：`SessionTerminal` 接收 `fontSize`/`cursorBlink`，创建时传入并在变化时 `applySettings`；容器输出只读 `data-terminal-font-size` / `data-terminal-cursor-blink`；不重建会话、不重复 attach。
   - `styles.css`：仅增加面板同款布局、数字输入与复选字段的最小样式，无 `@import`/远程资源。
5. **安全扫描等价修订**（`tests/spikes/terminal/security/t6-5-log-storage-scan.test.mjs`）：
   - 仅 `plugins/terminal/host/terminal-settings.ts` 豁免 Host 的 `node:fs`/读写 API 禁令；其它 Host 终端模块、`apps/server/src/terminal-startup.ts` 等仍禁止。
   - 新增断言：固定文件名 `terminal-preferences-v1.json`、`.tmp`、`storeDir`、`512`、仅该文件导入 `node:fs`、不出现终端数据键写入、无日志/浏览器存储。
   - 终端页、Shell 壳及新增 `SettingsPanel.tsx` 的全部 web 存储/日志/桥/危险渲染/远程 URL 禁令保持不变。

## 2. 与计划的对照及偏离

- 计划 §3.1–§3.5、§3.6 的实现与文件落点均按 `t7-2-settings-persistence-plan.md` 完成；未新增依赖、未放宽 CSP/Origin/审批/T13。
- **计划外等价测试修订（详见 §4）**：全量 P0 首次运行暴露既有 `tests/suites/11-architecture.test.ts` 的 `CT-11e` 禁止任何 `plugins/**` 文件导入 `node:fs`。按与 T6-5 扫描相同的原则，对 `CT-11e` 做唯一最小豁免：只允许 `plugins/terminal/host/terminal-settings.ts` 使用 `node:fs/promises` 读写固定设置文件，并新增“仅该文件导入 fs”的断言；该修订在 `68c5a4c9` 提交。首败摘录见 `t7-2-settings-persistence-verification/p0-first-failure-ct11e.txt`。
- 除此之外未发现生产缺陷；T7-2 真实 Chrome 用例首次运行即全部通过（无浏览器首败）。

## 3. 本地验证结果（固定提交 `68c5a4c9`，实现代码 `b34de727`）

| 项目 | 结果 | 证据文件 |
| --- | --- | --- |
| 红测（未改生产代码，基线 `11a03a68`） | 36 项 = 24 过 / 12 失败（退出码 1；失败均因设置模块/导出/端点/面板尚未实现） | `red-first.tap` |
| T7-2 纯/静态/扫描聚焦集 | **42/42** 通过 | `t7-2-pure.tap` |
| 终端纯回归（全部 `tests/spikes/terminal/**/*.test.mjs` + `156-ui-f04-02-bottom-panel.test.ts`） | 334 项 = 333 过 / 1 失败；唯一失败为已知本机 Node 版本断言 `terminal-native-owner.test.mjs` T03CB1-P01（本机 `v22.23.4`，断言/CI 为 `v22.23.5`），与 T7-2 改动无关 | `terminal-pure-regression.tap` |
| 架构测试（等价修订后） | 6/6 通过 | `architecture.tap` |
| 真实 Host 进程（Windows） | 2/2 通过：T62-P01 既有 CMD 流程 + T72-P01 真实 Host 设置写入固定文件、重启同 `storeDir` 读回、非法 400、无令牌 403、无不必要会话 | `t7-2-process.tap` |
| 真实 Chrome T7-2 | 4/4 通过：S01 修改设置立即生效；S02 iframe 重载与 Host 重启后设置保留；S03 保存失败保留旧值；S04 无令牌/路径/存储泄露 | `t7-2-settings-persistence-browser-summary.json`、`t7-2-settings-persistence-browser-stdout.txt` |
| 真实 Chrome 回归 T6-1 / T6-3 / T6-4 / T6-5 / T7-1 | T6-1 4/4、T6-3 11/11、T6-4 8/8、T6-5 5/5、T7-1 5/5 全部通过 | 各 `*-summary.json` / `*-stdout.txt`（含 `t6-3-browser-stdout.txt`） |
| 165 Shell 生命周期真实 Chrome | 16/16 PASS，JSON `exit:0`；运行需 `GITHUB_SHA`/`RUNNER_TEMP` 与 `UseBasicParsing`，脚本清理阶段一条 `taskkill` 对已退出子进程的报错不影响断言 | `lifecycle-165-stdout.txt` |
| 开发配置/启动器 | 9/9 通过 | `dev-config-launcher.tap` |
| 全量 P0 | **3561 项 = 3558 过 / 0 失败 / 2 跳过 / 1 待办**（需把 `TEMP`/`TMP`/`TMPDIR` 设为长路径 `C:\Users\Administrator\AppData\Local\Temp`；Git Bash 默认 8.3 短路径会使无关套件在基线也失败） | `p0-excerpts.txt` |
| typecheck（root / apps / terminal） | 全部 exit 0 | `gates.txt` |
| `build:shell` / `build:terminal` | 全部 exit 0 | `gates.txt` |
| `git diff --check` | exit 0 | `gates.txt` |

### 3.1 红测说明

- 红测命令与文件见 `red-first.tap` 头部及 `t7-2-settings-persistence-plan.md` §4；失败点为：`terminal-settings.ts` 不存在、契约缺导出与错误码、端点 404、`client.settings` 不存在、静态缺锚点、旧扫描/静态断言按计划更新后先红、`T62-W04` 新错误文案未加。
- 红测 TAP 生成后修正了两处测试断言自身的误判（静态测试把名字 `...SettingsSaveRequest` 误匹配为 `Request`、把扫描文件中的正则转义 `terminal-preferences-v1\\.json` 当字面量查找），未放宽任何安全断言，随后聚焦集转绿。
- 真实进程测试 T72-P01 首跑失败为测试辅助函数参数误用（`call(host,path,body,token)` 第 4 参数传入了对象而非 token 字符串），修正测试脚本后通过；生产代码未因此改动。

### 3.2 真实 Chrome T7-2 用例摘要

- `S01-change-settings-applies-immediately`：真实 CMD 会话运行并输出 `WS-T72-S01` → 打开设置面板把默认配置改为 Windows PowerShell 5.1、关闭跟随、字号 16、开启光标闪烁 → 保存后面板关闭；xterm 容器属性与渲染内联字号变为 `16px`；原会话仍在 `running`、项目仍为 `project-b`、输出标记保留、`create` 调用数不变、guard.running=1；新建面板默认项目回退第一项 `project-a`、提示「默认选中第一项，可更改」、默认配置为 `windows-powershell-5.1`。
- `S02-persist-after-reload-and-host-restart`：重载顶层页面使终端 iframe 重建 → 既有会话重新 attach、输出标记仍在、设置值从 Host 读回且 xterm 仍为 16px/闪烁开；关闭 Host 后在同一 loopback 端口与同一 `storeDir` 重启 Host → 重新加载终端页为空态、无自动新建、无新审批，设置面板仍为保存值，新建面板默认一致。
- `S03-save-failure-keeps-old-values`：在临时 `storeDir` 预置同名目录 `terminal-preferences-v1.json`（受控文件系统故障，不冒充只读目录）→ 读取回退默认值（HTTP 200，不触发读取警告）→ 修改草稿并保存 → 返回 `503 ERR_TERMINAL_SETTINGS_SAVE_FAILED`，面板显示固定文案「终端设置无法保存，请稍后重试」、保持打开、草稿保留；关闭重开与新建面板仍为旧值 13/false/跟随开；页面文本与 DOM 不含临时 store 路径或令牌。
- `S04-no-token-leak-or-hidden-io`：终端页/Shell `localStorage`/`sessionStorage` 为空、终端 iframe URL 仍为 `origin + '/#project=project-b'` 无 query、DOM/控制台/异常不含令牌、项目根、临时 store 路径或终端标记；网络请求仅到 Shell 与终端两个回环 origin。

## 4. 等价更新的测试断言清单

| 测试文件 | 更新内容 | 保留/新增约束 |
| --- | --- | --- |
| `tests/spikes/terminal/ui/t6-3-terminal-ui-static.test.mjs` | 新锚点（7 个设置锚点）、新客户端方法 `settings`/`saveSettings`；xterm 默认断言由字面 `cursorBlink: false`/`fontSize: 13` 改为 `options.cursorBlink ?? false`、`options.fontSize ?? 13`，并断言 `applySettings` | `scrollback: 500`、`allowProposedApi: false`、`disableStdin`、`ResizeObserver`、150ms、全量禁止项与 T63 方法清单中的旧方法全部保留 |
| `tests/spikes/terminal/security/t6-5-log-storage-scan.test.mjs` | Host fs 规则仅放行 `plugins/terminal/host/terminal-settings.ts`；新增固定文件名/`.tmp`/`storeDir`/512/键名/无日志断言与“仅该文件导入 node:fs”断言 | 其余 Host 模块、startup/main、终端页、Shell 壳及新增 `SettingsPanel.tsx` 的全部存储/日志/桥/危险渲染/远程资源/URL 凭据禁令不变 |
| `tests/suites/11-architecture.test.ts`（`CT-11e`） | 仅对 `plugins/terminal/host/terminal-settings.ts` 放行 `node:fs/promises`，并断言其固定文件名/`storeDir`/无浏览器存储/无网络导入；新增“插件中仅该文件导入 fs”断言 | 其它所有 `plugins/**` 仍禁止 `fs` 与网络导入；网络禁令对设置模块同样生效（见 `architecture.tap` 与 `p0-first-failure-ct11e.txt`） |
| `tests/native/terminal-host-extension-process.test.mjs` | 追加 T72-P01；未改 T62-P01 | T62-P01 真机 CMD 流程保持原样通过 |
| `tests/spikes/terminal/ui/terminal-client.test.mjs` | 追加 T72-C01 设置客户端用例 | T63-C01–C06 全部保留通过 |
| `tests/spikes/terminal/contracts/terminal-wire.test.mjs`、`terminal-host-extension.test.mjs`、`terminal-startup.test.mjs` | 追加 T72-W01、T72-H01、T72-S01 | 原 T62 用例全部保留通过（T62-W04 增补新错误文案断言） |
| `docs/evidence/terminal/t7-2-settings-persistence-plan.md`、`t7-05-project-binding-settings-plan.md` | 完成结果与交接状态同步（见对应提交） | 不改写既有历史结论 |

## 5. 限制与如实边界

- 审批使用确定性的测试注入允许端口（`runConfirmation: () => true`），不是原生人工弹窗；真实原生确认仍由 T5 门禁 4 证据及 T6-2/T7 真实进程测试覆盖。
- 项目存储使用测试允许的内存 store 与真实临时项目根；Dock 到 `BottomPanelContent` 的生产接线由静态测试覆盖，真实 Chrome 夹具驱动生产 `BottomPanelContent → 白名单 → 终端贡献 → TerminalFrame` 链路。
- S03 的保存失败通过临时 `storeDir` 中预置同名目录实现（受控文件系统故障），不宣称是真实只读目录；设置读取失败按设计回退默认并返回 200，因此 `terminal-settings-read-warning` 的界面路径由静态与客户端解码测试覆盖，未冒充真实 Chrome 触发。
- Host 重启复用同一 loopback 端口与 `storeDir`（Vite 代理目标不变）；V0.1 不恢复 Host 重启前的会话（T6-4 边界），重启后空态且不自动新建。
- 设置只在终端页内存与受信 `storeDir` 固定文件中；不写入浏览器存储/cookie/日志；不新增依赖；不改变原生审批弹窗文案与 T5 门禁 4 证据。
- 本机 Node 为 `v22.23.4`，与 CI 固定的 `22.23.5` 不同，导致纯回归中既有的 `terminal-native-owner.test.mjs` 版本断言失败；其余 333 项通过，CI 以 `22.23.5` 运行全部步骤（结果见 §6）。
- 未合并 `main`、未发布、未打 tag、未改版本号；DSH 保持关闭；终端生产默认仍关闭（插件 `activate:false` 且 Host 需 `--terminal`）。

## 6. CI 与远端记录

- CI #20（run `51377996188`，`11a03a68`，T7-2 计划文档提交）：`TERMINAL-T6 04 UI security surface` **success**。
- CI #21（run `51388524788`，`e7460694`，包含 `b34de727` 实现、`68c5a4c9` 架构测试修订与全部 T7-2 证据）：`TERMINAL-T6 04 UI security surface` **success**（节点 22.23.5）；关键步骤结果：
  - `T7-1 project binding pure, allowlist and static tests`：success
  - `T6-1 real Chrome header and embedding negative controls`：success
  - `T6-3 real Chrome terminal UI interaction (CMD and PowerShell 5.1)`：success
  - `T6-4 real Chrome terminal lifecycle, guard and recovery (PowerShell 5.1)`：success
  - `T7-1 real Chrome project binding hint test`：success
  - `T7-2 settings contract, store, wire and static tests`：success
  - `T7-2 real Chrome settings persistence test`：success
- 本证据提交仅为文档补记（不改生产代码/测试）；推送后触发的文档提交 CI 结果不改变上述固定提交结论。
- 未合并 `main`、未发布、未打 tag、未改版本、DSH 关闭、终端默认关闭。
