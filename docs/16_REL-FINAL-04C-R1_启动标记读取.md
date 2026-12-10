# REL-FINAL-04C-R1 — 独立未保存标记启动读取（有 V1 的 A/B 分支）

父基线 740e2d410200945322ede3e320d332c722177bf1：04C 三套首次 CI 48354892155 / 48354892272 / 48354892416，15/15 Job SUCCESS，Q04C-01–06 6/6，P0 2829 pass / 0 fail / 2 skip / 1 todo，ACL 8/8，PG25/25、PE12/12、真实构建 3/3。夜间自动任务结束但未产生后续提交。

依据历史 mark-channel-design.md §5.1–5.3 / TASK-4/5，先实现有 V1 的 A/B 分支，Provider 将独立 marksStorage 注入真实 Restorer；只在 Host 返回当前有效 workspaceKey 后读该 key，绝不以旧 V1 或全局指针认领其它 key。A 保持原 V1 索引、dirty flag 只增不减、marker-only 只追加提示，不打开文件、不回收其 Host View；既有 V1 abandoned 仍按原契约回收。B 保持 ui-only 报告和原句，额外按当前 key 采纳提示，不污染旧 V1 批次。carry 不展示，模式不适配的记录留给既有保留账；所有采纳的合法身份在内存持有，不提前截断。四态读取明确不可确认而非虚假空。读侧不写持久化，不解除隔离，不认领迁移链；正文保存与恢复未变。原 Q04C-06 V1-only reader 契约保留。

Suite130 MR1-01–05 真实 Restorer 与 Writer 组合验证（MemStorage / 模拟 Host 连接，非真实浏览器）：同 key 合并、marker-only no-open/no-reclaim、首轮自动写保留；mismatch 当前 key 独立采纳；错误身份拒绝；Host 不可用；隔离中只读与守卫。原断言、TODO 及 ACL 测试不修改。CI 待真实验收。

限制：这只是 A/B 最小接线，不是完整 TASK-4/5/6/7 闭环。C 无 V1 的独立指针提示需 Host 只读探测；不得据此切换模式或认领其它 key。正常启动匹配后的独立标记消费/清理、真实布局严格门禁浏览器重启、跨窗口竞争、未完成迁移与单调写协议仍须专项，原 TODO 及发布 HOLD 保留。下一步补充实际严格布局门禁与 C 分支，并审计首轮写保护/消费语义；不提前发布、不改 main/preview/stable、不启用 DSH。
