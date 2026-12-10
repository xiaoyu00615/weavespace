# REL-FINAL-03B-2 独立发布批准门禁

父基线 4e88fe1126eadeade1cf2c716b9007cf28bd0363，三套首次 CI 48344098838 / 48344098709 / 48344098573 共 14/14 Job 成功。03A 原五项 RED 全绿，六项对照全绿；REL01–14、Windows 实际构建、P0 2823/0/2/1、AI 136/136、Chrome 5/5 均保持。首次 RED 48343283850 保留。

## 发布侧契约

独立工具 tools/release/publisher-gate.mjs，不接入 Host/Shell/插件或本地更新器。只读 HTTPS GitHub REST，固定仓库 ID、工作流 ID/path、精确候选 SHA 与分支、push event、首次 attempt 成功、完整 Job 集合与关键测试步骤；核验候选及目标分支前后状态和快进关系。当前验证目标只允许 preview/stable，不接受 main；stable 尚不存在时拒绝，首次 stable 创建留到正式交付专门门禁。只读工具输出 ADMITTED_FOR_REVIEWED_PROMOTION 及 expectedTargetHead，不写 Git ref。后续实际发布执行器须在写入前重新运行并使用预期旧 SHA 和非强制更新，首次 stable 创建另行授权。禁止绕过该流程直接推送。

批准由可信发布操作者从独立审计及真实用户明确批准记录获取，输入仅本机可信 JSON（version, repository, candidateSha, candidateBranch, target, runs:{full,updater,security}, review:{sha,decision,reference}, ownerApproval:{sha,decision,reference}）。reference 为可审计出处，不是签名或身份认证；不能自行伪造批准。调用 node tools/release/publisher-gate.mjs --approval <local-file>。可选 WS_PUBLISHER_READ_TOKEN 仅用于 GitHub 只读访问，不传给更新器或前端。真实审批尚未产生，禁止用 CI 夹具当作真实批准。本地控制器/发布操作者、被复审的工作流内容及 GitHub 为信任根。当前仓库没有可见 Ruleset/main 保护；本工具不强制阻止有写权限者绕过，仓库强制保护、实际受控 ref 执行器与首发 stable 初始化必须在 REL-FINAL-04/08/09 闭合，不宣称已具备。历史 P0 SKIP/TODO 仍待判定；未做真实 API 用户验收。

## 验收

PG01 正向、PG02–25 负向/传输/竞争对照使用内存合成批准与 API 证据，不能冒充实际审批或远端发布。新增 Windows Job 使用固定 SHA 和 Node 22.23.5，原 03A 断言、REL 测试和累计 CI 不变。此阶段不实际运行发布命令、不改变 main/preview/stable、不启用 DSH。候选 CI pending。后续新分支必须显式延续三套 workflow 触发与 windows-publisher-gate Job，审批工具要求该 Job 实际成功。
