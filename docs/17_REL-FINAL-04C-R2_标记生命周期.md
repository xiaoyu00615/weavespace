# REL-FINAL-04C-R2 — 无 V1 启动、首次写保护及确认消费

父基线 90e942f532661097489f3d61d88488cbea57e646，三套首次 CI 48437090972/48437091155/48437091024 15/15 Job，MR1-01–05 5/5，P0 2834 pass 0 fail 2 skip 1 todo；ACL 8/8，PG25/25 PE12/12、真实 API、构建 3/3。

C 分支仅在有效独立指针存在时调用只读 Host workspaceIdentity，前后校验指针原文、代次、生命周期、模式，真实 Host key 等于指针 key 才读自身记录并持有；不 connectLive、不切换 Demo、不打开文件、不 applyUi、不触发 autosave。多项目无 V1 只提示计数，不以指针项目列表作为身份，不授权文件请求。不实现迁移链认领。

生产 Writer 显式 retainStoredMarks：未认领的旧 marks 与历史来源并集，旧 carry 维持；invalid/txn-owned 记录拒绝，写前同键原文检查。既有独立 Writer 测试契约不改，生产调用必须打开该保护。V1 carryOver 按当前 workspaceKey 过滤，避免切换后跨 key 结转。确认消费独立模块：操作前抓 raw receipt，显式新开 CLEAN 或真实 COMMITTED + Core dirty=false + 版本结果才在 Provider 复验 key/epoch/revision/lifecycle/current clean/gate/identity，后台恢复不消费；仅清精确 projectId/path，保留 carry 和其它 key，损坏/隔离/未完成事务/txn-owned/stale 拒绝，确认成功才移除同 key 内存提示及 pending/unclaimed dirty flag，保留布局条目。清最后一条仅清自己的指针，外部 key 指针不改。失败保留提示，正文结果不变。

新增 MR2-01–06 真实纯模块组合测试，现有套件不删断言。限制：localStorage 没有跨窗口 CAS；raw 校验只防可观测变化，不能证明跨进程原子性。未实现完整 TASK-7 迁移、0c、自动解除隔离、阻塞期消费队列；守卫拒绝时保守保留。旧 V1 冻结的 dirty flag 可能在重启时再次提示，即使独立记录消费成功；尚需独立浏览器严格门禁重启与消费语义复审，不宣称完整闭环。No-V1 的迁移链认领也未实施。需继续实测 UI/Host 和跨窗口边界。正式 RELEASE HOLD；main/preview/stable 不动，DSH 关闭。
