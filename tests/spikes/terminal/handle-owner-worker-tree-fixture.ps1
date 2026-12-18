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
    $innerActive=$inner.GetActiveProcessCount()
    $outerActive=$cleanup.GetActiveProcessCount()
    $processRows=@(Get-CimInstance -ClassName Win32_Process -ErrorAction Stop)
    $rowsById=@{}
    foreach($row in $processRows){$rowsById[[string]$row.ProcessId]=$row}
    $innerRows=@()
    foreach($id in $innerIds){
        $key=[string]$id
        if($rowsById.ContainsKey($key)){$innerRows+=,$rowsById[$key]}else{$innerRows+=,$null}
    }
    $workerDescendantRows=@($innerRows | Where-Object { $null -ne $_ -and $_.Name -ieq 'node.exe' -and [long]$_.ProcessId -ne $workerPid })
    $workerDescendantPid=0
    if($workerDescendantRows.Count -eq 1){$workerDescendantPid=[long]$workerDescendantRows[0].ProcessId}
    $innerDetails=@()
    foreach($row in $innerRows){
        if($null -eq $row){
            $innerDetails+=,[ordered]@{role='unavailable';name='unavailable';parentIsOwner=$false;parentIsWorker=$false;parentIsWorkerDescendant=$false}
        }else{
            $id=[long]$row.ProcessId
            $role='unexpected'
            if($id -eq $workerPid){$role='worker'}
            elseif($id -eq $workerDescendantPid){$role='worker-descendant'}
            elseif($row.Name -ieq 'conhost.exe'){$role='console-host'}
            $parent=[long]$row.ParentProcessId
            $innerDetails+=,[ordered]@{
                role=$role;name=[string]$row.Name
                parentIsOwner=($parent -eq $ownerPid)
                parentIsWorker=($parent -eq $workerPid)
                parentIsWorkerDescendant=($parent -eq $workerDescendantPid)
            }
        }
    }
    $outerDetails=@()
    foreach($id in $outerIds){
        $key=[string]$id
        $row=$rowsById[$key]
        if($null -eq $row){
            $outerDetails+=,[ordered]@{role='unavailable';name='unavailable';parentIsOwner=$false;parentIsWorker=$false;parentIsWorkerDescendant=$false}
        }else{
            $idValue=[long]$row.ProcessId
            $role='unexpected'
            if($idValue -eq $ownerPid){$role='owner'}
            elseif($idValue -eq $workerPid){$role='worker'}
            elseif($idValue -eq $workerDescendantPid){$role='worker-descendant'}
            elseif($row.Name -ieq 'conhost.exe'){$role='console-host'}
            $parent=[long]$row.ParentProcessId
            $outerDetails+=,[ordered]@{
                role=$role;name=[string]$row.Name
                parentIsOwner=($parent -eq $ownerPid)
                parentIsWorker=($parent -eq $workerPid)
                parentIsWorkerDescendant=($parent -eq $workerDescendantPid)
            }
        }
    }
    $innerWorkerCount=@($innerDetails | Where-Object {$_.role -eq 'worker'}).Count
    $innerDescendantCount=@($innerDetails | Where-Object {$_.role -eq 'worker-descendant'}).Count
    $innerConsoleCount=@($innerDetails | Where-Object {$_.role -eq 'console-host'}).Count
    $innerUnexpectedCount=@($innerDetails | Where-Object {$_.role -notin @('worker','worker-descendant','console-host')}).Count
    $consoleForWorkerCount=@($innerDetails | Where-Object {$_.role -eq 'console-host' -and $_.parentIsWorker}).Count
    $consoleForDescendantCount=@($innerDetails | Where-Object {$_.role -eq 'console-host' -and $_.parentIsWorkerDescendant}).Count
    $descendantParentCount=@($innerDetails | Where-Object {$_.role -eq 'worker-descendant' -and $_.parentIsWorker}).Count
    $innerOwnerMember=($innerIds -contains $ownerPid)
    $outerOwnerMember=($outerIds -contains $ownerPid)
    $outerWorkerMember=($outerIds -contains $workerPid)
    $innerMissingOuter=@($innerIds | Where-Object {$outerIds -notcontains $_}).Count
    if($innerCount -ne 3 -or $innerActive -ne 3 -or $innerOwnerMember -or !$outerWorkerMember -or
       $innerWorkerCount -ne 1 -or $innerDescendantCount -ne 1 -or $innerConsoleCount -ne 1 -or
       $innerUnexpectedCount -ne 0 -or $descendantParentCount -ne 1 -or
       $consoleForWorkerCount -ne 1 -or $consoleForDescendantCount -ne 0 -or $innerMissingOuter -ne 0){
        $innerJson=ConvertTo-Json -InputObject @($innerDetails) -Compress -Depth 4
        $outerJson=ConvertTo-Json -InputObject @($outerDetails) -Compress -Depth 4
        throw "inner Job process tree mismatch; ids=$innerCount active=$innerActive ownerMember=$innerOwnerMember workerMember=$($innerIds -contains $workerPid) nodeRoots=$innerWorkerCount nodeDescendants=$innerDescendantCount consoleHosts=$innerConsoleCount unexpected=$innerUnexpectedCount descendantParent=$descendantParentCount consoleForWorker=$consoleForWorkerCount consoleForDescendant=$consoleForDescendantCount innerMissingOuter=$innerMissingOuter outerIds=$outerCount outerActive=$outerActive outerOwner=$outerOwnerMember outerWorker=$outerWorkerMember innerProcesses=$innerJson outerProcesses=$outerJson"
    }
    if($outerCount -ne 4 -or $outerActive -ne 4 -or !$outerOwnerMember -or $innerMissingOuter -ne 0){
        $outerJson=ConvertTo-Json -InputObject @($outerDetails) -Compress -Depth 4
        throw "outer Job process tree mismatch; ids=$outerCount active=$outerActive ownerMember=$outerOwnerMember workerMember=$outerWorkerMember processes=$outerJson"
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
        workerNodeProcessCount=$innerWorkerCount+$innerDescendantCount
        consoleHostProcessCount=$innerConsoleCount
        processTreeMembershipVerified=$true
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
