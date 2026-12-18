# AUTH-02 PRE · AI 设置中的项目授权只读页

固定主线：`a1aa70bf427e405a1bf9c6ebc4d79000855ca5af`。仅冻结此工作包的读接口和验收范围，未实现功能，未运行新增测试。与终端 H08/H02 无依赖；不改变 V0.1.5 发布门禁，不启用 DSH。

## 当前实现与复用点

- [AUTH-01 契约及原计划](../../73_AUTH-01_AI项目授权管理契约与排期.md) 只冻结未来 grant/revoke 计划。[`AiProjectGrantView`](../../../packages/contracts/ai-project-authorization.ts) 含编辑标志与 revision，目前无生产消费者；[`planAiProjectGrant`](../../../apps/server/src/ai-project-authorization-plan.ts) 是纯计划，不可当成读模型或已提交授权。
- [现有 Host AI 扩展](../../../apps/server/src/ai-host-extension.ts) 读取启动名单，对已授权项目用 runtime.assertUsable、精确根身份及 PermissionService 判定有效性。现有 `/api/extensions/ai/projects` 只返回可用且已授权的 ID，服务于会话选择，不改它、不将缺失 ID 等同于未授权。
- [现有 Host 路由](../../../apps/server/src/server.ts) 的应用扩展 POST 已有 Origin、会话凭据和断开处理；复用它的新只读查询只接收空请求，不另建服务。项目候选来自 Host 当前工作台已有的非敏感项目投影；根身份仅留在 Host。
- [Shell AI client](../../../apps/shell/src/client/ai-client.ts) 当前为会话选择交集取数；用于聊天是合理的，不复用为授权管理的权威数据。新查询通过 [AI client 契约](../../../packages/contracts/ai-client.ts) 提供独立可选能力。
- UI 只由 [AI Chat 设置贡献](../../../plugins/ai-chat/client.tsx) 加子页，沿用既有模态和导航。现有 [设置路由](../../../plugins/ai-chat/settings-route.ts) 的 Provider 模式探测不是项目授权能力探测；不改主导航、不把注册表投放当权限。
- 自动化复用 [AUTH-01 单测](../../../tests/suites/25-ai-project-authorization-plan.test.ts)、[浏览器 Host 夹具](../../../tools/browser/ai-chat-managed-host.mjs)。夹具只作受控浏览器验证，不能冒充真实 Windows 授权验收。

## 只读契约

- 仅返回已在当前工作台项目视图范围内的条目，并仅给出 ID、已对该客户端可见的显示名、状态。不能借此遍历隐藏的授权名单、已移除项目或任意本机路径。全局不支持、认证失效、请求中断或读取失败与「没有已授权项目」分开。
- 状态：项目可解析且根身份与原名单一致，并通过原有许可检查，才是「已授权」；可用且允许查看、但不在启动 AI 授权名单，才是「未授权」；有可见条目而根缺失、替换或当前不可用，显示「不可用」。不自动重新绑定身份。不能可靠确定权限时不报「已授权」。
- 复用现有状态词，不发送未来写入 revision、canGrant / canRevoke、绝对路径、rootToken、原始批准收据、凭据、会话内容。前端对畸形响应或旧 Host 明确降级，不从之前成功的快照继续显示授权状态。AI 插件停用或离开页面时取消在途读并丢弃晚到结果。
- 无授权/撤销按钮，无写入接口、Store 修改、凭据初始化、模型/会话权限变化，无 Windows 原生批准入口。原聊天清单及当前 API 行为保持不变。AUTH-03/04 负责另行验收写入与撤销。

## 下一关：AUTH-02 RED

| 用例 | 验收 |
|---|---|
| A01 | 同一工作台，A 已授权、B 可见但未授权、C 根不可用；Host 状态逐项正确；旧聊天清单只含 A |
| A02 | 同路径换根、工作台撤回访问或根消失之后刷新；不沿用陈旧已授权结果、不自动绑定新根 |
| A03 | 缺凭据、错误 Origin、非空或畸形请求不返回项目数据；关闭/中断后不回送快照 |
| A04 | 精确 JSON 字段白名单；不可见项目、绝对路径、根令牌、凭据、收据、编辑字段均无；前端拒绝畸形响应 |
| A05 | 旧或无 AI Host、断开、错误和空工作台分别呈现；无静态或缓存假状态 |
| A06 | 真实浏览器从 AI 设置进入，在关闭/插件停用/快速切换后无迟到渲染；焦点回到既有入口，无写操作 |
| A07 | 同一固定提交核验主应用类型检查、既有聊天/项目选择、AUTH-01；清点首败、通过、跳过和 TODO |

施工顺序：RED 先验证缺口 → Host 只读投影 → AI 插件接线 → Ubuntu 的真实 Host / Chromium 以及适用的跨平台 CI → 独立复审。合并另行审批。终端独立 Windows 复验保持待办，不把 AUTH-02 结果算作终端验收。
