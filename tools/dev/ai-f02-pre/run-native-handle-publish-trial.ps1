# Windows NTFS PRE only: independent process publication experiment.
$ErrorActionPreference='Stop'
$PSNativeCommandUseErrorActionPreference=$false
if($env:RUNNER_OS -ne 'Windows' -or -not $env:WS_CI_OWNED_TEMP){throw 'owned CI TEMP required'}
Add-Type -Path (Join-Path $PSScriptRoot 'native-directory-probe.cs')
$base=Join-Path $env:WS_CI_OWNED_TEMP 'ai-handle-publish-pre'
if(Test-Path -LiteralPath $base){throw 'fixture exists'}
[IO.Directory]::CreateDirectory($base)|Out-Null
$worker=Join-Path $PSScriptRoot 'native-handle-publish-worker.ps1'
$exe=(Get-Process -Id $PID).Path
$processes=[Collections.Generic.List[Diagnostics.Process]]::new()
$handles=[Collections.Generic.List[Microsoft.Win32.SafeHandles.SafeFileHandle]]::new()
function Log($id,$value){@{id=$id;result=$value}|ConvertTo-Json -Depth 5 -Compress|Write-Host}
function Fixture($name){
 $d=Join-Path $base $name;$c=Join-Path $base "$name-control"
 [IO.Directory]::CreateDirectory($d)|Out-Null;[IO.Directory]::CreateDirectory($c)|Out-Null
 return @{dir=$d;control=$c;dest=(Join-Path $d 'revision-000001.json')}
}
function Pin($f){$h=[WsAiDirectoryProbe]::PinDirectory($f.dir);$handles.Add($h)}
function Launch($f,$id){
 $psi=[Diagnostics.ProcessStartInfo]::new($exe);$psi.UseShellExecute=$false
 foreach($arg in @('-NoProfile','-NonInteractive','-File',$worker,'-Dir',$f.dir,'-Id',$id,'-Control',$f.control)){$psi.ArgumentList.Add($arg)}
 $p=[Diagnostics.Process]::Start($psi);$processes.Add($p);return $p
}
function WaitFile($path,$p){
 $until=[DateTime]::UtcNow.AddSeconds(20)
 while(-not(Test-Path -LiteralPath $path)){
  if($p.HasExited){throw "child exited before evidence: $($p.ExitCode)"}
  if([DateTime]::UtcNow -gt $until){throw 'bounded evidence wait timed out'}
  Start-Sleep -Milliseconds 25
 }
}
function Ready($f,$id,$p){WaitFile (Join-Path $f.control "$id.ready") $p}
function Go($f){[IO.File]::WriteAllText((Join-Path $f.control 'go'),'go')}
function Result($f,$id,$p){
 $path=Join-Path $f.control "$id.result"
 # Wait for complete child exit before reading result (except after-publication crash case).
 if(-not $p.WaitForExit(20000)){throw 'child exit timeout'}
 if($p.ExitCode -ne 0 -or -not(Test-Path -LiteralPath $path)){throw 'child result missing'}
 return [int][IO.File]::ReadAllText($path)
}
function KillExact($p){if(-not $p.HasExited){$p.Kill();if(-not $p.WaitForExit(5000)){throw 'child kill timeout'}}}
function ExpectContent($p,$id){if([IO.File]::ReadAllText($p) -cne ('{"synthetic":"'+$id+'"}')){throw 'unexpected publication bytes'}}
try{
 # Race on one fixed revision slot; both sources flushed with handles retained before release.
 $f=Fixture 'race';Pin $f
 $a=Launch $f 'a';$b=Launch $f 'b';Ready $f 'a' $a;Ready $f 'b' $b
 if(Test-Path -LiteralPath $f.dest){throw 'premature publication'}
 Go $f;$ra=Result $f 'a' $a;$rb=Result $f 'b' $b
 if(@(@($ra,$rb)|Where-Object {$_ -eq 0}).Count -ne 1){throw "expected exactly one winner: $ra,$rb"}
 $winner=if($ra -eq 0){'a'}else{'b'};$loser=if($ra -eq 0){'b'}else{'a'};$err=if($ra -eq 0){$rb}else{$ra}
 if($err -notin @(80,183)){throw "wrong collision error $err"}
 ExpectContent $f.dest $winner;ExpectContent (Join-Path $f.dir "stage-$loser.tmp") $loser
 if(Test-Path -LiteralPath (Join-Path $f.dir "stage-$winner.tmp")){throw 'winner stage not consumed'}
 Log 'P01-two-process-cas' @{a=$ra;b=$rb;winner=$winner}
 # Crash after stage but before go: no committed slot, stage preserved.
 $f=Fixture 'before';Pin $f;$p=Launch $f 'before';Ready $f 'before' $p
 $stage=Join-Path $f.dir 'stage-before.tmp'
 $child=Join-Path $PSScriptRoot 'native-directory-child.mjs'
 $attempt=(& node $child 'rename' $stage ($stage+'.parked'))|ConvertFrom-Json
 if($LASTEXITCODE -ne 0 -or $attempt.ok -or $attempt.code -notin @('EPERM','EACCES','EBUSY')){throw 'held source was replaceable'}
 Log 'P05-held-stage-rename-denied' $attempt
 KillExact $p
 if(Test-Path -LiteralPath $f.dest){throw 'uncommitted crash became published'}
 ExpectContent (Join-Path $f.dir 'stage-before.tmp') 'before'
 Log 'P02-crash-before-publication' @{committed=$false;stagePreserved=$true}
 # Crash after the publication completed, before worker can return normally.
 $f=Fixture 'after';Pin $f;$p=Launch $f 'after';Ready $f 'after' $p;Go $f
 $resultPath=Join-Path $f.control 'after.result'
 WaitFile $resultPath $p
 $until=[DateTime]::UtcNow.AddSeconds(5);$resultText=''
 while([DateTime]::UtcNow -lt $until){
  try{$resultText=[IO.File]::ReadAllText($resultPath)}catch{}
  if($resultText -match '^\d+$'){break};Start-Sleep -Milliseconds 25
 }
 if($resultText -cne '0' -or $p.HasExited -or -not(Test-Path -LiteralPath $f.dest)){throw 'publication not confirmed before kill'}
 KillExact $p
 ExpectContent $f.dest 'after'
 $hash=(Get-FileHash -LiteralPath $f.dest).Hash
 Log 'P03-crash-after-publication' @{committed=$true;sha256=$hash}
 # Foreign regular collision, hardlink collision and directory/junction collision.
 foreach($id in @('collision','hard','junction')){
  $f=Fixture $id
  $sentinel=Join-Path $f.control 'sentinel';[IO.File]::WriteAllText($sentinel,'FOREIGN SENTINEL')
  if($id -eq 'collision'){[IO.File]::WriteAllText($f.dest,'FOREIGN SENTINEL')}
  if($id -eq 'hard'){New-Item -ItemType HardLink -Path $f.dest -Target $sentinel|Out-Null}
  if($id -eq 'junction'){
   $outside=Join-Path $f.control 'outside';[IO.Directory]::CreateDirectory($outside)|Out-Null
   [IO.File]::WriteAllText((Join-Path $outside 'sentinel'),'FOREIGN SENTINEL')
   New-Item -ItemType Junction -Path $f.dest -Target $outside|Out-Null
  }
  $hash=(Get-FileHash -LiteralPath $sentinel).Hash;Pin $f
  $p=Launch $f $id;Ready $f $id $p;Go $f;$rc=Result $f $id $p
  if($rc -eq 0){throw 'foreign collision overwritten'}
  ExpectContent (Join-Path $f.dir "stage-$id.tmp") $id
  if((Get-FileHash -LiteralPath $sentinel).Hash -ne $hash){throw 'outside bytes changed'}
  if($id -ne 'junction' -and [IO.File]::ReadAllText($f.dest) -cne 'FOREIGN SENTINEL'){throw 'foreign destination changed'}
  if($id -eq 'junction' -and [IO.File]::ReadAllText((Join-Path $outside 'sentinel')) -cne 'FOREIGN SENTINEL'){throw 'junction target changed'}
  Log "P04-$id-collision" @{error=$rc;preserved=$true}
 }
 Write-Host 'AI native handle-bound publication trial PASS; process crash evidence only, not power-loss durability or production authority.'
}finally{
 foreach($p in $processes){KillExact $p;$p.Dispose()}
 for($i=$handles.Count-1;$i -ge 0;$i--){$handles[$i].Dispose()}
}
