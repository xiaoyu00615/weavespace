# AI-UX-02A — 适配器静态 SVG 视觉贡献 PRE / RED
2026-12-13；父基线 9ecaaf8010cf7da3604ccba84cb5ea6cba6e1797；状态 PRE_CONTRACT_RED_PENDING。未实现生产代码。

## AI-UX-02 交接冻结
固定 SHA 9ecaaf8010cf7da3604ccba84cb5ea6cba6e1797，Run 49053138473；Windows 150886682128 / Ubuntu 150886681956：契约各 22/22，Windows 集成 96/96、旧 Host HTTP RB01 1/1、实际 Managed Shell Chrome B01—B05 5/5，0 fail/skip/todo（Linux 不跑 Windows 专项为计划平台范围），根/Host/Shell typecheck 与 build、源码完整性成功。Artifact 16649919452 / 16650541511（元数据与原始断言日志核验，未独立下载截图字节）。B01—B05 实际资料保存、Demo 零请求、发送名称快照、改名不改历史、历史失败禁止发送、刷新恢复、DSH 默认关闭。RB01 使用真实固定旧版源码与当前 native 注入，不声称旧二进制验证。合成上游，不使用用户密钥或额度。首轮 Storage S03—S06 失败及夹具修复原证据保留。AI-UX-02 研发门禁通过；本机集成体验留后续。

## 只读调查与边界
- packages/ai/adapters/registry.ts 当前 ChatAdapterContribution={adapter,matches}，精确匹配优先 ACTIVE 可信贡献，多个匹配 SSE_ADAPTER_CONFLICT；无匹配 OpenAI compatible。
- apps/server/src/ai-adapter-plugins.ts 只加载随包可信模块；runtime 精确 provider 解析并验证归属；启停持久化、预期状态 CAS 与 busy 已存在。Agnes 匹配 HTTPS、无 port、精确 path/hostname、精确 agnes-3.0-flash。Shell 不 import Agnes。
- provider-model-config.ts 以批准的 V2 catalog 真实 endpoint/model 创建 transport adapter，list(actor) 只返回可用 model id/label/model；manager.models() 按 catalog revision 缓存，适配器启停不能让视觉投影陈旧。legacy global-model-config 使用内置 transport，不应冒充启用了匹配插件。
- AI-UX-02 历史仅保存 profileId/label/wireModel，不存 endpoint 或视觉；不重写历史，不按名字/模糊模型名选择图标。当前授权 catalog 的 profileId 与 wireModel 必须精确一致，再由 Host 用当前真实 endpoint/model 计算视觉；模型删除/变更、不可用时回退默认。若相同 id/wireModel 被重用于新 endpoint，图标代表当前注册状态而非历史服务商证明，历史名称永远使用原快照。后续若需要不可变历史服务商身份需独立契约，不在本期偷偷新增。
- 不改 parser、模型协议、provider credential、会话结构或 DSH，不新增动态外部插件加载。不把图标元数据当权限。只暴露最小展示数据，不能暴露 endpoint、secret、完整 catalog、插件代码。用可选独立 visual capability/接口，旧 Host 不支持使用默认；错误仅影响图标展示，不影响正文或模型授权，传输冲突仍按原规则拒绝，不通过视觉回退掩盖运输冲突。
 
## 冻结第一阶段接口
packages/contracts/ai-adapter-visual.ts（无 Node/DOM 依赖，Host 与 Renderer 复用严格校验）
- parseAiAdapterVisual(value:unknown):AiAdapterVisual|null，输入纯对象，{version:1,displayName?:string,description?:string,icon:{viewBox:[0,0,24,24],shapes:[...]}}。displayName 1—128、description 1—240 Unicode code points，trim、合法 Unicode、禁止控制字符。未知键、原型、符号、非枚举属性/访问器（不求值）、稀疏/额外数组属性均拒绝。输出深度冻结新对象，不返回原始引用。
- icon 固定 24x24；1—8 shapes；只允许 path/circle/rect；统一 theme currentColor / none，strokeWidth 0.5—3（不允许 both none）。每个 shape 共同必填 kind,fill,stroke,strokeWidth；circle cx,cy,r；rect x,y,width,height,rx；path commands 为数组，每个命令为 [M,x,y]、[L,x,y]、[C,x1,y1,x2,y2,x,y]、[Q,x1,y1,x,y]、[Z]，明确大写白名单、首条 M、无裸 SVG path/字符串属性。每 shape <=32 commands，icon <=64 commands，所有数值有限、范围 [0,24]，圆/矩形包围盒在画布内，尺寸正值，rx <= min(width,height)/2；拒绝 -0/NaN/Infinity、无效 arity、越界。SVG 无 raw HTML、style、href、url、动画、filter、foreignObject、script、事件、任意 attribute 扩展。渲染阶段 React JSX 固定元素/属性，path 仅从验证后数字命令序列生成，不用 dangerouslySetInnerHTML；Host 与 Shell 双校验。
- defaultAiAdapterVisual():AiAdapterVisual，固定灰白主题 robot icon，名称不覆盖已保存 model.label；用户图标使用通用 Profile SVG（02A 不改 Profile 数据）。
- packages/ai/adapters/visual-registry.ts resolveAdapterVisual(endpoint:URL,model:string,active:readonly VisualContribution[],builtins?:readonly VisualContribution[]):{source:'plugin'|'builtin'|'default',visual:AiAdapterVisual,diagnostic?:'conflict'|'invalid'}。贡献 {matches(endpointHref,model):boolean,visual?:unknown}；仅 Host 已激活且 owner 精确匹配列表。唯一匹配且有效视觉 > 唯一有效 builtin > 默认；多个匹配冲突或 matcher 抛异常、命中后恶意视觉 => 安全默认并标 diagnostic；无视觉贡献的唯一匹配可回退 builtin；不允许安装顺序决定结果，不调用 adapter parser/transport，不访问 vault。视觉独立，不改变 resolveChatFrameAdapter 的 SSE_ADAPTER_CONFLICT 行为。
- contextWindow/capabilities/usageMapping 不在此阶段扩展：没有真实依据不得虚构，留给 06/07 正式语义。Agnes 专属标记采用内部自定义几何，不声称是官方商标/品牌授权，后续可更换。
 
## 阶段门禁
V01—V07 纯契约首次 RED；随后补真实 Host lifecycle / 精确 owner、真实 catalog endpoint/model 映射、旧 Host 与 Renderer、实时启停/重启、历史名称不变、真实 Chrome 安全渲染。独立新分支，不合 main、不发布；不启用 DSH。原阶段验证代码与断言不降级。

## 首次 RED 与纯契约实现
固定 SHA 9c52677745a36210a4961f7aed38acd5d4d20031 / Run 49053550067，Windows 150888015590、Ubuntu 150888015918 原始日志均 13 tests / 6 pass / 7 fail / 0 skip / 0 todo。原 provider-model 配置 6/6，V01—V07 仅因缺 visual codec/registry 预期失败；Artifact 16650497415 / 16651045686。新增共享 data-only SVG codec、默认 robot、独立 resolver；深冻结、严格属性与坐标、全图命令限额、显式 fallback/diagnostic；V08—V09 新增稀疏数组/访问器/全局预算与 builtin 冲突负对照。原 V01—V07 未变。未接入实际 Host、Agnes、Shell，不声称图标已显示或插件启停通过。CI 待核验。

## 纯契约 GREEN / Host 视觉贡献接入
固定 SHA 82aed031371025322d9f6594c576282d546335d0 Run 49053769055，Windows 150888733977 / Ubuntu 150888734291，各 15/15（V01—V09 + CFG02 六项），0 fail/skip/todo，root typecheck 与源码完整性通过，Artifact 16650436907 / 16650397017。Agnes 随包插件自有静态 SVG（内部几何标志，非官方 logo）；原 transport contribution 增可选 visual，不改 parser。Host 精确 ACTIVE owner 列表复用，provider-model-config 每次按授权 model id、真实 endpoint 与 wire model 计算安全投影；缓存 service 不缓存图标；legacy transport 仅默认，独立 model-visuals POST 保留旧 models 响应形状。新增 H01—H04 真实 runtime、持久化 preference 重建、授权/精确匹配、冲突不改 transport；无网络与凭据读，HTTP 与实际 Shell 渲染待下一阶段。CI 待核验。

## Host 首轮失败与夹具修正
固定 SHA 66f97ff9a298f3553f4417e2d6e4863e74a8997e Run 49054152298，Windows 150889966425 / Ubuntu 150889966246，各 16 pass / 3 fail / 0 skip / 0 todo。H01 与 V01—V09、原 CFG02 全绿。H02/H03 失败在 catalog parser：同 provider 的 exact 和 hidden 使用重复 wire ID，即使 hidden 禁用仍违反现行目录唯一性契约；将 hidden 的 wire 改为独立值，仍验证 disabled 模型不可见。H04 传输冲突已抛 ChatProtocolError，但原断言误读 message 而非 protocolCode；改为同时验证真实错误类型与精确 SSE_ADAPTER_CONFLICT 代码。不改生产代码、目录约束或冲突规则。首轮 Artifact 16650597686 / 16650942376 保留。复验待核验。

## Shell 图标接入
基线 90392c72f3f8a1eda4dffae23a4615edac4abf37（夹具复验 Run 49054311742 尚待最终日志）。新增可选 modelVisuals port 与严格 list parser；只读项目 scope，404 为空列表，异常由界面回退默认，不影响历史确认。适配器启停前后 invalidation，项目与 catalog revision 变化重新读取，陈旧请求不得跨 scope 渲染。历史以已保存 profileId + wireModel 精确查找，名称仍用原快照；legacy/未记录身份不猜测当前选择。AI Chat 插件独立 MessageIdentityIcon 固定 JSX path/circle/rect 与 18px currentColor，二次验证，无 raw HTML，新增用户默认 SVG；不改主布局。C01/C02 校验客户端拒绝、旧 Host 404、Demo guard 与启停失效；后续真实 HTTP、Chrome 与重启证据待完成。 

## Shell GREEN / 最终实际集成门禁
固定 SHA f6235ed4521cc4eb36fa68736bfc70033c9854b3 / Run 49054465820，Windows 150891015238、Ubuntu 150891014870 各 32/32，V01—V09、H01—H04、C01/C02 及原回归全绿，0 fail/skip/todo；根/Host/Shell typecheck、Shell build 及完整性通过。Artifact 16650339836 / 16650812740。新增独立实际 Chrome fixture：保留 CFG08-B01 整段断言，增加 B02—B04（历史 SVG、停用回退与浏览器 reload、重新启用、恶意响应注入安全回退、历史名称正文不变、无重发、DSH 关闭）。原 browser test 不改。新增 R01 真实 Managed HTTP Host close/recreate（同 store、native 后端与合成 vault Map 跨实例复用；不是独立 OS 进程或真实凭据库持久化）验证停用、启用重建、项目/token 边界、历史不变。测试模型与密钥均 synthetic。CI 尚待核验，不宣称 02A 已收口。
