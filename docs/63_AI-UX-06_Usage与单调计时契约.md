# AI-UX-06 — Usage 与单调计时 PRE / RED
2026-12-13。父固定 0dcfcfa8c75318950e2f2ef4e06e32eaf47e9449，AI-UX-05 Run 49059638727：Windows 150907909987、Ubuntu 150907909645，各41/41；Windows native/HTTP39/39；真实 Chrome17/17；0 fail/skip/todo，类型/构建/完整性通过。Artifact 16653371722 /16653197348（仅核验元数据，未下载截图）。独立分支，main b1003e59... 未动，不发布、不启用 DSH。

## 真实代码调查
openai-compatible.ts 的 isUsageTail 已验证 prompt_tokens/completion_tokens/total_tokens 非负 safe integer；createChatFrameParser 仅接受 stop 后单个合法 tail 与 [DONE]，然后丢弃 usage。Agnes 插件只为特定 endpoint/wire model 允许 singleton empty delta usage，其他适配器仍严格 choices:[]。chat-completions-adapter.ts 保持2MiB wire /128KiB frame / fatal UTF8/redirect:error/abort 限制，stream 只 yield 可见文本。model-service.ts 所有 adapters 接受 AsyncIterable<string>，64KiB output、128 messages /256KiB input、4 并发、最长300s，permit 每次检查。project-chat-runtime.ts 从真实 history 选取 bounded context，已承认 user 后调用 models.run，assistant/terminal 仍在同一个 owned lock 下写入。Host 现在仅投影可见 delta/commit/result，不传递 usage。既有 B13 取消需保留原请求至终态。不得回退到断开流即假定取消成功。

## 冻结第一阶段契约
- 新 packages/contracts/ai-run-metrics.ts：ProviderUsage {inputTokens,outputTokens,totalTokens} 三项均为 nonnegative safe integer；exact own data projection，禁止 raw、隐藏 reasoning、密钥、供应商扩展；独立计数不强制 total=input+output 或补值。parseProviderUsage(raw snake_case object):ProviderUsage|null，只投影三个经验证字段（允许未采用的扩展但不读取其 getter/内容）；parseRunMetrics(value):RunMetrics|null，严格 exact fields、规范 UTC ms、整数 elapsedMs/firstVisibleMs 或 null、firstVisibleMs<=elapsedMs，elapsedMs>=0，允许 wall clock 调整导致 end UTC 早于 start，持续时间仍单调。RunMetrics {version:1,startedAt,endedAt,elapsedMs,firstVisibleMs,usage:ProviderUsage|null}。首字延迟特指首个非空可见文本 delta，不叫首个模型 token，隐藏思考不算。无实际 start 不制造 metrics。
- Parser 新可选 usage():ProviderUsage|null；只在成功 [DONE] 后返回一次已验证 trailer 的冻结投影，未完成/缺失/非法/重复 trailer 不返回可信 usage。现有 parseFrame/isDone/严格错误码不变；不能因为想统计而放宽协议或接受新的工具字段。
- ModelAdapter.stream(input) 增加可选 reportUsage(usage:ProviderUsage):void；旧 adapter 继续只返回 string，现有事件顺序/序号不变。SSE adapter 在成功 [DONE] 后、generator 正常完成前调用一次，不能把 stats yield 为正文。无授权或 abort 后不报告。ModelService 在实际 adapter 调用前抓 wall UTC + monotonic tick，首个通过 Unicode/size/permit 检查的非空 delta 抓一次，正常结束/失败/取消均在 Host 收口抓 end；duration floor/round 规则采用 floor，firstVisibleMs 同样 floor，生产 monotonic performance.now，测试可注入 deps.clock {now:()=>number,utc:()=>string}；异常时钟不影响聊天、不伪造数据。服务端只接受每 run 一次合法 callback；重复/非法 callback 使统计未知，不扩充文本权限或触发重发；严格 SSE parser 的非法/重复尾帧仍 protocol failure。取消/失败即使有尾帧也不宣称完整 usage，保留已知计时、usage:null；无 usage 绝不显示0。结果 additive metrics 字段只对已进入 adapter 的 run 提供，不改变已有 ModelEvent stream sequence。旧 adapter 或旧 Host 没有统计为未知。
- 本阶段不在所有 OpenAI-compatible 请求强制 stream_options.include_usage，现有请求体契约 M06 冻结；不根据域名猜支持，不自动重试 400。接受实际返回的标准/Agnes usage，未返回则明确未知。后续如需主动请求，单独以经验证 capability opt-in 配置，保留旧供应商兼容。实际 Agnes raw 未采集，夹具是已知形状重建，不代表账单/真实 API 验证。
- 06 第二阶段：在 ProjectChatRuntime 仅使用对应实际 runId 与 turnId/confirmed user digest 绑定的 metrics，追加独立 canonical sidecar，或经审计的兼容 metadata additive 路线。必须与已确认 assistant commit/terminal 绑定，按原 pin/CAS/权限保护，不改旧 V1 正文；unknown publication 不假造、重复不加计；旧 Host/旧历史可读。Host renderer 投影不得带 raw/digest/internal path。先冻结字节格式和读写负对照再实现。07 才做逐轮/累计统计与上下文展示，不能以历史 usage 累计等同实际下一请求上下文；上下文模型窗口未经确认不显示百分比。

## 第一轮 RED 门禁 U01—U08
U01 标准 fragmented UTF8 + usage trailer，正文、事件序列不变；U02 Agnes singleton + 额外字段，仅严格匹配 adapter；U03 无 usage 区分0，真实0保留；U04 非法/重复/缺失 DONE/工具尾帧仍失败，失败 usage unknown；U05 注入单调计时，隐藏 reasoning/空 delta 不算首字；U06 cancellation、失败保留已知 timing；U07 旧/可选 adapter callback 与 duplicate/invalid 处理，不能混入正文；U08 strict metrics decoder (unknown/extra/invalid)。原 M01—M08、adapter registry 回归保留；先跑首次 RED，再生产实现。不可提前声称通过。


## 首轮 RED 结果及第一阶段实现
Run 49060142182 / commit 37875e29：Win 150909536680、Ubuntu 150909537043，原 M01—M08 8/8，新增 U01—U08 0/8，全部因缺少真实 ModelService metrics / contract，属于预期 RED，0 skip/todo；Artifacts 16653905578 /16653402145。生产改动：新增严格 data-only metrics contract；标准及 Agnes 尾帧通过 [DONE] 才投影 Usage；adapter 可选 reportUsage，不改 SSE 正文与 ModelEvent；ModelService 在首个 adapter.next 前计时，以 performance.now 单调计时，失败/取消保留已知时长但 usage=null，旧适配器无 usage 即 null。新 U01—U08 保留作为 GREEN 目标。下一阶段接入 ProjectChatRuntime 和 sidecar 存储，尚未完成 Host 持久化与 renderer。

## 首轮实现状态
Run 49060839860 / 3e9145e：Windows 150911796216、Ubuntu 150911796387，原 M01—M08 + U01—U08 各16/16，0 fail/skip/todo。新增 sidecar 设计：以已提交 user digest 定位，成功时强制绑定紧邻 assistant digest；失败/取消时要求已确认 terminal。旧 V1 正文、message/terminal sidecar 不变。Host/renderer contracts 将增加可选 metrics 字段，只有经过严格 codec 的完整记录才返回。新增实现尚待后续 native/Host 集成测试。


## 第二阶段 sidecar 原生持久化验收补充
当前实现将统计写入 turn-metrics-<user-commit-sha256>.json 独立 sidecar；不修改 V1 会话正文或 message/terminal sidecar。成功轮次必须绑定已提交的紧邻 assistant digest；失败/取消轮次必须先存在匹配的 terminal。精确重试返回 duplicate，冲突数据不可覆盖，损坏记录只标记 invalid，不影响已提交消息。新增 AIUX06-S11—S16 原生 NTFS 测试及 P05 Host service 端到端持久化测试；工作流增加 Windows native build/store/owned-session/project-runtime 回归和两平台 root/server typecheck。上述新门禁尚未运行前不得把第二阶段标记为通过。
