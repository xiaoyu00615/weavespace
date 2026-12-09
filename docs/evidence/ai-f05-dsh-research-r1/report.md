# AI-F05 DSH 安全接入研究 R1

**研究对象**：DeepSeek Harness（DSH）  
**固定版本**：`dsh-v0.2.3-alpha.4` / npm package version `0.2.3-alpha.4`  
**源码基准**：官方仓库 tag [dsh-v0.2.3-alpha.4](https://github.com/deepseek-ai/deepseek-harness/tree/dsh-v0.2.3-alpha.4)  
**研究性质**：只读源码与官方文档审查；不修改 DSH、不改变 WeaveSpace 生产权限、不启用 Agent。  
**结论状态**：研究结论可用于后续方案比较；R5 生产隔离门仍为 BLOCKED。

---

## 1. 执行摘要

DSH 适合作为 WeaveSpace 的 Agent 运行框架候选：它提供独立 Node 子进程、Cordis 插件组合、Session、Agent Loop、工具注册、子 Agent、持久化和双向 JSON-RPC SDK。WeaveSpace 不必重新实现 Agent Loop，可以把 DSH 当作可替换的 Agent Runtime，再通过一个受限桥接层调用 WeaveSpace Host 的类型化能力。

但“采用 DSH”不等于“自动获得安全沙箱”。本次审查发现四个必须正视的事实：

1. **SDK 是独立子进程协议，不是嵌入式安全边界。** TypeScript SDK 通过 stdio JSON-RPC 驱动 DSH 子进程；进程环境、生命周期、会话隔离和权限 UI 仍由宿主负责。
2. **Windows 本地 Sandbox 明确只达到 partial。** 它限制部分写入，不限制读取、网络和进程可见性；NTFS hard link 仍是边界例外。不能把 Windows 的 `workspace-write` 描述成完整文件系统沙箱。
3. **名字带 minimal 的 SDK profile 不是安全 profile。** 官方 `sdk-minimal` 明确使用 `danger-full-access`，并启用持久 Bash / PowerShell。不能因为工具数量少就认为权限小。
4. **SDK 没有单次运行 cancel RPC。** 当前协议没有 `session/cancel` 或 `session/close`；客户端取消运行需要关闭整个 Runtime 进程。若多个聊天会话共用一个进程，取消一个会话可能影响其它会话。

结合 WeaveSpace 的实际 AppContainer 试验，当前固定 DSH 版本在获准路径上能够 stat/read，但 JS/native realpath 均返回 EPERM；路径门禁因此提前停止，真实 RPC 尚未执行。R5 已经明确禁止扩大卷根权限、用词法路径替代真实路径或全局 patch Node。

**建议：首版继续只交付核心工作台和普通 AI Chat；DSH Agent 保持独立插件且 executionEnabled=false。** DSH 继续作为后续可选 Agent Runtime 研究，不为赶进度降低隔离要求，也不以自研 Agent 替代它。

## 2. DSH 的实际结构与可复用能力

### 2.1 它是什么

固定版本源码显示，DSH 并非一个单体模型调用函数，而是由 Cordis 管理的插件组合：

- Agent / Agent Loop：模型驱动的工具循环。
- Session：消息、事件、子 Agent 关系与历史。
- Tool Registry：工具定义、参数、执行与结果。
- Permission / Approval：工具权限决策和操作级审批。
- Subagent：进程内子 Agent 和任务委派。
- Persistence：Session 历史持久化。
- MCP / Plugin Manager：外部工具服务和插件扩展。
- Sandbox / Subprocess：命令执行与进程管理。
- SDK App / JSON-RPC Server：把 Runtime 暴露给外部宿主。

因此，WeaveSpace 可以复用它的 Agent Loop、Session、Tool Registry 和审批流程；WeaveSpace 仍应保留项目身份、文件权限、事务写入和用户确认的最终权威。

### 2.2 官方 TypeScript SDK 的运行方式

官方包：

- `@deepseek-ai/dsh-sdk-client`
- `@deepseek-ai/dsh-sdk-protocol`
- Runtime 包 `@deepseek-ai/dsh`

`DeepSeekHarness` 在首次使用时启动一个独立 Node 子进程，并通过 stdio 交换换行分帧的 JSON-RPC 2.0 消息。SDK 自己负责启动、请求、通知接收和关闭时回收子进程。

主要能力：

| 能力 | 当前协议 / SDK 入口 | 对 WeaveSpace 的意义 |
|---|---|---|
| 启动与能力握手 | `initialize` | 验证 Runtime、模型路由和配置 |
| 普通提示 | `session/prompt` | 普通聊天输入，返回持久入队回执 |
| 命令/查询 | `session/query` | DSH 原生命令入口；不应把普通文本误当命令 |
| 等待 | `session/wait` | 等待根 Session 与正在推进的受管子任务完成 |
| 恢复 | `session/resume` | 从 DSH_HOME 恢复精确 Session |
| 工作目录 | `session/working-directory/get/set` | 需要由 Host 固定或校验，不能让模型任意切换项目 |
| 运行审批 | `approval/request` | 宿主可以提供一次性操作审批 |
| 用户问题 | `user-question/ask` | 可以接入 WeaveSpace 的确认 UI |
| 生命周期 | `session.event` / `session.status` | 映射 Agent 状态和进度 |
| 关闭 | `shutdown` | 关闭 Runtime，不等于单个会话取消 |

官方 SDK 文档：

- [SDK Client README](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.3-alpha.4/packages/sdk/client/README.md)
- [SDK Client implementation](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.3-alpha.4/packages/sdk/client/src/api.ts)
- [Wire protocol README](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.3-alpha.4/packages/sdk/protocol/README.md)
- [Wire protocol types](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.3-alpha.4/packages/sdk/protocol/src/types.ts)

### 2.3 SDK 的集成约束

**Runtime 版本必须锁定。** SDK Client 与 `@deepseek-ai/dsh` 使用同版本依赖。WeaveSpace 必须固定 DSH runtime、SDK Client 和 protocol 的版本，不能混用 master 文档、其它 alpha 或 Desktop 当前安装版本。

**TypeScript SDK 不负责发现打包后的 Runtime。** 官方 Client 文档明确说明，它会解析同版本 npm package 的 DSH 可执行入口，或使用调用方提供的 `dshBin`；没有 TypeScript bundled-runtime discovery。若未来做安装包，需要显式把 Runtime 与依赖纳入发行物并验证其路径。

**SDK 子进程环境默认值得注意。** 如果没有传 `env`，Client 会在启动时读取父进程 `process.env`；如果传入 `env`，该对象会完整替换父环境。SDK Client 不会自动调用 DSH Subprocess 的凭据清理函数。官方 Subprocess 包提供 `scrubbedParentEnv()`，专门移除凭据形态变量和 `DSH_*`，供 SDK 等自管子进程的传输复用。后续集成应显式传入经清理的环境，再只补充白名单变量，不能直接继承 Host 的全部环境。

参考：

- [Client launch implementation](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.3-alpha.4/packages/sdk/client/src/launch.ts)
- [Subprocess environment scrubbing](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.3-alpha.4/packages/subprocess/subprocess/src/index.ts)

## 3. SDK 协议与 WeaveSpace 适配影响

### 3.1 审批是一次性工具调用，不是项目授权

`approval/request` 携带 Session、toolName、可选 callId 和 reason。宿主答复：

- `allowed-once`：只批准本次操作。
- `rejected`：拒绝。
- `cancelled`：审批被取消。

SDK 的审批桥接不会自动改变 Session 的 permission mode。启用 `approvalRequests: true` 后，宿主必须在 Runtime 启动前注册请求处理器；处理器缺失、响应无效、传输断开或 Runtime 关闭时应 fail closed。

这适合把 DSH 的工具审批接到 WeaveSpace 的审批 UI，但不能替代 Host 对 projectId、rootToken、资源身份和具体命令的授权检查。

### 3.2 普通提示的完成语义不是“这条输入的独占答案”

`session/prompt` 返回的是消息入队回执，不是模型答案。高级 `run()` 观察从回执到下一次 whole-agent idle 的活动区间；官方文档说明这个区间可能包含 steering、其它排队输入或其它重叠工作。

因此后续适配必须：
- 对同一 WeaveSpace chat session 串行化输入；
- 用 Session event 和消息 receipt 建立事件映射；
- 不把“最近一条 assistant 文本”简单认定为某条请求的独占答案；
- 对同一个 DSH Runtime 中多个 Session 的通知按 sessionId 过滤。

### 3.3 事件是 Runtime 级广播

协议的 `session.event` 会发出 Runtime 中每个 Session 的事件，而不只 SDK 当前调用的 Session。宿主必须按根 Session 和受管子 Session 的 lineage 过滤，不能把其它项目或会话的事件发送给当前 UI。

### 3.4 当前没有单次运行取消 RPC

固定版本协议方法表中没有 `session/cancel` 或 `session/close`。Client README 明确说明：RPC 超时或 observer 失败只停止本地等待，不会停止 Runtime 工作；真正停止工作需要关闭整个 Harness 进程。

这会影响进程拓扑：
- 若一个 Runtime 进程服务多个用户会话，取消一个会话可能只能关闭整个 Runtime；
- 若需要可靠的单会话取消，需考虑每个活动会话独立 Runtime 进程，或等上游提供真正的 per-session cancellation；
- 关闭后需验证进程树退出，再从持久化 Session 恢复；
- 不能把 UI 的“停止生成”按钮实现为仅停止前端等待。

参考：[Client limitations](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.3-alpha.4/packages/sdk/client/README.md#known-limitations-and-deferred-work) 和 [Protocol limitations](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.3-alpha.4/packages/sdk/protocol/README.md#known-limitations-and-deferred-work)。

## 4. Profile 审计：不要把 minimal 当成安全

### 4.1 标准 sdk profile

官方 `sdk` profile 基于 `dsh-base`，具有较完整的工具和插件能力，包括：
- read / write / edit 文件工具；
- plugin_manager；
- MCP Manager；
- schedule、skill、subagent 等功能；
- 可能通过插件安装或 MCP 配置继续扩展工具面。

`plugin_manager` 的每个动作都需要 full access 或该次操作审批。profile 的补丁是启动时加载，修改后需要重启 Runtime。标准 SDK profile 不是最小权限配置。

### 4.2 sdk-minimal profile

`sdk-minimal` 是独立、较小的开发者 Runtime 组合，但官方 README 和实际 patch 明确将 sandbox policy 设为 `danger-full-access`，并加载 Windows PowerShell / POSIX Bash 持久终端。它允许 shell 修改进程可访问的任何路径。

因此：
- 不得将 `sdk-minimal` 直接作为生产安全 profile；
- 不得因其不含标准插件管理器就宣称它更安全；
- 若后续使用它，只能在已经隔离的 disposable workspace / OS sandbox 内进行研究验证；
- 生产 profile 必须逐项列出工具，不允许默认加载 shell、文件写入、plugin manager 或未审查 MCP。

参考：[sdk-minimal README](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.3-alpha.4/packages/bundle/sdk-minimal/README.md) 与 [sdk-minimal composition](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.3-alpha.4/packages/bundle/sdk-minimal/cordis.patch.yml)。

## 5. Sandbox 审计：平台差异与保证边界

### 5.1 DSH 的 Sandbox 是文件效果策略，不是完整 OS 沙箱

官方 Sandbox 文档把它定义为 same-world confinement：子进程仍共享宿主 kernel 和 filesystem。它管理 read-only、workspace-write、danger-full-access 等文件效果策略。若要隔离整个环境，官方建议换成 container、microVM 或 remote executor。

### 5.2 Windows ACL backend 明确报告 partial

固定版本 Windows backend 使用 WRITE_RESTRICTED token、restricting SID、目录 ACL 和 Low Integrity label，限制部分写入/删除。

官方列出的边界：
- **读取不受限制**；
- 网络访问不受这套文件效果策略限制；
- 进程可见性不受这套文件效果策略限制；
- NTFS hard link 可以让工作区路径与外部路径指向同一个 file object；
- 由其它 AppContainer 工具使用 package SID ACL 的目录，Low-integrity 子进程可能无法读取；
- Windows additionalWritableRoots 不适用于 PowerShell、terminal、PTC 等子进程；主要由 Harness 文件工具单独处理。

官方将其标记为 `enforcement: partial`，并明确说不能把它描述成绝对边界。对 WeaveSpace 这种可能处理真实项目资产的应用，不能把“Windows workspace-write”作为唯一隔离保证。

参考：
- [Sandbox contract](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.3-alpha.4/packages/sandbox/sandbox/README.md)
- [Windows sandbox provider](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.3-alpha.4/packages/sandbox/sandbox-local/README.md)
- [Windows ACL backend](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.3-alpha.4/packages/sandbox/sandbox-windows-acl/README.md)

### 5.3 Linux / macOS 的局部进程限制

- Linux 优先 bwrap；可用时对承诺的文件效果报告 full。Landlock 依内核 ABI 可能 partial。
- macOS 使用 Seatbelt / sandbox-exec，官方说明依赖已被 Apple 标记 deprecated 的命令。
- 这些仍是命令级 same-world 文件效果隔离；网络和进程可见性不是 SandboxMode 的承诺。

### 5.4 DSH Environment / SSH 不是“把整个 Agent 搬进沙箱”

`dsh-environment` 是实验性能力：把某个工具定义的函数放到本地或远程执行环境中，工具状态和结果格式仍留在原始 DSH。SSH Provider 使用严格 Host Key 校验，并可在远端安装 protocol daemon。

但它只移动显式使用 Environment API 的函数：
- registry、origin handlers 仍运行在原 DSH 进程；
- worker function 没有 require/import/process，但共享同一个 worker realm 的 env 对象；
- env.fs 的写入受 policy fence 保护，读取不受限制；
- env.exec 是无 shell 的显式命令执行；
- 远程 Environment Provider 不会自动把所有 DSH 插件、Session 或 Agent Loop 迁移到远端。

`dsh-sandbox-ssh` 则是 SSH subprocess provider 的远端 sandbox backend，不等于整个 Runtime 隔离；远端 host/helper 仍是可信基础设施，文件效果策略也不限制网络和进程可见性。

参考：
- [Environment package](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.3-alpha.4/packages/experimental/environment/README.md)
- [Environment SSH provider](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.3-alpha.4/packages/experimental/environment-ssh/README.md)
- [SSH sandbox provider](https://github.com/deepseek-ai/deepseek-harness/blob/dsh-v0.2.3-alpha.4/packages/ssh/sandbox-ssh/README.md)

## 6. WeaveSpace 当前 Windows AppContainer 证据

R5 的固定证据（详见本仓库 [R5 decision checkpoint](../ai-f05-isolated-runtime-r5/decision.md)）：

- 同一 AppContainer SID、单进程 job 和既有权限边界下，原始隔离正/负对照与 Host IPC 正/负对照通过；
- 未受限 DSH 正向控制通过；
- 限制态对获准 DSH CLI 文件的 stat/read 成功；
- JS realpath 和 realpathSync.native 对获准路径均 EPERM；
- 对 volume root / ancestor 的 stat 也 EPERM；
- 真实 RPC gate 没有执行，因为 path gate 已先失败；
- 活动进程为 0，清理成功。

Node v24.22.3 的源码显示 fs.realpath native path 最终调用 libuv Windows implementation，并使用 GetFinalPathNameByHandleW / VOLUME_NAME_DOS。Microsoft 文档描述了该 API 的规范路径查询和访问拒绝情形；这使路径规范化/祖先访问成为合理调查方向，但尚未证明它就是本机 NTFS AppContainer 失败的确切原因。

**不可做的“修复”：**
- 不给 Host volume root 或祖先目录增加权限；
- 不把真实 canonical path 替换成 lexical path；
- 不全局 patch Node fs.realpath；
- 不以 synthetic probe 代替实际 DSH Runtime + RPC gate；
- 不把 R5 的 path failure 误报成 RPC failure；
- 不继续盲目搬迁到同一卷下的其它目录。

相关官方资料：
- [Node v24.22.3 lib/fs.js](https://github.com/nodejs/node/blob/v24.22.3/lib/fs.js)
- [Node v24.22.3 libuv Windows fs](https://github.com/nodejs/node/blob/v24.22.3/deps/uv/src/win/fs.c)
- [Microsoft GetFinalPathNameByHandleW](https://learn.microsoft.com/en-us/windows/win32/api/fileapi/nf-fileapi-getfinalpathnamebyhandlew)
- [Microsoft AppContainer implementation](https://learn.microsoft.com/en-us/windows/win32/secauthz/implementing-an-appcontainer)

## 7. 接入方案比较

| 方案 | 复用 DSH Agent Loop | 隔离强度判断 | 主要代价 | 当前判断 |
|---|---|---|---|---|
| A. Windows AppContainer 内运行完整 DSH | 是 | 目标是进程级 OS 隔离；当前 realpath gate 未通过 | 解决 Node path compatibility，不能扩大权限；需要完整正/负测试 | 当前 BLOCKED |
| B. Windows DSH + 内置 ACL sandbox | 是 | Windows ACL 只 partial；读/网络/进程可见性不在保证内 | 简单，但无法满足当前强隔离目标 | 不接受作为唯一安全边界 |
| C. WSL2/Linux bwrap Runtime | 是 | 可使用 Linux bwrap；还需证明挂载、IPC、Host bridge 与数据边界 | WSL process bridge / packaging / 文件映射 / 运行时生命周期 | 值得后续技术探针 |
| D. 远程 Linux VM / executor | 是 | 可把 Runtime 与宿主 OS 分开；仍需远端身份、网络、数据授权 | 服务器运维、凭据、延迟、项目同步或挂载 | 适合有远程基础设施时研究 |
| E. 仅使用 DSH Environment SSH | 部分 | 只隔离显式 Environment functions，不隔离整个 Agent Runtime | 工具必须改为显式环境函数；远端 daemon / host key 管理 | 不能替代完整 Runtime 隔离 |

补充约束：TypeScript SDK 的启动器默认以当前 Node 执行 DSH CLI module；`dshBin` 不是任意进程命令接口。因此直接把 `wsl.exe` 当作 dshBin 不成立。若选择 WSL2，需要明确设计自定义 stdio bridge，或把 Host 与 Runtime 一起迁移到 Linux execution world；不能假设 SDK 会自动调用 WSL。

## 8. 对 WeaveSpace 的推荐架构

### 8.1 首版

首版保持：
- 核心工作台；
- 普通 AI Chat（现有 Host model broker、项目授权、Credential Vault、Session storage）；
- DSH Agent 插件独立存在但默认不启用；
- DSH executionEnabled=false；
- 不加载 DSH Runtime，不提供 shell/file/plugin execution；
- 不把 DSH 研究当成普通 AI Chat 的交付阻塞。

### 8.2 后续若继续采用 DSH

建议保留 DSH 原生 Agent Loop，不另写一套 Agent Framework。WeaveSpace 自己只实现一个最小、独立的 Host bridge：

1. DSH 负责推理、Agent Loop、Session、工具编排和原生用户问题。
2. WeaveSpace Host 负责 projectId、rootToken、资源身份、权限检查、写入事务、审批和审计。
3. DSH 工具只暴露 WeaveSpace 类型化命令，不暴露裸路径读写或任意 shell。
4. 每个请求都由 Host 重新核验 project binding 和权限；模型不能自行提交 actorId、rootPath 或 grant。
5. approval/request 映射为一次操作审批；拒绝、取消、超时、IPC 断开均 fail closed。
6. 明确 Runtime 进程分区与取消语义；不能把一个共享进程的 close 当作单会话 cancel。
7. 对所有 Runtime 子进程使用经过审查的环境白名单，明确清除 Host 凭据和非必要 DSH 环境变量。
8. profile 必须显式禁用 shell、文件工具、plugin_manager、未经审查的 MCP 和其它高权限插件；不能使用默认 sdk-minimal 作为安全 profile。
9. 只有真实 DSH Runtime 在限制态下完成启动、RPC、正负文件/网络/进程边界、取消、清理、Session 恢复后，才允许打开 executionEnabled。

## 9. 后续研究任务与退出门槛

### R1 已完成的只读研究
- 固定官方 tag 与 SDK package 版本核对；
- Client、Protocol、Profile、Sandbox、Environment、SSH 源码审查；
- Windows ACL / AppContainer 边界梳理；
- 与 WeaveSpace R5 实测证据对照；
- 方案比较与当前首版建议。

### 下一轮可以做的只读 / 低风险任务
1. 对比官方 Windows ACL backend 与当前 AppContainer wrapper 的 token、SID、DACL、integrity、realpath 权限差异；只读，不修改权限。
2. 用 Node/libuv 与 Microsoft API 写一个窄范围诊断，区分 CreateFile handle open、GetFinalPathNameByHandleW 的不同 flag 和最终路径查询阶段；不得作为 Runtime acceptance。
3. 调查 WSL2 / Linux bwrap 运行 DSH 的最小 stdio bridge、项目目录挂载与凭据隔离方案；先做设计和 disposable probe。
4. 核实 DSH 官方发布物的 Runtime packaging、依赖闭包和 Node 版本要求；不假设 npm install 一个 SDK 包就能生成可分发 Runtime。

### DSH 重新申请生产验收的硬门槛
- 精确版本锁定，SDK 与 Runtime 同版本；
- 子进程环境白名单和凭据不泄漏；
- 限制态真实 DSH CLI 启动；
- 实际 JSON-RPC initialize、prompt、approval、user-question；
- 每个 project/session 的隔离与通知过滤；
- 文件正/负对照、路径穿越、symlink/hardlink、网络和进程可见性测试；
- 单会话取消语义与整个进程树退出证明；
- Session 持久化与恢复；
- 崩溃、Host 关闭、IPC 中断、超时的 fail-closed；
- 所有原始 R1–R5 隔离门继续保留，不降低断言。

---

## 10. 最终结论

DSH 是值得继续研究的 Agent Runtime，但当前证据不足以在 Windows 上安全启用完整工具执行。Windows ACL sandbox 不能被误解为完整沙箱，sdk-minimal 不能被误解为安全最小 profile，SDK 也不能被误解为拥有单次运行取消和自动凭据隔离。

**当前首版决定不变：WeaveSpace V1 先交付核心工作台与普通 AI Chat；DSH Agent 独立、关闭、延后。**

本报告不授权任何 DSH 生产接入、权限变更、VHD/磁盘管理操作、main 合并或发布。
