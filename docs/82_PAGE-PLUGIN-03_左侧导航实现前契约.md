# PAGE-PLUGIN-03-PRE · 左侧导航统一投影与个性化契约

2026-12-15；PRE_FROZEN_BASELINE（设计契约冻结，实施记录见第7节）。父 main `06ab36c9e761df039e9cc0366015ec98f23ac287`，tree `e26dbee0ada1a30347d2d7357a82fcdc409860cd`；分支 feat/page-plugin-03-navigation-projection。本状态覆盖 docs/80 历史排期，延续 docs/81、N1/H1/S1；不改旧业务身份。

## 1. 入口与证据

02/#50 已合入，候选 e1d3f283e451a03f94559adc0f07722a3af7e69b 到 main 零文件差异。main 8/8 Workflow、21/21 Jobs SUCCESS；固定 SHA 核读 R1 run 49557032673：P0 152586290404 3434 total/3431 pass/0 fail/2 inherited skip/1 TODO，MR3T06 正向 PASS；165 152586291197 P02 registry/React boundary PASS；166 152586291194 P02 dirty Profile 往返零 edit/save、M05b/M06、MR3-01–06 PASS；Windows AI 152586291036 160/160；managed AI 152586290878 B03 真实命中焦点及同 session 7 字符、B10–13 PASS。独立 MR3 49557032596 job 152586290901 两轮 01–06 PASS，MR3M03/04 预期变异 RED 被杀死，历史首次非变异失败保留。REL-01 49557032594 job 152586290350 真实 A/B/A、外部 Store/会话/合成凭据、F07、REL13，3/3 无 fail/skip/TODO；provider 49557032670 job 152586290748 CFG08-BOOT、真实 AI 浏览器通过。其余 49557032606/32762/32683/32672 状态成功，未全量复读日志/独立解包 Artifact。17px 小窗目录缺陷留 07；本机视觉/IME 待人工。发布 HOLD、DSH off。

## 2. 查重和消费者

固定 Git tree 2529 entries，truncated=false；默认分支索引 navigation-preferences/NavigationSettings/导航设置 零，navigation-model 仅 AI 会话测试，navigation preferences 命中既有局部偏好，非全局 rail；PRE 查重时无 03 分支或同任务 PR（宽松搜索命中 #23 个人候选、#27 AI owner 设置；核读标题/正文确认不同目标，不整体合入）。保留 plugins/ai-chat/session-navigation.ts 与 session-preferences.ts 独立语义。承接 02 实际 git grep 264 行/90 行与 33 直接生产文件清单，不重复重构。03 RED 前固定 checkout 再 grep navKey/CoreNavKey/PluginNavKey/SET_NAV_KEY/projects/workbench-nav-/data-primary-nav/shell-navigation-items/nav__list/aria-current/dialog[open]/showModal，保存行清单、检查新增消费者；本轮索引不等同全树字节扫描。

| 模块 | 决策及限制 |
| --- | --- |
| components/GlobalNav.tsx (112) | EXTEND：现有 NAV_ITEMS 与 glyphs 是唯一 legacy 源，移入/共享纯投影，禁止另建固定业务列表；core 与 ACTIVE plugin 共用 item renderer，top/bottom 同一行模型 |
| capabilities/primary-pages.ts (60)、primary-page-descriptor.ts (71)、registry.ts | REUSE：ACTIVE、installed、key/navKey、可信 alias、排序与 owner 验证；不新增 registry/激活入口 |
| preferences/workbench-preferences.ts (251) | REUSE PreferenceStorage/getBrowserPreferenceStorage，导航独立小模块，不追加大文件，不改变启停/目录/侧栏/底部 Dock 键 |
| layout/ShellLayout.tsx (214)、WorkbenchPageFrame.tsx (19) | REUSE：navKey resolve、ready 回退 projects、返回焦点、project-workspace hidden 不卸载。仅必要传入 resolved key/协调配置提交，不替换路由或 reducer |
| commands/workbench-commands.ts (62)、use-command-palette.ts (54) | REUSE：原 navigate.*、projectsOnly、唯一快捷键监听、现有 modal/menu 阻断。无新增全局监听；隐藏入口不删除命令 |
| components/side-dock/SideDock.tsx:40–63、DocumentHelpPanel、document-tools/useNativeEditorInput/useDocumentToolExecution、DocumentToolbar | REUSE 现有 native dialog 及模态/焦点 guard 语义，不复用 AI 设置业务或编辑帮助 UI；若必须共享 guard 先最小提取，禁止新模态框架 |
| styles/shell.css:171–281,2834–2845,3282–3283 | 保留 52/120px rail、图标列、折叠、回收徽标、内部 overflow；新增独立 scoped CSS，不扩 3284 行样式主体（仅必要 import） |
| navigation-model.ts、navigation-preferences.ts、NavigationSettings.tsx | NEW 小型纯投影、版本化 preference codec、单一配置 UI；不是注册表/权限/布局引擎 |

DOM 消费者：GlobalNav 的 workbench-nav-*、data-primary-nav、aria-current、shell-navigation-items/shell-navigation-bottom-items、workbench-command-trigger、nav__list/nav__item/nav__count；ShellLayout/WorkbenchPageFrame focus；旧 190、162/164、158、179、215、166、doc07、img03c、AI adapter/turn/image/provider/chat/composer/conversation/session 浏览器，保留原选择器和默认分组。旧 155 命令、173 save、190 profile、252 P02、32/114/115 V1、130/131 unsaved、235/240/244–246 resource 契约原断言不删。02 记录的权限/Host/日志消费者保持原值。RED 实际 grep 补覆盖。

## 3. N03 统一投影

单一纯投影 projectNavigationItems(activePages, installedPages, preferences)输入现有 active pages 与可信 installed descriptors + 已有四 core 描述，输出 immutable rows：稳定 identity/navKey/title/hint/iconPath/position/order/protected/available/configurable/visible；不调用 render/activate、无 state 或 IO。legacy core 映射复用 02 canonical alias，尚未真实迁移时只保留一条 legacy row；禁止注册虚假 ACTIVE owner 或双 render。未来真实可信 alias 替换对应 legacy row 仅在实际迁移包中完成；本轮保持 core 路由可用。重复/伪造普通页不可占 core key，legacy 普通 ACTIVE V1 页默认可见但无可信 installed 描述时不提供持久化定制；未知、停用不被偏好激活或渲染。已安装但停用可信页仅配置列表可标明“未启用”，不出现可执行导航入口。

默认精确保持：top projects/trash/plugins/diagnostics + ACTIVE top 插件按 position/order/key；bottom Profile 与其他 bottom 插件。保留 icon、回收 badge null/0 不显示且 >99 显示99+、命令和折叠。项目始终可见且 top 首位；插件管理始终可见且 top，允许同组排序但不超过项目；两者不可隐藏/移组。其他可信页面可显隐、同组上移下移、换组；新页按默认排序规则追加到目标组，卸载未知忽略，停用已知保留偏好但不显示。无自定义分组、嵌套或拖拽。

隐藏仅改变 rail，不等于停用/权限撤销，不修改运行时/Host。仅当本次保存将当前页从 visible=true 明确变为 hidden 时，才使用现有 SET_NAV_KEY 回 projects 并恢复焦点；已隐藏页面经既有命令/业务跳转打开后，保存无关偏好或恢复默认不得把用户强制送回 projects，也不强制显现。停用/失效按现有 resolver 回 projects，不自动复活；重新启用不抢焦点。用户普通排序/移组不重挂载当前页面，不触发 edit/save。

## 4. 独立偏好和配置入口

使用既有 PreferenceStorage，新增 key `ws:preferences:v1:primary-navigation`（global UI only），schema {version:1,items:[{key,position,hidden}]}，数组顺序就是各组内顺序；仅四 core navKey 与可信 installed canonical key 可写；≤32 items、≤8192 UTF-8 bytes、每 key 符合既有 nav identity 长度及正则，严格字段/布尔/枚举/唯一 key；拒绝未知版本、重复、非法字段、越界或保护入口冲突，回到默认。合法但已卸载未知条目读时安全忽略、下次显式写入清理；停用已安装可保留。不存路由/项目/文件/Blob/凭据/permission，不触碰 V1 workspace 快照或 plugin enable preference；旧四 core 恢复规则及插件页重启 projects 不变。Storage 失败明确提示、保留旧有效视图及草稿，不谎称成功，不删除其他键。

UI 已实施于左 rail 命令面板之后、折叠/底部页之前：icon+label，折叠态仅 icon 并保留 aria-label/title；不添加到 PluginPanel，不混入右侧 AI 设置。使用独立 native dialog 与 scoped CSS，灰白主题，top/bottom 两组、受保护标识、显隐 checkbox、同组上移下移、换组、恢复默认、取消/完成；不引入第三方 drag 或 overlay 库。局部 draft：取消/Escape 不写入；恢复默认只改草稿；完成仅在严格校验及一次写入成功后提交投影；失败保留旧视图和草稿并可重试。提交时使用最新 active/installed 清单重新验证，不重启插件。复用现有 modal/menu guard，测试覆盖其他 native modal 互斥及 Ctrl+Shift+P 不穿透；原生焦点 containment/Escape、返回入口焦点；仅当本次保存将当前页从 visible 改为 hidden 时回 projects 并恢复其焦点；已经隐藏但由命令打开的页面不会被无关设置保存打断。真实 Chrome 覆盖 1600×900、1024×660、800×560、600×480，内部滚动、受保护入口可达、无整页横滚；保持原 52/120 icon 位置。

## 5. 范围与测试

预算 ≤10 production/test paths（docs/CI separately），优先 GlobalNav、纯 navigation model、navigation preference codec、NavigationSettings、scoped CSS、必要 ShellLayout 接线、已有样式 import（必要才改）、独立小型 suite（编号 RED 前查重）、190 browser、必要 166 browser；若需额外 modal helper/fixture，先说明并修订预算，不能删旧断言。目标每新增模块 50–200 行，>250 说明，约300评估拆分。现有 573 PluginPanel/1912 reducer/784 persistence/3284 shell.css 不堆新业务。无新运行时/导航总线/路由系统/数据库；不迁移实际诊断/回收/工作台/插件管理，不启用 DSH。

| ID | 正负对照 |
| --- | --- |
| P03-01 | 默认列表与旧 DOM/图标/徽标/命令、上下组精确兼容；旧 P02/Profile 继续通过 |
| P03-02 | 单一投影 deterministic order，重复/伪造/未知/停用/普通未可信 provider 不越权，无 render/activation during discovery |
| P03-03 | 显隐、上下排序/移组，受保护入口无法隐藏移组，项目首位；新页补入、停用不复活 |
| P03-04 | V1 有界 codec roundtrip、invalid/duplicate/protected/oversize/storage throw fail-safe；其他 storage keys/原 snapshot bytes 不变 |
| P03-05 | 隐藏与启停独立；仅本次 visible→hidden 的当前页回 projects；已隐藏 core 经命令打开后，无关设置保存/恢复默认不回退；停用 fallback 不抢焦点、不隐式保存 |
| P03-06 | 真实 Chrome modal 焦点、键盘/真实鼠标、取消/默认草稿/保存失败/重启恢复、其他 modal 互斥及 Ctrl+Shift+P 不穿透 |
| P03-07 | 真实 Host dirty 工作台切页、内容/布局/权限/焦点不变、零额外 edit/save，原 166/M05b/M06/P02-08 |
| P03-08 | 真实 Chrome 52/120 rail、1600×900/1024×660/800×560/600×480、图标列不跳、内部 scroll/配置/保护入口可达，回收 badge 与命令可用 |

先 RED 原始失败 → 最小实现 → 跨平台新 suite + 190/252 → typecheck/build/P0/R1 real 156–158/162–166/AI → FINAL 独立复审、批准 merge/main CI。复用 AI-UX-01 与 R1 精确分支触发；不新增重复 CI 框架、不放宽负对照；Host 变更须额外 Win/Host，当前禁止触碰。固定 SHA/event/run/job、原始日志、Artifact、Skip/TODO 分开。主线不直接写。

## 6. 全排期

00/01/02 已合入且 main CI 完成；REL-01 前置已完成。03 PRE/RED/IMPLEMENT/FINAL 已完成；终审通过，形成合并建议；仍需用户明确批准才可 MERGE/main CI。04 通用区块，05A 诊断，05B 回收，06A 工作台 wrapper，06B 区块接线，07 插件管理三级分类/小窗，08 状态/生命周期，09 集成审计。V0.2 AI 协作后置。未发布、未升级版本、未启用 DSH。

## 7. 实施与验证记录（2026-12-15）

- 实施分支：feat/page-plugin-03-navigation-projection；PR #51，base main 固定 SHA 06ab36c9e761df039e9cc0366015ec98f23ac287；初版实现 SHA b33d05f6b8637580c1cd6fb586bb9329ff900cea；终审边界修复 SHA 392a999bb1a51b292a7815020dcef164975ea91f。
- 生产变更限定 5 个路径：GlobalNav.tsx（统一消费投影）、navigation-model.ts（纯投影与不可变行）、navigation-preferences.ts（独立有界 codec）、NavigationSettings.tsx（native modal 与局部 draft）、navigation-settings.css（独立响应式样式）。未改 Host、Workspace reducer/persistence、ShellLayout、权限模型、插件启停、路由或文件数据；没有新增全局快捷键监听。
- 测试路径 3 个：tests/red/253-primary-navigation.red.ts（9 项纯契约）、既有 190 真实 Chrome Profile 测试扩展（B01–B07 + P03）、既有 166 真实 Host/dirty workspace 浏览器测试扩展（P03-07）。P03 RED 独立放在 tests/red/，不污染 P0 的 tests/suites/*.test.ts 自动发现。
- 首次 RED 固定 run 49574766398：Ubuntu 152649673724、Windows 152649674167；9/9 纯契约因两个生产模块缺失而失败，真实 Chrome 的导航设置入口也缺失。原始 artifact 16898595244（Windows）与 16896432997（Ubuntu）保留；未删减断言。
- GREEN AI-UX run 49582385418：Ubuntu 152677053145 与 Windows 152677053923 均 SUCCESS；两平台 50/50 primary/Profile contract，P03 9/9；Windows 真实 Chrome B01–B07 与 P03 PASS。P03 覆盖原生 modal 焦点/取消、modal 互斥、Ctrl+Shift+P 阻断、保存失败注入、受保护入口、真实鼠标显隐/换组、隐藏当前页回退、插件仍 ACTIVE、Chrome 进程重启持久化、恢复默认及四视口。
- GREEN R1 run 49582385428：11/11 Jobs SUCCESS；P0 3434 total / 3431 pass / 0 fail / 2 skipped / 1 TODO；Shell build、Windows AI/Host typecheck、managed AI Chrome、既有 Workbench 浏览器矩阵全部 SUCCESS。managed-layout-166 job 152677055542 的真实 Host P03-07：在 dirty 文档状态下保存导航显隐/分组，再恢复默认；编辑器字节、dirty 标记、pane groups、project workspace DOM 保持不变，新增 /api/edit 与 /api/save 均为 0。
- RED 与 GREEN 分开保留；所有新增测试均在固定 SHA 上运行。PR #51 仍为 draft/open，main 仍为 06ab36c9e761df039e9cc0366015ec98f23ac287，零合并/零发布；V0.1 发布策略不变，DSH 仍关闭。下一步：等待用户批准合并；不自动合并。
## 8. PAGE-PLUGIN-03-FINAL 独立终审（2026-12-15）

- 固定复审代码 SHA：392a999bb1a51b292a7815020dcef164975ea91f；PR #51 base main 仍固定为 06ab36c9e761df039e9cc0366015ec98f23ac287。复审覆盖 11 个变更文件：5 个生产模块、3 个既有/新增测试文件、2 个 workflow、1 个契约文档；无 Host、Workspace reducer/persistence、ShellLayout、权限、插件启停、路由或文件数据改动。
- 独立复审发现并修复一项边界偏差：原 GlobalNav 只判断提交后 current.visible=false，会在“页面早已隐藏、用户通过命令打开该页、随后保存无关设置”时错误回退 projects。392a999 将判断改为比较提交前 rows 与提交后 projection，仅在当前页本次发生 visible=true → visible=false 时回退；既有命令访问隐藏页面不再受无关设置保存/恢复默认影响。
- 新增真实 Chrome 回归：先隐藏 trash，再通过命令面板 navigate.trash 打开回收区；保存 diagnostics 移组后仍停留在回收区；恢复默认后仍停留在回收区。原测试仍覆盖本次显式隐藏当前 Profile 时回 projects、焦点返回 projects。AI-UX run 49586952039 Windows job 152693410370：B01–B07、P03 全部 PASS；P03 9/9，primary/Profile contract 50/50；四视口 1600×900、1024×660、800×560、600×480。Ubuntu job 152693410974：contract 50/50、P03 9/9。
- AI-UX 原始 Artifact：Windows 16902194791（sha256 bf867afb759156f82f1bff2a7adb390b14de6963baa36685077d9910bf7a21cb），Ubuntu 16903350450（sha256 c6f4e85d26e8cc982193d4b29e6ee99084a081ba7f1be321c06dfcdb24415046）。Windows Artifact 含 P03 四视口截图、assertions.json、消费者清单和 P03 TAP。
- R1 run 49586952049 最终 attempt 2：11/11 Jobs SUCCESS。P0 job 152697580652 为 3434 total / 3431 pass / 0 fail / 2 skipped / 1 TODO；Windows AI job 152697576423 为 160/160、0 fail/skip/TODO；Shell build、managed AI browser、WorkBench 浏览器矩阵均 SUCCESS。managed-browser job 152697442000 的 B01–B13 全部 PASS。
- R1 managed-layout-166 job 152697446488：真实 Host P03-07、P02-08、M05b、M06 均 PASS。P03-07 在 dirty 文档下保存导航偏好并恢复默认，编辑器字节、dirty 状态、pane groups、project-workspace DOM 保持不变，额外 /api/edit 与 /api/save 为 0。
- R1 首次 attempt 的 managed-browser job 152693411269 曾在 B05 等待回复时失败；原始 Artifact 16904250099（sha256 1f186caffd4f171a666901f33ef430b6ea5596c0b6db48c7025c6f35806aded8）保留。其网络记录显示 request 6320.1245 的 /api/extensions/ai/turn-capabilities 触发 net::ERR_NO_BUFFER_SPACE，无 HTTP response；此前 run 49583429721 同一 managed AI 浏览器 B01–B13 全 PASS。仅重跑失败 Job，attempt 2 B01–B13 全 PASS，成功 Artifact 16905015779（sha256 9f93da7d53c5eea72324d7668c7fecddac02115dfa9aa8276f9a56c2d20f21d2）。首次失败未覆盖，未修改 AI 代码或放宽断言，按 runner 网络资源瞬时失败记录。
- review submissions 0、inline review threads 0；PR mergeable=true、仍 Open/Draft。终审结论：PAGE-PLUGIN-03-FINAL PASS，未发现剩余阻断项；建议在用户明确批准后合并 PR #51。当前 main 未修改，未合并、未发布、DSH off。