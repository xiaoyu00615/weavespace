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
function Wait-TreeReport($p,[string]$report){
    $deadline=[DateTime]::UtcNow.AddSeconds(25)
    while([DateTime]::UtcNow -lt $deadline){
        if(Test-Path $report){$r=Get-Content -Raw $report|ConvertFrom-Json;if($r.phase -eq 'tree-ready'){return $r};if($r.phase -eq 'failed'){throw $r.error}}
        if($p.HasExited){throw "tree worker exited: $($p.ExitCode)"};Start-Sleep -Milliseconds 100
    }
    throw 'tree-ready timeout'
}
function Run-OwnedFixture([string]$kind,[string]$label) {
    $dir=Join-Path $Evidence $label;New-Item -ItemType Directory -Force $dir|Out-Null
    $report=Join-Path $dir 'result.json';$j=$null;$p=$null;$shell=$null;$child=$null;$canary=$null
    $ok=$false;$failure=$null;$ownedInfo=@();$treeEvidence=$null
    try{
        $j=[SpikeJob]::new()
        $p=Start-OwnedFixture -Argv @((Join-Path $here 'worker.cjs'),$kind,$report)
        $j.Assign($p);$p.StandardInput.WriteLine('GO');$p.StandardInput.Flush();$p.StandardInput.Close()
        if($kind -eq 'tree'){
            $canary=Start-OwnedFixture -Argv @('-e','setInterval(()=>{},1000)')
            $r=Wait-TreeReport $p $report
            $shell=[Diagnostics.Process]::GetProcessById([int]$r.shellPid);$child=[Diagnostics.Process]::GetProcessById([int]$r.childPid)
            $null=$shell.Handle;$null=$child.Handle;$null=$canary.Handle
            $insideWorker=$j.Contains($p);$insideShell=$j.Contains($shell);$insideChild=$j.Contains($child);$outsideCanary=!$j.Contains($canary)
            $treeEvidence=@{worker=$insideWorker;shell=$insideShell;descendant=$insideChild;unrelatedOutside=$outsideCanary}
            if(!$insideWorker -or !$insideShell -or !$insideChild -or !$outsideCanary){throw 'ownership containment failed'}
            $j.Dispose();$j=$null
            $w=$p.WaitForExit(8000);$s=$shell.WaitForExit(8000);$c=$child.WaitForExit(8000)
            $treeEvidence.workerExited=$w;$treeEvidence.shellExited=$s;$treeEvidence.descendantExited=$c;$treeEvidence.unrelatedAlive=!$canary.HasExited
            if(!$w -or !$s -or !$c -or $canary.HasExited){throw 'job close cleanup failed'}
        }else{
            $deadline=[DateTime]::UtcNow.AddSeconds(45);$r=$null
            while([DateTime]::UtcNow -lt $deadline){
                if(Test-Path $report){try{$r=Get-Content -Raw $report|ConvertFrom-Json}catch{$r=$null};if($r -and $r.phase -eq 'failed'){throw "worker reported failure: $($r.error)"}}
                if($p.HasExited){break};Start-Sleep -Milliseconds 100
            }
            if(!$p.HasExited){throw "worker timeout; last phase=$($r.phase); active=$($r.activeHandles -join ',')"}
            $p.WaitForExit()
            if(!(Test-Path $report)){throw "no worker report, exit $($p.ExitCode)"}
            $r=Get-Content -Raw $report|ConvertFrom-Json
            if($p.ExitCode -ne 0 -or $r.phase -ne 'passed'){throw "worker exit $($p.ExitCode): $($r.error)"}
            $ownedIds=@($j.GetProcessIds()|Where-Object {$_ -ne [long]$p.Id})
            foreach($id in $ownedIds){try{$proc=[Diagnostics.Process]::GetProcessById([int]$id);$ownedInfo+=@{pid=$id;name=$proc.ProcessName};$proc.Dispose()}catch{}}
            $outsideConhost=@()
            foreach($c in @(Get-CimInstance Win32_Process -Filter "Name='conhost.exe'")){
                if([long]$c.ParentProcessId -eq [long]$p.Id -and $ownedIds -notcontains [long]$c.ProcessId){$outsideConhost+= [long]$c.ProcessId}
            }
            if($outsideConhost.Count -gt 0){throw "ConPTY host outside owning Job: $($outsideConhost -join ',')"}
            $j.Dispose();$j=$null
            foreach($id in $ownedIds){
                try{$proc=[Diagnostics.Process]::GetProcessById([int]$id);if(!$proc.WaitForExit(8000)){throw "owned process $id ($($proc.ProcessName)) survived Job close"};$proc.Dispose()}catch [ArgumentException] {}
            }
        }
        $ok=$true
    }catch{$failure=$_.Exception.Message}
    finally{
        if($j){$j.Dispose()}
        foreach($proc in @($child,$shell,$p,$canary)){if($null -ne $proc){try{if(!$proc.HasExited){$proc.Kill();$null=$proc.WaitForExit(5000)}}finally{$proc.Dispose()}}}
    }
    return @{case=$label;ok=$ok;error=$failure;ownedAfterWorkerExit=$ownedInfo;tree=$treeEvidence}
}
$results=@()
foreach($spec in @(@{kind='cmd';label='cmd'},@{kind='powershell';label='ps51'},@{kind='interrupt';label='interrupt'})){$results+=Run-OwnedFixture $spec.kind $spec.label;Write-Host "SPIKE $($spec.label) $($results[-1].ok) $($results[-1].error)"}
for($i=0;$i -lt 12;$i++){$label=('race-{0:d2}' -f $i);$results+=Run-OwnedFixture 'race' $label;Write-Host "SPIKE $label $($results[-1].ok) $($results[-1].error)"}
$results+=Run-OwnedFixture 'tree' 'tree'
$results|ConvertTo-Json -Depth 8|Set-Content (Join-Path $Evidence 'summary.json')
if($results.Count -ne 16 -or @($results|Where-Object {!$_.ok}).Count -ne 0){throw 'PTY worker / Job Object feasibility gate failed; inspect raw evidence'}
