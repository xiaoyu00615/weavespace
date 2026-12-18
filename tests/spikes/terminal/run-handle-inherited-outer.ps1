param(
    [Parameter(Mandatory=$true)][string]$Evidence,
    [switch]$IndependentWindows
)
$ErrorActionPreference='Stop'
$here=$PSScriptRoot
. (Join-Path $here 'handshake-io.ps1')
if($IndependentWindows -and ($env:CI -or $env:GITHUB_ACTIONS)){
    throw 'H08 independent mode refuses CI'
}
if(Test-Path -LiteralPath $Evidence){throw 'expected fresh H08 evidence directory'}
New-Item -ItemType Directory -Path $Evidence | Out-Null
$root=(Resolve-Path -LiteralPath $Evidence).Path
if($env:OS -ne 'Windows_NT' -or [IntPtr]::Size -ne 8){throw 'Windows x64 only; no fallback'}
$node=& node -p 'process.execPath'
if($LASTEXITCODE -ne 0 -or !(Test-Path -LiteralPath $node -PathType Leaf)){throw 'Node executable unavailable'}
$fixture=Join-Path $here 'handle-marker-fixture.cjs'
$creatorScript=Join-Path $here 'handle-inherited-outer-fixture.ps1'
Add-Type -Path @((Join-Path $here 'SpikeJob.cs'),(Join-Path $here 'SpikeHandleLaunch.cs'))
$supervisorInAnyJob=[SpikeJob]::CreatorInAnyJob()
if($IndependentWindows -and $supervisorInAnyJob){throw 'H08 independent supervisor already belongs to a Job'}
function Assert-H08([bool]$Condition,[string]$Message){if(!$Condition){throw $Message}}
function Wait-H08Path([string]$Path,[string]$ErrorPath,[int]$Milliseconds=10000){
    $timer=[Diagnostics.Stopwatch]::StartNew()
    while($timer.ElapsedMilliseconds -lt $Milliseconds){
        if(Test-Path -LiteralPath $ErrorPath){throw (Read-HandshakeText -Path $ErrorPath)}
        if(Test-Path -LiteralPath $Path){return}
        Start-Sleep -Milliseconds 20
    }
    throw "H08 evidence deadline: $Path"
}
function Wait-H08Count([SpikeJob]$Job,[uint32]$Expected,[int]$Milliseconds=5000){
    $timer=[Diagnostics.Stopwatch]::StartNew()
    while($timer.ElapsedMilliseconds -lt $Milliseconds){
        if($Job.GetActiveProcessCount() -eq $Expected){return}
        Start-Sleep -Milliseconds 20
    }
    throw "H08 outer Job count deadline; expected $Expected"
}
function Start-H08Creator([string]$CaseRoot){
    $cleanup=[SpikeJob]::new()
    $start=Join-Path $CaseRoot 'start.gate'
    $create=Join-Path $CaseRoot 'create.gate'
    $cleanupHandleFile=Join-Path $CaseRoot 'cleanup-handle.txt'
    $readyCleanup=Join-Path $CaseRoot 'cleanup-ready.json'
    $readyTarget=Join-Path $CaseRoot 'target-ready.json'
    $release=Join-Path $CaseRoot 'release.gate'
    $errorPath=Join-Path $CaseRoot 'creator-error.txt'
    $marker=Join-Path $CaseRoot 'target.marker'
    $psi=New-Object Diagnostics.ProcessStartInfo
    $psi.FileName=Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
    $q={param([string]$v) '"' + $v.Replace('"','\"') + '"'}
    $argumentList=@(
        '-File',(& $q $creatorScript),
        '-StartGate',(& $q $start),'-CreateGate',(& $q $create),
        '-CleanupHandleFile',(& $q $cleanupHandleFile),'-ReadyCleanup',(& $q $readyCleanup),
        '-ReadyTarget',(& $q $readyTarget),'-ReleaseGate',(& $q $release),
        '-ErrorPath',(& $q $errorPath),'-ParentPid',[string]$PID,'-Node',(& $q $node),
        '-Fixture',(& $q $fixture),'-Marker',(& $q $marker)
    )
    $commonArgs=@('-NoLogo','-NoProfile','-NonInteractive','-WindowStyle','Hidden')
    # Historical CI mode is unchanged; independent mode obeys the machine policy.
    if(!$IndependentWindows){$commonArgs+=@('-ExecutionPolicy','Bypass')}
    $psi.Arguments=($commonArgs+$argumentList) -join ' '
    $psi.UseShellExecute=$false
    $psi.CreateNoWindow=$true
    $psi.WindowStyle=[Diagnostics.ProcessWindowStyle]::Hidden
    $psi.WorkingDirectory=$here
    $process=$null
    try{
        $process=[Diagnostics.Process]::Start($psi)
        if($null -eq $process){throw 'H08 creator process did not start'}
        $remoteCleanup=$cleanup.DuplicateJobHandleTo([uint32]$process.Id)
        [IO.File]::WriteAllText($cleanupHandleFile,$remoteCleanup.ToString('X'),[Text.Encoding]::ASCII)
        [IO.File]::WriteAllText($start,'go',[Text.Encoding]::ASCII)
        Wait-H08Path $readyCleanup $errorPath
        $info=ConvertFrom-Json (Read-HandshakeText -Path $readyCleanup)
        Assert-H08 $info.cleanupHandleAttached 'creator did not attach outer Job'
        Assert-H08 ($info.cleanupActiveProcesses -eq 0) 'outer Job not empty before creator assignment'
        Assert-H08 ($cleanup.GetActiveProcessCount() -eq 0) 'supervisor outer Job unexpectedly non-empty'
        Assert-H08 ($info.creatorInAnyJobBeforeAssignment -is [bool]) 'pre-assignment creator Job observation missing'
        if($IndependentWindows){Assert-H08 (!$info.creatorInAnyJobBeforeAssignment) 'H08 independent creator already belongs to a Job'}
        return [ordered]@{creatorInAnyJobBeforeAssignment=$info.creatorInAnyJobBeforeAssignment;process=$process;cleanup=$cleanup;creatorPSVersion=$info.creatorPSVersion;creatorOSVersion=$info.creatorOSVersion;start=$start;create=$create;cleanupHandleFile=$cleanupHandleFile;readyCleanup=$readyCleanup;readyTarget=$readyTarget;release=$release;errorPath=$errorPath;marker=$marker}
    }catch{
        if($process){try{if(!$process.HasExited){$process.Kill();[void]$process.WaitForExit(5000)}}catch{};try{$process.Dispose()}catch{}}
        try{$cleanup.Dispose()}catch{}
        throw
    }
}
function Stop-H08Creator($Case){
    $p=$Case.process
    if($p -and !$p.HasExited){$p.Kill()}
    if($p -and !$p.WaitForExit(5000)){throw 'H08 creator exit not observed'}
    if($p){$p.Dispose();$Case.process=$null}
}
function Close-H08Files($Case){
    foreach($p in @($Case.cleanupHandleFile,$Case.readyCleanup,$Case.readyTarget,$Case.start,$Case.create,$Case.release,$Case.errorPath)){
        if($p -and (Test-Path -LiteralPath $p)){Remove-Item -LiteralPath $p -Force -ErrorAction SilentlyContinue}
    }
}
function Read-H08Target($Case){
    [IO.File]::WriteAllText($Case.create,'create',[Text.Encoding]::ASCII)
    Wait-H08Path $Case.readyTarget $Case.errorPath
    $info=ConvertFrom-Json (Read-HandshakeText -Path $Case.readyTarget)
    Assert-H08 $info.creatorInOuterJob 'creator not in outer Job'
    Assert-H08 $info.targetInOuterJob 'worker did not inherit parent outer Job when JOB_LIST listed only inner Job'
    Assert-H08 $info.targetInInnerJob 'worker not in explicitly listed inner Job'
    Assert-H08 $info.targetIdentity 'original worker process identity mismatch'
    Assert-H08 $info.markerAbsent 'target executed before resume'
    Assert-H08 (!(Test-Path -LiteralPath $Case.marker)) 'target marker exists before resume'
    $remote=[Convert]::ToInt64($info.targetHandleHex,16)
    Assert-H08 ([SpikeHandleSupervisor]::GetProcessIdFromOriginalHandle($remote) -eq [uint32]$info.targetPid) 'duplicated original HANDLE identity differs'
    Assert-H08 ($Case.cleanup.GetActiveProcessCount() -ge 2) 'outer Job does not contain both creator and target'
    return $remote
}
function Invoke-H08CreatorExit {
    $caseRoot=Join-Path $root 'inner-job-closes-after-creator-exit';New-Item -ItemType Directory -Path $caseRoot|Out-Null
    $c=$null;$remote=0;$remoteClosed=$false;$cleanupClosed=$false
    try{
        $c=Start-H08Creator $caseRoot
        $remote=Read-H08Target $c
        Stop-H08Creator $c
        Assert-H08 ([SpikeHandleSupervisor]::WaitSignaled($remote,5000)) 'inner Job did not terminate worker when creator exited'
        [SpikeHandleSupervisor]::Close($remote);$remoteClosed=$true;$remote=0
        Wait-H08Count $c.cleanup 0
        Assert-H08 (!(Test-Path -LiteralPath $c.marker)) 'worker executed before resume'
        $c.cleanup.Dispose();$cleanupClosed=$true
        [ordered]@{creatorExited=$true;creatorInOuterJob=$true;workerInOuterJob=$true;workerInInnerJob=$true;outerJobHandleStayedWithSupervisor=$true;innerJobCloseKilledWorker=$true;outerJobEmpty=$true;markerAbsent=$true;creatorPSVersion=$c.creatorPSVersion;creatorOSVersion=$c.creatorOSVersion;creatorInAnyJobBeforeAssignment=$c.creatorInAnyJobBeforeAssignment}
    }finally{
        if($c -and $c.process){try{Stop-H08Creator $c}catch{}}
        if($remote -ne 0 -and !$remoteClosed){try{if(![SpikeHandleSupervisor]::WaitSignaled($remote,0)){[SpikeHandleSupervisor]::Terminate($remote,1);[void][SpikeHandleSupervisor]::WaitSignaled($remote,5000)}}catch{};try{[SpikeHandleSupervisor]::Close($remote)}catch{}}
        if($c -and !$cleanupClosed){try{$c.cleanup.Dispose()}catch{}}
        if($c){Close-H08Files $c}
    }
}
function Invoke-H08HostClose {
    $caseRoot=Join-Path $root 'host-last-outer-handle-close';New-Item -ItemType Directory -Path $caseRoot|Out-Null
    $c=$null;$remote=0;$remoteClosed=$false;$cleanupClosed=$false
    try{
        $c=Start-H08Creator $caseRoot
        $remote=Read-H08Target $c
        # The creator closed its duplicate before ReadyTarget; this is the last outer Job handle.
        $c.cleanup.Dispose();$cleanupClosed=$true
        Assert-H08 ($c.process.WaitForExit(5000)) 'creator survived last outer Job handle close'
        Assert-H08 ([SpikeHandleSupervisor]::WaitSignaled($remote,5000)) 'worker survived last outer Job handle close'
        [SpikeHandleSupervisor]::Close($remote);$remoteClosed=$true;$remote=0
        Assert-H08 (!(Test-Path -LiteralPath $c.marker)) 'worker executed before resume'
        [ordered]@{hostClosedLastOuterJobHandle=$true;creatorTerminated=$true;workerTerminated=$true;outerJobHandleWasSupervisorOnly=$true;markerAbsent=$true;creatorPSVersion=$c.creatorPSVersion;creatorOSVersion=$c.creatorOSVersion;creatorInAnyJobBeforeAssignment=$c.creatorInAnyJobBeforeAssignment}
    }finally{
        if($c -and $c.process){try{Stop-H08Creator $c}catch{}}
        if($remote -ne 0 -and !$remoteClosed){try{if(![SpikeHandleSupervisor]::WaitSignaled($remote,0)){[SpikeHandleSupervisor]::Terminate($remote,1);[void][SpikeHandleSupervisor]::WaitSignaled($remote,5000)}}catch{};try{[SpikeHandleSupervisor]::Close($remote)}catch{}}
        if($c -and !$cleanupClosed){try{$c.cleanup.Dispose()}catch{}}
        if($c){Close-H08Files $c}
    }
}
try{
    $cases=@()
    $cases+=Invoke-H08CreatorExit
    $cases+=Invoke-H08HostClose
    $summary=[ordered]@{
        platform=$env:OS
        pointerSize=[IntPtr]::Size
        psVersion=$PSVersionTable.PSVersion.ToString()
        osVersion=[Environment]::OSVersion.Version.ToString()
        osBuild=[Environment]::OSVersion.Version.Build
        supervisorInAnyJob=$supervisorInAnyJob
        independentMode=[bool]$IndependentWindows
        creatorPSVersion='Recorded per creator case'
        cases=$cases
        passed=$cases.Count
        failed=0
        outerJobHandleDuplicatedToCreatorAfterReady=$false
        targetOpenedByPid=$false
        targetTerminatedByPid=$false
        targetIdentityTransport='DuplicateHandle(original process HANDLE)'
    }
    $summary|ConvertTo-Json -Depth 8|Set-Content -LiteralPath (Join-Path $root 'summary.json') -Encoding UTF8
    Write-Output 'H08-RED-01 inherited outer Job + inner JOB_LIST PASS'
    Write-Output 'H08-RED-02 supervisor-only outer Job last-handle close PASS'
    exit 0
}catch{
    $summary=[ordered]@{platform=$env:OS;pointerSize=[IntPtr]::Size;psVersion=$PSVersionTable.PSVersion.ToString();osVersion=[Environment]::OSVersion.Version.ToString();osBuild=[Environment]::OSVersion.Version.Build;supervisorInAnyJob=$supervisorInAnyJob;independentMode=[bool]$IndependentWindows;cases=@([ordered]@{ok=$false;error=$_.Exception.Message;stack=$_.ScriptStackTrace});passed=0;failed=1;outerJobHandleDuplicatedToCreatorAfterReady=$false;targetOpenedByPid=$false;targetTerminatedByPid=$false}
    $summary|ConvertTo-Json -Depth 8|Set-Content -LiteralPath (Join-Path $root 'summary.json') -Encoding UTF8
    Write-Output "H08-RED-01 FAIL: $($_.Exception.Message)"
    exit 1
}
