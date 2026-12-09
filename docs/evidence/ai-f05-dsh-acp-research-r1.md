# AI-F05 DSH ACP 接入研究 R1

状态：RESEARCH_ONLY；不启用 Agent、不改主程序运行行为、不合并 main。

## 1. 本轮结论

1. 第一版继续按已确认范围发布：核心工作台 + 普通 AI 对话；DSH Agent 关闭。
2. WeaveSpace 后续接入 DSH，优先评估官方 `dsh --profile acp`（标准 ACP v1、JSON-RPC stdio），不要把当前 SDK 探针误称为 ACP 验收。
3. DSH 自带的 Windows sandbox 不是整个 Agent 运行时的安全边界：它主要限制子进程写入，读取仍沿用宿主权限，官方标注为 partial；`dsh-fs-sandbox` 也是可信进程内的变更围栏，读取不受限。
4. DSH 官方明确说明项目仍是 experimental developer-preview、未经过安全审计、不得视为 secure 或 production-ready。即使外层隔离通过，也不能把 DSH 本身宣称为已审计或无风险。
5. 因此，生产接入必须先解决整个 DSH 进程的运行边界。优先使用一次性 VM / microVM / 受控容器或远程执行器，只暴露一个临时工作区；不能把 DSH 自身的 Windows ACL sandbox 当成替代品。
6. R5 只验证了 SDK stdio 运行路径，不代表 ACP 端点已经测试。ACP 还需要单独做精确版本、真实启动、路径兼容和会话生命周期验收。

## 2. 固定版本与 WeaveSpace 现有证据

### 上游版本

- DSH 上游固定版本：`0.2.3-alpha.4`
- 对应上游提交：`da0d9842537f4ce472691d53ad9467eaa5a0b0a8`
- 官方仓库：`https://github.com/deepseek-ai/deepseek-harness`

### WeaveSpace R5

- 基线：`8403e5a4f1dae0e21e4815e344697fc2088c7d9a`
- R5 报告：`docs/evidence/ai-f05-isolated-runtime-r5/decision.md`
- R5 结论：`BLOCKED`，不允许将该候选转为生产运行。
- 实测路径：`@deepseek-ai/dsh-sdk-client` + `DeepSeekHarness`，profile 为 `sdk-minimal`，通过 stdio JSON-RPC 驱动；探针方法包括 `initialize`、`session/prompt`、`session/wait`、`shutdown`。
- 运行条件：Windows Node `v24.22.3`、固定 DSH `0.2.3-alpha.4`、本地 mock 模型、合成工作区、AppContainer / 单进程限制；诊断 patch 禁用文件工具、Bash/PowerShell、Terminal/PTY，并把 sandbox policy 设为 read-only。
- 正向控制：不受限 DSH 正向调用返回合成回复并完成 turn；隔离与 Host IPC 正负控制通过。
- 首个真实运行阻断：受限环境内，Node 对获准的 DSH CLI 文件执行 `realpath` / `realpathSync.native` 返回 `EPERM`；普通读取和 stat 可成功；访问卷根/祖先也被拒绝。实际 SDK RPC gate 因启动路径检查失败未执行。
- 清理：进程数归零、临时夹具清理成功。
- 严禁：给宿主卷根或祖先授予权限、改成词法路径伪装规范路径、全局 patch Node、以合成 probe 冒充 DSH 运行成功。

**协议纠正：** R5 的实际运行器是 DSH SDK JSON-RPC，不是官方 ACP server。官方 ACP 端点 `dsh --profile acp` 尚未在 WeaveSpace 的 Windows 隔离验收中单独启动；不能声称 ACP 已通过，也不能声称 ACP 已失败。

## 3. 上游架构研究

### 3.1 官方启动与 Profile

DSH 的 `dsh` 是官方 Node 应用启动入口；SDK 和 ACP 是不同 Profile，不是同一个协议入口：

- `dsh --profile sdk` / `sdk-minimal`：DSH SDK JSON-RPC stdio。
- `dsh --profile acp`：标准 ACP v1 JSON-RPC stdio。
- ACP profile 由 `dsh-base` 加 `dsh-acp-app` 组成。
- Profile 是按顺序叠加的插件 Bundle、profile patch、home patch 和 CLI overlay；最后配置会决定实际加载哪些服务与工具。

不能只根据 profile 名称判断安全性，必须审计最终组合后的完整插件清单和配置。

### 3.2 ACP 的价值与边界

官方 `@deepseek-ai/dsh-acp` 是面向程序化客户端的 automation-only ACP server，适合外部 Agent 控制器。它提供：

- `initialize`、`session/new`、`session/list`、`session/resume`、`session/close`；
- `session/prompt`、`session/cancel` / `$/cancel_request`；
- `session/update` 语义更新；
- `session/set_config_option`；
- `session/request_permission` 一次性允许/拒绝；
- 单连接多会话；每个会话有独立的 prompt slot、更新队列和关闭流程。

相比当前 SDK 探针，ACP 的标准化会话取消、权限请求和会话级关闭更适合 WeaveSpace 插件 UI。它不提供 DSH 专属 UI 卡片、计划、终端视图、命令或交互式 elicitation；这些不应被误认为 ACP 的功能。

**安全边界：**

- ACP `authenticate` 当前是 no-op，服务器不要求身份验证；因此只允许 Host 创建的私有 stdio 子进程，绝不把 ACP stdio 桥接成公开 TCP/HTTP 端口。
- `session/new` 接收 workspace `cwd`，也可接收 stdio / HTTP MCP server 声明。
- stdio MCP 声明包含命令、参数、环境变量；HTTP MCP 声明包含 URL 和 headers。协议校验格式不等于业务 allowlist。
- Renderer 不得提交原始 `mcpServers`、任意命令、环境变量、URL 或 headers。Host 必须自行构造固定的空 MCP 列表，或从受审计 allowlist 中选择。
- ACP profile 的工具能力由 DSH Profile 决定。ACP 不暴露终端 UI，不代表 Agent 内部没有 PowerShell、文件工具、插件或 MCP 能力。

### 3.3 DSH 自带 Windows Sandbox 的真实保证

官方 `@deepseek-ai/dsh-sandbox-windows-acl` 使用 WRITE_RESTRICTED token、能力 SID、NTFS ACL 和 Low integrity 标记，主要限制子进程的写入/删除：

- `read-only` 不授予显式写权限；
- `workspace-write` 只授权 workspace 与独立私有 temp 的写入；
- 任何 Win32 授权准备失败时拒绝启动，不静默退化为无隔离执行；
- 但官方将其标为 `partial`：读取仍使用调用者的 ambient access；NTFS hard-link 可形成路径别名；其他 AppContainer 工具写入的 ACL 目录可能无法被 Low-integrity 子进程读取；
- 不限制网络、进程可见性、设备、凭据或整个 DSH 主进程。

官方 `@deepseek-ai/dsh-fs-sandbox` 只在可信代码内约束文件写入、编辑、删除和移动；读取保持本地文件系统原有行为。官方文档明确指出它不是内核边界。

因此：这些能力可以作为 VM/容器内部的纵深防御，但不能作为 WeaveSpace Host 与不可信 Agent 之间的唯一隔离边界。

### 3.4 官方安全声明

DSH 的 `SAFETY.md` 明确说明：

- 项目是 experimental developer-preview；
- 尚未经过 security audit；
- 不应视为 secure 或 production-ready；
- 可执行模型生成的代码/命令、加载第三方插件，并访问可提供给它的网络、进程、凭据和文件；
- sandbox、approval、permission controls 只能降低风险，不能保证隔离或防止损害；
- 不应把 DSH 当作不可信工作负载的唯一安全控制；建议最小权限和 disposable VM / container / dedicated environment。

这是一条上游自己的限制，不能由 WeaveSpace 的 CI 通过来消除。

## 4. 对 WeaveSpace 的建议架构

### 推荐：Host 控制面 + 外部 DSH 执行面

- **WeaveSpace Host**：拥有用户身份、项目身份、权限决策、凭据、会话映射、审批 UI、审计日志和生命周期。
- **DSH Worker**：作为独立子进程运行于一次性 VM / microVM / 受控容器 / 远程执行环境；只获得一个临时工作区副本及最小必要依赖。
- **通信**：优先采用官方 ACP stdio；stdin/stdout 只承载 ACP JSON-RPC，stderr 单独采集。ACP 进程不监听公网或局域网端口。
- **会话映射**：Host 生成内部 project/session/run ID；Renderer 不得伪造或覆盖这些身份。
- **MCP**：第一阶段完全不挂载 MCP。后续每个 MCP server 单独审核其命令、参数、环境、网络目的地和凭据范围。
- **权限**：初期仅提供明确的只读/工作区写入策略；禁止升级到 `danger-full-access`。Host 不得把“用户点击允许”转成永久授权。
- **文件**：Agent 先在隔离副本中工作；通过 Host 的显式 diff/patch 或受控同步流程回传。不得直接挂载整个用户主目录或仓库父目录。
- **凭据**：不把真实 API Key 写入 DSH profile、MCP env、工作区、命令行或日志。后续评估 DSH 自定义 LLM Adapter 通过私有 Host broker 取用模型服务。
- **插件**：不允许 Agent 自行安装/更新第三方插件；Profile 与插件版本固定、哈希记录、签名/来源审计。

### 模型凭据桥接

WeaveSpace 已有 Host 侧候选 `createAgentModelPort`，但它尚未连接到 DSH。上游提供 LLM Adapter 注册接口，允许通过 `ctx.llm.registerAdapter()` 注册 provider route。后续可评估一个独立 DSH Adapter，把请求通过私有、受限 IPC 交给 WeaveSpace Host model broker：

- 不把 Key 传入 DSH Worker；
- Host 固定 actor/project/session/run/profile 身份；
- 每次调用重新检查权限、取消信号、请求大小和重放；
- Adapter 只暴露一个被 Host 授权的模型 route，不允许 DSH 自选任意 provider；
- 此项属于独立开发与验收，不是当前已有能力。

## 5. 下一轮验收任务：ACP 独立可行性（不接生产）

从 R5 固定 SHA 派生新的实验分支；固定上游 DSH `0.2.3-alpha.4` 与提交 `da0d984...`。不得修改 R5 原始证据，不触碰 main。

### A. 协议正向控制（普通 Windows 用户 token）

- 启动真实 `dsh --profile acp`，只使用本地 mock model；
- stdio 初始化、`session/new`、`session/prompt`、`session/update`、`session/cancel`、`session/close`；
- 两个会话并发与隔离；一个会话关闭不得影响另一个；
- stdout 不得出现日志或非 JSON-RPC 内容；stderr 单独记录；
- 不连接真实项目、不使用真实 Key、不挂载 MCP。

### B. 与 R5 相同的 AppContainer 路径对照

- 使用与 R5 相同的临时目录、身份、Node 版本和单进程约束；
- 先测 DSH ACP workspace 初始化、规范路径解析、session persistence 路径；
- 单独记录 `stat`、read、JS realpath、native realpath、ancestor access；
- 不授予卷根/祖先 ACL，不 patch Node，不回退词法路径；
- 如果在 workspace canonicalization 阶段失败，记录首个失败点并停止后续 ACP 请求，不把未执行的 RPC 判为失败；
- 无论成功失败，都必须证明进程归零、Profile/fixture 清理成功、宿主策略未改变。

### C. 安全审计

- 实际 Profile 展开后的插件与工具清单；
- 是否存在任意 shell、文件读取、MCP、插件安装、网络和 credential 路径；
- `danger-full-access` 与权限升级路径是否能被禁用；
- session/project 身份是否由 Host 固定；
- 取消、关闭、异常退出、重复 request、迟到响应和子进程清理；
- 网络出口和宿主文件读取负向测试；
- 任何一项无法证明都保持 BLOCKED。

## 6. 排期建议

| 阶段 | 工作 | 完成判据 |
|---|---|---|
| R1（本轮） | 上游协议、Profile、sandbox、安全声明审计 | 本文档；无生产改动 |
| R2 | 官方 ACP stdio 普通 Windows 正向控制 | 精确版本真实 ACP 会话闭环 |
| R3 | ACP + AppContainer 路径兼容性与失败定位 | 固定 SHA 证据；不放宽宿主权限 |
| R4 | Profile / MCP / 插件 / shell / 文件 / 网络权限审计 | 完整能力矩阵与负向测试 |
| R5 | VM/容器/远程隔离方案可行性 | 可重复销毁的独立执行环境及安全验收 |
| R6 | Host model broker Adapter 与会话映射 | 凭据不进入 Worker，权限可撤销 |
| R7 | WeaveSpace DSH 插件 UI、审批与文件回传 | 浏览器端完整流程、审计记录、恢复/取消 |
| R8 | 独立安全复审与发布候选 | 同一 SHA 全套测试通过；明确的风险接受记录 |

R2–R8 是顺序阶段，不承诺日历日期；若 R2/R3 或 R5 阻塞，后续阶段停止，不通过扩大权限硬推。

## 7. 上游原始资料

所有上游源码与文档固定在 `da0d9842537f4ce472691d53ad9467eaa5a0b0a8`，避免引用浮动 master：

- Safety: https://github.com/deepseek-ai/deepseek-harness/blob/da0d9842537f4ce472691d53ad9467eaa5a0b0a8/SAFETY.md
- CLI and profiles: https://github.com/deepseek-ai/deepseek-harness/blob/da0d9842537f4ce472691d53ad9467eaa5a0b0a8/apps/cli/README.md
- ACP contract: https://github.com/deepseek-ai/deepseek-harness/blob/da0d9842537f4ce472691d53ad9467eaa5a0b0a8/packages/acp/acp/README.md
- ACP profile: https://github.com/deepseek-ai/deepseek-harness/blob/da0d9842537f4ce472691d53ad9467eaa5a0b0a8/packages/bundle/acp-app/cordis.patch.yml
- Base profile: https://github.com/deepseek-ai/deepseek-harness/blob/da0d9842537f4ce472691d53ad9467eaa5a0b0a8/packages/bundle/base/cordis.patch.yml
- Process sandbox: https://github.com/deepseek-ai/deepseek-harness/blob/da0d9842537f4ce472691d53ad9467eaa5a0b0a8/packages/sandbox/sandbox/README.md
- Windows ACL sandbox: https://github.com/deepseek-ai/deepseek-harness/blob/da0d9842537f4ce472691d53ad9467eaa5a0b0a8/packages/sandbox/sandbox-windows-acl/README.md
- Sandboxed filesystem: https://github.com/deepseek-ai/deepseek-harness/blob/da0d9842537f4ce472691d53ad9467eaa5a0b0a8/packages/fs/fs-sandbox/README.md
- LLM Adapter extension: https://github.com/deepseek-ai/deepseek-harness/blob/da0d9842537f4ce472691d53ad9467eaa5a0b0a8/docs/cookbook/adding-an-llm-adapter.md

