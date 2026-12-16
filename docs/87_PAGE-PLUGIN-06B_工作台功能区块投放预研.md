# PAGE-PLUGIN-06B · 工作台功能区块投放与兼容装配（PRE / VERIFY）

状态：VERIFY_PASSED / MERGE_PENDING（截至 2026-12-16 10:51Z；生产验收候选 `84a72b508fed59e954b53a390def7e277aaf91e2` 的双平台契约、P0、真实 Host 与 Chrome 验收通过；当前 PR 文档审计 HEAD 为 `b6190d928952f19e736510c4e336353e0a2a50bb`。PR #61 仍为 Draft/Open，尚未合入 main；等待明确合并批准）。固定 main `c6d2c8ac0b134a11058698cb1ed9c385e76af129`，tree `f7707b1d45e0d0338ac6103e516acc532adc3ec3`，recursive tree truncated=false。06A 已正式 CLOSED：PR #59/#60 merged，main 九 workflows/22 jobs 全绿。原始 153320678715 P0 3471 tests / 3468 PASS /0 FAIL/2 Skip/1 TODO；153320677938 exact SHA Host264/264 Chrome22/22；153320679202 Registry/恢复 PASS；153320679445 retained PASS；153320679143/153320678588 AI B01/B04/B06/B13 PASS。main runs 49768422912、49768422795、49768422728、49768422746、49768422778、49768422789、49768422759、49768422710、49768422830。06A 合并历史与原始证据见 docs/86 §11、PR #60。未发现并发 06B PR。

## 1. 任务范围

只做项目工作台已有 side-dock/bottom-dock 的真实区域投放。P04 已实现 strict parser、owner-bound region collector、纯 placement projector、容量与稳定排序、全量 bottom 收集；06A 已有唯一可信受保护工作台页面与 retained host。禁止新建第二套 registry、panel collector、布局控制器、设置中心、插件运行时或状态存储。07 才做三级目录；08 才处理进一步的页面状态恢复。项目树/Quick File/中央编辑器/文档工具栏继续使用已有专用组合与 file.viewer/document.tools，不能冒充 V1 region role。DSH 不启用、不扩展执行授权、不发布。

## 2. 固定源码查重与消费者调查

REUSE：packages/contracts/page-regions.ts（V1 仅两个 role，side32/bottom4）；capabilities/page-regions.ts（231行，collectPageRegions L137，projectPageRegionPlacements L174）；side-panels.ts（97行，native优先、legacy context adapter、placementError）、bottom-panels.ts（74行，legacy cap4 与 page-region 全量模式）；settings-pages.ts（44行，严格依实际侧栏列表顺序并保持 owner/id）；SideDock（131行）、BottomDock（189行）与现有边界组件；side-dock-controller（119行）、side-dock-persistence（124行）、workbench-preferences、use-side-dock-layout（9行）、现有 DocumentActionsContext（不增加业务，不修改）。P04-15 已修全局 bottom 提前截断，不能重新引入。

EXTEND：工作台 manifest/client 目前只提供 workspace.primary-page；增加 workspace.page-region 元数据（不增加权限/依赖）。Registry 目前分别暴露 pageRegions/pageRegionPlacements/sidePanels/bottomPanels，后两者仍是全局收集。CapabilityContext 现有 4 hooks 按 revision/ready 读取。ProjectWorkbenchPage 当前直接挂载 SideDock/BottomDock，两者自行读全局列表；在这个实际宿主显式接入同一工作台区域投影快照。保持普通 headless/browser165 旧宿主调用与 API 行为；禁止全局静默切换 collector。保留 06A retained identity、隐藏策略、恢复命令门控。

NEW：仅薄的 workbench-region-panels.ts（建议 80–160行），将同一 registry snapshot 的已验证 panel sources 与 P04 region/projector 连接，不复制渲染逻辑/排序校验。必要时一个共享纯数据常量模块（具体位置在 PRE-FINAL 冻结，避免插件相互 import）。不提前实现。

固定 tree 13 个 manifest（含独立 agnes adapter，Shell 12 项 catalog 清单不变）。现有提供者：
- workspace-summary client.tsx 11行：pane-summary / order0 / side；AI chat client.tsx 41行：ai-chat / order10 / side + settings、dirty canDeactivate 原样；dsh-ai client.tsx 9行：dsh-agent / order20 / side，仍 disabled/隔离；dock-status client.tsx 12行：workspace-status / order0 / bottom。拟只为已实际使用的 summary/AI/status 添加显式 placement；DSH 先保留缺省兼容且保持未启用，若需元数据一致可经审计冻结，严禁开启真实 DSH。无新增插件 ID，不把 capability 数增加误当作插件数量变化。

双 OS 审计继续复用 AI-UX-01，不新建 workflow。p06b-consumers、production-consumers、identity-consumers、catalog-consumers、manifests、plugin-paths 六份清单；在固定 SHA HEAD 上生成，待实际下载并比较。pattern 检索非形式化穷尽，必须阅读具体命中，特别是 legacy collectors、固定 provides/分类/数量、React key/ARIA、设置、持久化、fixture 与 CI 触发器。已有 257 R01 对 manifest.provides 精确等于 [primary-page]，06B 必须同步为精确两项并验证 region 元数据，不降低保护/身份断言。

## 3. 候选设计（冻结前需实证）

工作台 canonical key plugin:weavespace.project-workbench:projects；region id 建议 side-dock 与 bottom-dock，与 role 对齐；pageId projects、apiVersion1、tabs，capacity 32/4、order 0/10、allowedCapabilities 精确单项。只在 findActiveCorePage(...,'projects') 返回可信唯一 ACTIVE 页面、其 region declarations 合法时绑定；headless 伪造同名 owner 不得得到真实工作台装配。缺失/错误 region fail closed，不回退为可绕过区域限制的全局 Dock；工作台编辑功能保持可用，明确处理空区域几何（右侧仍可保留原 toggle 空态，不扩大能力，PRE-FINAL 核验）。

核心：统一容量裁决。显式 placements 缺省和空数组必须区分：
1. 缺省：只对可信项目工作台对应 role 合成一条**宿主兼容投放**，包括既有 context-panel adapter；不得修改插件原对象或扩展其他页面的兼容规则。
2. []：不投放，不作 legacy fallback。
3. 非空：只按实际声明目标投放；未知/跨 role/其他页面/容量超限/非法声明一律不进入工作台。placementError 不允许兼容补投。
4. 使用原 P04 projector 一次，对完整 side/bottom sources（bottom scope='page-region'）分配容量，显式和兼容候选共享该区域排序/上限，不先截断、不过量、不双挂载。不新增平行投影器。兼容合成仅用于已验证原 panel；legacy context adapter 标记明确，不允许 payload 自行提供 placement（现有 collector 已拒绝）。
5. 依据 accepted 四元组精确 join 原 owner/id/capability，返回 readonly rendered panels 与同源 placement/rejected metadata；同一 role+page 内 owner:id 唯一，重复/错 owner fail closed；不从其他 provider 再 resolve 或重新 render。Registry 应在同一读取调用中收集一次并输出共享快照，避免两个独立投影产生目录和实际 Dock 不一致。既有 pageRegionPlacements 的显式 P04 语义是否需要合并兼容投放以供 07 使用，在 PRE-FINAL 冻结；禁止两个互相冲突的权威。
6. 两种身份：owner:id 继续作为已持久化选择键、settings key、焦点键/ARIA 关联和现有 controller 输入；四元组作为 region placement identity/React instance key。每个 Dock 容器绑定一个固定 page+role；只在该固定范围使用原 panel.key 作为稳定兼容身份，或明确提供独立 instanceKey 给 React，不能把四元组直接写入 V1 选择键。用户现有 bytes、fallback preferredKey、工作区授权与保存门控原样。跨 region 的实例隔离需用完整 tuple，不能共享 React 实例；新区域无第二持久化。
7. 现有 Dock props 增加明确受控列表/region identity（不依赖隐式 undefined 反向回退）；同一 hook 每 revision 取一次工作台快照，ProjectWorkbenchPage 传入两个 Dock，旧非工作台 fixture 仍走 legacy useSidePanels/useBottomPanels。hooks 无条件调用，避免条件 hook。settings-pages 只使用真实 rendered side list，顺序跟 effective placement order，空设置槽保留。不提前改变 layout/controller、CSS、菜单、AI 数据、Host、权限。
8. DSH registry 默认禁用、Demo 无请求、执行资格不变。没有任何自动启用/授权/发布。只读投放元数据不等于执行权限。

## 4. 候选测试矩阵

P06B-01 真实 workbench owner 声明精确两 region（兼容保护契约）；P06B-02 trusted vs spoof/missing/invalid/duplicate、无 discovery render；P06B-03 缺省兼容、native/legacy 优先、显式空、invalid/foreign target 不回退；P06B-04 混合容量 side32/bottom4，完整候选先排序，order override/tie deterministic、无重复，跨页不占名额；P06B-05 exact owner/id/capability join，保留原 renderer 与设置绑定；P06B-06 旧 V1 selectedKey/width/height/expanded bytes，fallback 非显式不覆盖 preferred；P06B-07 真实生产 Shell 区域 DOM 与 tabs/实际唯一挂载/设置顺序，4页 dirty roundtrip、Quick File、原真实指针、零 edit/save；P06B-08 真实启停与焦点恢复、复用165/166/162/164，AI B01/B04/B06/B13、DSH off、Demo zero AI；P06B-09 空区域/错误隔离、边界重试，无越权 render；P06B-10 catalog 仍12项，精确 provides/类别消费者，07 投放数据可复用但不实现三级 UI。

测试先新 258 red；原 254/257 只在确有语义变化处精确更新，不删除负对照。首次 RED 保留，GREEN 后进入 tests/suites，真实 browser helper 复用现有入口，不扩大 166 大文件。复用现有 AI-UX/AI Release/Provider/05B Host 工作流，需覆盖两个 AI 浏览器及主线触发路径；不复制 runner。旧 253/256 promotion 独立记录，不在此轮偷改。

## 5. 生产边界候选预算

基础预计 11 路径：workbench manifest/client (2)，summary/AI/status client (3)，new workbench-region-panels (1)，registry/CapabilityContext (2)，ProjectWorkbenchPage/SideDock/BottomDock (3)。条件路径最多 4：共享数据常量、SidePanelContent、BottomPanelContent、DSH client（仅 metadata），具体 PRE-FINAL 根据消费者审计确定。若需修改其他路径（特别是 page-regions projector、controller、持久化、geometry、catalog 或 Host）先修订契约并说明 RED 证据，不自行扩张。新模块 50–200行目标，薄声明可更短，>250说明；禁止将业务堆入 registry 或 DocumentActionsContext。生产实现尚未开始。

## 6. 排期与门槛

06A CLOSED，8/12；06B PRE/consumer audit → PRE-FINAL freeze → RED → A region declaration/metadata → B shared projection and real Dock binding → GREEN → VERIFY 已完成。最终候选 `84a72b508fed59e954b53a390def7e277aaf91e2` 的双平台契约、P0、真实 Host/Chrome 与 AI 回归证据见 §8。PR #61 仍为 Draft/Open，尚未合入 main；等待用户明确批准后以 Merge Commit 合并并复验 main。07 三级目录、08 页面状态/生命周期恢复、09 整体独立终审仍待执行。当前状态 VERIFY_PASSED / MERGE_PENDING。不发布、不启用 DSH。

## 7. PRE-FINAL 实际双平台审计与冻结（2026-12-16）

固定 PRE 26c1ec3f0c8d201330a2aae1e8803a034fa9b33d，run 49770406278 jobs 153327424943/153327425479 SUCCESS。Artifact 16984941832（Ubuntu 8 entries）/16983739589（Windows 36 entries）已下载解包，ZIP CRC 检查无错误；六清单 CRLF 归一后逐行一致：consumer 367、production 31、identity 126、catalog 163、manifest 16、plugin paths 107。两平台各 50+71=121 PASS，零 FAIL/Skip/TODO；旧浏览器/构建/类型检查 workflow SUCCESS。计数是 pattern 命中，不是形式化穷举；精确 manifest.provides 257 R01 单项断言已直接读取，153/162 的 summary provides 单项不变，B01 12 ID 不变。实际生产 31 路径清单已审阅，包含 registry、context/side/bottom/settings/page-region collectors、PluginPanel/catalog、两个 Dock、resize/geometry/layout hook/controller/persistence/DocumentActionsContext、contracts 与四组 panel client/manifest。另读取 workbench manifest/client、257、254 P04-10/15、两 render boundary、preferences 键验证；identity consumer 的实际来源必须保留旧 owner:id。无并发 06B PR。

冻结决定（覆盖 §3/5 未决事项）：
- workbench client/manifest 明确 primary-page + page-region 两项；固定两个 region ID=role（side-dock order0 cap32；bottom-dock order10 cap4），apiVersion1 pageId projects tabs。新增纯常量模块 packages/contracts/project-workbench-regions.ts，仅共享 canonical pageKey/region IDs 与冻结 placement constants（不修改通用 contracts/index，直接 import，不让业务插件互相依赖）。仅 summary、AI chat、dock-status 三个 client 显式声明；DSH client 不改，依旧缺省兼容但默认停用/不授执行权。
- 新纯装配模块 apps/shell/src/capabilities/workbench-region-panels.ts，导出 projectWorkbenchRegionPanels(pages,regions,sidePanels,bottomPanels)。四参数为同次 registry 读取已验证 active source；返回 {side:{region:PageRegionContribution|null,panels:readonly (SidePanelContribution & {instanceKey:string})[]},bottom:{region:... ,panels:readonly (BottomPanelContribution & {instanceKey:string})[]},projection:PageRegionProjection}，全只读。仅可信唯一 findActiveCorePage(...,'projects') 对应 owner/pageId/key 的唯一已验证 region（精确 role/id）可绑定；非可信/重复/缺失目标不接受该 reserved canonical placement，不静默全局 fallback；独立非工作台页面显式投放保持 P04 语义。
- 不改 P04 parser/projector/collectors：对 validated source 的缺省 placements（含合法 legacy context adapter）在当前可信目标存在时仅合成一条兼容声明的副本，保留原对象、renderer 与 order；[]、非空、placementError 不合成。完整 side/bottom sources 一次调用原 projector；bottom 必须 page-region scope。兼容和显式共同排序/占容量。join exact accepted tuple（pageKey,regionId,pluginId,contributionLocalId，另校验 capability）回到唯一原 source；若原同角色 owner/id/key 重复则拒绝，不选择第一条。禁止第二套容量算法、排序器或额外 resolve/render。projection 必须与装配一致；非工作台 explicit projection 保留；旧 P04 纯 API 行为不变。Registry 新增 workbenchRegionPanels()；pageRegionPlacements() 委托该同一算法的 projection，避免两个不同权威；旧 sidePanels()/bottomPanels() API 保持 legacy。
- CapabilityContext 新 useWorkbenchRegionPanels() 按 ready/revision 取得一次完整快照，not ready 返回空 bindings。ProjectWorkbenchPage 无条件调用一次 hook，显式给两个 Dock 传 regionBinding（即使空）。SideDock/BottomDock 的 regionBinding optional 仅兼容旧非工作台宿主；存在时使用 binding.panels，绝不 fallback。现有 useSidePanels/useBottomPanels 可增 enabled=true 参数，regionBinding 存在时传 false，保持无条件 hooks、杜绝重复 legacy collection。右侧无面板保留既有空态/折叠及几何、底部无面板原样返回 null。Missing region 不新造区域 DOM identity，编辑不受影响。
- 原 panel.key=owner:id 不变，继续用于 selection/controller/ARIA/settings/persisted bytes；新 instanceKey 精确使用 accepted.key 四元组序列化，Dock 外层 tab/tabpanel React key 使用 instanceKey（旧宿主仍 panel.key），因父容器已隔离，内部既有 boundary key 可保留。data-page-region=region.id（仅有效绑定），data-placement-key=instanceKey 供真实浏览器核验；设置中心仍以最终 side list 顺序派生，不修改 settings-pages。顺序取 accepted order，面板显示 order 同步，renderer 引用不变。禁止 JSON 四元组进入旧 V1 storage，保留 selection fallback、焦点、pointer/keyboard、保存门控与隐藏返回 null 策略。
- 范围冻结 12 production paths：§5 基础11 + 共享常量。最多14（仅两 Content boundary 在 RED 证明必要时），不改 DSH。无 CSS/Host/Runtime/DocActions/geometry/storage/catalog 变更。若必须改 projector 或其他路径，返回 PRE 修订，不能顺手扩张。07 只消费数据，非本轮 UI；未声明位置的旧插件只兼容工作台，不推断其他页面。
- RED: 新 tests/red/258-workbench-region-panels.red.ts；先测真实 manifest/owner region 声明、纯装配输入真实 runtime collectors、原 P04 positive controls；缺失候选模块允许显式 assertion RED（不将 import/typecheck 错误计为通过），另外必须存在真实 semantic RED（实际 manifest/registry/DOM）。预期生产接线缺失、旧全局列表 bypass，保留初次日志。257 原 manifest 精确单项断言在 A 实现时同步为精确两项（其余不变），不得在 RED 阶段破坏旧基线。真实浏览器先扩已有 165 probe 或在 B/VERIFY 接实际 166 + B01；不重复 runner。启动候选两个 AI workflows 与独立 Host workflow 前审计 branch/path filters。新 258 GREEN 后原 blob 进入 P0。
- 仍保留 253/256 P0 promotion 独立债务，既有 2 Skip/1 TODO 与历史网络故障不隐藏。此轮仅冻结，无生产变更，不合并/发布/启用 DSH。

状态 VERIFY_PASSED / MERGE_PENDING。PRE-FINAL、首次 RED、A/B 实现、GREEN 修复及 VERIFY 证据均保留在同一 PR #61；本任务不另造重叠 PR。

## 8. GREEN / VERIFY 最终证据（2026-12-16）

### 8.1 固定提交链

- PRE-FINAL / 双平台消费者审计：`26c1ec3f0c8d201330a2aae1e8803a034fa9b33d`；Run `49770406278`，Ubuntu / Windows inventory Artifact 已下载解包，CRC 无错误，六份清单逐行一致（CRLF 归一）：consumer 367、production 31、identity 126、catalog 163、manifest 16、plugin paths 107；两平台各 121/121 PASS。
- 冻结契约：`38ac953785737f24b52f14ec2fbf99ba37fbf619`。
- 首次 RED：`aea90b03f757f01227f4009504bffa104bcd22db`；Run `49771790791`，两平台 2 个正向控制 PASS、8 个预期失败、0 Skip/TODO。R01 真实 manifest 与 R10 实际 Host 接线形成语义 RED；R03–R08 明确验证缺少装配模块，不把 import/typecheck 错误伪装成 RED。
- A 区域声明：`47697650969129c2eff2a9a93607e83e81a6c0db`；B 共享装配与 Dock 接线：`361ff0ccf7b168aca66caa9a0ebb3cf620ec7b5b`。
- 首轮 GREEN 暴露 TS2345 类型问题，未宣称全绿；最小修复：`8c501d147ba0754c1a6c3acfaa884b8a355748c5`。
- 最终生产 VERIFY 候选：`84a72b508fed59e954b53a390def7e277aaf91e2`；随后仅追加文档验收记录提交，当前 PR HEAD 为 `b6190d928952f19e736510c4e336353e0a2a50bb`。258 测试字节不变进入 P0；165/166 复用既有真实浏览器入口，没有新增 runner。

### 8.2 最终测试与真实浏览器结果

| 证据 | 结果 |
| --- | --- |
| P06B 新契约测试 258 | Ubuntu 10/10；Windows 10/10 |
| 双平台既有页面/区域基线 | Ubuntu 71/71；Windows 71/71 |
| P0 全量回归（Run `49776482011`） | 3481 total / 3478 PASS / 0 FAIL / 2 SKIP / 1 TODO |
| 真实 Chrome 生命周期 165 | 13/13 PASS |
| 真实 Shell + Host + Chrome 布局 166 | 23/23 PASS；报告 head 与最终候选 SHA 完全一致 |
| Windows / NTFS / Host 专项（Run `49776482014`） | Job SUCCESS；实际 Chrome 166 报告 23/23 |
| AI-UX-01 双平台（Run `49776481979`） | Windows + Ubuntu 2/2 Jobs SUCCESS |
| AI Chat Release R1（Run `49776482011`） | 11/11 Jobs SUCCESS，含 P0、Shell build、两个既有 AI/工作台浏览器链 |
| 同 SHA PR 触发回归 | 6/6 Workflows SUCCESS |

P0 原有 2 SKIP / 1 TODO 保留，没有通过删除或弱化断言制造全绿。独立历史债务 253/256 promotion 不在本轮顺手改动。

### 8.3 真实浏览器关键事实

- 165 真实 Registry 投影得到 side=`side-dock`、bottom=`bottom-dock`；工作台只得到 summary 与 dock-status 的实际面板；headless 与 spoof 组合的区域投影均为 0。
- 165 正向旧宿主仍可使用 legacy hooks；显式传入空 region binding 后，Side/Bottom Dock 均不再回退到全局列表；恢复旧宿主后行为恢复。
- 166 实际工作台右侧投放为 summary、AI Chat，设置中心顺序与真实投放顺序一致；设置 key 继续使用旧 `owner:id`。
- 166 底部状态面板的 tab 与 panel 使用同一四元组 placement identity；实际持久化仍是 V1 `selectedKey=weavespace.dock-status:workspace-status`，没有把四元组写入旧存储。
- 保留工作台经历 4 次真实页面往返；DOM 节点、布局、dirty 内容和 Dock 状态恢复；edit/save 请求增量均为 0，磁盘字节未变化。
- M05b dirty-stop、原插件启停、回收区恢复及 AI 浏览器既有回归继续通过。

### 8.4 变更范围与安全边界

- PR #61 共 22 个文件：12 个生产路径、3 个既有 workflow、6 个测试/fixture 路径、1 份研发文档。
- 新增装配模块 82 行；复用 P04 parser/projector、现有 Registry/Runtime、Dock 控制器、布局偏好和 SettingsCenter。
- 不修改 Host、PluginRuntime、权限、存储格式、Dock geometry/CSS、DocumentActionsContext 或 Plugin Catalog UI；没有新增运行时、全局事件总线或第二份状态权威。
- DSH client 未修改；未启用 DSH、未扩大执行权限；没有发布操作。
- PR #61 当前仍 Draft/Open，HEAD `b6190d928952f19e736510c4e336353e0a2a50bb`，base main 固定为 `c6d2c8ac0b134a11058698cb1ed9c385e76af129`。本节是候选验收结论，不等于已合并或已发布。

### 8.5 结论与下一步

06B 的候选实现与自动化验收通过，建议批准 PR #61 以 Merge Commit 合并，保留全部 8 个提交历史（7 个研发提交 + 1 个文档验收记录）；合并后重新核验 main SHA、全部相关 CI 和原始证据。合并完成后再正式开始 PAGE-PLUGIN-07-PRE（三级插件目录消费者审计与查重），不提前重做 Plugin Catalog UI。
