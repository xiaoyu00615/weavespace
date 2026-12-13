# AI-IMAGE-01B：Host 多模态消息与模型请求验收报告

## 验收结论

**AI-IMAGE-01B 通过专项验收。** WeaveSpace Host 内部已具备受信任的多模态模型消息契约、图片能力门禁和 OpenAI Chat Completions 图片请求序列化。

本阶段不是用户可见的图片上传功能交付。当前 Renderer 的聊天发送接口和项目会话存储仍然是纯文本；图片附件存储、历史恢复、Composer 上传和真实视觉 Provider 联调留在后续阶段。

## 固定基线与研发边界

- 仓库：`xiaoyu00615/weavespace`
- 分支：`wip/ai-image-input-01b-host-multimodal`
- 父基线（01A 最终验收）：`9c7b185e34f63a26434dafcefc047b2f0f3f3a96`
- 首个功能提交：`1ad513e5a97b54cd1e8a34b19246946dac4c61c4`
- 专项测试与工作流：`d11a7894505213c28f3481b7dd3f87ffcffc00b9`
- 类型修正：`2914141e3f58eaef6469ecd50ca07dfe1cf05044`
- 最终测试补强：`78d735985e3b109834c06ebaeb9e4f8056e673c2`
- 验收 CI：GitHub Actions run `49089227119`
- 最终功能验收 HEAD：`78d735985e3b109834c06ebaeb9e4f8056e673c2`
- `main` 保持 `b1003e59d5ba7489c3b65898a04fd479fda7be38`，未修改、未合并、未发布。

## 实现内容

### 1. Host 内部多模态消息契约

`ModelMessage.content` 从纯字符串扩展为：

- 纯文本字符串（保持旧请求兼容）。
- 结构化内容片段数组：文本片段与图片字节片段可混合排列。

图片片段只接受 Host 内部字节数据（`Uint8Array`），不接受 Renderer 提供的远程 URL、任意文件路径或任意 HTML。Host 在规范化时复制图片字节，避免调用方在模型请求期间修改原始缓冲区。

### 2. 严格模型能力门禁

- `ModelProfile.supportsImages` 是可选严格布尔值；缺失等同于关闭。
- V2 Provider Model Config 只从已批准的模型目录读取图片能力，并将其绑定到 Host 模型 Profile。
- 旧版全局模型目录明确保持纯文本。
- `ModelService` 在读取 API Key 和调用 Adapter 之前检查图片能力。
- 不支持图片的模型收到图片片段时返回 `capability` 失败，不读取密钥、不发出网络请求。
- 模型列表只在支持图片时向 Renderer 暴露 `supportsImages: true`；Shell 客户端对该字段做严格类型校验。
- Renderer 无权通过请求字段自行声明或覆盖模型能力。

### 3. 图片输入限制

- MIME：`image/png`、`image/jpeg`、`image/webp`。
- 单张图片最大 5 MiB。
- 单次模型请求所有图片合计最大 10 MiB。
- 单条消息最多 4 张图片；单次请求最多 8 张图片。
- 单条消息最多 32 个内容片段。
- 文本总输入预算继续限制为 256 KiB；消息数量上限继续为 128。
- 图片只能出现在 user 消息中。
- 拒绝不匹配的 MIME/文件签名、未知字段、非字节数据、空数据和超限输入。

本阶段只做 MIME 与文件签名的基础校验；完整图片解码、尺寸/像素上限、元数据清理和持久化文件安全验证属于 01C 附件存储门禁，不将文件头检查冒充完整图片安全扫描。

### 4. OpenAI 兼容 Adapter 序列化

- 文本消息继续使用原来的字符串 `content`，旧请求形状不变。
- 结构化内容转换为 OpenAI Chat Completions 的 `text` 与 `image_url` 内容片段。
- 图片字节由 Host 转成内联 Base64 Data URL，并使用 `detail: auto`。
- 图片请求仍通过固定的已批准 HTTPS Endpoint 发送，重定向继续拒绝。
- 现有流式响应帧 Adapter Resolver 保持工作；请求体序列化不把密钥、Endpoint 或图片 URL 交给插件。

### 5. 兼容与隔离

- 旧模型目录缺少 `supportsImages` 时自动按纯文本处理。
- 纯文本 ModelMessage 和现有纯文本请求 wire shape 不变。
- DSH Agent 的独立消息入口仍然只接受文本，不因此获得图片能力；DSH Agent 继续保持关闭。
- 项目会话 V1 消息格式没有修改；原始项目文件、会话附件和存储目录没有改动。

## 验收证据

GitHub Actions run `49089227119`，最终验收 HEAD `78d735985e3b109834c06ebaeb9e4f8056e673c2`：

- Linux：既有模型服务测试 8/8 通过。
- Linux：新增多模态测试 MM01—MM09，9/9 通过。
- Linux：01A Provider Catalog / Model Config / Management 合约测试 21/21 通过。
- Linux：根目录、Server、Shell TypeScript 类型检查通过。
- Linux：Production Shell build 通过。
- Windows：模型服务与多模态专项 17/17 通过。
- 负向覆盖：未批准模型、非用户图片角色、错误 MIME/签名、未知字段、非 Uint8Array、单图/总量/数量/文本预算超限。
- 正向覆盖：JPEG/PNG/WebP、混合文本图片、Host 字节复制、OpenAI image_url Data URL、Adapter Resolver、旧文本请求形状。
- 首轮 CI 曾发现内容片段回调参数的 TypeScript 隐式 any；修正为 unknown 后由严格数据形状守卫缩窄。没有删除断言或降低类型检查要求。

所有网络请求均使用测试 Fetcher；本阶段没有使用真实 API Key，也没有向外部视觉模型发送图片。

## 明确未交付

以下不能被描述为已经可以在聊天界面使用图片：

- 01C：项目会话图片附件存储、项目/会话身份绑定、哈希/索引、恢复与清理、完整图片解码和尺寸门禁。
- 01D：Composer 图片上传、拖拽、粘贴、预览、移除、发送及历史图片呈现。
- 01E：真实视觉 Provider 的上传—存储—恢复—请求—响应端到端验收。

当前 `/api/extensions/ai/send` 与 Renderer `AiClientPort.send` 仍接收文本内容；本阶段没有开放任意图片字节 HTTP 输入，也没有将图片写入项目会话。

## 下一阶段 01C 门禁

1. 先设计项目内图片附件的持久化身份和生命周期；附件必须绑定当前项目与会话，不能自动归属其他 Project。
2. 只允许 Host 读取附件并生成模型内部字节；Renderer 只能持有受校验的附件引用。
3. 对文件内容执行真实解码、MIME 与扩展名交叉验证、像素/尺寸/字节预算、拒绝 SVG/HTML 等主动内容。
4. 图片附件与原始项目文件分离；卸载/切换 AI 插件不能删除附件或改写原始文件。
5. 历史会话恢复必须验证附件身份；缺失/损坏附件不能静默伪造为完整消息。
6. 01C 仍独立分支开发，不合并 main、不启用 DSH Agent。
