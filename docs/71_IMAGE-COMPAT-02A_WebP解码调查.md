# IMAGE-COMPAT-02A · Windows WebP 解码调查

基线 d8de655a319b8fc177fcd61425584177a4e794fe，独立研发，不移动 V0.1.4 候选。此前 ID04 在 Windows CI 明确返回 unavailable，尚未证明具体 HRESULT 或 WebP 正向支持。

新增有界 native stage/HRESULT 诊断，仅使用固定合成图，不读取项目、会话、凭据或网络。保持原 MIME、像素、帧数、尺寸和结构限制；不把缺失解码器当成功，不自动转码、安装 codec 或引入第三方库。

本机 Windows 在本研发分支构建后执行 `node tools/check-ai-webp-codec.mjs`：exit 0 表示固定 3×2 WebP 全像素解码成功；exit 2 表示未确认，保留脱敏状态、stage 和 HRESULT。正向门禁另执行 PowerShell：

    $env:WS_REQUIRE_WEBP_DECODE='1'
    node --experimental-strip-types --test tests/native/ai-image-decode.test.mjs
    Remove-Item Env:WS_REQUIRE_WEBP_DECODE

严格测试必须实际解码，不能以 unavailable 通过。CI 常规分支可通过 fail-closed 检查，不等于 WebP 支持已验收。若 decoder-create 失败，后续按实际 HRESULT 调查 Windows codec 来源与部署；不改用户系统，不下载未知二进制。PNG/JPEG 回归必须通过。正式发布 HOLD，DSH 禁用。
