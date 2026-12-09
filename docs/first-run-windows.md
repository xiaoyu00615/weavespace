# Windows 本机启动

本入口用于在 Windows 上启动当前 WeaveSpace 工作台，方便进行真实本机验收。它使用现有 Host 和 Vite Shell，不引入 Electron/Tauri，也不改写项目文件处理逻辑。

> 这是仓库工作树的本机启动器，不是安装包或自动更新器。发布安装包仍是独立的发行阶段。

## 前置条件

- Windows 10/11。
- Node.js 22.18.0 或更新版本。
- 已安装根目录和 Shell 依赖。
- `Workspace Store` 目录已存在。它存放工作区授权配置和 Host 的本机状态，不应放进 Git 仓库。
- 首次启动若缺少 AI 原生模块，启动器会执行 `npm run build:ai-native`；这需要可用的 Windows C++ Build Tools。

如果依赖尚未安装，在仓库根目录执行：

```powershell
npm ci
npm ci --prefix apps/shell
```

## 启动

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File tools/run-local.ps1 -WorkspaceStore "D:\WeaveSpace\data"
```

启动器会：

1. 检查 Node、依赖、AI 原生模块和端口。
2. 以 `--workspace-store` 托管模式启动 Host。
3. 启动 Vite Shell，并等待两个 HTTP 入口健康。
4. 打开默认浏览器访问 `http://127.0.0.1:5178/`。
5. 在当前终端持续监控两个进程；按 `Ctrl+C` 只关闭本启动器创建的进程树。

Host API 监听 `127.0.0.1:5177`，Shell 监听 `127.0.0.1:5178`。端口已被占用时会停止，不会杀掉现有进程。

## 首次配置普通 AI

如果 Host 启动时没有找到 `ai-host.json`，核心工作台仍会启动，但 AI Chat 不会有可用模型。

1. 在工作台中启用 **AI Chat** 插件。
2. 在仓库根目录执行 `npm run configure:ai -- --store "<同一个 Workspace Store>" --list-projects`。
3. 使用列出的项目 ID 添加模型 profile；具体参数见 `ai-host-setup.md`。
4. 重启本机启动器。
5. 在 AI Chat 设置中输入 API Key 并测试连接。密钥保存在 Windows Credential Vault，不写入项目文件或仓库。

本启动器不会自动启用 AI Chat，也不会启用 DSH Agent；DSH 的 `executionEnabled` 仍保持关闭。

## 日志与故障

默认日志目录：`%LOCALAPPDATA%WeaveSpacelogs`。可通过 `-LogDirectory` 指定其他目录。

可用以下命令只做启动健康检查，检查后自动关闭本轮启动的进程：

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File tools/run-local.ps1 -WorkspaceStore "D:\WeaveSpace\data" -NoBrowser -SmokeTest
```

如果启动失败，启动器会给出对应 Host/Shell 日志路径。端口冲突需要先由你确认占用进程，再决定是否关闭；脚本不会自动处理未知进程。
