# REL-FINAL-04C-R3 — 真实浏览器严格布局、消费与跨窗口回归

父基线 5e333c9d680a7af1dbd37598ed4a965dfd27a750 三套首次 CI 48439207161/48439207276/48439207133 15/15 Job SUCCESS；MR2-01–06 6/6，P0 2840 pass/0 fail/2 skip/1 todo，ACL-01–08 PASS，PG25/25、PE12/12、实际版本构建3/3。Job 148786055892、148786055872、148786055245、148786056397 原始日志复核。

本轮先建立独立真实浏览器验收（不是先猜测修复生产）：Windows CI 既有 canonical TEMP、真实 Managed Multi Host、真实 Shell Vite、独立 Chrome CDP profile、两个不同 CDP target 同源共享 localStorage。保留 166 和全部原有断言；新增同 job 必跑步骤，避免改变历史发布 job 集合。浏览器 167：MR3-01 实际一组多标签、真实输入、V1 逐字节冻结、独立 mark、未写盘；02 第二页面真实启动，marker-only 不自动打开，提示正文未持久化；03 B 实际编辑、新记录由 B 自身 setItem 产生、A/B 两份标记共存；04 A 真实保存和磁盘验证、精确消费，保留 B；05 B 陈旧内存随新编辑写回，禁止已消费标记复活；06 实际 reload 验证剩余提示。原始事件、每页独立写日志、请求响应、截图、首个失败退出保留。只写临时 notes.md；README/doc.md 控制不得写盘；失败即停，后续阶段未执行不算通过。该浏览器使用实际 DOM/CDP，不是物理键盘/本机用户验收。无跨窗口 CAS 保证，不能用本次测试证明所有竞态；历史 0c 与迁移仍未实现。若首个 RED 为陈旧内存复活，下一轮先保留真实证据再最小修复；不得改成允许复活。正式发布 HOLD，main/preview/stable 不变，DSH 禁用。

## R3-FIX 首次真实 RED 与最小修复

固定 SHA e99a251e546c302a754cac7111d9f80c3ac576d2，首次 Run 48441223189 / Job 148793126547 / Attempt 1，MR3-01–04 PASS，MR3-05 FAIL（true !== false，consumed note must not be resurrected by stale page memory），MR3-06 未执行，browser167-native=2。保留原始日志与原始提交；artifact 16350749476（存在，未下载/复核二进制哈希）。P0 2840 pass/0 fail/2 skip/1 todo，ACL/PG/PE 均 PASS；查询时另外三 Job 尚运行。真实保存已证明，失败是 B 页旧内存重新并入已消费 notes.md。

根因：生产 Writer 保留 stored.marks 的同时无来源区分地并入历史 hints/carry。修复：Restorer 按真实 workspaceKey 记录已验证磁盘身份基线（读取 present 或 Writer 记录已确认成功时），runtime port 在调用时获取同 key 基线；最新有效 present record 中缺失的曾持久化历史身份不再重放。新脏编辑优先、从未落盘的 V1-only hints 继续保留、其他 key 不影响。只有记录确认写入成功才原子替换内存、基线及清理对应旧批次 dirty flag，不改变标签布局或正文。原底层隔离/事务/读回门禁全部保留；无效/不可用/txn-owned 拒绝，失败不改内存。新增 MR3F-01–05 覆盖该因果链、真实 dirty 优先、损坏/隔离、整条记录缺失保守保留、配额失败后收敛。原浏览器 167 不改任何字节；重新执行三套 CI。

限制：此修复以有效、完整、非事务占用的 present 记录为权威差集证据，不等同于逐条认证的消费 tombstone；整条记录缺失可能是其他窗口消费最后一条或存储被清理，保守保留提示（可能复活）；跨窗口 CAS、旧 V1 冻结 dirty flag、迁移与 0c 未关闭，仍需最终评估，不能宣称完整并发安全。RELEASE HOLD。
