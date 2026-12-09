# REL-FINAL-04A — 只读真实证据与受控执行边界

父基线 57f302ab4784637ece69514f31a7c2f80c6d6169。03B-2 三套 CI 48346202384/48346202365/48346202396 首次 15/15 Job 成功，PG01–25 25/25，安全 11/11，P0 2823 pass/0 fail/2 skip/1 todo，AI 136/136，REL 基础 10/10、真实构建 3/3。最后 Job 148453860319 原始日志已复核。

证据与批准分离：verifyPromotionEvidence 独立核验 GitHub 真实字段，只返回 EVIDENCE_VERIFIED_NOT_APPROVAL。CI 使用 actions:read / contents:read token 在固定已完成父候选上实际发起 GET，校验分支、快进关系、3 runs、15 jobs、关键步骤，前后 ref 不变。无用户批准、无写操作。父证据不能代替新候选测试。原 PG 断言保持。新 executor 另要求完整执行批准（repo, SHA, branch, target, expected old SHA, decision, reference），每次重新核验 admission 并要求新执行与 live CI step 成功；不信任调用方缓存的 admission。shell-build 的实际构建步骤成为必需。

PE01–12 使用 mkdtemp 临时 bare Git 仓库真实对象和 git update-ref --stdin 事务，同时 verify candidate 和 expected-old target、先检查快进；竞态、错误批准、缺失证据、未知写结果、readback 故障不得重试或谎报成功。执行器只定义可信原子 CAS 适配器契约，未提供正式远端写适配器或可直接发布 CLI；本地事务只在测试中运行。GitHub REST PATCH ref 不提供原子 expected-old 保证，不能以 GET 后 PATCH 冒充 CAS。远端受控执行和仓库保护/权限、stable 初建、真实用户批准属于后续发布门禁，HOLD。不能保证恶意同权限调用者不会绕过，审批引用并非签名。所有 CI 原始日志和退出码保留，不修改 main/preview/stable、不启用 DSH。04B ACL 及 04C 历史 TODO 待独立执行。
