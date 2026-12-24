param(
    [Parameter(Mandatory = $true)][string]$Evidence,
    [switch]$LocalDryRun
)
# T5 gate 3: independent-of-runner-Job Windows measurement of the production native
# terminal launch chain (Host -> native owner -> native worker -> node-pty shell).
# Run inside an interactive Windows Sandbox desktop (or directly from a clean bundle).
# The wrapper measures Job membership from outside the Node supervisor and serves
# Win32_Process snapshots to the runner through the evidence directory.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$script:Utf8NoBom = New-Object System.Text.UTF8Encoding($false)
$here = $PSScriptRoot
$repo = (Resolve-Path -LiteralPath (Join-Path $here '..\..\..')).Path
. (Join-Path $here 'handshake-io.ps1')

function Write-TextAtomic {
    param([Parameter(Mandatory = $true)][string]$Path, [Parameter(Mandatory = $true)][AllowEmptyString()][string]$Text)
    $dir = Split-Path -Parent $Path
    $tmp = Join-Path $dir ('.' + [IO.Path]::GetFileName($Path) + '.tmp-' + [Guid]::NewGuid().ToString('n'))
    try {
        [IO.File]::WriteAllText($tmp, $Text, $script:Utf8NoBom)
        [IO.File]::Move($tmp, $Path)
    } finally {
        if (Test-Path -LiteralPath $tmp) { Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue }
    }
}
function Write-JsonAtomic {
    param([Parameter(Mandatory = $true)][string]$Path, [Parameter(Mandatory = $true)]$Object)
    $text = ($Object | ConvertTo-Json -Depth 14) + "`n"
    Write-TextAtomic -Path $Path -Text $text
}
function Get-Sha256Hex {
    param([Parameter(Mandatory = $true)][string]$Path)
    $sha = [System.Security.Cryptography.SHA256]::Create()
    $stream = [System.IO.File]::OpenRead($Path)
    try {
        return ([BitConverter]::ToString($sha.ComputeHash($stream)) -replace '-', '').ToLowerInvariant()
    } finally {
        $stream.Dispose()
        $sha.Dispose()
    }
}

function Get-ProcessTree {
    param([Parameter(Mandatory = $true)][int]$RootPid)
    $all = Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId, Name, CommandLine
    $byParent = @{}
    foreach ($item in $all) {
        $parent = [int]$item.ParentProcessId
        if (-not $byParent.ContainsKey($parent)) { $byParent[$parent] = New-Object System.Collections.ArrayList }
        [void]$byParent[$parent].Add($item)
    }
    $children = New-Object System.Collections.ArrayList
    $queue = New-Object System.Collections.Queue
    $seen = New-Object 'System.Collections.Generic.HashSet[int]'
    [void]$seen.Add($RootPid)
    $queue.Enqueue($RootPid)
    while ($queue.Count -gt 0) {
        $current = [int]$queue.Dequeue()
        if (-not $byParent.ContainsKey($current)) { continue }
        foreach ($child in $byParent[$current]) {
            $childId = [int]$child.ProcessId
            if (-not $seen.Add($childId)) { continue }
            [void]$children.Add($child)
            $queue.Enqueue($childId)
        }
    }
    return $children.ToArray()
}

function Get-JobMembershipSnapshot {
    param([Parameter(Mandatory = $true)][int]$RootPid)
    $items = @()
    foreach ($item in @(Get-ProcessTree -RootPid $RootPid)) {
        $inAnyJob = $null
        try {
            $process = Get-Process -Id ([int]$item.ProcessId) -ErrorAction Stop
            $inAnyJob = [T5Gate3JobProbe]::ProcessInAnyJob($process.Handle)
        } catch { $inAnyJob = $null }
        $items += [ordered]@{
            pid = [int]$item.ProcessId
            parentPid = [int]$item.ParentProcessId
            name = [string]$item.Name
            commandLine = [string]$item.CommandLine
            inAnyJob = $inAnyJob
        }
    }
    return $items
}

function Get-InAnyJobForPid {
    param([Parameter(Mandatory = $true)][int]$ProcessId)
    try {
        $process = Get-Process -Id $ProcessId -ErrorAction Stop
        return [T5Gate3JobProbe]::ProcessInAnyJob($process.Handle)
    } catch { return $null }
}

function Send-ObserveReply {
    param(
        [Parameter(Mandatory = $true)][string]$RunDir,
        [Parameter(Mandatory = $true)]$Request,
        [Parameter(Mandatory = $true)][int]$RunnerPid
    )
    $id = [string]$Request.id
    if ([string]::IsNullOrWhiteSpace($id) -or $id -notmatch '^[A-Za-z0-9_-]{1,80}$') { throw 'invalid observe request id' }
    if ([int]$Request.runnerPid -ne $RunnerPid) { throw 'observe request runnerPid mismatch' }
    $requestPath = Join-Path $RunDir 'observe-request.json'
    [IO.File]::Move($requestPath, (Join-Path $RunDir ('observe-request-' + $id + '.json')))
    $descendants = @(Get-JobMembershipSnapshot -RootPid $RunnerPid)
    $reply = [ordered]@{
        id = $id
        runnerPid = $RunnerPid
        supervisorInAnyJob = (Get-InAnyJobForPid -ProcessId $RunnerPid)
        capturedAt = [DateTime]::UtcNow.ToString('o')
        descendants = $descendants
    }
    Write-JsonAtomic -Path (Join-Path $RunDir ('observe-reply-' + $id + '.json')) -Object $reply
}

function Invoke-KillScenario {
    param(
        [Parameter(Mandatory = $true)][string]$RunDir,
        [Parameter(Mandatory = $true)][string]$Node,
        [Parameter(Mandatory = $true)][string]$Here,
        [Parameter(Mandatory = $true)][string]$Repo,
        [switch]$DryRun
    )
    $case = [ordered]@{ case = 'host-hard-kill-job-cascade'; status = 'fail'; detail = [ordered]@{} }
    $holder = $null
    try {
        $psi = New-Object System.Diagnostics.ProcessStartInfo
        $psi.FileName = $Node
        $psi.Arguments = '--experimental-strip-types "' + (Join-Path $Here 't5-gate3-holder.mjs') + '" --evidence="' + $RunDir + '"'
        $psi.UseShellExecute = $false
        $psi.WorkingDirectory = $Repo
        $holder = [System.Diagnostics.Process]::Start($psi)
        if ($null -eq $holder) { throw 'kill-scenario holder did not start' }
        $holderPid = [int]$holder.Id
        $holderInAnyJob = $null
        try { $holderInAnyJob = [T5Gate3JobProbe]::ProcessInAnyJob($holder.Handle) } catch { $holderInAnyJob = $null }
        $case.detail.holderPid = $holderPid
        $case.detail.holderInAnyJob = $holderInAnyJob
        $readyPath = Join-Path $RunDir 'kill-holder-ready.json'
        $deadlineAt = [DateTime]::UtcNow.AddSeconds(30)
        while (-not (Test-Path -LiteralPath $readyPath)) {
            if ($holder.HasExited) { throw ('kill-scenario holder exited before ready with code ' + $holder.ExitCode) }
            if ([DateTime]::UtcNow -gt $deadlineAt) { throw 'kill-scenario holder ready deadline exceeded' }
            Start-Sleep -Milliseconds 50
        }
        $ready = (Read-HandshakeText -Path $readyPath) | ConvertFrom-Json
        if ([int]$ready.pid -ne $holderPid) { throw 'kill-scenario holder pid mismatch' }
        if (-not $DryRun -and $holderInAnyJob) { throw 'independent holder already belongs to a Job' }
        $before = @(Get-JobMembershipSnapshot -RootPid $holderPid)
        $roles = @()
        foreach ($entry in $before) {
            $name = ([string]$entry.name).ToLowerInvariant()
            $command = ([string]$entry.commandLine).ToLowerInvariant()
            $role = 'other'
            if ($name -eq 'node.exe' -and $command.Contains('windows-owner-process.ts')) { $role = 'owner' }
            elseif ($name -eq 'node.exe' -and $command.Contains('windows-pty-worker.ts')) { $role = 'worker' }
            elseif ($name -eq 'cmd.exe') { $role = 'shell' }
            elseif ($name -eq 'conhost.exe') { $role = 'conhost' }
            $roles += [ordered]@{ pid = [int]$entry.pid; parentPid = [int]$entry.parentPid; name = [string]$entry.name; role = $role; inAnyJob = $entry.inAnyJob }
        }
        $ownerCount = @($roles | Where-Object { $_.role -eq 'owner' }).Count
        $workerCount = @($roles | Where-Object { $_.role -eq 'worker' }).Count
        $shellCount = @($roles | Where-Object { $_.role -eq 'shell' }).Count
        $notInJob = @($roles | Where-Object { $_.inAnyJob -ne $true })
        $case.detail.beforeKillRoles = $roles
        $case.detail.beforeKillOwnerCount = $ownerCount
        $case.detail.beforeKillWorkerCount = $workerCount
        $case.detail.beforeKillShellCount = $shellCount
        if ($ownerCount -ne 1 -or $workerCount -ne 1 -or $shellCount -lt 1) {
            throw 'live production tree (owner/worker/shell) not observed before hard kill'
        }
        if ($notInJob.Count -ne 0) {
            throw 'a live production descendant was not running under a Job before hard kill'
        }
        $seenPids = @($before | ForEach-Object { [int]$_.pid })
        $killAt = [DateTime]::UtcNow
        $holder.Kill()
        [void]$holder.WaitForExit(5000)
        $case.detail.holderExited = $holder.HasExited
        $survivors = @()
        $goneMs = $null
        $deadlineAt = [DateTime]::UtcNow.AddSeconds(15)
        while ([DateTime]::UtcNow -lt $deadlineAt) {
            $alive = New-Object 'System.Collections.Generic.HashSet[int]'
            foreach ($entry in @(Get-ProcessTree -RootPid $holderPid)) { [void]$alive.Add([int]$entry.ProcessId) }
            foreach ($seenPid in $seenPids) {
                if ($null -ne (Get-Process -Id $seenPid -ErrorAction SilentlyContinue)) { [void]$alive.Add($seenPid) }
            }
            $survivors = @($alive)
            if ($survivors.Count -eq 0) {
                $goneMs = [int]([DateTime]::UtcNow - $killAt).TotalMilliseconds
                break
            }
            Start-Sleep -Milliseconds 100
        }
        $case.detail.killToTreeGoneMs = $goneMs
        if ($survivors.Count -ne 0) {
            $case.detail.survivorPids = @($survivors)
            # Best-effort cleanup so one failed run does not pollute later observations.
            foreach ($survivor in $survivors) { Stop-Process -Id $survivor -Force -ErrorAction SilentlyContinue }
            $case.error = 'production tree survived supervisor hard kill: ' + ($survivors -join ',')
            return $case
        }
        if (-not $DryRun -and $holderInAnyJob) { throw 'independent holder was running under a Job' }
        $case.status = 'pass'
        return $case
    } catch {
        $case.error = $_.Exception.Message
        return $case
    } finally {
        if ($holder) {
            try { if (-not $holder.HasExited) { $holder.Kill(); [void]$holder.WaitForExit(5000) } } catch { }
            try { $holder.Dispose() } catch { }
        }
    }
}

function Get-ResidualTerminalProcesses {
    $found = @()
    try {
        $all = Get-CimInstance Win32_Process -Property ProcessId, Name, CommandLine
        foreach ($item in $all) {
            $command = [string]$item.CommandLine
            if ($command -and ($command -like '*windows-owner-process.ts*' -or $command -like '*windows-pty-worker.ts*' -or $command -like '*t5-gate3-holder.mjs*')) {
                $found += [ordered]@{ pid = [int]$item.ProcessId; name = [string]$item.Name }
            }
        }
    } catch { }
    return $found
}

try {
    $startedAt = [DateTime]::UtcNow.ToString('o')
    if (-not $LocalDryRun -and ($env:CI -or $env:GITHUB_ACTIONS)) { throw 'T5 gate 3 independent mode refuses CI' }
    if (-not (Test-Path -LiteralPath $Evidence -PathType Container)) { throw ('Evidence directory does not exist: ' + $Evidence) }
    $evidenceRoot = (Resolve-Path -LiteralPath $Evidence).Path
    if ($env:OS -ne 'Windows_NT' -or [IntPtr]::Size -ne 8) { throw 'Windows x64 only; no fallback' }
    $build = [Environment]::OSVersion.Version.Build
    if ($build -lt 26100) { throw ('Windows 11 x64 build >= 26100 required; found ' + $build) }
    $nodeText = & node -p 'process.execPath'
    if ($LASTEXITCODE -ne 0 -or -not $nodeText) { throw 'Node executable unavailable' }
    $node = (($nodeText -split "`r?`n")[0]).Trim()
    if (-not (Test-Path -LiteralPath $node -PathType Leaf)) { throw 'Node executable unavailable' }
    $nodeVersion = (& node -p 'process.version').Trim()
    $psVersion = $PSVersionTable.PSVersion.ToString()

    if (-not ('T5Gate3JobProbe' -as [type])) {
        Add-Type -Path (Join-Path $here 't5-gate3-job-probe.cs')
    }
    $psInAnyJob = [T5Gate3JobProbe]::SelfInAnyJob()
    if (-not $LocalDryRun -and $psInAnyJob) { throw 'T5 gate 3 independent supervisor already belongs to a Job' }

    $manifestInfo = $null
    $manifestPath = Join-Path $repo 't5-gate3-manifest.json'
    if (Test-Path -LiteralPath $manifestPath) {
        $manifest = [IO.File]::ReadAllText($manifestPath) | ConvertFrom-Json
        $manifestHash = Get-Sha256Hex -Path $manifestPath
        $checked = 0
        foreach ($property in $manifest.sourceFiles.PSObject.Properties) {
            $relative = [string]$property.Name
            $full = Join-Path $repo ($relative -replace '/', '\')
            if (-not (Test-Path -LiteralPath $full -PathType Leaf)) { throw ('Bundle manifest file missing: ' + $relative) }
            $actual = Get-Sha256Hex -Path $full
            if ($actual -ne [string]$property.Value) { throw ('Bundle manifest hash mismatch: ' + $relative) }
            $checked++
        }
        $launcherRelative = [string]$manifest.nativeLauncher.path
        $launcherFull = Join-Path $repo ($launcherRelative -replace '/', '\')
        if (-not (Test-Path -LiteralPath $launcherFull -PathType Leaf)) { throw 'Bundle native launcher missing' }
        $launcherHash = Get-Sha256Hex -Path $launcherFull
        if ($launcherHash -ne [string]$manifest.nativeLauncher.sha256) { throw 'Bundle native launcher hash mismatch' }
        $manifestInfo = [ordered]@{
            commit = [string]$manifest.commit
            branch = [string]$manifest.branch
            manifestSha256 = $manifestHash
            filesChecked = $checked
            nativeLauncherSha256 = $launcherHash
        }
        Write-Host ('bundle manifest ok: ' + $checked + ' files @ ' + $manifestInfo.commit)
    }

    $stamp = [DateTime]::UtcNow.ToString('yyyyMMdd-HHmmss')
    $runDir = Join-Path $evidenceRoot ('run-' + $stamp)
    $suffix = 1
    while (Test-Path -LiteralPath $runDir) {
        $runDir = Join-Path $evidenceRoot ('run-' + $stamp + '-' + $suffix)
        $suffix++
    }
    New-Item -ItemType Directory -Path $runDir | Out-Null
    $token = [Guid]::NewGuid().ToString('N')
    $env:T5_GATE3_TOKEN = $token
    if ($LocalDryRun) { $env:T5_GATE3_LOCAL_DRY_RUN = '1' } else { Remove-Item Env:T5_GATE3_LOCAL_DRY_RUN -ErrorAction SilentlyContinue }

    Write-Host ('T5 gate 3 run directory: ' + $runDir)
    Write-Host ('independentMode=' + (-not $LocalDryRun) + ' windowsBuild=' + $build + ' node=' + $nodeVersion + ' ps=' + $psVersion)

    $runner = $null
    $runnerPid = 0
    $runnerInAnyJob = $null
    $runnerExit = $null
    $runnerError = $null
    $observedRequests = 0
    try {
        $psi = New-Object System.Diagnostics.ProcessStartInfo
        $psi.FileName = $node
        $psi.Arguments = '--experimental-strip-types "' + (Join-Path $here 't5-gate3-session.mjs') + '" --evidence="' + $runDir + '"'
        $psi.UseShellExecute = $false
        $psi.WorkingDirectory = $repo
        $runner = [System.Diagnostics.Process]::Start($psi)
        if ($null -eq $runner) { throw 'node runner did not start' }
        $runnerPid = [int]$runner.Id
        try { $runnerInAnyJob = [T5Gate3JobProbe]::ProcessInAnyJob($runner.Handle) } catch { $runnerInAnyJob = $null }
        if (-not $LocalDryRun -and $runnerInAnyJob) { throw 'T5 gate 3 independent runner already belongs to a Job' }
        while (-not $runner.HasExited) {
            $requestPath = Join-Path $runDir 'observe-request.json'
            if (Test-Path -LiteralPath $requestPath) {
                try {
                    $request = [IO.File]::ReadAllText($requestPath) | ConvertFrom-Json
                    Send-ObserveReply -RunDir $runDir -Request $request -RunnerPid $runnerPid
                    $observedRequests++
                } catch {
                    $runnerError = $_.Exception.Message
                    try { if (-not $runner.HasExited) { $runner.Kill() } } catch { }
                    break
                }
            }
            [void]$runner.WaitForExit(50)
        }
        if ($runner.HasExited) { $runnerExit = $runner.ExitCode }
    } finally {
        if ($runner) { try { $runner.Dispose() } catch { } }
    }

    $runnerLeftover = @()
    if ($runnerPid -gt 0) { $runnerLeftover = @(Get-ProcessTree -RootPid $runnerPid) }
    $runnerResult = $null
    $runnerResultPath = Join-Path $runDir 'runner-result.json'
    if (Test-Path -LiteralPath $runnerResultPath) {
        try { $runnerResult = [IO.File]::ReadAllText($runnerResultPath) | ConvertFrom-Json } catch { $runnerResult = $null }
    }

    $killCase = Invoke-KillScenario -RunDir $runDir -Node $node -Here $here -Repo $repo -DryRun:$LocalDryRun
    $residual = @(Get-ResidualTerminalProcesses)

    $cases = @()
    if ($runnerResult -and $runnerResult.cases) { $cases += @($runnerResult.cases) }
    $cases += $killCase
    $runnerCasesOk = ($runnerExit -eq 0) -and ($null -ne $runnerResult) -and ([string]$runnerResult.status -eq 'pass')
    $killOk = ([string]$killCase.status -eq 'pass')
    $leftoverOk = ($runnerLeftover.Count -eq 0)
    $residualOk = ($residual.Count -eq 0)
    $independentOk = $true
    if (-not $LocalDryRun) {
        $independentOk = (-not $psInAnyJob) -and ($runnerInAnyJob -eq $false) -and (-not ($env:CI -or $env:GITHUB_ACTIONS))
    }
    $overall = $runnerCasesOk -and $killOk -and $leftoverOk -and $residualOk -and $independentOk -and (-not $runnerError)

    $summary = [ordered]@{
        kind = 'T5 gate 3 independent Windows measurement (production native launch chain)'
        status = $(if ($overall) { 'pass' } else { 'fail' })
        independentMode = (-not $LocalDryRun)
        localDryRun = [bool]$LocalDryRun
        commit = $(if ($manifestInfo) { $manifestInfo.commit } else { $null })
        manifest = $manifestInfo
        environment = [ordered]@{
            osVersion = [Environment]::OSVersion.Version.ToString()
            osBuild = $build
            arch = 'x64'
            psVersion = $psVersion
            nodePath = $node
            nodeVersion = $nodeVersion
            userInteractive = [Environment]::UserInteractive
            sessionId = [Diagnostics.Process]::GetCurrentProcess().SessionId
            ciPresent = [bool]($env:CI -or $env:GITHUB_ACTIONS)
        }
        supervisor = [ordered]@{
            wrapperPsInAnyJob = $psInAnyJob
            runnerPid = $runnerPid
            runnerInAnyJob = $runnerInAnyJob
            observationRequestsServed = $observedRequests
            runnerExitCode = $runnerExit
            runnerLeftoverPids = @($runnerLeftover | ForEach-Object { [int]$_.ProcessId })
        }
        runnerResult = $runnerResult
        cases = $cases
        residualTerminalProcesses = $residual
        error = $runnerError
        startedUtc = $startedAt
        finishedUtc = [DateTime]::UtcNow.ToString('o')
        runDirectory = $runDir
    }
    $summaryPath = Join-Path $runDir 'summary.json'
    Write-JsonAtomic -Path $summaryPath -Object $summary
    Write-Host ''
    foreach ($caseItem in $cases) {
        $line = 'CASE ' + [string]$caseItem.case + ' ' + ([string]$caseItem.status).ToUpperInvariant()
        if ($caseItem.PSObject.Properties.Match('error').Count -gt 0 -and $caseItem.error) { $line += ' - ' + [string]$caseItem.error }
        Write-Host $line
    }
    Write-Host ('supervisor: wrapperPsInAnyJob=' + $psInAnyJob + ' runnerInAnyJob=' + $runnerInAnyJob + ' observations=' + $observedRequests)
    Write-Host ('runnerExit=' + $runnerExit + ' runnerLeftover=' + $runnerLeftover.Count + ' residualTerminalProcesses=' + $residual.Count)
    Write-Host ''
    if ($overall) { Write-Host 'T5 GATE 3 PASS' } else { Write-Host 'T5 GATE 3 FAIL' }
    Write-Host ('summary: ' + $summaryPath)
    if ($runnerError) { Write-Host ('wrapper error: ' + $runnerError) }
    if ($overall) { exit 0 } else { exit 1 }
} catch {
    Write-Host ''
    Write-Host ('T5 GATE 3 ERROR: ' + $_.Exception.Message)
    Write-Host $_.ScriptStackTrace
    exit 1
}
