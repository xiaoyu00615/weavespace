param(
    [Parameter(Mandatory=$true)][string]$StartGate,
    [Parameter(Mandatory=$true)][string]$CreateGate,
    [Parameter(Mandatory=$true)][string]$CleanupHandleFile,
    [Parameter(Mandatory=$true)][string]$ReadyCleanup,
    [Parameter(Mandatory=$true)][string]$ReadyTarget,
    [Parameter(Mandatory=$true)][string]$ReleaseGate,
    [Parameter(Mandatory=$true)][string]$InnerClosed,
    [Parameter(Mandatory=$true)][string]$FinalizeGate,
    [Parameter(Mandatory=$true)][string]$ErrorPath,
    [Parameter(Mandatory=$true)][uint32]$ParentPid,
    [Parameter(Mandatory=$true)][string]$Node,
    [Parameter(Mandatory=$true)][string]$Fixture,
    [Parameter(Mandatory=$true)][string]$RootMarker,
    [Parameter(Mandatory=$true)][string]$ChildMarker
)
$ErrorActionPreference='Stop'
$here=$PSScriptRoot
$timer=[Diagnostics.Stopwatch]::StartNew()
$cleanup=$null;$inner=$null;$target=$null
function Wait-OwnerTreeFile([string]$Path,[int]$Milliseconds=10000){
    $watch=[Diagnostics.Stopwatch]::StartNew()
    while($watch.ElapsedMilliseconds -lt $Milliseconds){
        if(Test-Path -LiteralPath $ErrorPath){throw ([IO.File]::ReadAllText($ErrorPath))}
        if(Test-Path -LiteralPath $Path){return}
        Start-Sleep -Milliseconds 20
    }
    throw "owner/worker tree gate timeout: $Path"
}
function Wait-OwnerTreeHeartbeat([string]$Path){
    Wait-OwnerTreeFile $Path
    $initial=(Get-Item -LiteralPath $Path).Length
    $watch=[Diagnostics.Stopwatch]::StartNew()
    while($watch.ElapsedMilliseconds -lt 5000){
        if(Test-Path -LiteralPath $ErrorPath){throw ([IO.File]::ReadAllText($ErrorPath))}
        if((Get-Item -LiteralPath $Path).Length -gt $initial){return}
        Start-Sleep -Milliseconds 20
    }
    throw "inert process-tree heartbeat missing: $Path"
}
try{
    while(!(Test-Path -LiteralPath $StartGate)){
        if($timer.ElapsedMilliseconds -gt 15000){throw 'owner/worker start gate timeout'}
        Start-Sleep -Milliseconds 20
    }
    Add-Type -Path @((Join-Path $here 'SpikeJob.cs'),(Join-Path $here 'SpikeHandleLaunch.cs'))
    $remoteCleanup=[Convert]::ToInt64([IO.File]::ReadAllText($CleanupHandleFile).Trim(),16)
    $cleanup=[SpikeJob]::AttachExistingHandle($remoteCleanup)
    $cleanup.AssignCurrentProcess()
    if(!$cleanup.ContainsCurrentProcess()){throw 'owner not associated with Host outer Job'}
    $outerBefore=$cleanup.GetActiveProcessCount()
    if($outerBefore -ne 1){throw "outer Job should contain only Owner before Worker creation; actual=$outerBefore"}
    [IO.File]::WriteAllText($ReadyCleanup,(ConvertTo-Json -Compress ([ordered]@{
        ownerInOuterJob=$true
        outerActiveProcesses=$outerBefore
        ownerPSVersion=$PSVersionTable.PSVersion.ToString()
        ownerOSVersion=[Environment]::OSVersion.Version.ToString()
    })),[Text.Encoding]::UTF8)
    Wait-OwnerTreeFile $CreateGate
    $inner=[SpikeJob]::new()
    $target=$inner.CreateSuspendedTreeFixture($Node,$Fixture,$RootMarker,$ChildMarker)
    $ownerInOuter=$cleanup.ContainsCurrentProcess()
    $workerInOuter=$target.IsIn($cleanup)
    $workerInInner=$target.IsIn($inner)
    if(!$ownerInOuter -or !$workerInOuter -or !$workerInInner){
        throw "nested Job membership missing; ownerOuter=$ownerInOuter workerOuter=$workerInOuter workerInner=$workerInInner"
    }
    if((Test-Path -LiteralPath $RootMarker) -or (Test-Path -LiteralPath $ChildMarker)){
        throw 'worker process tree executed before explicit resume'
    }
    $remoteWorker=$target.DuplicateProcessHandleTo($ParentPid)
    $target.Resume()
    Wait-OwnerTreeHeartbeat $RootMarker
    Wait-OwnerTreeHeartbeat $ChildMarker
    $innerIds=@($inner.GetProcessIds())
    $outerIds=@($cleanup.GetProcessIds())
    $innerCount=$innerIds.Count
    $outerCount=$outerIds.Count
    $ownerPid=[long]$PID
    $workerPid=[long]$target.DiagnosticId
    $innerHasOwner=($innerIds -contains $ownerPid)
    $innerHasWorker=($innerIds -contains $workerPid)
    $outerHasOwner=($outerIds -contains $ownerPid)
    $outerHasWorker=($outerIds -contains $workerPid)
    $innerUnknown=@($innerIds | Where-Object { $_ -ne $ownerPid -and $_ -ne $workerPid }).Count
    $outerUnknown=@($outerIds | Where-Object { $_ -ne $ownerPid -and $_ -ne $workerPid }).Count
    $innerActive=$inner.GetActiveProcessCount()
    $outerActive=$cleanup.GetActiveProcessCount()
    $processRows=@()
    $processQuery='available'
    try{$processRows=@(Get-CimInstance -ClassName Win32_Process -ErrorAction Stop)}catch{$processQuery='unavailable'}
    $innerDetails=@()
    foreach($id in $innerIds){
        $row=$processRows | Where-Object { [long]$_.ProcessId -eq [long]$id } | Select-Object -First 1
        if($null -eq $row){
            $innerDetails+=,[ordered]@{role='other';name='unavailable';parentIsOwner=$false;parentIsWorker=$false;parentInInnerJob=$false;parentInOuterJob=$false}
        }else{
            $role='other'
            if([long]$id -eq $ownerPid){$role='owner'}elseif([long]$id -eq $workerPid){$role='worker'}
            $parent=[long]$row.ParentProcessId
            $innerDetails+=,[ordered]@{
                role=$role;name=[string]$row.Name
                parentIsOwner=($parent -eq $ownerPid);parentIsWorker=($parent -eq $workerPid)
                parentInInnerJob=($innerIds -contains $parent);parentInOuterJob=($outerIds -contains $parent)
            }
        }
    }
    $outerDetails=@()
    foreach($id in $outerIds){
        $row=$processRows | Where-Object { [long]$_.ProcessId -eq [long]$id } | Select-Object -First 1
        if($null -eq $row){
            $outerDetails+=,[ordered]@{role='other';name='unavailable';parentIsOwner=$false;parentIsWorker=$false;parentInInnerJob=$false;parentInOuterJob=$false}
        }else{
            $role='other'
            if([long]$id -eq $ownerPid){$role='owner'}elseif([long]$id -eq $workerPid){$role='worker'}
            $parent=[long]$row.ParentProcessId
            $outerDetails+=,[ordered]@{
                role=$role;name=[string]$row.Name
                parentIsOwner=($parent -eq $ownerPid);parentIsWorker=($parent -eq $workerPid)
                parentInInnerJob=($innerIds -contains $parent);parentInOuterJob=($outerIds -contains $parent)
            }
        }
    }
    if($innerCount -ne 2){
        $innerJson=ConvertTo-Json -InputObject @($innerDetails) -Compress -Depth 4
        $outerJson=ConvertTo-Json -InputObject @($outerDetails) -Compress -Depth 4
        throw "inner Job count mismatch; ids=$innerCount active=$innerActive ownerMember=$innerHasOwner workerMember=$innerHasWorker unknown=$innerUnknown outerIds=$outerCount outerActive=$outerActive outerOwner=$outerHasOwner outerWorker=$outerHasWorker outerUnknown=$outerUnknown processQuery=$processQuery innerProcesses=$innerJson outerProcesses=$outerJson"
    }
    if($outerCount -ne 3){
        throw "outer Job count mismatch; ids=$outerCount active=$outerActive ownerMember=$outerHasOwner workerMember=$outerHasWorker unknown=$outerUnknown"
    }
    # Host becomes the sole outer Job handle owner before the test begins.
    $cleanup.Dispose()
    $cleanup=$null
    [IO.File]::WriteAllText($ReadyTarget,(ConvertTo-Json -Compress ([ordered]@{
        ownerInOuterJob=$ownerInOuter
        workerInOuterJob=$workerInOuter
        workerInInnerJob=$workerInInner
        innerJobProcessCount=$innerCount
        outerJobProcessCount=$outerCount
        workerIdentity=$target.IdentityStillOriginal
        workerPid=[string]$target.DiagnosticId
        workerHandleHex=$remoteWorker.ToString('X')
        rootHeartbeat=$true
        descendantHeartbeat=$true
        ownerPSVersion=$PSVersionTable.PSVersion.ToString()
        ownerOSVersion=[Environment]::OSVersion.Version.ToString()
    })),[Text.Encoding]::UTF8)
    Wait-OwnerTreeFile $ReleaseGate 30000
    # The Worker may already have been force-terminated by the supervisor.
    # Closing the inner Job must still terminate any surviving descendant.
    $target.Dispose()
    $target=$null
    $inner.Dispose()
    $inner=$null
    [IO.File]::WriteAllText($InnerClosed,(ConvertTo-Json -Compress ([ordered]@{
        innerJobLastHandleClosed=$true
        ownerStillAlive=$true
    })),[Text.Encoding]::UTF8)
    Wait-OwnerTreeFile $FinalizeGate 10000
}catch{
    try{[IO.File]::WriteAllText($ErrorPath,$_.Exception.ToString(),[Text.Encoding]::UTF8)}catch{}
    exit 1
}finally{
    if($target){try{$target.Dispose()}catch{}}
    if($inner){try{$inner.Dispose()}catch{}}
    if($cleanup){try{$cleanup.Dispose()}catch{}}
}
