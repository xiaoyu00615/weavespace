# PAGE-PLUGIN-05B-PRE · 回收区独立页面插件化

日期：2026-12-16。状态：MERGE_57_DONE / MAIN_REGRESSION_REPAIR。
初稿调查基线 `031e99d0cd788d6abbfeddb450614b0c91bccfc5`；原待合并 #54 文档 `6f7028079f47877543a740d5d5975e59e742a808`、#55 实现 `2eddd560e4972755af1df3f89b4e353198e94aa6`（9 workflows / 25 jobs 全部首次通过；现均已合并，见 §7）。本草案仅基于已冻结 #55 的只读调查，文档分支从当前 main 创建，未引入候选生产提交。父 PR 已获批准并合并，当前进入合并后主线复验及消费者审计，冻结后才开始 RED。

## 1. 目标、边界

将现有回收区一级页面改成可信随包默认启用、可停用的 `weavespace.trash-page`，canonical `plugin:weavespace.trash-page:trash`，alias `trash`。复用 05A 的注册、启停、导航、命令、页面宿主、偏好；保留回收区现有 UI、项目选择、刷新、恢复、冲突反馈、计数及返回项目。

页面插件仅拥有显示及页面局部反馈。全局 TrashProvider、文件树二段确认、Host 文件回收及恢复服务、台账、授权与身份校验、操作单飞、后台核对、项目范围读取、全局 badge 均独立于页面生命周期。停用页面不等于停用回收机制，不删除数据、不自动永久删除、不授予新权限、不取消已经提交的文件操作、不自动重发。此为本轮建议的产品策略；用户尚未明确指定停用后删除行为，须在 PRE 冻结时确认其与既有数据安全目标一致。保留重新启用后核对与恢复路径。

不做 Host/store schema、业务重写、通用 Runtime 重写、其他页面迁移、目录分类、版本或发布变更；DSH 关闭。

## 2. 已有实现只读调查

固定候选 tree 2546 entries，truncated=false；路径与关键源码调查，不宣称全仓消费者 grep 已执行。

| 现有路径/模块 | 证据及处理 |
| --- | --- |
| App.tsx (51 行) | CapabilityProvider 已注入 DiagnosticCenter；TrashProvider 包裹 TreeCommandsProvider/ShellLayout/TrashDeleteDialog。保持 Provider 次序，注入原 TrashPanel render port，避免循环。 |
| TrashContext.tsx (585 行) | L110 创建 Provider；L231 controller；L397/428 台账核对及 storage 订阅；L437 badge；L445–458 项目加载；L480–565 删除/恢复/确认。全局保持，不能移入页面插件或按停用取消。 |
| trash.ts (1080 行) | L400 trashLoadKey、L417 badge、L594 controller、L899 恢复台账门禁及身份、占位、单飞。完整复用，不扩大旧大文件。 |
| TrashPanel.tsx (210 行) | 已有 scope key（mode/workspaceMode/workspaceKey/projectId）；真实 DTO、precheck、局部反馈最多 8 条、项目选择与手动刷新。完整复用。 |
| TrashDeleteDialog.tsx (151 行) | L137–139 结果弹窗直接 SET_NAV_KEY trash。必须用现有 registry active 判定同步重验导航，不将页面不可用误报为删除失败。 |
| trash-dialog.ts | 纯状态机，applied/unknown/error/stale/blocked 区分，unknown 不自动重发；保留原业务状态。 |
| TreeCommandsContext.tsx (1838 行) | L1657–1674 真实文件回收入口经 targetProblem/项目/path 校验及 openDelete。NO CHANGE。 |
| GlobalNav.tsx | useTrash().badge 当前全局取得。保留 badge 计算，停用时只撤销可见 rail；启用后反映真实计数，未知不显示 0。 |
| primary-page-descriptor.ts / primary-pages.ts | 已预留 exact trash identity；findActiveCorePage 已实现。将迁移 alias 集合扩充 trash，复用同一门禁，不复制诊断判定。 |
| navigation-model.ts | 现有 trash core row order=1，glyph/hint/DOM ID/偏好；availability 由同一 trusted active projection 决定，停用仍可配置。 |
| command-types / workbench-commands / command-palette | 诊断已有列表与执行门禁；navigate.trash 仍仅判断 currentPage。复用同一可达性逻辑，可采用共享迁移 alias 集合与 command scope，不创建第二命令系统。 |
| WorkbenchSectionPage.tsx (20 行) | trash/plugins 两个 core 分支，移除 TrashPanel 业务分支；保留插件管理入口。 |
| PrimaryPageContent.tsx (21 行) | 现有 Error Boundary 及可信诊断 frame kind/description；扩充可信 trash frame，保留 data-page-kind=trash、说明及内部滚动。 |
| ShellLayout / registry / CapabilityContext | 复用 05A exact owner、ready gate、revision、render port、回退焦点与唯一页面宿主。 |
| workbench-preferences.ts | 既有扩展偏好集合加入精确 trash-page id，不改旧字节、DSH 门禁。 |
| Host apps/server/src/trash.ts、trash-ledger.ts、trash-ledger-guard.ts | 数据与安全逻辑全部保留，禁止重复实现。 |

## 3. 关键差异：回收结果弹窗与数据安全

确认弹窗由全局 TrashProvider 管理，回收页面停用不得让弹窗消失或将 APPLIED 改为 UNKNOWN。active（包括 rail hidden）时保持原“查看回收区”按钮及跳转；inactive/missing 时结果保留，清楚提示“回收区页面未启用，可在插件管理重新启用后查看/恢复”，提供“前往插件管理”；不自动启用、不自动重发、不跳到不可达页面，不改变错误/阻断结果。UNKNOWN 保留“未确认、按操作编号核对、不会自动重发”的语义。按钮执行重新读取 registry，不能信任渲染时快照；陈旧点击安全引导而非丢失结果。具体文案与焦点规则在冻结前核对。页面启停不可作为 Host 授权判断，已有身份/台账/dirty 安全门禁照常执行。

恢复正在进行时离开或停用页面：全局编排继续结算、核对并刷新项目树/台账；页面局部反馈随卸载丢弃，不把旧结果显示到新项目/新挂载实例。重新启用读取真实全局状态，不自动重试恢复。保持现有跨项目 scope 与 late-response 防护，不把已提交的文件修改错误地当作可取消查询。

## 4. 拟实施预算

初稿预计 ≤15 个生产路径（正式冻结预算见 §8）：新 manifest/client 两文件；App/CapabilityContext/registry；primary-pages/navigation-model；command-types/workbench-commands/command-palette；ShellLayout/PrimaryPageContent/WorkbenchSectionPage；workbench-preferences；TrashDeleteDialog。若必须改纯对话框展示 helper 或共享迁移策略模块，先查重并记录必要性，更新预算；禁止大范围重构。新模块目标 50–200 行，超过 250 解释，约 300 优先拆分；已存在大文件不加业务逻辑。

descriptor 拟定 id=trash、title=回收区、position=top、order=1、apiVersion=1，无额外权限及激活事件。只注入原 renderer；headless 无 port 不注册。exact active owner 的 alias/canonical 唯一，缺失、伪造、重复、inactive 回退 projects；隐藏仅是展示偏好；未 ready 不覆盖 V1 恢复键。原四 alias V1 数据格式不变，诊断已迁移的规则不退化。

## 5. RED/GREEN 预定验收矩阵

| ID | 验收 |
| --- | --- |
| P05B-01 | 实际 manifest/registry、可信 descriptor、唯一默认 ACTIVE、发现不 render/不请求。 |
| P05B-02 | alias/canonical exact owner fail-closed；缺失、停用、伪造、重复；诊断已迁移与其他未迁移别名兼容。 |
| P05B-03 | 原 rail ID/glyph/order/badge/偏好；隐藏仍可命令访问；停用撤销可达性但全局 badge 数据仍更新。 |
| P05B-04 | navigate.trash 列表/执行实时门禁；结果弹窗 active/hidden/inactive/stale 分支，UNKNOWN 不重发，焦点合理。 |
| P05B-05 | 原回收 UI 经通用宿主渲染、scope 切换、响应式、Error Boundary、无旧 core fallback。 |
| P05B-06 | 真实目录启停、偏好写失败保护、重启持久化、无其他 owner/DSH 变化。 |
| P05B-07 | 停用页面后真实项目文件仍可二段确认回收；取消零请求、确认一次请求、实际字节保留且后台核对继续；重新启用可读取/恢复。 |
| P05B-08 | 恢复在途离开/停用不重发、不取消已提交操作；未确认台账、项目身份、权限、同名冲突、外部变更及 late result 保护。 |
| P05B-09 | dirty 文档/Quick File/窗格状态、零额外 edit/save，真实文件 hash；原 TR01—04 恢复和跨项目反馈回归。 |
| P05B-10 | 既有 87—99 回收业务安全回归、166 真 Host/Chrome、P02—05A、全量 P0；Host/storage/版本/权限不变。 |

先在独立 RED suite 固定 SHA 保留首次真实失败；不把预期失败污染 P0。GREEN 后原样晋升 P0。复用既有 AI-UX/R1 工作流，166 TR01—04 已具真实回收、取消、冲突恢复、项目切换及文件字节证据；追加必要场景而不复制浏览器启动器。实际 in-flight 测试须区别已提交文件操作与只读请求，不能套用诊断的 abort 策略。原测试的精确插件清单与旧运行时 alias 断言按新增 owner 更新，其余不放宽。

## 6. 排期和门禁

05A #54/#55 已合并并完成 main 复验 → 05B-PRE/RED/A/B 已完成并双平台 GREEN → 05B-VERIFY 已完成真实 Host/Chrome 验收 → 05B-FINAL 已完成 → **05B-MERGE（等待明确合并批准）** → 合并后基线复验。随后 06A 工作台、06B 内部区域、07 插件目录三级分类、08 状态恢复、09 集成验收。

本稿仅预研，不是已通过的 05B PRE。尚未运行完整消费者 grep、没有 RED 或生产变更。下一步复核真实合并基线、文档与测试入口；本草案不提前合并，不发布、不启用 DSH。


## 7. 父阶段合并后正式 PRE 审计（2026-12-16）

用户已明确批准 #54/#55 合并，实际 main `d44fe49580c6a06ef3f6bb29ba4c8b1cc16e8436`（tree 610192f15d31aafa00a0a777aa42ebcf6083c676），parents de889ed8651c82899f3cc28c37ca553204b04210 与 2eddd560e4972755af1df3f89b4e353198e94aa6。相对已验收候选仅新增 docs/84，生产树一致。main push CI 8 workflows，初次已完成 6 success，provider settings 49714735099 job 153143582069 在 B09 等待“当前 Host 已生效 1 个模型”超时（前 B01—08 PASS，10/10、36/36、6/6、9/9 契约通过）；Artifact 16961358397/16960659719 保留，失败 jobs rerun 已请求成功，不修改断言/超时，不宣称根因已解决。updater 49714735169 已通过，主线 7/8 通过，provider settings attempt 2 运行中。主线复验结果见 §8。

已从真实合并基线创建 `feat/page-plugin-05b-trash-red`，固定审计 SHA `7ff91b5d4f175007b3b6ac67714c5f2a410b60a7`，PR #57，AI-UX run 49715264493（运行中），仅修改既有 AI-UX workflow 以运行双平台 git grep（consumer/production/literals/直接 composition/dialog/业务 provider/已有插件路径）并保留证据。没有 RED 或生产改动，审计结果见 §8。此分支后续承载 RED，不另建重复 workflow。

补充实现契约拟定：在现有 primary-pages.ts 内以单一迁移 alias 判定（diagnostics/trash）驱动路由准入、导航 availability 和 Shell active contribution 选择，保留 findActiveCorePage exact identity/duplicate fail-closed。禁止将所有四 core alias 一次性切换。命令 scope 可沿用 diagnosticsAvailable 并加 trashAvailable，列表和执行复用同一 availability projection，避免两处分别构造不同规则。PrimaryPageContent 只依据可信贡献确定兼容 frame；保留旧诊断 description/kind。当前 255 R10 明确对尚未迁移 trash 无贡献仍可达，RED 转绿后仅更新此项运行时预期（四 V1 persistableNavKey 不变），190/252/253/155 与精确 10-owner 浏览器清单逐项调查后同步必要断言，避免删减旧诊断正负对照。

结果弹窗 L137 现有按钮直接 dispatch trash：拟通过 useCapabilities/usePrimaryPages 取得实时展示状态，点击再同步 registry.primaryPages() + ready + findActiveCorePage 判定。若渲染时 active 而执行时 inactive，保留结果弹窗，切换为明确的重新启用提示，不静默关闭；若已显示 inactive 引导按钮，点击只打开插件管理，不调用 setEnabled；正常 active 跳转保持旧 data-trash-open-panel 与关闭顺序。错误结果不提供跳转；UNKNOWN 保留原文，不因页面不可用重置台账。全局 TrashProvider 的 scope load effect、storage listener、controller、badge、二段确认、恢复 reserve/verify/release 均不动。已有 166 TR01—04（L554 后）真实文件字节、取消零请求、确认一次、同名冲突、恢复成功、切换项目清反馈；优先追加一段真实停用期间回收、结果引导、重启/启用、恢复的证据，不再复制 Host/Chrome 夹具。97 真实 Host shell e2e 包括跨项目隔离、UNKNOWN 单次核对、恢复预留及冲突字节保护，保留原测试。

**当时结论：PRE_AUDIT_RUNNING。** 文档 #56 仍单文件，父合并已完成；主线 B09 首次失败与消费者审计结果是冻结前剩余门禁。下一项读取审计双平台原始日志、复验 main 失败 job，确认消费者和必要测试变更，再正式冻结并实施独立 RED。无 main 修改、发布、DSH 或额外功能。


## 8. PRE 正式冻结 / RED 契约（2026-12-16）

合并基线 main d44fe49580c6a06ef3f6bb29ba4c8b1cc16e8436 保持。主线 8/8 workflows SUCCESS（provider settings attempt 2，其余 attempt 1）。provider retry job 153145470413 B01—13 PASS / ai-chat-browser-native=0，Artifact 16962190431/16961965824；首次 B09 失败仍留存，根因未定位，不声称修好。审计 #57 固定 7ff91b5d4f175007b3b6ac67714c5f2a410b60a7，run 49715264493，Windows 153145340702 / Artifact 16961426073、Ubuntu 153145341499 / Artifact 16960149283，双平台一致 277 consumer matches / 29 production-side paths（含 README）/ 115 quoted literals，旧 focused 50/50。生产 composition、route/dialog/Provider、CSS、reserved literal 清单原始日志已读；ZIP 未独立解包。plugins/trash-page 无既有文件。额外 literal consumers：Host server.ts、diagnostic-event/projection（业务事件类别）、tree-commands（文件命令）均不是页面路由，不修改；navigation preferences、state types/reducer/persistence、shell diagnostics 保留 alias 和原格式；SideDock 非回收页面入口，不修改。

冻结产品策略：页面停用不关闭回收机制，正常删除仍二段确认且不永久删除；停用后仍能通过受保护插件管理入口重新启用，不能自动启用/重发。用户已持续授权推进此阶段；上述策略是实现选择而非用户逐项确认，保留明确说明。结果弹窗只调整导航呈现，原状态机和文案保持。为独立测出 stale click 拒绝，不在 JSX 复制分支，允许将纯 UI 导航 decision 放在现有 123 行左右 state/trash-dialog.ts（不新增模块，不改 submit/apply）；预算从 15 增至 **16 个生产路径**，新增唯一理由是可测的弹窗导航决策。建议函数 trashResultNavigation(dialog,available) 返回 null 或 {key:'trash'|'plugins',label:string,hint?:string}；仅 phase=result 且 tone ok/warn；inactive 只提供明确启用指引；resolveTrashResultNavigation(dialog,displayedKey,available) 返回当前一致目的或 null，stale active→inactive 不关闭弹窗、不 dispatch，等待提示更新。inactive→active 亦不执行陈旧按钮；不调用文件业务。执行重读 registry，与 route predicate 一致，ready=false fail closed。UI 原 data-trash-open-panel 只用于 active，inactive 采用单独 data-trash-enable-panel。保留“好的”、Escape 和焦点。无新增权限、Host/storage/ledger 改动。

RED 预计 12 cases：R01 实际 manifest/factory；R02 runtime 停用后 alias/canonical fail closed；R03 不可信 canonical；R04 duplicate；R05 inactive rail；R06 active 隐藏/稳定 identity（正对照）；R07 command scope/执行陈旧拒绝；R08 精确偏好 owner/原字节/DSH；R09 core renderer 移除与 App 注入；R10 V1 四 key 及 05A/其他 core 兼容（正对照）；R11 纯结果导航 active/inactive/unknown/error/stale，真实 dialog 调用与同步 registry 源码连线；R12 全局 provider/load key/badge、业务确认路径保持（正对照）。预期 3 PASS / 9 substantive FAIL，按实际日志记录而非硬凑数量。R11 用 namespace 可选访问，在函数缺失时明确 RED，不造成整个 suite import 失败。R12 只证明已有全局业务独立基线，不冒充真实停用期间文件操作；后续 166 真实 Host 证据补齐。旧 255 R10、190、252、253、155 和精确插件清单只在 GREEN 随迁移更新必要预期。既有 suite 先保持原样，RED 独立运行，保留 P02—05A focused 回归。

正式 PRE_FROZEN。先提交独立 RED、核验两个平台首次失败；再按 A（manifest/client/root/registry/context/preference）、B（统一 admission、命令、frame、弹窗）实施。禁止提前改生产、合并 main、发布、启用 DSH。


## 9. RED 固定候选

独立 suite `tests/red/256-trash-page.red.ts`（139 行）提交 2b92f48b2c0f8e99793b2631e5a3f5a954107f16，既有 AI-UX workflow 接线后固定 SHA `d1056335b63436dd9181fc444148ef5eb0e48714`，run `49716850146`。相对 main 仅 2 路径（CI +36/-1，独立 RED +139），生产零修改。新增 prior-pages step 执行 252/253/254/255，原 50 项 focused 保留；RED 单独执行，不污染 P0。12 项断言已冻结，预计 3 PASS/9 FAIL，实际结果待双平台原始日志。下一项核验 exact checkout、首次失败原因、原回归与 Artifact 后执行 IMPLEMENT-A；如编译/夹具错误先纠正测试，不误作业务 RED。#56/#57 Draft，禁止提前合并/发布/DSH。

## 10. 首次 RED 实际验收 / IMPLEMENT-A 候选（2026-12-16）

固定 RED SHA `d1056335b63436dd9181fc444148ef5eb0e48714`，run [49716850146](https://github.com/xiaoyu00615/weavespace/actions/runs/49716850146)。Ubuntu job 153150562847 / Artifact 16962286149；Windows job 153150563871 / Artifact 16962136602。两平台 exact checkout、旧 focused 50/50、P02–05A 48/48、Root/Shell typecheck、Shell build 均通过；Windows 真 Chrome profile restart 通过。独立 256 suite 均为 12 cases / 3 PASS / 9 FAIL / 0 SKIP / 0 TODO，exit=1 符合预期。R06/R10/R12 正对照通过；R01 manifest 缺失，R02 inactive alias 仍可达，R03 不可信 canonical 可达，R04 重复 alias 未拒绝，R05 inactive rail 仍可见，R07 命令未门禁，R08 owner 偏好未允许，R09 旧 core renderer 存在，R11 结果导航 decision 缺失。真实断言失败，非编译或启动故障。原始双平台日志及 Artifact 元数据已读，ZIP 未独立解包；保留原测试与首次失败。

用户批准仅实施 A。固定候选 SHA `8b3ec5e053776caf0da5f02b12fcd7ea2fdf6b57`（#57），从 RED 直接前进 1 commit，6 个生产路径 +39/-4：
- 新增 plugins/trash-page/manifest.json（17 行）及 client.ts（12 行），owner=weavespace.trash-page，可信 descriptor id=trash、title=回收区、top/order=1、apiVersion=1；无新增权限/依赖/激活事件。
- App 注入原 TrashPanel render port，CapabilityContext 转发；Registry 复用 trusted descriptor、默认启用、headless 无 port 不注册、diagnostics 生命周期 owner 清单。
- 既有扩展偏好 allowlist 精确加入 trash-page；旧 V1 偏好、DSH 政策不变。

A 阶段不移除旧 core renderer，不修改 route/nav/command/frame/dialog；R01/R08 预计转绿，其余 7 项 RED 留给 B，实际结果待原始 CI；此为中间候选，不能交付。原 256 assertions 和 workflow 未改，全局 TrashProvider、Host、台账、文件树命令及业务 UI 未改。16 路径总预算余 10。先验证 A 双平台实际结果，再实施 B；如有额外回归先最小修复。禁止提前合并 main、发布、版本变更或启用 DSH。

A 专项 run [49719063022](https://github.com/xiaoyu00615/weavespace/actions/runs/49719063022)：Ubuntu job 153157898714 原始日志已核验，exact SHA、50/50、48/48、Root/Shell typecheck、Shell build 全部通过；R01/R08 转绿，5 PASS / 7 预期 FAIL / 0 SKIP / 0 TODO，剩余 R02/03/04/05/07/09/11。Windows job 153157899155 类型检查和构建通过，真实 Chrome 重启及后续专项仍在运行；待双平台最终证据，暂不启动 B。

### A 双平台验收完成
固定 `8b3ec5e053776caf0da5f02b12fcd7ea2fdf6b57` / run 49719063022：Windows job 153157899155 原始日志 exact checkout、50/50、48/48、Root/Shell typecheck、Shell build、真实 Chrome profile restart 通过；与 Ubuntu 一致 5 PASS / 7 预期 FAIL / 0 SKIP / 0 TODO，R01/R08 转绿。A 两平台 artifact：Ubuntu 16962892238，Windows 16962967119（元数据已核验，ZIP 未独立解包）。RED 退出 1 为预定中间态，不等同全绿。A 无额外生产路径或测试修改；未宣称 05B 生命周期、导航或真实文件回收已完成。IMPLEMENT_A_VERIFIED / IMPLEMENT_B_PENDING。下一项只实施 B：共享迁移 alias、导航/命令、唯一宿主、弹窗陈旧点击拒绝；原 16 路径预算余 10，先核对最新 HEAD。无 main 合并、发布、DSH。


## 11. IMPLEMENT-B 实施及双平台 GREEN（2026-12-16）

基于已验收 A 固定 SHA `8b3ec5e053776caf0da5f02b12fcd7ea2fdf6b57`，执行前复核 #56/#57 HEAD，确认 #57 未偏离 A，main 仍为 `d44fe49580c6a06ef3f6bb29ba4c8b1cc16e8436`。B 最终候选 SHA `dcc97ecd7f6ce251bb05c0f1b6419b6c13bbff2e`，从 A 快进 3 commits（中间失败测试运行保留），无 force push。

B 修改 9 个生产路径（+76/-25），不新增模块：
- `primary-pages.ts`：旧 Core alias 与 canonical identity 统一走 `coreAliasForKey`；trash/diagnostics 仅在 exact trusted active contribution 存在时允许 alias/canonical 路由。inactive、missing、untrusted reserved identity、duplicate 均回退 projects；`persistableNavKey` 对已知 canonical core identity 投影回兼容 V1 alias。
- `navigation-model.ts`：trash rail row availability 由同一 `findActiveCorePage` 可信 active 投影决定；inactive 时保留设置/偏好行但不显示为可用导航；hidden 只隐藏展示，不撤销 active route。
- `workbench-commands.ts` / `command-types.ts` / `command-palette.tsx`：增加 `trashAvailable` scope；命令列表与执行时分别读取当前 registry active pages，陈旧命令不能绕过停用。
- `ShellLayout.tsx` / `WorkbenchSectionPage.tsx`：TrashPanel 从旧 core section 移除，改由唯一既有 `PrimaryPageContent` + `WorkbenchPageFrame` 渲染；WorkbenchSectionPage 仅保留插件管理页面。
- `trash-dialog.ts` / `TrashDeleteDialog.tsx`：新增纯结果导航 decision/resolver；result ok/warn 时 active 跳回收区，inactive/ready=false 指向插件管理并明确重新启用提示；点击时同步复查 registry，展示与实时状态不一致的 stale click 返回 null，不关闭结果、不改删除结果、不自动启用/重发。error/base/null 无跳转。原 delete submit/apply 状态机不变。

生产变更没有修改 App 注入、CapabilityContext、Registry、Preferences（复用 A）、TrashProvider、TrashPanel、TreeCommandsContext、Host、trash controller/ledger/store、授权、文件字节操作、权限或 storage schema。A 6 + B 9 = **15/16 个冻结生产路径预算**，剩余 1 个只用于验收中必要的最小修复；无额外新模块。原始首次 RED 文件 `tests/red/256-trash-page.red.ts` 未修改，12 项原断言完整保留。为使已迁移后的语义与既有回归一致，更新 5 个旧回归测试文件中对“无 active trash contribution 仍可路由/显示可用”的过时预期（155/190/252/253/255）；没有删除或跳过既有测试。首次 RED 与 A 的证据仍保留。

B 中间 run `49720804537` 的 P05B R01–R12 已全部 PASS；prior suite 发现旧 P03-01 仍假定 trash 无页面插件时可用，和本次安全迁移契约冲突。只修正该旧测试的可用性预期（不改生产、不改 256 RED），随后固定最终 SHA 重新跑完整双平台。

最终 run [49720912146](https://github.com/xiaoyu00615/weavespace/actions/runs/49720912146) **SUCCESS**：
- Ubuntu job `153163976576` / Artifact `16963048716`：exact checkout、50/50 primary/profile、48/48 P02–05A prior contracts、P05B R01–R12 12/12、Root/Shell typecheck、Shell build、source integrity 全部 PASS。
- Windows job `153163977009` / Artifact `16964062045`：同样 50/50、48/48、12/12、typecheck/build/source integrity PASS；真实 production Shell Chrome profile restart PASS。
- 两平台均 0 failed / 0 skipped / 0 todo；Artifact 元数据已核验，ZIP 未独立解包。workflow conclusion success。

**B 阶段完成时状态：IMPLEMENT_B_VERIFIED / VERIFY_PENDING。** 该状态已由 §12 的真实 Host/Chrome 验收结果更新；B 的 12 个独立契约不替代真实业务验收。

PR #56/#57 均保持 Draft/Open；main 仍为 `d44fe49580c6a06ef3f6bb29ba4c8b1cc16e8436`，没有合并、发布、版本变更或启用 DSH。§12 已完成真实 VERIFY；最终复审与合并建议须另行执行，未经用户批准不得合并 main。


## 12. 05B-VERIFY 真实 Host + Chrome 验收（2026-12-16）

### 12.1 固定候选与隔离

- 生产候选保持 #57 固定 SHA `dcc97ecd7f6ce251bb05c0f1b6419b6c13bbff2e`。
- 独立验证分支 `feat/page-plugin-05b-verify` 最终 SHA `07a79fe06521d136c79dad1997c2ec3e4b12e52d`，PR #58（base 为 #57 分支）。
- #58 只改既有浏览器验收文件 `tests/browser/166-ui-f06-03b-layout-managed.test.mjs` 与专用 workflow `.github/workflows/page-plugin-05b-verify.yml`；**生产路径 0 修改**。workflow 以固定 B SHA 为祖先、fetch-depth=0、Windows/NTFS、Node 22.23.5、真实 Shell + Host + Chrome CDP；运行既有 Host suites 87—99，并在结束时验证生产 tree 不变、工作树干净及身份化 TEMP 清理。
- main 始终为 `d44fe49580c6a06ef3f6bb29ba4c8b1cc16e8436`，无合并、发布、版本变更或 DSH 启用。

### 12.2 最终专项运行

最终 run [49725983368](https://github.com/xiaoyu00615/weavespace/actions/runs/49725983368) **SUCCESS**，Windows job `153180491351`，Artifact `16965334186`（ZIP 已下载并检查，58 个文件，约 1.94 MB）。

- 既有 Trash Host / Provider / Guard / Crash / Concurrency / Reconcile / Hardening / Replay / UI / Orchestration / Shell E2E / Ledger cross-tab suites 87—99：**264 tests / 264 PASS / 0 FAIL / 0 SKIP / 0 TODO**。
- 真实 Shell + Host + Chrome 浏览器报告：固定 SHA `07a79fe06521d136c79dad1997c2ec3e4b12e52d`，**21 cases / 21 PASS / exit 0**（既有 19 项全部保留，新增 TR05、TR06）。
- Root typecheck、Shell typecheck、Shell build、browser harness `node --check`、production-tree guard、working-tree guard、owned TEMP identity cleanup 均 PASS。
- Artifact 包含 `browser166-layout.json`、Host TAP 原始日志、完整 Shell/Host/Chrome 日志，以及 TR05/TR06 四张关键截图：`browser166-trash-disabled-result-guidance.png`、`browser166-trash-disabled-reenabled-restored.png`、`browser166-trash-unknown-ledger-held.png`、`browser166-trash-unknown-ledger-reconciled.png`。

### 12.3 TR05：页面停用期间仍可真实回收

真实 UI 通过插件管理停用 `weavespace.trash-page`，导航 rail 不再提供回收区路由。随后在项目工作台通过既有文件树命令完成：

1. 打开删除确认后取消：`POST /api/trash/entry` 增量为 0，源文件原字节保持。
2. 再次确认：真实 Host 成功移动文件，`POST /api/trash/entry` 恰好 1 次；结果弹窗提示回收区页面未启用，按钮安全前往插件管理。
3. 重新启用插件后，回收区可读到该真实记录；切换 project-b 显示空列表，切回 project-a 记录仍在。
4. 恢复请求恰好 1 次，源文件重新出现且字节完全一致。

这证明页面插件生命周期与全局 TrashProvider、文件树删除确认、Host 回收业务相互独立；停用页面不会停用回收机制或丢失记录。

### 12.4 TR06：UNKNOWN 恢复、台账保留与只读收敛

真实 Host 完成恢复副作用后，在 Chrome CDP Response 阶段丢弃 `POST /api/trash/restore` 响应，并暂时阻断第一轮确认性 `GET /api/trash`：

1. 待核对台账持有唯一记录，workspaceKey 与 project-a 身份准确；Host 已将文件恢复到原路径，原字节正确。
2. `POST /api/trash/restore` 仅 1 次；只读 `GET /api/trash/op` 恰好 1 次；第一次确认列表因测试注入不可用。
3. UNKNOWN 期间不重复提交，不自动重发；待核对台账保持有效。
4. 解除测试拦截后手动刷新，成功列表核对使台账记录收敛为空；没有第二次 restore POST 或第二次 op query；列表记录显示终态，文件字节保持原样。

这证明 UNKNOWN 的保守保护、持久台账与后续只读核对/列表收敛在真实浏览器和真实 Host 路径上成立。

### 12.5 首轮失败与最小修复记录

保留所有首次失败运行，不覆盖、不删除：

- run `49725267699`：固定 B SHA 的祖先对象未由浅克隆 checkout 获取，ancestry guard 失败，业务测试尚未执行。最小修复：workflow checkout 改为 `fetch-depth: 0`。
- run `49725405577`：浏览器测试新增选择器条件缺少结束引号，Node 解析失败。最小修复：修正测试表达式，并增加独立 `node --check` 前置步骤。
- run `49725669122`：TR05/TR06 已 PASS，但后续既有 LP01/OD04 因新增场景结束时仍停留在 Trash 页面而失败。最小修复：TR06 完成后恢复到 Projects 页面并等待原项目树重新出现；未修改既有 LP01/OD04 断言。
- 最终 run `49725983368` 全部通过。上述失败均为验证 harness / 测试状态隔离问题，没有修改生产代码，也未放宽原有断言。

### 12.6 阶段结论与下一项

**当前状态：`VERIFY_VERIFIED / FINAL_PENDING`。** PAGE-PLUGIN-05B 的生产实现 A/B、双平台契约和真实 Windows Host/Chrome 业务验证全部具备证据。总生产路径仍为 15/16；VERIFY PR #58 不增加生产路径。下一项进入 **PAGE-PLUGIN-05B-FINAL 独立复审**：逐项核对 PRE/RED/A/B/VERIFY 固定 SHA、首轮失败保留、测试覆盖与负对照、权限/Host/台账不变、三条 PR 的依赖关系和 main CI 基线，形成最终合并建议。未经用户批准不合并 main、不发布、不启用 DSH。


## 13. PAGE-PLUGIN-05B-FINAL 独立复审（2026-12-16）

### 13.1 分支、基线与 PR 关系

最终独立复核确认：

| 对象 | 固定 HEAD | Base | Compare / 状态 |
| --- | --- | --- | --- |
| main | `d44fe49580c6a06ef3f6bb29ba4c8b1cc16e8436` | — | 未修改；基线 push 8/8 workflows SUCCESS |
| PR #56 PRE 文档 | `2aa4873645de52c51f6b07245d30770e4d0188df` | main @ d44fe495 | ahead 11 / behind 0；仅 1 个文档路径；mergeable |
| PR #57 生产实现 | `dcc97ecd7f6ce251bb05c0f1b6419b6c13bbff2e` | main @ d44fe495 | ahead 7 / behind 0；22 个文件；mergeable |
| PR #58 真实验证 | `8d58b478053257f2e651685201af5734ebe916a4` | #57 分支 @ dcc97ecd | ahead 7 / behind 0；仅 2 个测试/CI 文件；mergeable |

PR #56 原分支早于 #54/#55 合并后的 main，最终复审发现其 base 曾落后 49 commits。已用非 force 的 merge commit `2aa4873645de52c51f6b07245d30770e4d0188df` 将当前 main d44 合入文档分支；现在 behind=0、只有 PRE 文档一个 diff 路径，未将生产代码带入文档 PR。main 本身没有被修改。

PR #56/#57/#58 均保持 Draft/Open；三条 PR 的 review submission 与 inline review thread 均为 0。无未解决审查意见。

### 13.2 RED → A → B → VERIFY 证据链

- **首次 RED**：固定 SHA `d1056335b63436dd9181fc444148ef5eb0e48714`，run `49716850146`。Ubuntu/Windows 各自 12 tests / 3 PASS / 9 FAIL / 0 SKIP / 0 TODO；失败为预期业务 RED，不是编译/启动失败。保留首次日志与 Artifact。
- **IMPLEMENT-A**：固定 SHA `8b3ec5e053776caf0da5f02b12fcd7ea2fdf6b57`，run `49719063022`。Ubuntu/Windows 各自 12 tests / 5 PASS / 7 预期 FAIL / 0 SKIP / 0 TODO；Root/Shell typecheck、build、Windows Chrome restart 通过。
- **IMPLEMENT-B**：固定 SHA `dcc97ecd7f6ce251bb05c0f1b6419b6c13bbff2e`，run `49720912146` SUCCESS。Ubuntu/Windows 各自 P05B R01–R12 12/12、prior P02–05A 48/48、Primary/Profile 50/50；Root/Shell typecheck、build、source integrity 通过，Windows Chrome restart 通过。
- **真实 VERIFY**：最新验证分支 SHA `8d58b478053257f2e651685201af5734ebe916a4`，run `49726815384` SUCCESS，Windows job `153183235386`，Artifact `16966551127`。Host/Trash suites 87–99 为 264/264，真实 Shell+Host+Chrome 为 21/21；TR05、TR06、原有 LP01/OD04/DG01/SET04 均 PASS。Node 语法检查、Root/Shell typecheck、build、production-tree guard、working-tree guard、owned TEMP identity cleanup 均通过。
- 首次 RED 文件 `tests/red/256-trash-page.red.ts` 在首次 RED SHA 与 B 最终 SHA 的文件内容逐字节一致；原始 12 项断言未改写。

### 13.3 生产范围、复用与安全边界复审

main→B 的 22 个 diff 文件中，生产路径严格为 15 个：A 6 个 + B 9 个；其余为既有 RED/回归测试与工作流。B→VERIFY 的 diff 只有 `tests/browser/166-ui-f06-03b-layout-managed.test.mjs` 和 `.github/workflows/page-plugin-05b-verify.yml`，生产路径 0 个。总预算 15/16，未新增第 16 个生产路径。

逐项复核确认本轮未修改：全局 TrashProvider/TrashContext、TrashPanel 原业务、TreeCommandsContext 文件树二段确认、Host trash service、trash ledger/store/guard、文件授权/身份验证、存储 schema、文件操作实现或权限集合。回收区由唯一既有 PrimaryPageContent 页面宿主承载；导航、命令、路由复用 05A 的 trusted registry、identity 与 preferences，不另建第二套导航/命令/回收机制。

B 的核心准入均 fail-closed：inactive/missing/untrusted/duplicate 不得获得 trash route；命令列表与执行读取当前 registry；弹窗结果导航点击时重新核验，陈旧目标不关闭结果、不自动启用、不重发；停用页面不停止全局回收业务。真实 TR05/TR06 已验证页面停用、真实 Host 回收、恢复、UNKNOWN 与 ledger 收敛。

### 13.4 验证工作流对合并后的保留

PR #58 专项 workflow 已从仅 feature branch 调整为路径过滤的 `main` + 验证分支 push，并提供 `workflow_dispatch`。最新 SHA `8d58b478...` 对此工作流配置重新执行，run `49726815384` 全绿。这样 PR #58 合入 main 后，涉及回收区页面、Host、ledger、关键 Shell 入口或真实浏览器测试的后续变更仍可触发该真实验收。

**合并顺序约束：** PR #58 当前是 stacked PR，base 为 #57 分支；合并 #57 后需将 #58 base retarget 到 main。建议 #57 使用保留提交图的 merge commit，不使用 squash，以保留固定 B SHA `dcc97ecd...` 作为 main 的祖先，满足专项 workflow 的 exact-base ancestry guard。若决定 squash，则必须先调整该 guard 并重新跑完整真实验收，不能忽略失败。

### 13.5 最终结论

**PAGE-PLUGIN-05B-FINAL：复审通过，无发现阻断性问题。** 生产实现、测试证据、数据/权限边界、固定 SHA、首次 RED 保留、双平台 GREEN、真实 Host/Chrome 与 PR 依赖关系均可追溯。

最终状态：`FINAL_VERIFIED / MERGE_APPROVAL_PENDING`。PR #56 文档、PR #57 生产、PR #58 验证均仍 Draft/Open；没有任何 PR 合并，main 仍为 `d44fe49580c6a06ef3f6bb29ba4c8b1cc16e8436`。未经用户明确批准，不合并 main、不发布、不启用 DSH。下一步等待用户决定是否按 #56 → #57 → #58 顺序合并；每次合并后重新核验 main HEAD 与对应 CI。


## 14. 合并前持续回归工作流补充验收（2026-12-16）

合并前发现 §13.4 的工作流在 main 也永久比较固定 B SHA 的生产树，会错误阻断后续正常开发。#58 已最小修复：固定候选生产树相等检查只用于 feat/page-plugin-05b-verify；main 按实际 checkout SHA 验证完整业务与工作树无修改。保留固定 B ancestry、全部测试、身份化 TEMP、原始证据与文件安全边界。补充 Host、client、浏览器 runner 及依赖配置触发路径。未修改生产代码。

最新 #58 固定 SHA `4f3f8462e543828758efacc43d97299934ac7723`；run [49728613237](https://github.com/xiaoyu00615/weavespace/actions/runs/49728613237) SUCCESS，job `153189078058`，artifact `16967317255`（元数据已核验，本次 ZIP 尚未独立解包）。原始日志：264/264 Host 安全测试，0 FAIL/SKIP/TODO；真实 Shell+Host+Chrome 21/21，TR05/TR06 PASS；typecheck/build、固定候选生产树相等检查、工作树、TEMP 清理均通过。main 模式实际运行证据待合并后获取。#58 相对 B 仍只有 2 个测试/CI 文件；生产路径 0。

当前 main `d44fe49580c6a06ef3f6bb29ba4c8b1cc16e8436` 未变；#57 `dcc97ecd7f6ce251bb05c0f1b6419b6c13bbff2e` 未变。#56/#57/#58 均 Draft/Open、mergeable。保留 merge commit 方式，依次合并 #56、#57、将 #58 retarget main 后合并，逐步核验 main CI；未经明确批准不执行。06A 仅做候选源码只读预检，未冻结 PRE 或提前生产实现。


## 15. 合并后主线回归修复

#56 已合并 `1b1b2956b1248abc7147e81536e29061e81f681c`，8 workflows / 21 jobs PASS。#57 在三处冻结契约修正后固定 `8438da0cf6b967e9611e1413f14096961e002917`（可信 trash frame/description、互斥结果按钮标记、未迁移 canonical/V1 持久化及统一 migrated alias 判定；生产路径 16/16），#58 对应验收 `212b022203944bd5e8d15d94b18cb0d857f5def6`。双平台 50+49+12 PASS；真实 Host 264/264、Chrome 21/21 PASS。#57 merge commit `6c1aed2a0aaa63478c4d9ba6ee2dde8341ef1f04`，实际生产树与固定候选相同。

首次主线失败必须保留：run 49736483427 / job 153214689011 / artifact 16971150802；run 49736483323 / job 153214689370 / artifact 16970668148。两个原始日志均显示同一 B01 exact catalog assertion 多出合法 `weavespace.trash-page`。不是 timeout，不以 rerun 掩盖。修复现有共享 tests/browser/ai-chat-managed.test.mjs 的精确预期，保持严格 deepEqual、AI/DSH 默认关闭和 Demo 无请求断言。复用现有 Release R1 工作流，在 #58 分支提前执行；Provider Settings PR 触发覆盖 manifest/registry/App 变化，专项 workflow 增补 PrimaryPageContent 触发。无生产改动。旧失败证据保持不变。修复候选 CI 尚待复验；#58 未合并，不进入 06A 生产开发。后续在最终 main 核验全部工作流与专项实际运行。
