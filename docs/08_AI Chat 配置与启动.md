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

## 6. 项目授权更新规则

当前 AI 项目 allowlist 是 Host 启动时的快照：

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
