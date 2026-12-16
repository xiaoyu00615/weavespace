# PAGE-PLUGIN-07 · 三级插件目录与管理页迁移 PRE

状态：PRE_AUDIT_PENDING；候选设计，双 OS inventory 与基线原始证据读取后才冻结。固定 main `af125b572291a74945bb247397063eed412c6cdf`，PR #61 已合并，9 workflows / 22 jobs 最新尝试全部成功。首次 B04 失败 Run 49786782925 attempt1 job 153383782114 / artifact 16993803184；同 SHA attempt2 job 153390782619 原始日志 B01–B13 PASS exit0，artifact 16994977512。候选 84dc8b48 与 main 文件差异为0；无生产修复，根因未知，不宣称已修复偶发问题，保留历史风险。禁止发布、启用 DSH、提前合并。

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
