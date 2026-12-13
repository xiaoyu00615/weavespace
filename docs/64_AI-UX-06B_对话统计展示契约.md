# AI-UX-06B：对话统计展示与持久化联调

## 目标

把 AI-UX-06 已经由 Host 计算并持久化的真实运行统计，接入 ai-chat 插件的对话轮次 UI。只展示经 Host 校验的统计，不在 Renderer 重算或猜测 Token。

## 数据来源

- packages/ai/model-service.ts 使用单调时钟计算完整耗时和首个可见文本时间。
- 适配器仅在支持且严格解析成功时报告供应商 Token 用量。
- 项目会话使用独立 turn-metrics sidecar。
- read-turns 通过 Host 项目授权和会话身份重新读取统计；Renderer 不接触摘要、文件名、路径或原生句柄。

## 展示契约

每轮对话底部展示：
- 状态：完成、失败、取消、未确认、旧版等。
- 完整响应耗时、首字响应耗时。
- 输入 Token、输出 Token、供应商报告的总 Token。
- 助手消息字符数在流式过程中随实际增量持续更新；完成后显示最终字符数和发送时间。

不支持或未报告 Token 的供应商显示“Token 用量未提供”，不得显示 0 代替未知。真实报告的 0 保留为 0。没有统计的旧会话显示“旧版会话 · 无统计记录”；损坏和不可读取的统计分别显示，不伪装成正常缺失。

## 兼容与安全

- 只新增 renderer-safe metricsState 可选投影字段；旧 Host 未提供该字段时仍可读取。
- 不修改 V1 会话正文，不重写旧会话，不触碰 main。
- 统计状态只允许 recorded / missing / invalid / unavailable。
- Token 数量只使用 Host 解析并持久化的 ProviderUsage；无 usage 不推断。
- 浏览器验收使用合成供应商返回的 3/2/5 计数，不访问真实供应商或密钥。

## 验收

- AIUX06B-01—08：统计投影、零值、缺失 usage、失败/取消、状态区分、矛盾状态拒绝、旧版/流式无伪造数据、格式化。
- 实际 Managed Chrome：发送后显示输入 3、输出 2、合计 5；字符数为 4；完整耗时可见。
- 浏览器重载后重新读取同一项目会话，统计仍然显示。
- Windows 原生 sidecar / Owned Host 回归、Root/Host/Shell 类型检查和 Shell 生产构建全部通过。
