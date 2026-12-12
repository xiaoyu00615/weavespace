> **适用版本：V0.1 首版及 V0.1.1-rc.1 个人开发候选。** 本指南是普通 AI Chat 的操作说明；真实供应商 API Key、SSE、多轮会话与错误场景仍须用户在本机完成 REAL-01—07。合成 Provider CI 不替代真实供应商验收。DSH 保持关闭。

# V0.1 普通 AI Chat：本机配置与启动

本指南只配置普通文本 AI Chat，不启用 DSH Agent，不开放文件读取、工具调用或 Agent 执行。

## 1. 前置条件

- Windows Host 使用 --workspace-store 托管模式。
- 已正常关闭正在使用该 workspace-store 的 Host；配置生成器会检查 workspace.lock 并在 Host 仍运行时拒绝执行。
- 至少有一个通过 WeaveSpace 本机目录选择器添加、且具有精确 rootToken 的项目。
- 一个 OpenAI-compatible Chat Completions HTTPS Endpoint。
- 模型目录文件只保存 profile 元数据，不保存 API Key。

## 2. 查看可用于 AI Chat 的项目

在仓库根目录运行：

    node --experimental-strip-types tools/build-ai-host-config.mjs --store "<workspace-store目录>" --list

输出只包含项目 ID、显示名和不符合条件的原因，不输出本机路径或 rootToken。

只有 grantSource=os-dialog、grantedAt/canonicalRoot/rootToken 完整，且当前磁盘根身份与持久化身份逐字匹配的项目可被选入。根目录被移动、替换或授权证据不完整时会被跳过。其它项目不会被静默放行。

## 3. 配置模型目录

复制示例：

    Copy-Item config/ai-model-catalog.example.json config/ai-model-catalog.json

编辑 config/ai-model-catalog.json，填入供应商实际支持的 model ID 和 HTTPS /chat/completions Endpoint。每项必须且只能包含：

- id：本机 profile 唯一标识。
- label：界面显示名称。
- model：供应商模型 ID。
- endpoint：完整 HTTPS Chat Completions URL。

不得把 API Key、用户名、密码、URL query 或其它凭据写进 Endpoint 或 JSON。

### 通用兼容接口（2026-12-09 确认）

V0.1 不绑定任何供应商，使用同一个 OpenAI-compatible Chat Completions 适配器。模型目录可以包含多个独立 profile（最多 32 个），每个 profile 可配置不同的 model 与 endpoint。

实际配置示意（以下是占位符，不是真实可用服务）：

```json
[
  {
    "id": "custom-primary",
    "label": "自定义模型",
    "model": "替换为供应商模型 ID",
    "endpoint": "https://your-provider.example/v1/chat/completions"
  }
]
```

使用供应商文档给出的完整请求地址，不要把 API Base URL 或网页访问地址直接当作 endpoint。若文档提供 Base URL 与相对路径，按其规则拼接一次，避免重复 /v1 或 /chat/completions。实际模型 ID 必须由供应商提供。

当前兼容性边界：
- HTTPS POST，Authorization: Bearer，JSON 请求，stream=true，n=1。
- 返回 Content-Type: text/event-stream，单个 index=0 的 choice；delta 只支持 assistant role 和字符串/空 content；正常结束须有 finish_reason=stop 与 [DONE]。
- 不支持只提供 Responses API、非流式响应、HTTP 本地接口、自定义认证头、自动重定向、工具调用或额外推理字段的响应。声称 OpenAI-compatible 不意味着通过本版本的协议验收。
- 不自动放宽解析器；供应商协议不符时先保留失败证据，再独立评估适配。
- endpoint 与 model 在可信本机模型目录中配置，修改后需重新启动 Host。DELIVERY-03B 支持本机原生确认后保存完整目录；不提供运行时动态改变出站目标的接口。
- config/ai-model-catalog.json 为本机文件，已加入 Git 忽略规则；示例文件保留在仓库。
- 只有用户主动发送的对话文本及该会话历史会发往所选供应商。请使用可信供应商并了解其数据政策；调用可能产生费用。

### 可视化供应商目录与本机批准（DELIVERY-03B 研发分支）

首次使用时须先经真实目录选择器添加项目，关闭 Host 后，用第 2 节 --list 查看符合条件的项目，再显式生成空模型目录的启动配置（不需要手工编辑 JSON）：

    node --experimental-strip-types tools/build-ai-host-config.mjs --store "<开发专用store>" --empty-catalog --project-id "<项目ID>"

使用已经验收的开发启动器时，传入 --store 和 --ai-config 指向生成的 ai-host-config.json；该启动器来自 DELIVERY-02，已纳入 03C 隔离集成分支，集成 CI 尚待核验。旧启动流程可在 PowerShell 中显式读取配置文件的内容到 WS_AI_HOST_CONFIG，再按原 Managed Host 方式运行。首次启用 AI 和新项目授权仍需要可信本机启动配置，不自动授予所有项目。

1. 在 AI 插件设置中选择已授权项目，点击「读取当前目录」后编辑，或导入已有目录文件。首个模型可从空目录直接添加。
2. 输入供应商名称、Base URL 或完整 Endpoint、Model ID；确认最终地址，保存到草稿。
3. 点击「保存并在重启后应用」，明确替换整个目录。随后 Windows 原生窗口显示完整目录；核对每个请求目标，只批准信任的地址。关闭/取消窗口、拒绝、超时或权限变化不会批准新配置。
4. 软件确认保存后，先保存工作台文档，正常关闭 Host，再用同一 store 和可信项目配置启动。当前运行中的模型服务不改变、不自动重启，也不会自动调用新供应商。
5. 重启后读取生效目录，选择模型，输入 API Key 并测试连接。不同 endpoint 不复用旧地址凭据；历史会话与项目文件不修改。

数据边界：批准后的目录为 store 内 ai-approved-catalog-<UUID>.json，不包含 API Key；Windows Credential Manager 中独立命名空间保存对应文件 ID 与 SHA-256 收据。只有收据匹配的完整文件会在下一次启动加载，损坏或缺失时 AI 关闭、核心工作台仍可用。旧文件不会被自动删除，以免误删或破坏失败证据。收据不存在时使用原可信启动目录；一旦有收据，该目录优先于启动 JSON 中的 catalog（项目 allowlist 仍来自原启动配置）。旧文件不能单独冒充新批准。配置写入失败结果不得视为已应用。先保存文档，不手工修改收据、锁或配置文件来绕过批准。

此设计防止仅拥有网页/插件或普通文件写入权限的调用方直接改变已批准地址；不声称抵抗同一 Windows 用户下能够任意访问系统凭据库的本机恶意程序。外部服务必须由用户确认可信，HTTPS 并不证明供应商可靠；域名/DNS、代理和本机网络环境仍属于本机信任边界。不支持重定向或自动文件上传。导出仅作备份，草稿在内存中、切换项目或关闭设置可能丢失。

原生窗口在实际 Windows 桌面上接受或取消，以及 REAL-01—07 真实供应商调用，均需人工验收；合成批准测试不能替代。首次 AI 项目授权由 03C 可信终端引导完成；全图形化授权及正式版启动不在本阶段自动化验收范围内。

## 4. 选择项目并启动

只授权一个项目：

    powershell -ExecutionPolicy Bypass -File tools/start-managed-ai.ps1 -StoreDir "<workspace-store目录>" -CatalogFile "config/ai-model-catalog.json" -ProjectId "<项目ID>"

显式授权当前所有符合条件的项目：

    powershell -ExecutionPolicy Bypass -File tools/start-managed-ai.ps1 -StoreDir "<workspace-store目录>" -CatalogFile "config/ai-model-catalog.json" -AllEligibleProjects

-AllEligibleProjects 是显式选择，不是默认行为。生成器只把项目 ID 和 rootToken 写入 ai-host-config.json；不会写入项目根路径或 API Key。该文件默认保存在 workspace-store 中，并已加入 Git 忽略规则。

启动脚本会把配置内容放入当前 Host 进程的 WS_AI_HOST_CONFIG 环境变量，再以 --workspace-store 启动 Host。

## 5. 设置 API Key 并验收

1. 打开 WeaveSpace。
2. 在插件管理中启用「AI 对话」。
3. 进入设置，选择模型 profile。
4. 输入 API Key 并保存。
5. 点击「测试连接」。
6. 成功后发送一条普通文本消息，验证流式输出。

API Key 由独立 Windows 原生凭据库保存。ai-host-config.json 和模型目录均不包含密钥。

### 真实供应商 smoke test（发布门禁）

使用独立的测试项目、非敏感测试文字和实际供应商模型。API Key 仅在本机 AI Chat 设置中输入；不要将其交给聊天助手、任务书、GitHub Actions 或证据文件。

| 编号 | 操作 | 验收要求 |
|---|---|---|
| REAL-01 | 保存凭据，测试连接 | 真实连接成功，无模拟回退；不显示或记录密钥 |
| REAL-02 | 发送普通文字并观察响应 | 真实 SSE 正常完成；回复正确呈现 |
| REAL-03 | 发送第二轮、刷新或重启 Host 后打开同一会话 | 已确认历史持久化；无重复追加 |
| REAL-04 | 在响应尚未结束时取消 | 取消可观察；未完成助手消息不冒充已确认回复 |
| REAL-05 | 供应商拒绝或网络失败 | 显示失败而非成功；无错误响应正文或密钥泄露 |
| REAL-06 | 持续无响应达到实际超时边界 | 有界终止，不挂死工作台；无法安全复现时记录未验收，不虚报通过 |
| REAL-07 | 核查另一未授权项目及 DSH 状态 | 未授权 AI 操作被拒；Agent executionEnabled=false |

记录固定 Git SHA、时间、供应商/model（不含密钥）、各项观察结果以及脱敏截图/日志。取消、超时或错误不可复现时，不用模拟响应冒充真实供应商测试。错误验证只在用户同意、可安全执行的独立测试配置中进行，不故意消耗大量额度。

## 6. 项目授权更新规则

当前 AI 项目 allowlist 是 Host 启动时的快照。AI Chat 仅展示通过 Host 当前授权检查且处于 READY 状态的项目；普通工作台仍展示原有项目列表。授权列表读取失败时不会退回到全部项目：

- 新添加项目后，先关闭 Host，再重新运行启动脚本并明确选择新项目。
- 项目被移除、根身份变化或项目不再可用时，Host 的 Runtime 身份校验仍会拒绝旧身份。
- 不要手工编辑 workspace.json、伪造 rootToken 或复制其它项目的身份。

这是首版的明确限制。后续可以再实现经用户确认的动态逐项目授权，不通过删除 allowlist 来绕过安全边界。

## 7. V0.1 能力边界

- 只发送用户主动输入的文本和该会话的 user/assistant 历史。
- 不自动读取、索引或上传项目文件、文件夹、选区或附件。
- 不开放工具调用、Shell、文件修改或 Agent loop。
- DSH 始终保持 blocked / isolation-unverified / executionEnabled=false。
- 没有有效 AI 启动配置时，核心工作台仍可启动；AI 扩展保持不可用。

真实供应商连接必须使用用户授权的有效 API Key 在实际 Windows Host 上单独验证。合成 Provider 的 CI 通过不能替代真实供应商验收。


## DELIVERY-03C：开发版首次启用 AI（集成研发分支）

开发环境已有项目后，正常关闭 Host，构建两套原生模块，执行 npm run dev:ai:init；如使用自定义开发数据目录，带上相同的 --store。终端明确选择项目编号并输入 APPROVE，生成受系统凭据收据保护的启动授权。后续 npm run dev:ai 使用同一 store 启动，不再重复生成 JSON。完整命令和故障诊断见 docs/44_开发运行与故障排查手册.md。

第一次模型配置先读取当前完整目录或导入完整备份，再按本章原生批准流程保存，重启后输入 API Key 并测试连接。普通 npm run dev 不自动启用 AI。已有 --ai-config 流程继续可用，不与 dev:ai 混用；正式使用环境不依赖开发命令。
