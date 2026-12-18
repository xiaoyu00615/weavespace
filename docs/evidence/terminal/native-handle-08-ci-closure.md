# Dock Shell · H08 同一提交 CI 复核与独立 Windows 门禁

核验原型提交：`6d1c30affdeff7aa74e46a4e5e3fde2a2b33b592`。本页仅更新验收证据，不改生产启动器、Dock 插件、主线或发布通道。

## 本轮已核对

- [Windows native-owner 原始日志](https://github.com/xiaoyu00615/weavespace/actions/runs/50204290679/job/154832870105)：固定提交一致。H07 在两种 PowerShell 监控进程下各 3/3；H08-04C 原生 4/4，C# 边界用例双环境通过。按日志命令复核 Windows 专项共 48 次（41 项独立用例加 7 项 PTY 重跑），0 失败、0 跳过、0 TODO。专项与 H08 单独的原型 PASS 行不重复相加。
- [Windows](https://github.com/xiaoyu00615/weavespace/actions/runs/50204290525/job/154832870077) / [Ubuntu](https://github.com/xiaoyu00615/weavespace/actions/runs/50204290525/job/154832869701) 原始日志：同一固定提交，九组各平台合计 187/187，0 失败、0 跳过、0 TODO。与旧审计时点不同，无需为计数重跑一遍。
- H08-04C 的 32,767 是原型长度策略的校验边界。命令行精确长度用测量入口验证，超限启动被拒；环境块另有实际创建进程的正对照和不传入非允许项的负对照。不将其外推成正式 Shell 环境策略。
- [H02 旧实现基线试验](https://github.com/xiaoyu00615/weavespace/blob/6d1c30affdeff7aa74e46a4e5e3fde2a2b33b592/tests/spikes/terminal/contracts/native-handle-legacy-boundary.test.mjs) 验证外、内两个所有权边界，当前 Windows native-owner 成功不表示 H02 已修：该 RED 步骤只在既有 identity 分支触发。不要弱化原断言或以 PID 作为身份回退。

## 下一关：独立 Windows x64

用干净的 Windows x64 测试机或 VM，直接打开正常桌面终端，非 GitHub runner / CI。使用仓库的固定原型提交，不修改日常项目。验证前检查 Node 版本、Git HEAD 与工作区状态；仓库已验证 Node v22.23.5。用新测试目录保存每次证据，保留首败，不反复覆盖：

```powershell
$sha = '6d1c30affdeff7aa74e46a4e5e3fde2a2b33b592'
if ((git rev-parse HEAD) -ne $sha -or (git status --porcelain)) { throw 'Need clean pinned checkout' }
if ((node -p 'process.versions.node') -ne '22.23.5') { throw 'Need pinned Node' }
if ($env:CI -or $env:GITHUB_ACTIONS) { throw 'Need independent Windows desktop' }
$evidence = Join-Path $env:TEMP ('ws-h07-' + [guid]::NewGuid().ToString('n'))
$script = (Resolve-Path 'tests/spikes/terminal/run-handle-creator-crash.ps1').Path
$ps51 = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
& $ps51 -NoProfile -File $script -Evidence (Join-Path $evidence 'ps51')
$rc51 = $LASTEXITCODE
& pwsh -NoProfile -File $script -Evidence (Join-Path $evidence 'pwsh')
$rc7 = $LASTEXITCODE
foreach ($engine in @('ps51','pwsh')) {
  $summary = Get-Content (Join-Path (Join-Path $evidence $engine) 'summary.json') -Raw | ConvertFrom-Json
  [pscustomobject]@{ Engine=$engine; OSBuild=$summary.osBuild; PowerShell=$summary.psVersion; OuterJob=$summary.creatorInAnyJob; Passed=$summary.passed; Failed=$summary.failed }
}
if ($rc51 -ne 0 -or $rc7 -ne 0) { throw 'Keep the first failure evidence' }
```

通过条件：两套监控进程各 3/3 且各自摘要 `creatorInAnyJob=false`；A 未创建目标，B 创建时已绑定 Job，创建者退出后未执行任何标记并正常清空，C 旧式先挂起后绑定的对照仍出现间隙并由测试拥有的原始进程句柄清理。若外层 Job 存在、脚本策略拒绝、没有 64 位环境或有测试失败，记阻塞/失败，不提升权限、不关掉系统策略、不放宽门限。只共享 OS build、PowerShell 版本、标志与脱敏首败；保留完整日志在测试机，不公开绝对路径、PID、句柄值或用户文件。

此独立 Windows 结果尚未取得。另需对声明支持的系统版本和原型超时首败作最终裁决，才能启动 H02 正式迁移；H09 失败时拒绝启动与 H10 独立回归仍开，随后才能验收 Dock 中可用的 CMD / PowerShell。未合并、未发布、DSH 保持关闭，不进 V0.2。
