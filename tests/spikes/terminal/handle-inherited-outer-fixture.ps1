param(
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
$cleanup=$null;$inner=$null;$target=$null
try{
    while(!(Test-Path -LiteralPath $StartGate)){
        if($timer.ElapsedMilliseconds -gt 15000){throw 'H08 creator start gate timeout'}
        Start-Sleep -Milliseconds 20
    }
    Add-Type -Path @((Join-Path $here 'SpikeJob.cs'),(Join-Path $here 'SpikeHandleLaunch.cs'))
    $remoteCleanup=[Convert]::ToInt64([IO.File]::ReadAllText($CleanupHandleFile).Trim(),16)
    $cleanup=[SpikeJob]::AttachExistingHandle($remoteCleanup)
    [IO.File]::WriteAllText($ReadyCleanup,(ConvertTo-Json -Compress ([ordered]@{
        cleanupHandleAttached=$true
        creatorInAnyJobBeforeAssignment=[SpikeJob]::CreatorInAnyJob()
        cleanupActiveProcesses=$cleanup.GetActiveProcessCount()
        creatorPSVersion=$PSVersionTable.PSVersion.ToString()
        creatorOSVersion=[Environment]::OSVersion.Version.ToString()
    })),[Text.Encoding]::UTF8)
    while(!(Test-Path -LiteralPath $CreateGate)){
        if($timer.ElapsedMilliseconds -gt 25000){throw 'H08 creator create gate timeout'}
        Start-Sleep -Milliseconds 20
    }
    $cleanup.AssignCurrentProcess()
    if(!$cleanup.ContainsCurrentProcess()){throw 'creator not associated with outer Job'}
    $inner=[SpikeJob]::new()
    # Critical H08 case: JOB_LIST contains only the new inner Job.
    # The child must also inherit every Job in the creator's outer Job chain.
    $target=$inner.CreateSuspendedFixture($Node,$Fixture,$Marker,$false,$null,$null,$true)
    $creatorInOuter=$cleanup.ContainsCurrentProcess()
    $targetInOuter=$target.IsIn($cleanup)
    $targetInInner=$target.IsIn($inner)
    if(!$creatorInOuter -or !$targetInOuter -or !$targetInInner){
        throw "parent-chain inheritance failed; creator=$creatorInOuter targetOuter=$targetInOuter targetInner=$targetInInner"
    }
    if(Test-Path -LiteralPath $Marker){throw 'target executed before explicit resume'}
    $remoteTarget=$target.DuplicateProcessHandleTo($ParentPid)
    # Release the creator's only duplicate of the outer Job handle. The supervisor
    # is now the sole owner of that handle, while creator/target retain membership.
    $cleanup.Dispose()
    $cleanup=$null
    [IO.File]::WriteAllText($ReadyTarget,(ConvertTo-Json -Compress ([ordered]@{
        creatorInOuterJob=$creatorInOuter
        targetInOuterJob=$targetInOuter
        targetInInnerJob=$targetInInner
        targetIdentity=$target.IdentityStillOriginal
        targetPid=[string]$target.DiagnosticId
        targetHandleHex=$remoteTarget.ToString('X')
        markerAbsent=$true
        creatorPSVersion=$PSVersionTable.PSVersion.ToString()
        creatorOSVersion=[Environment]::OSVersion.Version.ToString()
    })),[Text.Encoding]::UTF8)
    while(!(Test-Path -LiteralPath $ReleaseGate)){
        if($timer.ElapsedMilliseconds -gt 30000){throw 'H08 creator release gate timeout'}
        Start-Sleep -Milliseconds 20
    }
}catch{
    try{[IO.File]::WriteAllText($ErrorPath,$_.Exception.ToString(),[Text.Encoding]::UTF8)}catch{}
    exit 1
}finally{
    if($target){try{$target.Dispose()}catch{}}
    if($inner){try{$inner.Dispose()}catch{}}
    if($cleanup){try{$cleanup.Dispose()}catch{}}
}
