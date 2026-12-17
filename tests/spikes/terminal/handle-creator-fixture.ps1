param(
    [Parameter(Mandatory=$true)][ValidateSet('job-list','unassigned')][string]$Mode,
    [Parameter(Mandatory=$true)][string]$StartGate,
    [Parameter(Mandatory=$true)][string]$CreateGate,
    [Parameter(Mandatory=$true)][string]$ReadyCleanup,
    [Parameter(Mandatory=$true)][string]$ReadyTarget,
    [Parameter(Mandatory=$true)][string]$ReleaseGate,
    [Parameter(Mandatory=$true)][string]$ErrorPath,
    [Parameter(Mandatory=$true)][uint32]$ParentPid,
    [Parameter(Mandatory=$true)][string]$Node,
    [Parameter(Mandatory=$true)][string]$Fixture,
    [Parameter(Mandatory=$true)][string]$Marker
)
$ErrorActionPreference='Stop'
$here=$PSScriptRoot
$timer=[Diagnostics.Stopwatch]::StartNew()
$cleanup=$null;$terminal=$null;$target=$null
try{
    while(!(Test-Path -LiteralPath $StartGate)){
        if($timer.ElapsedMilliseconds -gt 15000){throw 'creator start gate timeout'}
        Start-Sleep -Milliseconds 20
    }
    Add-Type -Path @((Join-Path $here 'SpikeJob.cs'),(Join-Path $here 'SpikeHandleLaunch.cs'))
    $cleanup=[SpikeJob]::new()
    $cleanup.AssignCurrentProcess()
    $remoteCleanup=$cleanup.DuplicateJobHandleTo($ParentPid)
    [IO.File]::WriteAllText($ReadyCleanup,(ConvertTo-Json -Compress ([ordered]@{
        creatorAssignedToCleanup=$cleanup.ContainsCurrentProcess()
        cleanupHandleHex=$remoteCleanup.ToString('X')
    })),[Text.Encoding]::UTF8)
    while(!(Test-Path -LiteralPath $CreateGate)){
        if($timer.ElapsedMilliseconds -gt 25000){throw 'creator create gate timeout'}
        Start-Sleep -Milliseconds 20
    }
    $terminal=[SpikeJob]::new()
    if($Mode -eq 'job-list'){
        # Explicit ordered hierarchy: inherited test cleanup Job, then terminal Job.
        $target=$terminal.CreateSuspendedFixture($Node,$Fixture,$Marker,$false,$null,$cleanup,$true)
    }else{
        # Negative control: suspended process exists in cleanup Job, but not terminal Job.
        $target=$terminal.CreateSuspendedUnassignedFixture($Node,$Fixture,$Marker,$false,$true)
    }
    $inTerminal=$target.IsIn($terminal)
    $inCleanup=$target.IsIn($cleanup)
    if($Mode -eq 'job-list' -and !$inTerminal){throw 'creation-time JOB_LIST membership missing'}
    if($Mode -eq 'unassigned' -and $inTerminal){throw 'unassigned control unexpectedly joined terminal Job'}
    if(!$inCleanup){throw 'target did not inherit the independent cleanup Job'}
    if(Test-Path -LiteralPath $Marker){throw 'target executed before explicit resume'}
    $remoteTarget=$target.DuplicateProcessHandleTo($ParentPid)
    [IO.File]::WriteAllText($ReadyTarget,(ConvertTo-Json -Compress ([ordered]@{
        mode=$Mode
        targetInTerminalJob=$inTerminal
        targetInCleanupJob=$inCleanup
        targetIdentity=$target.IdentityStillOriginal
        targetPid=[string]$target.DiagnosticId
        targetHandleHex=$remoteTarget.ToString('X')
        markerAbsent=$true
    })),[Text.Encoding]::UTF8)
    while(!(Test-Path -LiteralPath $ReleaseGate)){
        if($timer.ElapsedMilliseconds -gt 30000){throw 'creator release gate timeout'}
        Start-Sleep -Milliseconds 20
    }
}catch{
    try{[IO.File]::WriteAllText($ErrorPath,$_.Exception.ToString(),[Text.Encoding]::UTF8)}catch{}
    exit 1
}finally{
    if($target){try{$target.Dispose()}catch{}}
    if($terminal){try{$terminal.Dispose()}catch{}}
    if($cleanup){try{$cleanup.Dispose()}catch{}}
}
