# 插件 SDK、注册与生命周期（V0.1 实现边界）

## 当前插件模型

插件是独立目录和 Manifest，按 Capability 注册到宿主。当前主要插件见 `plugins/`：markdown、plaintext、image-viewer、ai-chat、dsh-ai、workspace-summary、dock-status。

插件可提供文件 Viewer/Editor 或 UI Panel。Side Dock 和 Bottom Dock 是宿主提供的通用容器，插件提供面板内容；新增面板不应将业务 UI 固定写入 Shell 主布局。

## 插件接入规则

1. 新插件必须有唯一 ID、版本、API 兼容信息和明确的 Capability。
2. 声明 requestedPermissions 不等于获得权限；权限由 Host/Permission 根据真实项目身份判定。
3. 插件通过公开 Capability/Slot 接口与宿主交互，不直接读写用户文件。
4. 插件卸载或停用不得删除项目会话、项目文件或其他插件的数据。
5. 插件生命周期应处理重复激活、并发激活、卸载时 dirty 文档和异常清理。
6. 失败应局部收敛并保留诊断信息，不应让单个面板故障拖垮整个工作台。

## 当前限制

- 当前插件并非全部运行于独立进程；同进程插件不能宣称拥有强沙箱。
- try/catch、React Error Boundary 不是代码隔离或权限边界。
- V0.1 没有对第三方插件提供完整签名市场、热更新或强沙箱。
- 新增插件需按现有测试矩阵验证 manifest、注册、生命周期和真实浏览器 UI。

## AI 插件边界

`ai-chat` 与 `dsh-ai` 独立存在并共享标准 AI 服务。V0.1 只开放普通 Chat；DSH 保持关闭，执行能力未获批准。不得通过启用插件面板、修改配置或直接调用 Host 接口绕过安全门禁。

## 插件开发验收

- manifest schema 与 ID 冲突检查。
- capability 注册/撤销与重复激活。
- 失败隔离、清理和 dirty 文档保护。
- 插件停用/卸载后项目数据和其他插件会话不变。
- Chrome 真实工作台的面板打开、切换、布局保存与恢复。