# AUTH-04B 独立 Windows 沙盒验收（AUTH-04B1 + AUTH-04B2）

验收提交：`5f961d587a0ee29a5cb4304c4c094cbc89d5d3ee`（分支 `wip/auth-04b2-desktop-runner`，父提交 `a080ffe2a255ccbce88f2dd2d569c8be0f990b90`）。
环境：Windows Sandbox（一次性干净 Windows 11 x64 账户，交互桌面，网络已禁用，非 CI），OS `10.0.26100.0` / build `26100`，Node `22.23.5`，npm `10.9.9`，Windows PowerShell `5.1.26100.10248`，便携 Git `2.56.1.windows.2`。
测试源：由 `weavespace-auth-sandbox-bundle` 映射进沙盒的干净单分支副本（含 `.git`、gitignore 覆盖的 `node_modules` 与在宿主用固定 Node/MSVC 从同一源码构建的 `ai_credential_vault.node`）；运行器核对 `HEAD=5f961d58…` 且 `git status --porcelain=v1 --untracked-files=all` 为空。不接触日常仓库、真实项目或真实 Provider 密钥。

## 1. AUTH-04B1 原生凭据收据预检（PASS）

同一份日志脚本先跑模拟收据对照，再以 `WEAVESPACE_AUTH04_NATIVE_RECEIPT=1` 跑真实 Windows Credential Manager 收据（每个用例独立随机 target，测试结束删除并读回为空）：

| 阶段 | 结果 | 退出码 | 跳过/TODO |
|---|---|---|---|
| 模拟对照（`AUTH04-REC`） | 5/5 pass，0 fail | 0 | 0 |
| 原生收据（`AUTH04-NATIVE-CI`） | 5/5 pass，0 fail | 0 | 0 |

五个点位：before-receipt、after-receipt、after-verified、unreadable、missing 均符合预期。原始日志：[AUTH04B1-preflight-5f961d58.log](AUTH04B1-preflight-5f961d58.log)。
同脚本在父提交 `a080ffe2` 上也曾 5/5 + 5/5 通过（沙盒首轮日志，未入库；本页以 `5f961d58` 复跑为准）。

## 2. AUTH-04B2 桌面批准人工试验（operator-completed，7/7）

运行器：`tests/acceptance/fixtures/auth-04b2-desktop-runner.mjs --desktop-evaluation 5f961d58…`，测试者本人输入 `TEST-ONLY`，逐项按提示操作弹窗并在亲眼确认后输入 `y`。证据 JSON（运行器生成，已剔除子进程原始输出与路径）：[AUTH04B2-desktop-evaluation-5f961d58.json](AUTH04B2-desktop-evaluation-5f961d58.json)。

| 用例 | 测试者动作 | decision / result | receiptChanged | commitWrites | grantExists | 记录 |
|---|---|---|---|---|---|---|
| allow-grant | 点「确认此操作」 | approved / committed | true | 1 | true | operator-observed |
| allow-revoke | 点「确认此操作」 | approved / committed | true | 1 | false | operator-observed |
| reject | 点「拒绝」 | declined / denied | false | 0 | false | operator-observed |
| close | 点右上角 × | declined / denied | false | 0 | true | operator-observed |
| timeout | 不操作等 60 s 超时关闭 | timeout / denied | false | 0 | false | operator-observed |
| unavailable | 无弹窗（无效输入对照） | unavailable / denied | false | 0 | true | operator-observed |
| disconnect | 不操作等约 8 s 调用方取消 | declined / denied | false | 0 | false | operator-observed |

时间：`2026-12-19T03:15:13Z`–`03:18:29Z`（约 3 分 16 秒，包含 timeout 的 60 秒等待）。七项均未触发后续未运行路径，`status=operator-completed`。
说明：该 JSON 是“测试者逐项确认 + 运行器校验子进程返回字段与预期一致”的记录，不单独构成视觉证据；`disconnect` 是调用方取消（AbortSignal），不是 RDP 断线；`timeout` 是审批 transport 的 60 秒超时，不是断电测试。

## 3. 首败与真实产品缺陷（保留）

- 首轮（`a080ffe2`）在 `allow-grant` 即 `fixture-failed`：子进程 exit 1、耗时约 60 秒超时后断言不符。原始记录：[AUTH04B2-first-attempt-a080ffe2.json](AUTH04B2-first-attempt-a080ffe2.json)。
- 沙盒内诊断（`form-probe`，同一份 WinForms 窗）：
  - A：`powershell.exe -File`（可见控制台）→ `form-shown`，测试者看到窗体；
  - B：`execFile(..., windowsHide:true)` + `-EncodedCommand` → `form-shown`，测试者**看不到**窗体；
  - C：同样参数但 `windowsHide:false` → `form-shown`，测试者看到窗体。
- 根因：Node/Windows 在 `windowsHide:true` 时以 `SW_HIDE` 启动子进程，WinForms 首个窗体随之不可见（即使设了 `TopMost`）；`windowsHide:false` 才可见。`-EncodedCommand` + stdin 读取本身正常。
- 影响生产代码：`apps/server/src/ai-provider-native-approval.ts` 与 `apps/server/src/ai-catalog-approval.ts` 都使用 `windowsHide:true`，导致真实交互批准窗不可见、只能超时拒绝。修复提交 `5f961d58`：
  - 两处传输改为 `windowsHide:false`；
  - 测试专用项目授权弹窗补 `TopMost`（与生产批准脚本一致）；
  - 新增契约断言（先红后绿）：`tests/acceptance/auth-04b2-project-dialog.test.mjs` 10/10、`tests/native/ai-provider-approval-process.test.mjs` 2/2 本地通过。
- 同提交 GitHub CI：[Run 50436118118](https://github.com/xiaoyu00615/weavespace/actions/runs/50436118118) 两个矩阵 Job 均 success：`contract (ubuntu-latest)`（job 155621058512）、`contract (windows-latest)`（job 155621058659）。

## 4. 结论与边界

- AUTH-04B1 原生收据预检在 `5f961d58` 上 PASS（模拟 5/5 + 原生 5/5）。
- AUTH-04B2 桌面批准七项在 `5f961d58` 上由测试者逐项确认完成（7/7 operator-observed）。
- 边界：仅 Windows 11 x64 build 26100 的 Windows Sandbox（一次性干净账户/桌面，但仍是本机虚拟化环境）；单测试者、单合成项目、无真实 Provider 密钥、无真实工作区；其他声明支持的 Windows 构建未复验。
- 生产写入仍不开放：AUTH-03 生产接线（development 门禁、锁/根/版本复核、审批重新核对、撤销在途拒绝、设置页可写 UI）与 AUTH-04 剩余项（旧 CLI/原权限负对照、真实 Chrome UI、重启恢复）未完成前，保持只读与 HOLD。main 未改动，DSH 关闭，发布 HOLD。
