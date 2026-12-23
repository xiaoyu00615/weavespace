# T7-1 项目绑定提示通道实施计划

日期：2026-12-23
分支：`wip/terminal-t5-03-closure-20261219`
基线提交：`7a5c369ec58860272cb930ed19e00fad016f6f58`（T7 总计划已提交，工作区干净）
依据：`docs/evidence/terminal/t7-05-project-binding-settings-plan.md` §1/§3.1/§4/§6、`t6-04-ui-design.md` FR-03、`t6-0-implementation-pre.md` §5/§6、`t6-4-lifecycle-recovery.md`
状态：**T7-1 仅做“Shell 当前项目 → 终端新建面板默认项目”的非凭据提示通道。先提交本计划到 git，再写红测、实现、验证；不改 `main`、不发布、DSH 关闭、终端默认关闭。**

## 1. 目标

在保持方案 A（独立 loopback origin、无 postMessage 桥、Shell 侧零令牌、无危险渲染）前提下：

1. Shell 把当前活动项目的不透明 ID 作为“非凭据提示”经通用底部面板输入契约交给终端壳，并放进终端 iframe 的 URL 片段（`#project=<ID>`）；不带 query/token/capability/路径。
2. 终端页把该片段只当作“不可信提示”：解析、与 Host `projects` 列表比对后才用于新建面板默认选中；伪造/过期/无权限/非法提示一律忽略并回退第一项；授权仍由 Host `create` 与每会话本机审批负责。
3. 新建面板默认跟随当前项目（可用时），用户仍可改为任意可用项目；已有会话不因项目切换改变项目、cwd 或生命周期。
4. 切换项目只更新提示：真实 Chrome 验证不重新加载终端文档、不重复 attach、不自动新建/重放，也不影响运行中会话。
5. 本切片**不实现**设置持久化、`followActiveProject` 开关、默认 profile、字号/光标闪烁、启停复核、外部修改提示（留给 T7-2..T7-4）；T7-1 的“默认跟随”是固定行为，T7-2 再把开关接在 `settings.followActiveProject` 上。

## 2. 现状与缺口（基线 `7a5c369e`）

- `packages/contracts/types.ts` 的 `BottomPanelInput` 只有 `visiblePaneCount`；`renderBottomPanelSafely` 只从输入拷贝 `visiblePaneCount` 并冻结。
- `BottomDock.tsx` 用 `useWorkspace()` 已能读到 `state.activeProjectId`，但 `BottomPanelContent` 只收 `panel` 与 `visiblePaneCount`；`plugins/dock-status` 等现有面板不使用项目信息。
- `plugins/terminal/client.tsx` 的 `render: () => <TerminalFrame />`；`TerminalFrame` 只输出 `src = origin + '/'`。
- `apps/terminal/src/components/NewSessionPanel.tsx` 内部把 `projects[0]` 作为默认项目；`App.tsx` 不读取 `location.hash`，也不监听 `hashchange`。
- 现有测试明确断言：
  - `terminal-frame.test.mjs` 要求 `src={origin + '/'}`、无 query/token/capability；
  - `terminal-contract.test.mjs` T02A-V02 断言 `render:\s*\(\)\s*=>\s*<TerminalFrame\s*\/>`；
  - `tests/suites/156-ui-f04-02-bottom-panel.test.ts` 断言仅 `visiblePaneCount` 被透传；
  - `t6-5` 浏览器 S05 断言终端 URL 无 query/hash（其夹具无活动项目提示，T7-1 必须保持该夹具 URL 无 hash）。

## 3. 冻结实现决策

### 3.1 共享纯契约 `packages/contracts/terminal-binding.ts`（新）

无 DOM、无网络、无存储、无日志；供 Shell 侧与终端页共用，避免两端解析规则漂移：

- `TERMINAL_PROJECT_HINT_MAX = 128`（与 `opaqueId` 传输上限一致）。
- `normalizeTerminalProjectHint(raw: unknown): string | null`
  - 仅接受字符串；长度 1–128；`trim()` 后与原值相等；不含控制字符（`\u0000-\u001f`、`\u007f`）及 `/`、`\`、`:`；不变量/不改写/不规范化；否则 `null`。
- `terminalProjectHash(hint: unknown): string`
  - 合法：`'#project=' + encodeURIComponent(normalized)`；非法：`''`。
- `parseTerminalProjectHash(hash: unknown): string | null`
  - 仅接受字符串且**规范形式**恰好等于 `terminalProjectHash(result)`：先要求以 `#project=` 开头，解码（`decodeURIComponent` 失败返回 `null`），`normalizeTerminalProjectHint` 成功且重新编码后与原字符串完全一致；否则 `null`。
  - 因此 `#project=x&y=1`、`#project=a%2Fb`、`#project= a`、`#project=`、`#other=1`、含原始 `#`/`?`/`&`/空白/路径分隔符等全部拒绝。
- 该模块加入 `t6-5-log-storage-scan.test.mjs` 的审计范围（纯模块；无日志/存储/fetch）。

### 3.2 底部面板输入最小扩展（通用契约）

- `packages/contracts/types.ts`：`BottomPanelInput` 增加可选只读字段 `activeProjectId?: string | null`；注释说明为非敏感不透明默认项目提示，不是权限或路径。
- `apps/shell/src/capabilities/bottom-panels.ts`：
  - `renderBottomPanelSafely(panel, input)` 构造冻结模型：
    - 始终含 `visiblePaneCount`（沿用原类型/值）；
    - 仅当 `normalizeTerminalProjectHint(input.activeProjectId)` 非空时附加 `activeProjectId`；
    - 其它任何字段（`path`/`content`/`sessionId`/`host`/`private` 等）一律丢弃。
  - `input.activeProjectId` 为 `null`/`undefined`/非法值时不添加该键，旧调用收到的对象仍精确为 `{visiblePaneCount}`。
- `apps/shell/src/components/dock/BottomDock.tsx`：
  - 渲染 `BottomPanelContent` 时传 `activeProjectId={state.activeProjectId ?? null}`（不改折叠/标签/高度逻辑，不加终端专用分支）。
- `apps/shell/src/components/dock/BottomPanelContent.tsx`：
  - 组件签名增加可选 `activeProjectId?: string | null`；构造模型时把 `visiblePaneCount` 与 `activeProjectId` 一并交给 `PanelBody`→`renderBottomPanelSafely`（过滤/校验只在该白名单函数内做，避免多处规则分叉）。
- 现有 `plugins/dock-status` 等其它 provider 不读取新字段，行为不变。

### 3.3 Shell 终端壳与 iframe 片段

- `plugins/terminal/client.tsx`：
  - `render: (input) => <TerminalFrame activeProjectId={input.activeProjectId} />`；
  - 仍不 `fetch`、不 import Node/PTY、不读写存储、无 `postMessage`。
- `plugins/terminal/ui/terminal-frame.tsx`：
  - props 增加可选 `activeProjectId?: string | null`；
  - 先做原 origin 校验；再在壳侧用 `normalizeTerminalProjectHint` 做防御性校验（不信任上游类型，非法即视为无提示）；
  - `iframe src` 只可能为：
    - 无合法提示：`origin + '/'`（与 T6 完全一致，T6-5 夹具保持无 hash）；
    - 合法提示：`origin + '/' + terminalProjectHash(hint)`，即 `origin + '/#project=' + encodeURIComponent(id)`。
  - 仍无 query、无 token/capability、无路径；不设置 `allow`/`sandbox`；`title="终端"` 不变；不使用 `postMessage`/`window.parent`。
  - 保留同一 `<iframe>` 元素，仅 `src` 属性随提示变化；由浏览器做同文档片段导航（T7-1 用真实 Chrome 验证）。

### 3.4 终端页解析、默认项目与新建面板

- `apps/terminal/src/App.tsx`：
  - 初始状态 `shellProjectHint = typeof window !== 'undefined' ? parseTerminalProjectHash(window.location.hash) : null`（可在 ref/state 初始化中读取，纯解析，无副作用）。
  - `useEffect` 注册 `window.addEventListener('hashchange', ...)`：每次用 `parseTerminalProjectHash(window.location.hash)` 更新 `shellProjectHint`，卸载时移除；不发起网络请求、不写存储、不自动新建/附加。
  - 推导 `recommendedProjectId`：
    - `shellProjectHint` 非空且存在于 `projects`（按 `projectId` 精确匹配，只使用 Host 返回的列表）→ 该 ID；
    - 否则 `projects[0]?.projectId ?? ''`。
  - 仅用于新建面板默认值；`handleCreate` 仍只提交用户在面板中确认的 `projectId`，不改任何 Host 请求/契约。
  - 现有运行中会话的数据/逻辑不改；`hashchange` 不触发 attach/close/reload；不新增自动创建路径。
- `apps/terminal/src/terminal-input.ts`：
  - 新增固定文案 `projectFollowHint: '默认跟随当前项目，可更改'`；保留既有 `projectDefaultHint: '默认选中第一项，可更改'`。
- `apps/terminal/src/components/NewSessionPanel.tsx`：
  - props 增加 `recommendedProjectId: string`（由 App 计算）；新增内部状态 `projectTouched`（初始 `false`）。
  - 初值优先 `recommendedProjectId`（若在 `projects` 中），否则第一项；当 `recommendedProjectId` 变化且 `!projectTouched` 时更新选择；用户手动改项目下拉后置 `projectTouched = true`，之后不再被提示覆盖。
  - 打开面板为全新挂载（关闭即卸载），每次打开重新按当时推荐的默认项。
  - 提示文案：`selectedProject === shellProjectHint 且该值来自 Host 可用项目` 时显示 `projectFollowHint`，否则显示 `projectDefaultHint`；为可测试增加 `data-testid="terminal-new-project-hint"`（无路径/项目根）。
  - 项目列表为空/配置为空仍不可提交，既有错误与无障碍行为不变。
- 关键语义：提示只在“可用项目列表内”才影响默认选中；不授权、不绕过 Host 项目校验、不改变已有会话 cwd、不持久化、不写 localStorage/sessionStorage、不发消息。

### 3.5 不是本切片的内容

- 不实现设置读写/`followActiveProject` 开关（T7-2）；不实现设置面板。
- 不实现停用后复核（T7-3）、外部修改提示（T7-4）。
- 不修改 Host 端点/错误码/限额/审批/关闭策略；不修改原生启动器/PTY。

## 4. 测试计划（先红后绿）

### 4.1 纯契约测试（新）

`tests/spikes/terminal/contracts/terminal-binding.test.mjs`：

- `normalizeTerminalProjectHint`：合法 ASCII/UUID/中文?（opaqueId 允许非控制非分隔符；用安全 Unicode 码点验证保持原值）、长度 1/128 通过；空串、空白包边、129 字符、非字符串（数字/null/对象/数组）、控制字符、`/`、`\`、`:` 全部 `null`。
- `terminalProjectHash` / `parseTerminalProjectHash`：roundtrip；无提示 `''`；非规范输入（query 形式、额外参数、原始 `&`/`?`/`#`、大小写前缀、编码不一致、损坏 `%`、空 ID、空白包边、路径穿越 `%2F..%2F`）返回 `null`；解析结果永不包含路径分隔符或 tokens。

### 4.2 已有测试的等价更新

- `tests/suites/156-ui-f04-02-bottom-panel.test.ts` F04D-04 扩展：
  - 传入合法 `activeProjectId` → 渲染模型冻结、键为 `['visiblePaneCount','activeProjectId']`、值透传；
  - `null`/`undefined`/非法值（`../x`、`a/b`、`a b`、超长）→ 键仍只有 `['visiblePaneCount']`；
  - 其它 offered 字段（`path`/`content`/`sessionId`/`host`）仍全部丢弃；抛错仍返回 `{ok:false}` 且不泄露异常。
- `tests/spikes/terminal/contracts/terminal-frame.test.mjs`：
  - 静态断言更新为：`TerminalFrame` 接受可选 `activeProjectId`，通过共享纯函数构造 `src`；无提示分支仍精确 `origin + '/'`；源码无 query/token/capability/`allow`/`sandbox`/`postMessage`/`localStorage`。
- `tests/spikes/terminal/contracts/terminal-contract.test.mjs` T02A-V02：
  - 把 `render: () => <TerminalFrame />` 的签名断言更新为只传递 `input.activeProjectId`（仍断言 client 无 fetch/Node/PTY/WebSocket/localStorage/postMessage）。
- `tests/spikes/terminal/ui/t6-3-terminal-ui-static.test.mjs`：
  - 新锚点/文案纳入既有断言范围；仍保留全部禁止项（postMessage/message 监听/window.parent/存储/innerHTML/远程 URL）与锚点/客户端方法检查；不删除任何旧断言。
- `tests/spikes/terminal/security/t6-5-log-storage-scan.test.mjs`：
  - 把 `packages/contracts/terminal-binding.ts` 加入审计源列表（纯函数，无日志/存储/网络）；其余扫描规则不变。
- `tests/browser/165-ui-f06-03a-lifecycle.test.mjs` 与夹具：终端仍未启用/兜底路径无 `activeProjectId` 时 `src` 仍为 `origin + '/'`，预期无需修改；如运行受影响按等价断言更新并记录。

### 4.3 静态/UI 测试（新）

`tests/spikes/terminal/ui/t7-1-project-binding-static.test.mjs`：

- Shell 链：`BottomDock.tsx` 向 `BottomPanelContent` 传 `state.activeProjectId`；`BottomPanelContent` 接受并向下传；`bottom-panels.ts` 调用 `normalizeTerminalProjectHint` 白名单；`plugins/terminal/client.tsx` 传 `input.activeProjectId`；`terminal-frame.tsx` 使用 `terminalProjectHash` 且无 query/token/capability/桥。
- 终端页：`App.tsx` 读取并监听 `hashchange`、`parseTerminalProjectHash` 校验、推荐项目仅在 Host `projects` 命中时使用、无自动 `create`（bootstrap 段不出现 `create`）、无存储/日志/消息监听；`NewSessionPanel.tsx` 有 `projectTouched` 逻辑、`terminal-new-project-hint` 锚点、两种固定提示文案；不显示路径/项目根。
- `TERMINAL_COPY.projectFollowHint` 文案精确冻结。

### 4.4 真实 Chrome 用例（新）

新增 `tests/spikes/terminal/ui/t7-1-project-binding-browser.mjs` 与夹具 `apps/shell/test-fixtures/t7-1-project-binding.{html,tsx}`：

- 夹具诚实性：
  - 真实 Host（`createShellServer` + `createTerminalHostStartup`，沿用 T6-4 的受控审批注入端口与真实 Windows PowerShell 5.1/CMD，不冒充原生人工弹窗）；
  - 两个已授权项目（`project-a` 项目甲、`project-b` 项目乙，使用 T6-4 同类的测试允许内存存储与真实临时目录）；
  - 真实生产 `BottomPanelContent` + 真实 `createTerminalClientModule()` 的 `workspace.bottom-panel` 贡献（经真实 `renderBottomPanelSafely`）+ 真实 `TerminalFrame` + 真实终端页；夹具按钮只切换传入的 `activeProjectId`（模拟 Shell 当前项目变化）并记录状态；
  - 静态测试已验证 `BottomDock → BottomPanelContent` 的生产接线；不在夹具中重写 Dock 业务逻辑。
- 用例（名称冻结）：
  - `P01-default-follows-shell-project`：当前项目 = 项目乙（不是列表第一项）→ iframe `src` 为 `terminalOrigin + '/#project=project-b'`；打开新建面板时 `terminal-project-select` 选中项目乙、提示为「默认跟随当前项目，可更改」；iframe 无 query/token/路径；无自动创建会话。
  - `P02-switch-project-without-reload`：先在终端页写入 `window.__t71DocMarker = <随机标记>` 并确认无会话自动创建；切换 Shell 当前项目为项目甲 → iframe hash 更新为项目甲；文档未重载（标记仍在、未出现新的终端文档加载/重新 bootstrap 计数），无自动新建/无新 attach 请求；打开新建面板默认选中项目甲且提示正确；切回项目乙后默认跟随乙。
  - `P03-invalid-or-unauthorized-hint-ignored`：
    1. 传入非法提示（含 `/` 的字符串）→ 经白名单后 iframe `src` 不得带 hash（精确 `origin + '/'`）；
    2. 传入语法合法但不在 Host 可用列表的 ID（例如 `missing-project-t71`）→ iframe 带该 hash，但终端页忽略并默认第一项（项目甲），提示回到「默认选中第一项，可更改」；
    3. 直接以终端页令牌向 Host `create` 提交未授权项目 ID 仍被拒绝且不启动会话（提示从不参与授权）。
  - `P04-existing-session-keeps-project-binding`：在项目乙创建并运行 PS5.1 会话（输出标记可见）；把 Shell 当前项目切到项目甲 → 会话标签/`sessions` 返回仍为项目乙、`guard.running` 仍为 1、输入输出与标记正常、无自动关闭/新建；新建面板默认则跟随甲。
- 每个用例结束后收集审计：请求 origin 仅 Shell/终端两个回环 origin；终端 iframe URL 无 query；Shell DOM/存储无终端令牌；页面无未捕获异常；不打印项目根/令牌/命令。证据写入 `t7-1-project-binding-verification/`（summary JSON + stdout）。

## 5. 文件改动清单

| 区域 | 文件 |
| --- | --- |
| 共享纯契约 | `packages/contracts/types.ts`、`packages/contracts/terminal-binding.ts`（新） |
| Shell Dock/插件 | `apps/shell/src/capabilities/bottom-panels.ts`、`apps/shell/src/components/dock/BottomDock.tsx`、`apps/shell/src/components/dock/BottomPanelContent.tsx`、`plugins/terminal/client.tsx`、`plugins/terminal/ui/terminal-frame.tsx` |
| 终端页 | `apps/terminal/src/App.tsx`、`apps/terminal/src/terminal-input.ts`、`apps/terminal/src/components/NewSessionPanel.tsx`（必要时 `styles.css` 仅最小样式，不改布局冻结属性） |
| 测试 | 新增 `tests/spikes/terminal/contracts/terminal-binding.test.mjs`、`tests/spikes/terminal/ui/t7-1-project-binding-static.test.mjs`、`tests/spikes/terminal/ui/t7-1-project-binding-browser.mjs`、`apps/shell/test-fixtures/t7-1-project-binding.{html,tsx}`；更新 `tests/suites/156-ui-f04-02-bottom-panel.test.ts`、`tests/spikes/terminal/contracts/terminal-frame.test.mjs`、`tests/spikes/terminal/contracts/terminal-contract.test.mjs`、`tests/spikes/terminal/ui/t6-3-terminal-ui-static.test.mjs`、`tests/spikes/terminal/security/t6-5-log-storage-scan.test.mjs` |
| 证据/CI | `docs/evidence/terminal/t7-1-project-binding.md`、`docs/evidence/terminal/t7-1-project-binding-verification/`（新）、`.github/workflows/terminal-04-ui.yml` 追加 T7-1 纯/静态与真实 Chrome 步骤（放在既有步骤之后，不改旧步骤） |

## 6. 验证顺序与门禁

1. 提交本计划（先于代码）。
2. 先写新增/更新测试并在未改生产代码上运行，保存红测 TAP（`red-first.tap`）；若因测试导入新模块不存在导致失败，照常保留为红测记录，再按最小实现转绿。
3. 实现后在固定提交上运行：
   - T7-1 纯/静态测试 + 更新后的 156/terminal-frame/terminal-contract/t6-3-static/t6-5-scan；
   - 真实 Chrome 的 T7-1 全套；T6-1（4 项）、T6-3（11 项）、T6-4（8 项）、T6-5（5 项）真实 Chrome 回归；
   - 终端纯测试集、`npm run test:dev-launcher`、165 Shell 生命周期（如环境允许按既有环境变量方法运行，不放宽断言）；
   - `npm run typecheck`、`npm run typecheck:apps`、`npm --prefix apps/terminal run typecheck`、`npm run build:shell`、`npm run build:terminal`、`git diff --check`；
   - `npm run test:p0`（T6 基线 3561 项）；
   - 推送固定提交并等待 `TERMINAL-T6 04 UI security surface` CI 成功，记录运行号/步骤结论到证据文档。
4. 证据文档如实记录：固定 SHA、首败（如有）、等价更新的测试断言、hash 片段不重载的实测结果、限制（审批为注入端口、项目存储为测试允许内存存储）、未合并 `main`/未发布/DSH 关闭/终端默认关闭。

## 7. 非目标与边界

- 不改变方案 A 安全边界：无 `postMessage` 桥、无 Shell 令牌、无 query/token/路径入 URL；片段只含不透明项目 ID，且仅作为默认选中提示，不能授权。
- 不修改 Host API/错误码/审批/会话生命周期；已有会话不随项目切换改变 cwd/项目绑定；切换项目不自动新建/关闭/重放。
- 不实现设置持久化/设置面板/follow 开关（T7-2）、停用复核（T7-3）、外部修改提示（T7-4）。
- 不新增依赖、不放宽 CSP、不改 Core Dock 折叠/拖拽/标签业务逻辑、不复制配置系统。
- 若真实 Chrome 实测 `iframe src` 仅 hash 变化会重载文档：保留首败，不按“切换项目重载终端页”放行，暂停并提交计划变更（如降级为仅下次加载生效）后再继续。
- 不宣称敌对父页面隔离；R1–R5 残余风险边界不变。

## 8. 退出条件

- 本计划先于代码提交并推送；红测/首败与固定提交结果均有原始日志。
- §4 全部新测试与等价更新通过；T7-1 真实 Chrome P01–P04 全绿；T6 全套回归与全量 P0、typecheck/build、CI 通过。
- `t7-1-project-binding.md` 与证据目录完成；工作区干净、`main` 未动、未发布、DSH 关闭、终端默认仍关闭。

## 9. 实施对照（T7-1 已完成，计划 → 实际）

> 本节为事后对照，不改写上文计划原文；详细实现、证据与首败见 `t7-1-project-binding.md`。

| 计划要点 | 实际落点 | 结果 |
| --- | --- | --- |
| 共享纯解析契约 | `packages/contracts/terminal-binding.ts`：`TERMINAL_PROJECT_HINT_MAX=128`、`normalizeTerminalProjectHint`、`terminalProjectHash`、`parseTerminalProjectHash` | 已实现；`terminal-binding.test.mjs` 覆盖往返、非法字符、非规范编码/额外参数拒绝 |
| `BottomPanelInput.activeProjectId` 与白名单 | `packages/contracts/types.ts`、`apps/shell/src/capabilities/bottom-panels.ts`：`renderBottomPanelSafely` 只放行合法 `activeProjectId`（非法不带该键），对象冻结、其余字段丢弃 | 已实现；`156-ui-f04-02-bottom-panel.test.ts` 等价扩展，旧字段丢弃断言保留 |
| Dock → 面板内容 → 终端壳 | `BottomDock.tsx`、`BottomPanelContent.tsx`、`plugins/terminal/client.tsx`、`plugins/terminal/ui/terminal-frame.tsx`：`src = origin + '/' + terminalProjectHash(normalize(activeProjectId))` | 已实现；无 query/token/capability/allow/sandbox/postMessage |
| 终端页只当不可信提示 | `apps/terminal/src/App.tsx`：`parseTerminalProjectHash(location.hash)` + `hashchange` 监听；仅当提示在 Host `projects` 中命中时作为 `recommendedProjectId`，否则第一项；`NewSessionPanel.tsx` 的 `projectTouched` 防覆盖；提示文案「默认跟随当前项目，可更改」/「默认选中第一项，可更改」，锚点 `terminal-new-project-hint` | 已实现；未自动 `create`、未写存储、无消息桥；已有会话项目绑定不变 |
| 测试与等价更新 | 新 `terminal-binding.test.mjs`、`t7-1-project-binding-static.test.mjs`、真实 Chrome `t7-1-project-binding-browser.mjs`（P01–P05）；等价更新 `terminal-frame.test.mjs`、`terminal-contract.test.mjs`、`t6-3-terminal-ui-static.test.mjs`、`t6-5-log-storage-scan.test.mjs`、`156-ui-f04-02-bottom-panel.test.ts` | 纯/白名单 **12/12**、终端纯回归 **292/292**、真实 Chrome **5/5**、T6 全套真实 Chrome 回归与 165 **16/16**、P0 **3561** 全通 |
| 真实 Chrome 导航风险 | 合法项目 hash→hash 验证**不重载**（P02：文档标记保留、上下文不变、iframe 元素同引用、无新增 token/sessions 请求）；非法/无提示（hash→无 hash）会导航文档，P03 测试重绑上下文后通过；Host 会话仍存活 | 首败保留（`t7-1-browser-first-failure-summary.json`/`-stdout.txt`）；未把“切换项目重载终端”当通过；边界写入结果文档 §4.2 |
| 额外补充 | 计划列 P01–P04，实际增加 `P05-no-token-leak-or-hidden-io`（存储为空、iframe 地址无 query、无令牌/根路径/标记泄漏、仅两个回环 origin） | 未放宽任何既有断言 |
| CI | `.github/workflows/terminal-04-ui.yml` 新增 T7-1 纯/静态与真实 Chrome 步骤；纯计划提交 `85500730` 触发 #14 失败（无权限取日志，保留事实），实现/证据提交 #15 成功（run 51372845803） | 记录在结果文档 §4.5 与 §6 |

**后续接手提示**：T7-2 要实现“是否跟随当前项目”设置后，`App.tsx` 的 `recommendedProjectId` 需要按 `followActiveProject` 决定是否采用提示；`NewSessionPanel` 还要接 `defaultProfileId`（字号/闪烁在控制器应用）。不要破坏 `projectTouched`、提示非法回退、提示不授权等既有行为与测试。
