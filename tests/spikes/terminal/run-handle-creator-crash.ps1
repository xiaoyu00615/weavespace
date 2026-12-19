param(
    [Parameter(Mandatory=$true)][string]$Evidence,
    [switch]$IndependentWindows
)
$ErrorActionPreference='Stop'
$here=$PSScriptRoot
. (Join-Path $here 'handshake-io.ps1')
if($IndependentWindows -and ($env:CI -or $env:GITHUB_ACTIONS)){
    throw 'H07 independent mode refuses CI'
}
if(Test-Path -LiteralPath $Evidence){throw 'expected fresh H07 evidence directory'}
New-Item -ItemType Directory -Path $Evidence | Out-Null
$root=(Resolve-Path -LiteralPath $Evidence).Path
if($env:OS -ne 'Windows_NT' -or [IntPtr]::Size -ne 8){throw 'Windows x64 only; no fallback'}
$node=& node -p 'process.execPath'
if($LASTEXITCODE -ne 0 -or !(Test-Path -LiteralPath $node -PathType Leaf)){throw 'Node executable unavailable'}
$fixture=Join-Path $here 'handle-marker-fixture.cjs'
$creatorScript=Join-Path $here 'handle-creator-fixture.ps1'
Add-Type -Path @((Join-Path $here 'SpikeJob.cs'),(Join-Path $here 'SpikeHandleLaunch.cs'))
$supervisorInAnyJob=[SpikeJob]::CreatorInAnyJob()
if($IndependentWindows -and $supervisorInAnyJob){throw 'H07 independent supervisor already belongs to a Job'}
$results=New-Object 'System.Collections.Generic.List[object]'
function Assert-H07([bool]$Condition,[string]$Message){if(!$Condition){throw $Message}}
function Wait-H07Path([string]$Path,[string]$ErrorPath,[int]$Milliseconds=10000){
    $timer=[Diagnostics.Stopwatch]::StartNew()
    while($timer.ElapsedMilliseconds -lt $Milliseconds){
        if(Test-Path -LiteralPath $ErrorPath){throw (Read-HandshakeText -Path $ErrorPath)}
        if(Test-Path -LiteralPath $Path){return}
        Start-Sleep -Milliseconds 20
    }
    throw "H07 evidence deadline: $Path"
}
function Wait-H07Count([SpikeJob]$Job,[uint32]$Expected,[int]$Milliseconds=5000){
    $timer=[Diagnostics.Stopwatch]::StartNew()
    while($timer.ElapsedMilliseconds -lt $Milliseconds){
        if($Job.GetActiveProcessCount() -eq $Expected){return}
        Start-Sleep -Milliseconds 20
    }
    throw "H07 cleanup Job count deadline; expected $Expected"
}
function Start-H07Creator([string]$Mode,[string]$CaseRoot){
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
        '-Mode',(& $q $Mode),'-StartGate',(& $q $start),'-CreateGate',(& $q $create),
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
        if($null -eq $process){throw 'creator process did not start'}
        # Duplicate only the cleanup Job handle into the creator; parent retains its own.
        $remoteCleanup=$cleanup.DuplicateJobHandleTo([uint32]$process.Id)
        [IO.File]::WriteAllText($cleanupHandleFile,$remoteCleanup.ToString('X'),[Text.Encoding]::ASCII)
        [IO.File]::WriteAllText($start,'go',[Text.Encoding]::ASCII)
        Wait-H07Path $readyCleanup $errorPath
        $info=ConvertFrom-Json (Read-HandshakeText -Path $readyCleanup)
        Assert-H07 $info.cleanupHandleAttached 'creator did not attach supervisor cleanup Job'
        Assert-H07 ($info.cleanupActiveProcesses -eq 0) 'cleanup Job not empty before target creation'
        Assert-H07 ($cleanup.GetActiveProcessCount() -eq 0) 'supervisor cleanup Job unexpectedly non-empty'
        Assert-H07 ($info.creatorInAnyJob -is [bool]) 'creator Job observation missing'
        if($IndependentWindows){Assert-H07 (!$info.creatorInAnyJob) 'H07 independent creator already belongs to a Job'}
        return [ordered]@{creatorInAnyJob=$info.creatorInAnyJob;process=$process;cleanup=$cleanup;creatorPSVersion=$info.creatorPSVersion;creatorOSVersion=$info.creatorOSVersion;start=$start;create=$create;cleanupHandleFile=$cleanupHandleFile;readyCleanup=$readyCleanup;readyTarget=$readyTarget;release=$release;errorPath=$errorPath;marker=$marker}
    }catch{
        if($process){try{if(!$process.HasExited){$process.Kill();[void]$process.WaitForExit(5000)}}catch{};try{$process.Dispose()}catch{}}
        try{$cleanup.Dispose()}catch{}
        throw
    }
}
function Stop-H07Creator($Case){
    $p=$Case.process
    if($p -and !$p.HasExited){$p.Kill()}
    if($p -and !$p.WaitForExit(5000)){throw 'creator exit not observed'}
    if($p){$p.Dispose();$Case.process=$null}
}
function Close-H07Files($Case){
    foreach($p in @($Case.cleanupHandleFile,$Case.readyCleanup,$Case.readyTarget,$Case.start,$Case.create,$Case.release,$Case.errorPath)){
        if($p -and (Test-Path -LiteralPath $p)){Remove-Item -LiteralPath $p -Force -ErrorAction SilentlyContinue}
    }
}
function Invoke-H07BeforeCreate {
    $caseRoot=Join-Path $root 'creator-before-create';New-Item -ItemType Directory -Path $caseRoot|Out-Null
    $c=$null;$cleanupClosed=$false
    try{
        $c=Start-H07Creator 'job-list' $caseRoot
        Assert-H07 (!(Test-Path -LiteralPath $c.readyTarget) -and !(Test-Path -LiteralPath $c.marker)) 'target exists before create gate'
        Stop-H07Creator $c
        Wait-H07Count $c.cleanup 0
        Assert-H07 (!(Test-Path -LiteralPath $c.readyTarget) -and !(Test-Path -LiteralPath $c.marker)) 'creator-before-create produced target'
        $c.cleanup.Dispose();$cleanupClosed=$true
        [ordered]@{creatorKilledBeforeCreate=$true;targetCreated=$false;markerAbsent=$true;cleanupJobEmpty=$true;creatorPSVersion=$c.creatorPSVersion;creatorOSVersion=$c.creatorOSVersion;creatorInAnyJob=$c.creatorInAnyJob}
    }finally{
        if($c -and $c.process){try{Stop-H07Creator $c}catch{}}
        if($c -and !$cleanupClosed){try{$c.cleanup.Dispose()}catch{}}
        if($c){Close-H07Files $c}
    }
}
function Invoke-H07CreatorExit([string]$Mode){
    $caseRoot=Join-Path $root $Mode;New-Item -ItemType Directory -Path $caseRoot|Out-Null
    $c=$null;$remoteTarget=0;$targetHandleClosed=$false;$cleanupClosed=$false
    try{
        $c=Start-H07Creator $Mode $caseRoot
        [IO.File]::WriteAllText($c.create,'create',[Text.Encoding]::ASCII)
        Wait-H07Path $c.readyTarget $c.errorPath
        $info=ConvertFrom-Json (Read-HandshakeText -Path $c.readyTarget)
        $remoteTarget=[Convert]::ToInt64($info.targetHandleHex,16)
        $targetPid=[uint32]$info.targetPid
        $duplicatedPid=[SpikeHandleSupervisor]::GetProcessIdFromOriginalHandle($remoteTarget)
        Assert-H07 $info.targetIdentity 'creator original target identity check failed'
        Assert-H07 ($duplicatedPid -eq $targetPid) 'duplicated original HANDLE identity differs'
        Assert-H07 $info.targetInCleanupJob 'target not associated with outer cleanup Job'
        Assert-H07 $info.markerAbsent 'target marker was present before creator exit'
        if($Mode -eq 'job-list'){Assert-H07 $info.targetInTerminalJob 'JOB_LIST target missing terminal Job membership'}
        else{Assert-H07 (!$info.targetInTerminalJob) 'suspended-assign control unexpectedly joined terminal Job'}
        Assert-H07 (!(Test-Path -LiteralPath $c.marker)) 'target executed before explicit resume'
        Assert-H07 ($c.cleanup.GetActiveProcessCount() -eq 1) 'target did not add exactly one process to cleanup Job'
        Stop-H07Creator $c
        if($Mode -eq 'job-list'){
            $exited=[SpikeHandleSupervisor]::WaitSignaled($remoteTarget,5000)
            Assert-H07 $exited 'creation-time Job target survived creator exit'
            [SpikeHandleSupervisor]::Close($remoteTarget);$targetHandleClosed=$true;$remoteTarget=0
            Wait-H07Count $c.cleanup 0
            Assert-H07 (!(Test-Path -LiteralPath $c.marker)) 'job-list target executed'
            $c.cleanup.Dispose();$cleanupClosed=$true
            [ordered]@{mode='job-list';targetInTerminalJob=$true;targetInCleanupJob=$true;duplicatedIdentityMatched=$true;creatorExitedBeforeResume=$true;targetExitedOnTerminalJobClose=$true;cleanupJobEmpty=$true;markerAbsent=$true;creatorPSVersion=$c.creatorPSVersion;creatorOSVersion=$c.creatorOSVersion;creatorInAnyJob=$c.creatorInAnyJob}
        }else{
            $exited=[SpikeHandleSupervisor]::WaitSignaled($remoteTarget,250)
            Assert-H07 (!$exited) 'legacy suspended-assign target unexpectedly died with creator'
            Wait-H07Count $c.cleanup 1
            Assert-H07 (!(Test-Path -LiteralPath $c.marker)) 'legacy suspended target executed before inner assignment'
            [SpikeHandleSupervisor]::Terminate($remoteTarget,1)
            Assert-H07 ([SpikeHandleSupervisor]::WaitSignaled($remoteTarget,5000)) 'supervisor could not terminate exact duplicated target HANDLE'
            [SpikeHandleSupervisor]::Close($remoteTarget);$targetHandleClosed=$true;$remoteTarget=0
            Wait-H07Count $c.cleanup 0
            $c.cleanup.Dispose();$cleanupClosed=$true
            [ordered]@{mode='unassigned';targetInTerminalJob=$false;targetInCleanupJob=$true;duplicatedIdentityMatched=$true;creatorExitedBeforeInnerAssign=$true;targetSurvivedCreatorExit=$true;supervisorTerminatedExactHandle=$true;cleanupJobEmpty=$true;markerAbsent=$true;creatorPSVersion=$c.creatorPSVersion;creatorOSVersion=$c.creatorOSVersion;creatorInAnyJob=$c.creatorInAnyJob}
        }
    }finally{
        if($c -and $c.process){try{Stop-H07Creator $c}catch{}}
        if($remoteTarget -ne 0 -and !$targetHandleClosed){
            try{if(![SpikeHandleSupervisor]::WaitSignaled($remoteTarget,0)){[SpikeHandleSupervisor]::Terminate($remoteTarget,1);[void][SpikeHandleSupervisor]::WaitSignaled($remoteTarget,5000)}}catch{}
            try{[SpikeHandleSupervisor]::Close($remoteTarget)}catch{}
        }
        if($c -and !$cleanupClosed){try{$c.cleanup.Dispose()}catch{}}
        if($c){Close-H07Files $c}
    }
}
try{
    $results.Add((Invoke-H07BeforeCreate))
    $results.Add((Invoke-H07CreatorExit 'job-list'))
    $results.Add((Invoke-H07CreatorExit 'unassigned'))
    $summary=[ordered]@{
        platform=$env:OS
        pointerSize=[IntPtr]::Size
        psVersion=$PSVersionTable.PSVersion.ToString()
        osVersion=[Environment]::OSVersion.Version.ToString()
        osBuild=[Environment]::OSVersion.Version.Build
        # Legacy field samples the process running this script (the supervisor).
        creatorInAnyJob=$supervisorInAnyJob
        supervisorInAnyJob=$supervisorInAnyJob
        independentMode=[bool]$IndependentWindows
        cases=@($results.ToArray())
        passed=$results.Count
        failed=0
        targetOpenedByPid=$false
        targetTerminatedByPid=$false
        targetIdentityTransport='DuplicateHandle(original process HANDLE)'
    }
    $summary|ConvertTo-Json -Depth 8|Set-Content -LiteralPath (Join-Path $root 'summary.json') -Encoding UTF8
    Write-Output 'H07-A-creator-before-create PASS'
    Write-Output 'H07-B-job-list-creator-exit-before-resume PASS'
    Write-Output 'H07-C-suspended-assign-gap-reproduced-and-cleaned PASS'
    exit 0
}catch{
    $results.Add([ordered]@{case='H07-FAIL';ok=$false;error=$_.Exception.Message;stack=$_.ScriptStackTrace})
    $summary=[ordered]@{platform=$env:OS;pointerSize=[IntPtr]::Size;psVersion=$PSVersionTable.PSVersion.ToString();osVersion=[Environment]::OSVersion.Version.ToString();osBuild=[Environment]::OSVersion.Version.Build;cases=@($results.ToArray());supervisorInAnyJob=$supervisorInAnyJob;independentMode=[bool]$IndependentWindows;passed=0;failed=1;targetOpenedByPid=$false;targetTerminatedByPid=$false}
    $summary|ConvertTo-Json -Depth 8|Set-Content -LiteralPath (Join-Path $root 'summary.json') -Encoding UTF8
    Write-Output "H07 FAIL: $($_.Exception.Message)"
    exit 1
}
