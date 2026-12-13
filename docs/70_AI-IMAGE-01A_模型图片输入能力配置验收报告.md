# AI-IMAGE-01A：模型图片输入能力配置验收报告

## 结论

**AI-IMAGE-01A 已通过专项验收。** 本阶段只建立模型级图片输入能力声明与持久化配置，不代表图片上传、多模态请求或图片附件存储已经交付。

## 基线与交付边界

- 仓库：`xiaoyu00615/weavespace`
- 研发分支：`wip/ai-image-input-01a-model-capability`
- 固定基线：`a895620dacc4918ddfc1a0a691f723584a16bcaa`
- 基线父提交：`6beea255d67e8c9013b7f89182674649f5fd849f`
- 功能提交：`7ea4ad017718aea9f00c78fe39164d69afcfb9a2`
- 测试类型修正：`d8359f27ab27a09d59dec8690402fc5dc51caac1`
- 验收 HEAD：`d8359f27ab27a09d59dec8690402fc5dc51caac1`
- 验收 CI：GitHub Actions run `49087422593`
- `main` 在本轮未修改，检查时 HEAD 为 `b1003e59d5ba7489c3b65898a04fd479fda7be38`；未创建合并提交、未创建 PR。

## 本阶段实现

1. `AiModelV2` 增加严格布尔字段 `supportsImages`。
2. Provider V2 解析器继续接受旧模型记录（没有该字段），并统一归一化为 `supportsImages: false`。
3. 新字段只接受布尔值；非布尔值和未知字段仍被拒绝，不放宽严格契约。
4. 手动添加模型和从服务商发现列表添加模型时，默认关闭图片输入能力。
5. 每个模型配置卡片独立显示「支持图片输入」开关，不会影响同一服务商的其他模型。
6. 配置说明明确该字段是用户声明，开启前需确认服务商实际支持接收图片；本阶段不自动推断服务商能力。
7. 配置快照与原生保存批准预览包含该字段；批准预览不包含 API Key。
8. 图片能力变化不会改变 Provider Credential Target，不会导致同一服务商密钥身份轮换。
9. 新增专项 GitHub Actions：Ubuntu 合约/类型检查/构建，以及 Windows 真实浏览器设置回归；浏览器截图证据作为 workflow artifact 保留。

## 验收证据

GitHub Actions run `49087422593`：

- 模型目录、Host 管理与批准预览专项：21/21 通过。
- 根目录 TypeScript 类型检查：通过。
- Server TypeScript 类型检查：通过。
- Shell TypeScript 类型检查：通过。
- Production Shell build：通过。
- 浏览器测试脚本语法检查：通过。
- Windows 浏览器设置回归：通过。
- 新增断言：旧模型默认关闭；新模型开关独立；自动发现模型默认关闭；保存、卸载重挂载后设置恢复；批准预览包含能力字段但不泄露密钥。

首次 CI 曾在类型检查阶段发现测试 helper 的窄类型声明不允许测试未知字段负对照。未删除负对照或放宽断言；修正 helper 类型后，后续固定 HEAD 的完整工作流通过。

## 未包含内容

以下明确留给后续阶段，不得将本阶段配置开关冒充为图片能力已端到端可用：

- 01B：多模态 ModelMessage、Host 能力校验、Provider 请求序列化及 Adapter 扩展。
- 01C：项目会话图片附件存储、摘要、索引与历史恢复。
- 01D：Chat Composer 上传、拖拽、粘贴、预览与消息图片呈现。
- 01E：真实视觉 Provider 端到端验收。

## 后续门禁

进入 01B 时必须继续使用本分支作为研发基线；不得修改 `main`，不得将 DSH Agent 纳入本次功能，不得在 Host 侧信任 Renderer 传入的图片能力声明。实际请求必须以 Host 已批准的模型配置为准。
