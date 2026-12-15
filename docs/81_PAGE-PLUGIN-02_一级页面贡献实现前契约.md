# PAGE-PLUGIN-02-PRE · 一级页面贡献实现前契约

日期：2026-12-15。状态：PRE_FROZEN_CANDIDATE（仅文档，生产实现未开始）。父基线 `75a7fc6f7925b273bebd6b7fc22d337237559184`，固定 Git tree `c47abe6b208c98a0e2cdf96fcfc5bf82339d035f`。本文件的状态记录取代 docs/80、docs/42 中合并前的历史状态；不重写既有设计。

## 1. 主线门禁

#49/#45/#43 均已合并；#44/#46 已自动合入，#47/#48 已按祖先覆盖关闭。main 8/8 Workflow、21/21 Jobs SUCCESS。固定 SHA 原始重点日志：REL-01 run 49538770025 jobs 152522036953 (11/11)、152522037600 (3/3，真实 A/B/A、Store/会话/合成凭据、F07、REL13)；R1 run 49538770001 P0 job 152522037601 (3420 total/3417 pass/0 fail/2 inherited skip/1 TODO，CT-11 PASS)、166 job 152522037960 (M05b、MR3)、165 job 152522037676 (A01–09)、AI job 152522036919 (B03 真实命中、焦点、7 字符及同一 session)；MR3 run 49538770166 job 152522037236 (真实 MR3-01–06 两轮 PASS)。其余 run 49538770301、49538770449、49538770101、49538770171、49538770172 job 元数据均成功。本轮非全量日志复读/本地重跑；Artifact 未独立解包。历史 MR3 首次失败保留，非根因已消除声明。800×560 列表 17px 留给 07。发布 HOLD，DSH 不启用。

## 2. 实际复用与缺口

| 既有模块 | 决策 | 实际缺口 |
| --- | --- | --- |
| packages/contracts/types.ts:222 PrimaryPageCapability | EXTEND | 保持 V1 id/title/position/order/apiVersion/iconPath/render；提取只读描述形状，同一来源，必要新增可选布局/保留/区块引用字段，严格有界；未实现区块不能被当成授权 |
| packages/plugin-runtime/plugin-runtime.ts:242–282 | REUSE | preferPluginId 只是优先级，不是强制匹配；collector 必须二次检查精确 ACTIVE owner/声明/能力名；不改 runtime |
| apps/shell/src/capabilities/primary-pages.ts (37 行) | EXTEND | 已有描述校验、排序、回退、render 隔离；缺少显式重复 owner/key 拒绝、owner 格式对称校验、可信别名与已安装静态描述 |
| capabilities/registry.ts (317 行) | EXTEND | RegistryPlugin 既有 manifest/module/activate；同一可信组合根附只读描述，使用原 runtime/启停；不能新增 mutable registry |
| plugins/profile/client.tsx、manifest.json | EXTEND/REUSE | 仅将现有 id/title/icon/order 等提取同源静态数据；保留 render、profile store、原 key 和启停 |
| CapabilityContext.tsx、PrimaryPageContent.tsx、WorkbenchPageFrame.tsx | REUSE | 已有 lifecycle revision、dirty checker、PageBoundary、返回项目/内部滚动；本轮保持真实路径 |
| workbench-preferences.ts、workspace-persistence.ts | REUSE | 旧四 key 白名单与扩展插件偏好隔离；02 不添加持久化字段 |
| GlobalNav、ShellLayout、WorkbenchSectionPage、Dock | DEFER | 03/05/06 才逐步迁移真实业务；02 不改变可见导航/挂载语义 |
| 可选小型 page descriptor/compat helper | NEW 仅必要时 | 纯数据验证/解析，不新增 runtime、事件总线、存储、权限、页面引擎 |

## 3. 消费者清单（固定基线核读）

以下路径除 packages/ 外以 apps/shell/src/ 为根。GitHub 默认分支索引检索 navKey (96 命中含历史证据)、navKey projects、CoreNavKey (7)、PluginNavKey (3)、SET_NAV_KEY (16)、workbench-nav- (21)、primaryPages、resolvePrimaryNavKey、persistableNavKey、recordNavigation、data-primary-nav/page、navigate.projects、workspace.primary-page、workspace.page-region，再按固定 SHA 读取命中的生产模块。索引不是本地全树字节扫描；RED 前在实际 checkout 补执行 git grep（含 projects 字面量筛选）并把任何新增直接消费者追加本表，若发现契约冲突则 HOLD，不宣称已全仓逐行扫描。

| 消费群 | 路径及责任 | 02 保留 |
| --- | --- | --- |
| 类型/状态 | state/types.ts:28–30,160,227,377；workspace-reducer.ts:119,694–695,1332；commands/command-types.ts | CoreNavKey/PluginNavKey/NavKey 联合、SET_NAV_KEY、默认 projects、restore |
| 导航/宿主 | components/GlobalNav.tsx:7,39–70；layout/ShellLayout.tsx:42–48,78,209；WorkbenchSectionPage.tsx；WorkbenchPageFrame.tsx；PrimaryPageContent.tsx；capabilities/CapabilityContext.tsx | 固定 core 入口 + 已激活插件；原 DOM id、focus、项目隐藏但挂载、PageBoundary |
| 跳转 | commands/workbench-commands.ts:10–17；components/TrashDeleteDialog.tsx:139；components/side-dock/SideDock.tsx:125 | navigate.*、projectsOnly、回收跳转、插件管理入口 |
| 编辑权限/焦点 | state/edit-source.ts:46；document-tools/focused-document-tools.ts:11；edit-command-bridge.ts:43,47；state/pane-presentation.ts:17,20 | projects 业务身份、焦点/选中资源、旧 epoch 失效、不可绕过 edit guard |
| 预览/读取 | state/ProjectPreviewContext.tsx:13,21；capabilities/useRelatedResourcePort.ts:17；state/related-resource-reader.ts:21 | live/multi/project/session/view/权限核验及切页关闭 |
| 资源窗格 | packages/contracts/resource-view.ts；resource-views/resource-read-port.ts:13；pane-resource-state.ts:7,20；pane-subject.ts:11 | 只读权限、可见性及原资源身份 |
| 打开顺序 | components/useOpenedDocumentOrder.ts:59–60 | 离开 projects 取消拖拽 |
| V1 持久化 | state/workspace-persistence.ts:43,313,369,375；workspace-restore.ts:349,560；preferences/workbench-preferences.ts:33,94–96,122–128 | 四 core key 原值，插件重启 projects，禁止新增 V1 字段或污染旧偏好 |
| 诊断 | diagnostics/shell-diagnostics.ts:23–27；ShellLayout.tsx:45 | 现有脱敏白名单，profile key 不变，不把任意 owner 路由写日志 |
| 目录 | components/plugin-catalog/catalog-model.ts:20,86,113–114,138–139；PluginPanel.tsx:41,335,340 | 唯一 pluginId、既有视图/分类/启停，07 才调整位置投影 |

相关测试/夹具：tests/suites/{190-ai-ux-01-profile-navigation,23-plugin-catalog-categories,155-ui-f04-command-palette,32-s11c-persistence-contract,114-s11uif03b1-workspace-state,115-s11uif03b2-view-groups,130-dr01-unsaved-mark-runtime-integration,131-dr01-autosave-notice,52-s11ux02btreer1-fixes,95-s11ux02c03p2r2-trash-ui-logic,210-diagnostic-shell-preflight,218-diagnostic-export,225-native-editor-input,227-document-tool-presentation,235-related-resource-reader,240-resource-view-contract,244-pane-subject,245-resource-pane-workspace,246-resource-placement-presentation}.test.ts；tests/fixtures/resource-pane-fixture.ts；tools/browser/{ui-f06-02-review-fixture.tsx,r3a-boot-restore.mjs,task3e5-integration.mjs,task3e5-r1-browser.mjs}。浏览器 190、156–158、162–166、167 startup/mark、179、215、222、img03c、doc07、ai-{adapter-visual,turn,image-chat,provider,chat,chat-composer,conversation-layout,session-navigation}-managed（provider 文件名 ai-provider-managed-v2）；其现有真实选择器及数据门禁不可更改为测试替身。

## 4. 身份、可信描述、发现及兼容冻结

完整固定 Git tree 2524 entries、truncated=false；逐读 10 个插件 manifest：weavespace.ai-adapter-agnes、ai-chat、dock-status、dsh-ai、image-viewer、json-tools、markdown、plaintext、profile、workspace-summary（除第一项完整名称外均有 weavespace. 前缀）。只有 profile 提供 workspace.primary-page。检索四个拟用 ID 只命中 docs/80，现有清单无冲突。保留：projects → weavespace.project-workbench:projects；plugins → weavespace.plugin-manager:plugins；trash → weavespace.trash-page:trash；diagnostics → weavespace.diagnostics-page:diagnostics。四个是预留身份，02 不注册空壳/假 ACTIVE。Profile 保持 plugin:weavespace.profile:profile。

- 单一 source：将 V1 可序列化描述字段与 render 分离为类型/纯投影，Profile 的静态描述和实际 contribution 来自同一常量，组合根仅为可信随包提供者附描述；无静态描述的既有 V1 provider 仍按当前 ACTIVE 路径工作。静态描述仅目录用，不调用 render、不激活、不提供可执行入口；已安装与 ACTIVE 投影分离，实际贡献必须与静态描述一致，不一致拒绝。
- 规范化：owner 匹配 [a-z][a-z0-9.-]{2,100}，localId [a-z][a-z0-9-]{0,47}；title trim 后 1–32、position top/bottom、order 整数 -100..100、apiVersion=1、iconPath 沿用 ≤512 的受限 SVG path。V1 一 owner 一页；重复 owner/key 全组拒绝而非任意选一个，未知/不活跃/缺失/异常拒绝。保留既有确定排序 position/order/key。新增 metadata 的可选值严格白名单、区块引用无重复且有界；02 不建立区块引擎，区域语义在 04 PRE 冻结。
- canonical contributionKey 为 plugin:owner:localId；兼容 navKey 只在可信组合根的固定 owner/localId 对映生效，不从普通 capability 的任意 alias 字段推导。普通插件 localId=projects 仍只有自己的 namespaced key，不能占用 projects；测试 extraPlugins 伪造预留 owner 不得得到可信 alias。预留映射及解析先通过纯测试证明，实际业务 core 路由仍按原路径运行，05/06/07 才逐个接入真实可信 owner；不得出现双 render。保留现有四 core 语义；未知/停用插件回退 projects，焦点返回，重启不自动复活。
- Lifecycle：现有 Registry/PluginRuntime 为唯一 authority，目录、可见性不改变权限，保留 dirty checker 与 stop 拒绝，失败不隐式保存/清空/自动重启。02 不开放四个受保护/未迁移页面启停，不触碰 Host/Storage/DSH。

## 5. 最小实施预算与 RED 顺序

本分支 feat/page-plugin-02-primary-contributions；先 RED，保留原始失败，再最小修复。生产/测试路径预算 ≤8：contracts/types.ts、capabilities/primary-pages.ts、capabilities/registry.ts、plugins/profile/client.tsx、可选 capabilities/primary-page-descriptor.ts、tests/suites/190-ai-ux-01-profile-navigation.test.ts（旧断言不删）、可选专用 tests/suites/P02 新测试（实际编号先查重）、tests/browser/190-ai-ux-01-profile-navigation.test.mjs（必要时扩展）。文档/原 CI 触发另列。新增模块 50–200 行目标，>250 说明，约300 评估拆分；现有 PluginPanel 573、registry 317、persistence 784、reducer 1912 行不增业务分支。禁止提前迁移 GlobalNav、Dock、工作台/回收/诊断/管理业务，禁止新存储/权限/运行时/任意第三方加载。超预算先修订 PRE。

| ID | 正负对照及退出条件 |
| --- | --- |
| P02-01 | 旧 V1/Profile 无需新字段仍工作；原 key、资料与启停保持；旧 190 P01–08 全保留 |
| P02-02 | exact ACTIVE owner/声明/能力；缺失、不活跃、错 owner、非法 owner、静态与实际不一致全部拒绝，不借用其他实现 |
| P02-03 | 重复 owner/key、保留 alias 伪造、未知字段/非法新增 metadata 不通过；发现/目录阶段 render 调用计数为 0；已安装停用可列但无可执行投影 |
| P02-04 | position/order/key 确定排序；可信映射一对一、旧 core navKey 与原 DOM/command 保留；普通插件不能抢占，未迁移 core 不双注册 |
| P02-05 | 当前插件停用/失效回 projects，焦点及数据保留；busy/dirty 拒绝保持原路由与偏好，不自动保存/重启 |
| P02-06 | render 同步 throw 及 React 子树异常局部收敛，Core/其他页面继续 |
| P02-07 | V1 四 core 快照及原 bytes/读写边界、plugin 重启回 projects、扩展偏好隔离；拒绝未知/非法，不丢草稿 |
| P02-08 | 实际 Chrome 生产 Shell 导航及键鼠焦点、停用回退、工作台隐藏挂载与 dirty 内容/计数保留，原命令/编辑/资源权限负对照；非 DOM 模拟替代 |

CI 先 190/P02 及相关契约，后共享层 P0、真实 Chrome 190/156–158/162–166/M05b/CAT A01–09、Shell build；若触及 Host 增加 Windows/Host。使用已有 R1 workflow 的受限分支触发，禁止删除断言/扩大权限/盲重试/降低阈值。固定 SHA、event/run/job/首次 RED、Skip/TODO、Artifact 证据分开记录。合并前独立复审并另行批准。

## 6. 排期

00、01 已合入并完成 main CI；REL-01 前置已合入并完成 main CI。02 PRE 本文冻结候选 → 02-RED → 02-IMPLEMENT → 02-FINAL → 批准合并/main CI。后续 03 左导航、04 通用区块、05A 诊断、05B 回收、06A 项目工作台 wrapper、06B 区块接线、07 插件管理三级分类及小窗、08 状态生命周期、09 集成审计。V0.2 AI 协作后置。不发布、不修改版本、不启用 DSH。

## 7. GREEN 后补充独立验收（2026-12-15）

固定实现 083a7f050fa278ea1ebb5195f6068fe34739e48f：8/8 Workflow、23/23 Jobs；P02 14/14 ×2（首次 RED 七项全部通过），原专项 50/50 ×2，P0 3434 total/3431 pass/0 fail/2 inherited skip/1 TODO，生产 Chrome 190、M05b/M06、A01–09、AI B03/B10–13 原始证据通过。仍需实际 Registry installed 投影/extraPlugins 可信来源及 React 子树异常、真实 Host dirty 工作台切换 Profile 的直接证据。仅扩充既有 165 夹具及 165/166 浏览器用例，生产代码不变。原 ≤8 生产/测试路径预算调整为 ≤10（现有 5 生产 + 2 测试 + 3 现有测试/夹具；不新增生产模块、不新增业务、不增加独立浏览器框架），为明确完成 P02-03/06/08 验收，不弱化既有断言。165 仍为 test-only 真实组件/Registry 夹具，166 为真实生产 Shell + 隔离 Host，证据性质分别记录。最终复审须固定新 SHA。