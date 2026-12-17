# PAGE-PLUGIN-09 — 独立集成审计与交付候选

已批准代码基线 main `951c67041547051109283b2d8c8e197ec0cae1d3`（PR #64 merge；与获准候选 835af49365469e8345638a91a22146e124616674 零文件差异）。09-A/B/C 集成审计基于此固定代码，09-D 同步文档。09-FINAL 需复核文档候选 diff、实际触发 CI 并申请合并。版本 V0.1.5-rc.1；正式发布 HOLD、DSH 关闭、V0.2 暂停。

## 1. 架构与被替代路径
- App.tsx 是可信 composition root，注入 DiagnosticCenter、TrashPanel、ProjectWorkbenchPage、PluginPanel 的 render port；ShellLayout.tsx 51 行负责统一导航、保留 workbench 宿主与独立页 host，业务不是主程序硬编码分支。受保护 projects/plugins 使用已有最小恢复入口。PrimaryPageContent.tsx 共用页面 frame / boundary；RetainedPrimaryPageContent 共用边界，不复制业务。固定 SHA 读取旧 components/WorkbenchSectionPage.tsx 返回 404；现行 ShellLayout 无该 import。历史文档/测试对旧路径的否定断言保留，不因搜索历史引用删除证据。
- ProjectWorkbenchPage.tsx 只取一次 useWorkbenchRegionPanels() 并给两个 Dock 传 regionBinding。Registry 的 collectWorkbenchRegionFacts() 是共享完整投放计算；目录 UI 只投影 pluginCatalogFacts；旧 bottomPanels() cap4 是明确兼容路径，不是待删除的重复功能。保留业务 owner、唯一 pluginId、精确 placement tuple 与启停 guard。不得把目录展示当作授权。08 的三套测试 47 个用例原样转入 suites，旧 RED 历史 SHA 保留。没有发现上述审核范围内需新增生产修复的缺陷；不宣称仓库所有代码均无重复。
- S1/L1：V1 四 core key、任意普通插件路由 reload 回 projects、工作台 retained，其他页面视图可卸载；原 owner 保持业务/草稿；既有全局偏好与 verified workspace-scoped layout 分离。无新增持久化或权限系统。08 原始证据见 ../page-plugin-08/pre.md、green.md、verify.md。

## 2. 主线固定代码证据（2026-12-17）
| Workflow | Run | Jobs |
|---|---:|---:|
| R1 full | 49962352758 | 11/11 |
| PAGE-PLUGIN-05B real Host | 49962352808 | 1/1 |
| DOC focused | 49962352841 | 2/2 |
| DOC native | 49962352795 | 1/1 |
| MR3 | 49962352785 | 1/1 |
| AI provider settings | 49962352745 | 1/1 |
| developer launcher | 49962352781 | 1/1 |
| REL-01 | 49962352836 | 2/2 |
| REL-FINAL-03A | 49962352806 | 2/2 |

9/9 workflow、22/22 Jobs。全部 Job 状态已查；相关核心原始日志已读，未独立解包全部 Artifact。P0 154000440506：255 suites / 3528 tests / 3525 pass / 0 fail / 2 inherited skip / 1 TODO。真实 Chrome 165 job 154000440615：15/15，P08 accepted/rejected 同源，旧 cap 控制保持。真实 Host 166 job 154000440454：23/23；M04/M05 A/B identity scope、M05b native pointer hit=true/dialog open/one entry/focus in dialog、P06A retained dirty、TR05/06 no replay、DG01 no mutation。该 Job 的 Browser167 独立恢复步骤实际运行：MR3-01—06 6/6 exit0，报告 SHA 等于 main；真实输入、第二同源页面 marker-only、跨页 dirty 标记、实际 save 只消费对应标记、迟到旧页不得复活、reload 保留 warning，不承诺正文恢复。其他五个 matrix job 的非适用 marker step 跳过，未算通过。
独立 05B job 154000440426：exact checkout 等于 main，264/264 契约（0 skip/TODO）、独立真实 Shell/Host/NTFS/Chrome 23/23 exit0。Provider settings 154000439690：B01—13 13/13，B03 PASS；实际 launcher strict/personal restart 及 native vault recovery PASS。前次 main B03 failure run 49953763521 job 153971780228 保留，同 SHA rerun 153977384575 PASS；根因未确定，非修复宣称。合并前 08 固定候选 8/8 workflow / 23/23 Jobs，Windows/Ubuntu 47/47；原 P08 RED 49959106479 Windows 153989659638 / artifact 17073086908 保留。

## 3. 退出边界及交付
- 09-A/B/C 对已审查代码与自动化证据通过；09-D 更新 README、00/40/43、75、80 进度与 docs index，不修改业务代码、CI、版本、权限、DSH 或发布引用。不重写历史报告。09-FINAL 单独复核文档候选并批准合并；文档-only 后续 SHA 不冒称已完成完整运行，代码证据引用上述固定 SHA。
- 用户本机 Windows 开发模式更新：原目录保存文件/AI 草稿，正常关闭 Host；git status --short、git rev-parse HEAD、git fetch origin main，核对当前固定代码 SHA，按 75 的锁定依赖与原启动参数启动；npm run dev 或 dev:ai 二选一。不强制重置、不删除 Store/锁/凭据、不代管用户启动。
- 自动化不等于所有页面组合完整 Host 进程重启、物理 IME、穷尽监听器泄漏、正式安装或真实供应商计费验收。用户本机测试可并行，异常以脱敏现象/预期/固定 SHA 记录。无条件新增测试/存储机制不是退出要求。正式发布 HOLD，preview/stable 不推进。
- 原排期 00—08 已合并，09 文档候选待 FINAL；随后 TERMINAL-PRE 查重/PTY/授权/进程生命周期与 Windows 依赖验证，独立手动终端插件再实施。V0.1 使用反馈及冻结，V0.2 AI 协作暂停；不提前启用 DSH/AI Shell。
