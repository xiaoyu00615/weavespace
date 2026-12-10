# V01 AI Chat 首版交付审计 R1

**日期：** 2026-12-09  
**审计类型：** GitHub 只读代码审计 + 历史 CI 原始日志核验  
**状态：** BLOCKED_FOR_RELEASE（截至 R1.6：自动化、Windows 原生凭据与 main.ts 进程级合成对话链路已通过；真实供应商联调仍未验收）  
**生产代码变更：** 本轮没有修改生产代码。

## 1. 固定基线

| 项目 | 值 |
|---|---|
| 仓库 | xiaoyu00615/weavespace |
| 审计父分支 | wip/ai-f05-model-broker-candidate |
| 审计父 SHA | 02ab61f067838209bf5872d66342c8c1d9921df0 |
| main | 79b99e53ed218e06ece85c49af70d4cd2385ac3a |
| main 与父 SHA 比较 | 612 commits ahead / 0 behind / 300 changed files |
| DSH 状态 | blocked / isolation-unverified / executionEnabled=false |

本轮在固定父 SHA 上建立独立分支 wip/v01-ai-chat-release-r1。没有合并、移动或修改 main。

wip/ui-f04-v01-integration-ci 的提交 3151893808db38c1cfc4cc9d2626547860bb24b0 是另一条独立验证线；其 tree 不包含 plugins/ai-chat、packages/ai 或 AI Host 文件，不能单独作为包含普通 AI Chat 的首版基线。

## 2. 已核验的 CI 证据

GitHub Actions run：  
https://github.com/xiaoyu00615/weavespace/actions/runs/48092326398

固定 SHA：02ab61f067838209bf5872d66342c8c1d9921df0

| Job | 原始结果 | 解释 |
|---|---|---|
| windows-ai | PASS | AI 专项 119/119；Windows 原生会话后端和凭据保险库构建成功 |
| p0-regression | PASS | 2826 tests：2823 pass、0 fail、2 skipped、1 todo |
| managed-browser | PASS | 真实 Chrome 5/5，但使用合成模型响应和内存模拟 vault |
| shell-build | PASS | Shell 类型检查与生产构建通过 |

Shell 构建有一项非阻断警告：主 JS chunk 约 676 kB，超过 Vite 默认 500 kB 提示阈值。

**证据边界：** managed-browser 测试文件明确声明 synthetic upstream/vault、no real provider。测试夹具使用 provider.example、固定合成响应和 Map 凭据库。因此 5/5 证明浏览器—Host—会话—插件集成，不证明真实模型供应商连接成功。

## 3. 关键审计发现

### F-01 — 真实模型服务尚未验收（发布阻断；配置引导已补齐）

证据位置：
- apps/server/src/main.ts
- apps/server/src/ai-startup.ts
- packages/ai/global-model-config.ts
- tools/build-ai-host-config.mjs
- tools/start-managed-ai.ps1
- docs/08_AI Chat 配置与启动.md

实际行为：
1. 只有 --workspace-store managed 模式才调用 readAiStartup(process.env.WS_AI_HOST_CONFIG)。
2. 模型目录（label、model、endpoint）来自可信 Host 启动配置；Chat 面板只提供 API Key 保存/删除/连接测试。
3. 缺少或无法解析 WS_AI_HOST_CONFIG 时，Host 会记录可选扩展不可用并继续启动基础工作台。
4. 本轮已新增配置生成器和 PowerShell 启动脚本：从经过 checksum 校验的 workspace.json 读取项目身份，生成最小 Host 配置，并在当前 Host 进程中设置 WS_AI_HOST_CONFIG。
5. API Key 仍由用户在 Chat 设置界面输入，保存到 Windows Credential Manager；不进入模型目录或生成配置。
6. 当前浏览器验收没有访问真实供应商。

结论：Host 配置生成与启动引导已补齐；真实 provider smoke test 仍未执行。F-01 仍是发布阻断，直到用户授权的真实 API Key 在实际 Windows Host 中成功连接、流式对话并完成错误/取消验证。

### F-02 — 项目 AI allowlist 是启动时静态快照（已提供安全的显式更新工具；动态授权仍待决策）

证据位置：
- apps/server/src/ai-startup.ts
- apps/server/src/ai-host-extension.ts
- apps/server/src/project-runtime.ts
- apps/server/src/server.ts
- tools/build-ai-host-config.mjs

AiHostConfig.projects 在 Host 启动时传入；扩展创建时构造固定 roots Map。项目添加路径通过本机目录选择器，Runtime 以 grantSource=os-dialog 持久化项目身份；AI 扩展仍单独要求静态名单中的 projectId/rootToken 匹配。

本轮新增配置生成器：
- 必须明确传入一个或多个 --project-id，或显式传 --all；不默认授权全部。
- 只选择 grantSource=os-dialog 且有精确 rootToken 的项目。
- 读取前校验 workspace.json checksum；Host 锁存在时拒绝生成。
- 配置只包含 projectId/rootToken 和模型目录，不含项目路径或 API Key。
- 新项目加入后，当前版本需关闭 Host、重新生成配置并重启，才会进入 AI allowlist。

结论：首版已有可操作的显式授权/更新流程；自动动态授权尚未实现。不删除静态 allowlist，也不把文件夹访问授权等同于 AI 数据传输授权。

### F-03 — UI 可用条件与 Host 装配条件不一致（已修复）

原问题：Renderer 仅凭 live + multi 放行 AI 客户端，但 Host 只有在 managed 模式且 `WS_AI_HOST_CONFIG` 成功装配时才有 AI 扩展。静态 Multi 或缺失/无效启动配置时，AI API 实际返回 501。

本轮修复：
- Host 新增只读 `GET /api/extensions/ai/availability`，只报告本机 AI 扩展是否真正装配，不返回项目名单、模型配置或凭据。
- AI Chat 与 DSH 状态客户端在发起会话、模型、凭据或 Agent 状态请求前，先探测该端点；未装配、旧 Host、网络失败均 fail-closed，不再向不存在的扩展发送 POST。
- Demo 的既有行为不变：AI 插件仍可用于展示，但不会发送 AI 请求。

验证：R08 覆盖扩展已装配 / 未装配两态；UI05/UI06 覆盖扩展不可用时不请求 Session Token 或 AI POST。

结论：**F-03 已关闭**。这不改变 F-02 的项目 AI allowlist，也不代表真实模型供应商已验收。

### F-04 — 完整启动路径未被端到端覆盖

当前测试分别覆盖：
- 原生 Windows 凭据保险库 roundtrip；
- 模型服务和 SSE adapter；
- Host API、项目会话及模拟 provider；
- 浏览器与模拟 Host。

但浏览器夹具直接调用 createAiHostExtension 并注入 Map vault / fake fetcher，没有通过 main.ts → readAiStartup → 原生 CredentialVault → 真实 provider 完整链路。

结论：需要新增有效启动配置测试和一轮真实 provider smoke test；不得把现有分层测试拼接描述成完整生产启动验收。

### F-05 — 插件默认状态与 DSH 边界

证据位置：
- apps/shell/src/capabilities/registry.ts
- apps/server/src/ai-agent-status.ts
- plugins/dsh-ai/panels/agent-panel.tsx

AI Chat 和 DSH Agent 均注册为默认不自动激活。DSH 状态固定为 blocked，执行权限为 false，没有 Worker 启动路径。用户可以手动启用 DSH 面板查看阻断状态，但这不等于 Agent 可执行。

结论：符合“首版不开放 DSH 执行”的底线。首版继续保持该状态；不推进 DSH R07，不修改隔离策略。

### F-06 — 首版范围文档补充（已完成）

证据位置：
- docs/00_基线状态与裁决.md
- docs/01_产品范围与场景.md
- docs/07_AI上下文与外部控制.md

现有文档把 V0.1 定义为最小可用工作台，把 AI 单文件/选区操作放在 V0.2+，并明确首版不需要 Agent loop。这与当前新增的“V0.1 提供普通文本 AI Chat”并非必然冲突：普通对话不等于 AI 文件操作，也不等于 Agent 执行。

本轮已在 docs/01 与 docs/07 追加 2026-12-09 首版范围补充，明确 V0.1 包含普通文本 Chat、项目隔离会话；不包含自动读取/上传项目文件、选区或附件，不包含工具调用、文件修改、Agent loop 和 DSH 执行。V0.2+ 文件/选区操作路线保留。

结论：**范围文档漂移已关闭**。可复现的 Host 模型配置引导仍属于 F-01 发布阻断，不因本次文档更新而关闭。

## 4. 本轮判定

- 核心 AI 服务实现：已有。
- AI 专项自动化：通过。
- P0 自动化：通过，但保留 2 skipped / 1 todo。
- Windows 浏览器集成：通过，限合成 provider。
- 真实 provider：未验收。
- 生产 Host 启动配置：缺少可复现的用户配置/项目 allowlist 生成说明。
- DSH 执行：关闭。

因此本轮状态为 **BLOCKED_FOR_RELEASE**，不能标记为 V0.1 已可交付。

## 5. 下一阶段执行顺序

1. V01-AI-R1.1 配置契约：确认首版使用的 OpenAI-compatible provider、endpoint/model 配置方式，以及新项目 AI allowlist 的授权策略。
2. V01-AI-R1.2 启动配置落地：为 managed Host 提供安全、可复现的配置/项目 allowlist 生成流程；不得把密钥写入 JSON、日志或 Git。
3. V01-AI-R1.3 真实联调：在用户授权的测试凭据下，验证真实连接、流式输出、取消、超时、错误处理和会话持久化；只记录脱敏证据。
4. V01-AI-R1.4 同 SHA 回归：AI 119 项、P0、Windows 原生构建、Shell build、真实 Chrome、真实 provider smoke test 在同一固定 SHA 完成。
5. V01-AI-R1.5 独立审查：审计最终 Diff、项目 allowlist、凭据边界、插件生命周期和 DSH blocked 状态。
6. 发布候选：只有上述门禁全关后才请用户体验；不自动合并 main、不自动发布。

## 6. 本轮未做的事

- 没有修改生产代码。
- 没有改变 AI/DSH 安全策略。
- 没有安装 sbx 或修改 Windows 系统功能。
- 没有合并任何分支。
- 没有把 synthetic provider 测试称为真实模型验收。


## 7. R1 独立分支复验结果

审计分支提交：73b2164b1cb3bd9ac85b08079299d4a89440cfcc  
工作流：WeaveSpace V01 AI Chat Release R1  
GitHub Actions run：48260002085  
https://github.com/xiaoyu00615/weavespace/actions/runs/48260002085

| Job | 结果 | 原始证据 |
|---|---|---|
| windows-ai | PASS | AI 专项 119/119，0 fail |
| p0-regression | PASS | 2826 tests：2823 pass、0 fail、2 skipped、1 todo |
| managed-browser | PASS | B01–B05 全部通过，exit 0 |
| shell-build | PASS | Shell typecheck 和 Vite build 成功 |

本轮构建依赖安装报告 0 vulnerabilities。仍有非阻断工具链警告：MSVC /std:c++20 被覆盖为 /std:c++17、NOMINMAX 重定义，以及 Vite 主 chunk 超过 500 kB。需在后续维护任务评估，不得将警告描述为测试失败。

**本轮复验仍不改变 F-01 的结论：** B01–B05 使用同一合成 Host/provider fixture，不包含真实 provider API 调用。因此 CI 全绿只确认自动化集成基线稳定，不能关闭真实模型联调门禁。


## 8. R1.1 启动配置正向测试

后续审计提交：e3158720f64a6f5436a70efd5bd9f02eaae1a5f3  
新增测试：R07 valid managed startup config loads native backends and composes the Host extension。  
该测试验证有效的受信任启动配置能加载两个原生后端并组合 Host extension；它是配置装配单元测试，不是实际供应商 API 测试。

GitHub Actions run：48260835069  
https://github.com/xiaoyu00615/weavespace/actions/runs/48260835069

| Job | 结果 |
|---|---|
| windows-ai | PASS：120/120，0 fail |
| p0-regression | PASS：2823 pass、0 fail、2 skipped、1 todo |
| managed-browser | PASS：B01–B05 5/5 |
| shell-build | PASS |

真实 provider smoke test 仍未执行，F-01 保持发布阻断。


## 9. P0 skipped / TODO 项逐项解释

从 Windows P0 原始日志核对，2 skipped + 1 todo 不是隐藏失败：

1. **S4R2-08 — SKIP**：EACCES / ACL 拒绝路径测试需要修改临时文件 ACL。本轮没有获得系统权限变更授权，因此按任务约束未执行。它仍是一个未实测的 Windows 权限边界，不应宣称已验证。
2. **C-04 — SKIP**：POSIX inode 删除并重建语义探针，仅在 POSIX 平台执行；Windows runner 上跳过符合测试设计。
3. **T3B-F1 — TODO**：DR01 R7 §4.4 步骤 0c 的“隔离期单调写”尚未实现，依赖 TASK-1 修改与 TASK-7。当前 moving:corrupt 隔离状态下继续采用 fail-closed，拒绝所有记录写入；没有为满足 TODO 而放宽写入保护。

影响判断：
- C-04 不构成 Windows 首版缺陷。
- S4R2-08 是尚未完成的权限拒绝实测；后续可在明确授权下单独验证，不得私自改 ACL。
- T3B-F1 是异常隔离状态下的增强能力缺口。当前行为是保守拒写，不是静默放行；需在 DR01 后续任务中决定是否实现，不得在首版收尾时偷偷改变策略。

因此 P0 的正确表述仍是：2823 pass、0 fail、2 skipped、1 todo；不是 2826/2826 全通过。


## 10. R1.2 Host 扩展可用性门禁修复与复验

提交：cee4ce5862ca33927d02ad9ca957499b4555b2bd  
GitHub Actions run：48270397506  
https://github.com/xiaoyu00615/weavespace/actions/runs/48270397506

新增实现：
- Host `/api/extensions/ai/availability`：报告真实扩展装配状态。
- Renderer AI Chat / Agent client：扩展不可用时，在任何 AI API POST 前 fail-closed。
- 原 Demo 禁止真实 AI 请求的行为保持不变。

新增测试：
- R08：Host 扩展装配时返回 available=true；不装配时返回 false。
- UI05：AI Host 不可用时，不请求 session-token、不发送 AI POST。
- UI06：Agent Host 不可用时，不发送 agent-status POST。

| Job | 结果 | 原始证据 |
|---|---|---|
| windows-ai | PASS | 123/123，0 fail；包含 R08、UI05、UI06 |
| p0-regression | PASS | 2826 tests：2823 pass、0 fail、2 skipped、1 todo |
| managed-browser | PASS | B01–B05 5/5，exit 0 |
| shell-build | PASS | 类型检查与生产构建通过 |

本次修复关闭 F-03，但 F-01 真实供应商联调与 F-02 项目动态授权策略仍未关闭。浏览器测试仍使用 synthetic provider，不能作为真实模型验收证据。


## 11. R1.3 AI Host 配置生成与启动引导

提交：91582d42d4f821acb0523a8c31a8d1d741e57dcd  
GitHub Actions run：48273156635  
https://github.com/xiaoyu00615/weavespace/actions/runs/48273156635

新增：
- tools/build-ai-host-config.mjs：验证 workspace.json checksum、Host lock、项目来源与精确 rootToken；必须显式选择项目。
- tools/start-managed-ai.ps1：生成配置、在当前进程设置 WS_AI_HOST_CONFIG、以 managed workspace-store 启动 Host，并在退出后恢复原环境变量。
- config/ai-model-catalog.example.json：不含凭据的模型目录模板。
- docs/08_AI Chat 配置与启动.md：首版本机配置、项目选择、模型设置和限制说明。
- tests/native/ai-host-config-builder.test.mjs：CFG01–CFG07。

验证结果：
- windows-ai：130/130，0 fail，0 skipped，0 todo；CFG01–CFG07 全部通过。
- p0-regression：2826 tests，2823 pass、0 fail、2 skipped、1 todo。
- managed-browser：B01–B05 5/5，exit 0。
- shell-build：PASS。

证据边界：该轮证明配置生成器输出可被可信 Host startup parser 接受，不证明实际 main.ts 进程已在用户机器加载真实 provider。真实供应商联调仍未完成。


## 12. R1.4 项目授权凭据与当前根身份复核

相关提交：
- `f62bf87d2273bc4ffd1dd640f044d55f5fd27512`：配置生成器加入完整授权凭据与当前根身份核验。
- `5bf3a6d7fd6550505615af373d5121994ce0d177`：将测试项目根放到可信 Runner 工作区，避免临时目录重解析路径造成假阴性。
- `26c6ae8a2ffda08711a0d6f8cf0cbc4a7249d404`：测试期望改为实际文件系统生成的根令牌，不再使用固定假值。

修复内容：
1. 项目必须具有 `grantSource=os-dialog`、`grantedAt`、`canonicalRoot`、`rootToken` 四项完整授权证据。
2. 配置生成时重新检查当前目录；当前 canonical root 和 rootToken 必须与持久化授权记录逐字匹配。
3. 根目录被替换、移动、重解析或无法访问时，不进入 AI allowlist。
4. `--all` 仍是显式选择，不会把未授权项目自动纳入；命令帮助文案已同步完整条件。

复验过程保留：
- run 48278156754：首次失败 7 项，原因是 Windows Runner 临时目录路径经过重解析检查，测试夹具不符合可信根条件；未放宽生产检查。
- run 48278766058：夹具路径修正后剩余 2 项失败，原因是测试仍断言旧固定 rootToken；未改生产身份规则。
- run 48281467067：最终通过，Windows AI 130/130，P0 2823 pass / 0 fail / 2 skipped / 1 todo，Chrome B01–B05 5/5，Shell 构建通过。

结论：配置生成器与 Host 项目准入的授权条件已对齐。F-02 的静态 allowlist 更新方式仍保留：新增项目后需要关闭 Host、重新生成配置并重启；本轮没有引入动态授权或扩大权限。

## 13. R1.5 Windows 原生凭据保险库与真实 Host 组合测试

提交：`43a34fbe0014e6e80bf4228129d6a0d8eea455f9`  
GitHub Actions run：48282586199  
https://github.com/xiaoyu00615/weavespace/actions/runs/48282586199

新增 R09：`managed Host uses the real Windows credential vault with a synthetic provider`。

验证路径：
1. 使用正式 `readAiStartup` 加载实际 Windows 原生会话后端和 Credential Manager 插件。
2. 通过 `createShellServer` 创建 managed Host，并装配正式 AI Host Extension。
3. 通过 Host API 写入、读取并删除随机合成凭据。
4. 连接测试和普通对话均经过模型服务、SSE adapter；请求头确认携带预期测试密钥。
5. 对话完成后重新读取会话，确认用户消息与助手回复已持久化。
6. 检查 API 响应、事件与会话内容没有泄露密钥；测试结束后确认 Credential Manager 中对应条目已删除。

边界：
- Provider 使用测试注入的合成响应，不访问真实模型供应商。
- 该测试覆盖真实 Windows 凭据保险库与 managed Host 组合，但没有启动独立的 `main.ts` 生产进程。
- 因此它补强了 F-04 的 Host 组合证据，但不关闭完整进程级启动验收，也不关闭 F-01 真实 provider 门禁。

同一固定 SHA 的 CI 结果：
| Job | 结果 |
|---|---|
| windows-ai | PASS：131/131，0 fail；含 R09 |
| p0-regression | PASS：2826 tests，2823 pass、0 fail、2 skipped、1 todo |
| managed-browser | PASS：B01–B05 5/5 |
| shell-build | PASS |

## 14. 当前首版发布门禁（覆盖此前阶段性结论）

**当前状态仍为 BLOCKED_FOR_RELEASE。** 研发与合成环境自动化门禁通过，不等于真实模型首版已可交付。

已通过：
- Windows AI 专项 133/133。
- P0：2823 pass、0 fail、2 skipped、1 todo；跳过项与 TODO 的含义见 §9。
- Windows 原生会话后端和 Credential Manager 构建。
- R09 实际 Windows Credential Manager + managed Host + 合成 Provider 组合。
- R10/R11 独立 `main.ts` 进程启动；R11 在同一进程内完成原生凭据读取、合成 Provider 连接测试、普通对话流式输出和会话持久化。
- Chrome B01–B05 5/5。
- Shell 类型检查与生产构建。
- 项目 AI allowlist 完整授权凭据及当前根身份复核。
- DSH Agent 保持默认不激活；Host 状态固定 blocked，executionEnabled=false；无可用的 Agent 执行路由。DSH 面板即使被手动启用也只会显示阻断状态，不代表执行能力开放。

已关闭：
- **F-04 main.ts 进程级合成启动验收**：R10/R11 已在独立 Windows 子进程中启动真实 `main.ts`，通过真实 FileProjectStore、原生 Windows 凭据保险库、AI Host 配置与项目 allowlist 完成合成模型对话。该证据不替代真实供应商验收。

仍未关闭：
1. **F-01 真实供应商联调（唯一当前发布阻断）**：需要用户在本机 managed Host 中选择实际供应商配置，并在 AI Chat 设置界面输入自己的 API Key；不得把密钥发到聊天、写入 Git、配置 JSON 或日志。必须验证真实连接、流式对话、取消、超时、供应商错误和会话持久化。
2. **F-02 静态 allowlist 的更新成本**：当前首版采用明确的关闭 Host → 重新生成 → 重启流程。动态更新不在本轮范围，不得绕过项目授权。
3. **P0 保留项**：2 skipped、1 todo 按 §9 记录，不得写成全部用例通过。

发布裁决：
- 不合并 main，不打正式发布标签。
- 不开放 DSH Agent 执行。
- 在真实供应商 smoke test 完成前，只能称为“自动化验收通过的发布候选”，不能称为已交付首版。


## 15. R1.6 main.ts 进程级原生凭据与合成对话验收

提交：`74355ab099ece3e71a503d5b52758a50337bb350`  
GitHub Actions run：48285319186  
https://github.com/xiaoyu00615/weavespace/actions/runs/48285319186

新增 R11：`main.ts process performs native-vault chat through a synthetic provider`。

验收过程：
1. 创建真实文件系统 workspace-store，写入完整的 `os-dialog` 授权记录和当前根身份。
2. 通过独立 Node 子进程执行 `apps/server/src/main.ts --workspace-store <dir> 0`，并从可信启动环境变量加载 AI Host 配置。
3. 主进程加载真实 Windows 原生会话模块与 Credential Manager 模块。
4. 测试进程预置随机合成凭据到 Windows Credential Manager；主进程通过正式 Host API 读取凭据状态。
5. 通过仅在测试子进程预加载的 fetch shim 拦截 `provider.example`，返回合成 SSE；不访问外部模型服务。
6. 在同一个 main.ts 进程中完成 connection-test、创建会话、普通对话流式输出、读取持久化记录、清除凭据。
7. 核对两次模型请求的 Authorization 与预置合成凭据一致；API 响应、事件与会话记录均不包含密钥；清除后由父测试进程确认 Credential Manager 条目不存在。

证据边界：
- 这是实际 main.ts 进程、实际 Windows 凭据保险库和实际文件 Store 的端到端合成 Provider 验收。
- Provider 响应由测试 shim 提供；没有调用真实供应商，没有使用用户真实 API Key。
- 因此 R1.6 关闭 F-04 的进程级合成启动缺口，但不关闭 F-01 真实供应商发布门禁。

同一固定 SHA 的 CI：
| Job | 结果 |
|---|---|
| windows-ai | PASS：133/133，0 fail；包含 R10、R11 |
| p0-regression | PASS：2826 tests，2823 pass、0 fail、2 skipped、1 todo |
| managed-browser | PASS：B01–B05 5/5 |
| shell-build | PASS |

最终仍不合并 main；只有用户授权的真实供应商 smoke test 完成后，才进入首版发布审查。

## 16. 首版供应商接入决策（2026-12-09）

用户确认首版使用其他兼容 OpenAI API 的服务，即供应商中立的 OpenAI-compatible Chat Completions 接口。不是固定选择 OpenAI 或 DeepSeek；实际供应商的 endpoint 与 model ID 尚未指定。

保持现有可信 Host 模型目录及 Windows Credential Manager 边界，不扩大项目授权，不修改协议解析器，不接线 DSH Worker。V0.1 只承诺当前适配器明确支持的文本 SSE 子集，不能承诺所有兼容接口、推理模型或 Responses API 可用。

上一轮审计文档提交 da2c09e00ea97b150b7940bf387c3b37a697da86 的 CI（48285982221）四项 Job 全部通过。当前文档补充真实供应商 REAL-01–07 验收矩阵，并将本机模型目录加入 Git 忽略规则。

F-01 继续 BLOCKED：需在用户指定的真实 endpoint/model、用户本机凭据及实际 Windows Host 上执行真实验收；不把合成证据替代真实供应商结果。main 未合并，DSH 执行仍关闭。

## 17. V01 全量验收（真实供应商留待本机）

用户确认先完成无真实 API Key 的全部自动化回归；真实供应商 REAL-01–07 留待本人回家，在本机输入 API Key 后进行。

首次 R1.8 验收 f7da300c9d56d6b355266a29d93e3135c6bb3c83，run 48290943278：AI 136/136，P0 2823 pass / 0 fail / 2 skipped / 1 todo，Shell PASS，Chrome B01 FAIL、B02–B05 PASS。B01 等待旧提示“无法连接”超时；保留首次原始证据，不把该轮标为全绿。

本轮同步 B01 新授权错误文案，保留 Demo 零 AI 请求、空项目选择器断言，并增加零 session-token 请求断言。真实 Chrome 夹具只授权 project-a，B02 同时检查未获 AI 授权的 project-b 仍在核心工作台而不在 AI 选择器。

在同一发布工作流加入此前冻结的工作台 Chrome 156/157/158/162/163/164/165/166（六个隔离 Windows Job，fail-fast=false），并纳入 Windows 根身份/NTFS junction 负对照、PowerShell 5.1 logger、包边界、命令面板/Dock 契约、C07 诊断。保留原有 AI、P0、构建和 AI Chrome Job，不减少门禁。结果需以新 SHA 对应 CI 原始日志为准；提交时未执行完毕。

不涉及 DSH 执行，不使用真实供应商或密钥，不合并 main。