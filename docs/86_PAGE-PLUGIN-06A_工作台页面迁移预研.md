# PAGE-PLUGIN-06A-PRE · 项目工作台独立页面贡献

日期：2026-12-16。状态：PRE_AUDIT_PENDING（未冻结、未进入 RED/生产实现）。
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
