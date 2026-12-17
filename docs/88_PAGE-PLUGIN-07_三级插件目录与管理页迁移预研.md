# PAGE-PLUGIN-07 · 三级插件目录与管理页迁移 PRE

状态：PRE_FROZEN / 07A_IMPLEMENTED / 07B_IMPLEMENTED / 07C-01_MANIFEST_IMPLEMENTED / 07C-02_CLIENT_IMPLEMENTED / CORE_RECOVERY_AND_COMPOSITION_RED_REMAINS；§5 为冻结后的权威补充，§1–4 保留历史候选。固定 main `af125b572291a74945bb247397063eed412c6cdf`，PR #61 已合并，9 workflows / 22 jobs 最新尝试全部成功。首次 B04 失败 Run 49786782925 attempt1 job 153383782114 / artifact 16993803184；同 SHA attempt2 job 153390782619 原始日志 B01–B13 PASS exit0，artifact 16994977512。候选 84dc8b48 与 main 文件差异为0；无生产修复，根因未知，不宣称已修复偶发问题，保留历史风险。禁止发布、启用 DSH、提前合并。

## 1. 范围与源码查重
基线完整 tree 非 truncated，13 个顶层 manifest（12 个 Shell 插件 + 独立 agnes adapter）；无 plugin-manager manifest，canonical `plugin:weavespace.plugin-manager:plugins` 已在 primary-page-descriptor.ts 保留。新增管理页后预期 Shell 随包 13 项；Host adapter 只在可信 Host snapshot 可见，不作为固定 Shell 数量。最终通过真实 registry 与各 fixture 的实际组合确认，不能全局盲目加1。
- REUSE catalog-model.ts（165行，七类别、稳定主分类、唯一 pluginId 去重、状态/搜索）、PluginPanel.tsx（573行，卡片/列表/详情/启停/Host refresh）、PluginPanel.css、catalog-responsive.css、V1 catalog-view cards/list 偏好；现有测试 23 category 01–08 / metadata、172、165/190/166、AI B01–13。
- REUSE registry.list / host snapshot / lifecycle subscription / dirty checker / setEnabled、installedPrimaryPages / primaryPages / pageRegions / workbenchRegionPanels / pageRegionPlacements。Runtime active resolution remains sole attachment authority; no activate/render for catalog discovery.
- EXTEND ShellLayout.tsx 当前 plugins 专用 WorkbenchSectionPage 分支，后者仅17行并直接 import PluginPanel；替换为可信页面贡献与最小 Core recovery，不保留第二个完整 PluginPanel 入口。保留 canonical alias、navigate.plugins、旧 V1 navKey、导航可重排但不可隐藏/移组。现有 ProjectWorkbenchRecovery 的“前往插件管理”必须在双页故障时仍有明确恢复路径。
- EXTEND RegistryPlugin trusted metadata、primary-page-descriptor/primary-pages/navigation-model 的现有可信映射及 protected guard；复用现有 registry/runtime，不允许 extraPlugins 声称可信 owner。审计 registry.list protectedPage、启动 disabled/preference、直接 runtime normal/force stop、headless/spoof 与故障注入消费者。现有 workbench protected 不依赖普通 enable preference。
- EXTEND 原 responsive CSS：历史 800×560 列表可见高度17px，现有短窗 fallback 仅 max-height 520px；这只是源码线索，不认定根因。以实际容器尺寸和真实点击复现，保留灰白风格与内部滚动，禁止整页滚动。

## 2. 候选数据契约（待 PRE-FINAL）
- 唯一插件事实以 registry.list 的已核实 pluginId 为权威。目录整体与启停以唯一 ID 计数，重复位置单列计数；状态/搜索/筛选一致，不使用 raw array length 混合 unique count。冲突记录 fail closed，不以任意第一项授权操作。
- page -> region -> plugin 为显示关系，不是依赖树或数据所有权。page owner 本身显示在页面概览；可信 active region 与 accepted placement 直接消费 06B 同源投影，不复制排序、容量或兼容算法。定义 readonly catalog projection：唯一插件索引、页面/区域分组、位置引用、未声明位置/全局服务；精确 owner/page/id/role/tuple，别名不是第二身份。
- 静态可信 metadata 仅由随包组合根和同源纯常量/验证器构建，不从停用实现 resolve/render/activate。已安装/已声明、ACTIVE、accepted placement、当前页面实际可见是不同事实；目录没有 DOM 证明时只标记“已投放/可挂载”，不声称已挂载或可见。停用插件的可信声明可见但不计 active placement；缺少可信声明的旧插件只显示 manifest 类别及位置未声明。DSH 缺省兼容不得伪造静态位置或自动激活。file.viewer/document.tools/settings 专用能力分类，不伪造 V1 Dock region。
- 全局服务：真实 Host adapter snapshot 与无 UI 已验证能力单列；未经确认/Host 不可用不虚构安装或启用。保留旧权限声明不等于实际授权说明；配置/启停仍按 pluginId。
- 07A 纯数据模型：优先扩展现有 catalog-model，必要时独立薄模块。07B 现有 UI 拆分：卡片、列表/详情、共用 action/status/glyph 和筛选导航；迁移而非重写，目标每个新模块50–200行，>250需说明；现有 573行组件减负。07C 受保护插件管理页：薄 manifest/client、现有 generic frame/boundary；Core recovery 只提供回项目、重试可信内置管理页、必要时现有 reset navigation 入口，无普通 plugin catalog 依赖、无强制越权启停、无第二套完整 UI。07D 内部滚动/真实浏览器；07-FINAL 独立验收。
- 生产边界候选：catalog 及组件/CSS、可信 registry/primary-page/navigation/host composition、薄 plugin-manager manifest/client、最小 recovery。禁止 Host/API、Runtime 内核、AI 会话、项目文档、存储格式、DSH 权限或新插件加载机制变化；具体路径预算在 inventory 后冻结。08 再处理跨运行页面状态，不在本轮新增持久化格式。

## 3. RED / GREEN 验收矩阵候选
| 编号 | 必须证明 |
|---|---|
| P07-01 | 真实 manifest 及可信管理页 canonical，单路由单挂载；headless、伪造、重复、缺失、异常 render 负对照 |
| P07-02 | active/installed/declared/accepted 独立状态，发现阶段零 render/activate，未知位置不补造 |
| P07-03 | 唯一 ID 计数/筛选/搜索/多位置及冲突拒绝；全局 Host 服务隔离 |
| P07-04 | 06B 显式空/非法/容量/legacy 兼容事实完全复用，无额外投影权威 |
| P07-05 | 管理页正常/force stop、隐藏、移组、旧偏好/未知 ID 负对照；工作台保护不退化 |
| P07-06 | 真正 missing/faulted 管理页与双页故障 Core recovery，实际鼠标、焦点、重试、零隐式写入 |
| P07-07 | 旧卡片/列表详情与 V1 显示偏好、搜索、状态、启停、dirty guard、Host 未确认状态 |
| P07-08 | 800×560 与正常尺寸，内部滚动可见至少两行（或小窗明确单列滚动），末尾条目真实指针命中，外层无横向溢出/整页滚动 |
| P07-09 | 实际 165/166/190、CAT A01–09、AI B01–13 与 P0，DSH 默认停用和 Demo zero AI，固定计数消费者按 fixture 实际组合精确更新 |

先保留独立首次 RED 语义失败和旧基线正对照，不以导入失败、跳过、删除断言替代；候选测试编号259需在全树核对后确定。复用现有 AI-UX 双 OS workflow 做 inventory/基线，CAT 及 AI release/Host 真实浏览器 runner 继续复用，不新增重复 runner。双 OS inventory 结果、具体命中、路径预算与测试名称在 PRE-FINAL 冻结，现阶段不进入生产实现。

## 4. 排期
00、01、02、03、04、05A、05B、06A、06B 已合并并通过主线最新复验（9/12）；07 PRE → PRE-FINAL → RED → A 数据投影 → B UI 拆分 → C 管理页迁移与恢复 → D 响应式/真实验收 → FINAL → approved merge → main；08 状态恢复、09 整体终审待执行。07 PRE 仅文档与复用 CI 审计接线，不修改 main/生产功能，不发布，不启用 DSH。

## 5. PRE-FINAL 冻结（2026-12-16）

PRE 固定 911b16fe24b63fb3d723bed8435b269fe9aa65e1；Run 49789602235，Ubuntu job 153393480800 / ZIP 16995776230（9 entries），Windows job 153393481194 / ZIP 16995996783（37 entries）。两 ZIP CRC 正常；七份 inventory CRLF 标准化逐份内容相同（571 consumer、32 production、114 count/selector、182 numeric、19 manifest、107 plugin paths、354 layout）；两 OS 原始 TAP 50+81=131 PASS/0 FAIL/0 SKIP/0 TODO。Windows assertions.json exact SHA；生产 Shell Demo Chrome PAGE01 原始日志：1600×900 list439/detail481，1024×660 list181/detail223，800×560 list17/detail90，outer scroll0。现有 >0 gate 不能证明可用；确认小窗问题真实可重复，不臆测 CSS 根因。

补充源码直接审计：inventory regex 未覆盖 App.tsx 的 render port 或 WorkbenchPageFrame.tsx，已直接读取二者与 main.tsx；App 提供真实诊断/回收/工作台 port，CapabilityProvider 构建 registry 一次；Frame 已支持 kind=plugins。现有 tools/browser/ui-f06-03a-lifecycle-fixture.tsx 直接挂 PluginPanel 作为组件夹具，保留此目的，不为其虚构生产管理页；新增独立真实 registry/route fault probes。生产路径迁移时须核对所有直接 import 与调用者。完整 tree 无 259 测试编号占用。

**冻结数据与 UI：** 保留既有七个 capability 主分类及 filter、data-plugin-select/category/view、卡片/列表模式、唯一结果列表和默认 all；在同一目录加入 page→region→plugin 导航/位置筛选与详情位置列表，不建立第二套管理器。选择位置仅过滤唯一插件行；同一 owner 多位置只在位置列表/计数出现，操作按原 pluginId。对相同重复事实去重；冲突身份不提供启停，显式标记不可信，不能以第一项授权。全局服务以真实 Host snapshot 中仅 Host/无 UI 适配器等事实归类，未知能力保留原 other。总数/筛选/状态均使用同一去重投影。installedPrimaryPages 是可信非执行元数据，active pages/regions 与 accepted placements 消费既有 registry；目录不探测 DOM 挂载，标签“已投放（可挂载）”与“已启用”分开。declared inactive placement 仅允许同一纯数据源：现有 WORKBENCH_REGIONS、SIDE/BOTTOM_PLACEMENTS 加上 summary pane-summary、AI ai-chat、status workspace-status 共同常量，既有三个 client 与 RegistryPlugin 可信静态描述共享并验证精确 owner/capability/localId/apiVersion/目标。仅已注册可信 owner、manifest 能力匹配且目标 schema 验证才列声明；不能从 active fallback 反推静态声明；不补齐 DSH/未知 legacy。静态声明不是 accepted 判定，不复制 P04 容量/排序算法。accepted 只用 06B projection 并精确关联；拒绝/缺失无 active 位置。专用 file/viewer/tools/settings 显示能力类别，不伪造页面区块。

**冻结管理页：** owner weavespace.plugin-manager，id plugins，apiVersion1，top/order2，canonical 已预留。App→CapabilityProvider→registry trusted render port；无 port 不注册、不受保护，extra/spoof 不得取得 alias 或保护。复用工作台 protected registration/autoStart 及 registry 拒绝停用模式，薄模块 canDeactivate=false（普通及 force 均拒绝）；不加入启停偏好白名单。plugins alias（含 canonical 请求）即使 missing/fault 仍进入 Core recovery，不回落到伪造插件，不循环跳转；原导航 row 保留 top、不可隐藏/移组、允许原有排序。ShellLayout 不再硬编码业务 PluginPanel，使用 generic PrimaryPageContent / PageBoundary 与已有 frame kind=plugins，删除 WorkbenchSectionPage 专用壳或迁移其职责。故障恢复只有回项目、可信已注册管理页重试（现有 setEnabled 和边界 reset），双页故障不循环自动导航；显式提示无法恢复，允许使用现有导航设置恢复默认。不得复制完整目录/绕开 guard。保留 retained workbench 及 dirty 状态，无隐式写入。普通业务页面仍按原生命周期卸载。

**冻结生产路径预算（基线 19 个，条件上限 23）：**
- A（7）：components/plugin-catalog/catalog-model.ts、同目录 catalog-placement-model.ts（新纯投影）、capabilities/registry.ts、packages/contracts/project-workbench-regions.ts、plugins/{workspace-summary,ai-chat,dock-status}/client.tsx。既有 client 仅抽共享 identity 常量，不碰业务/会话。
- B（5）：components/PluginPanel.tsx、components/plugin-catalog/{catalog-controls.tsx,catalog-items.tsx,catalog-details.tsx,catalog-primitives.tsx}（新，复用现有组件内容）；原入口维持兼容。若拆分需要额外一个纯文件，在条件预算内记录。
- C（7）：plugins/plugin-manager/{manifest.json,client.ts}（新）、apps/shell/src/{App.tsx,capabilities/CapabilityContext.tsx,capabilities/primary-pages.ts,layout/ShellLayout.tsx,components/PrimaryPageContent.tsx}。registry.ts 已计 A。另预批准条件路径 components/WorkbenchSectionPage.tsx（删除）、components/PluginManagerRecovery.tsx（新）、components/plugin-catalog/catalog-responsive.css、components/PluginPanel.css（D，按实际最小变更）；合计最多23。若其他路径确需修改（例如导航模型、样式或保护细节），先提交路径理由/重新冻结，不悄悄扩张。现有 primary-page-descriptor、navigation-model、preferences、Runtime、Host、AI work-state、P04 projector 保持；不得新增持久化或第二注册表。未限定 test/docs/CI 路径数，但须记录清单。新模块目标50–200行，>250说明；旧 registry/stylesheet 不作无关全量重构。

**冻结测试路径与门禁：** 259-plugin-catalog-hierarchy.test.ts 先置 tests/red/（或 suites 中明确隔离执行的独立 RED；不得污染 main）；真实 manifest/source 缺失负对照、纯投影语义、旧 CAT/primary/region 正对照。测试命中重点 165 A07–09（保留分类 selector/unique，fixture 32+ 不全局加1）、190 PAGE01 真实 Shell 800×560 强化完整可见行/可点击末尾、166 retained/dirty 与管理页故障恢复、ai-chat-managed B01 expectedPlugins 精确增加 manager（生产组合独有，headless 不加），ai-image-chat-managed 既有 side-panels filter 不变。23/172/190/252/253/254/255/256/257/258 旧断言保留；除真实注册/路由契约更新外不得减弱。P07-08 800×560 要求 list 独立滚动区可完整显示至少两条实际行，若短窗采用 manager 内单列纵向滚动则完整显示并实际点击末尾；外页/窗口不滚动、不横向溢出，保留详情、焦点与搜索。验证真实 DOM hit-test + pointer dispatch，不以 JS click 替代；真实 165/166/190/AI/Host/P0 回归与所有现有触发工作流。首次 RED 日志/ZIP 保存后才实施 A→B→C→D。测试运行前核验固定 SHA 与 main 未变；无 release/DSH。


## 6. PAGE-PLUGIN-07A 实现与双平台复验（2026-12-16）

固定 main 仍为 \`af125b572291a74945bb247397063eed412c6cdf\`；PR #62 当前实现基线 \`c5cb7088f213f3fe00bd024ee7d42d9620aca46b\`。07A 只改动冻结的 A 路径，没有开始 UI 拆分或管理页迁移。

**已实现：**
- 新增 \`apps/shell/src/components/plugin-catalog/catalog-placement-model.ts\`（178 行纯数据投影）：按唯一 pluginId 汇总；相同重复事实去重，冲突事实 fail closed 且不暴露首条插件对象；accepted placement 必须同时匹配唯一 Registry row、ACTIVE owner、installed+active page、owner-bound active region、capability 和 P04 tuple key；declared 仅来自可信 Shell 静态声明，要求插件存在、manifest capability 匹配、page/region 当前有效；accepted 优先于同 tuple declared；多位置保留多 location，不增加 pluginCount；Host-only row 单列 global-service，未知 UI 能力保持 unplaced。全程不 render/activate/持久化，不复制 P04 排序或容量算法。
- `ShellCapabilityRegistry.pluginCatalogFacts()` 只暴露原始 Registry facts（插件、已安装/激活页面、区域、P04 accepted projection，以及经过本地 Manifest 校验的可信静态声明）；`PluginPanel` 在 UI 层用 `useMemo` 组合纯 `projectPluginCatalog`。Registry 不再依赖 `components/plugin-catalog`，保持 capability → UI 的单向依赖。
- \`packages/contracts/project-workbench-regions.ts\` 新增 summary / AI chat / Dock status 的共享身份与静态位置声明。三个 client 改为使用共享 contributionLocalId；Registry 只在 manifest id 与 provides capability 精确匹配时提供声明。插件停用时可显示 trusted declared，但不会伪装 accepted 或触发实现解析。
- 259 RED 追加 R13，验证静态身份、Manifest capability 与三个 client 共用常量一致。

**双平台证据：** AI-UX Run \`49801573976\`，Ubuntu job \`153434799195\`、Windows job \`153434799868\`。两端 Root/Shell typecheck + build 均 SUCCESS；原有 PAGE/REGION 基线各 81/81 PASS；P07 共 13 条测试各 9 PASS / 4 FAIL。R04–R11、R13 均双平台 PASS；仅 R01、R02、R03、R12 保留 RED，分别属于后续管理页 manifest/生命周期/核心路由与真实 composition，不属于 07A 数据投影失败。早期提交中的 TS 类型导入错误和 R13 测试导入遗漏均已修正；本 SHA 无 TS/build failure。

同 SHA 触发的 DOC-TOOLS focused、DOC-TOOLS native editor、AI-IMAGE-01A、AI-IMAGE-01B workflows 均 SUCCESS；V0.1 AI provider settings 的真实浏览器 job 在此记录时仍运行中。不得把 AI-UX 总 workflow 的预期 RED 误报为全绿。原始首次 RED Run \`49793740292\` 与 07A Run \`49801573976\` 的 Windows/Ubuntu artifacts 均保留。

**07A 结论：** 数据投影、可信静态声明与 Registry 接线完成；07A 相关 9 条测试双平台通过，旧基线无回归。保留 4 条管理页 RED；07B 目录 UI 组件拆分已完成，07C 再创建 manager manifest/client、保护注册及 Core recovery。没有合并 main、发布或启用 DSH。


## 7. PAGE-PLUGIN-07B UI 模块拆分与三级目录（2026-12-16）

**状态：07B_IMPLEMENTED / 07C_NEXT。** 固定 main 仍为 \`af125b572291a74945bb247397063eed412c6cdf\`；代码固定 SHA \`34748090de9f3f9253bc03774290da077430d400\`。PR #62 仍为 Draft，未合并 main。

**模块拆分结果：** 原 \`PluginPanel.tsx\` 从 574 行收敛到 191 行（减少 383 行，约 66.7%），仅保留状态协调、Registry 投影、过滤组合和组件编排。四个独立模块均符合 50–200 行预算：
- \`catalog-controls.tsx\`：200 行，标题/搜索/卡片列表切换、七类能力分类、页面/功能区导航、状态筛选。
- \`catalog-items.tsx\`：125 行，卡片与列表两种结果呈现、唯一插件选择、冲突项不可操作。
- \`catalog-details.tsx\`：168 行，插件信息、主导航页面归属、功能区投放、依赖、权限及错误详情。
- \`catalog-primitives.tsx\`：174 行，共享图标、状态、分类标签、位置状态文案、启停操作与冲突禁用操作。
- 原 \`PluginPanel.css\` 保留既有样式体系，仅追加三级导航和键盘焦点样式；\`catalog-responsive.css\` 追加小宽度导航适配。没有另建第二套样式或管理器。

**三级目录实现：**
- 页面层由可信 \`ownedPages\` 与实际位置投影共同生成；页面拥有者和投放插件按唯一 pluginId 去重计数。页面选择可同时包含页面自身插件与该页面的功能区贡献。
- 功能区层只从可信 \`CatalogPluginLocation\` 生成；选择页面后仅显示该页面有效区域，选择区域后按精确 pageKey/regionId 过滤。
- 插件层继续使用既有卡片/列表结果组件。一个插件跨多个页面或功能区可以在不同位置筛选中出现，但任一结果集只显示一次，启停始终按原 pluginId。
- 补充 \`ownedPages\` / \`activeOwnedPages\` 投影字段：页面已安装与页面已启用分开显示；功能区 \`accepted\` 显示“已投放（可挂载）”，静态可信 \`declared\` 显示“已声明（不代表已启用）”。不声称 DOM 已挂载。
- 页面导航同时提供独立主导航页面、Host 全局服务、未分配位置三个虚拟分组；它们不伪造页面功能区。
- 冲突 pluginId 保留为可见诊断条目，不选用第一条事实，不提供启停按钮；状态筛选不把冲突误算为已停用。
- 原七类分类、搜索、状态筛选、卡片/列表偏好持久化、Host 刷新、插件详情、Registry toggle、dirty guard 和 notice 均保留。无新 Runtime、无新注册表、无插件发现期 activate/render、无新持久化。

**双平台验收：** Run \`49807546924\`；Ubuntu job \`153455578355\`、Windows job \`153455577715\`。两端 Root/Shell TypeScript typecheck 与 Shell build 均 SUCCESS；旧页面/区域基线各 81/81 PASS；真实生产 Shell Chrome profile restart（Windows）SUCCESS。P07 16 条测试两端均为 12 PASS / 4 个预期 RED：R04–R11、R13–R16 全部通过；R01、R02、R03、R12 仍验证后续 07C 的 manager client、停用保护、Core recovery 和真实 composition，未被跳过、删除或弱化。Run 总结为 failure 是因为这 4 条 07C RED 按计划保留，并非 typecheck/build 或 07B 回归失败。Windows/Ubuntu artifacts：\`17005321652\` / \`17005795089\`。

同一实现前一 SHA \`352680f5ebf8e919e535b107cb7b32affcbe3de0\` 触发的 DOC-TOOLS focused、DOC-TOOLS native editor、AI-IMAGE-01A、AI-IMAGE-01B、V0.1 AI provider settings、V0.1.3 AI provider model contract 六套 workflow 均 SUCCESS。最终 SHA \`34748090\` 仅追加导航按钮文案与键盘焦点样式，并重新执行上述 AI-UX 双平台门禁。

**07B 结论：** UI 拆分、三级页面/功能区/插件导航、页面归属与投放状态显示、冲突 fail-closed 均已完成；原分类、偏好、操作和回归基线保留。继续保留 R01/R02/R03/R12 首次 RED，下一阶段进入 07C：07C-01 manifest 已完成，后续创建薄 client 并接入可信 PrimaryPage render port，强制保护不可普通/强制停用，并实现缺失/故障时的 Core recovery。禁止复制完整 PluginPanel、禁止第二套 Registry/Runtime、禁止无授权强制停用；不合并 main、不发布、不启用 DSH。


## 8. PAGE-PLUGIN-07C-01 管理器 Manifest（2026-12-16）

**状态：07C-01_IMPLEMENTED / 07C-02_NEXT。** 固定 main 仍为 \`af125b572291a74945bb247397063eed412c6cdf\`；PR #62 仍 Draft/Open，未合并。实现 SHA：\`2185cded1c4dddbed0af32c90e325e33ecd03f2b\`。

**RED 首次证据：** 在不存在 \`plugins/plugin-manager/manifest.json\` 时先新增 P07-R17。RED SHA \`f347b9b93bb7f580621e3376462282d4dc6682f4\`，Run \`49808852821\`；Ubuntu job \`153460196613\`、Windows job \`153460197042\` 均明确失败于 \`P07 manager manifest missing\`。当时 17 tests = 12 PASS / 5 FAIL；新增 R17 在两平台均为可定位的预期 RED。旧页面/区域基线 81/81 PASS；Root/Shell typecheck、Shell build 均 SUCCESS；Windows 生产 Shell Chrome profile restart SUCCESS。Artifacts：Ubuntu \`17005850975\`，Windows \`17006615627\`。

**实现：** 新增唯一文件 \`plugins/plugin-manager/manifest.json\`，不提前新增 Client 或改动 Registry：
- id \`weavespace.plugin-manager\`；displayName \`插件管理\`；version \`0.1.0\`；apiVersion \`0.1\`。
- 只声明 \`workspace.primary-page\`，无 fileExtensions、requires、requestedPermissions、activationEvents。
- 唯一入口声明 \`client: ./client.ts\`，由 07C-02 创建；本任务没有伪造/提前创建该入口。
- 描述仅说明本机已注册插件、能力、投放位置、状态和权限声明；不把 protected 权限放入插件自述 Manifest。后续保护必须来自可信宿主组合根和 Runtime lifecycle contract。
- JSON keys 严格处于现有 \`plugin-manifest.schema.json\` 的允许集合内，没有新增 schema 字段、权限、依赖、Host entrypoint 或加载机制。

**GREEN 与剩余 RED：** Run \`49809048102\`；Ubuntu job \`153460886309\`、Windows job \`153460885652\`。P07-R17 两端均 PASS；17 tests = 13 PASS / 4 FAIL。R01/R02 仅因尚未执行 07C-02 而明确停在 \`P07 bundled manager client missing\`；R03 继续验证 protected canonical recovery；R12 继续验证真实 Shell composition。没有跳过、删除或弱化断言。两端 Root/Shell typecheck 与 Shell build 均 SUCCESS；旧页面/区域基线 81/81 PASS；Windows 真实生产 Shell Chrome profile restart SUCCESS。Artifacts：Ubuntu \`17006805444\`，Windows \`17005141776\`。Run 总结 failure 是因为四项后续阶段 RED 按计划保留，不是 07C-01 或旧基线失败。

**07C-01 结论：** 管理器正式 Manifest 已创建，R17 完成双平台 RED→GREEN；未创建 client、未注册页面、未改变导航路由、未添加保护绕过或 Recovery。下一项 07C-02：实现 50–200 行薄 \`plugins/plugin-manager/client.ts\`，导出冻结 descriptor \`{id:'plugins', title:'插件', position:'top', order:2, apiVersion:1}\` 和 \`createPluginManagerClientModule(render)\`；Client 只提供现有 \`workspace.primary-page\` render port，并拒绝普通/force deactivate（继续由后续可信宿主注册和 Runtime 校验决定最终保护）。不得在 Client 自述中赋予 trusted alias/protected owner；不提前接入 Shell composition。继续不合并 main、不发布、不启用 DSH。


## 9. PAGE-PLUGIN-07C-02 管理器 Client 模块（2026-12-16）

**状态：07C-02_IMPLEMENTED / 07C-03_NEXT。** 固定 main 仍为 \`af125b572291a74945bb247397063eed412c6cdf\`；PR #62 仍 Draft/Open，未合并。代码实现 SHA：\`2629cf56ebe23971fc4b3ef0f018a55753d19e19\`。

**实现：** 新增 \`plugins/plugin-manager/client.ts\`（15 行）：
- 导出冻结的 \`PLUGIN_MANAGER_DESCRIPTOR\`：\`{id:'plugins',title:'插件',position:'top',order:2,apiVersion:1}\`，与 PRE-FINAL 冻结身份及既有 canonical key 一致。
- 导出 \`createPluginManagerClientModule(render)\`；Shell 组合根通过单一 \`render:()=>unknown\` 注入既有管理视图，模块只返回 \`workspace.primary-page\` capability。
- 返回 \`canDeactivate:()=>false\`，普通停用和 \`{force:true}\` 均被现有 Runtime 的 owner lifecycle guard 拒绝。Runtime 会在 force dirty-check 分支之后仍执行 owner guard；未修改 Runtime 内核。
- 仅 import contracts 类型与 plugin-runtime 类型；不 import Shell、PluginPanel、Registry、状态存储或 Host。无 activate/deactivate 副作用，无新的业务 UI、持久化或权限声明。

**双平台证据：** AI-UX Run \`49810717721\`；Ubuntu job \`153466719532\`、Windows job \`153466718795\`。两端 P07 专项测试均为 15 PASS / 2 预期 RED：R01（真实 manifest/client 注册、trusted descriptor 与延迟 render）和 R02（普通及 force 停用拒绝）双平台 PASS；仅 R03（Core canonical recovery）及 R12（Shell 真实 composition / 移除旧硬编码业务入口）保留给后续 07C-03/05。旧页面/区域基线两端均 81/81 PASS；两端 Root/Shell TypeScript typecheck、Shell build 均 SUCCESS；Windows 真实生产 Shell Chrome profile restart SUCCESS。Artifacts：Ubuntu \`17007145695\`，Windows \`17004588290\`。AI-UX workflow 总结 failure 是因 R03/R12 的阶段性 RED 仍保留，不是本任务回归失败。

同一代码 SHA 的其他 workflow：DOC-TOOLS focused、DOC-TOOLS native editor、AI-IMAGE-01A、AI-IMAGE-01B 均 SUCCESS；V0.1 AI provider settings 与 V0.1.3 provider model contract 在本记录提交时仍运行中，状态以 GitHub 最新记录为准。

**07C-02 结论：** Client 契约与生命周期本地保护已实现并在 Windows/Ubuntu 验证；没有把模块自述当作可信宿主身份，没有修改导航/Registry/ShellLayout，也没有提前实现 Recovery。下一项 PAGE-PLUGIN-07C-03：在 Shell 可信组合根接入 bundled manifest + Client + render port，建立不可被 extraPlugins/伪造 descriptor 冒领的 manager trusted owner；保护注册只允许在可信 render port 存在时发生，并保留 headless 测试不注册。先写 R03/R12 的分层 RED/正对照，再改 Registry/App composition，不提前迁移旧 ShellLayout 入口或实现完整 Recovery。继续不合并 main、不发布、不启用 DSH。

## 10. PAGE-PLUGIN-07C-03 可信管理器注册与 Shell 组合根接线（2026-12-16）

**状态：07C-03_IMPLEMENTED / 07C-04_NEXT。** 固定 main 仍为 `af125b572291a74945bb247397063eed412c6cdf`；PR #62 仍 Draft/Open，未合并。最终代码与测试固定 SHA：`5e2d42e8e2f5613540a5d1da6831c2f0363dc039`。本阶段没有扩大冻结的生产路径预算；PR 总计 24 个路径，其中生产代码 18 个路径（低于条件上限 23），其余为既有 CI、测试和本预研文档。

**分层 RED：** 先在测试中拆分原混合 R12：
- RED SHA `8e5ba58806f12a9c684e5a19b2567264fe7a6385`，Run `49819064647`；Ubuntu job `153496167504`、Windows job `153496168450`。
- 两端 Root/Shell typecheck、Shell build 均 SUCCESS；旧页面/区域基线各 81/81 PASS；P07 20 项均保留真实语义断言，首次结果 16 PASS / 4 FAIL：R03、R12、R18、R20。
- R12 现在只负责 App / CapabilityProvider 的可信 render port；R18 检查 render-port 条件注册、受保护 owner 与 extraPlugins 边界；R19 保留旧 ShellLayout 入口作为后续迁移的正对照；R20 检查受保护页面通用文案。没有以导入失败、跳过或删除断言制造 RED。

**实现：**
- `registry.ts` 增加可选可信参数 `renderPluginManagerPage`。只有宿主真实提供此 render port，才将 bundled `plugin-manager/manifest.json` 与 `createPluginManagerClientModule` 加入内置 Registry 列表；headless 没有 UI 时不注册管理器。
- 管理器的 manifest、module、descriptor 作为内置可信组合项，注册顺序在 `extraPlugins` 之前。trusted descriptor 只从内置 RegistryPlugin 的 `primaryPage` 进入 `trustedPages`；extraPlugins 映射不携带 `primaryPage`，同 ID 的 extra 项不能覆盖先注册的可信 owner，也不能凭伪造 descriptor 获得 canonical alias 或 protected 标记。
- 只有实际成功注册的精确 manager owner + 精确 `PLUGIN_MANAGER_DESCRIPTOR` 才设置 `protectedPluginManagerRegistered`。该保护使管理器自动启动，忽略普通 disabled 列表与启停偏好；目录列表显示 `protectedPage`；Shell `setEnabled(false)` 在写偏好之前拒绝；Client 的 `canDeactivate:()=>false` 继续阻止 Runtime 普通及 force 停用。没有把 manager 加入普通持久化白名单，也没有修改 Runtime 内核。
- `App.tsx` 把既有 `PluginPanel` 作为唯一 render port 传入 `CapabilityProvider`；Context 只转交该入口，Registry 保存页面能力。没有复制第二套 PluginPanel 或增加新的 UI/业务存储。
- `resolvePrimaryNavKey` 对预留的 manager canonical identity 保留 `plugins` Core 路由，即使 manager 缺失、未可信或身份重复，也不会将路由静默丢失；执行权限仍由 `findActiveCorePage` 的精确可信身份决定。真正的 Core Recovery UI 与 ShellLayout 业务入口迁移仍留在后续阶段。
- `PluginAction` 的保护提示改为通用“此页面为受保护页面，不能停用”，不再把所有受保护页面误称为“项目工作台”。
- 真实生产 Chrome 测试新增 P07C03：通过实际指针点击管理器条目，验证状态“受保护”、停用按钮 disabled、提示文案正确。原 ShellLayout 的旧 PluginPanel 入口由 R19 正对照保留，尚未提前迁移。

**兼容性与测试夹具修正：** 首次代码 SHA `775ec8cf88998644ee386bbc92362f8ba8ba65d6` 的 AI-UX 双平台测试通过，但 V0.1 AI provider settings 的真实浏览器 B01 发现生产 `expectedPlugins` 仍是 12 项旧清单。该失败仅是生产浏览器 fixture 漏记新增的 manager row；已在 `tests/browser/ai-chat-managed.test.mjs` 只为真实 Shell production composition 增加 `weavespace.plugin-manager`，没有修改 headless fixture 或把管理器加入无 UI 测试组合。最终 SHA `5e2d42e8` 的 B01–B13 全部通过。

**最终双平台证据：**
- AI-UX Run `49820779944`；Ubuntu job `153502248322`、Windows job `153502247820`。两端 Root/Shell typecheck 与 build SUCCESS；旧页面/区域基线各 81/81 PASS；P07-R01–R20 为 20/20 PASS；Windows 真实生产 Shell Chrome profile restart SUCCESS，包含 P07C03 manager protected 的真实鼠标验收。Artifacts：Ubuntu `17010413078`，Windows `17010602854`。
- V0.1 AI provider settings Run `49820797689` SUCCESS，真实浏览器 B01–B13 全部 PASS；Artifacts：`17010793095`、`17011411259`。
- V0.1.3 AI provider model contract Run `49820797357` SUCCESS；Windows job `153502307392`、Ubuntu job `153502308095` 均 SUCCESS。Artifacts：Windows `17011441287`、Ubuntu `17011575770`。
- 同一最终 SHA 的 AI-IMAGE-01A Run `49820797334`、AI-IMAGE-01B Run `49820797356`、DOC-TOOLS focused Run `49820797330`、DOC-TOOLS native editor Run `49820797494` 全部 SUCCESS。

**07C-03 结论：** 可信 render port、manager owner 注册、受保护启停、canonical recovery 路由保留及生产 UI 保护验收已完成；没有迁移旧 ShellLayout 入口，没有实现完整 Recovery，没有新增 Registry/Runtime/持久化，没有修改 DSH。PR #62 保持 Draft/Open，main 未变；不合并、不发布、不启用 DSH。

**下一项 PAGE-PLUGIN-07C-04：** 实现最小独立 Core Recovery 页面与故障状态编排。缺失/停用/激活失败/渲染异常时均留在 canonical `plugins` 路由；只有可信 manager owner 可重试，重试复用现有 Registry `setEnabled` 与 PageBoundary/reset 能力；提供返回项目入口；双页故障不得自动导航循环，不得借恢复 UI 绕过 protected guard。先为 missing / spoof / quarantined / render throw / retry success / retry failure / no-loop 写 RED 和真实焦点、鼠标验收，再实现 50–200 行恢复模块。07C-05 才迁移 ShellLayout 到通用 `PrimaryPageContent` / `PageBoundary`，删除旧 `WorkbenchSectionPage` 的 PluginPanel 专用入口。继续复用现有导航、注册表、偏好与页面边界，不做第二套管理器。
## 11. PAGE-PLUGIN-07C-04 Core 管理器故障恢复（2026-12-16）

**状态：07C-04_IMPLEMENTED / 07C-05_NEXT。** 本轮最终代码与测试固定 SHA：`b51055a98b9ca42d47c6e331e0dcdeada7ff3925`；固定 main 仍为 `af125b572291a74945bb247397063eed412c6cdf`；PR #62 Draft/Open，未合并。PR 当前 30 个变更路径，其中生产路径 22 个，低于 PRE-FINAL 冻结上限 23；没有扩展到 Runtime、Host、会话/项目存储或 DSH。

**首次 RED：** 测试 SHA `04e5dc072926260c8d9d6ff29e8da64c9dfd6239`，Run `49834563486`。Windows job `153551329011`、Ubuntu job `153551328197` 均先通过 Root/Shell typecheck、Shell build 和旧页面/区域基线 81/81；P07 专项 23 项中 20 PASS / 3 FAIL，失败精确为新加的 R21、R22、R23，原始 artifacts：Windows `17016732515`、Ubuntu `17015819322`。RED 保留了真实语义失败，不使用 skip/TODO 或删断言。

**实现：**
- 新增 `apps/shell/src/components/PluginManagerRecovery.tsx`（32 行 Core UI）。恢复按钮只在 `registry.list()` 返回精确 `weavespace.plugin-manager` 且 `protectedPage === true` 时出现；仅有相同 pluginId、ACTIVE 状态或 extra/spoof 注册都不构成授权。缺失/伪造/不可信时不提供重试入口，只提示无法确认可信管理器，并保留现有 WorkbenchPageFrame 的“返回项目”操作。
- 新增 `apps/shell/src/capabilities/plugin-manager-recovery-model.ts`（13 行纯状态模型），统一输出 `none / activate / render`：缺失/伪造/未就绪/操作进行中均为 `none`；可信但未激活（包括隔离/故障态）走 `activate`；可信且 ACTIVE 但页面渲染异常走 `render`。R25 对这三类状态及 pending/ready 门禁作独立单测。
- 已注册但未激活的可信管理器，重试只调用现有 `registry.setEnabled(PLUGIN_MANAGER_OWNER, true)`；激活失败留在恢复页并显示 Registry 原因。管理器仍 ACTIVE 但页面渲染异常时，只重置页面尝试计数，不停用、不强制重启、不写启停偏好。
- `WorkbenchSectionPage` 不再直接 import 或渲染 `PluginPanel`；它接收可信 `PrimaryPageContribution`，通过现有 `RetainedPrimaryPageContent` / `PageBoundary` 渲染，缺失或异常时使用 `PluginManagerRecovery` 作为 fallback。没有复制第二套管理器、目录或 Error Boundary。
- `ShellLayout` 通过 `findActiveCorePage(primaryPages, 'plugins')` 获取精确可信管理器贡献；管理器失败时 canonical `plugins` 路由保持不变。用户点击重试才递增 manager attempt 并重建既有 PageBoundary；没有 effect 自动跳转、自动重试或导航循环。
- 当前仍保留 `ShellLayout → WorkbenchSectionPage` 这一薄兼容路由壳，但业务 `PluginPanel` 已经由 Registry 提供的 page render port 渲染。07C-05 再将该薄壳迁移到统一 `PrimaryPageContent`，并删除 `WorkbenchSectionPage`，不会在 07C-04 提前混做两阶段。

**RED→GREEN 与真实浏览器验收：**
- 最终 AI-UX Run `49838109883`：Windows job `153563975972`、Ubuntu job `153563976884` 均 SUCCESS。两端 Root/Shell typecheck、Shell build SUCCESS；旧页面/区域基线各 81/81 PASS；P07-R01–R25 共 25/25 PASS。Artifacts：Windows `17018764038`、Ubuntu `17018589076`。
- Windows 真实生产 Shell Chrome profile restart SUCCESS，原 P07C03 manager protected 鼠标验收继续通过。
- 新增真实 Shell 故障注入浏览器场景 `P07C04-real-shell-manager-missing-render-fault-retry-and-no-loop`：缺失管理器无重试按钮；渲染故障进入恢复页；持续故障重试后仍停留原路由；解除故障后重试成功恢复管理器；返回项目后焦点回到项目导航。通过 CDP `Input.dispatchMouseEvent` 进行真实指针命中，不用 DOM `.click()` 替代。整个 `tests/browser/165-ui-f06-03a-lifecycle.test.mjs` 共 14/14 PASS，退出码 0；原 A01–A09、P02、P06A、P06B 均未回归。
- 同一最终 SHA 的 DOC-TOOLS focused、DOC-TOOLS native editor、AI-IMAGE-01A、AI-IMAGE-01B workflows 均 SUCCESS；V0.1 AI provider settings 与 V0.1.3 Provider model contract 在该 SHA 的复验时仍运行中；其状态需以各自 workflow 最终结果为准，不在此提前标记通过。

**07C-04 结论：** Core 恢复入口、可信重试门禁、渲染故障隔离、失败留在原路由、成功后恢复和返回项目焦点均完成；无第二套注册表/Runtime/PluginPanel、无新增持久化、无启停权限绕过。PR #62 保持 Draft/Open，main 未变；不合并、不发布、不启用 DSH。

**下一项 PAGE-PLUGIN-07C-05：** 把 `ShellLayout` 中 plugins 专用 `WorkbenchSectionPage` 分支迁移到统一 `PrimaryPageContent` / `PageBoundary`；为统一页面内容入口提供受保护 manager 的 `kind=plugins` 与 Core Recovery fallback；缺失/伪造/渲染异常仍留在 canonical `plugins` 路由；通过后删除 `WorkbenchSectionPage.tsx`，保留现有 `PluginPanel` 作为 manager render port。继续复用现有 Registry、descriptor、PageBoundary、WorkbenchPageFrame 和偏好存储，不新增第二套管理器或持久化格式。随后进入 07D 小窗响应式与真实浏览器完整验收，再进入 07-FINAL 独立终审及合并建议。

## 12. PAGE-PLUGIN-07C-05 统一页面渲染入口迁移（2026-12-17）

**状态：07C-05_IMPLEMENTED_AND_VERIFIED。** 本阶段沿 PR #62 原分支推进，未创建重复分支；固定 main 仍为 `af125b572291a74945bb247397063eed412c6cdf`，未合并、未发布、未启用 DSH。07C-04 固定基线为 `b51055a98b9ca42d47c6e331e0dcdeada7ff3925`。

**RED 证据：** 首次统一宿主契约提交 `39873fd95dab7e056e0dfdb4e4534352ebda65b8` 的 AI-UX Run `49841043139` 双平台失败，失败仅落在新建的 R19、R23、R26：旧 ShellLayout 仍引用 WorkbenchSectionPage，PrimaryPageContent 尚未接收 Core fallback，缺失 manager 分支也尚未由统一 frame 承载。Root/Shell build 与旧页面/区域基线通过；该 RED 保留为迁移前证据，不删除、不改写为通过。

**本轮实现候选：**
- `ShellLayout` 不再导入或渲染 `WorkbenchSectionPage`。plugins canonical route 仍通过既有 `findActiveCorePage(primaryPages,'plugins')` 取得可信 manager contribution，并把 Core-owned `PluginManagerRecovery` 作为 fallback 注入 `PrimaryPageContent`；用户重试仍只增加 manager attempt，不改变 navKey。
- `PrimaryPageContent` 扩展为统一独立页面宿主：可选接收可信页面 contribution、`kind='plugins'`、Core 标题/说明与 fallback。页面缺失时，fallback 仍位于统一 `WorkbenchPageFrame`；页面存在但 render/React 子树异常时，由既有 `PageBoundary` 呈现同一 fallback。没有新增第二套 Error Boundary、Registry、Runtime 或持久化。
- 删除不再被 Shell 使用的 `WorkbenchSectionPage.tsx`。保留 diagnostics/trash 的真实业务注入在 App/Registry 中，不将其重新写回 Core 路由。
- 更新历史兼容测试：诊断/回收区测试改为断言 ShellLayout 不再硬编码业务 renderer；命令面板测试以 PrimaryPageContent 为宿主顺序锚点；P07-R21/23/26 断言恢复注入、统一 PageBoundary 与 missing fallback。真实浏览器 fixture 移除无用旧组件导入；原 P07C04 missing/fault/retry/no-loop 鼠标与焦点场景保持原测试入口。

**双平台最终证据：**
- AI-UX Run `49942410752`：Windows job `153933543898`、Ubuntu job `153933545366` 均 SUCCESS；Root/Shell typecheck 与 Shell build SUCCESS；旧页面/区域基线 81/81 PASS；P07-R01–R26 共 26/26 PASS；真实 Chrome profile、P07C04 missing/render-fault/retry/no-loop、A08/A09 浏览器用例全部通过。Artifacts：Windows `17066670132`、Ubuntu `17066002085`。
- 同一候选 SHA `78867e7c1be54d903f45bfd9424e5ea9b063dd98` 的 DOC-TOOLS focused、DOC-TOOLS native editor、AI-IMAGE-01A、AI-IMAGE-01B 均 SUCCESS；V0.1 AI provider settings 与 V0.1.3 provider model contract 后续仍按各自最新 workflow 状态核验。
- **07C-05 结论：** 统一页面入口、受保护管理器 fallback、缺失管理器保留 canonical frame、旧 WorkbenchSectionPage 删除均已双平台和真实浏览器验证。进入 07D，不合并 main、不发布、不启用 DSH。

## 13. PAGE-PLUGIN-07D 小窗口响应式与滚动可用性（2026-12-17）

**状态：07D_IMPLEMENTED / AI-UX 双平台 PASS；同 SHA 兼容 workflows 收尾中。** 固定 main 仍为 `af125b572291a74945bb247397063eed412c6cdf`；PR #62 保持 Draft/Open，未合并、未发布、未启用 DSH。

**RED 与根因证据：**
- 首次扩大视口覆盖的 RED SHA `f4dd5b9f86a544ed2fbd43f6eba0abc73f218199`，Run `49943120312`。Windows lifecycle fixture 的 A08/A09 在 800x560 暴露 compact manager 仍未接管滚动，卡片内容不能通过预期内部滚动到达；A09 在 800x660 发现列表可视区仅 27px。Ubuntu 的静态契约/构建通过。
- 真实生产 Shell RED SHA `c4b6448fb2b29a516a6f9b9af303ec16eeb1fbe2`，Run `49943206691`，Windows browser profile 在 PAGE01 800x560 实际测得 list/detail 可视高度仅 14px / 41px；Root/Shell build、旧基线和 P07 26 项均通过。这证明问题不是测试 fixture 假象，而是实际 Shell 的高度分配缺陷。
- 第一轮 compact scroll 修复 SHA `e92ac74b0490b41684cd8ddbab8acb8977c0c2a7`，Run `49943384110`。生产 Shell 检查暴露测试契约需同步：compact 模式滚动责任已从 cards 移至 manager；该轮还未通过 pane 最小高度检查。
- 后续 RED SHA `bd065d3563a577fa1b99943d8ad38d4488f88521` 之前的 Run `49943654345` 显示 800x560 list 内容区仍只有 79px，说明只扩大断点不够，必须给列表/详情布局留出实际高度。

**实现：**
- 将短窗口断点从 `max-height:520px` 扩展到 `max-height:700px`。高度不足时由 `.plugin-manager` 自身承担纵向滚动；内容和卡片区不再被错误地压缩成独立小滚动窗口；页面 frame 与浏览器根视口保持不滚动。
- compact 模式下 list/detail layout 使用 `height: clamp(360px, 65vh, 460px)` 并保留既有 760px 容器查询的垂直两段布局；不覆盖宽屏原本的双栏 grid。
- 更新真实生产 Shell PAGE01 浏览器契约：在 1600x900、1024x660、800x560 验证实际页面几何、滚动责任和 list/detail 各自至少 96px 可视区；compact 时验证 manager 可滚到最后一项。
- 更新 lifecycle fixture A08/A09：覆盖 1440x900、800x660、800x560、600x480、390x480；验证卡片/列表/详情内部滚动、根页面无横向或纵向溢出、列表与详情可视区不低于 96px。

**双平台最终证据：**
- AI-UX Run `49943913826`：Windows job `153938675142`、Ubuntu job `153938675510` 均 SUCCESS；Root/Shell typecheck 与 Shell build SUCCESS；旧页面/区域基线 81/81 PASS；P07-R01–R26 26/26 PASS；真实 Chrome profile 与 P07C04 recovery 场景通过；A08/A09 14 个 lifecycle/browser cases 全部 PASS。Artifacts：Windows `17065914683`、Ubuntu `17067090490`。
- 真实生产 Shell PAGE01 实测：1600x900 list/detail 为 367px / 409px；1024x660 为 385px / 427px；800x560 为 102px / 217px。compact manager 内部滚动生效，page/root 无滚动溢出。
- lifecycle A09 实测：800x660 为 128px / 256px；800x560 为 102px / 217px；600x480 为 100px / 215px；390x480 为 100px / 215px。卡片模式 A08 同样可在 manager 内到达最后一项。
- 同一最终代码 SHA `0d9a9be2624dfb8b7bfc967263538113088f279c` 的 DOC-TOOLS focused、DOC-TOOLS native editor、AI-IMAGE-01A、AI-IMAGE-01B、V0.1 AI provider settings 与 V0.1.3 provider model contract 均 SUCCESS。

**07D 结论：** 已修复真实 Shell 800x560 及窄窗口下列表/详情高度坍缩；不改变页面路由、Registry、Runtime、偏好格式或数据模型。进入 07-FINAL 独立终审。

## 14. PAGE-PLUGIN-07-FINAL 独立终审（2026-12-17）

**状态：07-FINAL_PASS / 等待用户明确批准合并。** 最终代码与测试 SHA：`0d9a9be2624dfb8b7bfc967263538113088f279c`；AI-UX Run `49945043958` Windows job `153942539616`、Ubuntu job `153942540072` 均 SUCCESS。main 仍以 `af125b572291a74945bb247397063eed412c6cdf` 为 merge base；与当前 `main` 比较 ahead 72 / behind 0。PR #62 保持 Draft/Open。

**终审发现及修正：**
- 首轮终审发现 Registry 直接 import UI 层的 `catalog-placement-model`，违反 capability → UI 单向依赖。
- 已改为 `ShellCapabilityRegistry.pluginCatalogFacts()` 输出只读原始事实和 Manifest 校验后的静态声明；`PluginPanel` 在 UI 层用 `projectPluginCatalog` 组合视图模型。
- P07-R13/R14 增加边界断言：Registry 不得 import `components/plugin-catalog` 或 `projectPluginCatalog`；UI 必须复用 Registry facts。最终 P07 26/26 PASS。
- 没有移动/新增生产路径，保持冻结路径预算；没有把投影/生命周期逻辑复制到第二套 Registry、Runtime 或 Host。

**完整 Diff / 路径预算：**
- PR 共 33 个变更路径，其中生产路径 23 个，恰好达到 PRE-FINAL 冻结上限 23；其余为 workflow、docs 和测试。没有越过预算或暗中扩张。
- 总变更约 1958 行新增 / 564 行删除；`PluginPanel.tsx` 194 行；新增 catalog 模块 controls 200、details 168、items 125、placement model 182、primitives 174 行；Core Recovery 33 行、Recovery model 13 行、manager client 15 行、responsive CSS 136 行。新生产模块均不超过 200 行。
- 既有 `PluginPanel.css` 为旧样式基线，本 PR 只做必要的 82 行增量；响应式规则独立在 `catalog-responsive.css`，未借本任务进行无关全量 CSS 重写。
- Diff 检查：0 trailing whitespace、0 conflict markers、0 test.skip / test.only / test.todo、0 新增 TODO/FIXME。Source integrity SUCCESS。

**复用与安全审计：**
- 唯一插件身份按 pluginId 汇总；多 placement 只增加 location/placementCount，不增加 pluginCount；重复事实一致时去重，冲突事实 fail closed 且不暴露首条 owner 对象。
- accepted placement 继续以 P04 projection 为唯一排序、容量和 owner 权限事实；静态声明只来自可信 Shell 常量并经本地 Manifest capability 校验；inactive plugin 只显示 declared，不伪装成 accepted/active。
- 插件管理器只在真实 Shell render port 存在时作为 bundled trusted owner 注册；extraPlugins 无法冒领；普通/force deactivate 都被原 Runtime guard 阻止；Core retry 仅使用既有 Registry `setEnabled` / PageBoundary reset。
- 项目/文档/会话存储格式、Host 协议、权限模型和 DSH 均未改变；没有启用 DSH、发布或合并。

**最终 CI / 浏览器矩阵（最终代码 SHA）：**
- AI-UX Run `49945043958`：Windows + Ubuntu SUCCESS；Root/Shell typecheck/build SUCCESS；旧页面/区域基线 81/81；P07 26/26；真实 Chrome 14/14。Windows artifact `17067295569`，Ubuntu artifact `17065728996`。
- DOC-TOOLS focused Run `49945054019`、DOC-TOOLS native editor Run `49945054165`：SUCCESS。
- AI-IMAGE-01A Run `49945054187`、AI-IMAGE-01B Run `49945054039`：SUCCESS。
- V0.1 AI provider settings Run `49945054099`、V0.1.3 provider model contract Run `49945054020`：SUCCESS。
- 07C-05 / 07D 独立 RED 首次失败均保留：`49841043139`、`49943120312`、`49943206691`、`49943654345`；失败均由后续最小修复解决，没有删除断言或将失败标记为 skip。

**最终建议：** PAGE-PLUGIN-07 范围、架构、路径预算、跨平台 CI、真实浏览器和兼容性工作流均通过。建议以 Merge Commit 合并 PR #62，保留完整阶段历史；但 PR 继续保持 Draft/Open，未经用户明确批准不合并 main。合并前不发布、不启用 DSH。
