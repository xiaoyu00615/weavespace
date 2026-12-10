# WeaveSpace 决策登记簿（ADR）

状态术语：ACCEPTED（用户已确认）/ IMPLEMENTED（代码已实现）/ CI_VERIFIED（对应测试通过）/ PROPOSED（待讨论）/ DEFERRED（后续版本）/ SUPERSEDED（被替代）。

| ID | 决策 | 当前状态 | 说明 |
|---|---|---|---|
| ADR-001 | 本地优先、文件驱动工作台 | ACCEPTED | V0.1 默认 localhost 与本地项目 |
| ADR-002 | Shell 与 Host/应用服务分离 | IMPLEMENTED | Host 管理权限与资源，Shell 呈现 UI |
| ADR-003 | 插件以 Capability 接入，不以扩展名独占 | IMPLEMENTED | 多个 Viewer/Editor 可按能力注册 |
| D3-R1 | 项目会话存储 | ACCEPTED | 项目内保存会话；全局目录保存凭据、运行时、可重建索引 |
| D7 | 右侧 Side Dock 通用容器 | ACCEPTED | 所有业务面板插件化，支持自定义完整界面 |
| D8 | AI 插件拆分 | ACCEPTED | ai-chat 与 dsh-ai 独立插件，共用标准 AI 服务 |
| D9 | 插件与数据解耦 | ACCEPTED | 卸载/切换不删除项目会话，不改原始项目文件 |
| ADR-V01-AI | 首版普通 AI Chat 边界 | ACCEPTED | 纯文本多轮；无自动文件上下文、工具调用或 Agent |
| ADR-V01-DSH | DSH 首版状态 | ACCEPTED | DSH 关闭，executionEnabled=false |
| ADR-V01-UPDATE | 版本与用户数据分离 | IMPLEMENTED | 固定 SHA、独立准备目录、更新/回滚不回滚用户数据 |
| ADR-V01-RELEASE | 发布批准与证据门禁 | IMPLEMENTED / HOLD | CI/证据通过不自动写远端；需要明确批准 |

## 视觉与工作台决策

- 基础主题采用灰白基准，色彩主题作为可选插件/扩展。
- 标签一行平铺，侧栏可调整宽度，分屏可调整大小。
- Side Dock 与 Bottom Dock 为通用容器，不硬编码 Terminal 或某一业务插件。
- 项目、插件、诊断和回收区等保持职责清晰，不将项目页塞入右侧业务面板。

## 变更规则

新增决策使用：ID、日期、背景、候选方案、决定、影响模块、兼容策略、验证证据、状态。新决定替代旧决定时保留旧记录并标记 SUPERSEDED，不删除历史。用户明确确认的架构决策不得由实现者擅自改写。