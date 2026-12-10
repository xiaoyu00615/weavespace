# WeaveSpace V0.1 使用与研发入口

本仓库已经是持续开发中的真实软件项目，不再是 2026-11-10 的 F0 空白架构启动包。不要重新解压初始化仓库、重建 main 或照搬旧的首次开仓步骤。

## 如果你是使用者

1. 阅读根目录 [README](README.md) 与 [V0.1 基线](docs/00_基线状态与裁决.md)。
2. 先完成 GitHub Issue #6 的 Windows 隔离本机验收：<https://github.com/xiaoyu00615/weavespace/issues/6>。
3. 本地安装/更新方式以 [docs/09](docs/09_本地启动与版本更新.md) 为准。当前远端 preview 尚未指向 V0.1 固定候选，不要直接用正式 preview 通道安装该候选。
4. 配置普通 AI Chat 前，阅读 [docs/08 AI Chat 配置与启动](docs/08_AI%20Chat%20配置与启动.md)。API Key 只在本机 UI 输入并由 Windows Credential Manager 管理。
5. V0.1 不启用 DSH Agent，不允许 AI 自动读取或修改项目文件。

## 如果你是研发协作者

1. 先读 [文档总索引](docs/README.md)、[研发协作手册](docs/41_研发协作与任务交接手册.md)、[产品范围](docs/01_产品范围与场景.md)、[总体架构](docs/02_总体架构.md)。
2. 先核对 `git status`、当前分支、HEAD 和远端 main；不要覆盖已有工作区。
3. 从最新 main 建立独立任务分支；先读相关模块和已有测试，再写任务书、验收矩阵。
4. 以固定 SHA 实施最小改动，保留首次失败；CI 通过后进行独立源码/日志复审。
5. 只有验收证据完整且符合主线范围，才提交 PR 合入 main。禁止直接 force-push、降低断言或把 NOT_RUN 写成 PASS。

## Windows 开发环境

当前 CI 固定 Node.js v22.23.5。开发/构建还需要 Git、npm 和 Windows 原生模块所需的 MSVC Build Tools / MSBuild 环境。依赖安装、开发命令和更新器操作以各 app 的 package.json 与 docs/09 为准；不要猜测运行参数。

## 状态规则

- `PASS`：实际执行且证据满足判据。
- `FAIL`：实际执行且未满足判据；保留首次失败。
- `BLOCKED`：因环境、权限或前置条件不能继续。
- `NOT_RUN`：没有执行，不得计入通过。
- `DEFERRED`：明确移入后续版本，不属于当前版本验收。

当前本机验收、真实供应商 API 验收和正式发布均未全部完成。完整状态以 docs/43 和 GitHub CI 原始记录为准。