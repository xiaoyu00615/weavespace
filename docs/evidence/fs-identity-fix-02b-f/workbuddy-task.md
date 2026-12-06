# FIX-02B-F · WorkBuddy 本机 Windows NTFS 验证任务书

状态：READY_AFTER_HOSTED_WINDOWS_CI_PASS。此任务只在 F 阶段云端 Windows CI 已通过后执行。

## 目标

在用户自己的 Windows 本机执行环境，对 FIX-02B-F 云端已通过的**同一个固定 SHA**做独立验证。WorkBuddy 是本机执行/验证端；GitHub 分支、提交、CI 和版本事实仍以 GitHub 为准。

## 固定目标 SHA

从 F2-HARNESS-REPAIR-R2 分支成功的最终 Windows workflow run 中读取 `head_sha`，将该完整 40 位 SHA 作为 `EXPECTED_SHA`。不要用运行时的分支最新 HEAD 猜测，也不要验证另一个提交。

目标分支：`wip/fs-identity-fix-02b-f2-harness-repair-r2`。

## 执行步骤

1. 在 WorkBuddy 本地仓库只读检查当前状态。确认 `origin` 指向 `xiaoyu00615/weavespace`。
2. 同步目标分支并检出成功 F workflow 的精确 SHA：

   ```powershell
   git fetch origin wip/fs-identity-fix-02b-f2-harness-repair-r2
   git checkout --detach EXPECTED_SHA
   git rev-parse HEAD
   git status --porcelain --untracked-files=all
   ```

3. HEAD 必须逐字等于 `EXPECTED_SHA`，初始 tracked/untracked 工作树必须干净。若 `.workbuddy/` 存在，只能记录为本机 ignored/non-canonical 内容；必须确认它被 Git ignore，不得把它当作源码、提交或改动。
4. 必须在 Windows PowerShell 5.1（`powershell.exe`，不是 `pwsh.exe`）下先执行日志编码回归：

   ```powershell
   powershell.exe -NoProfile -ExecutionPolicy Bypass -File tools/dev/test-fix02b-f-local-logging.ps1
   ```

   必须看到 UTF-8、Get-Content/ConvertFrom-Json、stdout/stderr、退出码 0/17、ErrorActionPreference 恢复五项 PASS，且测试脚本在断言预期的子进程退出码 17 后将自身 `$global:LASTEXITCODE` 重置为 0，避免把预期负向样本误报为测试失败。此测试会同时使用 Windows PowerShell 5.1 解析主验收脚本与日志 helper。

5. 仍在 Windows PowerShell 5.1 下执行正式脚本：

   ```powershell
   powershell.exe -NoProfile -ExecutionPolicy Bypass -File tools/dev/verify-fix02b-f-local.ps1 -ExpectedSha EXPECTED_SHA
   ```

6. 将脚本输出的 ZIP 证据包及完整目录路径交回 ChatGPT。不要在 WorkBuddy 本地修改任何 tracked 文件，不要创建提交或推送。

## 脚本执行范围

- 记录 Windows 版本/Build、checkout 路径、卷文件系统、Node/npm 版本、branch/HEAD、`.workbuddy/` 忽略状态。
- 记录 checkout、TEMP、TMP、RUNNER_TEMP 与证据目录的真实路径和 BigInt `dev` / `ino` / `birthtimeNs`。
- 本机脚本必须先建立独立、同卷、规范长路径的 owned TEMP/TMP 与 RUNNER_TEMP；不能沿用 8.3 短路径。
- 执行 `ci-environment-probe.mjs`，严格要求 `default-temp`、`checkout`、`runner-temp` 三组普通 NTFS 根全部 READY（3/3），三组真实 junction/reparse-point 全部 REJECTED（3/3）；保留原始 status/reason 与探针日志。
- `npm ci`（根目录与 `apps/shell`）、core/apps typecheck、Shell build、package check。
- 运行 16 个跨层 owner/hidden/trash/metadata/restore/FIX-02B 专项套件及完整 `npm run test:p0`，记录每个原生命令退出码和 TAP 汇总。
- 证据写入系统 TEMP 目录，不写进仓库；脚本最后检查 tracked、staged 和 untracked 状态。

## 运行纪律

- 本任务只验证，不修复。任何测试失败、环境不满足 NTFS、junction 控制未观察到、SHA 不匹配或工作树不干净，都应停止后续门禁；脚本仍必须执行只读 Git 终态检查、按 BigInt 身份核验并清理本轮 owned TEMP/RUNNER_TEMP，生成失败 manifest 与证据 ZIP。不得自行改代码、改断言、跳过测试或换 SHA。
- 预期对齐云端运行时为 Node `v22.23.5` / npm `10.9.9`。本机版本若不同，脚本会明确记录 `runtimeMatchesHostedWindowsCI=false`；不得将其描述为同运行时复验。
- 云端 Windows CI 通过不等于 WorkBuddy 本机通过；两者必须分开报告。
- 不运行 `git pull` 合并，不切换 `main`，不创建 commit，不 push。

## 回传内容

提供：证据 ZIP、脚本控制台摘要、`manifest.json`、NTFS/junction probe 原始日志、focused TAP、P0 TAP、typecheck/build/package 日志、最终 Git 状态。若失败，保留失败原貌。

执行前提醒：`npm ci` 会重建 `node_modules`。不要在开发服务器或其它 Node 进程仍占用该仓库依赖目录时运行；不要自行结束用户进程，若存在占用则先暂停并请求用户安排执行窗口。


## F2-R1 harness 修复后的执行约束

- 本次 F2-R2 必须使用本分支成功 Windows workflow run 的精确 `head_sha`，不得继续使用首次 BLOCKED 的旧 SHA。
- 脚本在 detached HEAD 下应将 `git rev-parse --abbrev-ref HEAD` 的结果记录为 `HEAD`。
- 脚本建立的 TEMP/TMP 与 RUNNER_TEMP 均为本轮创建的规范路径；TEMP/TMP 指向同一个 owned 目录，RUNNER_TEMP 指向另一个独立 owned 目录。
- 探针必须有三种标签：`default-temp`、`checkout`、`runner-temp`；缺少任何一组都判定为 BLOCKED，不允许将 2/2 解释为 3/3。
- 第一个非零门禁后不得运行后续门禁，但必须保留已运行步骤的原始日志、退出码、最终 Git 状态、失败 manifest 和 ZIP。
- owned TEMP/RUNNER_TEMP 只能在 lstat BigInt dev/ino/birthtimeNs、realpath 与创建时 token 全部一致时清理；不一致时拒绝删除并报告。


## F2-R2 · B5 logging-encoding repair

- The prior F2-R1 attempt on SHA `70751f82d46d5db6c4b079c6d1b6e7c995fb694f` is preserved as `BLOCKED`; no gates ran.
- B5 root cause: Windows PowerShell 5.1 `Tee-Object -Append` appended UTF-16LE to a UTF-8-with-BOM log created by `Set-Content -Encoding UTF8`. The subsequent `Get-Content` / `ConvertFrom-Json` round trip failed.
- The logger is now a shared helper `tools/dev/fix02b-f-local-logging.ps1` using one `System.IO.StreamWriter` with explicit UTF-8 BOM for the complete file. No `Tee-Object -Append` is used for native-step logs.
- Before the formal verifier, execute `tools/dev/test-fix02b-f-local-logging.ps1` under Windows PowerShell 5.1. It must parse the main verifier/helper under 5.1, round-trip JSON through the same `Get-Content` / `ConvertFrom-Json` path, preserve merged stdout/stderr, reject NUL/mixed encoding, and preserve native exit codes 0 and 17.
- Cloud F1 must execute this regression under an explicit GitHub Actions `shell: powershell` step (Windows PowerShell 5.1), not merely parse the script under `pwsh`.
- No production code, storage implementation, host/store consumer, test assertion, or security boundary may be changed.


- Logger helper temporarily sets its local `ErrorActionPreference` to `Continue` while collecting a native process, because Windows PowerShell 5.1 converts redirected native stderr into `NativeCommandError` records. It restores the caller's prior preference in `finally`; native exit code remains the authoritative gate result.

- The logger regression captures and asserts child exit code 17, then resets only the regression script's own `$global:LASTEXITCODE` to 0 before returning success to GitHub Actions. This does not change the captured child exit-code assertion.
