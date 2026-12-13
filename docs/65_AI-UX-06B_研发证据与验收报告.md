# AI-UX-06B 研发证据与验收报告

日期：2026-12-13  
状态：**CI_VERIFIED**；用户本机验证和真实供应商验证未执行。

## 1. 固定候选

| 项目 | 值 |
|---|---|
| 仓库 | `xiaoyu00615/weavespace` |
| 分支 | `wip/ai-ux-06b-usage-display` |
| 最终固定 SHA | `da87559b130bd9ab9185d84d8915dcffb9430070` |
| 父提交 | `b4ad8d1ceb9da6f8366d825d451cb52c616a0e87` |
| AI-UX-06 基线 | `681dfe1a1dead0383b3c69a5be913fd0a730f3a2` |
| 相对 AI-UX-06 | 8 commits ahead，11 files changed |
| main | `b1003e59d5ba7489c3b65898a04fd479fda7be38`，未修改 |
| PR / Merge / Release | 未创建 PR；未合并；未发布 |

## 2. 本任务范围

把 AI-UX-06 已由 Host 计算并写入项目会话独立 sidecar 的运行统计，接入 ai-chat 的轮次展示：

- 每轮显示完成/失败/取消/未确认/旧版等真实状态。
- 显示 Host 实际记录的输入 Token、输出 Token、供应商总 Token。
- 显示单调时钟测量的完整响应耗时和首个可见文本延迟。
- 模型字符数随流式 delta 累加，结束后冻结；显示真实发送时间。
- 旧会话、缺失 Usage、无效/损坏统计、不可读取统计分别处理。
- 未提供 Usage 时显示未知，不以 0 代替；真实报告的 0 保留为 0。
- Renderer 只消费 Host 的安全投影，不重算 Token、不访问 sidecar 路径或原生句柄。

本任务不包含会话累计 Usage、上下文剩余量/百分比或价格估算；这些属于后续 AI-UX-07 的独立契约和验收。

## 3. 首次失败与最小修复

### Run #7 — 保留的首次失败

- SHA：`b4ad8d1ceb9da6f8366d825d451cb52c616a0e87`
- Run：49065413519
- Windows / Ubuntu 的契约、类型检查、Shell 构建及 Windows 原生持久化门禁通过；Windows Managed Chrome B01—B06 通过。
- B07 未通过，B08—B09 因前序失败未执行。
- 原因：浏览器故障注入仍拦截旧接口 `/api/extensions/ai/read`，而当前 turn-aware 客户端实际通过 `/api/extensions/ai/read-turns` 读取历史。测试没有真正制造历史读取失败。

### 修复提交

`da87559b130bd9ab9185d84d8915dcffb9430070`

只修改 `tests/browser/ai-chat-managed.test.mjs`：
- 故障注入目标改为当前 `read-turns` 路由。
- 增加断言，确认真实请求确实经过被拦截的路由。
- 未修改生产业务代码、未降低断言、未删除首次失败证据。

## 4. 最终 CI 证据 — Run #8

Run：49066808278  
固定 SHA：`da87559b130bd9ab9185d84d8915dcffb9430070`

| 验证 | 结果 |
|---|---|
| Ubuntu 共享契约测试 | 49/49 PASS；0 fail / skip / todo |
| Windows 共享契约测试 | 49/49 PASS；0 fail / skip / todo |
| Windows 原生/Owned Host 回归 | 70/70 PASS；0 fail / skip / todo |
| Windows 原生 Session addon 构建 | PASS |
| Windows 原生 Credential Vault 构建 | PASS |
| Root / Host / Shell TypeScript 检查 | PASS |
| Shell 生产构建 | PASS |
| Windows Managed Chrome B01—B09 | 9/9 PASS |
| Source integrity（`git diff --exit-code HEAD --`） | PASS |

Managed Chrome 验收使用真实 Shell、托管 Host 和原生会话存储，供应商上游与凭据库使用合成 fixture；不代表真实供应商 API / 用户 API Key 已验收。

### Chrome B01—B09

1. Demo 默认不启用 AI，且无 AI 请求。
2. Managed 模式和模型设置。
3. 新建会话、确认回复、Token 展示和完成状态。
4. 插件停用/重新启用后会话与布局保留。
5. DSH Agent 只显示 Host 阻断状态，不暴露执行入口。
6. 草稿跨导航/折叠保留，未提交草稿阻止停用。
7. 历史读取失败时暂停发送，显式重试后恢复。
8. 浏览器重载后重新读取项目会话及已持久化 Usage。
9. 模型目录模态窗确认保存后保持待重启状态，不提前激活模型。

### Artifacts

| 平台 | Artifact ID | SHA-256 |
|---|---:|---|
| Windows | 16656092494 | `e972de3329a9e882ebae4d5b74199f485aa8878d0644d576d3793cf582f928cf` |
| Ubuntu | 16656695204 | `b7e9bebbac68af21cd27691946a3c0261f0bf60c4ed3f352523e54438aad7601` |

原始记录：[Run #7 首次失败](https://github.com/xiaoyu00615/weavespace/actions/runs/49065413519) · [Run #8 最终通过](https://github.com/xiaoyu00615/weavespace/actions/runs/49066808278) · [最终固定提交](https://github.com/xiaoyu00615/weavespace/commit/da87559b130bd9ab9185d84d8915dcffb9430070)

## 5. 未完成验证与边界

- 用户本机 Windows 安装/实际日常操作：`LOCAL_VERIFIED=NOT_RUN`。
- 真实供应商 API、真实 Agnes Usage 原始样本：`PROVIDER_VERIFIED=NOT_RUN`。
- AI-UX-07 会话累计 Usage 与上下文容量展示：尚未开始。
- AI-UX-08 独立最终验收和交付候选：尚未开始。
- DSH Agent 仍保持关闭；本任务没有新增执行能力。
- main、preview、stable 均未推进；发布仍为 HOLD。

## 6. 非阻断告警

- Vite Shell bundle 超过 500 kB，构建成功；后续可评估代码分割。
- Windows C++ 构建有标准版本覆盖和 `NOMINMAX` 宏重复告警，构建及测试成功。
- Node 依赖链出现 `punycode` 弃用告警，不是本任务失败项。

## 7. 文档基线待整理

`docs/55` 保留为设计冻结快照，不应改写历史排期；本报告和文档索引负责说明当前执行状态。另发现 `docs/00` 仍记载 V0.1.1，而文档索引及当前包版本为 V0.1.2-rc.1；需要另开基线文档收敛任务，不混入本次 AI-UX-06B 功能变更。
