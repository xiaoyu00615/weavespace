# CI-01 持续回归契约

基线 81b0e55b522d0b49e264f1b394d0dc66bf426e43。TAKEOVER-06 主线 8/8（B09 首败 Run 51793139540 Job 160118928485；Attempt 2 Job 160123046444 通过 B01–B13，根因未确认，列 TEST-03）。

PRE：复用 terminal-04-ui.yml 与 T9 静态测试。保守覆盖 apps/plugins/packages/contracts/config/tools/tests、根锁文件和构建配置、工作流本身、终端证据（静态测试读取）。普通文档不触发。历史分支仍保留，但 push 路径过滤同样适用；手动触发不受路径限制。GitHub 原生路径过滤有差异文件数量限制，暂不设置为全局 required check。

RED：基线工作流文本静态检查 CI01-01–05 FAIL，CI01-06–10 PASS。此为实际文本检查，不是远程 Node TAP。新增 T9 契约在 GREEN 工作流中执行，保留原断言。

后续：CI-01 VERIFY/FINAL → SEC-ASYNC-01 → SEC-DSH-01 → TEST-01/02/03 → AUTH-PRE/02/03/04 → UX-FIX → 候选 REFACTOR/TERM-CAPACITY → V01-FINAL；ACCEPT-01 可并行，V02-PRE 暂停。默认关闭终端与 DSH，不发布。
