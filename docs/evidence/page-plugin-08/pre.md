# PAGE-PLUGIN-08-PRE — 状态恢复与生命周期查重及最小修复边界

状态：PRE 源码调查完成；RED/GREEN 未执行；main 合并后 AI 浏览器门禁 HOLD。
基线：24cefa685731d3244f033ed315c972fdcd0bd7d0（PR #63 Merge Commit，测试契约修复，无生产代码变化）。
依据：docs/80 的原始 08/09 排期、S1/L1/F1/C1，docs/56、83、87、88。V0.2 暂停；Terminal 单列 V0.1 需求，未授权提前实施。

## 1. main 门禁
固定 SHA push 首轮 8 套实际触发工作流，7 PASS；AI provider settings run 49953763521 job 153971780228，Real browser plugin regression B03: empty composer must fit compact one-row controls。B01/B02 PASS，native/launcher contracts PASS。首次失败保留 artifacts 17071755089 / 17070614177（已列出，未解包）。同一 run 仅失败 job 复验已请求成功；不等同根因消失。若重现，独立定位布局、字体、视口、测量时序；不放宽阈值、不改业务碰运气。PR #63 无生产改动，不据此断言偶发。08 PRE 文档可独立完成；08 实现和合并收口前重新核验该门禁。PAGE-PLUGIN-05B workflow 有 paths 过滤，本轮未触发，不声称其在本 SHA 通过；09 完整验收必须覆盖。

## 2. 查重结果
| 责任方 | 证据 | 决定 |
|---|---|---|
| V1 workspace snapshot | state/workspace-persistence.ts: NAV_KEYS 四项、persistableNavKey、validateUi、workspaceKey readSnapshot；190 P03，257 R06 | REUSE；不改 V1 字节和导航兼容 |
| 页面路由/保留 | capabilities/primary-pages.ts、ShellLayout.tsx 25–26/42–47，257 R03/R08/R09、255 diagnostics | REUSE；普通页面失效回 projects，受保护 canonical recovery 按已有规则 |
| Side Dock | layout/use-side-dock-layout.ts、165 I01–I08（同 key ABA、异 workspace、hold、无隐式写入） | REUSE；跨运行组合验证，不另建控制器 |
| Bottom Dock | BottomDock.tsx、workbench-preferences.ts，172 WB-PREF-07/08、258 R09/R10 | REUSE；现有全局 presentation 偏好不是 workspace scoped 数据；不擅自迁移作用域 |
| 插件启停和目录视图 | workbench-preferences.ts 既有 allowlist、190 P07、172 01–05/10–11 | REUSE；全局偏好保持，不增加第二份开关 |
| 生命周期 | Registry.setEnabled/Runtime guards、保留 workbench、独立页卸载、258 R08/R10 | REUSE；结合既有真实浏览器夹具验证，不重造运行时 |
| 目录投放 | registry.ts workbenchRegionPanels 与 pluginCatalogFacts；258 R04/R06 | EXTEND 最小修复，见第3节 |
| 回归收编 | tests/run-all.ts 只枚举 tests/suites/*.test.ts；ai-ux-01-profile-navigation.yml 显式运行 red 文件 | EXTEND 测试覆盖，见第4节 |

## 3. 已确认缺陷：同一事实两次投影，目录提前截断
registry.ts 现有 workbenchRegionPanels() 收集 collectBottomPanels(runtime,'page-region')，pluginCatalogFacts() 却调用默认 collectBottomPanels(runtime)。bottom-panels.ts 默认 legacy 在投影前 slice(0,4)，page-region 模式保留所有候选。258 R04 已验证全量候选、显式 order、容量；R06 验证其他页面独立。因此有 >4 active owner、不同目标或 explicit placement order 时目录可漏报已接受位置；目前内置仅一个 bottom provider，不声称已在用户机器复现。
RED：复用真实 runtime + 258 R04/R06 fixture 设计，至少五个合法 provider、跨目标或排序使第5个被 region 接受，比较真实 mount allocation 与 catalog facts 投影，验证 cap4 仍按目标实施；保留 legacy cap4 正对照。禁止仅复制默认参数后断言常量。若 Registry TSX 无法 Node 导入，使用已有浏览器 registry 夹具验证实际消费者，并用纯投影契约定位。
GREEN：共享唯一 region snapshot 生产计算（pages/regions/projection 同一来源），legacy bottomPanels() 不改；不得在目录新增 allocation/排序。预算 Registry 内最小共享 helper/接线，优先不新增生产文件。若纯 helper 必要，单独说明；不扩大容量、不改变 render 或权限。

## 4. 已确认覆盖缺口：已验收测试仍在 red
253-primary-navigation.red.ts 9；256-trash-page.red.ts 12；259-plugin-catalog-hierarchy.test.ts 26，合计47。均为此前验收内容，不是新增业务。迁入 tests/suites/ 对应 *.test.ts，历史 RED 由 Git SHA 保留；更新所有现行调用（已定位 ai-ux workflow；在固定 checkout git grep 核验全部消费者），不得复制套件/删除负对照。旧 P0 3481；仅迁入后预期3528（3478+47=3525 pass，0 fail，2 inherited skip，1 TODO），新08用例另行计数并核对 runner inventory。先验证原文件和目标文件不存在冲突。旧证据文档原路径作为历史不改写。

## 5. 08 按实际缺口实施
08-RED：第3节失败证据及第4节覆盖 inventory；优先原测试夹具/真实 Host Chrome；先检查现有 190/165/166/172/252–259 和实际 browser tests，已有断言不重复写。
08-GREEN：统一投放来源，迁入3套；仅修复 RED 证明的缺陷。保持 S1 全局偏好/工作区状态各自 scope，不为排期强行创建新持久化字段。
08-VERIFY：组合验证 A/B workspace 隔离、同 key ABA、重启后普通插件路由回 projects、四 core alias 兼容、protected manager/workbench recovery、停用/缺失无自动复活、卸载订阅/监听器清理、dirty 拒绝后原路由偏好和草稿不变、全局显示偏好保持、无隐式 save。若既有测试已经充分覆盖则记录 exact cases + 原始证据，不重复实现；真实 Host/Chrome 验证必要组合，不能用静态源码假装运行结果。明确本机人工未验。
08-FINAL：固定 SHA、P0、相关分支矩阵和完整 main 门禁、diff 预算、无新增 skip/TODO，独立审计后申请合并。
09：沿 docs/80 原编号进行独立集成复审与交付，不预设新增功能；Terminal PRE 在页面/区域生命周期基础稳定后，另立真实 PTY/授权契约。
本 PRE 只提交文档；不修改产品、CI、main、发布通道或 DSH，不启用 AI 执行终端。
