param([Parameter(Mandatory=$true)][string]$Evidence)
$ErrorActionPreference = 'Stop'
$here = $PSScriptRoot
Add-Type -Path (Join-Path $here 'SpikeJob.cs')
# Resolve the executable that actually ran, not every PATH match.
$node = & node -p 'process.execPath'
if ($LASTEXITCODE -ne 0 -or $node -isnot [string] -or ![IO.Path]::IsPathFullyQualified($node) -or !(Test-Path -LiteralPath $node -PathType Leaf)) { throw 'Failed to resolve exactly one existing Node executable' }
$version = & $node --version
if ($LASTEXITCODE -ne 0 -or $version -ne 'v22.23.5') { throw 'Resolved Node version mismatch' }
Write-Host "Resolved one Node executable: $node ($version)"
$Evidence = [IO.Path]::GetFullPath($Evidence)
New-Item -ItemType Directory -Force $Evidence | Out-Null
function Start-OwnedFixture([string[]]$Argv) {
    $start = [Diagnostics.ProcessStartInfo]::new()
    $start.FileName = $node
    $start.WorkingDirectory = $Evidence
    $start.UseShellExecute = $false
    $start.RedirectStandardInput = $true
    # The supervisor and PTY worker do not inherit GitHub runner credentials,
    # NODE_OPTIONS, preload hooks, or unrelated environment state.
    $start.Environment.Clear()
    foreach($key in @('SystemRoot','WINDIR','PATH','PATHEXT','ComSpec','USERPROFILE','HOMEDRIVE','HOMEPATH','TEMP','TMP','LOCALAPPDATA','APPDATA','SystemDrive')){
        $value=[Environment]::GetEnvironmentVariable($key)
        if($null -ne $value){$start.Environment[$key]=$value}
    }
    foreach($a in $Argv){$start.ArgumentList.Add($a)}
    $p = [Diagnostics.Process]::Start($start)
    if(!$p){throw 'fixture process not started'}
    return $p
}
function Wait-TreeReport($p,[string]$report){
    $deadline = [DateTime]::UtcNow.AddSeconds(25)
    while([DateTime]::UtcNow -lt $deadline){
        if(Test-Path $report){
            $r = Get-Content -Raw $report | ConvertFrom-Json
            if($r.phase -eq 'tree-ready'){return $r}
            if($r.phase -eq 'failed'){throw $r.error}
        }
        if($p.HasExited){throw "tree worker exited: $($p.ExitCode)"}
        Start-Sleep -Milliseconds 100
    }
    throw 'tree-ready timeout'
}
$results = @()
foreach($kind in @('cmd','powershell','interrupt','race','tree')){
    $dir=Join-Path $Evidence $kind
    New-Item -ItemType Directory -Force $dir | Out-Null
    $report=Join-Path $dir 'result.json'
    $j=$null; $p=$null; $shell=$null; $child=$null; $canary=$null
    $ok=$false; $failure=$null; $treeEvidence=$null
    try{
        $j=[SpikeJob]::new()
        $p=Start-OwnedFixture -Argv @((Join-Path $here 'worker.cjs'),$kind,$report,'dll')
        $j.Assign($p)
        $p.StandardInput.WriteLine('GO');$p.StandardInput.Flush();$p.StandardInput.Close()
        if($kind -eq 'tree'){
            $canary=Start-OwnedFixture -Argv @('-e','setInterval(()=>{},1000)')
            $r=Wait-TreeReport $p $report
            $shell=[Diagnostics.Process]::GetProcessById([int]$r.shellPid)
            $child=[Diagnostics.Process]::GetProcessById([int]$r.childPid)
            $null=$shell.Handle; $null=$child.Handle; $null=$canary.Handle
            $insideWorker=$j.Contains($p);$insideShell=$j.Contains($shell);$insideChild=$j.Contains($child)
            $outsideCanary=!$j.Contains($canary)
            $treeEvidence=@{worker=$insideWorker;shell=$insideShell;descendant=$insideChild;unrelatedOutside=$outsideCanary}
            $treeEvidence | ConvertTo-Json | Set-Content (Join-Path $dir 'membership.json')
            if(!$insideWorker -or !$insideShell -or !$insideChild -or !$outsideCanary){throw 'ownership containment failed'}
            $j.Dispose();$j=$null
            $w=$p.WaitForExit(8000);$s=$shell.WaitForExit(8000);$c=$child.WaitForExit(8000)
            $treeEvidence.workerExited=$w;$treeEvidence.shellExited=$s;$treeEvidence.descendantExited=$c;$treeEvidence.unrelatedAlive=!$canary.HasExited
            $treeEvidence | ConvertTo-Json | Set-Content (Join-Path $dir 'membership.json')
            if(!$w -or !$s -or !$c -or $canary.HasExited){throw 'job close cleanup failed'}
        }else{
            $deadline=[DateTime]::UtcNow.AddSeconds(90)
            $r=$null
            while([DateTime]::UtcNow -lt $deadline){
                if(Test-Path $report){
                    try{$r=Get-Content -Raw $report | ConvertFrom-Json}catch{$r=$null}
                    if($r -and $r.phase -eq 'failed'){throw "worker reported failure: $($r.error); active=$($r.activeHandles -join ',')"}
                }
                if($p.HasExited){break}
                Start-Sleep -Milliseconds 100
            }
            if(!$p.HasExited){throw "worker timeout; last phase=$($r.phase); active=$($r.activeHandles -join ',')"}
            $p.WaitForExit()
            if(!(Test-Path $report)){throw "no worker report, exit $($p.ExitCode)"}
            $r=Get-Content -Raw $report | ConvertFrom-Json
            if($p.ExitCode -ne 0 -or $r.phase -ne 'passed'){throw "worker exit $($p.ExitCode): $($r.error); active=$($r.activeHandles -join ',')"}
        }
        $ok=$true
    }catch{$failure=$_.Exception.Message}
    finally{
        if($j){$j.Dispose()}
        foreach($proc in @($child,$shell,$p,$canary)){
            if($null -ne $proc){try{if(!$proc.HasExited){$proc.Kill();$null=$proc.WaitForExit(5000)}}finally{$proc.Dispose()}}
        }
    }
    $results+=@{case=$kind;ok=$ok;error=$failure;tree=$treeEvidence}
    Write-Host "SPIKE $kind ok=$ok $failure"
    $results | ConvertTo-Json -Depth 8 | Set-Content (Join-Path $Evidence 'summary.json')
}
if($results.Count -ne 5 -or @($results|Where-Object {!$_.ok}).Count -ne 0){throw 'PTY feasibility gate failed; inspect first evidence'}
