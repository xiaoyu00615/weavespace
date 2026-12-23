# T7-1 项目绑定提示通道证据文档

日期：2026-12-23
分支：`wip/terminal-t5-03-closure-20261219`
基线提交：`7a5c369ec58860272cb930ed19e00fad016f6f58`（T7 总计划）
计划提交：`85500730`（`docs/evidence/terminal/t7-1-project-binding-plan.md`，先于代码）
固定实现提交：`aeaff9c893124f5d0455116efbc453ba8562e967`
状态：**T7-1 实现、红测、固定提交回归与真实 Chrome 验证完成；未合并 `main`、未发布、DSH 关闭、终端默认仍关闭。**

## 1. 结论摘要

T7-1 按要求先提交计划，再写红测并保留首败，然后实现“Shell 当前活动项目 → 非凭据提示 → 终端新建面板默认项目”的最小通道：

- Shell 通过通用底部面板输入的可选非敏感字段 `activeProjectId` 传递当前项目不透明 ID；白名单仍只放行 `visiblePaneCount` 与合法项目提示，其它字段全部丢弃。
- 终端 iframe 地址只可能是 `origin + '/'` 或 `origin + '/#project=<编码后的不透明ID>'`；无 query、令牌、capability、路径、`allow`/`sandbox`、`postMessage`。
- 终端页把片段当作不可信提示：严格规范解析、与 Host `projects` 列表比对后才用于新建面板默认选中；非法/未知/未授权提示回退第一项；Host `create` 仍按项目授权独立拒绝未授权项目（实测 403 `ERR_TERMINAL_PROJECT_UNAVAILABLE`）。
- 合法项目之间切换只更新 hash 提示：真实 Chrome 证明终端文档不重载（`window` 标记保留、执行上下文不变、iframe 元素未替换、无额外 token/sessions 请求），不自动新建、不改变已运行会话的项目绑定与输出交互。
- 原有纯/静态/真实 Chrome 回归全部通过；全量 P0 保持 3561 项（0 失败）。

## 2. 实现内容

| 区域 | 文件 | 变更 |
| --- | --- | --- |
| 共享纯契约 | `packages/contracts/terminal-binding.ts`（新） | `normalizeTerminalProjectHint`（1–128、无控制字符/`/`/`\`/`:`、不得空白包边）、`terminalProjectHash`（规范 `#project=<encodeURIComponent>`）、`parseTerminalProjectHash`（只接受规范形式，畸形/额外参数/编码不一致返回 `null`）；无 DOM/网络/存储/日志/Node 依赖 |
| 面板输入契约 | `packages/contracts/types.ts` | `BottomPanelInput` 增加可选 `activeProjectId?: string \| null` 并注明非敏感提示、非授权 |
| 白名单传递 | `apps/shell/src/capabilities/bottom-panels.ts` | `renderBottomPanelSafely` 只透传 `visiblePaneCount` 与合法 `activeProjectId`（其余字段仍丢弃，对象仍冻结） |
| Dock 接线 | `apps/shell/src/components/dock/BottomDock.tsx`、`BottomPanelContent.tsx` | `BottomDock` 传 `state.activeProjectId ?? null`；`BottomPanelContent` 接受可选 `activeProjectId` 并交给白名单函数；不改折叠/拖拽/标签业务逻辑 |
| Shell 终端壳 | `plugins/terminal/client.tsx`、`plugins/terminal/ui/terminal-frame.tsx` | `render(input)` 只转交 `input.activeProjectId`；`TerminalFrame` 再做防御性规范化并只生成两种合法 `src`（无提示 `origin + '/'`，有提示追加规范 hash） |
| 终端页 | `apps/terminal/src/App.tsx`、`terminal-input.ts`、`components/NewSessionPanel.tsx` | 启动解析 `location.hash` 并监听 `hashchange`；提示仅与 Host `projects` 精确匹配后用于默认选中；新增固定文案“默认跟随当前项目，可更改”；面板新增用户手动改选保护（`projectTouched`）与锚点 `terminal-new-project-hint`；不自动 `create`、不写存储、无消息桥 |

提示不参与授权：`create` 仍只提交用户确认的 `projectId`，Host 仍校验项目可用性与根身份并走每会话本机审批。已有会话的 `projectId`/`projectLabel`/cwd 与输出完全不受项目切换影响。

## 3. 测试与验证结果

### 3.1 红测（改生产代码之前）

在未实现状态下运行新增/等价更新测试，原始输出保留在 `t7-1-project-binding-verification/red-first.tap`：

- 共 37 项：25 通过 / 12 失败。
- 失败项包括：新纯契约模块不存在、终端面板白名单未透传 `activeProjectId`、终端壳/客户端旧签名不匹配、T6-3 静态锚点缺少 `terminal-new-project-hint`、T6-5 扫描新增审计文件不存在、Shell/终端页项目提示静态断言失败、F04D-04 新白名单用例失败。

### 3.2 固定提交 `aeaff9c8` 上运行

| 验证 | 结果 | 证据 |
| --- | --- | --- |
| T7-1 新纯/契约/白名单测试（`terminal-binding.test.mjs`、`t7-1-project-binding-static.test.mjs`、`156-ui-f04-02-bottom-panel.test.ts`） | **12/12 PASS** | `t7-1-pure.tap` |
| 终端纯/契约/静态回归（含更新后的 `terminal-frame`、`terminal-contract`、`t6-3` 静态、`t6-5` 扫描；排除本机 Node 版本固定断言的 `terminal-native-owner`） | **292/292 PASS** | `terminal-pure-regression.tap` |
| T7-1 真实 Chrome 项目绑定测试 | **5/5 PASS**（P01–P05） | `t7-1-ui-browser-summary.json`、`t7-1-browser-stdout.txt` |
| T6-1 真实 Chrome 安全表面回归 | **4/4 PASS** | `t6-1-surface-summary.json`、`t6-1-browser-stdout.txt` |
| T6-3 真实 Chrome 终端交互回归 | **11/11 PASS** | `t6-3-ui-browser-summary.json`、`t6-3-browser-stdout.txt` |
| T6-4 真实 Chrome 生命周期/恢复回归 | **8/8 PASS** | `t6-4-ui-browser-summary.json`、`t6-4-browser-stdout.txt` |
| T6-5 真实 Chrome T13 负对照回归 | **5/5 PASS** | `t6-5-t13-summary.json`、`t6-5-browser-stdout.txt` |
| 165 Shell 生命周期浏览器回归 | **16/16 PASS** | `lifecycle-165-stdout.txt` |
| 开发配置/启动器测试 | **9/9 PASS** | `dev-config-launcher.tap` |
| 全量 P0 | **3561 项 = 3558 过 / 0 失败 / 2 跳过 / 1 待办** | `p0-excerpts.txt` |
| `typecheck`、`typecheck:apps`、`apps/terminal typecheck`、`build:shell`、`build:terminal`、`git diff --check` | 全部 exit 0 | `gates.txt` |
| CI `TERMINAL-T6 04 UI security surface` | **#15（`a8f1dd22`）success**；步骤 13（T7-1 纯/白名单/静态）与步骤 19（T7-1 真实 Chrome）及全部既有步骤均 `success` | `https://github.com/xiaoyu00615/weavespace/actions/runs/51372845803` |

真实 Chrome：`159.0.8154.60`（Windows 11 x64 本机）。T7-1 浏览器用例详情：

- `P01-default-follows-shell-project`：Host 可用项目顺序为 `project-a`（项目甲）、`project-b`（项目乙）；Shell 提示为 `project-b`（第二项）。iframe 地址 `.../#project=project-b`、终端 URL 仅 `pathname=/`、`search=''`、`hash='#project=project-b'`；新建面板选中 `project-b`、选项为项目甲/项目乙、提示“默认跟随当前项目，可更改”；未自动创建会话，审批调用 0。
- `P02-switch-project-without-reload`：先写入页面内文档标记；切换 Shell 当前项目为 `project-a` 再切回 `project-b`，iframe hash 与终端 `location.hash` 同步更新；文档标记仍在、终端执行上下文未变化（`contextCreations=1`）、iframe 元素仍是同一个、无新增 `sessions` 或 `session-token` 请求；面板默认随之变化；无自动新建。
- `P03-invalid-or-unauthorized-hint-ignored`：非法提示（`../invalid/path`）经 Shell 白名单丢弃后 iframe 为 `origin + '/'`，面板回退第一项并显示“默认选中第一项，可更改”；语法合法但不在 Host 可用列表的 `missing-project-t71` 被终端页忽略、同样回退第一项；直接以终端令牌向 Host `create` 提交未授权项目返回 **403 `ERR_TERMINAL_PROJECT_UNAVAILABLE`**，无会话、无审批调用。
- `P04-existing-session-keeps-project-binding`：在项目乙创建并运行真实 Windows PowerShell 5.1 会话（输出标记 `WS-T71-PROJECT-B`）；切换 Shell 当前项目为项目甲后，Host 中该会话仍为 `project-b`/`项目乙`/`running`、`guard.running=1`、标签文本保持“Windows PowerShell 5.1 · 项目乙 · 运行中”、输出保留且可继续输入得到 `WS-T71-STILL-B`；新建面板则跟随新项目 `project-a`。
- `P05-no-token-leak-or-hidden-io`：终端页 `localStorage`/`sessionStorage` 长度为 0；最终 iframe 地址 `.../#project=project-a` 无 query/token；Shell DOM 与存储无令牌；浏览器 console/log/异常无令牌、项目根或终端标记；请求 origin 仅 Shell 与终端两个回环 origin（85 次请求）；`exceptions=[]`。

## 4. 相对计划的说明与首次失败

1. **额外审计用例**：计划列出 P01–P04；实现时补充 `P05-no-token-leak-or-hidden-io`（不改变既有断言）。
2. **首次真实 Chrome 失败（已保留）**：第一次运行在 P03“非法提示”步骤超时，报 `Cannot find context with specified id`。原因是把 iframe `src` 从 `/#project=project-b` 改为不带片段的 `/` 时，Chrome 对该 iframe 执行了文档导航并重建了执行上下文；测试脚本仍用旧 CDP 上下文读取 `location.hash`。
   - 这是**测试脚本在“移除提示片段”路径下的上下文处理问题**，不是合法项目切换缺陷：P02 已证明合法项目之间 hash→hash 更新保持同文档（标记、上下文、iframe 元素均保留，无额外 bootstrap/attach）。
   - 处理：测试在非法提示步骤等待新终端上下文并重新绑定后继续断言；未放宽任何产品断言。首败摘要与输出保留为 `t7-1-browser-first-failure-summary.json`、`t7-1-browser-first-failure-stdout.txt`。
   - 如实记录边界：当提示变为非法/被完全移除（例如夹具把 `activeProjectId` 置为非法值或无提示），Chrome 会导航 iframe 文档；生产 Shell 只在 `activeProjectId` 变化时触发，合法项目切换不受影响；即使发生重载，Host 会话仍存活并由 T6-4 的重新接入机制恢复（不杀会话、不自动新建/重放）。
3. **既有测试等价更新（未删除或放宽安全断言）**：
   - `tests/suites/156-ui-f04-02-bottom-panel.test.ts`：F04D-04 增加 `activeProjectId` 合法透传与非法/私有字段丢弃用例，旧断言保留。
   - `tests/spikes/terminal/contracts/terminal-frame.test.mjs`：更新为“origin-only + 可选规范 hash”，仍禁止 query/token/capability/桥/存储/`allow`/`sandbox`。
   - `tests/spikes/terminal/contracts/terminal-contract.test.mjs`（T02A-V02）：`render(input)` 只允许转交 `input.activeProjectId`。
   - `tests/spikes/terminal/ui/t6-3-terminal-ui-static.test.mjs`：新增 `terminal-new-project-hint` 锚点断言，既有禁止项保持。
   - `tests/spikes/terminal/security/t6-5-log-storage-scan.test.mjs`：把纯模块 `packages/contracts/terminal-binding.ts` 纳入审计范围；Shell 终端壳 `src` 断言改为“仅 origin + 合法提示片段”；其余扫码规则与 T6-5 浏览器 S05（无 hash 夹具）保持不变。
4. **CI 工作流**：`.github/workflows/terminal-04-ui.yml` 在既有步骤之后新增 T7-1 纯/静态测试与真实 Chrome 步骤，既有步骤与证据归档不变。
5. **CI 首次失败（保留记录，未通过放宽断言处理）**：T7-1 计划提交 `85500730`（仅新增 Markdown，与前一提交 `7a5c369e` 生产代码完全相同，后者运行 #13 为 success）触发的 CI **#14（run 51368299380）**在步骤 13 `T6-1 real Chrome header and embedding negative controls` 约 10 秒后失败，后续步骤跳过；失败发生于纯文档提交，未改任何测试/生产代码以变绿。无认证下载该运行日志返回 401/403，无法取得步骤原始输出；按既有规则保留为首次失败事实。实现提交 `aeaff9c8` + 证据提交 `a8f1dd22` 的 **#15（run 51372845803）** 同一 `T6-1` 真实 Chrome 步骤及新增 T7-1 两步全部 success，未做任何重试配置或断言放宽。

## 5. 已知限制与边界

- T7-1 浏览器测试使用确定性注入审批端口（恒允许），不冒充真实原生人工弹窗；原生弹窗仍由 T5 门禁 4 证据与 T6-2 测试覆盖。
- 测试使用允许临时撤销的内存项目存储与两个临时项目目录；夹具驱动真实 `BottomPanelContent → renderBottomPanelSafely → 终端贡献 → TerminalFrame → 真实终端页` 链路；`BottomDock` 把 `state.activeProjectId` 传给 `BottomPanelContent` 由静态断言覆盖，未在浏览器中加载完整 Shell 应用。
- 项目提示是非凭据的默认选中提示；它不改变 Host `create` 校验、项目根身份、审批或会话归属；伪造/未授权提示不授予任何权限。
- 本切片未实现设置持久化与“是否跟随当前项目”开关（T7-2）、停用后复核/冲突矩阵（T7-3）、外部修改提示与集成测试（T7-4）；未新增依赖、未放宽 CSP、未改 Core Dock 业务逻辑。
- 未合并 `main`、未发布、未打 tag、DSH 关闭、终端默认关闭。

## 6. 提交链与 CI

- `85500730`：T7-1 计划（先于代码）
- `aeaff9c8`：T7-1 实现、测试、夹具与 CI 步骤（固定实现提交）
- `a8f1dd22`：T7-1 证据文档与原始证据提交并推送
- CI：`TERMINAL-T6 04 UI security surface` **#15（`a8f1dd22`，run 51372845803）completed / success**；步骤 13（T7-1 纯/静态）与步骤 19（T7-1 真实 Chrome）成功，T6-1/T6-2/T6-3/T6-4/T6-5 全部既有步骤成功。此前的 #14（`85500730`，纯计划文档提交）在 T6-1 浏览器步骤失败，作为首败保留于 §4.5，未改代码/断言掩盖。

## 7. 下一步

按 T7 总计划进入 **T7-2 设置与持久化**：先提交 T7-2 切片计划到 git，再写红测与实现（设置契约、`terminal-settings.ts` 固定文件、`settings`/`settings-save` 端点、设置面板、字号/光标应用、T6-5 扫描等价修订），继续保留首败、固定 SHA 与齐全回归。

## 8. 工程交接注记（后续维护/接手用）

### 8.1 全链路代码位置（已实现）

| 环节 | 文件/函数 | 行为 |
| --- | --- | --- |
| 纯契约 | `packages/contracts/terminal-binding.ts`：`TERMINAL_PROJECT_HINT_MAX`、`normalizeTerminalProjectHint`、`terminalProjectHash`、`parseTerminalProjectHash` | 提示 1–128 字符、无控制字符及 `/ \ :`、不得首尾空白；hash 只接受 `#project=<encodeURIComponent(id)>` 且重编码后与原文完全一致；纯模块（无 DOM/网络/存储/日志） |
| 输入契约 | `packages/contracts/types.ts` 的 `BottomPanelInput` | 可选 `activeProjectId?: string \| null`；注释明确“非敏感提示、不是授权” |
| 白名单 | `apps/shell/src/capabilities/bottom-panels.ts`：`renderBottomPanelSafely` | 构造 `{visiblePaneCount, activeProjectId?}`；提示非法则不包含该键；对象 `Object.freeze` 后传给 `panel.render`；其它输入字段（路径、token、会话等）全部丢弃 |
| Dock 传递 | `apps/shell/src/components/dock/BottomDock.tsx`、`BottomPanelContent.tsx` | `BottomDock` 传 `state.activeProjectId ?? null`；`BottomPanelContent` 接收可选 `activeProjectId` 并透传给白名单函数；未改 Dock 业务逻辑 |
| 终端壳 | `plugins/terminal/client.tsx`、`plugins/terminal/ui/terminal-frame.tsx`：`TerminalFrame({activeProjectId})` | `render(input)` 只转交 `input.activeProjectId`；`TerminalFrame` 用 `origin + '/' + terminalProjectHash(normalizeTerminalProjectHint(activeProjectId))` 生成 `src`；`iframe` 无 `allow`/`sandbox`；origin 校验失败渲染 `terminal-frame-unavailable` |
| 终端页 | `apps/terminal/src/App.tsx`：`shellProjectHint`、`matchedShellProject`、`recommendedProjectId`、`hashchange` 监听；`components/NewSessionPanel.tsx`：`projectTouched`、`recommendedProjectId`、`recommendedFollowsShellProject` | 启动解析 + `hashchange` 更新提示；仅当提示在 Host `projects` 列表中存在时采用（`matchedShellProject`），否则回退第一项；`recommendedFollowsShellProject` 决定文案；用户手动改项目后 `projectTouched=true`，新提示不覆盖；创建仍只发用户当前选中的 `projectId` |

### 8.2 关键不变量（修改时必须保持）

- **提示不是授权**：`create` 仍由 Host 校验 `projectInfo`（READY + read/write 授权）并走每会话原生审批；伪造/未知/未授权提示只影响默认选中，不产生任何权限。
- **已有会话不变**：`activeProjectId`/hash 变化不触发 `create`/`close`/`attach`，不改变运行中会话的 `projectId`/cwd/标签/输出。
- **不新增传输面**：无 query、无 token/capability、无 `postMessage`、无存储；iframe 地址只有 `origin + '/'` 与 `origin + '/#project=<编码ID>'` 两种形态。
- **非法/缺失提示不留痕**：输入非法时 `TerminalFrame` 输出 `origin + '/'`；浏览器实测 hash 从有到无不保留旧片段。
- **首败对应的浏览器行为**：合法提示间切换（hash→hash）不重建文档；移除提示（hash→无 hash）会使 iframe 导航到 `/` 并重建执行上下文，Host 会话仍存活；浏览器自动化在重建后需重新绑定 CDP 上下文（脚本 `bindTerminalContext`），这不是产品缺陷，但新增提示类 UI 时要考虑该刷新。
- 测试夹具 `apps/shell/test-fixtures/t7-1-project-binding.{html,tsx}` 起真实 Host（受控审批端口 + 内存项目存储）和真实 `TerminalFrame` + 真实终端页，用 `renderBottomPanelSafely` 走白名单链路；不要在测试里绕过白名单直接塞 `src`。

### 8.3 复现与验证

```bash
node --experimental-strip-types --test --test-timeout=30000 \
  tests/spikes/terminal/contracts/terminal-binding.test.mjs \
  tests/spikes/terminal/ui/t7-1-project-binding-static.test.mjs \
  tests/suites/156-ui-f04-02-bottom-panel.test.ts
```

```powershell
$env:SPIKE_CHROME = 'C:\Program Files\Google\Chrome\Application\chrome.exe'
$env:SPIKE_EVIDENCE = 'D:\Workspace\projects\weavespace\docs\evidence\terminal\t7-1-project-binding-verification'
node --experimental-strip-types tests/spikes/terminal/ui/t7-1-project-binding-browser.mjs
```

- 证据目录 `t7-1-project-binding-verification/`：`red-first.tap`、`t7-1-pure.tap`、`terminal-pure-regression.tap`、`t7-1-ui-browser-summary.json`、`t7-1-browser-first-failure-summary.json`、`t7-1-browser-stdout.txt`、T6-1/T6-3/T6-4/T6-5 回归 stdout、`lifecycle-165-stdout.txt`、`p0-excerpts.txt`、`gates.txt`、`dev-config-launcher.tap`。
- 测试会生成临时 Chrome 配置目录（`chrome-profile-t71-*`）和临时 store；运行结束应清理，未入库。

### 8.4 交接注意

- 不要改成“父页面直接传 `src` 或项目路径”；只能经 `BottomPanelInput` 白名单 + 规范化 hash。不要新增第二个 hash 参数（如 profile/命令/路径），`parseTerminalProjectHash` 只认单一 `#project=` 且严格规范编码。
- HTML 片段（fragment）不会发给服务器；不要改成 query 参数（会进代理日志/Referer 风险）。
- T7-2 接入“是否跟随当前项目”开关时：`followActiveProject=false` 应回退第一项（并更新提示文案），用户手改优先、提示匹配优先；保持 `projectTouched` 语义与现有静态/Chrome 断言。
- 修改 `App.tsx` 的项目默认算法或 `TerminalFrame` 的 src 生成后，至少重跑：`terminal-binding.test.mjs`、T7-1 静态、T7-1 真实 Chrome、T6-3/T6-5 真实 Chrome（确认无 hash 夹具的 T6-5 仍断言 URL 无 hash）、T6-5 扫描、全量 P0。
