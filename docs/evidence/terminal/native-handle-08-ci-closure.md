# Dock Shell · H08 同一提交 CI 复核与独立 Windows 门禁

核验原型提交：`6d1c30affdeff7aa74e46a4e5e3fde2a2b33b592`。本页仅更新验收证据，不改生产启动器、Dock 插件、主线或发布通道。

## 本轮已核对

- [Windows native-owner 原始日志](https://github.com/xiaoyu00615/weavespace/actions/runs/50204290679/job/154832870105)：固定提交一致。H07 在两种 PowerShell 监控进程下各 3/3；H08-04C 原生 4/4，C# 边界用例双环境通过。按日志命令复核 Windows 专项共 48 次（41 项独立用例加 7 项 PTY 重跑），0 失败、0 跳过、0 TODO。专项与 H08 单独的原型 PASS 行不重复相加。
- [Windows](https://github.com/xiaoyu00615/weavespace/actions/runs/50204290525/job/154832870077) / [Ubuntu](https://github.com/xiaoyu00615/weavespace/actions/runs/50204290525/job/154832869701) 原始日志：同一固定提交，九组各平台合计 187/187，0 失败、0 跳过、0 TODO。与旧审计时点不同，无需为计数重跑一遍。
- H08-04C 的 32,767 是原型长度策略的校验边界。命令行精确长度用测量入口验证，超限启动被拒；环境块另有实际创建进程的正对照和不传入非允许项的负对照。不将其外推成正式 Shell 环境策略。
- [H02 旧实现基线试验](https://github.com/xiaoyu00615/weavespace/blob/6d1c30affdeff7aa74e46a4e5e3fde2a2b33b592/tests/spikes/terminal/contracts/native-handle-legacy-boundary.test.mjs) 验证外、内两个所有权边界，当前 Windows native-owner 成功不表示 H02 已修：该 RED 步骤只在既有 identity 分支触发。不要弱化原断言或以 PID 作为身份回退。

## 下一关：独立 Windows x64

用干净的 Windows x64 测试机或 VM，直接打开正常桌面终端，非 GitHub runner / CI。使用本页所在的固定验收提交（原型断言与超时均不变），不修改日常项目。验证前检查 Node 版本、Git HEAD 与工作区状态；仓库已验证 Node v22.23.5。用新测试目录保存每次证据，保留首败，不反复覆盖：

```powershell
$sha = '<完整验收提交 SHA>'
if ((git rev-parse HEAD) -ne $sha -or (git status --porcelain)) { throw 'Need clean pinned checkout' }
if ((node -p 'process.versions.node') -ne '22.23.5') { throw 'Need pinned Node' }
if ($env:CI -or $env:GITHUB_ACTIONS) { throw 'Need independent Windows desktop' }
$evidence = Join-Path $env:TEMP ('ws-h07-h08-' + [guid]::NewGuid().ToString('n'))
New-Item -ItemType Directory -Path $evidence | Out-Null
$ps51 = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$ps7 = (Get-Command pwsh -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source
$suites = @(
  @{ Id='H07'; Path='tests/spikes/terminal/run-handle-creator-crash.ps1'; Cases=3; Field='creatorInAnyJob' },
  @{ Id='H08-topology'; Path='tests/spikes/terminal/run-handle-inherited-outer.ps1'; Cases=2; Field='creatorInAnyJobBeforeAssignment' }
)
foreach ($suite in $suites) {
  $script = (Resolve-Path -LiteralPath $suite.Path).Path
  foreach ($engine in @(@{ Id='ps51'; Exe=$ps51 }, @{ Id='pwsh'; Exe=$ps7 })) {
    $run = Join-Path $evidence ($suite.Id + '-' + $engine.Id)
    & $engine.Exe -NoLogo -NoProfile -File $script -IndependentWindows -Evidence $run
    if ($LASTEXITCODE -ne 0) { throw "Keep original evidence; $($suite.Id) / $($engine.Id) did not pass" }
    $summary = Get-Content -LiteralPath (Join-Path $run 'summary.json') -Raw | ConvertFrom-Json
    if ($summary.independentMode -ne $true -or $summary.supervisorInAnyJob -ne $false -or
        $summary.passed -ne $suite.Cases -or $summary.failed -ne 0 -or
        @($summary.cases).Count -ne $suite.Cases) { throw 'Independent evidence incomplete' }
    foreach ($case in $summary.cases) {
      $field = $case.PSObject.Properties[$suite.Field]
      if ($null -eq $field -or $field.Value -isnot [bool] -or $field.Value) { throw 'Creator Job baseline missing or not clean' }
    }
    [pscustomobject]@{ Suite=$suite.Id; Engine=$engine.Id; OSBuild=$summary.osBuild; PowerShell=$summary.psVersion; Passed=$summary.passed }
  }
}
```

旧版摘要顶层 `creatorInAnyJob` 实际量测的是监控进程。新版保留该字段供旧证据对照，并在 A/B/C 各自进入目标创建前，从创建者进程本身测量其 Job 状态。独立模式拒绝 CI，且不覆盖子进程执行策略。脚本启动前被系统策略拒绝时，原样记录，不修改策略。

H07 通过条件：两套监控进程各 3/3 且各自摘要 `independentMode=true`、`supervisorInAnyJob=false`，且 A/B/C 各自明确记录 `creatorInAnyJob=false`；A 未创建目标，B 创建时已绑定 Job，创建者退出后未执行任何标记并正常清空，C 旧式先挂起后绑定的对照仍出现间隙并由测试拥有的原始进程句柄清理。若外层 Job 存在、脚本策略拒绝、没有 64 位环境或有测试失败，记阻塞/失败，不提升权限、不关掉系统策略、不放宽门限。只共享 OS build、PowerShell 版本、标志与脱敏首败；保留完整日志在测试机，不公开绝对路径、PID、句柄值或用户文件。

H08 拓扑通过条件：两套监控进程各 2/2。每组量测创建者**加入测试专用外层 Job 之前**不属于任何现有 Job；随后必须证实工作进程继承外层、同时进入显式内层。创建者退出时内层须清空；另一个用例关闭 Host 持有的最后一个外层 Job 句柄，必须同时清理创建者与工作进程。生产 Host 和真实 CMD / PowerShell 不参与这组复验。

独立 Windows 结果已取得：干净 Windows Sandbox（Windows 11 x64 build 26100，非 CI、交互桌面，Node 22.23.5，PS5.1 与 pwsh 7.6.11）在 `8100020e` 上 H07 两套各 3/3、H08 拓扑两套各 2/2，四次运行均 `independentMode=true`、`supervisorInAnyJob=false`，每个用例创建者 Job 基线均为 false。首跑（`5cc52790`）暴露的是测试夹具握手文件共享竞态，已由 `8100020e` 的原子写入/重试读取修复；同提交 CI 回归（Run 50346850064）两个矩阵 Job 通过。详见 [独立 Windows 证据](native-handle-08-independent-windows.md)。

本次只覆盖 build 26100 x64（Windows Sandbox）；声明支持矩阵中的其余 Windows 构建与原型超时首败作最终裁决后，才能启动 H02 正式迁移；H09/H10 仍开，随后才能验收 Dock 中可用的 CMD / PowerShell。未合并、未发布、DSH 保持关闭，不进 V0.2。
