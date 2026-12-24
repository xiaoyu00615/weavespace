# T7-2 设置与持久化实施计划

日期：2026-12-24
分支：`wip/terminal-t5-03-closure-20261219`
基线提交：`48ac4bf4c44ea6eb9d5d636d8fdd263d6bb35e94`（文档升级与 CI 记录完成，工作区干净）
依据：`docs/evidence/terminal/t7-05-project-binding-settings-plan.md` §1/§3.2/§4/§5/§6、`t6-0-implementation-pre.md` §5/§6/§8、`t6-closeout-summary.md` §7、`t6-4-lifecycle-recovery.md` §2、`t7-1-project-binding.md`
状态：**T7-2 切片计划；先提交本计划到 git，再写红测、实现、固定提交验证与证据。本阶段不改 `main`、不发布、不合并，DSH 保持关闭，终端生产默认仍关闭。**

## 1. 目标

在方案 A（独立 loopback origin、无 postMessage 桥、Shell 侧零令牌、无危险渲染、偏好不是执行授权）不变的前提下：

1. 新增非敏感 UI 偏好 `TerminalSettings`（`defaultProfileId`、`followActiveProject`、`fontSize`、`cursorBlink`）的共享契约、严格解码器、默认值与范围常量，以及保存失败错误码 `ERR_TERMINAL_SETTINGS_SAVE_FAILED`（HTTP 503，固定文案「终端设置无法保存，请稍后重试」）。
2. 新增 Host 设置存储模块 `plugins/terminal/host/terminal-settings.ts`，只读写受信 `storeDir` 下的固定文件 `terminal-preferences-v1.json`（512 B 上限、四项自有字段、串行写入、`.tmp` 临时文件替换、缺失/损坏回退默认、无日志）；`storeDir` 未提供时退化为内存存储。
3. 终端扩展新增 `POST /api/extensions/terminal/settings` 与 `POST /api/extensions/terminal/settings-save` 两个动作，完整复用逐请求 Origin / `Sec-Fetch-Site: same-origin` / `x-ws-token` / `isAuthorized` 校验；终端不可用（`availability !== 'ready'`）时仍可读写非敏感偏好，但不授予任何执行能力。
4. 终端页新增精简设置面板，启动时读取设置、保存成功后才应用并关闭面板、失败保持旧值并显示固定错误；`defaultProfileId` 接入新建面板默认配置，`followActiveProject` 接入 T7-1 项目提示是否作为默认项目，`fontSize` 与 `cursorBlink` 即时应用到所有现有与新建 xterm 控制器并 `fit()`。
5. 对 T6-5 安全扫描做**唯一、最小且显式**的等价修订：仅 `terminal-settings.ts` 允许导入 `node:fs`/`node:fs/promises` 与固定设置文件读写，并增加结构断言；其它 Host 终端模块、终端页与 Shell 壳的全部存储/日志/桥/危险渲染禁令保持不变。
6. 本切片**不实现**：启停二次复核与回滚、多页面/待审批/关闭中冲突矩阵（T7-3）；外部修改提示与真实终端改文件 + Shell 冲突集成（T7-4）；不改变既有 9 个动作、错误码、限额、审批、PTY 与 CSP。

## 2. 现状与缺口（基线 `48ac4bf4`）

- `packages/contracts/terminal.ts` 尚无 `TerminalSettings`、`TERMINAL_SETTINGS_LIMITS`、`decodeTerminalSettingsSaveRequest` 与 `ERR_TERMINAL_SETTINGS_SAVE_FAILED`；`terminalErrorMessage` / `TERMINAL_ERROR_MESSAGES` 只覆盖既有 10 个错误码。
- `plugins/terminal/host/terminal-extension.ts` 的 `ACTIONS` 仅 9 个（`status`、`projects`、`sessions`、`create`、`attach`、`write`、`resize`、`interrupt`、`close`）；`terminal-wire.ts` 的 `decodeTerminalAction` 无 `settings`/`settings-save`。
- `plugins/terminal/host/` 无设置模块；T6-5 扫描当前禁止全部 Host 终端模块导入 `node:fs` 与任何文件读写。
- `apps/server/src/terminal-startup.ts` 的 `TerminalHostStartupOptions` 无 `storeDir`；`apps/server/src/main.ts` 仅把 `args.terminal.origin` 传给 `createTerminalHostStartup`（managed 模式下 `args.storeDir` 已由 `parseStartup` 从 `--workspace-store` 解析）。
- `apps/terminal/src/terminal-client.ts` 只有 9 个动作方法与 `bootstrap`；终端页无设置状态、无设置面板、无读取/保存流程；`xterm-controller.ts` 硬编码 `fontSize: 13`、`cursorBlink: false`，无运行时更新方法。
- `App.tsx` 已有 `shellProjectHint`/`hashchange` 与 `recommendedProjectId = matchedShellProject ?? projects[0]`，T7-1 的 `projectTouched` 防覆盖逻辑保持不变；`NewSessionPanel.tsx` 无默认配置（profile）推荐。

## 3. 冻结实现决策

### 3.1 契约（`packages/contracts/terminal.ts` 增补，不改既有导出语义）

1. `TerminalSettings` 精确四字段：
   - `defaultProfileId: TerminalUiProfileId | null`（`null` 表示使用可用配置第一项；只接受 `'cmd' | 'windows-powershell-5.1' | null`，不接受 `'powershell-7'`）。
   - `followActiveProject: boolean`。
   - `fontSize: number`（整数 `12–20`）。
   - `cursorBlink: boolean`。
2. `TERMINAL_SETTINGS_LIMITS = Object.freeze({fontSizeMin: 12, fontSizeMax: 20})`（只读常量）。
3. `TERMINAL_SETTINGS_DEFAULTS = Object.freeze({defaultProfileId: null, followActiveProject: true, fontSize: 13, cursorBlink: false})`（冻结对象）。
4. `TERMINAL_SETTINGS_FILE_MAX_BYTES = 512`（或同口径只读常量，供 Host 存储与测试共用）。
5. `decodeTerminalSettingsSaveRequest(raw): TerminalSettings | null`：
   - 复用 `exactData(raw, ['defaultProfileId', 'followActiveProject', 'fontSize', 'cursorBlink'])`：仅接受普通对象（原型为 `Object.prototype` 或 `null`）、恰好四个自有可枚举数据字段、无 getter、不强制转换、不读取原型链；
   - 多字段/少字段/非对象/数组/非布尔/非整数/越界（`11`、`21`、`NaN`、小数、数字字符串）、非法 profile（含 `'powershell-7'`、空串）一律返回 `null`；成功返回冻结对象，字段顺序固定为上述四项。
   - 另导出同口径只读解码器 `decodeTerminalSettings(raw)`（严格四字段、无默认值填充），供客户端响应解码与 Host 文件记录校验复用；`decodeTerminalSettingsSaveRequest` 可直接复用该逻辑但保持独立导出名。
6. 错误码与文案：
   - `TerminalWireErrorCode` 追加 `'ERR_TERMINAL_SETTINGS_SAVE_FAILED'`；
   - `TERMINAL_ERROR_MESSAGES` 追加 `ERR_TERMINAL_SETTINGS_SAVE_FAILED: '终端设置无法保存，请稍后重试'`；
   - `terminalHttpStatus('ERR_TERMINAL_SETTINGS_SAVE_FAILED')` 为 `503`（走既有 default 分支即可，测试显式断言 503）；
   - 既有错误码、文案与映射全部不变。

### 3.2 Host 设置存储（新文件 `plugins/terminal/host/terminal-settings.ts`）

1. **职责单一**：只读写四项非敏感偏好，不接触项目、路径、命令、输出、会话、令牌、审批状态；不导出任何 HTTP/请求相关逻辑；无 `console`/日志/异常文本输出。
2. **固定路径**：
   - 常量 `TERMINAL_SETTINGS_FILE = 'terminal-preferences-v1.json'`、临时后缀固定 `.tmp`；
   - 路径仅为 `join(storeDir, TERMINAL_SETTINGS_FILE)`；`storeDir` 只能由受信启动参数注入；`createTerminalSettingsStore({storeDir, io?})` 不接受请求、环境变量或任意文件名。
   - `storeDir` 仅当为非空绝对路径（`isAbsolute`、长度 <= 32767、无 `\0`）时启用文件存储；缺失或非法时使用**内存存储**（初始为默认值，保存只更新内存、不触碰文件系统），不抛错。
   - 可选 `io` 端口（`readFile`/`writeFile`/`rename`/`unlink`）仅用于测试注入失败路径；默认为 `node:fs/promises`。仅本文件允许导入 `node:fs`/`node:fs/promises` 与使用 `node:path` 的 `join`（与受信 `storeDir` 组合）。
3. **读取 `read()`**：
   - 文件不存在（`ENOENT`）、读取异常、字节数 > 512、JSON 解析失败、顶层非普通对象、字段不精确（须恰好 `version`、`defaultProfileId`、`followActiveProject`、`fontSize`、`cursorBlink` 五个自有可枚举数据字段且 `version === 1`）、四字段解码失败 → 一律返回 `TERMINAL_SETTINGS_DEFAULTS` 的冻结副本；不抛出、不写文件、不输出日志或异常细节。
   - 成功时返回经 `decodeTerminalSettings` 校验的冻结对象；绝不返回文件中的其它字段。
4. **保存 `save(settings)`**：
   - 先以 `decodeTerminalSettingsSaveRequest` 防御性校验，非法返回 `false`；固定序列化为 `{"version":1,"defaultProfileId":...,"followActiveProject":...,"fontSize":...,"cursorBlink":...}`（字段顺序固定、紧凑 JSON，长度不超过 512）。
   - 写入串行队列（promise 链，内部捕获异常确保链不因单次失败断裂）：写 `path + '.tmp'` → `rename(tmp, path)`；任一步失败尽力 `unlink(tmp)` 后返回 `false`，不抛出、不记录路径/异常。
   - 返回 `true` 仅在 `rename` 成功之后；保存成功后任意后续 `read()` 必须读到新值（内存存储同理）。
5. **与终端控制台装配**：`TerminalConsoleOptions` 增加可选 `settingsStore?: TerminalSettingsStore`（缺省为内存存储，兼容既有纯测试）；`createTerminalHostStartup` 按 `options.storeDir` 构造唯一 store，传给 `createTerminalConsole`；`TerminalConsole` 增加：

   - `settings(): Promise<TerminalWireReply>`：`sealed || disposed()` → `503 ERR_TERMINAL_UNAVAILABLE`；否则 `await store.read()` → `200 terminalOk({settings})`。**不调用 `unavailableSessionReply()`**，因此 `availability !== 'ready'` 时仍可读取。
   - `saveSettings(settings: TerminalSettings): Promise<TerminalWireReply>`：`sealed || disposed()` → `503 ERR_TERMINAL_UNAVAILABLE`；`await store.save(settings)` 为 `false` → `503 ERR_TERMINAL_SETTINGS_SAVE_FAILED`；成功 → `200 terminalOk({settings})`（回显 Host 校验后的规范四字段）。同样不受 `availability !== 'ready'` 阻断。
   - 不新增其它控制台行为；既有 9 个动作与 `activity()`/`shutdown()`/`close()` 语义不变。

### 3.3 启动注入与扩展路由

1. `apps/server/src/terminal-startup.ts`：
   - `TerminalHostStartupOptions` 增加可选 `readonly storeDir?: string`；
   - 在 `createTerminalHostStartup` 内做受信绝对路径校验（同 §3.2），以 `createTerminalSettingsStore({storeDir: valid ? storeDir : undefined})` 创建唯一 store，经 `createTerminalConsole({..., settingsStore})` 注入；非法/缺失退化为内存存储且不抛错；
   - 不改变 `availability` 判定、`guard` 语义与工厂/控制台其它装配。
2. `apps/server/src/main.ts`：managed 且 `args.terminal` 分支调用 `createTerminalHostStartup({ terminalOrigin: args.terminal.origin, storeDir: resolve(args.storeDir) })`；仍只从 `parseStartup` 的受信结果取值；固定 stderr 文案与 catch 结构不变（T6-5 扫描断言保持有效）。
3. `plugins/terminal/host/terminal-wire.ts`：
   - `TerminalAction` 追加 `'settings' | 'settings-save'`；
   - `decodeTerminalAction`：`settings` 走 `decodeTerminalEmptyRequest`；`settings-save` 走 `decodeTerminalSettingsSaveRequest`；非法统一返回 `ERR_TERMINAL_INVALID`。
4. `plugins/terminal/host/terminal-extension.ts`：
   - `ACTIONS` 追加 `'settings'`、`'settings-save'`；
   - `settings`：解码后调用 `await controller.settings()`；`settings-save`：解码后调用 `await controller.saveSettings(decoded.value)`；
   - 两个动作在 `await` 之后按既有模式复核 `request.isAuthorized()` / `request.signal.aborted`：未授权且未中止 → `403 ERR_TERMINAL_FORBIDDEN`；
   - `!controller` → `503 ERR_TERMINAL_UNAVAILABLE`（沿用入口判断）；未知动作仍 `404 ERR_TERMINAL_NOT_FOUND`；`catch` 仍 `503 ERR_TERMINAL_UNAVAILABLE`；
   - 鉴权在监听/解码之前保持原顺序：Origin 精确等于 `terminalOrigin`、`Sec-Fetch-Site === 'same-origin'`、`request.isAuthorized()`、未中止；不新增任何未鉴权路由或旁路。

### 3.4 终端客户端（`apps/terminal/src/terminal-client.ts`）

- 新增响应解码 `decodeSettings(raw)`：`exactData(raw, ['status', 'settings'])`，`status === 'ok'`，`settings` 经 `decodeTerminalSettings` 严格校验；任何多余字段/非法值返回 `null`，由 `expect` 转为 `ERR_TERMINAL_UNAVAILABLE`。
- `TerminalClient` 增加：
  - `settings(): Promise<TerminalSettings>` → `requestJson('settings', {})`；
  - `saveSettings(settings: TerminalSettings): Promise<TerminalSettings>` → `requestJson('settings-save', {defaultProfileId, followActiveProject, fontSize, cursorBlink})`。
- 仍只请求 `/api/session-token` 与 `/api/extensions/terminal/<动作>`；令牌仍只存在于客户端闭包；不写存储、不写日志、不发 `postMessage`、不改变 `requestJson`/`parseFailure` 的既有错误码解析、超时/上限与 NDJSON 流逻辑。

### 3.5 终端页设置面板与应用

1. **文案（`apps/terminal/src/terminal-input.ts` 的 `TERMINAL_COPY` 追加，既有键值不变）**：
   - `settingsButton: '设置'`、`settingsTitle: '终端设置'`；
   - `settingsDefaultProfileLabel: '默认配置'`、`settingsProfileAuto: '自动选择第一项'`；
   - `settingsFollowLabel: '新建会话跟随当前项目'`；
   - `settingsFontSizeLabel: '字号（12–20）'`、`settingsCursorBlinkLabel: '光标闪烁'`；
   - `settingsSaveButton: '保存'`、`settingsCloseButton: '关闭'`、`settingsSaving: '正在保存…'`；
   - `settingsReadWarning: '终端设置读取失败，已使用默认设置。'`。
2. **新组件 `apps/terminal/src/components/SettingsPanel.tsx`**（普通可聚焦表单控件，固定中文文案，纯受控，无网络/存储/日志/危险渲染）：
   - 锚点：按钮 `terminal-settings`（在 `App.tsx` 顶栏，位于“新建终端”之前或之后均可，但必须是普通 `button`）、面板 `terminal-settings-panel`、字段 `terminal-settings-default-profile`（`select`：自动 + 可用 profile 列表）、`terminal-settings-follow-project`（`checkbox`）、`terminal-settings-font-size`（`number`，`min=12`、`max=20`、`step=1`）、`terminal-settings-cursor-blink`（`checkbox`）；
   - 操作/反馈锚点：`terminal-settings-save`、`terminal-settings-close`、`terminal-settings-error`（`role="alert"`）；读取警告由 `App.tsx` 渲染固定锚点 `terminal-settings-read-warning`（`role="status"`，仅在 `settingsReadWarning` 为真时显示，位置在就绪页面顶部区域，不遮挡终端输入）。
   - 交互：
     - 打开时以当前已应用设置为草稿初值；
     - 保存中禁用保存/关闭按钮与全部字段，保存按钮文案变为 `settingsSaving`；
     - 提交调用 `props.onSave(draft)`，由 `App.tsx` 发起 `client.saveSettings(draft)`；
     - 仅当 Host 返回成功后才应用 Host 返回的规范设置（`setSettings(saved)`）、清错误并关闭面板；
     - 失败保持旧设置不变、面板不关闭、在 `terminal-settings-error` 显示固定错误（`TerminalClientFailure.message`，非客户端错误用 `TERMINAL_COPY.defaultOperationError`），不乐观生效；
     - `Escape` 仅在设置面板打开且未保存中时关闭面板（监听仅由当前挂载的面板处理；设置面板与新建面板互斥，打开其一时关闭另一个，避免双 Escape 监听）。
3. **`apps/terminal/src/App.tsx` 状态与流程**：
   - 状态：`settings`（初始 `TERMINAL_SETTINGS_DEFAULTS`）、`settingsReadWarning`（`false`）、`settingsOpen`（`false`）、`settingsSaving`（`false`）、`settingsError`（`null`）。
   - 启动就绪流程：`bootstrap()` → `status()`；`available === false` 时保持既有不可用屏幕（不显示设置 UI）。可用时读取 `projects()`、`sessions()`（既有失败处理不变）并读取 `client.settings()`：
     - 读取成功：`setSettings(result)`；
     - 读取失败：错误码为 `ERR_TERMINAL_DISABLED` 或 `ERR_TERMINAL_FORBIDDEN` 时沿用既有错误路径（进入停用/不可用屏幕）；其它失败（如 `ERR_TERMINAL_UNAVAILABLE`、网络/解码异常）不阻塞终端就绪，保持默认设置并 `setSettingsReadWarning(true)`。
   - 项目推荐：`matchedShellProject` 仅在 `settings.followActiveProject === true` 且 `shellProjectHint` 命中 Host `projects` 时成立；`recommendedProjectId = matchedShellProject ?? (projects[0]?.projectId ?? '')`；传给 `NewSessionPanel` 的 `recommendedFollowsShellProject = matchedShellProject !== null`。`hashchange` 监听与 `projectTouched` 逻辑保持 T7-1 行为；`followActiveProject` 为 `false` 时忽略提示（不授权、不改变已有会话）。
   - 默认配置推荐：`recommendedProfileId = settings.defaultProfileId !== null && profiles.some(p => p.profileId === settings.defaultProfileId) ? settings.defaultProfileId : (profiles[0]?.profileId ?? '')`；传给 `NewSessionPanel`。
   - 顶栏新增设置按钮 `data-testid="terminal-settings"`（`type="button"`，`creating` 时禁用）；打开设置面板时若新建面板打开则关闭它（`creating` 时按钮禁用故不冲突）；打开新建面板时关闭设置面板。
   - 渲染 `SettingsPanel` 于新建面板同级区域；`TerminalViewport` 的每个 `SessionTerminal` 传入 `fontSize={settings.fontSize}`、`cursorBlink={settings.cursorBlink}`；`settingsReadWarning` 为真时渲染 `terminal-settings-read-warning`。
   - 设置读取/保存不自动触发 `create`/`attach`/`close`/审批/会话生命周期变更。
4. **`NewSessionPanel.tsx`**：
   - props 增加 `recommendedProfileId: string`；新增 `profileTouched` 状态与 `projectTouched` 同口径：未手动改选时跟随 `recommendedProfileId`（若在 `profiles` 中），否则第一项；用户改选后置 `profileTouched = true` 不再被覆盖；关闭即卸载，下次打开重新按当时推荐计算。
   - 项目选择、提示文案、提交参数与既有校验/无障碍行为不变；`recommendedFollowsShellProject` 只影响 `terminal-new-project-hint` 文案（跟随/默认第一项）。
5. **xterm 应用（`xterm-controller.ts`、`TerminalViewport.tsx`）**：
   - `XtermControllerOptions` 增加可选 `fontSize?: number`、`cursorBlink?: boolean`；创建时默认仍为 `fontSize: 13`、`cursorBlink: false`，`scrollback: 500`、`allowProposedApi: false` 与全部既有配置不变；外部传入值做 12–20 整数/布尔防御性收敛（非法回退默认）。
   - `XtermController` 增加 `applySettings(settings: Readonly<{fontSize: number; cursorBlink: boolean}>): void`：更新 `terminal.options.fontSize` 与 `terminal.options.cursorBlink` 后调用 `fit()`；`disposed` 时无操作。
   - `SessionTerminalProps` 增加 `fontSize: number`、`cursorBlink: boolean`；创建控制器时传入；新增 `useEffect` 在两者变化时调用 `controller.applySettings(...)`，并同步容器只读属性 `data-terminal-font-size` / `data-terminal-cursor-blink` 反映已应用值（供真实 Chrome 可观察断言；不泄露令牌/路径/命令）。
   - 应用字号后 `fit()` 仍走既有 `normalizeTerminalSize` 与 `onResize` → `resize` 请求路径；不改变 scrollback、输入队列、缓冲与 PTY 限额；不重建会话/不重新 attach。
   - 新建会话挂载时直接使用当前已应用设置。

### 3.6 T6-5 安全扫描的等价修订（必须显式记录）

`tests/spikes/terminal/security/t6-5-log-storage-scan.test.mjs` 仅做以下等价更新，并保留全部既有断言：

1. 将 Host 文件专属规则改为：`hostSources()` 中除 `plugins/terminal/host/terminal-settings.ts` 之外的文件继续执行全部存储/`fs` 导入/写 API/读 API 禁令；该文件本身仍须通过全部日志禁令（`console`/stdout/stderr）与 `postMessage`/危险 API 等全局规则。
2. 对 `terminal-settings.ts` 增加结构断言：
   - 出现固定文件名 `terminal-preferences-v1.json` 与 `.tmp`；
   - 仅通过 `storeDir` + 固定文件名构造路径；不出现来自请求/环境变量的路径；
   - 不出现向设置文件写入项目/命令/输出/令牌/路径字段的键（以 `projectId`/`projectLabel`/`command`/`output`/`token`/`cwd`/`root`/`path` 等键名断言；允许的冻结字段 `defaultProfileId`、`followActiveProject` 不在禁令内）；
   - 不出现 `console`/stdout/stderr 及异常文本返回。
3. 终端页与 Shell 壳的 web 存储（`localStorage`/`sessionStorage`/`cookie`/`indexedDB`/`CacheStorage`/`window.name`）、日志、`fetch` 边界、`postMessage`/`parent`、危险渲染、远程 URL 断言全部保持不变；新增的 `SettingsPanel.tsx` 自动纳入既有扫描范围，不获得任何新豁免。
4. 在 `t7-2-settings-persistence-static.test.mjs` 中同步断言上述扫描规则已生效（防止后续静默放宽）。

### 3.7 非本切片内容

- 不实现停用二次 guard 复核/回滚/新错误码（T7-3）、外部修改提示 `terminal-external-hint` 与真实终端文件冲突集成（T7-4）。
- 不修改 T7-1 的 `packages/contracts/terminal-binding.ts`、Shell Dock/Dock 业务分支、`TerminalFrame` iframe src 形态、CSP/Origin 边界与 T6 既有 9 个动作行为。

## 4. 测试计划（先红后绿）

### 4.1 纯契约与存储单测（新）

`tests/spikes/terminal/contracts/terminal-settings.test.mjs`：

- 默认值与边界：`TERMINAL_SETTINGS_DEFAULTS` 冻结且深等于 `{defaultProfileId:null, followActiveProject:true, fontSize:13, cursorBlink:false}`；`TERMINAL_SETTINGS_LIMITS` 为 `{fontSizeMin:12, fontSizeMax:20}`；错误码文案精确为「终端设置无法保存，请稍后重试」，`terminalHttpStatus` 为 503。
- `decodeTerminalSettingsSaveRequest` / `decodeTerminalSettings`：
  - 合法：默认值、`defaultProfileId: 'cmd'`、`'windows-powershell-5.1'`、`fontSize: 12`/`20`、全部布尔组合；返回冻结对象、无多余键；
  - 非法：额外字段、缺字段、数组、`null`、原始值、带原型对象、getter 字段、非布尔、非整数（`13.5`）、越界（`11`/`21`）、数字字符串、`'powershell-7'`、空串/对象 profile；全部返回 `null`。
- 存储 `createTerminalSettingsStore`（真实临时目录 + 注入 io）：
  - 无 `storeDir`/非法 `storeDir` → 内存读写，不产生文件；初始默认值；
  - 保存后固定文件名 `terminal-preferences-v1.json` 存在，内容为 `version:1` + 四字段、字段顺序固定、字节 <= 512、无其它字段；返回值与写入一致；
  - 再次读取得到保存值；串行队列下并发多次保存按调用顺序落盘、最终值为最后一次，且无临时文件残留；
  - 缺失/损坏 JSON/超过 512 B/`version` 非 1/缺字段/多字段/非法值 → `read()` 返回默认值且不抛错、不写文件；
  - 写失败与 `rename` 失败（io 注入）→ `save()` 返回 `false`、不抛错、尽力清理 `.tmp`、已存在的旧文件内容不被破坏；
  - 存储模块/文件内容不含项目、路径、命令、输出、令牌类字段；不输出日志。

### 4.2 启动、wire、扩展与真实进程

- `tests/spikes/terminal/contracts/terminal-wire.test.mjs`：`decodeTerminalAction('settings', {})` 合法、`settings` 带字段非法；`'settings-save'` 四字段合法、非法/额外字段/越界返回 `ERR_TERMINAL_INVALID`。
- `tests/spikes/terminal/contracts/terminal-host-extension.test.mjs`：
  - `settings`/`settings-save` 成功响应为 `{status:'ok', settings}` 且仅是四字段；
  - Origin 不等、`Sec-Fetch-Site` 非 same-origin、无令牌/`isAuthorized=false`、中止 → `403 ERR_TERMINAL_FORBIDDEN`；
  - 解码非法 → `400 ERR_TERMINAL_INVALID`；`controller` 为空或已封存 → `503 ERR_TERMINAL_UNAVAILABLE`；
  - 注入保存失败 store → `503 ERR_TERMINAL_SETTINGS_SAVE_FAILED`；
  - `availability !== 'ready'` 时 `settings`/`settings-save` 仍 `200`（仍不创建会话/不授予执行能力）；
  - `await` 后授权被撤销（注入 store 在保存期间切换 `isAuthorized`）→ `403`。
- `tests/spikes/terminal/contracts/terminal-startup.test.mjs`：`storeDir` 注入到 store（真实目录或注入 io）；缺省/非法 `storeDir` 使用内存存储；不改变既有 `availability`/factory/guard 断言。
- `tests/spikes/terminal/ui/terminal-client.test.mjs`：`settings()`/`saveSettings()` 请求路径、方法、请求体精确四字段、`saveSettings` 回显解码、非法响应/错误码（含 `ERR_TERMINAL_SETTINGS_SAVE_FAILED`）映射；仍无存储/日志。
- `tests/native/terminal-host-extension-process.test.mjs` 追加真实进程用例（Windows）：
  - 真实 Host + `storeDir` 临时目录：默认 `settings` 返回默认值 → `settings-save` 四项 → 文件仅含 `version:1`+四字段且 <=512 → 关闭并重启 Host（同 `storeDir`）→ `settings` 读回保存值；
  - 非法请求 `400 ERR_TERMINAL_INVALID` 且文件不变；未授权请求 `403`；服务关闭后 `503 ERR_TERMINAL_UNAVAILABLE`；
  - 设置读写不创建/不附加任何终端会话（`sessions` 为空、guard 计数为 0）。

### 4.3 静态/UI 测试（新）

`tests/spikes/terminal/ui/t7-2-settings-persistence-static.test.mjs`：

- 契约与存储源码：默认值/错误码/固定文件名/512/`.tmp`/`storeDir`/无日志；
- 扩展与启动：`ACTIONS` 含两个新动作、`await` 后复核授权、`main.ts` 将 `resolve(args.storeDir)` 传入 `createTerminalHostStartup`；`terminal-startup.ts` 校验并注入 store；
- 客户端：`settings`、`saveSettings` 方法、严格响应解码、API 字面量仍只在终端命名空间、无存储/日志/桥；
- 页面：`SettingsPanel.tsx` 存在且包含全部冻结锚点与固定文案、无 `fetch`/存储/日志/`postMessage`/`innerHTML`/远程 URL；`App.tsx` 启动读取设置、读取警告锚点 `terminal-settings-read-warning`、`followActiveProject` 门控推荐项目、`recommendedProfileId` 计算、`SettingsPanel` 保存结果处理（仅成功后应用）；`NewSessionPanel.tsx` 的 `profileTouched`；`xterm-controller.ts` 默认 `fontSize: 13`/`cursorBlink: false`/`scrollback: 500`/`allowProposedApi: false` 与 `applySettings`；`TERMINAL_COPY` 固定文案精确；
- T6-5 扫描规则断言：`terminal-settings.ts` 是唯一放行 `node:fs` 的 Host 模块，其它模块禁令仍在。

### 4.4 已有测试的等价更新

| 测试文件 | 变化 | 等价更新要求 |
| --- | --- | --- |
| `tests/spikes/terminal/ui/t6-3-terminal-ui-static.test.mjs` | 新增设置组件/锚点/客户端方法；`xterm-controller.ts` 的 `fontSize`/`cursorBlink` 改为可配置默认值 | 增加新锚点与 `settings`/`saveSettings` 断言；保留 `scrollback: 500`、`allowProposedApi: false` 及其它全部禁令；默认 `fontSize`/`cursorBlink` 断言改为等价形式（默认值 13/false 且可在运行时 `applySettings` 覆盖），不得删除禁止项 |
| `tests/spikes/terminal/security/t6-5-log-storage-scan.test.mjs` | Host 设置模块需要唯一受控 `fs` 访问 | 按 §3.6 仅放行 `terminal-settings.ts` 固定文件读写并加结构断言；其它全部规则与扫描范围不变 |
| `tests/spikes/terminal/contracts/terminal-shell-guard.test.mjs`、`terminal-binding.test.mjs`、`terminal-frame.test.mjs`、`terminal-contract.test.mjs`、`tests/suites/156-ui-f04-02-bottom-panel.test.ts`、`tests/browser/165-ui-f06-03a-lifecycle.test.mjs`、`tests/spikes/terminal/security/t6-5-t13-render-browser.mjs` | 预期无改动 | 运行后若因新锚点/常量受影响，只允许等价更新并记录；不得放宽既有安全/授权/无存储断言 |
| `tests/spikes/terminal/ui/t7-1-project-binding-*.mjs/.test.mjs` 与夹具 | T7-1 默认“跟随当前项目”现在受 `followActiveProject` 控制；默认值为 `true`，既有行为应保持 | 预期无需修改；如因加载设置失败/额外请求导致断言变化，保持原有 P01–P05 结论不变并按等价更新记录（不删除任何断言） |
| `tests/suites/11-architecture.test.ts`（`CT-11e`） | 既有架构测试禁止任何插件文件导入 `node:fs`；T7-2 的固定设置存储位于 `plugins/terminal/host/terminal-settings.ts` | 按 §3.6 同一原则做唯一最小等价豁免：仅该文件允许 `node:fs/promises`（固定文件名/`storeDir`/无存储/无网络），并断言插件中仅它导入 `fs`；其它插件文件禁令不变 |

### 4.5 真实 Chrome 用例（新）

新增 `tests/spikes/terminal/ui/t7-2-settings-persistence-browser.mjs` 与最小夹具 `apps/shell/test-fixtures/t7-2-settings-persistence.{html,tsx}`（沿用 T7-1 夹具方式：真实 Host + `createTerminalHostStartup({terminalOrigin, storeDir, runConfirmation:()=>true, ...})` + 真实终端页与真实 `TerminalFrame`；审批为受控注入端口，不冒充原生人工弹窗；按需两个授权项目，使用真实临时目录与测试允许内存项目存储）：

- `S01-change-settings-applies-immediately`：创建并运行一个真实 PS5.1（或 CMD）会话并留下输出标记 → 打开设置面板，修改四项（默认配置切到另一项、关闭跟随、字号改为 `16`、开启光标闪烁）→ 保存成功后面板关闭；xterm 容器 `data-terminal-font-size=16`、`data-terminal-cursor-blink=true` 且渲染内联字号由 `13px` 变为 `16px`；新建面板默认配置为所选 profile、默认项目回退第一项（因关闭跟随）；现有会话仍在运行、输出标记可见、未新建/未重复 attach；允许因字号 `fit()` 产生 resize 请求。
- `S02-persist-after-reload-and-host-restart`：保存一组非默认设置 → 重载终端 iframe → 设置面板回显保存值且 xterm 仍应用该字号/闪烁；夹具用同 `storeDir` 重启真实 Host 后再重载 → 设置值仍在、无自动新建会话、无令牌/路径/命令泄露到存储或页面。
- `S03-save-failure-keeps-old-values`：在临时 `storeDir` 预置同名目录 `terminal-preferences-v1.json`（受控文件系统故障，使真实保存失败；不冒充只读目录）→ 打开设置面板修改值并保存 → Host 返回 `503 ERR_TERMINAL_SETTINGS_SAVE_FAILED`，`terminal-settings-error` 显示固定文案「终端设置无法保存，请稍后重试」；面板保持打开、旧设置（默认 13/false/跟随开）仍生效、无乐观应用；页面/存储/日志审计无令牌/项目根/命令泄露。
- 每个用例结束审计：请求只到 Shell 与终端两个回环 origin；终端 iframe URL 无 query、无 token；页面无未捕获异常；无 `localStorage`/`sessionStorage`/cookie 写入；不打印项目根/令牌/命令。证据写入 `t7-2-settings-persistence-verification/`（summary JSON + stdout）。

说明：设置读取失败提示 `terminal-settings-read-warning` 无法由真实 Chrome 稳定触发（存储读取失败按设计回退默认值并返回 200），其代码路径由静态断言与客户端失败映射测试覆盖，不把未触发的 UI 警告冒充为浏览器实测。

## 5. 文件改动清单

| 区域 | 文件 |
| --- | --- |
| 共享契约 | `packages/contracts/terminal.ts` |
| Host 存储/控制台/扩展/启动 | `plugins/terminal/host/terminal-settings.ts`（新）、`terminal-console.ts`、`terminal-wire.ts`、`terminal-extension.ts`、`apps/server/src/terminal-startup.ts`、`apps/server/src/main.ts` |
| 终端客户端/页面 | `apps/terminal/src/terminal-client.ts`、`apps/terminal/src/terminal-input.ts`、`apps/terminal/src/App.tsx`、`apps/terminal/src/xterm-controller.ts`、`apps/terminal/src/components/NewSessionPanel.tsx`、`apps/terminal/src/components/SettingsPanel.tsx`（新）、`apps/terminal/src/components/TerminalViewport.tsx`、`apps/terminal/src/styles.css`（仅最小面板样式） |
| 测试 | 新 `tests/spikes/terminal/contracts/terminal-settings.test.mjs`、`tests/spikes/terminal/ui/t7-2-settings-persistence-static.test.mjs`、`tests/spikes/terminal/ui/t7-2-settings-persistence-browser.mjs`、`apps/shell/test-fixtures/t7-2-settings-persistence.{html,tsx}`；更新 `terminal-wire.test.mjs`、`terminal-host-extension.test.mjs`、`terminal-startup.test.mjs`、`terminal-client.test.mjs`、`tests/native/terminal-host-extension-process.test.mjs`、`t6-3-terminal-ui-static.test.mjs`、`t6-5-log-storage-scan.test.mjs`（仅按 §3.6） |
| 证据/CI | `docs/evidence/terminal/t7-2-settings-persistence.md`、`docs/evidence/terminal/t7-2-settings-persistence-verification/`（新）、`docs/evidence/terminal/t7-05-project-binding-settings-plan.md` §9 状态行（切片完成后更新）、`.github/workflows/terminal-04-ui.yml` 追加 T7-2 纯/存储、真实进程与真实 Chrome 步骤（放在既有步骤之后，不改旧步骤） |

## 6. 验证顺序与门禁

1. 先提交本计划到 git（先于任何 T7-2 代码）。
2. 先写新增/等价更新的测试并在未改生产代码的固定基线上运行，保存红测 TAP（`t7-2-settings-persistence-verification/red-first.tap`）；导入新模块失败的用例照常保留为首败记录。
3. 最小实现后在固定提交上运行：
   - T7-2 纯契约/存储单测、更新后的 wire/extension/startup/client 测试、T7-2 静态测试；
   - 真实进程用例（Windows 环境，含真实 Host + `storeDir` 持久化与重启）；
   - 真实 Chrome T7-2 全套（S01–S03），以及 T7-1（P01–P05）与 T6-1（4 项）、T6-3（11 项）、T6-4（8 项）、T6-5（5 项）真实 Chrome 回归；
   - 终端纯测试集、T6-5 扫描测试、`npm run test:dev-launcher`、165 Shell 生命周期（如环境允许按既有环境变量方法运行，不放宽断言）；
   - `npm run typecheck`、`npm run typecheck:apps`、`npm --prefix apps/terminal run typecheck`、`npm run build:shell`、`npm run build:terminal`、`git diff --check`；
   - `npm run test:p0`（T6/T7-1 基线 3561 项）；
   - 推送固定提交并等待 `TERMINAL-T6 04 UI security surface` CI 成功，记录运行号与结论。
4. 如出现首败：保留首败日志，最小修复后重跑，不删除首败记录，不把未运行证据写成通过。
5. 证据文档 `t7-2-settings-persistence.md` 如实记录：固定 SHA、首败（如有）、等价更新的测试断言、真实进程/浏览器结果、存储损坏回退与保存失败的真实边界、未合并 `main`/未发布/DSH 关闭/终端默认关闭；完成后更新总计划 §9 的 T7-2 状态行。

## 7. 非目标与边界

- 不合并 `main`、不发布、不打 tag、不改版本、DSH 保持关闭、终端默认关闭（插件偏好默认关闭且 Host 需 `--terminal`）。
- 不新增依赖、不引入 CDN/远程资源、不放宽 CSP/`script-src`/`connect-src`/`frame-ancestors`；不新增 `postMessage` 桥、跨源存储、父页面写桥；设置端点不新增未鉴权路由。
- 设置只是非敏感 UI 偏好，不是执行授权，不改变 Host `create` 校验、本机审批、项目授权与会话生命周期；保存设置不自动创建/附加/关闭会话、不重放输入或审批。
- 不保存项目 ID/路径/命令/按键/输出/会话/令牌/审批状态；设置文件固定 `terminal-preferences-v1.json`，不接受请求或环境变量传入路径；`storeDir` 缺失或非法时只在内存中保存。
- 不改变原生审批对话框文案与 T5 门禁 4 证据；不改 `terminal-binding.ts` 与 T7-1 iframe hash 形态；不实现 T7-3/T7-4 内容。
- 不实现跨 Host 重启会话恢复、不宣称屏幕逐字节还原；方案 A 的 R1–R5 残余风险边界不变。

## 8. 退出条件

- 本计划先于任何 T7-2 代码提交并推送；红测 TAP、固定提交验证结果与证据目录完整。
- §4 全部新测试与等价更新通过；T7-2 真实 Chrome S01–S03 全绿；T6 全套回归、T7-1 回归、165、P0、typecheck/build、`git diff --check` 通过；CI 成功。
- `t7-2-settings-persistence.md` 与 `t7-2-settings-persistence-verification/` 完成；工作区干净、`main` 未动、未发布、DSH 关闭、终端默认仍关闭。

## 9. 实施对照（T7-2 已完成，计划 → 实际）

> 本节为事后对照，不改写上文计划原文；详细结果、固定 SHA、证据与限制见 `t7-2-settings-persistence.md`。

| 计划要点 | 实际落点 | 结果 |
| --- | --- | --- |
| 契约、默认值、范围、错误码 | `packages/contracts/terminal.ts`：`TerminalSettings`、`TERMINAL_SETTINGS_LIMITS/DEFAULTS/FILE_MAX_BYTES`、`decodeTerminalSettings`、`decodeTerminalSettingsSaveRequest`、`ERR_TERMINAL_SETTINGS_SAVE_FAILED`（503，固定文案） | 已实现；`terminal-settings.test.mjs` 与 `T62-W04/T72-W01` 覆盖 |
| Host 固定文件存储 | 新 `plugins/terminal/host/terminal-settings.ts`：`terminal-preferences-v1.json`、512 B、`.tmp` 替换、串行写、损坏回退默认、无 `storeDir`/非法时内存存储 | 已实现；`T72-SET-01..07` 覆盖读写、损坏、并发、失败保留旧文件与临时文件清理 |
| 启动注入与端点 | `terminal-startup.ts` 注入 store、`main.ts` 传 `resolve(args.storeDir)`；`terminal-console.ts` 增 `settings/saveSettings`；`terminal-wire.ts`/`terminal-extension.ts` 增两动作并 `await` 后复核授权 | 已实现；`T72-S01`、`T72-H01`、`T62-H01..H04`、`T62-S01..S03` 通过 |
| 真实 Host 进程持久化 | `tests/native/terminal-host-extension-process.test.mjs` T72-P01：写固定文件、非法 400、无令牌 403、重启同 `storeDir` 读回、无会话 | 2/2 通过（含既有 T62-P01） |
| 客户端与设置面板 | `terminal-client.ts` 增严格解码的 `settings()/saveSettings()`；新 `SettingsPanel.tsx`；`App.tsx` 启动读取/警告/保存后应用/项目与配置推荐；`NewSessionPanel.tsx` 增 `recommendedProfileId` 与 `profileTouched`；`xterm-controller.ts` 增可配置字号/闪烁与 `applySettings`；`TerminalViewport.tsx` 同步属性与 `fit()` | 已实现；`T63-C01..C06`、`T72-C01`、`T63-S01..S04`、`T72-S01..S03` 通过；T7-2 真实 Chrome S01–S04 通过 |
| T6-5 扫描等价修订 | 仅放行 `terminal-settings.ts` 的固定文件读写 + 结构断言；其它全部规则保持 | `t6-5-log-storage-scan.test.mjs` 6/6 通过；`T65-SCAN-01..06` 全绿 |
| 计划外等价修订 | `tests/suites/11-architecture.test.ts` CT-11e 增加与 T6-5 同口径的唯一设置模块 fs 豁免与“仅该文件导入 fs”断言（提交 `68c5a4c9`） | 架构测试 6/6 通过；首次失败保留于 `p0-first-failure-ct11e.txt`；全量 P0 恢复 3558 过/0 失败/2 跳过/1 待办 |
| 真实 Chrome 回归 | T6-1 4/4、T6-3 11/11、T6-4 8/8、T6-5 5/5、T7-1 5/5；165 16/16 | 全部通过；T7-2 真实 Chrome 首次运行即通过，无浏览器首败 |

**后续接手提示**：T7-3 启停复核与回滚不得复用 `settings` 端点绕过 Host 准入；设置仍只影响新建面板默认与显示偏好，不授权、不改变已有会话。T7-4 外部修改提示为纯文案与集成验证，不应改变本切片四字段契约与固定设置文件格式。
