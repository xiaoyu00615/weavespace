# PAGE-PLUGIN-05B-PRE · 回收区独立页面插件化

日期：2026-12-16。状态：PRE_AUDIT_RUNNING / MAIN_CI_PENDING（未冻结、未开始生产实现）。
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

预计 ≤15 个生产路径：新 manifest/client 两文件；App/CapabilityContext/registry；primary-pages/navigation-model；command-types/workbench-commands/command-palette；ShellLayout/PrimaryPageContent/WorkbenchSectionPage；workbench-preferences；TrashDeleteDialog。若必须改纯对话框展示 helper 或共享迁移策略模块，先查重并记录必要性，更新预算；禁止大范围重构。新模块目标 50–200 行，超过 250 解释，约 300 优先拆分；已存在大文件不加业务逻辑。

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

05A #54/#55 待明确批准 → 依次合并并验收 main → 05B-PRE 正式消费者 grep 与契约冻结 → 05B-RED → 05B-IMPLEMENT-A（注册/身份/偏好）→ 05B-IMPLEMENT-B（导航/命令/宿主/弹窗）→ 05B-VERIFY → 05B-FINAL。随后 06A 工作台、06B 内部区域、07 插件目录三级分类、08 状态恢复、09 集成验收。

本稿仅预研，不是已通过的 05B PRE。尚未运行完整消费者 grep、没有 RED 或生产变更。下一步复核真实合并基线、文档与测试入口；本草案不提前合并，不发布、不启用 DSH。


## 7. 父阶段合并后正式 PRE 审计（2026-12-16）

用户已明确批准 #54/#55 合并，实际 main `d44fe49580c6a06ef3f6bb29ba4c8b1cc16e8436`（tree 610192f15d31aafa00a0a777aa42ebcf6083c676），parents de889ed8651c82899f3cc28c37ca553204b04210 与 2eddd560e4972755af1df3f89b4e353198e94aa6。相对已验收候选仅新增 docs/84，生产树一致。main push CI 8 workflows，初次已完成 6 success，provider settings 49714735099 job 153143582069 在 B09 等待“当前 Host 已生效 1 个模型”超时（前 B01—08 PASS，10/10、36/36、6/6、9/9 契约通过）；Artifact 16961358397/16960659719 保留，失败 jobs rerun 已请求成功，不修改断言/超时，不宣称根因已解决。updater 49714735169 已通过，主线 7/8 通过，provider settings attempt 2 运行中。待主线结果明确后冻结。

已从真实合并基线创建 `feat/page-plugin-05b-trash-red`，固定审计 SHA `7ff91b5d4f175007b3b6ac67714c5f2a410b60a7`，PR #57，AI-UX run 49715264493（运行中），仅修改既有 AI-UX workflow 以运行双平台 git grep（consumer/production/literals/直接 composition/dialog/业务 provider/已有插件路径）并保留证据。没有 RED 或生产改动，审计结果尚未取得。此分支后续承载 RED，不另建重复 workflow。

补充实现契约拟定：在现有 primary-pages.ts 内以单一迁移 alias 判定（diagnostics/trash）驱动路由准入、导航 availability 和 Shell active contribution 选择，保留 findActiveCorePage exact identity/duplicate fail-closed。禁止将所有四 core alias 一次性切换。命令 scope 可沿用 diagnosticsAvailable 并加 trashAvailable，列表和执行复用同一 availability projection，避免两处分别构造不同规则。PrimaryPageContent 只依据可信贡献确定兼容 frame；保留旧诊断 description/kind。当前 255 R10 明确对尚未迁移 trash 无贡献仍可达，RED 转绿后仅更新此项运行时预期（四 V1 persistableNavKey 不变），190/252/253/155 与精确 10-owner 浏览器清单逐项调查后同步必要断言，避免删减旧诊断正负对照。

结果弹窗 L137 现有按钮直接 dispatch trash：拟通过 useCapabilities/usePrimaryPages 取得实时展示状态，点击再同步 registry.primaryPages() + ready + findActiveCorePage 判定。若渲染时 active 而执行时 inactive，保留结果弹窗，切换为明确的重新启用提示，不静默关闭；若已显示 inactive 引导按钮，点击只打开插件管理，不调用 setEnabled；正常 active 跳转保持旧 data-trash-open-panel 与关闭顺序。错误结果不提供跳转；UNKNOWN 保留原文，不因页面不可用重置台账。全局 TrashProvider 的 scope load effect、storage listener、controller、badge、二段确认、恢复 reserve/verify/release 均不动。已有 166 TR01—04（L554 后）真实文件字节、取消零请求、确认一次、同名冲突、恢复成功、切换项目清反馈；优先追加一段真实停用期间回收、结果引导、重启/启用、恢复的证据，不再复制 Host/Chrome 夹具。97 真实 Host shell e2e 包括跨项目隔离、UNKNOWN 单次核对、恢复预留及冲突字节保护，保留原测试。

**当前结论：PRE_AUDIT_RUNNING。** 文档 #56 仍单文件，父合并已完成；主线 B09 首次失败与消费者审计结果是冻结前剩余门禁。下一项读取审计双平台原始日志、复验 main 失败 job，确认消费者和必要测试变更，再正式冻结并实施独立 RED。无 main 修改、发布、DSH 或额外功能。
