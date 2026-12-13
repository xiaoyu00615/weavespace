# WeaveSpace 普通 AI Chat：当前使用与安全说明

适用范围：V0.1 个人开发候选及当前 Provider V2 / AI-UX-08 研发线。本文只说明**普通文本 AI Chat**，不启用 DSH Agent，也不开放工具调用、Shell、自动文件读取或 Agent 执行。

## 1. 先理解程序怎样工作

WeaveSpace 是本地优先、插件化的项目工作台。核心工作台负责项目、文件、布局和插件；Shell 是界面；本机 Host 管理项目授权、会话、模型请求和持久化。AI Chat 是独立插件，不是写进主程序的固定功能。

普通 AI Chat 的数据边界：

- 项目会话正文保存在所属项目的 WeaveSpace 会话存储中；停用 AI Chat 插件不会删除会话。
- Provider 配置元数据由 Host 管理；API Key 保存在 Windows Credential Manager，不写入项目文件、模型目录 JSON、浏览器 localStorage、日志或 Git。
- 模型请求只使用用户主动发送的文本及该项目会话的 user/assistant 历史。不会自动读取项目文件、文件夹、选区、附件或整个工作区。
- 插件可停用、重新启用；停用不等于删除会话、凭据或项目原始文件。
- DSH Agent 与普通 Chat 分离，当前保持关闭，`executionEnabled=false`。

## 2. 启动核心工作台与 AI

在仓库根目录使用 Node 22.23.5、npm 10.9.9。首次安装依赖：

```powershell
npm ci --ignore-scripts
npm ci --prefix apps/shell
```

| 命令 | 作用 |
|---|---|
| `npm run dev` | 启动核心工作台；普通 AI 不会自动加载 |
| `npm run dev:ai` | 使用同一开发 Store 显式启动普通 AI Host |
| `npm run dev:ai:host` | 只启动 AI Host；Shell 需另行启动 |
| `npm run dev:ui` | 只启动 Shell，要求匹配的 Host 已运行 |
| `npm run dev:ai:init` | 首次建立或明确替换 AI 项目授权集合 |
| `npm run dev:ai:doctor` | 只读诊断 AI Store、原生模块和批准目录状态 |
| `npm run build:ai-native` | 构建 Session 原生模块 |
| `node tools/build-ai-credential-native.mjs` | 构建 Credential 原生模块 |

默认开发 Store 在用户主目录下的 `.weavespace-dev/<worktree-hash>/store`。如果此前已使用自定义 Store，所有命令必须继续使用同一个 `--store` 参数。不要把正式安装版数据目录当作开发 Store，不要为了修复启动问题删除 `workspace.lock`、清空 Store、运行 `git clean` 或 `reset --hard`。

例如：

```powershell
npm run dev:ai -- --store "D:\Workspace\weavespace-dev-data"
```

### 首次 AI 项目授权（只做一次或在明确调整授权集合时）

1. 先运行 `npm run dev`，通过真实本机目录选择器添加项目。
2. 保存文档，输入 `q` 正常关闭 Host。
3. 首次使用或原生模块更新后，构建 Session 和 Credential 原生模块。
4. 在自己的交互式终端执行：

```powershell
npm run dev:ai:init -- --store "D:\Workspace\weavespace-dev-data"
```

5. 只选择确实需要 AI 访问的项目编号，输入 `APPROVE` 明确批准。不要为了省事授权所有项目。若当前不准备授权任何项目，按启动器提示选择零项目；以后需要对话时再明确授权。

之后使用相同 Store 启动：

```powershell
npm run dev:ai -- --store "D:\Workspace\weavespace-dev-data"
```

项目授权与 Provider 配置是两件独立的事：项目授权决定 AI 可以在哪些项目会话中工作；Provider 配置决定向哪个服务商发送请求。配置 Provider 不会自动扩大项目授权。

## 3. 添加服务商与模型（当前 Provider V2）

在 WeaveSpace 中打开 AI Chat 插件的设置页，进入「模型服务商」。

1. 点击「添加服务商」。
2. 填写服务商名称、协议（当前支持 OpenAI Chat Completions）和 HTTPS Base URL。
3. 在服务商下添加一个或多个模型，填写供应商提供的 Model ID 和展示名称；也可使用「获取模型列表」发现候选，再由用户选择加入。
4. 输入该服务商的 API Key。一个服务商的多个模型共享该服务商凭据。
5. 对模型执行「测试连接」，核对真实返回结果。
6. 点击「保存配置」。严格批准模式下会出现 Windows 本机批准窗口；逐项核对请求目标与凭据操作后再批准。保存结果经 Host 读回核对后才显示成功。

Provider V2 保存成功后，新配置用于后续请求，无需重启 Host。模型列表发现与单模型连接测试是两种独立操作；获取模型列表成功不代表模型对话连接已经成功。

重要规则：

- API Key 只能在本机设置页输入，不要发送到 ChatGPT 对话、截图、GitHub Issue、CI 或日志。
- 改变 Provider 的 Base URL 后，旧地址的密钥不会自动复用；需要对新地址重新输入并批准。
- Provider、模型、密钥操作须经 Host 版本校验和批准门禁。保存未知或连接中断时，先重新读取已保存状态，不要盲目重复提交。
- 当前协议为 HTTPS + OpenAI Chat Completions + Bearer；不自动重定向，不接受工具调用或任意额外 SSE 字段。仅仅声称 OpenAI-compatible 不保证通过严格协议检查。
- 服务商可能按请求收费。请先确认服务商、模型和计费规则，使用非敏感测试文本。

## 4. 严格批准与个人信任模式

AI Provider 设置页会显示 Host 当前实际批准模式。

**严格批准模式（默认、推荐）**
- 每次模型发现、连接测试、Provider 保存均需 Windows 本机批准。
- 拒绝、取消、超时或批准窗口不可用时，不执行对应操作。
- 适合日常默认使用，也适合不完全信任所有本机插件的环境。

**个人信任模式（仅可信本机开发环境）**
- 由用户在 AI Provider 设置页主动选择并应用。
- 开启时需查看启动 WeaveSpace 的终端，按提示输入 `TRUST` 加确认码，或拒绝。
- 可以选择记住模式，或只对本次运行生效；未记住时下次启动恢复严格模式。
- 个人模式减少逐次 Windows 批准，意味着对恶意或被攻陷的同源插件少了一层独立用户确认。当前插件不是强沙箱，因此只适用于用户明确完全信任的本机插件和开发环境，不用于共享环境或正式发行。

切回严格模式可在同一设置页选择「严格批准模式」并应用；也可在启动参数中显式使用 `--approval-mode strict`。如果系统凭据库不可用、模式恢复失败或状态无法确认，应按严格模式处理，不要把未确认状态视为个人模式已安全保存。

两种模式都不会改变项目授权、会话存储、密钥地址绑定、HTTPS、禁止重定向或 DSH 关闭状态。

## 5. 会话、统计与上下文预算

- 在 AI Chat 中先选择已授权项目，再创建或选择该项目会话。会话标题、模型选择和最近会话导航均按项目/会话范围隔离。
- 会话正文属于项目数据；切换插件或停用插件不会删除它。
- 逐轮 Usage 只显示供应商实际报告且由 Host 验证、持久化的 input/output/total。供应商未返回 Usage 时显示未报告或部分统计，不伪造 0。
- 会话累计 Usage 从逐轮持久化记录派生，不另存第二份可漂移账本。
- 上下文预算显示 Host 实际发送选择算法使用的历史消息数量与 UTF-8 字节数，按最近历史优先截断。它不是模型 Token 窗口大小，也不是剩余 Token 百分比。
- 当前没有可信的模型 context-window 元数据与 tokenizer，因此界面显示「模型 Token 窗口：未提供」，不推算剩余 Token。

## 6. 故障诊断与恢复

遇到 AI Host 不可用、配置状态不明或模型未显示：

1. 保存工作台文档，正常关闭启动终端中的 Host；不要强制结束其它进程。
2. 用原 Store 和端口执行 `npm run dev:ai:doctor`（自定义 Store 时附加同一个 `--store` 参数）。
3. 如果诊断提示原生模块缺失，再构建相应原生模块；不要为了试错清空 Store 或删除凭据。
4. Provider V2 保存结果未知时，重新打开 Provider 设置并读取已保存配置；不要自动重发保存操作。
5. 若凭据状态无法确认，保留现场和脱敏诊断，避免删除或覆盖旧凭据。

诊断输出只提供 Store 类型、授权数量、原生模块状态及已批准目录验证状态/模型数量。不要提交完整本机路径、API Key、会话正文、项目文件或未经脱敏的日志。

## 7. 当前不支持的能力

- 自动读取项目文件、文件夹、选区、附件或索引。
- 将项目文件作为模型上下文自动上传。
- 工具调用、Shell、任意文件写入、Agent loop。
- DSH Agent 执行；当前明确关闭。
- Responses API、非流式供应商接口、自定义认证头、自动重定向。
- 可信模型 Token 窗口余量计算。

如果供应商协议不匹配，应保留失败码和脱敏证据，单独评估适配，不要放宽通用解析器来“让它通过”。

## 8. 真实供应商最小验收（用户本机完成）

CI 使用合成 Provider 和隔离凭据，不会接触用户真实 API Key，也不等于真实供应商账单验证。最终候选交付后，用户只需在原开发 Store 完成一次最小闭环，不需要重做 V0.1 的 97 项人工清单：

| 编号 | 操作 | 验收 |
|---|---|---|
| REAL-01 | 添加一个真实 Provider、一个模型、输入 Key 并保存 | 本机批准完成，密钥不泄露 |
| REAL-02 | 测试连接并发送一条非敏感文本 | 真实 SSE 完成，回复正常 |
| REAL-03 | 在同一项目继续第二轮，刷新或重启后打开同一会话 | 历史与统计可恢复，无重复追加 |
| REAL-04 | 在响应期间停止一次请求 | 停止有界，未完成回复不冒充已确认 |
| REAL-05 | 观察一次正常拒绝/网络错误（若自然发生） | 明确失败，不伪造成功，不泄露密钥 |
| REAL-06 | 核对严格/个人模式的实际本机行为 | 仅使用用户信任的插件；严格模式可恢复 |
| REAL-07 | 核查未授权项目和 DSH | 未授权操作被拒，DSH 仍关闭 |

不要为了制造失败而消耗大量 API 额度。无法安全触发的错误场景标为 NOT_RUN，不用合成测试冒充真实验证。

## 9. 版本与更新边界

当前 AI-UX-08 是个人开发候选的独立最终验收分支，不是正式 release。只有最终报告给出完整固定 SHA 且用户明确同意后，才执行对应更新步骤。更新前先保存文档、未提交草稿和当前 HEAD；在原工作目录更新，不要重 clone 到另一个默认 Store，不要执行 `reset --hard`、`clean`、删除锁或清空 Store。

正式发布、preview/stable 通道和 DSH 启用均不属于本阶段。