# REL-FINAL-04C — 隔离期未保存标记审计与最小提示修复

父基线 a5d32841f71334aa33a406a5e62ee815a4fb3b43。04B-R2 三套 CI 48353364435/48353364431/48353364414 首次 15/15 Job 通过。ACL-01–08、ACL_BASELINE_ROUNDTRIP_VERIFIED、ACL_CLEANUP_VERIFIED 原始日志 Job 148479727427 全部成立，真实 EPERM；AI 136/136、Chrome 5/5、真实构建 3/3（148479727190）；首次失败及 R1 证据保留。

## 实际调用链与边界

DocumentActionsContext.tsx L1417–1496：markPort/marksNoticeGate、createWorkspaceAutosave marks 回调、writeMarksIfAllowed、NOTICE；workspace-persistence.ts L659–759：strict V1 write gate、marks before snapshot、V1 独立结果。unsaved-marks.ts L720–789：隔离、未知或损坏 moving 全拒绝；L1117–1206：修复必须先旁置损坏原文、重建空日志，明确不自动解除隔离。Suite129 D4 原有零写契约、F1 TODO（R7 0c 单调写，依赖 TASK-1/TASK-7）均保留。DocumentActionsContext.tsx L2394–2520 的 saveTab 经 syncDraftForSave/runSaveFlow/client.saveDocument，不调用标记存储。当前读侧 createWorkspaceStore/readLastSnapshot（workspace-persistence.ts L504–574）及 workspace-restore.ts L798 仍由 V1 快照驱动，独立 mark 记录保留不等于已接通启动恢复；不把独立标记或 UI 提示冒充正文草稿。未发现已审查主调用链存在自动 repairJournal/解除隔离入口，不能据此断言全仓库不存在其它调用。异常可达性由注入真实损坏持久化数据后调用生产函数证明；不是实际浏览器中自然发生故障的复现。

## 变动和新测试

只改 guarded/transaction-conflict 的提示，说明未保存提示可能不完整、先保存正文、不得依赖重启恢复未保存内容。追加 Suite130 Q04C-01–06，覆盖损坏 journal 可达、真实 repair 原语及不解除隔离、原记录/指针/日志逐字节保护、V1 不可写时 notice 与旧快照保护、正常 V1 读写、真实 DocumentService/Provider 磁盘保存、健康对照及当前 V1 读侧边界。使用现有 MemStorage/Host 测试夹具与生产 autosave/writer/store/notice；磁盘正文用隔离 Harness。原测试断言与 TODO 不改，P0 自动收录新增 6 项；三套 CI 固定新 SHA。

## 未关闭的功能契约 / RELEASE HOLD

0c 单调写与完整迁移/解除隔离未实现，历史 D4 全拒绝优先，避免仓促放开导致删除/覆盖。当前提示缓解误导，不修复独立标记启动读取缺口。Q04C-06 明确记录现状，不是将缺口认定为合格；须在下一独立任务核验严格布局门禁场景中独立标记读侧可用性，并决定最小接线与迁移契约（或由产品负责人明确接受异常场景降级且安全验收成立）。未经复审不得关闭 TODO 或宣称草稿恢复。真实跨窗口竞争、浏览器用户感知和启动读侧仍需验收；本轮不自动删除隔离样本、不改迁移协议、不改正文保存路径。main/preview/stable 不动，DSH 关闭。待新 CI 原始结果。
