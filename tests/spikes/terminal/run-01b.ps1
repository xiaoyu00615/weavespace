param([Parameter(Mandatory=$true)][string]$Evidence)
$ErrorActionPreference='Stop'
$here=$PSScriptRoot
$node=& node -p 'process.execPath'
if($LASTEXITCODE -ne 0 -or !(Test-Path -LiteralPath $node -PathType Leaf)){throw 'Cannot resolve Node executable'}
if((& $node --version) -ne 'v22.23.5'){throw 'Node version mismatch'}
$Evidence=[IO.Path]::GetFullPath($Evidence)
New-Item -ItemType Directory -Force $Evidence|Out-Null
$keys=@('SystemRoot','WINDIR','PATH','PATHEXT','ComSpec','USERPROFILE','HOMEDRIVE','HOMEPATH','TEMP','TMP','LOCALAPPDATA','APPDATA','SystemDrive','PSModulePath','ProgramFiles','ProgramFiles(x86)','ProgramW6432','PUBLIC','USERDOMAIN','LOGONSERVER','SESSIONNAME','PROCESSOR_ARCHITECTURE','PROCESSOR_IDENTIFIER','NUMBER_OF_PROCESSORS')
function Start-Node([string[]]$argv,[string]$cwd){
  $s=[Diagnostics.ProcessStartInfo]::new();$s.FileName=$node;$s.WorkingDirectory=$cwd;$s.UseShellExecute=$false
  $s.Environment.Clear();foreach($key in $keys){$v=[Environment]::GetEnvironmentVariable($key);if($null -ne $v){$s.Environment[$key]=$v}}
  foreach($a in $argv){$s.ArgumentList.Add($a)}
  $p=[Diagnostics.Process]::Start($s);if(!$p){throw 'Node process start failed'};return $p
}
function Wait-Ready($owner,[string]$path){
  $deadline=[DateTime]::UtcNow.AddSeconds(35)
  while([DateTime]::UtcNow -lt $deadline){
    if(Test-Path $path){return (Get-Content -Raw $path|ConvertFrom-Json)}
    if($owner.HasExited){throw "Job owner exited before ready: $($owner.ExitCode)"}
    Start-Sleep -Milliseconds 100
  }
  throw 'Job owner ready timeout'
}
function Open-PidHandles($ids){
  $out=@()
  foreach($id in $ids){try{$p=[Diagnostics.Process]::GetProcessById([int]$id);$null=$p.Handle;$out+=,$p}catch [ArgumentException]{}}
  return ,$out
}
function Wait-HandlesGone($handles,[int]$timeout=10000){
  $left=@()
  foreach($p in $handles){if(!$p.WaitForExit($timeout)){$left+=@{pid=$p.Id;name=$p.ProcessName}}}
  return ,$left
}
$canaryDir=Join-Path $Evidence 'canary';New-Item -ItemType Directory -Force $canaryDir|Out-Null
$canary=Start-Node @('-e','setInterval(()=>{},1000)') $canaryDir
$results=@()
try{
  # Case A: Node Host process is hard-killed while it owns the Job handle.
  $dir=Join-Path $Evidence 'host-crash';New-Item -ItemType Directory -Force $dir|Out-Null
  $owner=Start-Node @((Join-Path $here 'owner.cjs'),'host-crash',$dir) $dir
  $ready=Wait-Ready $owner (Join-Path $dir 'ready.json')
  $expected=@([long]$ready.workerPid,[long]$ready.shellPid,[long]$ready.descendantPid)
  if(@($expected|Where-Object {$ready.jobPids -notcontains $_}).Count -gt 0){throw 'Host Job missing worker/shell/descendant'}
  if($ready.jobPids -contains [long]$ready.ownerPid){throw 'Host unexpectedly belongs to its own Job'}
  $handles=Open-PidHandles $ready.jobPids
  $workerConhost=@(Get-CimInstance Win32_Process -Filter "Name='conhost.exe'"|Where-Object {[long]$_.ParentProcessId -eq [long]$ready.workerPid})
  $outsideConhost=@($workerConhost|Where-Object {$ready.jobPids -notcontains [long]$_.ProcessId})
  $outsideHandles=Open-PidHandles @($outsideConhost|ForEach-Object {[long]$_.ProcessId})
  $owner.Kill();$null=$owner.WaitForExit(8000)
  $left=Wait-HandlesGone $handles 10000
  $outsideLeft=Wait-HandlesGone $outsideHandles 10000
  $canary.Refresh();$canaryAlive=!$canary.HasExited
  $hostResult=@{ownerKilled=$owner.HasExited;jobPids=$ready.jobPids;outsideConhostBeforeCrash=@($outsideConhost|ForEach-Object {[long]$_.ProcessId});jobSurvivors=$left;outsideConhostSurvivors=$outsideLeft;unrelatedCanaryAlive=$canaryAlive}
  $hostResult|ConvertTo-Json -Depth 6|Set-Content (Join-Path $dir 'result.json')
  foreach($p in $handles){$p.Dispose()};foreach($p in $outsideHandles){$p.Dispose()};$owner.Dispose()
  if(!$hostResult.ownerKilled -or $left.Count -gt 0 -or $outsideLeft.Count -gt 0 -or !$canaryAlive){throw 'Host crash did not clean exactly the owned process tree'}
  $results+=@{case='host-crash';ok=$true;evidence=$hostResult}

  # Case B: worker crashes while Host remains alive; Host then closes its Job.
  $dir=Join-Path $Evidence 'worker-crash';New-Item -ItemType Directory -Force $dir|Out-Null
  $owner=Start-Node @((Join-Path $here 'owner.cjs'),'worker-crash',$dir) $dir
  $ready=Wait-Ready $owner (Join-Path $dir 'ready.json')
  $expected=@([long]$ready.workerPid,[long]$ready.shellPid,[long]$ready.descendantPid)
  if(@($expected|Where-Object {$ready.jobPids -notcontains $_}).Count -gt 0){throw 'Host Job missing worker/shell/descendant'}
  $handles=Open-PidHandles $ready.jobPids
  New-Item -ItemType File -Force (Join-Path $dir 'kill-worker.signal')|Out-Null
  if(!$owner.WaitForExit(30000)){throw 'Host did not reap worker crash and close Job'}
  $workerResult=Get-Content -Raw (Join-Path $dir 'result.json')|ConvertFrom-Json
  $left=Wait-HandlesGone $handles 10000
  $canary.Refresh();$canaryAlive=!$canary.HasExited
  $ownerExitCode=$owner.ExitCode
  $survivorsAfterClose=@($workerResult.survivorsAfterClose|Where-Object {$null -ne $_})
  $leftItems=@($left|Where-Object {$null -ne $_})
  $workerEvidence=@{ownerExitCode=$ownerExitCode;workerExitCode=$workerResult.workerExitCode;workerSignal=$workerResult.workerSignal;shellAliveBeforeJobClose=$workerResult.shellAliveBeforeClose;descendantAliveBeforeJobClose=$workerResult.descendantAliveBeforeClose;pidsBeforeClose=$workerResult.pidsBeforeClose;survivorsAfterClose=$survivorsAfterClose;processHandlesSurviving=$leftItems;unrelatedCanaryAlive=$canaryAlive}
  $workerEvidence|ConvertTo-Json -Depth 6|Set-Content (Join-Path $dir 'verified-result.json')
  foreach($p in $handles){$p.Dispose()};$owner.Dispose()
  if($ownerExitCode -ne 0 -or $survivorsAfterClose.Count -gt 0 -or $leftItems.Count -gt 0 -or !$canaryAlive){throw 'Worker crash cleanup failed'}
  $results+=@{case='worker-crash';ok=$true;evidence=$workerEvidence}
  $results|ConvertTo-Json -Depth 8|Set-Content (Join-Path $Evidence 'summary.json')
  if($results.Count -ne 2){throw 'missing 01B cases'}
}finally{
  foreach($p in @($owner,$canary)){if($null -ne $p){try{if(!$p.HasExited){$p.Kill();$null=$p.WaitForExit(5000)}}catch{};$p.Dispose()}}
}
