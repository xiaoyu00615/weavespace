# PAGE-PLUGIN-05A-PRE · 诊断页面独立插件化

日期：2026-12-16。状态：FINAL_READY / MERGE_APPROVAL_PENDING。仅设计与验收计划，未修改生产代码。父阶段 #52/#53 已获用户明确批准并合并，main 固定 SHA `031e99d0cd788d6abbfeddb450614b0c91bccfc5`，tree `fe1e20de7224082ccd558a62d3f15f8b09e5eb57`。与 #53 通过 8 workflows / 23 jobs 的 head `718aad831e8a2477f09adf1e3d1b89f40485011b` 相比，仅增加 #52 文档。主线 push CI 已完成，8 workflows / 21 Jobs 全部成功（均 attempt 1）；P0 3449 total / 3446 pass / 0 fail / 2 skip / 1 TODO，P04-15、Managed Browser B01—13、M05b 与 P02/P03 零 edit/save 原始日志核验通过。

## 1. 目标及非目标

将诊断从 Core 硬编码业务分支迁移为可信随包、默认启用、可停用的一级页面插件 `weavespace.diagnostics-page`，canonical `plugin:weavespace.diagnostics-page:diagnostics`，兼容 nav alias `diagnostics`。页面贡献只拥有界面和查询订阅，不拥有 Host 诊断服务、记录器、历史存储或权限。保留原页面外观、四个 tab、实时最新置顶、筛选、历史分页、隐私说明、导出和连接检查。

不重写诊断中心、不搬迁数据、不新增服务、Runtime、路由、事件总线或 region renderer；本页四个 tab 是内部业务视图，不是 P04 side/bottom region。05B/06/07/08/09 和 V0.2 AI 协作后置。不得发布、变更版本号或启用 DSH。

## 2. 固定树消费者调查

固定 main tree 共 2541 entries，truncated=false。当前调查为关键源码及路径级查重，并非全仓所有历史分支逐行审计；RED 前补齐可复现 git grep 和直接消费者清单。

| 现有能力 | 证据与决策 |
| --- | --- |
| `WorkbenchSectionPage.tsx` (23 行) | 直接 import DiagnosticCenter，三分支 trash/plugins/diagnostics。REMOVE 诊断分支，保留未迁移两页。 |
| `ShellLayout.tsx` (214 行) | 42–48 resolvePrimaryNavKey、按 key 查页、失败回退；209 行 core 优先渲染。EXTEND 可信 alias 按真实贡献渲染，禁止退回旧诊断组件。 |
| `primary-page-descriptor.ts` (71 行) / `primary-pages.ts` | 已有 exact owner、可信 canonical alias、installed/active 双投影、render 安全入口。REUSE；当前无贡献时仍接受四个 core alias，05A 只收紧 diagnostics 的可达性。 |
| `navigation-model.ts` / `GlobalNav.tsx` | 当前 diagnostics 固定 core row，available=true；canonical alias 被跳过避免重复。保留单行兼容 key、glyph、hint、DOM id，availability 改为可信 ACTIVE 贡献，安装但停用仍可在设置识别；不添加第二份导航列表。 |
| `command-types.ts` / `workbench-commands.ts` / `command-palette.tsx` | 固定 navigate.diagnostics，当前只检查是否已在本页，执行读取 getState。补充同一 active-owner 可达性，执行时同步重验；禁用命令并给理由，维持稳定 commandId。 |
| `plugins/profile` | 已有 manifest/client factory/PrimaryPageDescriptor 模板。复用贡献方式，诊断页面不得借用 Profile owner。 |
| `registry.ts` (333 行) / `CapabilityContext.tsx` | 现有 trustedPages、PluginRuntime、生命周期 revision、dirty guard、启停回滚；仅 composition 接线。 |
| `workbench-preferences.ts` (251 行) | EXTENDED_PERSISTABLE_PLUGIN_IDS 当前仅 profile/json-tools；新增诊断精确 ID 进入既有扩展偏好，不改变老格式和 DSH 禁止启动。 |
| `PrimaryPageContent.tsx` / `WorkbenchPageFrame.tsx` (各19行) | 复用唯一页面 frame 与局部 Error Boundary；可信 alias 保留 data-page-kind、说明、标题、内部滚动和返回项目焦点。普通 payload 不得自报 core frame 类型。 |
| `DiagnosticCenter.tsx` (38 行) | 完整现有业务 UI；REUSE，保留概览/实时/历史/界面插件。 |
| `HostDiagnosticQuery.tsx` / diagnostic-session / diagnostic-live-lifecycle | REUSE。现有 effect dispose 清 timer、visibility listener、workspace subscription、abort/invalidate；05A 以真实浏览器证明卸载和重入无泄漏。 |
| `DiagnosticConnection.tsx` (44 行) | 现有 AbortController，卸载 abort；REUSE。 |
| `DiagnosticEventTable` / filters / export / LocalDiagnosticSnapshot | REUSE；不复制 UI 与查询/隐私逻辑。 |
| Host diagnostic reader、native history、observability recorder/store | NO CHANGE；页面停用不停止全局记录，不删日志、不切换来源、不改变读权限/保留期限。 |
| `plugin-catalog/catalog-model.ts` | 已识别 workspace.primary-page。复用现有目录，不重新分类；核验诊断仅一条记录。07 负责三级目录。 |

## 3. 迁移契约

### 3.1 可信页面身份、组合根与依赖方向

新增 `plugins/diagnostics-page/manifest.json`、薄 `client.ts`（render port 返回 unknown，不需要 JSX 或 React 依赖）。manifest 仅声明 workspace.primary-page，默认启用，无额外 permission/activation event。冻结 descriptor：id=diagnostics、title=诊断、position=top、order=3、apiVersion=1；原图标由可信 core alias 兼容投影保持。复用现有 manifest 验证和 registry trusted metadata；普通 extraPlugins 无权声明 core alias。已存在的 page-region contract 保持不变，诊断不声明空 region 仅为演示。

采用 composition injection：插件 client factory 接受受信的 render port，由 Shell composition root 提供原 DiagnosticCenter JSX；插件包不 import Shell 的 registry/WorkspaceContext/CapabilityContext，避免新增循环依赖。由已核验的生产组合根 App.tsx 注入原 DiagnosticCenter render port，CapabilityProvider 仅将其传给 registry；不能让 CapabilityContext 反向 import DiagnosticCenter（后者已依赖 useCapabilities），避免新增模块循环。headless registry 必须显式提供测试 renderer 才注册该页面，不以空 render 或假业务宣称可用。正式 Shell 必须装配真实 renderer，启动失败/未装配时诊断路由 fail-closed；如发现其他真实 composition root 必须一起核验，禁止因可选 port 默默遗漏生产页。此为 PRE 拟定方案，RED 前确认所有调用点及计数影响。

### 3.2 单一可达性与兼容路由

由 existing primary-pages 模块提供 exact active trusted alias 判定（真实 owner/canonical/navKey 一致）；导航、命令、Shell render 复用它，不建另一套状态。已迁移 diagnostics：有可信 ACTIVE 页时 alias 和 canonical 均解析为 diagnostics；缺失/停用/无效/伪造时返回 projects，禁止 canonical 绕过 trusted alias；其他未迁移三个 core alias 保持旧行为。启动未 ready 时不得错误地将待恢复的 diagnostics 永久写回 projects，ready 后才做失效回退。V1 快照仍支持原四个 key，无新存储 schema。

统一导航 projection 保留 diagnostics 稳定 key/DOM id，不能同时出现 core 和 plugin 两行；availability 跟真实 ACTIVE 状态，已安装停用项可在设置说明不可用，不能靠隐藏设置启用插件。隐藏导航只是展示偏好；ACTIVE 时命令仍可打开诊断。命令列表和执行均核验 capability；执行重新读取 registry 当前真实贡献与 getState，禁止陈旧 dialog 触发已经停用的页面。未安装/停用时保留命令 ID 但不可执行。

Shell 仅通用选择贡献页，不能保留诊断业务硬编码 fallback；迁移后从 WorkbenchSectionPage 删除诊断分支。frame 的 kind/description 由可信宿主兼容元数据映射，不放宽 PrimaryPageDescriptor 严格字段。导航到非项目页保持项目工作台挂载、文档/Quick File、脏草稿、布局及资源权限；停用当前诊断页回到 projects 并恢复合理焦点，不触发 edit/save。

### 3.3 生命周期、启停和数据

默认启用，通过现有插件目录、Runtime setEnabled、dirty checker、PreferenceStorage 和 revision。保存失败不得宣称成功；失败回滚偏好。停用只撤销本页面贡献和查询 UI，原全局 shell diagnostics、Host recorder 与 native history 继续工作；不得销毁其他插件或业务状态。停用/离开/切换工作区时，复用已有 effect cleanup 停止实时读、取消请求、移除 listener/timer；处理陈旧结果不更新卸载组件。重启或重新启用只注册一个 owner 和一个视图，未进入实时 tab 不自动读取；进入 live 后恢复既有自动监听，新记录置顶。历史记录数据不因页面停用/重启而丢失。原始敏感数据不进入日志或导出。页面 tab/选择状态恢复留给 08，不新增持久化。

## 4. RED/GREEN 验收矩阵

| ID | 退出判据 |
| --- | --- |
| P05A-01 | 生产 composition 注册唯一可信诊断 owner，默认 ACTIVE，manifest capability 与 descriptor 精确一致；发现阶段不渲染、不请求 Host。 |
| P05A-02 | alias/canonical 同一实际页；无效/缺失/停用/伪 owner fail-closed；三未迁移 core alias 与旧四 key V1 bytes 保持。 |
| P05A-03 | 导航一行，原 DOM id/图标/位置/隐藏与排序偏好保留；停用撤销可达性，启用不重置用户偏好。 |
| P05A-04 | 命令搜索正常，ACTIVE 但 rail hidden 可达；inactive/陈旧命令拒绝；原焦点、模态、键盘负对照。 |
| P05A-05 | 真实生产 Shell 由 PrimaryPageContent 渲染原诊断 UI，四 tab、响应式、内部滚动、返回项目和 Error Boundary；无旧业务 fallback。 |
| P05A-06 | 真实插件目录启停、偏好刷新恢复、失败回滚；仅一个 owner，Host 服务保持运行，其他 owner 状态不变。 |
| P05A-07 | live 查询实际网络请求开始；离开/停用/工作区切换停止增量请求、取消 in-flight、无残余 timer/listener/陈旧数据；重新启用不重复订阅。 |
| P05A-08 | 真实 Host 历史日志在停用期间仍写入，重新启用可读取；来源、筛选、分页、最新置顶、导出、隐私 canary 均保持。 |
| P05A-09 | 项目工作台 dirty/Quick File/布局/编辑器原状态保留，导航与启停零 edit/save；真实文件 hash 不变。 |
| P05A-10 | 无 Host、权限、项目数据、凭据、DSH、版本号改动；P02/P03/P04 兼容回归与原诊断测试完整执行。 |

现有 P02/P03 对未迁移 diagnostics 固定 core 的断言必须按实际阶段明确区分：原四 key 的持久化兼容仍不变；运行时 diagnostics 缺 owner 改为 fail-closed 是本项明确定义的变更。保留其余断言及负对照，不以删除测试替代迁移。先在 tests/red 建定向 RED，证明旧硬编码/无 owner/不可停用；GREEN 后纳入 P0。不得让故意失败污染 P0。

复用 `.github/workflows/ai-ux-01-profile-navigation.yml`、`.github/workflows/v01-ai-chat-release-r1.yml` 和 `.github/workflows/v015-diagnostic-core.yml`；不新增重复 workflow。已有 155、156、190、252、253、254、166、215、207–214、218 和 native history 回归优先复用。215 原有 C 系列断言保持，追加独立迁移/停用证据；首次 RED/GREEN 固定 SHA、run/job、TAP、截图及 Artifact，真实 CDP 输入、请求次数与文件 hash 为验收证据。首次 Demo 启动超时历史仍是 CI 稳定性观察项，禁止扩大超时来掩盖失败。

## 5. 实施预算与任务切片

- 05A-PRE：本稿、主线 CI 复核、消费者 git grep（包含 diagnostics 字面量、CoreNavKey、SET_NAV_KEY、trusted alias、command scope、preference、registry constructor、CSS kind、诊断服务/生命周期）；冻结后实施。
- 05A-RED：独立新 suite，复用已有 workflow 和真实浏览器测试，保留首次失败。
- 05A-IMPLEMENT-A：薄 manifest/client、组合根接线、精确 owner 与偏好；不迁移业务数据。
- 05A-IMPLEMENT-B：导航/路由/命令统一可达性、移除 Core 诊断分支、frame 兼容；不改其他 core 页面。
- 05A-VERIFY：真实 Host/Chrome 生命周期、原诊断功能及 P0；失败最小修复。
- 05A-FINAL：独立终审、文档及排期、合并建议；等待用户批准。

预计生产改动 ≤14 路径（2 新插件薄文件；App.tsx、registry、CapabilityContext、primary-pages、navigation-model、ShellLayout、WorkbenchSectionPage、PrimaryPageContent、workbench-preferences、command-types、workbench-commands、command-palette）；若需新增独立纯 helper 或真实其他 composition root，先更新预算并解释。目标新增模块 50–200 行；超过250行说明，约300行优先拆分；旧 registry/偏好等只做薄接线。测试/既有 CI 接线与文档单列。避免把业务写入 ShellLayout、registry 或 PluginPanel。05A 不移除/调整其他页面，不开发 05B。

当前：FINAL_READY / MERGE_APPROVAL_PENDING。主线验证完成；PRE、RED、IMPLEMENT-A/B、VERIFY、FINAL-R1/R2 均完成；等待明确合并批准。未批准后续 PR 合并。无发布、无 DSH。

## 6. 主线验收与消费者复核（2026-12-16）

主线固定 SHA `031e99d0cd788d6abbfeddb450614b0c91bccfc5`，R1 run `49695855278` / P0 job `153080787630`、Managed Browser `153080787553`、Managed Layout `153080787666` 均通过；其他七套 run：49695855353、49695855266、49695855334、49695855301、49695855399、49695855430、49695855376，合计 21 Jobs 全绿。此前 CI 启动超时仍作为稳定性观察，不宣称根因修复。

新增核验：App.tsx 为生产 Provider 组合根；DiagnosticCenter 使用 WorkspaceContext/CapabilityContext，故由 App 注入 render port，而非插件包或 CapabilityContext 直接反向导入业务。预算 13 调为 14 路径，仅新增 App 的薄装配变更。Workspace reducer 的 SET_NAV_KEY 仍仅更新 key；V1 persistence 保持四 core key（含 diagnostics）和既有 AUX_TABS，禁止把同名辅助诊断 tab 误作一级页面。navigation-preferences 已接受 diagnostics 兼容 key，NavigationSettings 已处理 unavailable rows，复用即可。diagnostic-center.css 对 data-page-kind=diagnostics 的作用域必须保留；shell-diagnostics.ts 的 coreDestinations 继续以 alias 记录。headless registry 全部调用点和目录计数必须由固定 checkout 查重验证，不能凭假定扩大生产变更。

已建立独立审计/RED 分支 `feat/page-plugin-05a-diagnostics-red`，审计固定 SHA `dcbea6df187a57b07a7b634240dcbb8a03a5b574`，相对 main 仅修改现有 AI-UX-01 workflow：加入分支触发、消费者清单和 Artifact 路径。无业务/测试源码变更。该分支双平台 CI 将生成 p05a-consumers.txt、p05a-production-consumers.txt、p05a-diagnostics-literals.txt，包含诊断字面量、路由、CSS、命令、registry/Provider 调用点、生命周期和偏好相关匹配。双平台实际证据已核验，冻结 PRE，再添加 tests/red 负对照。禁止另建重复 workflow。

## 7. 固定消费者审计收口与 RED 细化

审计 run `49702239739`，Ubuntu job `153102132391` / Artifact `16955259683`，Windows job `153102132797` / Artifact `16956455109`，均成功。两平台原始日志均记录固定 SHA dcbea6df187a57b07a7b634240dcbb8a03a5b574，219 条 consumers、26 个生产侧文件（含 README）、34 条 diagnostics 字面量；plugins/diagnostics-page 无路径。现有 focused contract 50/50，build/typecheck/Windows Chrome 通过。已读取实际命中路径与关键行，未独立解包 ZIP；不把 grep 视为所有语义路径已证明。

补齐实际消费者：GlobalNav 只消费投影，NavigationSettings 已支持 unavailable；TrashDeleteDialog 仅跳转 trash，SideDock 仅跳转 plugins，保留；state/types、workspace-reducer、workspace-persistence、navigation-preferences 继续使用既有 alias；诊断 CSS、DiagnosticCenter、HostDiagnosticQuery、diagnostic-live-lifecycle/session、shell-diagnostics 保持原业务。生产 composition 只有 App/CapabilityContext；两个直接 Provider 测试夹具 tools/browser/ui-f06-02-review-fixture.tsx、ui-f06-03a-lifecycle-fixture.tsx（后者还有 registry 调用）无诊断页面业务，保持缺 port 的 headless 行为。命令面板执行时读取 registry.primaryPages() 最新贡献，列表用 revision 刷新；CommandScope 增加可选 diagnosticsAvailable，默认 false（不可达），由实际可信贡献导出，不接受偏好或 payload 授权。已有命令 ID 保留。

为避免 TSX loader 或故意编译错误制造假 RED，薄插件 factory 使用纯 client.ts，render port 类型 () => unknown，export DIAGNOSTICS_PAGE_DESCRIPTOR / createDiagnosticsPageClientModule；初始 RED 使用现有 Runtime、route、navigation、command、preference 实现和实际文件检查。10 项 focused RED 子测试分布于 P05A-01/02/03/04/05/06/10，先验证缺失 manifest/factory、真实 Runtime 停用后 alias 与 reserved canonical fail-closed、重复贡献、导航 availability、隐藏导航独立、命令门禁、启停偏好、删除旧 Core fallback；对照 V1 core key 不变。P05A-07/08/09 及 P05A-01/05/06 的实际生产装配/Host/浏览器证据仍必须在 VERIFY 通过既有 215、166 等获得，focused 不替代这些门禁。此前 10 项为验收矩阵而非声称每个均已自动化完成。测试源码先放 tests/red，不污染 P0；禁止提前改 production。

结论：FINAL_READY / MERGE_APPROVAL_PENDING。实施仍从独立候选分支进行，未修改 main；PR #54 仍 Draft，未批准合并。

## 8. 首次 RED 与 IMPLEMENT-A（2026-12-16）

首次 RED 固定 SHA `0a051d7f62842975f4e1c2d8cf24a82e5b752f6c`，run `49703364428`，Ubuntu job `153105887247` / Artifact `16955193954`、Windows job `153105886584` / Artifact `16956282762`。均 10 total / 2 pass / 8 fail / 0 skip / 0 TODO，旧 focused 50/50。R01 缺 manifest；R02 停用后 alias 仍可访问；R03 非可信 reserved canonical 可访问；R04 重复 active alias 未拒绝；R05 inactive rail 仍 available；R07 命令未拒绝；R08 偏好 ID 不允许；R09 旧 core fallback 仍在。R06、R10 正对照通过。原始日志已核验，非编译/环境失败；保留第一次 RED。

IMPLEMENT-A 已在 PR #55 提交六个生产路径：manifest.json、纯 client.ts（12 行）、App.tsx（真实 view port）、CapabilityContext（传递 port）、registry（现有 trusted registration/default activation 与诊断可信 ID）、workbench-preferences（既有扩展白名单）。合计 +40/-4 行；无独立 runtime、无新增业务 UI/Host/存储 schema。headless fixture 无 port 不登记诊断页。页面仍由旧 core 分支渲染，本切片尚未完成可达性/生命周期迁移；禁止把中间候选当可交付版本。保留 10 个 RED 原断言，预计 R01/R08 转绿、其余六项待 B 修复；实际结果以固定 CI 为准。最新固定 SHA `d81649972fa3064c579f7cec9bc68eec1b05f4f8`，AI-UX run `49704185514` 待验证。下一步核验局部 GREEN 与现有 build/typecheck/浏览器，随后 IMPLEMENT-B 完成统一 alias/导航/命令/frame 接线；实际 registry 启停、真实 Host 和页面释放验证仍属 VERIFY。未修改 main，未合并 PR #54/#55，不发布，不启用 DSH。


## 9. IMPLEMENT-A 局部 GREEN 与 IMPLEMENT-B（2026-12-16）

A 固定 SHA `d81649972fa3064c579f7cec9bc68eec1b05f4f8` / run `49704185514`，Ubuntu job `153108629972` / Artifact `16956617764`，Windows job `153108629543` / Artifact `16956821637`：原始日志均 4 PASS / 6 expected FAIL / 0 SKIP/TODO，R01/R08 如期转绿，R06/R10 原对照保持，旧 focused 50/50。六项剩余 RED 属 B；未将 A 误作完整通过。

B 已接线 8 个生产路径：primary-pages 新增共享 exact active trusted alias helper（重复 canonical 拒绝，仅 diagnostics 迁移），navigation-model 用同一判定更新 availability，command-types/workbench-commands/command-palette 列表及执行准入，PrimaryPageContent 保留可信 diagnostics frame kind/description，ShellLayout 使用 active contribution，WorkbenchSectionPage 删除旧诊断 renderer。旧 projects/plugins/trash 路由与 V1 持久化键不变；诊断隐藏导航不等于停用。启动 ready 门禁原样保留。命令执行重新读当前 registry，非缓存列表授权。未修改 DiagnosticCenter/HostDiagnosticQuery/诊断服务或数据。A+B 合计 14 个生产路径，+68/-19 行，符合 PRE 预算；没有新增大文件或新 Runtime。

兼容测试调整仅限已明确变更的 diagnostics 运行时准入：190/252 缺 owner 预期改为 projects，持久化保持原四 key，252 增加 active alias 正对照；253 仍检查四行稳定身份/顺序，缺 owner 不可见、active 正对照、原排序用真实身份 fixture。未修改首次 10 项 RED 原断言。现有 AI-UX workflow 增加 P02/P03/P04 focused 回归（252/253/254），与 P05A 独立测试同跑。固定 B 候选 SHA `15fc35b56c5bef09b83bc77ff2f46d10365db612`，AI-UX run `49705401161` 等待结果；尚未核验完整 GREEN、实际浏览器或 Host 生命周期。下一步读取固定 B 日志，若全部通过，提升 255 至 tests/suites 并开展 05A-VERIFY（现有 R1/DIAG workflow、实际 registry/Chrome/Host）。失败最小修复，不降低断言。main 固定不变，PR #54/#55 Draft，禁止提前合并、发布、启用 DSH。


## 10. B 完整 focused GREEN 与 VERIFY（2026-12-16）

B 固定 SHA `15fc35b56c5bef09b83bc77ff2f46d10365db612`，AI-UX run `49705401161`。Ubuntu job `153112662913` / Artifact `16957530940`，Windows job `153112663145` / Artifact `16956739589`。实际双平台原始 TAP 均 P05A-R01—10 10/10、既有 focused 50/50、P02/P03/P04 38/38，零 fail/skip/todo，source integrity 及 build/typecheck workflow 成功；未独立解包全部 ZIP。B 达到契约 GREEN，不能替代真实 Host 生命周期。

VERIFY 固定 SHA `b14508f45537e787877fee42666dce42b30baeae`，相对 B 仅测试/既有 CI 接线，无新增生产变更。将原 127 行 255 suite 无内容修改提升至 tests/suites/255-diagnostics-page.test.ts（P0 自动发现），删除重复 RED 文件，原始历史保留。新增 63 行 tests/browser/diagnostics-page-lifecycle.mjs，复用 215 的真实 Host、Chrome CDP、native click、restart、query、snapshot、privacy 与 screenshot；215 记录 Network.requestWillBeSent 的 /api/ pathname（不采集 token/body），以实际开始的读取请求而非完成计数判定无继续读取。B01 验证 contributed frame、离开 live、真实停用、disabled 命令、偏好与停用期间 Host 新事件；B02 实际 Chrome 进程关闭重启、仍停用、启用、命令、唯一 frame、live/native history 新旧事件；B03 reentry 单一轮询节奏、离开后无新读取。另在 214 加一个 dispose 负对照，验证 in-flight AbortSignal、晚响应不发布、已销毁 session 不重启；属于确定性 transport fixture 而非声称捕获实际浏览器取消。166 在原 dirty fallback 文档证据块增加 23 行真实点击诊断、停用、启用、返回，检查同一 DOM root/dirty 编辑字节/组布局、零 edit/save 和真实 fixture file bytes；既有 runner hash 门禁保持。旧 215 C 系列及 166 断言不删减。实际工作区切换/隐含恢复与直接停用当前页面的覆盖边界仍需在 FINAL 核对，不能把 offpage 停用误作同页即时停用。

复用既有 AI-UX run `49706231382`、R1 `49706231342`、DIAG-CORE `49706231337`；全部正在触发/运行，不能提前宣称通过。下一步核验固定 SHA 完整工作流、P0、managed Chrome/Host native 证据和新 P05A-07/09，失败保留原始日志最小修复。main 未修改，PR #54/#55 Draft，无发布、DSH 或版本变更。


## 11. FINAL 首轮证据与最小修复（2026-12-16）

VERIFY 固定 `b14508f45537e787877fee42666dce42b30baeae` 共 8 workflows / 24 jobs，5 workflows / 21 jobs 成功，3 jobs 失败。P0 job 153115459382 原始 TAP 3460 total / 3457 pass / 0 fail / 2 inherited skip / 1 inherited TODO，255 10/10 及 P05A-07 dispose 通过。Managed Layout job 153115459483 P05A-09 真 Host dirty 文档、诊断导航/停用/启用、同一 workspace root、文件字节、零 edit/save PASS，browser166-native=0，Artifact 16957866994。DIAG Ubuntu success；Windows job 153115458994 原 91/91 契约及 native 7/7，C01–04/DIAG04A-BROWSER PASS，新增 B01 PASS（readsBeforeLeave=12、readsAfterLeave=12、fileEvents=4）。真实重启后 inactive 持久化/命令/启用/live 精确 4 条及最新置顶到达 B02 的 history 断言才失败，actual 0 expected 4；B03 未执行。保留 run 49706231337 Artifact 16957826098。R1 managed-browser job 153115458890 B01 精确插件清单新增 diagnostics-page，旧期望遗漏，exit1，B02–13 未执行；run 49706231342 Artifact 16957861755。DOC native job 153115468677 run 49706234614 Artifact 16956364202：Shell mounted 前置超时，probe interactive / hasLifecycle=false / toolbar=false / 0 panes / 无捕获 exception、console error、network failure 或 target crash；未进入业务断言，根因未确认。首次失败均保留，未解包 ZIP。

历史根因：server.ts 4484–4487 创建 history 后使用 30000ms 单次调度周期 flushScheduled，history store catalog 仅读已确认发布的 verified segments，不触发 flush；现有 live 记录仍在 queue。此前测试在几秒内要求 4 条已发布历史，违反既有契约。R1 只修改三个测试文件：ai-chat-managed 期望精确 10 个内置插件，恢复筛选数量使用 expectedPlugins.length（仍精确比对）；215 注入只读 native catalog 观察，限定 450 次/100ms，确认实际已发布当前 run 的全部 4 个文件事件后才执行原 UI 历史断言；lifecycle helper 保留原数量、旧 run、隐私断言并记录 publication proof。不强制 flush、不改 Host 刷新周期、不改变读取契约、不增加原 Shell 超时、不修改生产代码。DOC native 仍需新固定 SHA 独立复验，不能以重跑绿宣称启动根因已修复。直接停用当前页、真实 in-flight 网络取消、工作区切换、Quick File 同场景仍需检查覆盖边界，不将 unit fixture 与实际浏览器混称。

FINAL-R1 固定 `02b8d8c071521eaa398f48625e08e238c0ced28e`，DIAG run 49707355866 / AI-UX 49707355871 / R1 49707355917 / DOC native 49707364042，其他触发 workflow 同一 SHA；当前 9 workflows 已排队，需核验实际完整集合、全部 jobs 和原始证据。main 031e99d0 不变。未合并、未发布、未开启 DSH。最终门禁 HOLD，下一项 FINAL-R1 原始证据复核。


## 12. FINAL-R1 完整通过与最终覆盖补充（2026-12-16）

固定 SHA `02b8d8c071521eaa398f48625e08e238c0ced28e`：9 workflows / 25 jobs 全部 attempt 1 SUCCESS。run IDs 49707364000、49707364042、49707364012、49707363989、49707363987、49707364063、49707355871、49707355917、49707355866。P0 job 153119141924：3460 total / 3457 pass / 0 fail / 2 inherited SKIP / 1 inherited TODO。DIAG Windows job 153119141361 Artifact 16957892702：91/91 契约、7/7 native history、25/25 AI native、2/2 launcher、1/1 near-capacity；C01—04、UI01B、export、B01—03 PASS。B01 readsBeforeLeave=12、readsAfterLeave=12、fileEvents=4；真实 native publication count=4 segments=1 elapsedMs=1413（观察起点，不是生产刷新周期）；B02 实际 Chrome 重启及 live/native history 精确 4 条通过；B03 mounted=3 polled=4 stopped=4，离开后无新读取。Ubuntu DIAG job 153119140969 91/91。Managed Browser job 153119142291 Artifact 16958466315 B01—13 全绿 exit0。Managed Layout job 153119142558 Artifact 16958137061 M05b pointer hit/模态焦点、P03-07/P02-08/P05A-09 dirty/zero edit/save/file bytes PASS exit0。DOC native job 153119169715 Artifact 16957762008 真实编辑器/图片/Quick File hash 等通过；先前 mount timeout 根因仍未确认，不称已修复。AI-UX Windows 153119140697 原始 TAP 50/50、38/38、10/10，完整流程通过。原始日志已读，Artifact metadata 已核对，未独立解包 ZIP。

冻结矩阵最终覆盖审核：正常产品只有插件管理页的启停按钮，不存在诊断页内直接停用按钮，故真实 offpage disable + exact runtime direct stop/route fallback 属组合证据，不虚称同页用户点击停用。工作区身份变化由既有 HostDiagnosticQuery 同步订阅失效 + session invalidate/dispose 与现有真实 workspace 恢复回归覆盖；不是单独真实换工作区时诊断 tab 保持前台的证据。为收紧 04/06/07/09 最后边界，追加四个测试文件（+50/-4）且无生产变更：215 B04 用 CDP response-stage 暂留真实 Host 200 响应，真实导航触发浏览器 loadingFailed canceled/net::ERR_ABORTED（不注入响应、不主动 failRequest），B05 隐藏诊断 rail 后实际命令打开且恢复原偏好，166 Quick File 图像 src/尺寸与零 Host 请求保持，既有 165 fixture 的 registry probe 验证 exact owner 默认 ACTIVE、偏好写失败状态不变、直接 stop 导致所选 alias 回退及 reenable、DSH off；最后一项为真实 registry 的受控 fixture，不是完整 App 同页停用。原有测试保持。固定最终覆盖候选 `2eddd560e4972755af1df3f89b4e353198e94aa6`，R1 49709326464 / DIAG 49709326506 / AI-UX 49709326342 待验证。不得将 R1 全绿替代新 SHA 证据。下一项仅复核追加证据和同 SHA 工作流，若通过，按上述明确覆盖边界出具合并建议，不扩大 05A 功能。main 未修改，PR #54/#55 保持 Draft，无发布、DSH、版本号改动。


## 13. FINAL-R2 最终收口（2026-12-16）

结论：**FINAL_READY / MERGE_APPROVAL_PENDING**。实现候选固定 SHA `2eddd560e4972755af1df3f89b4e353198e94aa6`，main 固定 `031e99d0cd788d6abbfeddb450614b0c91bccfc5`。九套 CI、25 jobs 全部 attempt 1 SUCCESS：AI-IMAGE-01A 49709331781，DOC focused 49709331829，AI provider settings 49709331799，provider model contract 49709331822，DOC native 49709331807，AI-IMAGE-01B 49709331830，AI-UX 49709326342，DIAG 49709326506，R1 49709326464。R1 与 R2 两个连续固定候选全部首次通过。P0 job 153125686916：3460 total / 3457 pass / 0 fail / 2 inherited SKIP / 1 inherited TODO；AI-UX Ubuntu 153125685957、Windows 153125686408 均 50/50、38/38、10/10，零 fail/skip/todo，artifact 16959375617/16959038140。DIAG Windows job 153125686611 artifact 16959039148：91/91、native history 7/7、AI native 25/25、launcher 2/2、near-capacity 1/1；C01—04、UI01B、export、B01—05 PASS。B01 12→12 读取、4 file events；真实 native publication count=4 segments=1 observed elapsed=2000ms；B02 restart/live/history 4 条；B03 3→4→4；B05 实际隐藏 rail 后命令可达、恢复偏好、无额外读；B04 真实 Host 200 响应经 CDP response-stage 暂留后，真实导航取消，canceled=true、net::ERR_ABORTED、113ms（先于 8s 既有超时）、reads=5 且离开后不增长。Managed Layout 153125687684 artifact 16957579545：Quick File src/尺寸不变、无 Host 请求，M05b 真实命中、模态焦点、P02/P03、P05A-09 dirty/zero edit/save/磁盘字节全 PASS、exit0。Lifecycle 165 job 153125687530 artifact 16958658505：P02-registry-installed-projection-and-react-child-boundary PASS（固定源码 probe 包含 exact diagnostics registry 默认 ACTIVE、偏好拒绝、直接 stop 后 route fallback、reenable、DSH off 等逐项 check，外部 DOM result 必须 PASS），整体 10 cases exit0。Managed Browser 153125687682 artifact 16959606741 B01—13 PASS exit0；DOC native 153125705668 artifact 16959012719 编辑器、图片、Quick File integrity PASS。核验原始日志和 artifact metadata，未独立解包 ZIP。

最终 diff：27 路径，生产仅 14 路径 +68/-19，完全符合 PRE 预算；其余 3 既有 CI 文件、10 测试/夹具路径。R2 相对 R1 仅四测试路径 +50/-4。无 Host、诊断业务/持久化机制、权限、版本、DSH 改动；无重复实现。接受范围：P05A-01—10 以实际生产 Shell、真实 Host、受控 registry、transport 与原有回归的组合证据收口。正常产品只在插件页启停，无诊断页内同页停用按钮；直接 stop 的证据是 controlled actual registry + route fallback，非完整 App 同页操作。工作区身份变化为现有同步 scope invalidation、session 测试、真实恢复回归的组合覆盖，不宣称新测同屏切换场景。此前 DOC native mount timeout 根因仍未知，后两次固定 SHA 首次运行均成功，留作稳定性观察，不扩大本次范围。真实本机硬件/IME 与人工体验未覆盖。

合并建议：先 docs-only PR #54，再实现 PR #55（上述固定 head），两者保持独立，复核当前 main/HEAD/无冲突后，仅在用户明确批准时执行；合并后核验 main 的实际生产树及自动回归。未批准不合并、不发布。下一研发阶段 PAGE-PLUGIN-05B-PRE（回收区）：以合并基线做消费者查重，复用可信 page contribution/alias/installed-active/registry/command/host frame；原 TrashPanel、TrashContext、全局回收数量、项目删除/恢复/冲突/权限/Host store 必须保持独立于页面启停，重点审计 TrashDeleteDialog 的跳转与数据/操作权限边界。先 PRE 冻结，再 RED、IMPLEMENT、VERIFY、FINAL；不提前重构工作台，不开发目录三级分类直到 07。
