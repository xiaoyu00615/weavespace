param([Parameter(Mandatory=$true)][string]$Evidence,
  [ValidateSet('close','host-crash','owner-crash','worker-crash','interrupt','blocked-close','blocked-host-crash','close-proof-failure','lifetime-plain','lifetime-job')]
  [string[]]$Cases=@('close','host-crash','owner-crash','worker-crash','interrupt'))
$ErrorActionPreference='Stop'
$here=$PSScriptRoot
$node=& node -p 'process.execPath'
if($LASTEXITCODE -ne 0 -or !(Test-Path -LiteralPath $node -PathType Leaf)){throw 'Node not found'}
$Evidence=[IO.Path]::GetFullPath($Evidence)
New-Item -ItemType Directory -Force $Evidence|Out-Null
$keys=@('SystemRoot','WINDIR','PATH','PATHEXT','ComSpec','USERPROFILE','HOMEDRIVE','HOMEPATH','TEMP','TMP','LOCALAPPDATA','APPDATA','SystemDrive','PSModulePath','ProgramFiles','ProgramFiles(x86)','ProgramW6432','PUBLIC','USERDOMAIN','LOGONSERVER','SESSIONNAME','PROCESSOR_ARCHITECTURE','PROCESSOR_IDENTIFIER','NUMBER_OF_PROCESSORS')
function Start-Fixture([string[]]$argv,[string]$cwd){
  $info=[Diagnostics.ProcessStartInfo]::new()
  $info.FileName=$node;$info.WorkingDirectory=$cwd;$info.UseShellExecute=$false
  $info.Environment.Clear()
  foreach($key in $keys){$v=[Environment]::GetEnvironmentVariable($key);if($null -ne $v){$info.Environment[$key]=$v}}
  foreach($arg in $argv){$info.ArgumentList.Add($arg)}
  $proc=[Diagnostics.Process]::Start($info)
  if(!$proc){throw 'fixture start failed'}
  $null=$proc.Handle
  return $proc
}
function Wait-Json([string]$file,$proc,[int]$ms=35000){
  $until=[DateTime]::UtcNow.AddMilliseconds($ms)
  while([DateTime]::UtcNow -lt $until){
    if(Test-Path -LiteralPath $file){return (Get-Content -LiteralPath $file -Raw|ConvertFrom-Json)}
    if($proc.HasExited){throw "fixture exited before evidence: $($proc.ExitCode)"}
    Start-Sleep -Milliseconds 50
  }
  throw 'fixture evidence timeout'
}
function Find-Child($parent,[string]$entry){
  $rows=@(Get-CimInstance Win32_Process -Filter "ParentProcessId=$($parent.Id)"|Where-Object {
    $_.Name -eq 'node.exe' -and $_.CommandLine -like "*$entry*"
  })
  if($rows.Count -ne 1){throw "expected one private child: $entry"}
  return $rows[0]
}
function Retain($row){
  $proc=[Diagnostics.Process]::GetProcessById([int]$row.ProcessId)
  $null=$proc.Handle
  if($proc.HasExited){$proc.Dispose();throw 'expected live process before action'}
  # Check creation identity as well as PID against the CIM observation.
  if([Math]::Abs(($proc.StartTime.ToUniversalTime()-$row.CreationDate.ToUniversalTime()).TotalSeconds) -gt 2){
    $proc.Dispose();throw 'process creation identity changed'
  }
  return $proc
}
function Gone($handles,[int]$ms=12000){
  $until=[DateTime]::UtcNow.AddMilliseconds($ms)
  $left=@()
  foreach($entry in $handles.GetEnumerator()){
    $remaining=[Math]::Max(0,[int]($until-[DateTime]::UtcNow).TotalMilliseconds)
    if(!$entry.Value.WaitForExit($remaining)){$left+=@{role=$entry.Key;pid=$entry.Value.Id}}
  }
  return ,$left
}
if(-not ('WeaveSpaceFixtureJobProbe' -as [type])){
  Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.ComponentModel;
public static class WeaveSpaceFixtureJobProbe {
  [DllImport("kernel32.dll", SetLastError=true)]
  [return: MarshalAs(UnmanagedType.Bool)]
  private static extern bool IsProcessInJob(IntPtr process, IntPtr job,
    [MarshalAs(UnmanagedType.Bool)] out bool result);
  public static bool InAnyJob(IntPtr process) {
    bool result;
    if(!IsProcessInJob(process, IntPtr.Zero, out result)) throw new Win32Exception(Marshal.GetLastWin32Error());
    return result;
  }
}
'@
}
function Invoke-LifetimeProbe([string]$mode,[string]$dir,$canary){
  $parent=$null;$child=$null;$result=$null;$parentInfo=$null;$childInfo=$null
  try{
    $parent=Start-Fixture @((Join-Path $here 'lifetime-probe.cjs'),$mode) $dir
    $ready=Wait-Json (Join-Path $dir 'probe-ready.json') $parent 5000
    $stall=Wait-Json (Join-Path $dir 'probe-stall.json') $parent 5000
    if($ready.parentPid -ne $parent.Id -or $ready.mode -ne $mode -or
       $stall.childPid -ne $ready.childPid -or $stall.stallMs -ne 30000){throw 'probe identity mismatch'}
    $row=Find-Child $parent 'lifetime-probe.cjs'
    if($row.ProcessId -ne $ready.childPid){throw 'probe child mismatch'}
    $child=Retain $row
    $parentInfo=@{pid=$parent.Id;startUtc=$parent.StartTime.ToUniversalTime().ToString('o');inAnyJob=[WeaveSpaceFixtureJobProbe]::InAnyJob($parent.Handle)}
    $childInfo=@{pid=$child.Id;startUtc=$child.StartTime.ToUniversalTime().ToString('o');inAnyJob=[WeaveSpaceFixtureJobProbe]::InAnyJob($child.Handle)}
    if($mode -eq 'lifetime-job' -and (!$ready.guardMember -or !$childInfo.inAnyJob)){throw 'explicit guard membership missing'}
    if($mode -eq 'lifetime-plain' -and $ready.guardMember){throw 'plain probe unexpectedly assigned by fixture'}
    Start-Sleep -Milliseconds 500
    if($parent.HasExited -or $child.HasExited -or (Test-Path (Join-Path $dir 'probe-returned.json'))){throw 'stall not live before parent kill'}
    $killAt=[DateTime]::UtcNow
    $parent.Kill()
    if(!$parent.WaitForExit(5000)){throw 'parent kill not confirmed'}
    $childExited=$child.WaitForExit(2500)
    $stallReturned=Test-Path (Join-Path $dir 'probe-returned.json')
    if($stallReturned -or $canary.HasExited){throw 'probe precondition or canary failure'}
    $childExitMs=if($childExited){[int]($child.ExitTime.ToUniversalTime()-$killAt).TotalMilliseconds}else{$null}
    $ok=$mode -eq 'lifetime-plain' -or $childExited
    $result=@{case=$mode;ok=$ok;parent=$parentInfo;child=$childInfo;explicitGuard=$ready.guardMember;
      parentKilled=$true;childExitedWithin2500ms=$childExited;childExitMs=$childExitMs;
      classification=$(if($childExited){'exited'}else{'survived-before-fixture-cleanup'});stallReturned=$stallReturned;canaryAlive=$true}
  }catch{
    $result=@{case=$mode;ok=$false;error=$_.Exception.Message;parent=$parentInfo;child=$childInfo;canaryAlive=!$canary.HasExited}
  }finally{
    $result|ConvertTo-Json -Depth 6|Set-Content (Join-Path $dir 'verified-result.json')
    foreach($proc in @($parent,$child)){if($null -ne $proc){try{if(!$proc.HasExited){$proc.Kill();$null=$proc.WaitForExit(5000)}}catch{};$proc.Dispose()}}
  }
  Write-Host ("T03CC2-{0} {1} ({2})" -f $mode,$(if($result.ok){'PASS'}else{'FAIL'}),$result.classification)
  return $result
}
$results=@()
$canary=Start-Fixture @('-e','setInterval(()=>{},1000)') $Evidence
try{
  foreach($mode in $Cases){
    $dir=Join-Path $Evidence $mode
    New-Item -ItemType Directory -Force $dir|Out-Null
    if($mode -in @('lifetime-plain','lifetime-job')){$results+=,(Invoke-LifetimeProbe $mode $dir $canary);continue}
    $hostProc=$null;$handles=@{};$before=@();$left=@();$result=$null;$fault=$null;$hostResult=$null;$elapsedMs=$null;$killAt=$null;$stallLive=$null;$ownerExitMs=$null;$stallReturned=$null
    try{
      $hostProc=Start-Fixture @('--experimental-strip-types',(Join-Path $here 'tree-host-fixture.mjs'),$mode,$dir) $dir
      $ready=Wait-Json (Join-Path $dir 'ready.json') $hostProc
      if($ready.hostPid -ne $hostProc.Id -or $ready.phase -ne 'running' -or $ready.mode -ne $mode){throw 'fixture identity mismatch'}
      $ownerRow=Find-Child $hostProc 'windows-owner-process.ts'
      $handles.owner=Retain $ownerRow
      $workerRow=Find-Child $handles.owner 'windows-pty-worker.ts'
      $handles.worker=Retain $workerRow
      $childRow=Get-CimInstance Win32_Process -Filter "ProcessId=$([int]$ready.childPid)"
      if($null -eq $childRow -or $childRow.Name -ne 'node.exe' -or $childRow.CommandLine -notlike '*fixture-child.cjs*'){throw 'fixture child identity mismatch'}
      $handles.child=Retain $childRow
      $shellRow=Get-CimInstance Win32_Process -Filter "ProcessId=$($childRow.ParentProcessId)"
      $expectedShell=if($mode -eq 'interrupt'){'powershell.exe'}else{'cmd.exe'}
      if($null -eq $shellRow -or $shellRow.Name -ne $expectedShell){throw 'fixture shell identity mismatch'}
      $handles.shell=Retain $shellRow
      # Observe conhost children of this exact worker/shell, not unrelated system consoles.
      $consoles=@(Get-CimInstance Win32_Process -Filter "Name='conhost.exe' AND (ParentProcessId=$($workerRow.ProcessId) OR ParentProcessId=$($shellRow.ProcessId))")
      foreach($row in $consoles){$handles["conhost-$($row.ProcessId)"]=Retain $row}
      if($handles.Values.Id -contains $canary.Id -or $handles.Values.Id -contains $hostProc.Id){throw 'unexpected ownership overlap'}
      foreach($entry in $handles.GetEnumerator()){
        if($entry.Value.HasExited){throw 'live precondition lost'}
        $before+=@{role=$entry.Key;pid=$entry.Value.Id;startUtc=$entry.Value.StartTime.ToUniversalTime().ToString('o');inAnyJob=[WeaveSpaceFixtureJobProbe]::InAnyJob($entry.Value.Handle)}
      }
      $before|ConvertTo-Json -Depth 4|Set-Content (Join-Path $dir 'live-handles.json')
      $hostInAnyJob=[WeaveSpaceFixtureJobProbe]::InAnyJob($hostProc.Handle)
      $actionAt=[DateTime]::UtcNow
      if($mode -eq 'host-crash'){$hostProc.Kill()}
      else{
        if($mode -eq 'owner-crash'){$handles.owner.Kill()}
        if($mode -eq 'worker-crash'){$handles.worker.Kill()}
        New-Item -ItemType File -Force (Join-Path $dir 'action.flag')|Out-Null
        if($mode -eq 'blocked-host-crash'){
          $fault=Wait-Json (Join-Path $dir 'native-fault.json') $hostProc 5000
          if($fault.mode -ne $mode -or $fault.kind -ne 'terminate-block' -or $fault.ownerPid -ne $handles.owner.Id){throw 'blocking fault identity mismatch'}
          if($fault.stallMs -ne 60000 -or $fault.enteredAt -le 0){throw 'stall duration evidence missing'}
          Start-Sleep -Milliseconds 500
          foreach($role in @('owner','worker','shell','child')){if($handles[$role].HasExited){throw 'blocked crash live precondition lost'}}
          if($hostProc.HasExited -or (Test-Path (Join-Path $dir 'stall-returned.json'))){throw 'stall not live before Host kill'}
          $stallLive=$true
          $killAt=[DateTime]::UtcNow
          $hostProc.Kill()
        }
        if($mode -eq 'interrupt'){
          if(!$handles.child.WaitForExit(10000)){throw 'Ctrl+C did not terminate live child'}
          foreach($role in @('owner','worker','shell')){if($handles[$role].HasExited){throw 'Ctrl+C destroyed interactive session'}}
          New-Item -ItemType File -Force (Join-Path $dir 'interrupt-checked.flag')|Out-Null
        }
      }
      if(!$hostProc.WaitForExit(45000)){throw 'fixture host did not exit'}
      $elapsedMs=[int]([DateTime]::UtcNow-$actionAt).TotalMilliseconds
      if($mode -in @('blocked-close','close-proof-failure')){
        $fault=Get-Content -LiteralPath (Join-Path $dir 'native-fault.json') -Raw|ConvertFrom-Json
        $kind=if($mode -eq 'blocked-close'){'terminate-block'}else{'close-proof-failure'}
        if($fault.mode -ne $mode -or $fault.kind -ne $kind -or $fault.ownerPid -ne $handles.owner.Id){throw 'fault injection evidence mismatch'}
        if($mode -eq 'blocked-close' -and $elapsedMs -gt 15000){throw 'Host watchdog exceeded fixture bound'}
      }
      $left=Gone $handles
      if($mode -eq 'blocked-host-crash'){
        $stallReturned=Test-Path (Join-Path $dir 'stall-returned.json')
        if($handles.owner.HasExited){$ownerExitMs=[int]($handles.owner.ExitTime.ToUniversalTime()-$killAt).TotalMilliseconds}
        if($stallReturned){throw 'stall returned before observed tree cleanup'}
      }
      if($mode -notin @('host-crash','blocked-host-crash')){
        $hostResult=Get-Content -LiteralPath (Join-Path $dir 'host-result.json') -Raw|ConvertFrom-Json
        if($hostProc.ExitCode -ne 0 -or !$hostResult.ok){throw 'Host lifecycle assertion failed'}
      }else{$hostResult=$null}
      if($left.Count -ne 0 -or $canary.HasExited){throw 'owned process survived or canary terminated'}
      $result=@{case=$mode;ok=$true;liveBefore=$before;survivors=$left;canaryAlive=$true;hostResult=$hostResult;fault=$fault;hostElapsedMs=$elapsedMs;hostInAnyJob=$hostInAnyJob;stallLiveBeforeKill=$stallLive;stallReturned=$stallReturned;ownerExitAfterKillMs=$ownerExitMs}
    }catch{
      $left=@(foreach($entry in $handles.GetEnumerator()){if(!$entry.Value.HasExited){@{role=$entry.Key;pid=$entry.Value.Id}}})
      $result=@{case=$mode;ok=$false;error=$_.Exception.Message;liveBefore=$before;survivors=$left;canaryAlive=!$canary.HasExited;hostResult=$hostResult;fault=$fault;hostElapsedMs=$elapsedMs;stallLiveBeforeKill=$stallLive;stallReturned=$stallReturned;ownerExitAfterKillMs=$ownerExitMs}
    }finally{
      # First preserve observed failure, then clean only retained fixture handles.
      $result|ConvertTo-Json -Depth 8|Set-Content (Join-Path $dir 'verified-result.json')
      $results+=,$result
      if($null -ne $hostProc){try{if(!$hostProc.HasExited){$hostProc.Kill();$null=$hostProc.WaitForExit(5000)}}catch{};$hostProc.Dispose()}
      foreach($entry in $handles.GetEnumerator()){try{if(!$entry.Value.HasExited){$entry.Value.Kill();$null=$entry.Value.WaitForExit(5000)}}catch{};$entry.Value.Dispose()}
      $gate=if($mode -in @('blocked-close','blocked-host-crash','close-proof-failure')){'T03CC2'}else{'T03CC1'}
      Write-Output ("{0}-{1} {2}" -f $gate,$mode,$(if($result.ok){'PASS'}else{'FAIL'}))
    }
  }
}finally{
  if(!$canary.HasExited){$canary.Kill();$null=$canary.WaitForExit(5000)}
  $canary.Dispose()
  $results|ConvertTo-Json -Depth 9|Set-Content (Join-Path $Evidence 'summary.json')
}
if($results.Count -ne $Cases.Count -or @($results|Where-Object {!$_.ok}).Count -ne 0){throw 'real tree verification failed'}
