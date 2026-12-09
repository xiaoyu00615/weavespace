# WeaveSpace AI Host 配置

AI 普通对话只在 Windows 托管模式启用。Host 从当前 `--workspace-store` 目录中的 `ai-host.json` 读取可信配置；不再依赖把整段 JSON 塞进 `WS_AI_HOST_CONFIG` 环境变量。

## 1. 查看可授权项目

在仓库根目录运行：

```powershell
npm run configure:ai -- --store "D:\WeaveSpace\data" --list-projects
```

将 `D:\WeaveSpace\data` 替换为启动 Host 时传给 `--workspace-store` 的同一个目录。命令只显示项目 ID 和名称，不打印绝对路径或根身份令牌。

## 2. 添加一个模型配置并明确授权项目

下面以 DeepSeek 的 OpenAI-compatible Chat Completions 接口为例：

```powershell
npm run configure:ai -- --store "D:\WeaveSpace\data" --project "project-id" --profile-id "deepseek" --label "DeepSeek" --model "deepseek-chat" --endpoint "https://api.deepseek.com/v1/chat/completions"
```

- `--project` 必须是上一步列出的项目 ID。只有明确指定的项目会进入 AI 授权列表。
- `--endpoint` 必须是 HTTPS 的 OpenAI-compatible `/chat/completions` 地址。
- 同一个 profile ID 不允许悄悄更换 endpoint；请使用新的 profile ID，避免错误复用旧凭据。
- 项目根身份发生变化时，工具拒绝自动重新授权。必须先人工审查旧授权再处理。

可用相同命令添加其他兼容服务，例如 OpenAI；每次可增加一个 profile。配置写入 `ai-host.json`，采用同目录临时文件、flush 和 rename。无效或未来版本配置不会被自动覆盖。

## 3. 设置 API Key

1. 重启 WeaveSpace Host，使新的 `ai-host.json` 生效。
2. 在插件管理中启用 AI Chat。
3. 打开 AI Chat 的设置，为选定的模型 profile 输入 API Key，并测试连接。

API Key 不写入 `ai-host.json`，也不写入项目目录；它通过独立 Windows Credential Vault 保存。配置文件只保存 profile 元数据和被明确授权项目的身份。

## 4. 当前边界

- AI Host 仅在 Windows 托管模式启用；Legacy / 静态 Multi 模式不会加载 AI 原生模块。
- 配置在 Host 启动时读取；修改后需要重启 Host。
- 新增项目不会自动获得 AI 访问权限，需明确执行配置命令。
- 此配置仅启用普通模型对话，不启用 DSH Agent、ACP 或工具执行。
