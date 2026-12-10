# FIX-02A-R1-FOLLOWUP · 收口补记

状态：IMPLEMENTED / VALIDATION_NOT_RUN。基线 eb5f11dfc3ccc3b8d9d4c41b4dd87554d8a93ed3；基于原 PR #2，不启动 FIX-02B。

- T1-01 所有 marker 身份对照使用 bigint dev:ino，去掉残留 number inode 对照。
- T1-02 指纹包含根、全部普通目录/文件的精确身份及元数据、文件 SHA-256；拒绝特殊对象，排除 atime。断言 ERR_TRASH_UNAVAILABLE、源文件仍在、前后状态相同、无残留临时文件以及 beforeOwnWriteRename 调用数为零。前后状态与钩子证据不等价于无任何瞬时写入。
- T1-04 注释限定到真实夹具，不把不同精确身份等同于必然不同的旧版有损字符串。
- Provider 三处注释明确旧版文本碰撞风险、同卷 rename 与复制/跨卷移动的区别，不声称恢复路径已具备精确匹配。仅注释调整。
- 静态检查：逐项逆替换得到上一提交的两个文件原文；不代表编译或运行已通过。
- 历史报告保留，不改旧日志。P01 失败面、P01b T2-02 先行失败路径、P05 存活原因以及管道退出码须在本地验证时核对原日志和新探针结果后单独勘误。P05 不等于无法构造确定性注入。
- 当前两次独立 CI 分支 Windows 全量任务已取消，不能充当本提交的验证证据。
- 未执行 Suite 141/90、typecheck、build 或 P0。需 Workbuddy 对本次最终 SHA 运行验证。历史有损身份匹配、marker 兼容切换留 FIX-02B；不自动认领或覆盖原记录。
