param([Parameter(Mandatory=$true)][string]$Evidence)
$ErrorActionPreference='Stop'
$here=$PSScriptRoot
if(Test-Path -LiteralPath $Evidence){throw 'expected fresh evidence directory'}
New-Item -ItemType Directory -Path $Evidence | Out-Null
$root=(Resolve-Path -LiteralPath $Evidence).Path
if($env:OS -ne 'Windows_NT' -or [IntPtr]::Size -ne 8){throw 'Windows x64 only; no fallback'}
$node=& node -p 'process.execPath'
if($LASTEXITCODE -ne 0 -or !(Test-Path -LiteralPath $node -PathType Leaf)){throw 'Node executable unavailable'}
$fixture=Join-Path $here 'handle-marker-fixture.cjs'
Add-Type -Path @((Join-Path $here 'SpikeJob.cs'),(Join-Path $here 'SpikeHandleLaunch.cs'))
$results=New-Object 'System.Collections.Generic.List[object]'
function Assert-HandleFixture([bool]$Condition,[string]$Message){if(!$Condition){throw $Message}}
function Wait-HandleFixture([scriptblock]$Condition,[int]$Milliseconds=5000){
    $timer=[Diagnostics.Stopwatch]::StartNew()
    while($timer.ElapsedMilliseconds -lt $Milliseconds){
        if(& $Condition){return}
        Start-Sleep -Milliseconds 25
    }
    throw 'fixture observation deadline'
}
function Close-HandleFixtures([object[]]$Items){
    $failures=@()
    foreach($item in $Items){if($null -ne $item){try{$item.Dispose()}catch{$failures+=$_.Exception.Message}}}
    if($failures.Count -ne 0){throw ('fixture cleanup unconfirmed: '+($failures -join '; '))}
}
function Invoke-HandleCase([string]$Name,[scriptblock]$Body){
    try{
        $facts=& $Body
        $results.Add([ordered]@{case=$Name;ok=$true;facts=$facts})
        Write-Output "$Name PASS"
    }catch{
        $results.Add([ordered]@{case=$Name;ok=$false;error=$_.Exception.Message;stack=$_.ScriptStackTrace})
        Write-Output "$Name FAIL: $($_.Exception.Message)"
    }
}
Invoke-HandleCase 'H01-H04-H06-create-time-nested-jobs' {
    $cleanup=$null;$outer=$null;$inner=$null;$canaryJob=$null;$owner=$null;$worker=$null;$canary=$null
    $ownerMarker=Join-Path $root 'nested-owner.flag'
    $workerMarker=Join-Path $root 'nested-worker.flag'
    $canaryMarker=Join-Path $root 'nested-canary.flag'
    try{
        $cleanup=[SpikeJob]::new();$outer=[SpikeJob]::new();$inner=[SpikeJob]::new();$canaryJob=[SpikeJob]::new()
        $owner=$outer.CreateSuspendedFixture($node,$fixture,$ownerMarker,$false,$null,$cleanup)
        $worker=$outer.CreateSuspendedFixture($node,$fixture,$workerMarker,$false,$inner,$cleanup)
        $canary=$canaryJob.CreateSuspendedFixture($node,$fixture,$canaryMarker,$false,$null)
        Assert-HandleFixture ($owner.IdentityStillOriginal -and $worker.IdentityStillOriginal -and $canary.IdentityStillOriginal) 'original identity mismatch'
        Assert-HandleFixture ($owner.IsIn($outer) -and !$owner.IsIn($inner)) 'owner Job role mismatch'
        Assert-HandleFixture ($worker.IsIn($outer) -and $worker.IsIn($inner)) 'worker not in both Jobs before resume'
        Assert-HandleFixture (!$canary.IsIn($outer) -and !$canary.IsIn($inner) -and $canary.IsIn($canaryJob)) 'foreign canary unexpectedly associated'
        $outerIds=@($outer.GetProcessIds());$innerIds=@($inner.GetProcessIds())
        Assert-HandleFixture ($outerIds.Count -eq 2 -and $outerIds -contains $owner.DiagnosticId -and $outerIds -contains $worker.DiagnosticId) 'outer member list mismatch'
        Assert-HandleFixture ($innerIds.Count -eq 1 -and $innerIds -contains $worker.DiagnosticId) 'inner member list mismatch'
        Start-Sleep -Milliseconds 200
        Assert-HandleFixture (!(Test-Path -LiteralPath $ownerMarker) -and !(Test-Path -LiteralPath $workerMarker) -and !(Test-Path -LiteralPath $canaryMarker)) 'execution observed before explicit resume'
        $owner.Resume();$worker.Resume();$canary.Resume()
        Wait-HandleFixture {(Test-Path -LiteralPath $ownerMarker) -and (Test-Path -LiteralPath $workerMarker) -and (Test-Path -LiteralPath $canaryMarker)}
        $inner.Dispose()
        $workerPid=$worker.DiagnosticId;$ownerPid=$owner.DiagnosticId
        $workerExitedBeforeRelease=$worker.WaitExited(5000)
        $workerIdentityBeforeRelease=$worker.IdentityStillOriginal
        $workerInOuterAfterExit=$false;$workerMembershipError=$null
        try {$workerInOuterAfterExit=$worker.IsIn($outer)} catch {$workerMembershipError=$_.Exception.Message}
        $beforeRelease=@($outer.GetProcessIds())
        $beforeExtraNames=@()
        foreach($candidate in $beforeRelease){if($candidate -ne [long]$ownerPid -and $candidate -ne [long]$workerPid){$p=Get-Process -Id ([int]$candidate) -ErrorAction SilentlyContinue;if($null -eq $p){$beforeExtraNames+='unresolved'}else{$beforeExtraNames+=$p.ProcessName;$p.Dispose()}}}
        $script:outerBeforeRelease=[ordered]@{
            count=$beforeRelease.Count
            ownerPresent=[bool]($beforeRelease -contains [long]$ownerPid)
            workerPresent=[bool]($beforeRelease -contains [long]$workerPid)
            extraProcessNames=$beforeExtraNames
            activeProcesses=$outer.GetActiveProcessCount()
            creatorInOuter=$outer.ContainsCurrentProcess()
            cleanupActiveProcesses=$cleanup.GetActiveProcessCount()
            workerInOuterAfterExit=$workerInOuterAfterExit
            workerMembershipError=$workerMembershipError
            workerExited=$workerExitedBeforeRelease
            workerIdentity=$workerIdentityBeforeRelease
        }
        Assert-HandleFixture ($workerExitedBeforeRelease -and $workerIdentityBeforeRelease) 'inner worker exit or original identity unconfirmed'
        $worker.Dispose() # Release the retained original process/thread handles only after identity-bound exit proof.
        Assert-HandleFixture (!$owner.WaitExited(0) -and !$canary.WaitExited(0)) 'inner close affected unrelated role'
        $script:outerAfterInner=$null
        try {
            Wait-HandleFixture {
                $remaining=@($outer.GetProcessIds())
                $extraNames=@()
                foreach($candidate in $remaining){if($candidate -ne [long]$ownerPid -and $candidate -ne [long]$workerPid){$p=Get-Process -Id ([int]$candidate) -ErrorAction SilentlyContinue;if($null -eq $p){$extraNames+='unresolved'}else{$extraNames+=$p.ProcessName;$p.Dispose()}}}
                $script:outerAfterInner=[ordered]@{
                    count=$remaining.Count
                    ownerPresent=[bool]($remaining -contains [long]$ownerPid)
                    workerPresent=[bool]($remaining -contains [long]$workerPid)
                    extraProcessNames=$extraNames
                    activeProcesses=$outer.GetActiveProcessCount()
                    creatorInOuter=$outer.ContainsCurrentProcess()
                    cleanupActiveProcesses=$cleanup.GetActiveProcessCount()
                    ownerAlive=(!$owner.WaitExited(0))
                    ownerInOuter=$owner.IsIn($outer)
                }
                $script:outerAfterInner.count -eq 2 -and $script:outerAfterInner.ownerPresent -and !$script:outerAfterInner.workerPresent -and $script:outerAfterInner.extraProcessNames.Count -eq 1 -and $script:outerAfterInner.extraProcessNames[0] -eq 'conhost' -and $script:outerAfterInner.activeProcesses -eq 2 -and $script:outerAfterInner.cleanupActiveProcesses -eq 2
            }
        } catch {
            $before=ConvertTo-Json -Compress $script:outerBeforeRelease
            $after=ConvertTo-Json -Compress $script:outerAfterInner
            throw [InvalidOperationException]::new("outer Job did not retain only Owner plus its console host; before=$before; after=$after")
        }
        $outer.Dispose()
        Assert-HandleFixture ($owner.WaitExited(5000) -and $owner.IdentityStillOriginal) 'outer owner exit unconfirmed'
        Wait-HandleFixture {$cleanup.GetActiveProcessCount() -eq 0}
        Assert-HandleFixture (@($cleanup.GetProcessIds()).Count -eq 0) 'outer close left a process in the independent cleanup Job'
        Assert-HandleFixture (!$canary.WaitExited(0) -and $canary.IdentityStillOriginal) 'outer close affected foreign canary'
        $size=(Get-Item -LiteralPath $canaryMarker).Length
        Wait-HandleFixture {(Get-Item -LiteralPath $canaryMarker).Length -gt $size}
        [ordered]@{bothJobsBeforeResume=$true;markersAbsentBeforeResume=$true;innerWorkerExited=$true;outerJobRetainedConsoleHost=$true;outerOwnerExited=$true;outerAndConsoleHostDrained=$true;foreignCanaryResponsive=$true}
    }finally{Close-HandleFixtures @($worker,$owner,$canary,$inner,$outer,$canaryJob,$cleanup)}
}
Invoke-HandleCase 'H03-retained-exited-identity' {
    $first=$null;$second=$null;$exited=$null;$canary=$null
    $firstMarker=Join-Path $root 'retained-exit.flag';$canaryMarker=Join-Path $root 'retained-canary.flag'
    try{
        $first=[SpikeJob]::new();$second=[SpikeJob]::new()
        $exited=$first.CreateSuspendedFixture($node,$fixture,$firstMarker,$true,$null)
        $original=$exited.DiagnosticId
        $exited.Resume()
        Assert-HandleFixture ($exited.WaitExited(5000) -and (Test-Path -LiteralPath $firstMarker)) 'natural fixture exit missing'
        Assert-HandleFixture ($exited.IdentityStillOriginal -and $exited.DiagnosticId -eq $original) 'retained exited identity changed'
        $canary=$second.CreateSuspendedFixture($node,$fixture,$canaryMarker,$false,$null)
        Assert-HandleFixture ($canary.DiagnosticId -ne $original -and !$canary.IsIn($first)) 'retained identity not distinct'
        $canary.Resume();Wait-HandleFixture {Test-Path -LiteralPath $canaryMarker}
        $rejected=$false;try{$exited.Resume()}catch{$rejected=$true}
        Assert-HandleFixture $rejected 'exited original accepted resume'
        $first.Dispose()
        Assert-HandleFixture ($exited.WaitExited(0) -and !$canary.WaitExited(0)) 'wrong identity affected canary'
        $exited.Dispose();$exited.Dispose()
        $rejected=$false;try{$null=$exited.WaitExited(0)}catch{$rejected=$true}
        Assert-HandleFixture $rejected 'disposed handle accepted'
        [ordered]@{naturalExit=$true;retainedIdentity=$true;distinctCanary=$true;staleResumeRejected=$true;disposedHandleRejected=$true;pidReuseObserved=$false}
    }finally{Close-HandleFixtures @($exited,$canary,$first,$second)}
}
Invoke-HandleCase 'H05-abort-before-resume' {
    $job=$null;$child=$null;$marker=Join-Path $root 'aborted.flag'
    try{
        $job=[SpikeJob]::new()
        $child=$job.CreateSuspendedFixture($node,$fixture,$marker,$false,$null)
        Assert-HandleFixture ($child.IsIn($job) -and !$child.WaitExited(0)) 'suspended original missing'
        $job.Dispose()
        Assert-HandleFixture ($child.WaitExited(5000) -and $child.IdentityStillOriginal) 'suspended abort exit unconfirmed'
        Assert-HandleFixture (!(Test-Path -LiteralPath $marker)) 'aborted fixture executed'
        [ordered]@{originalExited=$true;noMarker=$true}
    }finally{Close-HandleFixtures @($child,$job)}
}
Invoke-HandleCase 'H05-H09-native-failure-no-fallback' {
    $job=$null;$closed=$null;$unexpected=$null;$marker=Join-Path $root 'invalid.flag'
    try{
        $job=[SpikeJob]::new();$closed=[SpikeJob]::new();$closed.Dispose()
        $bad=Join-Path $root 'invalid-image'
        New-Item -ItemType Directory -Path $bad | Out-Null
        $badExe=Join-Path $bad 'node.exe';[IO.File]::WriteAllText($badExe,'not an executable')
        $nativeRejected=$false;$nativeError=0
        try{$unexpected=$job.CreateSuspendedFixture($badExe,$fixture,$marker,$false,$null)}
        catch{$cause=$_.Exception.GetBaseException();if($cause -is [ComponentModel.Win32Exception]){$nativeRejected=$true;$nativeError=$cause.NativeErrorCode}else{throw}}
        Assert-HandleFixture ($nativeRejected -and $nativeError -ne 0) 'real native creation failure not observed'
        Assert-HandleFixture (@($job.GetProcessIds()).Count -eq 0 -and !(Test-Path -LiteralPath $marker)) 'failed creation left member or execution'
        $closedRejected=$false;try{$unexpected=$job.CreateSuspendedFixture($node,$fixture,$marker,$false,$closed)}catch{$closedRejected=$true}
        Assert-HandleFixture $closedRejected 'closed Job accepted'
        $duplicateRejected=$false;try{$unexpected=$job.CreateSuspendedFixture($node,$fixture,$marker,$false,$job)}catch{$duplicateRejected=$true}
        Assert-HandleFixture $duplicateRejected 'duplicate Job accepted'
        Assert-HandleFixture (@($job.GetProcessIds()).Count -eq 0 -and !(Test-Path -LiteralPath $marker)) 'invalid request left member or execution'
        [ordered]@{nativeRejected=$true;nativeError=$nativeError;closedJobRejected=$true;duplicateJobRejected=$true;noMember=$true;noMarker=$true}
    }finally{Close-HandleFixtures @($unexpected,$closed,$job)}
}
$summary=[ordered]@{platform=$env:OS;pointerSize=[IntPtr]::Size;psVersion=$PSVersionTable.PSVersion.ToString();creatorInAnyJob=[SpikeJob]::CreatorInAnyJob();sha=$env:GITHUB_SHA;cases=@($results.ToArray());passed=@($results | Where-Object {$_.ok}).Count;failed=@($results | Where-Object {!$_.ok}).Count}
$summary | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath (Join-Path $root 'summary.json') -Encoding UTF8
if($summary.failed -ne 0 -or $summary.passed -ne 4){exit 1}
exit 0
