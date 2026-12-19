param([Parameter(Mandatory=$true)][string]$Evidence)
$ErrorActionPreference='Stop'
$here=$PSScriptRoot
. (Join-Path $here 'handshake-io.ps1')
if(Test-Path -LiteralPath $Evidence){throw 'expected fresh H08-RED-04B evidence directory'}
New-Item -ItemType Directory -Path $Evidence | Out-Null
$root=(Resolve-Path -LiteralPath $Evidence).Path
if($env:OS -ne 'Windows_NT' -or [IntPtr]::Size -ne 8){throw 'Windows x64 only; no fallback'}
$node=& node -p 'process.execPath'
if($LASTEXITCODE -ne 0 -or !(Test-Path -LiteralPath $node -PathType Leaf)){throw 'Node executable unavailable'}
$fixture=Join-Path $here 'handle-tree-marker-fixture.cjs'
$ownerScript=Join-Path $here 'handle-owner-worker-tree-fixture.ps1'
Add-Type -Path @((Join-Path $here 'SpikeJob.cs'),(Join-Path $here 'SpikeHandleLaunch.cs'))
$results=New-Object 'System.Collections.Generic.List[object]'
function Assert-H08B([bool]$Condition,[string]$Message){if(!$Condition){throw $Message}}
function Wait-H08BPath([string]$Path,[string]$ErrorPath,[int]$Milliseconds=10000){
    $watch=[Diagnostics.Stopwatch]::StartNew()
    while($watch.ElapsedMilliseconds -lt $Milliseconds){
        if($ErrorPath -and (Test-Path -LiteralPath $ErrorPath)){throw (Read-HandshakeText -Path $ErrorPath)}
        if(Test-Path -LiteralPath $Path){return}
        Start-Sleep -Milliseconds 20
    }
    throw "H08-RED-04B evidence deadline: $Path"
}
function Wait-H08BCount([SpikeJob]$Job,[uint32]$Expected,[int]$Milliseconds=5000){
    $watch=[Diagnostics.Stopwatch]::StartNew()
    while($watch.ElapsedMilliseconds -lt $Milliseconds){
        if($Job.GetActiveProcessCount() -eq $Expected){return}
        Start-Sleep -Milliseconds 20
    }
    throw "H08-RED-04B outer Job count deadline; expected $Expected, actual=$($Job.GetActiveProcessCount())"
}
function Wait-H08BGrowth([string]$Path,[long]$Initial,[int]$Milliseconds=3000){
    $watch=[Diagnostics.Stopwatch]::StartNew()
    while($watch.ElapsedMilliseconds -lt $Milliseconds){
        if((Get-Item -LiteralPath $Path).Length -gt $Initial){return}
        Start-Sleep -Milliseconds 20
    }
    throw "H08-RED-04B expected inert descendant heartbeat growth: $Path"
}
function Assert-H08BStable([string]$Path,[long]$Initial,[string]$Message){
    Start-Sleep -Milliseconds 250
    $current=(Get-Item -LiteralPath $Path).Length
    Assert-H08B ($current -eq $Initial) $Message
}
function Get-H08BJobProcessSummary([SpikeJob]$Job,[uint32]$OwnerPid,[uint32]$WorkerPid){
    $ids=@($Job.GetProcessIds())
    $rows=@(Get-CimInstance -ClassName Win32_Process -ErrorAction Stop)
    $byId=@{}
    foreach($row in $rows){$byId[[string]$row.ProcessId]=$row}
    $jobRows=@()
    foreach($id in $ids){
        $key=[string]$id
        if($byId.ContainsKey($key)){$jobRows+=,$byId[$key]}
    }
    $ownerCount=@($jobRows | Where-Object {[long]$_.ProcessId -eq [long]$OwnerPid}).Count
    $workerCount=@($jobRows | Where-Object {[long]$_.ProcessId -eq [long]$WorkerPid}).Count
    $descendants=@($jobRows | Where-Object {$_.Name -ieq 'node.exe' -and [long]$_.ProcessId -ne [long]$WorkerPid})
    $descendantPid=0
    if($descendants.Count -eq 1){$descendantPid=[long]$descendants[0].ProcessId}
    $consoleHosts=@($jobRows | Where-Object {$_.Name -ieq 'conhost.exe'})
    $otherCount=@($jobRows | Where-Object {
        ([long]$_.ProcessId -ne [long]$OwnerPid) -and
        ($_.Name -ine 'node.exe') -and ($_.Name -ine 'conhost.exe')
    }).Count
    [ordered]@{
        processCount=$ids.Count
        activeCount=$Job.GetActiveProcessCount()
        ownerCount=$ownerCount
        workerCount=$workerCount
        descendantCount=$descendants.Count
        consoleHostCount=$consoleHosts.Count
        otherCount=$otherCount
        descendantParentWorkerCount=@($descendants | Where-Object {[long]$_.ParentProcessId -eq [long]$WorkerPid}).Count
        consoleParentWorkerCount=@($consoleHosts | Where-Object {[long]$_.ParentProcessId -eq [long]$WorkerPid}).Count
        consoleParentDescendantCount=@($consoleHosts | Where-Object {[long]$_.ParentProcessId -eq [long]$descendantPid}).Count
    }
}
function Start-H08BOwner([string]$Name){
    $caseRoot=Join-Path $root $Name
    New-Item -ItemType Directory -Path $caseRoot | Out-Null
    $cleanup=[SpikeJob]::new()
    $paths=[ordered]@{
        start=Join-Path $caseRoot 'start.gate'
        create=Join-Path $caseRoot 'create.gate'
        cleanupHandleFile=Join-Path $caseRoot 'cleanup-handle.txt'
        readyCleanup=Join-Path $caseRoot 'owner-ready.json'
        readyTarget=Join-Path $caseRoot 'worker-ready.json'
        release=Join-Path $caseRoot 'release.gate'
        innerClosed=Join-Path $caseRoot 'inner-closed.json'
        finalize=Join-Path $caseRoot 'finalize.gate'
        errorPath=Join-Path $caseRoot 'owner-error.txt'
        rootMarker=Join-Path $caseRoot 'worker-root.marker'
        childMarker=Join-Path $caseRoot 'worker-descendant.marker'
    }
    $psi=New-Object Diagnostics.ProcessStartInfo
    $psi.FileName=Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    $q={param([string]$v) '"' + $v.Replace('"','\"') + '"'}
    $argumentList=@(
        '-NoLogo','-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass','-WindowStyle','Hidden','-File',(& $q $ownerScript),
        '-StartGate',(& $q $paths.start),'-CreateGate',(& $q $paths.create),
        '-CleanupHandleFile',(& $q $paths.cleanupHandleFile),'-ReadyCleanup',(& $q $paths.readyCleanup),
        '-ReadyTarget',(& $q $paths.readyTarget),'-ReleaseGate',(& $q $paths.release),
        '-InnerClosed',(& $q $paths.innerClosed),'-FinalizeGate',(& $q $paths.finalize),
        '-ErrorPath',(& $q $paths.errorPath),'-ParentPid',[string]$PID,
        '-Node',(& $q $node),'-Fixture',(& $q $fixture),
        '-RootMarker',(& $q $paths.rootMarker),'-ChildMarker',(& $q $paths.childMarker)
    )
    $psi.Arguments=$argumentList -join ' '
    $psi.UseShellExecute=$false
    $psi.CreateNoWindow=$true
    $psi.WindowStyle=[Diagnostics.ProcessWindowStyle]::Hidden
    $psi.WorkingDirectory=$here
    $process=$null;$remoteWorker=0
    try{
        $process=[Diagnostics.Process]::Start($psi)
        if($null -eq $process){throw 'owner process did not start'}
        $remoteCleanup=$cleanup.DuplicateJobHandleTo([uint32]$process.Id)
        [IO.File]::WriteAllText($paths.cleanupHandleFile,$remoteCleanup.ToString('X'),[Text.Encoding]::ASCII)
        [IO.File]::WriteAllText($paths.start,'go',[Text.Encoding]::ASCII)
        Wait-H08BPath $paths.readyCleanup $paths.errorPath
        $ownerInfo=ConvertFrom-Json (Read-HandshakeText -Path $paths.readyCleanup)
        Assert-H08B $ownerInfo.ownerInOuterJob 'Owner failed outer Job assignment'
        Assert-H08B ($ownerInfo.outerActiveProcesses -eq 1) 'outer Job not owner-only before worker creation'
        Assert-H08B ($cleanup.GetActiveProcessCount() -eq 1) 'supervisor outer Job not owner-only before worker creation'
        [IO.File]::WriteAllText($paths.create,'create',[Text.Encoding]::ASCII)
        Wait-H08BPath $paths.readyTarget $paths.errorPath
        $workerInfo=ConvertFrom-Json (Read-HandshakeText -Path $paths.readyTarget)
        $remoteWorker=[Convert]::ToInt64($workerInfo.workerHandleHex,16)
        Assert-H08B $workerInfo.ownerInOuterJob 'Owner not in outer Job'
        Assert-H08B $workerInfo.workerInOuterJob 'Worker did not inherit outer Job'
        Assert-H08B $workerInfo.workerInInnerJob 'Worker missing inner Job membership'
        Assert-H08B $workerInfo.workerIdentity 'worker original HANDLE identity mismatch'
        Assert-H08B ($workerInfo.innerJobProcessCount -eq 3) 'inner Job must contain Worker, one detached Node descendant and one Worker console host'
        Assert-H08B ($workerInfo.outerJobProcessCount -eq 4) 'outer Job must contain Owner plus the three-member Worker process tree'
        Assert-H08B ($workerInfo.workerNodeProcessCount -eq 2 -and $workerInfo.consoleHostProcessCount -eq 1) 'Worker process tree composition mismatch'
        Assert-H08B $workerInfo.processTreeMembershipVerified 'Worker process tree membership was not independently verified'
        Assert-H08B ([SpikeHandleSupervisor]::GetProcessIdFromOriginalHandle($remoteWorker) -eq [uint32]$workerInfo.workerPid) 'duplicated worker HANDLE identity differs'
        Assert-H08B ($cleanup.GetActiveProcessCount() -eq 4) 'supervisor outer Job count differs from owner evidence'
        Assert-H08B ((Get-Item -LiteralPath $paths.rootMarker).Length -gt 8) 'worker root did not produce a live heartbeat'
        Assert-H08B ((Get-Item -LiteralPath $paths.childMarker).Length -gt 8) 'worker descendant did not produce a live heartbeat'
        return [ordered]@{
            process=$process;cleanup=$cleanup;remoteWorker=$remoteWorker;remoteClosed=$false;cleanupClosed=$false
            paths=$paths;ownerPSVersion=$ownerInfo.ownerPSVersion;ownerOSVersion=$ownerInfo.ownerOSVersion
            workerPid=[uint32]$workerInfo.workerPid
            rootLength=(Get-Item -LiteralPath $paths.rootMarker).Length
            childLength=(Get-Item -LiteralPath $paths.childMarker).Length
        }
    }catch{
        if($remoteWorker -ne 0){try{if(![SpikeHandleSupervisor]::WaitSignaled($remoteWorker,0)){[SpikeHandleSupervisor]::Terminate($remoteWorker,1);[void][SpikeHandleSupervisor]::WaitSignaled($remoteWorker,5000)}}catch{};try{[SpikeHandleSupervisor]::Close($remoteWorker)}catch{}}
        if($process){try{if(!$process.HasExited){$process.Kill();[void]$process.WaitForExit(5000)}}catch{};try{$process.Dispose()}catch{}}
        try{$cleanup.Dispose()}catch{}
        foreach($name in @('cleanupHandleFile','readyTarget','readyCleanup','start','create','release','innerClosed','finalize')){
            $p=$paths[$name]
            if($p -and (Test-Path -LiteralPath $p)){Remove-Item -LiteralPath $p -Force -ErrorAction SilentlyContinue}
        }
        throw
    }
}
function Stop-H08BOwner($Case){
    $p=$Case.process
    if($p -and !$p.HasExited){$p.Kill()}
    if($p -and !$p.WaitForExit(5000)){throw 'Owner forced exit not observed'}
}
function Close-H08BCase($Case){
    if(!$Case){return}
    if($Case.process){
        try{if(!$Case.process.HasExited){Stop-H08BOwner $Case}}catch{}
        try{$Case.process.Dispose()}catch{}
    }
    if($Case.remoteWorker -ne 0 -and !$Case.remoteClosed){
        try{if(![SpikeHandleSupervisor]::WaitSignaled($Case.remoteWorker,0)){[SpikeHandleSupervisor]::Terminate($Case.remoteWorker,1);[void][SpikeHandleSupervisor]::WaitSignaled($Case.remoteWorker,5000)}}catch{}
        try{[SpikeHandleSupervisor]::Close($Case.remoteWorker)}catch{}
        $Case.remoteClosed=$true
    }
    if($Case.cleanup -and !$Case.cleanupClosed){try{$Case.cleanup.Dispose()}catch{};$Case.cleanupClosed=$true}
    foreach($name in @('cleanupHandleFile','readyCleanup','readyTarget','start','create','release','innerClosed','finalize')){
        $p=$Case.paths[$name]
        if($p -and (Test-Path -LiteralPath $p)){Remove-Item -LiteralPath $p -Force -ErrorAction SilentlyContinue}
    }
}
function Invoke-H08BForcedOwnerExit {
    $case=$null
    try{
        $case=Start-H08BOwner 'owner-forced-exit-with-active-worker-tree'
        $rootBefore=(Get-Item -LiteralPath $case.paths.rootMarker).Length
        $childBefore=(Get-Item -LiteralPath $case.paths.childMarker).Length
        Stop-H08BOwner $case
        Assert-H08B ([SpikeHandleSupervisor]::WaitSignaled($case.remoteWorker,5000)) 'Worker survived forced Owner exit and inner Job last-handle close'
        Wait-H08BCount $case.cleanup 0
        Assert-H08B (!(Test-Path -LiteralPath $case.paths.innerClosed)) 'forced Owner exit unexpectedly ran normal cleanup gate'
        Assert-H08BStable $case.paths.rootMarker (Get-Item -LiteralPath $case.paths.rootMarker).Length 'Worker root continued writing after Owner/inner Job close'
        Assert-H08BStable $case.paths.childMarker (Get-Item -LiteralPath $case.paths.childMarker).Length 'Worker descendant continued writing after Owner/inner Job close'
        [SpikeHandleSupervisor]::Close($case.remoteWorker);$case.remoteClosed=$true
        $case.cleanup.Dispose();$case.cleanupClosed=$true
        [ordered]@{
            case='forced-owner-exit-with-active-worker-tree';pass=$true
            ownerForcedExit=$true;workerTerminatedByInnerJobClose=$true;descendantTerminatedByInnerJobClose=$true
            outerJobDrained=$true;innerJobClosedByOwnerProcessExit=$true;targetOpenedByPid=$false;targetTerminatedByPid=$false
            ownerPSVersion=$case.ownerPSVersion;ownerOSVersion=$case.ownerOSVersion
        }
    }finally{Close-H08BCase $case}
}
function Invoke-H08BForcedWorkerExit {
    $case=$null
    try{
        $case=Start-H08BOwner 'worker-forced-exit-owner-retains-inner-job'
        [SpikeHandleSupervisor]::Terminate($case.remoteWorker,1)
        Assert-H08B ([SpikeHandleSupervisor]::WaitSignaled($case.remoteWorker,5000)) 'forced Worker exit not observed through original HANDLE'
        Wait-H08BCount $case.cleanup 2
        $rootAfterExit=(Get-Item -LiteralPath $case.paths.rootMarker).Length
        Assert-H08BStable $case.paths.rootMarker $rootAfterExit 'forced Worker exit left root marker writing'
        $childAfterExit=(Get-Item -LiteralPath $case.paths.childMarker).Length
        Wait-H08BGrowth $case.paths.childMarker $childAfterExit 3000
        Assert-H08B (!$case.process.HasExited) 'Owner exited when only Worker was terminated'
        $afterWorker=Get-H08BJobProcessSummary $case.cleanup ([uint32]$case.process.Id) $case.workerPid
        Assert-H08B ($afterWorker.processCount -eq 2 -and $afterWorker.activeCount -eq 2 -and
            $afterWorker.ownerCount -eq 1 -and $afterWorker.workerCount -eq 0 -and
            $afterWorker.descendantCount -eq 1 -and $afterWorker.consoleHostCount -eq 0 -and
            $afterWorker.otherCount -eq 0 -and $afterWorker.descendantParentWorkerCount -eq 1 -and
            $afterWorker.consoleParentDescendantCount -eq 0) ("post-Worker-exit process tree mismatch: " + (ConvertTo-Json -Compress $afterWorker))
        [IO.File]::WriteAllText($case.paths.release,'release',[Text.Encoding]::ASCII)
        Wait-H08BPath $case.paths.innerClosed $case.paths.errorPath
        Wait-H08BCount $case.cleanup 1
        $afterInnerClose=Get-H08BJobProcessSummary $case.cleanup ([uint32]$case.process.Id) $case.workerPid
        Assert-H08B ($afterInnerClose.processCount -eq 1 -and $afterInnerClose.activeCount -eq 1 -and
            $afterInnerClose.ownerCount -eq 1 -and $afterInnerClose.workerCount -eq 0 -and
            $afterInnerClose.descendantCount -eq 0 -and $afterInnerClose.consoleHostCount -eq 0 -and
            $afterInnerClose.otherCount -eq 0) ("post-inner-Job-close process tree mismatch: " + (ConvertTo-Json -Compress $afterInnerClose))
        Assert-H08BStable $case.paths.childMarker (Get-Item -LiteralPath $case.paths.childMarker).Length 'descendant survived Owner closing inner Job'
        [IO.File]::WriteAllText($case.paths.finalize,'finalize',[Text.Encoding]::ASCII)
        Assert-H08B ($case.process.WaitForExit(5000)) 'Owner did not exit after inner Job cleanup acknowledgement'
        Wait-H08BCount $case.cleanup 0
        [SpikeHandleSupervisor]::Close($case.remoteWorker);$case.remoteClosed=$true
        $case.cleanup.Dispose();$case.cleanupClosed=$true
        [ordered]@{
            case='forced-worker-exit-owner-closes-inner-job';pass=$true
            workerForcedExitByOriginalHandle=$true;ownerRemainedAlive=$true;descendantSurvivedWorkerExit=$true
            descendantTerminatedByInnerJobClose=$true;outerJobCounts=4;afterWorkerExit=2;afterInnerJobClose=1;finalOuterJobCount=0;consoleHostsInitially=1
            targetOpenedByPid=$false;targetTerminatedByPid=$false
            ownerPSVersion=$case.ownerPSVersion;ownerOSVersion=$case.ownerOSVersion
        }
    }finally{Close-H08BCase $case}
}
try{
    $results.Add((Invoke-H08BForcedOwnerExit))
    $results.Add((Invoke-H08BForcedWorkerExit))
    $summary=[ordered]@{
        platform=$env:OS;pointerSize=[IntPtr]::Size;psVersion=$PSVersionTable.PSVersion.ToString()
        osVersion=[Environment]::OSVersion.Version.ToString();osBuild=[Environment]::OSVersion.Version.Build
        cases=@($results.ToArray());passed=$results.Count;failed=0
        workerIdentityTransport='DuplicateHandle(original process HANDLE)'
        ownerTermination='retained System.Diagnostics.Process handle'
        processTreeFixture='fixed Node root plus one fixed Node descendant; one Windows conhost support process is explicitly accounted; no shell or arbitrary command'
        targetOpenedByPid=$false;targetTerminatedByPid=$false;innerJobHandleHeldByOwnerOnly=$true
    }
    $summary|ConvertTo-Json -Depth 8|Set-Content -LiteralPath (Join-Path $root 'summary.json') -Encoding UTF8
    Write-Output 'H08-RED-04B forced Owner exit with active Worker + descendant cleanup PASS'
    Write-Output 'H08-RED-04B forced Worker exit + Owner-held nested Job cleanup PASS'
    exit 0
}catch{
    $summary=[ordered]@{
        platform=$env:OS;pointerSize=[IntPtr]::Size;psVersion=$PSVersionTable.PSVersion.ToString()
        osVersion=[Environment]::OSVersion.Version.ToString();osBuild=[Environment]::OSVersion.Version.Build
        cases=@($results.ToArray());passed=$results.Count;failed=1
        error=$_.Exception.Message;stack=$_.ScriptStackTrace
        targetOpenedByPid=$false;targetTerminatedByPid=$false
    }
    $summary|ConvertTo-Json -Depth 8|Set-Content -LiteralPath (Join-Path $root 'summary.json') -Encoding UTF8
    Write-Output "H08-RED-04B FAIL: $($_.Exception.Message)"
    exit 1
}
