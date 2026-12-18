param(
    [Parameter(Mandatory=$true)][ValidateSet('job-list','unassigned')][string]$Mode,
    [Parameter(Mandatory=$true)][string]$StartGate,
    [Parameter(Mandatory=$true)][string]$CreateGate,
    [Parameter(Mandatory=$true)][string]$CleanupHandleFile,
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
# Preserve timing breadcrumbs in CI artifacts without changing the handshake or its deadlines.
$startupTrace=Join-Path (Split-Path -Parent $ReadyCleanup) 'creator-startup.trace'
function Write-H07StartupStage([string]$Stage){
    try{
        [IO.File]::AppendAllText($startupTrace, ('{0} {1}ms {2}' -f [DateTime]::UtcNow.ToString('o'),$timer.ElapsedMilliseconds,$Stage)+[Environment]::NewLine, [Text.Encoding]::ASCII)
    }catch{
        # Diagnostics must not affect pass/fail or cleanup.
    }
}
try{
    Write-H07StartupStage 'script-entered'
    while(!(Test-Path -LiteralPath $StartGate)){
        if($timer.ElapsedMilliseconds -gt 15000){throw 'creator start gate timeout'}
        Start-Sleep -Milliseconds 20
    }
    Write-H07StartupStage 'start-gate-observed'
    Add-Type -Path @((Join-Path $here 'SpikeJob.cs'),(Join-Path $here 'SpikeHandleLaunch.cs'))
    Write-H07StartupStage 'native-types-loaded'
    $remoteCleanup=[Convert]::ToInt64([IO.File]::ReadAllText($CleanupHandleFile).Trim(),16)
    $cleanup=[SpikeJob]::AttachExistingHandle($remoteCleanup)
    Write-H07StartupStage 'cleanup-handle-attached'
    [IO.File]::WriteAllText($ReadyCleanup,(ConvertTo-Json -Compress ([ordered]@{
        cleanupHandleAttached=$true
        cleanupActiveProcesses=$cleanup.GetActiveProcessCount()
        creatorPSVersion=$PSVersionTable.PSVersion.ToString()
        creatorOSVersion=[Environment]::OSVersion.Version.ToString()
        creatorInAnyJob=[SpikeJob]::CreatorInAnyJob()
    })),[Text.Encoding]::UTF8)
    Write-H07StartupStage 'cleanup-ready-written'
    while(!(Test-Path -LiteralPath $CreateGate)){
        if($timer.ElapsedMilliseconds -gt 25000){throw 'creator create gate timeout'}
        Start-Sleep -Milliseconds 20
    }
    $terminal=[SpikeJob]::new()
    if($Mode -eq 'job-list'){
        # Proposed path: assign outer cleanup + inner terminal Job at creation.
        $target=$terminal.CreateSuspendedFixture($Node,$Fixture,$Marker,$false,$null,$cleanup,$true)
    }else{
        # Legacy contrast: create suspended, assign only outer Job, then creator
        # dies before the later inner terminal Job assignment.
        $target=$terminal.CreateSuspendedUnassignedFixture($Node,$Fixture,$Marker,$false,$true)
        $target.AssignTo($cleanup)
    }
    $inTerminal=$target.IsIn($terminal)
    $inCleanup=$target.IsIn($cleanup)
    if($Mode -eq 'job-list' -and !$inTerminal){throw 'creation-time JOB_LIST membership missing'}
    if($Mode -eq 'unassigned' -and $inTerminal){throw 'suspended-assign control unexpectedly joined terminal Job'}
    if(!$inCleanup){throw 'target not associated with outer cleanup Job'}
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
    Write-H07StartupStage 'script-error'
    try{[IO.File]::WriteAllText($ErrorPath,$_.Exception.ToString(),[Text.Encoding]::UTF8)}catch{}
    exit 1
}finally{
    if($target){try{$target.Dispose()}catch{}}
    if($terminal){try{$terminal.Dispose()}catch{}}
    if($cleanup){try{$cleanup.Dispose()}catch{}}
}
