param([Parameter(Mandatory=$true)][string]$Evidence)
$ErrorActionPreference = 'Stop'
$here = $PSScriptRoot
Add-Type -Path (Join-Path $here 'SpikeJob.cs')
$node = & node -p 'process.execPath'
if ($LASTEXITCODE -ne 0 -or $node -isnot [string] -or ![IO.Path]::IsPathFullyQualified($node) -or !(Test-Path -LiteralPath $node -PathType Leaf)) { throw 'Failed to resolve exactly one existing Node executable' }
$version = & $node --version
if ($LASTEXITCODE -ne 0 -or $version -ne 'v22.23.5') { throw 'Resolved Node version mismatch' }
Write-Host "Resolved one Node executable: $node ($version)"
$Evidence = [IO.Path]::GetFullPath($Evidence)
New-Item -ItemType Directory -Force $Evidence | Out-Null
function Start-OwnedFixture([string[]]$Argv) {
    $start = [Diagnostics.ProcessStartInfo]::new()
    $start.FileName = $node; $start.WorkingDirectory = $Evidence
    $start.UseShellExecute = $false; $start.RedirectStandardInput = $true
    $start.Environment.Clear()
    foreach($key in @('SystemRoot','WINDIR','PATH','PATHEXT','ComSpec','USERPROFILE','HOMEDRIVE','HOMEPATH','TEMP','TMP','LOCALAPPDATA','APPDATA','SystemDrive','PSModulePath','ProgramFiles','ProgramFiles(x86)','ProgramW6432','PUBLIC','USERDOMAIN','LOGONSERVER','SESSIONNAME','PROCESSOR_ARCHITECTURE','PROCESSOR_IDENTIFIER','NUMBER_OF_PROCESSORS')){
        $value=[Environment]::GetEnvironmentVariable($key); if($null -ne $value){$start.Environment[$key]=$value}
    }
    foreach($a in $Argv){$start.ArgumentList.Add($a)}
    $p=[Diagnostics.Process]::Start($start); if(!$p){throw 'fixture process not started'}; return $p
}
# Hold actual process handles before teardown. Never infer ownership from a PID
# after closing the Job. Only the Job owner may terminate its associated tree.
function Capture-Owned($j,[hashtable]$held,[long]$processId,[bool]$required){
    if($held.ContainsKey($processId)){
        $proc=$held[$processId]
        if($required -and $proc.HasExited){throw "required owned process $processId already exited"}
        return
    }
    $proc=$null
    try{
        $proc=[Diagnostics.Process]::GetProcessById([int]$processId)
        $null=$proc.Handle
        if($proc.HasExited){if($required){throw "required owned process $processId exited"};return}
        if(!$j.Contains($proc)){throw "process $processId not in owning Job"}
        $held[$processId]=$proc;$proc=$null
    }catch [ArgumentException] {if($required){throw}}
    finally{if($null -ne $proc){$proc.Dispose()}}
}
function Capture-Job($j,[hashtable]$held){
    foreach($processId in $j.GetProcessIds()){Capture-Owned $j $held ([long]$processId) $false}
}
function Assert-NoOutsideConhost($j,$p,[hashtable]$held){
    foreach($c in @(Get-CimInstance Win32_Process -Filter "Name='conhost.exe' OR Name='OpenConsole.exe'")){
        if([long]$c.ParentProcessId -eq [long]$p.Id){
            Capture-Owned $j $held ([long]$c.ProcessId) $false
        }
    }
}
function Run-OwnedFixture([string]$kind,[string]$label) {
    $dir=Join-Path $Evidence $label;New-Item -ItemType Directory -Force $dir|Out-Null
    $report=Join-Path $dir 'result.json';$j=$null;$p=$null;$canary=$null;$held=@{}
    $ok=$false;$failure=$null;$treeEvidence=$null;$interruptEvidence=$null;$ownedInfo=@()
    $admitted=$false;$interruptAdmitted=$false;$interruptVerified=$false;$treeReady=$false
    $ptyShellProcessId=0L;$childId=0L
    try{
        $j=[SpikeJob]::new()
        $p=Start-OwnedFixture -Argv @((Join-Path $here 'worker.cjs'),$kind,$report)
        $j.Assign($p);Capture-Owned $j $held ([long]$p.Id) $true
        $p.StandardInput.WriteLine('GO');$p.StandardInput.Flush();$p.StandardInput.Close()
        if($kind -eq 'tree'){$canary=Start-OwnedFixture -Argv @('-e','setInterval(()=>{},1000)');$null=$canary.Handle}
        $deadline=[DateTime]::UtcNow.AddSeconds(80);$r=$null
        while([DateTime]::UtcNow -lt $deadline){
            if(Test-Path $report){
                try{$r=Get-Content -Raw $report|ConvertFrom-Json}catch{$r=$null}
                if($r){
                    if($r.phase -eq 'failed'){throw "worker reported failure: $($r.error)"}
                    if($r.phase -eq 'session-ready' -and !$admitted){
                        $ptyShellProcessId=[long]$r.shellPid;Capture-Owned $j $held $ptyShellProcessId $true
                        Capture-Job $j $held;Assert-NoOutsideConhost $j $p $held
                        $admitted=$true
                        Set-Content (Join-Path $dir 'session.go') 'GO'
                    }
                    if($r.phase -eq 'interrupt-ready' -and !$interruptAdmitted){
                        if(!$admitted){throw 'interrupt without session admission'}
                        $childId=[long]$r.childPid;Capture-Owned $j $held $childId $true
                        Capture-Job $j $held
                        $interruptEvidence=@{childOwnedAndAlive=$true;childExitedBeforeJobClose=$false;shellAliveAfterInterrupt=$false}
                        $interruptAdmitted=$true
                        Set-Content (Join-Path $dir 'interrupt.go') 'GO'
                    }
                    if($r.phase -eq 'interrupt-returned' -and !$interruptVerified){
                        if(!$interruptAdmitted){throw 'interrupt return without child handle'}
                        $interruptEvidence.childExitedBeforeJobClose=$held[$childId].WaitForExit(8000)
                        $interruptEvidence.shellAliveAfterInterrupt=!$held[$ptyShellProcessId].HasExited
                        if(!$interruptEvidence.childExitedBeforeJobClose -or !$interruptEvidence.shellAliveAfterInterrupt){throw 'Ctrl+C did not end child while keeping shell alive'}
                        $interruptVerified=$true
                        Set-Content (Join-Path $dir 'interrupt.checked') 'GO'
                    }
                    if($kind -eq 'tree' -and $r.phase -eq 'tree-ready'){
                        if(!$admitted){throw 'tree without session admission'}
                        $childId=[long]$r.childPid;Capture-Owned $j $held $childId $true
                        Capture-Job $j $held;Assert-NoOutsideConhost $j $p $held
                        $treeEvidence=@{worker=$j.Contains($p);shell=$j.Contains($held[$ptyShellProcessId]);descendant=$j.Contains($held[$childId]);unrelatedOutside=!$j.Contains($canary)}
                        if(!$treeEvidence.worker -or !$treeEvidence.shell -or !$treeEvidence.descendant -or !$treeEvidence.unrelatedOutside){throw 'ownership containment failed'}
                        $treeReady=$true;break
                    }
                }
            }
            if($p.HasExited){break};Start-Sleep -Milliseconds 80
        }
        if(!$admitted){throw 'session never admitted'}
        if($kind -eq 'tree'){
            if(!$treeReady){throw 'tree-ready timeout or worker exited early'}
        }else{
            if(!$p.HasExited){throw "worker timeout; last phase=$($r.phase)"}
            $p.WaitForExit()
            $r=Get-Content -Raw $report|ConvertFrom-Json
            if($p.ExitCode -ne 0 -or $r.phase -ne 'passed'){throw "worker exit $($p.ExitCode): $($r.error)"}
            if($kind -eq 'interrupt' -and !$interruptVerified){throw 'missing independent Ctrl+C process proof'}
            if(!$held[$ptyShellProcessId].HasExited){throw 'shell survived natural exit case before Job close'}
            if($kind -eq 'race'){
                $race=@($r.checks|Where-Object {$_.name -eq 'concurrent-exit-input'})
                if($race.Count -ne 1 -or $race[0].writes -le 0 -or !$race[0].exitObserved -or !$race[0].lateInputRejected){throw 'race proof missing'}
            }
        }
        Capture-Job $j $held;Assert-NoOutsideConhost $j $p $held
        $j.Dispose();$j=$null
        foreach($id in @($held.Keys)){
            $proc=$held[$id]
            $exited=$proc.WaitForExit(8000)
            $ownedInfo+=@{pid=$id;exited=$exited}
            if(!$exited){throw "held owned process $id survived Job close"}
        }
        if($kind -eq 'tree'){
            $treeEvidence.workerExited=$p.HasExited;$treeEvidence.shellExited=$held[$ptyShellProcessId].HasExited
            $treeEvidence.descendantExited=$held[$childId].HasExited;$treeEvidence.unrelatedAlive=!$canary.HasExited
            if(!$treeEvidence.workerExited -or !$treeEvidence.shellExited -or !$treeEvidence.descendantExited -or !$treeEvidence.unrelatedAlive){throw 'job close cleanup failed'}
        }
        $ok=$true
    }catch{$failure=$_.Exception.Message}
    finally{
        if($j){$j.Dispose()}
        foreach($proc in $held.Values){$proc.Dispose()}
        # Only kill the exact launched fixture/canary handles in failure cleanup.
        # Shell/descendants are owned and reaped by the Job; no PID/name kill.
        foreach($proc in @($p,$canary)){if($null -ne $proc){try{if(!$proc.HasExited){$proc.Kill();$null=$proc.WaitForExit(5000)}}finally{$proc.Dispose()}}}
    }
    return @{case=$label;ok=$ok;error=$failure;heldProcesses=$ownedInfo;tree=$treeEvidence;interrupt=$interruptEvidence}
}
$results=@()
function Add-Case([string]$kind,[string]$label){
    $r=Run-OwnedFixture $kind $label
    Write-Host "SPIKE $label $($r.ok) $($r.error)"
    return $r
}
foreach($spec in @(@{kind='cmd';label='cmd'},@{kind='powershell';label='ps51'},@{kind='interrupt';label='interrupt'})){
    $results+=Add-Case $spec.kind $spec.label
}
for($i=0;$i -lt 12;$i++){$results+=Add-Case 'cycle' ('cycle-{0:d2}' -f $i)}
for($i=0;$i -lt 12;$i++){$results+=Add-Case 'race' ('race-{0:d2}' -f $i)}
$results+=Add-Case 'tree' 'tree'
$results|ConvertTo-Json -Depth 8|Set-Content (Join-Path $Evidence 'summary.json')
if($results.Count -ne 28 -or @($results|Where-Object {!$_.ok}).Count -ne 0){throw 'PTY worker / Job Object feasibility gate failed; inspect raw evidence'}
