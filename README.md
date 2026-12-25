# 织界 WeaveSpace

**产品版本：V0.1.5-rc.1（个人开发候选）**  
**产品形态：本地优先、插件化的项目与文件工作台，内置可选的普通 AI 对话。**  
**状态：2026-12-25 接管基线：main `9a9e552128ac999f4535acf69e7ad33bf5b9aafa`；T10 功能合并 `bbf9b96b14c2bca8b0e444c09776b47c3642ed3c`。T9 自动化 PASS，T10 两项反馈修复已合入；完整本机人工验收未完成。版本仍 V0.1.5-rc.1，终端默认关闭，DSH 关闭，正式发布 HOLD。**

WeaveSpace 把多个本地项目、文件编辑、工作区布局和插件面板放在同一个工作台中。核心工作台不依赖 AI 才能使用；文件访问与写入由本机 Host、项目授权和存储层管理，Shell 负责呈现与交互。

## V0.1 已纳入的产品范围

- 多项目管理、项目目录树、单文件 Quick File。
- 文档打开、标签切换、分屏、编辑、保存、冲突提示与回收区工作流。
- 工作区布局保存与恢复；灰白基础主题。
- 页面 → 功能区块 → 插件的三级贡献与目录；统一启停、导航显示/隐藏/排序、分类与搜索、卡片/列表、设置中心；工作台、诊断、回收区、插件管理及个人资料由可信随包插件贡献。通用 Side Dock 与底部 Dock 保留原能力契约。
- 编辑器行号、自适应顶部文档快选；保留原保存保护。
- 文档专属菜单、工具栏、离线帮助；Markdown、TXT、JSON 编辑工具与只读图片工具；共享撤销重做。
- 独立普通 AI Chat：项目会话、供应商与模型配置、文本与用户主动添加的受支持图片、会话统计；不自动读取项目文件。
- 独立手动 CMD / Windows PowerShell 5.1 终端插件：底部 Dock、独立 Origin、逐会话本机审批、默认关闭；不是文件系统沙箱。
- Windows 本地托管 Host、原生凭据存储和固定 SHA 版本准备/更新/回滚机制。

## V0.1 明确不包含

- DSH Agent 执行：DSH 插件保持独立、关闭，`executionEnabled=false`。
- AI 自动读取项目文件、选区、文件夹、索引或附件。
- AI 文件编辑、工具调用、Shell 执行、MCP 执行或 Agent loop。上述限制针对 AI，不禁止用户手动终端。
- 默认开启 LAN、远程访问或云存储 Provider。
- 对第三方插件提供强进程沙箱。当前插件运行隔离等级必须以实际实现为准，不能把同进程错误边界称为沙箱。

## V0.1.5 当前使用入口

[V0.1.5 个人候选交付与验收](docs/75_V0.1.5_个人候选交付与验收.md)。当前接管代码 SHA `9a9e552128ac999f4535acf69e7ad33bf5b9aafa`；[T10 证据](docs/evidence/terminal/t10-manual-acceptance-fixes.md)。按手册在原目录更新，沿用原 Store、授权与凭据。

## V0.1.2 历史使用入口

[新版设置与 AI 配置交付手册](docs/48_V0.1.2_设置中心与AI候选交付.md)。以下 V0.1.1 入口为历史基线。

## V0.1.1 历史使用入口

[个人候选交付、更新命令与限制](docs/46_V0.1.1_个人候选交付与验收.md)。V0.1 用户已体验 97 项（71 通过、26 存在问题），修复工作包与原始缺陷逐项核销分开记录。以下历史 CI 仅属于 V0.1 原始候选，不是 V0.1.1 的测试成绩。

## V0.1 历史验收状态

| 项目 | 状态 |
|---|---|
| 冻结候选自动化 CI | 通过：3 套 workflow、15/15 Job |
| P0 回归 | 2845 通过、0 失败、2 跳过、1 TODO |
| AI 专项 | 136/136 |
| 更新器契约与真实构建/回滚 | 10/10 + 3/3 |
| 安全控制、Windows ACL、发布门禁 | 通过对应 CI；详见证据索引 |
| 用户 Windows 正式安装验收 | 待执行（开发模式已人工体验） |
| 真实供应商 API Key 与对话 | 待执行 |
| 正式远端发布与批准 | HOLD |

自动化通过不等于用户电脑安装通过，也不等于真实供应商联调通过。固定 SHA、运行编号、跳过项与 TODO 见 [V0.1 验收证据索引](docs/43_V0.1_验收证据与风险清单.md)。

## 仓库路径

建议的 Windows 开发目录：`D:\Workspace\projects\weavespace`（可自定义）。该路径是本地示例，不是固定安装目录。

## 从这里开始

- [文档总索引](docs/README.md)
- [V0.1 产品基线与状态](docs/00_基线状态与裁决.md)
- [Windows 本地启动与更新](docs/09_本地启动与版本更新.md)
- [普通 AI Chat 配置](docs/08_AI%20Chat%20配置与启动.md)
- [研发协作手册](docs/41_研发协作与任务交接手册.md)
- [后续版本路线图](docs/42_后续版本路线图.md)
- [本机验收任务 Issue #6](https://github.com/xiaoyu00615/weavespace/issues/6)

## 仓库结构

- `apps/shell`：React/Vite 工作台界面。
- `apps/terminal`：独立终端界面。
- `apps/server`：本机 Host、项目授权、资源与会话服务。
- `packages`：contracts、command、permission、storage、document、plugin-runtime、project-registry、AI 与 observability 等基础模块。
- `plugins`：markdown、plaintext、json-tools、image-viewer、ai-chat、dsh-ai、workspace-summary、dock-status 等插件。
- `tools/release`：独立版本准备、启动、更新与回滚控制面。
- `tests`：契约、单元、集成、真实浏览器与 Windows 专项测试。
- `docs/evidence`：历史原始证据与验收归档。

## 研发基线

历史 V0.1 首版代码基线：`a46ce0754e751e0ba5707832e03a463e627c5538`（`wip/rel-final-04d-r2-unified-candidate`）。主线整理从该固定候选开始，保留其 673 个祖先提交，不重写历史。后续 04E 存储/迁移增强分支不属于本次 V0.1 候选，不自动并入。

**正式发布保持 HOLD。** 不要把 `preview` / `stable` 通道、Git tag 或远端发布引用指向本候选，除非完成本机验收、真实 API 验收、最终审查并获得明确发布批准。