# REL-FINAL-04B — 真实 Windows ACL 权限拒绝

父基线 d1fead3b74db155b35ba177a6a9239e23dfa573f。04A 三套首次 CI 48348147797 / 48348147929 / 48348147798 均 SUCCESS，15/15 Job；PG25/25、PE12/12、真实 GitHub API EVIDENCE_VERIFIED_NOT_APPROVAL / writesPerformed=0、原安全 11/11。末两 Job 148460894358 AI 136/136 与 148460896114 真实构建 3/3 原日志复核通过。

本轮仅增加真实 Windows ACL 集成测试。测试在 GitHub Actions 明确 opt-in 下使用 RUNNER_TEMP 自建唯一根与 doc.md，当前 runner SID 上增加 ReadData deny，非递归、不提权、不触碰真实用户路径或其他主体权限。先保存 DACL SDDL，验证原始文件和版本，应用后检查真实 ACE、OS readFile EACCES/EPERM、Provider.stat/read ERR_PERMISSION_DENIED、null 和真实版本的条件保存均 FAILED 且权限错误。finally 必须先恢复并读回原 DACL，再清理；恢复失败不可继续递归删除。恢复后逐字节、SHA、Provider 正常读与版本复验。日志 ACL-01–08 / ACL_CLEANUP_VERIFIED；八个阶段为同一个不可跳过的集成用例，非八个独立 TAP test。

原 Suite16 S4R2-08 的历史 SKIP 占位保留，专项通过才可认定补足真实权限证据，不删除 skip 冒充覆盖。原 P0、PG、PE、RED 断言不变，生产代码不变。新增 CI 步骤归入既有 security Job，保留独立 TAP 与退出码；后续最终发布门禁须显式要求 ACL 步骤成功。真实 ACL 尚待首次 CI 验证，若失败保留首次错误并区分 OS 夹具与产品缺陷。main/preview/stable 不动，DSH 关闭，RELEASE HOLD。04C 历史未保存标记 TODO 仍待审计。
