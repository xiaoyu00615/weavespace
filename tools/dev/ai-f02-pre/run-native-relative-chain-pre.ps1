$ErrorActionPreference='Stop';$PSNativeCommandUseErrorActionPreference=$false
if($env:RUNNER_OS -ne 'Windows' -or -not $env:WS_CI_OWNED_TEMP){throw 'owned CI TEMP required'}
$base=Join-Path $env:WS_CI_OWNED_TEMP 'ai-root-chain-pre';if(Test-Path $base){throw 'fixture exists'}
$control=Join-Path $env:WS_CI_OWNED_TEMP 'ai-root-chain-control';[IO.Directory]::CreateDirectory($base)|Out-Null;[IO.Directory]::CreateDirectory($control)|Out-Null
$child=Join-Path $PSScriptRoot 'native-directory-child.mjs';$worker=Join-Path $PSScriptRoot 'native-relative-chain-worker.ps1';$exe=(Get-Process -Id $PID).Path
Add-Type -Path (Join-Path $PSScriptRoot 'native-relative-publish.cs');Add-Type -Path (Join-Path $PSScriptRoot 'native-relative-chain.cs')
$processes=[Collections.Generic.List[Diagnostics.Process]]::new()
function Write-AiChainLog($id,$value){@{id=$id;result=$value}|ConvertTo-Json -Depth 5 -Compress|Write-Host}
function New-AiChainFixture($name){$path=Join-Path $base $name;[IO.Directory]::CreateDirectory((Join-Path $path 'outer\project\.weavespace\ai\session'))|Out-Null;return $path}
function Start-AiChainWorker($path,$id,$gate=$id){$info=[Diagnostics.ProcessStartInfo]::new($exe);$info.UseShellExecute=$false;foreach($arg in @('-NoProfile','-NonInteractive','-File',$worker,'-Path',$path,'-Id',$id,'-Control',$control,'-Gate',$gate)){$info.ArgumentList.Add($arg)};$p=[Diagnostics.Process]::Start($info);$processes.Add($p);return $p}
function Wait-AiChainPath($path,$p){$end=[DateTime]::UtcNow.AddSeconds(20);while(-not(Test-Path -LiteralPath $path)){if($p.HasExited){throw "worker exited $($p.ExitCode)"};if([DateTime]::UtcNow -gt $end){throw 'bounded wait timeout'};Start-Sleep -Milliseconds 25}}
function Signal-AiChainGo($gate){[IO.File]::WriteAllText((Join-Path $control "$gate.go"),'go')}
function Get-AiChainResult($id,$p){$path=Join-Path $control "$id.result";if(-not $p.WaitForExit(20000)){throw 'worker exit timeout'};if($p.ExitCode -ne 0 -or -not(Test-Path $path)){throw 'worker result missing'};return [int][IO.File]::ReadAllText($path)}
function Stop-AiChainWorker($p){if(-not $p.HasExited){$p.Kill();if(-not $p.WaitForExit(5000)){throw 'worker kill timeout'}}}
function Assert-AiChainBytes($path,$id){if([IO.File]::ReadAllText($path) -cne ('{"chain":"'+$id+'"}')){throw 'committed bytes mismatch'}}
function Assert-AiChainRenameDenied($path,$id){$raw=& node $child rename $path ($path+'.parked');if($LASTEXITCODE -ne 0){throw 'independent rename child failed'};$r=$raw|ConvertFrom-Json;if($r.ok -or $r.code -notin @('EPERM','EACCES','EBUSY')){throw "$id rename was not denied by the pinned chain: $raw"};Write-AiChainLog $id $r}
try{
 # Create only test-owned fixture entries before acquiring any handle.
 $race=New-AiChainFixture 'race';$parts=@($base,$race,(Join-Path $race 'outer'),(Join-Path $race 'outer\project'),(Join-Path $race 'outer\project\.weavespace'),(Join-Path $race 'outer\project\.weavespace\ai'),(Join-Path $race 'outer\project\.weavespace\ai\session'))
 $handles=[WsAiDirectoryChain]::PinPath((Join-Path $race 'outer\project\.weavespace\ai\session'))
 try{
  if($handles.Length -lt 7){throw "incomplete chain: $($handles.Length)"}
  $evidence=@();for($i=0;$i -lt $handles.Length;$i++){$evidence+=@{index=$i;identity=[WsAiDirectoryChain]::Identity($handles[$i]);final=[WsAiDirectoryChain]::Final($handles[$i])}}
  Write-AiChainLog 'P01-full-path-relative-acquisition' @{count=$handles.Length;handles=$evidence}
  foreach($i in 0..($parts.Count-1)){Assert-AiChainRenameDenied $parts[$i] "P02-ancestor-$i-rename-denied"}
  $leaf=$handles[$handles.Length-1];$probeBytes=[Text.Encoding]::UTF8.GetBytes('{"chain":"direct"}')
  $f=[WsAiRelativePublishTrial]::Stage($leaf,'stage-direct.tmp',$probeBytes)
  try{$rc=[WsAiRelativePublishTrial]::Publish($leaf,$f,$probeBytes.Length,'revision-000001.json');if($rc -ne 0){throw "direct relative publish failed $rc"}}finally{$f.Dispose()}
  Assert-AiChainBytes (Join-Path (Join-Path $race 'outer\project\.weavespace\ai\session') 'revision-000001.json') 'direct'
  Write-AiChainLog 'P03-leaf-publication-under-complete-chain' @{published=$true}
 }finally{for($i=$handles.Length-1;$i -ge 0;$i--){$handles[$i].Dispose()}}
 # Independent process race under full-chain acquisition.
 $race=New-AiChainFixture 'race-two';$path=Join-Path $race 'outer\project\.weavespace\ai\session'
 $a=Start-AiChainWorker $path a race;$b=Start-AiChainWorker $path b race;Wait-AiChainPath (Join-Path $control 'a.ready') $a;Wait-AiChainPath (Join-Path $control 'b.ready') $b
 Signal-AiChainGo race;$ra=Get-AiChainResult a $a;$rb=Get-AiChainResult b $b
 if(@(@($ra,$rb)|Where-Object {$_ -eq 0}).Count -ne 1){throw "full-chain race expected one winner: $ra,$rb"}
 $winner=if($ra -eq 0){'a'}else{'b'};$loser=if($ra -eq 0){'b'}else{'a'};$other=if($ra -eq 0){$rb}else{$ra}
 if($other -notin @(80,183)){throw "unexpected losing result $other"}
 $dir=Join-Path $path 'revision-000001.json';Assert-AiChainBytes $dir $winner;Assert-AiChainBytes (Join-Path $path "stage-$loser.tmp") $loser
 Write-AiChainLog 'P04-full-chain-two-process-cas' @{a=$ra;b=$rb;winner=$winner}
 # Crash before commit.
 $crash=New-AiChainFixture 'crash-before';$path=Join-Path $crash 'outer\project\.weavespace\ai\session';$p=Start-AiChainWorker $path before;Wait-AiChainPath (Join-Path $control 'before.ready') $p;Stop-AiChainWorker $p
 if(Test-Path (Join-Path $path 'revision-000001.json')){throw 'pre-publication crash committed'}
 Assert-AiChainBytes (Join-Path $path 'stage-before.tmp') before;Write-AiChainLog 'P05-full-chain-crash-before' @{committed=$false;stagePreserved=$true}
 # Crash after commit, before worker releases handles.
 $crash=New-AiChainFixture 'crash-after';$path=Join-Path $crash 'outer\project\.weavespace\ai\session';$p=Start-AiChainWorker $path after;Wait-AiChainPath (Join-Path $control 'after.ready') $p;Signal-AiChainGo after
 $rp=Join-Path $control 'after.result';Wait-AiChainPath $rp $p;$v=[IO.File]::ReadAllText($rp);if($v -cne '0' -or $p.HasExited){throw 'publication not confirmed before process kill'}
 Stop-AiChainWorker $p;Assert-AiChainBytes (Join-Path $path 'revision-000001.json') after;Write-AiChainLog 'P06-full-chain-crash-after' @{committed=$true}
 # A reparse point in any intermediate component is opened as itself and rejected.
 $bad=Join-Path $base 'reparse';$outside=Join-Path $base 'outside';[IO.Directory]::CreateDirectory((Join-Path $bad 'outer'))|Out-Null;[IO.Directory]::CreateDirectory($outside)|Out-Null;[IO.File]::WriteAllText((Join-Path $outside 'sentinel'),'OUTSIDE')
 New-Item -ItemType Junction -Path (Join-Path $bad 'outer\link') -Target $outside|Out-Null
 $rejected=$false;try{$badHandles=[WsAiDirectoryChain]::PinPath((Join-Path $bad 'outer\link\session'));for($i=$badHandles.Length-1;$i -ge 0;$i--){$badHandles[$i].Dispose()}}catch{$message=$_.Exception.GetBaseException().Message;if($message -ne 'reparse-point component rejected'){throw "junction rejection was not caused by reparse attribute: $message"};$rejected=$true;Write-AiChainLog 'P07-intermediate-junction-rejected' @{error=$message}}
 if(-not $rejected){throw 'intermediate junction was accepted'}
 if([IO.File]::ReadAllText((Join-Path $outside 'sentinel')) -cne 'OUTSIDE'){throw 'outside sentinel changed'}
 Write-AiChainLog 'P08-intermediate-junction-negative-control' @{rejected=$true;outsidePreserved=$true}
 Write-Host 'AI full ancestor-chain relative handle trial PASS; test-only, not production binding or power-loss durability.'
}finally{foreach($p in $processes){Stop-AiChainWorker $p;$p.Dispose()}}
