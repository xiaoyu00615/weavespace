# PAGE-PLUGIN-06A-PRE · 项目工作台独立页面贡献

日期：2026-12-16。状态：PRE_FROZEN / RED_PENDING（§7–10 为最终冻结，覆盖前文候选设计；未进入生产实现）。
固定父 main：`7a0a96331fb2ac199c39c550d01569a7e8f7c820`，tree `9ccc7ab9b6dd9f31d52f6f67debc76ab5d7e787c`，2553 entries，truncated=false。已检查 open PR（无 06A 候选），固定树无 plugins/project-workbench。沿 docs/80 H1、L1、S1、06A/B 及 docs/83 冻结契约推进；不新增 Runtime、路由器、状态库、Slot、布局引擎或重复业务。

## 1. 05B 收口证据

#56 `1b1b2956`、#57 `6c1aed2a`、#58 `7a0a96331fb2ac199c39c550d01569a7e8f7c820` 均 Merge Commit。最终 main 9 workflows / 22 jobs 全部 SUCCESS（run 49739843673、49739843345、49739843468、49739843349、49739843391、49739843577、49739843386、49739843171、49739843071）。已读取 P0 job 153225650164：3461 tests、3458 PASS / 0 FAIL / 2 Skip / 1 TODO；专项 job 153225652232：exact main SHA、264/264 Host、21/21 Chrome、TR05/06、main integrated regression branch PASS；AI jobs 153225649953/153225650820 B01/B09/B13 PASS（工作流全部通过）。首次 main B01 失败与专项启动 timeout 证据保留于 docs/85 §15 及 #58 PR；timeout 同 SHA 重试通过，根因未确定，最终 main 无复发。05B CLOSED。旧 256 与 253 文件仍在 tests/red，已通过但未自动纳入 P0；本 PRE 基线显式运行，不宣称 P0 已包含；后续独立测试-only promotion 需保留历史和原断言。

## 2. 目标与非目标

06A：把项目工作台唯一真实视图由 trusted workspace.primary-page 贡献承载，保留原 alias projects、导航保护与 UI。项目工作台是 V0.1 受保护核心业务插件，页面贡献插件化并非允许普通用户停用后锁死程序（docs/80 H1）。启动/恢复、全局导航、命令仲裁、Provider、权限仍由 Core 管理。普通页面切换保持同一工作台 DOM root、编辑器实例、草稿、Quick File、项目布局、AI 状态；隐藏与停用分离。

06B 才接线已有 page-region 的 side/bottom placement。P04 V1 仅两个 role、最多两个区域，左/中/工具栏不能假冒已有 region；先审计既有项目树、viewer、document.tools 专用能力，再决定是否需要新版本契约。07 三级目录、08 状态恢复、09 集成后置。本轮不改项目业务、Host/存储/授权、文件读写、布局树、Provider、插件版本/发布、DSH；不把工作台塞进标准 WorkbenchPageFrame 造成双 main、重复标题或返回按钮。

## 3. 已读源码与 REUSE / EXTEND / NEW

| 已有实现（固定父 SHA） | 判断及边界 |
|---|---|
| primary-page-descriptor.ts CORE_IDENTITIES、primary-pages.ts（70 行） | REUSE exact trusted alias、strict descriptor、collect/installed、safe render；EXTEND projects 特殊受保护恢复语义；不得改变普通 canonical V1 fallback，或放宽 trash/diagnostics fail-closed。 |
| registry.ts（342 行）、CapabilityContext.tsx（166 行）、App.tsx | EXTEND 单一 trusted render port 注册，不为 headless caller 伪造视图；不要复制 runtime；ready/revision/StrictMode start 原语义保留。 |
| navigation-model.ts（123 行）、GlobalNav.tsx、workbench-commands.ts | REUSE protected projects 行（不可隐藏/换组/排序）、旧 icon/alias；命令跳转仍 projects，故障恢复入口可达但不授予编辑。 |
| ShellLayout.tsx（216 行）、shell.css（3284 行）L71–80 | EXTEND 通用宿主和稳定 workbench mount；保留 .project-workspace display:contents / [hidden] display:none、外层 .shell grid、resize data flags、原焦点/ARIA；禁止新增改变 grid item 的包装盒。 |
| PrimaryPageContent / WorkbenchPageFrame | REUSE 通用安全 render/Error Boundary 机制；工作台使用受保护保留挂载的布局形态，不重复标准独立页 frame；若需提取公共 boundary，单一实现。 |
| project-sidebar-size / side-dock-size / use-side-dock-layout / side-dock-controller / side-dock-persistence | REUSE 现有几何、优先级、scope、偏好、drag cleanup；不得在页面与外壳分别算宽度或双写。 |
| ProjectTree / ProjectList / QuickFilePanel / SplitWorkspace / ProjectPreviewPane / QuickFilePreview / DocumentToolbar / OpenedDocumentsBar / DocumentToolsHost / ConflictBanner / SideDock / BottomDock / StatusBar | REUSE 原业务及顺序；隐藏时 document tools blocked、Dock projectVisible=false，原实例保留策略不变。 |
| WorkspaceProvider / DocumentActions / QuickFile / ResourcePane / Trash / Metadata / TreeCommands / EditorHistory | NO CHANGE 所有数据 owner 与 Provider 顺序保持。 |
| workspace-persistence（784 行）、workbench-preferences、navigation preference | REUSE V1 四 alias、插件 canonical → projects、现有偏好；受保护工作台不进入可停用白名单、不接受 false override；不改 schema。 |
| PluginPanel（573 行）、registry.setEnabled、PluginRuntime.deactivate | EXTEND 受保护 owner：UI 明确保护，registry 在写偏好前拒绝停用；可信 module canDeactivate 拒绝直接 runtime deactivate（含 force，现有 guard 不被 force 绕过）。不改通用 runtime，不以 dirty checker 替代保护。 |
| tests/browser/166（945 行）、ai-chat-managed（521 行） | REUSE 既有真实 Host/Chrome；新增小 helper，而非继续堆叠大文件；精确插件清单 B01 从 11 增至 12 前必须全面查找其他消费者。 |

## 4. 候选设计（待固定消费者证据后冻结）

- NEW 薄 plugins/project-workbench/manifest.json + client.ts，owner=weavespace.project-workbench / page id=projects / title=项目 / top / order=0 / apiVersion=1。仅 primary-page capability，无权限/额外事件，唯一可信 composition port。外部同名 provider 不得获得 protected alias 或 mount。受保护自动激活只限真实 trusted composition，headless 保持原行为；异常启动进入恢复视图而非伪造 ACTIVE、静默启用不相关插件。
- EXTEND 通用 retained page host（只允许可信 workbench identity；非任意插件无限 keep-alive）。由 host 管外层 grid、测量、visible 和现有控制器，工作台 JSX 抽离成小模块；render port 通过必要宿主 context 取已有数据，不另建状态/服务或第二渲染路径。首次 ready 时只挂载一个业务 root；ready 未到/失效只提供最小非编辑恢复 UI、可进插件管理、重试真实激活；不把正在编辑的组件因普通导航/revision 重新 key 或卸载。启动异常或 render 抛错不隐式保存、丢弃草稿或触发文件操作。精确故障后的恢复边界需验证，禁止假称不可预见 crash 能无损保留任意组件本地状态。
- 保护分两层：可信 registry 的 setEnabled(false) 在偏好写入前拒绝，模块 canDeactivate=false 使 runtime 普通/force 停用均 fail-closed；UI 只显示受保护状态，失败 owner 仍有重试启用入口。保护不是 Host 授权，不替换其他插件原 guard，不添加通用 runtime 特权字段。明确测试初始 disabled/伪造 preference/重复 reserved identity、未 ready、异常 render；不依靠 UI 按钮 disabled 作为唯一防线。
- 项目 alias 始终是安全恢复目的地；active trusted contribution 才提供业务视图。canonical reserved identity 无真实可信 owner 不得映射到业务视图；导航、命令、业务挂载分离，其他页面缺失仍回 projects。不得把 protected projects 简单加入普通 migrated predicate 后形成自循环/空白；复用现有判定，具体 helper 签名在 PRE-FINAL 冻结。
- 生产预算暂定 ≤15 路径（待审计后逐项冻结）：manifest/client、App/CapabilityContext/registry、primary-pages、ShellLayout、PrimaryPageContent 或共享 boundary（仅必要）、工作台抽离模块及 resize/layout helper（最多三）、PluginPanel 最小保护显示、必要恢复组件、必要 CSS/导航投影；无新大文件，目标 50–200 行，>250 说明，约300 优先拆分。已有大文件只做接线，不新增长业务；超预算先更新 PRE。不要求为行数机械拆分。

## 5. RED / VERIFY 候选矩阵

| 编号 | 必须证明（正负对照，先 RED） |
|---|---|
| P06A-01 | manifest/descriptor exact trusted owner；默认激活、有 port 才登记；headless/伪造/重复拒绝；发现不 render。 |
| P06A-02 | protected projects alias 与 canonical admission、唯一 mount、未 ready 不错误写回路由；trash/diagnostic/普通页兼容。 |
| P06A-03 | registry 拒绝 stop 无偏好写；runtime normal/force stop 均拒绝；初始 false override 不锁死；其他插件启停正常。 |
| P06A-04 | 独立页来回保留 DOM root、editor/tab/layout/Quick File；重复 revision 不 remount；恢复分支不启动业务、不隐式文件写。 |
| P06A-05 | 原 grid、左右 resize、键盘/真实鼠标、drag hide/collapse cleanup、窄视口；无双 Dock/StatusBar/工具栏。 |
| P06A-06 | 实际 Host dirty 编辑、项目/诊断/回收/插件/Profile 来回，零 edit/save，原字节不变；原 dirty stop guard 生效。 |
| P06A-07 | AI 草稿、会话、Dock 状态、默认关闭及 DSH 执行禁止；Demo 无 AI 请求。 |
| P06A-08 | V1 快照兼容、跨 workspace scope、重启恢复，原偏好/资源授权/Quick File 不持久化。 |
| P06A-09 | 受保护 owner 故障恢复入口及焦点，不自循环、不伪造业务可用；故障恢复不扩大权限。 |
| P06A-10 | 精确全插件清单、日志 owner 白名单、catalog count/category、命令和 selectors 同步；B01 不改成宽松 includes，不跳过。 |

复用 190/252/253/254/255/256、155/172/161/183、02 lifecycle、162–166、AI B01–13。166 已有 M05b dirty/DOM identity、IMG01、TR05/06、LP01、OD04–06、SET04；新增独立小 helper 接线，保持原证据，不复制 runner/Host。RED 只新增目标断言、不破坏旧测试；保存第一次失败。GREEN 后 P0 promotion；真实 Chrome/Host、双 OS、完整 P0、已有 AI release/provider 两套 workflow 必须在合并前触发，避免 05B 清单遗漏。

## 6. 本轮执行与下一步

现有 AI-UX-01 workflow 新增仅 PRE 分支触发的固定 checkout git grep 审计（生产、projects literal、catalog、plugin 路径）、原有 252–256 基线测试及 evidence 文件；不新建 workflow。当前只读源码抽查不是全量消费者审计，需读取两平台 artifact、逐项核验命中和旧分支相似实现，冻结实际生产/测试清单后进入 06A-RED。不修改 main，不提前实现或合并，不发布、不启用 DSH。

排期：00、01、02、03、04、05A、05B 完成（7/12）；06A PRE→RED→A/B→GREEN→VERIFY→FINAL→授权合并→main 验收；06B 内部区域；07 目录三级；08 状态恢复；09 集成验收。


## 7. 固定消费者审计结果 / PRE-FINAL

固定审计 SHA `e0c63e696d8252f35fe0487c897de0bb63e414da`，相对父 main 仅 docs/86 与现有 AI-UX workflow。run 49742670117 SUCCESS；Windows job 153234812246 / artifact 16973645059，Ubuntu job 153234812853 / artifact 16972418823。两份 ZIP 已下载并独立读取；五份 inventory 逐行比较一致（忽略 CRLF）：479 consumer matches、43 production files（包含 README）、138 projects literal matches、93 catalog matches、105 plugin tree paths。Ubuntu ZIP 7 entries，Windows 含真实 Chrome 证据；两平台 50/50 + 61/61，无 fail/skip/todo；Windows P02-08 原真实挂载/指针及 P02-07 reload PASS。查重范围为固定模式及下述人工补读，不是全仓所有可能动态调用的形式化证明。

43 路径按职责分流：
- 直接接线：App、CapabilityContext、primary-pages、registry、PrimaryPageContent、ShellLayout、PluginPanel。primary-page-descriptor 已有精确项目 canonical 映射，不新增描述解析器；navigation-model 已保护 projects，不改导航排序；GlobalNav、WorkbenchPageFrame、WorkbenchSectionPage、TrashDeleteDialog、command-palette、command-types、workbench-commands 默认保持旧 alias。仅若 recovery 需要拒绝 layout 命令，允许按 §9 补充小范围命令准入，先 RED 证明。
- 保留布局与数据：SideDock、BottomDock、side-dock-size、DocumentActionsContext、add-project、remove-project、state/types、workspace-reducer、workspace-persistence、preferences/workbench-preferences、NavigationSettings、plugin-catalog/catalog-model 均不迁移业务。literal 额外命中 edit-source、focused-document-tools、edit-command-bridge、useRelatedResourcePort、related-resource-reader、useOpenedDocumentOrder、ProjectPreviewContext、pane-resource-state、pane-subject、pane-presentation、unsaved-marks、navigation-preferences；所有继续以 projects alias 判定，不能改成 canonical 才使编辑/预览可用。Host 的 projects 文件路径与 AI adapter 生命周期不是页面路由，不动。
- 保留 packages/contracts/page-regions、plugin-runtime、ai-adapter-plugins、Host AI/客户端、ai-chat work-state/canDeactivate、profile/diagnostics/trash 业务实现。diagnostics shell knownPluginIds 由 registry composition 注入，不另建事件表；诊断事件的 projects 枚举不改。catalog-model 已有 workspace.primary-page 分类和唯一 pluginId 计数，不新增目录模型。
- 核查 catalog inventory：ai-chat-managed B01 使用 11 项精确清单，必须显式加入第 12 项，保持 deepEqual 与原 search/filter/Demo/DSH 断言；165 lifecycle fixture 已有 reserved owner spoof，headless 仍不得授予 core alias，补充 canonical route 不获业务授权。其他现有 158/162/166/190/215/AI/文档/图片测试按 selector 或 fixture scope 查找，不机械改所有数量。对未命中本模式的 catalog/count 形式，RED 前追加精确清单/计数检索（registry.list、runtime.list、pluginIds、counts、data-primary-page、data-plugin-category、manifest id、length/size）并复核命中，尤其历史 fixture 的固定计数；不能把此次 grep 当成穷尽证明。PR #17–28 为旧候选；不整合其代码。无等价工作台插件路径，无新增实现冲突。

## 8. 最终架构冻结（只做 06A）

1. 可信页描述沿用已存在 canonical `plugin:weavespace.project-workbench:projects`；新 manifest/client 与 05A/B 相同薄 render port，无 React 业务、权限、Host 或 region。真实 App 传 `renderProjectWorkbenchPage`（组件元素创建非执行）；CapabilityProvider 只转发。registry trusted composition 仅在存在 port 时登记真实 owner，headless/extraPlugin 不冒充；真实 owner 默认激活，禁止 false override 锁死，测试用 options.disabled 需明确不能关闭该可信受保护 owner。保护仅适用于真实 trusted composition，不能因同名 untrusted extra provider 获得特权。保留现有 duplicate register 拒绝、ACTIVE resolver、no-render discovery、installed metadata。新 owner 不纳入可停用偏好白名单。
2. `projects` alias 是永久可达的 Core 安全入口，不是伪造 ACTIVE page。canonical projects 只有唯一 exact trusted active contribution 才解析为业务 projects；无效/伪造/缺失回到 projects recovery 目的地，不渲染伪造贡献。继续共享 findActiveCorePage；isMigratedCoreAlias 保持普通可停用 trash/diagnostics 语义，protected projects 单独显式处理，未迁移 plugins 语义和 persistableNavKey 保持 V1。保护行保留，不提供隐藏/移动/排序；不把路由改成 canonical，现有编辑 guard 全部不需要重写。
3. ShellLayout 持有 .shell grid、global nav/command、ready/route/可见性及现有布局控制器；从现有 JSX 抽离 `ProjectWorkbenchPage` 和左侧 resize handle，使用单个轻量 layout context 传 host 已有几何/事件端口（不设第二份状态）。Shell 保留稳定 `.project-workspace` 作为唯一 retained host，hidden 语义原样，active trusted contribution 通过现有 safe render + 共用 Error Boundary 渲染，DOM key 只用 canonical 身份，不随 nav/revision/geometry 改变。工作台不走独立页标准 frame；其他页原行为不变。无二次 render、legacy 业务 fallback、重复 <main> 或新 grid wrapper；保持 .project-workspace display:contents、原 grid 项、ARIA、快捷键、布局 resize、pointer cleanup、DocumentTools blocked 和 Dock projectVisible。只移动原 JSX 与原 resize 逻辑，不重新计算。
4. 保护：registry.setEnabled(false) 在 preference/生命周期操作前以明确拒绝码返回，诊断记真实拒绝（复用 observeToggle）。模块 canDeactivate 返回 false，现有 runtime ownerAllowsDeactivation 同样拒绝 force（不修改 runtime）。PluginPanel 只对可信 protected owner 显示不可停用标识/disabled stop；失败状态仍可重试启用，不能伪造 active。建议 ShellPluginInfo 可选 readonly protectedPage（真实 registry 推导，不读 manifest 任意字段），UI 不另维护 ID 白名单。
5. Recovery：未 ready 显示加载态，不提前将合法待恢复 nav 写回；ready 后缺失/异常/渲染失败只显示 Core 最小非编辑恢复视图，保留导航与插件管理入口，可在明确用户点击时重试真实受保护 owner（缺失或伪造不自动注册；active render failure 重试仅重置故障边界，不宣称任意 crash 的局部状态无损）。无业务 renderer fallback、自动启用其他插件、隐式 edit/save、权限扩张。普通页面切换/registry revision 必须保留真实工作台实例；异常崩溃导致子树卸载是已声明边界，不承诺局部 React state 永不丢失。全局草稿/数据 owner 不改。Recovery 下项目业务操作与布局命令不可误认为页面已可用；不引入新的权限体系，按 RED 验证现有 command guard 必要最小扩展。
6. 06B 才实际投放 P04 side/bottom regions；不将左/中央/工具栏强行注册成 V1 region，现有 file.viewer/document.tools 保持独立。07 catalog 三级关系、08 状态恢复后置。

## 9. 变更边界与执行拆分

生产路径预算：基础 14，最多 18（下列 4 项条件性允许，必须 RED 证明再用，逐项记录）。A：plugins/project-workbench/{manifest.json,client.ts}、App.tsx、CapabilityContext.tsx、registry.ts、primary-pages.ts、PluginPanel.tsx（共 7）；B：ShellLayout.tsx、PrimaryPageContent.tsx（抽取共用 boundary/export）、layout/ProjectWorkbenchPage.tsx、layout/project-workbench-layout-context.tsx、layout/use-project-workbench-layout.ts、layout/ProjectSidebarResize.tsx、components/ProjectWorkbenchRecovery.tsx（再 7）。条件项：styles/shell.css（仅必要恢复样式）、command-types.ts、command-palette.tsx、workbench-commands.ts（仅 recovery command guard）。若需要改变任何其他生产路径或超 18，先修订契约，不偷加。新模块 50–200 行目标；薄 client/context 更短合理；>250 说明，约300 优先拆分，禁止给 registry/PluginPanel/CSS 填入业务。不修改 Host、Runtime、workspace reducer/persistence、provider 顺序、原业务子组件、page-region 契约、AI 业务或权限。无新增依赖/版本、DSH。

测试路径另计：tests/red/257-project-workbench.red.ts（以现有 252/255/256 fixture 模式编写，首次 RED 证据不可覆写；待 GREEN 后移入 suites），已有 252/253/190/165 仅必要适配，真实 browser helper + 166 接线，ai-chat-managed B01 严格清单同步，必要 catalog/commands 负对照。先对照现有 253/256 尚在 red 的文件，后续独立 promotion，不重复复制。复用现有 AI-UX、Release R1、Provider Settings、05B/166，确保 06A 候选分支触发两套 AI browser workflow，不等合并后才发现清单错误。先 RED：至少真实 owner/port、保护 normal/force、canonical missing/spoof、retained host 结构的正负对照；不可只用缺失 import 或 typecheck 失败冒充 RED。UI/Host 生命周期使用现有真实 harness 验证，不用 source grep 宣称浏览器行为通过。10 项矩阵 §5 全部保留，具体断言编号与文件冻结在 RED。

## 10. 状态与下一任务

`PRE_FROZEN / RED_PENDING`。main 仍 7a0a9633，PR #59 Draft，仅 docs+CI 审计。当前冻结是架构与预算，不是实现已完成。下一项 06A-RED：新独立候选从固定 main/已冻结契约出发，补齐消费者检索、编写 257 正负对照并保留首次双 OS RED 原始证据；不提前生产实现/合并/发布/启用 DSH。若 RED 发现需改变受保护策略或大范围路径，返回 PRE 修订。

## 11. 实现及独立 FINAL 审计（2026-12-16）

状态：`VERIFY_PASS / FINAL_INTEGRATION_RECHECK_PENDING`。§10 为历史 PRE 节点，不代表当前状态。PR #59 固定 b1b071ba6d00a8423db7a849c8f26294095da404；PR #60 已验证生产候选 87597292d034b22fb7f4378c6b9338bcf3a64201，main 仍 7a0a96331fb2ac199c39c550d01569a7e8f7c820。本次仅合并两条候选的研发历史、审计入口和文档，不修改生产代码、不合并 main。新整合 SHA 必须重新验证，不把旧 SHA 的 CI 冒充新 SHA 证据。

### 11.1 研发证据链

| 阶段 | 固定提交 / 证据 |
|---|---|
| PRE | e0c63e69 / 49742670117 双平台 111/111；479 综合命中、43 生产路径、138 projects literal、93 catalog、105 plugin paths；冻结 b1b071ba |
| RED | c4795f11 首次 5 PASS/5 FAIL 并保留 TS2353 测试缺陷；5f5bb6e0 修正测试写法，49745550967 双 OS 5 PASS/5 预期 FAIL，原基线 111/111；真实 Registry 153244202205 旧10 PASS/新增1 RED |
| A | f7e84e2a，49750455456 双 OS 8 PASS/2 RED，49750455519 11 Jobs PASS；受保护真实 Registry 零 render/write，拒绝普通和 force stop，伪造 route 回 projects |
| B | ee218f6f 双 OS 121/121，首次 Shell TS6133 两未使用 import；8b6738ff 最小修复。P0 7 个旧 source guard 失败，AI B04 session-token ERR_NO_BUFFER_SPACE，保留证据 |
| GREEN | ae9d2086 六个旧测试文件迁移七个 source guard，8 workflows 全绿；P0 3458 PASS/0 FAIL，AI B04 不改断言复验成功，网络根因未证明 |
| VERIFY | 03075468 257 原 blob 无损进入 P0，165 missing/fault/retry 通过，166 新增断言误将原 Dock 隐藏返回 null 视为卸载回归；87597292 仅修正 helper，保留 retained editor 节点 identity，Dock 原隐藏/恢复行为 |

### 11.2 最终固定候选验证

候选 87597292d034b22fb7f4378c6b9338bcf3a64201 共 9 workflows / 24 jobs SUCCESS：49756345537、49756345402、49756345503、49756354664、49756354761、49756354462、49756354468、49756354489、49756354499。原始日志：153280010087/153280010476 各 50+61+10 PASS，零 FAIL/Skip/TODO，typecheck/build PASS；153280010047 P0 3471 tests，3468 PASS/0 FAIL/2 Skip/1 TODO，确认加载 257；153280009075 264/264 Host + 22/22 Chrome，153280010282 同一真实业务通过；153280009966 165 12/12，Registry 与 missing/fault/retry PASS；153280009994、153280039900 AI B01/B04/B06/B13 PASS，两个 workflow 全部通过。

独立下载 ZIP：16978427559（60 entries，testzip=None）与 16978127977（27 entries，testzip=None），JSON head 与固定 SHA 一致、exit=0。实际检查 retainedWorkbench：sameRetainedNodes=true，dockViewsWithdrawnAndRestored=true，roundtrips=4，editDelta=0，saveDelta=0，diskUnchanged=true，protectedButton=true；layout=120px 260px 504px 380px，sideWidth=380、expanded=true、selected=窗格概览，bottomExpanded=false、height=30。回收文件前后 SHA256 均 A81BFBD8EA40795B628AC0E7A271680573366B68DD3F456434284F3030945202。查看 5 张 p06a PNG（工作台、目录及缺失/故障/恢复）；目录截图不单独证明受保护按钮，DOM 断言为证；恢复成功画面为注入 fixture contribution 而非真实业务编辑器，无权据此宣称任意生产 crash 局部状态无损。恢复按钮使用原生基础样式，非本次新增 UI 美化任务。

### 11.3 独立范围审计 / 使用边界

实际生产路径 17/18：§9 基础 14 全部使用，加 R09 证明必要的 command-types/command-palette/workbench-commands 三路径；无 CSS 变更。ShellLayout 216→46 行（含末尾换行计数），新 ProjectWorkbenchPage 64、layout hook 78、resize 61、context 14、recovery 33、client 12。Registry 仅接线，原 PluginRuntime/Host/Provider 顺序/业务组件/持久化协议不变。SideDock、BottomDock blobs 与 main 相同。新 helper 67 行，166 仅接线，不重复 runner。257 moved byte-identically from corrected RED blob 2f9f7f70ac14e2d513112fb2cfec0d380691f7eb；原始 RED 历史可查；253/256 的 P0 promotion 不在本轮。原有 2 Skip/1 TODO 保留，不说所有测试均执行。P06A-04/06 正常导航证据为真实 Host/CDP；P06A-09 故障注入为真实 Shell/Registry 浏览器夹具，无真实生产 crash 后内存恢复承诺；P06A-08 V1/跨 workspace/reload 来自既有回归与 257，非新增全排列。底部 Dock 验证为折叠状态；不宣称所有第三方插件任意局部状态均不卸载。历史浏览器网络错误/启动抖动保留，未证明根因。无新增权限、依赖、版本、发布、DSH 执行授权；测试中 DSH blocked UI 属隔离夹具。

用户入口维持原项目导航。目录增加「项目工作台」，真实可信 owner 默认激活、受保护不可停用；内部插件继续独立启停。页面异常保留 Core 导航/插件管理与明确重试；无备用业务 renderer；布局命令在恢复状态禁用。普通页面往返保持编辑器与草稿，Dock 仍按原可见性撤出视图、返回恢复。未启用工作台内部 region placement（06B），未做三级目录（07）或新状态协议（08）。

### 11.4 合并候选准备与下一步

#59、#60 共享 AI-UX workflow。为防止覆盖 PRE 证据入口，将 #59 固定提交作为 #60 的第二父提交，以 #60 已验证树为基底，只合并 docs/86 和两套 branch-scoped audit steps；共同 baseline 步骤只保留一份，PRE/RED 分支均可运行；保留 257 continuous test。冻结生产树逐文件不变。新整合候选全 CI 通过后，建议按授权一次 Merge Commit 合并已包含 #59 历史的 #60，并核验 #59 是否被 GitHub 标记为合并；若需分两步，则先合并 #59，再按固定 SHA 合并 #60，确保最终树一致并复验 main。未获得本轮明确 main 合并批准，不执行。主线验收通过后 06A CLOSED（8/12），再 06B 查重/PRE/契约冻结。06B 仅接既有 side/bottom region V1；左/中/工具栏不得伪装 V1 placement。发布和 DSH HOLD。
