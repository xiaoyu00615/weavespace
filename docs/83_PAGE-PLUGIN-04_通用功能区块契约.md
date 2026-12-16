# PAGE-PLUGIN-04-PRE · 通用页面功能区块与区域契约

日期：2026-12-16。状态：PRE_FROZEN（仅契约与排期；未实现生产代码、未接入 UI）。

本 PRE 依赖 PAGE-PLUGIN-03。PR #51 已于 2026-12-16 合并至 `main`，合并提交为 `a9b65ea0da7004b2af9dd8ed7e4bf9ac62617f68`；其审查实现 SHA 为 `392a999bb1a51b292a7815020dcef164975ea91f`，最终文档头为 `7c337428d5012efe91446f6d641e22d919f294e0`。本 PRE 的原始审计 tree 与 PR #51 合并提交 tree 一致；当前 PR #52 已从 stacked PR 调整为以 `main` 为目标，固定基线为上述合并提交。未经批准不合并本 PRE，不修改 `main`、不发布、不启用 DSH。

## 1. 查重结论与证据边界

固定 Git tree：`7c337428d5012efe91446f6d641e22d919f294e0`，2529 entries，`truncated=false`。按 `workspace.page-region`、`page-region`、`PageRegionDescriptor`、`regionLocalId`、`regionId`、`data-page-region` 检索：
- `workspace.page-region` 仅命中 docs/80、docs/81 的规划文本；`data-page-region` 无命中；生产源码不存在 page-region capability、collector、region registry 或统一 placement projector。
- `page-region` 命中 docs/80、docs/81 与既有 workflow 中的消费者查重命令，不是生产实现。
- PR #17 的 `DocumentToolbar.documentSwitcher: ReactNode` 是单一工具栏组合点；不是页面/插件通用区域注册。
- 历史 PR #25/#26/#28 的 “empty slots” 是 Settings Center 中每个 Side Dock 面板对应的设置页空态；仍由 `workspace.settings-page` + 精确 `panelId` 绑定，不是页面功能区块。PR #18–24、#27 未发现等价 page-region 契约。
- PR #45 仅在 docs/80 提出 `workspace.page-region@1` 候选；PR #50 的 P02-03b 明确将 `regionIds`、`layout`、`retention` 等任意扩展字段作为 PrimaryPageDescriptor 非法字段拒绝；PR #51 无 page-region 实现。
- 因此本项结论为 **NEW：新增薄类型/验证/投影模块**，复用既有 PluginRuntime、页面贡献、Side Dock/Bottom Dock 控制器；不新建 Slot/Runtime/布局引擎/可变注册表。

审计是固定 tree、代码搜索、关键生产文件及 PR patch 范围的架构相关查重，不宣称逐行审计所有历史分支或运行所有历史 PR。

## 2. 现有能力复用矩阵

| 现有模块 | 决策 | 责任与本项边界 |
| --- | --- | --- |
| `WorkbenchPageFrame.tsx` | REUSE | 已有 19 行通用视口框架、标题/返回/焦点与内部 body；不重建页面壳。 |
| `PrimaryPageContent.tsx` | REUSE | 继续承载 `workspace.primary-page` 页面本体、render 安全调用及 React Error Boundary；不把 region 变成另一种一级页面。 |
| `WorkbenchSectionPage.tsx` | DEFER | 当前 trash/plugins/diagnostics 仍是 Core 映射；05A/B、06 再逐页迁移，不在 04 重写业务。 |
| `primary-page-descriptor.ts` / `primary-pages.ts` | REUSE，保持严格 | 既有 page identity、ACTIVE owner、可信别名与一 owner 一页不变；不向 PrimaryPageDescriptor 增加 `regions` / `regionIds`。P02-03b 负对照继续拒绝这些字段。 |
| `PluginRuntime` / `registry.ts` / `CapabilityContext.tsx` | REUSE | 同一 Runtime 的 `providersOf/resolveCapability` 与生命周期 revision；仅增加薄 collector 接线，不增加第二注册表或激活入口。 |
| `side-panels.ts` / `SideDock.tsx` | REUSE | 右侧面板 owner-bound 收集、稳定 key、用户选择、焦点与仅挂载所选面板；新增 region projection 复用此控制器。 |
| `bottom-panels.ts` / `BottomDock.tsx` | REUSE | 既有 `MAX_BOTTOM_PANELS=4`、标签选择、折叠/高度及只挂载所选面板；不再造一套底部容器。 |
| `context-panels.ts` | REUSE as legacy adapter | 旧 `workspace.context-panel` 仅经 `collectSidePanels` 适配到 Side Dock；native side-panel 对同 owner 优先，不双挂载。 |
| `settings-pages.ts` / `SettingsCenter.tsx` | KEEP SEPARATE | `workspace.settings-page` 仍以同一 Side Dock panel key 与 `panelId` 精确绑定，设置空态不变，不算 page region。 |
| `DocumentToolsHost` / `packages/document-tools` | KEEP SEPARATE | `document.tools` 有自己的 owner-local 描述、聚合、focused document context、单行工具栏与菜单/帮助；不改造成 page-region。 |
| `file.viewer` / `SplitWorkspace` / `layout-tree.ts` | KEEP SEPARATE | viewer 是每个资源窗格的渲染能力；布局树最多 16 panes，身份与资源权限链不由 page region 接管。 |
| `PluginPanel.tsx` / catalog model | DEFER to 07 | 后续目录可展示“页面/位置/插件”关系，但本项不重做插件目录、启停、卡片或列表。 |
| `ShellLayout.tsx` / Host / Workspace reducer | NO CHANGE | 不改路由、Host、权限、dirty/save、项目/资源身份、布局树或持久化快照。 |

## 3. 冻结的数据契约

### 3.1 页面拥有区域声明

新增独立 capability：`workspace.page-region`，API `apiVersion: 1`。同一插件 owner 可以同时提供既有 `workspace.primary-page` 与可选 `workspace.page-region`；region capability 是纯数据，不含 render。

```ts
interface PageRegionCapability {
  readonly apiVersion: 1;
  readonly pageId: string; // 必须等于同 owner 的 PrimaryPageContribution.id
  readonly regions: readonly PageRegionDescriptor[];
}

interface PageRegionDescriptor {
  readonly id: string; // owner 内稳定 localId
  readonly role: 'side-dock' | 'bottom-dock';
  readonly layout: 'tabs';
  readonly order: number; // integer -100..100
  readonly capacity: number; // 该区域允许的最大 contribution 数
  readonly allowedCapabilities: readonly (
    | 'workspace.side-panel'
    | 'workspace.bottom-panel'
  )[];
}
```

- `pageId`、`region.id` 使用既有 local ID 正则 `^[a-z][a-z0-9-]{0,47}$`。
- 每个 active primary page 最多声明两个 region；同一 page 每个 role 最多一个；不支持嵌套、parent、children、任意自定义 role 或动态创建区域。
- region identity 为结构化二元组 `(page.key, region.id)`；`page.key` 使用 canonical `plugin:<owner>:<pageId>`，不使用 core nav alias、数组下标或标题。
- 页面 owner 必须与 `workspace.primary-page` 的精确 ACTIVE owner 相同；region capability 的 provider 也必须是同一 owner，且 `pageId` 与其实际 primary-page descriptor 完全一致。现有 `workspace.primary-page@1` 仍是一 owner 一页；同一 owner 多页须另立 API 版本。
- 当前仍由 CoreNavKey 管理、尚未迁移为可信 primary-page contribution 的 legacy core pages（projects/plugins/trash/diagnostics）不是 V1 placement 目标；05/06 迁移前，现有项目 Dock 完全保持 legacy 路径。
- 没有 region 的旧页面无需新增 capability；旧 PrimaryPageCapability V1 原样工作。严禁通过扩展 PrimaryPageDescriptor 夹带区域元数据。

### 3.2 功能贡献位置

现有可复用功能能力仅增加可选、纯数据的 placement 声明：

```ts
interface PageRegionPlacement {
  readonly pageKey: string; // active page 的 canonical key
  readonly regionId: string;
  readonly order?: number; // integer -100..100；缺省沿用 contribution.order
}
```

`SidePanelCapability` 与 `BottomPanelCapability` 可选提供 `placements?: readonly PageRegionPlacement[]`。owner 与 contribution local ID 不允许由插件 payload 自报，必须从实际 Runtime provider 与已验证 capability 的 `owner/id` 派生。

- placement identity 是结构化四元组 `(pageKey, regionId, pluginId, contributionLocalId)`；不复制 render、业务服务、配置或权限。
- `placements` 缺省：保持现有 V0.1 项目工作台 Dock 兼容行为。
- `placements: []`：显式不向 page region 投放。
- 非空 `placements`：仅投放到列出的、已存在且允许该 capability 的页面区域；不自动出现在其他页面。
- 单个 capability 最多 8 个 placements；同一 capability 不得对同一 `(pageKey, regionId)` 重复声明。多个 placement 的 React 实例 key 必须使用完整 placement identity；插件启停仍是 pluginId 级别，不变成 placement 级别。
- 04 仅建立契约与纯投影；不迁移现有插件或改变生产 Dock 的显示。现有内置插件在 04 不新增 placements。05/06 页面迁移时再逐个接线，避免旧 Dock 与新 region 双挂载。

### 3.3 role、layout、capability 与容量矩阵

`capacity` 表示最多接纳的可选 contribution/tabs 数，不是同时挂载的 React 实例数。既有 Dock 控制器同一时刻只挂载当前选中的一项。

| role | layout | allowedCapabilities（精确白名单） | capacity 上限 | 依据 |
| --- | --- | --- | ---: | --- |
| side-dock | tabs | `workspace.side-panel` | 32 | SideDock 是垂直标签选择器、仅挂载所选面板；现有 collector 没有总数上限，因此 PAGE-PLUGIN-04 为新 page-region 投影建立 32 的明确有界上限。该上限不追溯改变现有 legacy 项目 Dock。 |
| bottom-dock | tabs | `workspace.bottom-panel` | 4 | 复用既有 `MAX_BOTTOM_PANELS=4`；BottomDock 同样只挂载当前选中项。 |

page owner 可以声明小于上限的 capacity，不能提高宿主上限。容量溢出时按确定性排序接受前 capacity 项，其余 placement 拒绝并记录诊断；不得借用其他 owner 的实现或静默扩容。

容量按 `(pageKey, regionId)` 独立应用；旧项目 BottomDock 的全局四项展示上限只用于 legacy Dock。页面区域必须先收集全部合法 ACTIVE bottom-panel 候选，再按目标区域及 effective placement order 分配，不得先截断为四项；不同页面不互相抢占名额，超量项显式返回 `capacity-exceeded`。

以下能力明确不属于 page-region allowlist：
- `workspace.context-panel`：只允许既有 legacy adapter 映射到 Side Dock；不作为新的直接 region capability。
- `workspace.settings-page`：设置页仍嵌套在 Side Dock 设置模态窗中，以精确 `panelId` 绑定。
- `document.tools`：仍由 focused-document toolbar 系统聚合。
- `file.viewer`：仍由每个 resource pane 的 viewer resolution 聚合。
- `workspace.primary-page`：页面本体，不是可投放的功能区块。
- 任意自定义 capability、HTML、CSS、URL、JS 函数、ReactNode 或事件处理器一律拒绝。

## 4. 收集、验证与冲突规则

1. 先取现有 active primary pages；仅对这些 page owner 查找 `workspace.page-region`。发现阶段不调用任何 render、不激活插件、不读取文件/项目/凭据。
2. `providersOf` 必须声明 capability 且状态为 ACTIVE；`resolveCapability` 必须返回相同 capability、相同 provider owner、ACTIVE 状态及声明。不得依赖泛型 resolver fallback；不接受 payload 中自报 owner。
3. region descriptor 仅接受 plain data/own data properties/白名单字段；拒绝 accessor、未知字段、非法版本、非法 ID、非法 order/capacity、重复 capability、过长数组及非预期原型。返回深拷贝冻结的只读模型。
4. region capability 缺失、page inactive、pageId 不匹配或 region owner 与 page owner 不一致时，该 page 的 regions 不可见；不从其他插件借用 region。
5. 同一 page 的重复 region ID 或重复 role 使该 page 的 region 声明整体 fail-closed；其他 page owner 的合法 region 不受牵连。
6. placement 的 pageKey 必须精确命中 active canonical page；regionId 必须命中该 page owner 的已验证 region；实际 contribution capability 必须在 region.allowedCapabilities 中。未知、停用或失效 page、错误 region、未声明 capability、伪 owner 均拒绝该 placement。导航隐藏仅为 rail 展示偏好，不影响 ACTIVE page 的区域归属。
7. 重复 placement tuple 的重复项全部拒绝；非法 placement 不得回退到其他 owner。排序固定为 effective order → pluginId → contributionLocalId → pageKey → regionId。
8. 嵌套/循环不进入 V1：descriptor 不包含 parent/children/regionRefs，未知字段直接拒绝，因此不存在可执行的递归布局图。
9. render 仍由原 capability owner 提供，挂载仍经现有 SidePanelContent/BottomPanelContent 与局部 React Error Boundary；边界是错误收敛，不是沙箱。Host 负责尺寸、焦点、挂载/卸载与滚动；page owner 只声明 region，feature owner 只负责自身内容。

## 5. 生命周期、权限与持久化边界

- 注册、ACTIVE、page-region 声明、placement、可见、折叠、挂载是不同状态；隐藏/折叠区域不等于停用插件。
- page owner 停用/失效时，其 regions 与 placements 消失；不自动激活、不自动复活、不级联停用 feature owner。
- feature owner 停用时，仅该 owner 的 placements 消失；其他 owner 保持原顺序与状态。已有 dirty checker、canDeactivate、per-owner 串行和错误回退仍是唯一生命周期权威。
- region/placement 不授予 project、file、Host、network、AI 或 credential 权限；不触碰真实资源身份、edit/save、Quick File、Blob、项目授权或 DSH。
- 04 不新增 region/placement 持久化、不写 workspace V1 快照、不复制插件启停或 Dock 状态。既有 SideDock/BottomDock selection preference 保持原样；未来多 page 的选择状态如需持久化，必须在 PAGE-PLUGIN-08 独立定义 pageKey/regionId scope 与恢复重验。
- 目录总数仍按唯一 pluginId；一个插件多个 placements 不得重复计作多个插件。07 才把 page/region/placement 关系展示到目录。

## 6. 本项明确不做

- 不新增通用 Slot/Runtime、第二份 registry、事件总线、页面路由系统、动态组件加载或任意 HTML/CSS 布局引擎。
- 不提供用户自由拖拽、任意嵌套、动态自定义区域、区域模板市场或 placement 独立启停。
- 不迁移项目工作台、诊断、回收区、插件管理或 Profile 业务；不修改 WorkbenchPageFrame、WorkbenchSectionPage、PrimaryPageContent 的现有页面渲染路径。
- 不修改 SideDock/BottomDock 的 UI、折叠、尺寸、键盘、焦点和已有用户偏好；不改变 document.tools、file.viewer、settings-page 的专用系统。
- 不重构 PluginPanel、registry 大文件、Workspace reducer/persistence、Host 或权限链。

## 7. 实施预算与模块边界

预计 PAGE-PLUGIN-04-IMPLEMENT 总预算 ≤9 个生产/测试路径（文档、现有 workflow 接线另计），超出必须先修订 PRE：

| 路径 | 计划 |
| --- | --- |
| `packages/contracts/page-regions.ts` | NEW：PageRegionCapability / Descriptor / Placement 纯类型与常量，目标 80–140 行。 |
| `apps/shell/src/capabilities/page-regions.ts` | NEW：严格 parser、exact-owner collector、placement projector，目标 120–200 行。 |
| `packages/contracts/types.ts` | EXTEND：SidePanelCapability/BottomPanelCapability 增加可选 placements，目标新增 ≤20 行。 |
| `packages/contracts/index.ts` | EXTEND：导出新纯类型，最小变更。 |
| `apps/shell/src/capabilities/side-panels.ts` | EXTEND：校验并复制可选 placement；保留 native/legacy 优先规则。 |
| `apps/shell/src/capabilities/bottom-panels.ts` | EXTEND：校验并复制可选 placement；保留 4 项上限。 |
| `apps/shell/src/capabilities/registry.ts` | EXTEND：提供只读 pageRegions/placement 投影入口，不增加状态/注册表。 |
| `apps/shell/src/capabilities/CapabilityContext.tsx` | EXTEND：薄 hook 接线，跟随既有 lifecycle revision。 |
| `tests/suites/254-page-regions-contract.test.ts` | NEW：P04 纯契约/真实 PluginRuntime 测试；当前固定 tree 中该路径未占用。 |

测试路径依据 P0 运行器实证调整：`tests/run-all.ts` 会自动导入 `tests/suites/*.test.ts` 的全部套件。首次 RED 阶段固定放在 `tests/red/254-page-regions.red.ts`，仅由 AI-UX-01 分支定向步骤执行，避免有意失败污染全局 P0；完成 GREEN（Ubuntu/Windows 双平台 14/14）后，再将同一套件提升至 `tests/suites/254-page-regions-contract.test.ts`，使其持续进入 P0。首次 RED 的 commit 历史与 Artifact 保留，P0 runner 未修改。

新增生产模块目标 50–200 行；超过 250 行必须说明，约 300 行优先拆分评估。

与 PAGE-PLUGIN-03 的已合并契约对齐：隐藏导航项不等于停用插件，也不撤销权限。PAGE-PLUGIN-04 的 region 归属由当前 Runtime 中 active primary-page owner 决定；导航隐藏仅影响 rail 投影。若用户通过命令面板打开被隐藏的页面，其原有页面区域仍应可用。跨 workspace 的边界通过“不持久化页面区域/placement 状态、不读取或携带项目资源数据”保证，而不是把全局 plugin pageKey 伪装成 workspace 私有 ID。不得把业务逻辑塞入现有 325 行 registry、573 行 PluginPanel、1912 行 reducer 或 784 行 workspace persistence。04 不新增浏览器 UI；已有真实 Chrome/Host suites 作为不变回归。

## 8. RED 与验收矩阵

先建立首次 RED、保留原始 TAP/日志，再最小实现。不得删减旧断言或用 fixture 代替生产 owner 验证。

| ID | 正负对照与退出判据 |
| --- | --- |
| P04-01 | 旧 V1/PrimaryPageCapability 无 region 仍可用；PrimaryPageDescriptor 中的 `regions/regionIds/layout/retention` 仍被 P02 严格拒绝。 |
| P04-02 | region capability 必须来自同一 active primary page owner；缺失、inactive、pageId mismatch、伪 owner、resolver fallback 均拒绝。 |
| P04-03 | 严格字段白名单、own data properties、版本/ID/order/capacity/数组边界；未知字段、accessor、超限、非法原型 fail-closed。 |
| P04-04 | side-dock/bottom-dock 的 role/layout/allowedCapabilities/capacity 矩阵精确；跨角色 capability、未知 capability、重复 allowlist 拒绝。 |
| P04-05 | region 顺序 order/id 稳定；重复 region ID/role 使本 page 声明整体失效，不影响其他 page。 |
| P04-06 | placement 必须命中 active canonical pageKey + regionId；core alias、未知、停用 page 拒绝。导航隐藏是纯展示偏好，不停用页面、不撤销权限，故隐藏后仍可从命令面板打开的页面保留其 region；region 是插件级静态能力元数据，不承载/持久化 workspace 数据。 |
| P04-07 | 只接受角色允许的 side-panel/bottom-panel；settings-page、context-panel 直连、file.viewer、document.tools 不得绕过专用系统。 |
| P04-08 | owner/id 从真实 provider 派生；payload 伪造 owner、重复 tuple、重复 page/region、非法 order 与超过 8 placements 拒绝。 |
| P04-09 | side-dock 32、bottom-dock 4 容量上限；降低容量生效；超出部分确定性拒绝且不借用其他 owner。 |
| P04-10 | placements 缺省保持 legacy Dock；空数组不投放；显式 placement 只进入目标 region；旧 context-panel native 优先且不双挂载。 |
| P04-11 | 发现/验证不调用 render、不激活插件、不产生 Host 请求；实际 render 仍复用原 owner 与既有局部 Error Boundary。 |
| P04-12 | page/feature owner 生命周期独立；停用撤销对应 region/placement，不自动复活、不级联停用、不绕过 dirty/canDeactivate。 |
| P04-13 | settings-page 仍精确绑定同一 SideDock panelId；SideDock/BottomDock selection、折叠、焦点及既有 preference bytes 不变。 |
| P04-14 | 不改 Host/edit/save/权限/资源身份/项目数据/DSH；既有 156–158、161–166、190、P0/R1 全量相关回归通过。 |
| P04-15 | 两个页面、六个真实 ACTIVE bottom-panel owner；旧 Dock 仍取前四项；区域候选不受全局截断；按目标及 effective placement order 接纳、溢出显式拒绝；两个页面容量独立。 |

CI 复用现有 AI-UX-01 与 V01 AI Chat Release R1 workflow，不新建重复工作流。至少读取固定 SHA 的双平台 focused contract、P0、Shell build、Windows AI/Host typecheck、managed Chrome、Workbench 156–166/190 原始日志与 Artifact。04 不改 Host，因此不另造 Host 专项；但既有 166 dirty workspace/zero edit-save 门禁必须保持通过。首次 RED、GREEN、最终复审分别记录 SHA/run/job/Artifact，Skip/TODO 单列。

## 9. 执行顺序与后续排期

1. PAGE-PLUGIN-04-PRE：本文件冻结；完成。
2. PAGE-PLUGIN-04-RED：已完成首次 RED；P04-01—14 已建立，首次证据固定。
3. PAGE-PLUGIN-04-IMPLEMENT：完成；已建立纯契约、严格 parser、exact-owner collector、placement projector，并接入既有 SidePanel/BottomPanel、Registry 与 CapabilityContext。
4. PAGE-PLUGIN-04-FINAL-R1：完成独立复审、P04-15 修复及固定 SHA 全部回归；CANDIDATE_PASS / MERGE_PENDING，等待用户批准。
5. PAGE-PLUGIN-05A：诊断页面独立迁移；05B：回收区独立迁移。
6. PAGE-PLUGIN-06A/B：项目工作台 wrapper 与既有左/中/右/底/工具区域接线；按页面逐步消费本契约。
7. PAGE-PLUGIN-07：插件目录三级分类、页面/区域/位置投影及小窗口可用性；复用现有 CAT UI。
8. PAGE-PLUGIN-08：页面状态、region selection scope、生命周期、dirty guard/cleanup 与跨 workspace 恢复。
9. PAGE-PLUGIN-09：独立集成审计、主线 CI、发布边界复核。

V0.2 AI 协作后置。任何 Host/权限/文件数据或持久化边界变化必须单独立项，不得混入 04。

当前状态：PAGE-PLUGIN-04-PRE = FROZEN；PR #51 已合并至 main（`a9b65ea0da7004b2af9dd8ed7e4bf9ac62617f68`）；PR #52 文档-only、Draft、未合并。原实施 PR #53 SHA `acda7862581a85c1269ddc58fad61aa4f537c418` 的八套 CI / 23 Jobs 全绿：AI-UX-01 run `49688191823`，R1 run `49688191841`，P0 3445 PASS / 0 FAIL / 2 SKIP / 1 TODO（含 P04-01—14）；Managed Browser B01—13、M05b 真实鼠标/模态/焦点/dirty stop、P02/P03 零 edit/save 回归均通过。原始 RED run `49685489014` / Artifact `16948165766` 保留。

独立终审发现旧 BottomDock collector 在页面 placement 排序与容量投影之前全局 slice(0,4)，会吞掉后续合法候选。新增 P04-15 真实 Runtime 双页面六候选负对照，固定 RED SHA `afac6fe559d2200bf15d3cd96f330ad0c5fac072`，AI-UX-01 run `49693856080` Ubuntu job `153074067401` 为 14 PASS / 1 FAIL；预期优先项 example.tool04 缺失，旧全局截断保留 example.tool03。Artifact `16952605580`。已最小修复：collectBottomPanels 共享原收集器，默认 legacy 仍保留四项，page-region scope 使用完整候选；registry 只在 pageRegionPlacements 路径选择 page-region scope。实现最新 SHA `718aad831e8a2477f09adf1e3d1b89f40485011b`，AI-UX-01 run `49694020296` 双平台 15/15，P04-15 已进入 P0；R1 run `49694020309` 首轮 10/11 Jobs 通过，P0 3446 PASS / 0 FAIL / 2 SKIP / 1 TODO，Windows AI 160/160，Managed layout 真实鼠标、模态、焦点、dirty stop 及零 edit/save 通过。唯一失败 managed-browser job `153074622177` 在 Demo 启动前置条件超时，尚无正式 case 执行（cases=[] / exit=2），首次 Artifact `16951618337` 已保留；仅重跑失败 Job，attempt 2 job `153077944308` 成功，原始日志 B01—13 全部 PASS、exit=0，Artifact `16952678778`。未降低断言、修改超时或生产代码；旧 14 项保持。首次启动超时的根因未确立，保留为 CI 稳定性观察项，不宣称已修复。终审 = CANDIDATE_PASS / MERGE_PENDING；未修改 main、未合并、未发布、未启用 DSH。

## 10. 最终固定候选与合并门禁（2026-12-16）

实施 PR #53：`718aad831e8a2477f09adf1e3d1b89f40485011b`；main：`a9b65ea0da7004b2af9dd8ed7e4bf9ac62617f68`。全部 8 workflows / 23 Jobs 成功（R1 attempt 2，首次失败证据保留）。

| Workflow run | Jobs | 结果 |
| --- | ---: | --- |
| 49694020296 AI-UX-01 | 2 | 双平台 15/15，既有 50/50 |
| 49694020309 R1 | 11 | P0 3449 total / 3446 pass / 0 fail / 2 skip / 1 TODO；Windows AI 160/160；Managed B01—13 |
| 49694028489 AI-IMAGE-01A | 2 | PASS |
| 49694028498 AI-IMAGE-01B | 2 | PASS |
| 49694028504 Provider model | 2 | PASS |
| 49694028529 DOC-TOOLS focused | 2 | PASS |
| 49694028485 DOC-TOOLS native | 1 | PASS |
| 49694028478 Settings contribution | 1 | PASS |

最终改动为 8 个生产路径 + 1 个测试路径 + 2 个既有 workflow 接线；新增生产契约 38 行、解析/投影模块 230 行；测试 294 行（15 个独立用例，无新增生产大文件）。未修改 Host、工作区 reducer/persistence、ShellLayout、现有业务 UI 或权限链。P04-15 保留旧全局 Dock 行为，区域投影使用完整候选。原始 CI job 日志及 Artifact 元数据已核验，未独立解包 ZIP 或复测本地硬件/IME；真实浏览器回归使用 CI 隔离环境。

合并建议：先合并 PR #52 文档，再复核 #53 最新 base/head、文件差异和 CI 结果，按明确批准合并 #53；核验 main push CI 后才正式实施 05A。禁止在 04 中追加 UI、变更版本号、发布或启用 DSH。05A 只迁移诊断页面贡献及生命周期，复用现有诊断服务、存储、监听/释放、脱敏与页面框架；不重写业务。
