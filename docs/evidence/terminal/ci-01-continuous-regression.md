# CI-01 持续回归契约

基线 81b0e55b522d0b49e264f1b394d0dc66bf426e43。TAKEOVER-06 主线 8/8（B09 首败 Run 51793139540 Job 160118928485；Attempt 2 Job 160123046444 通过 B01–B13，根因未确认，列 TEST-03）。

PRE：复用 terminal-04-ui.yml 与 T9 静态测试。保守覆盖 apps/plugins/packages/contracts/config/tools/tests、根锁文件和构建配置、工作流本身、终端证据（静态测试读取）。普通文档不触发。历史分支仍保留，但 push 路径过滤同样适用；手动触发不受路径限制。GitHub 原生路径过滤有差异文件数量限制，暂不设置为全局 required check。

RED：基线工作流文本静态检查 CI01-01–05 FAIL，CI01-06–10 PASS。此为实际文本检查，不是远程 Node TAP。新增 T9 契约在 GREEN 工作流中执行，保留原断言。

后续：CI-01 VERIFY/FINAL → SEC-ASYNC-01 → SEC-DSH-01 → TEST-01/02/03 → AUTH-PRE/02/03/04 → UX-FIX → 候选 REFACTOR/TERM-CAPACITY → V01-FINAL；ACCEPT-01 可并行，V02-PRE 暂停。默认关闭终端与 DSH，不发布。

VERIFY 首败：Run 51796232886 / Job 160128809660 / Artifact 17853071758；T9 5/6，CI01 missing event: push。基线同一 YAML 的 LF 输入通过事件识别、CRLF 输入失败、归一化后通过；Windows checkout 换行是可复现解释（未直接读取 runner 文件字节）。R1 仅归一化测试输入并同时验证 LF/CRLF，不修改工作流或生产代码，不降低断言。完整 CI 待复验。

## TAKEOVER-07 / CI-01 VERIFY 与 FINAL 补记（2026-12-26）

核验基线：`70a94846247cf3494b0c0cdea34e8d2365890e7c`（PR #75 合并后 main）。主线 9/9 push 工作流通过；AI Chat R1 Run 51879280593 复测 11/11 Jobs、Browser 166 23/23。CP10 首败 Job 160394606453、Artifact 17885175908 保留，复测 Job 160440203571 通过；根因未确认，诊断 PR #76 不合并，复发再调查。

CI-01：Terminal Run 51879280648 / Job 160394600927 成功；原始日志 `ok 6 - CI01 continuous terminal regression triggers cover shared code and exclude ordinary docs`。源码 `tests/spikes/terminal/ui/t9-final-audit-static.test.mjs` 保留五项 T9 测试，CI01 对原始文本、LF、CRLF 分别检查，归一化后精确核验 push/PR 的 12 项路径、main、手动触发、固定 SHA checkout、原生 launcher 构建及 artifact 上传契约。既有 `.github/workflows/terminal-04-ui.yml` 复用，不新增工作流。

限制：静态文本检查不是 GitHub 路径过滤引擎的端到端验证；原生差异文件数量限制仍在，不设为全局 required check。历史首败及 TEST-03 风险不删除。接管原始任务契约未完整恢复，本次仅确认可核验基线与 CI-01 证据。本文补记仅文档，待 PR CI 与合并审批；后续 SEC-ASYNC-01，沿用上文排期。终端默认关闭、DSH 关闭、不发布、不进入 V0.2。
