$ErrorActionPreference='Stop';$PSNativeCommandUseErrorActionPreference=$false
if($env:RUNNER_OS -ne 'Windows' -or -not $env:WS_CI_OWNED_TEMP){throw 'owned CI TEMP required'}
$base=Join-Path $env:WS_CI_OWNED_TEMP 'ai-relative-publish-pre';if(Test-Path $base){throw 'fixture exists'};[IO.Directory]::CreateDirectory($base)|Out-Null
$worker=Join-Path $PSScriptRoot 'native-relative-publish-worker.ps1';$child=Join-Path $PSScriptRoot 'native-directory-child.mjs';$exe=(Get-Process -Id $PID).Path;$ps=[Collections.Generic.List[Diagnostics.Process]]::new()
function Write-AiLog($id,$v){@{id=$id;result=$v}|ConvertTo-Json -Compress|Write-Host}
function New-AiFixture($n){$d=Join-Path $base $n;$c=Join-Path $base "$n-control";[IO.Directory]::CreateDirectory($d)|Out-Null;[IO.Directory]::CreateDirectory($c)|Out-Null;return @{dir=$d;control=$c;dest=(Join-Path $d 'revision-000001.json')}}
function Start-AiWorker($f,$id){$i=[Diagnostics.ProcessStartInfo]::new($exe);$i.UseShellExecute=$false;foreach($a in @('-NoProfile','-NonInteractive','-File',$worker,'-Dir',$f.dir,'-Id',$id,'-Control',$f.control)){$i.ArgumentList.Add($a)};$p=[Diagnostics.Process]::Start($i);$ps.Add($p);return $p}
function Wait-AiPath($path,$p){$end=[DateTime]::UtcNow.AddSeconds(20);while(-not(Test-Path $path)){if($p.HasExited){throw "child exited $($p.ExitCode)"};if([DateTime]::UtcNow -gt $end){throw 'wait timeout'};Start-Sleep -Milliseconds 25}}
function Signal-AiGo($f){[IO.File]::WriteAllText((Join-Path $f.control 'go'),'go')}
function Get-AiResult($f,$id,$p){$x=Join-Path $f.control "$id.result";if(-not $p.WaitForExit(20000)){throw 'exit timeout'};if($p.ExitCode -ne 0 -or -not(Test-Path $x)){throw 'result missing'};return [int][IO.File]::ReadAllText($x)}
function Stop-AiWorker($p){if(-not $p.HasExited){$p.Kill();if(-not $p.WaitForExit(5000)){throw 'kill timeout'}}}
function Assert-AiContent($path,$id){if([IO.File]::ReadAllText($path) -cne ('{"synthetic":"'+$id+'"}')){throw 'bytes mismatch'}}
function Assert-AiDenied($source,$target,$id){$raw=& node $child rename $source $target;if($LASTEXITCODE -ne 0){throw 'child failure'};$r=$raw|ConvertFrom-Json;if($r.ok -or $r.code -notin @('EPERM','EACCES','EBUSY')){throw "$id expected denial: $raw"};Write-AiLog $id $r}
try{
 $f=New-AiFixture 'race';$a=Start-AiWorker $f a;$b=Start-AiWorker $f b;Wait-AiPath (Join-Path $f.control 'a.ready') $a;Wait-AiPath (Join-Path $f.control 'b.ready') $b
 Assert-AiDenied (Join-Path $f.dir 'stage-a.tmp') (Join-Path $f.dir 'stage-a.parked') 'P05-held-stage-rename-denied'
 Assert-AiDenied $f.dir ($f.dir+'.parked') 'P06-held-parent-directory-rename-denied'
 Signal-AiGo $f;$ra=Get-AiResult $f a $a;$rb=Get-AiResult $f b $b;if(@(@($ra,$rb)|Where-Object {$_ -eq 0}).Count -ne 1){throw "expected one winner $ra,$rb"}
 $winner=if($ra -eq 0){'a'}else{'b'};$loser=if($ra -eq 0){'b'}else{'a'};$err=if($ra -eq 0){$rb}else{$ra};if($err -notin @(80,183)){throw "wrong collision $err"}
 Assert-AiContent $f.dest $winner;Assert-AiContent (Join-Path $f.dir "stage-$loser.tmp") $loser;if(Test-Path (Join-Path $f.dir "stage-$winner.tmp")){throw 'winner stage remains'}
 Write-AiLog 'P01-two-process-relative-cas' @{a=$ra;b=$rb;winner=$winner}
 $f=New-AiFixture before;$p=Start-AiWorker $f before;Wait-AiPath (Join-Path $f.control 'before.ready') $p;Stop-AiWorker $p;if(Test-Path $f.dest){throw 'pre-crash published'};Assert-AiContent (Join-Path $f.dir 'stage-before.tmp') before;Write-AiLog 'P02-crash-before' @{committed=$false;stagePreserved=$true}
 $f=New-AiFixture after;$p=Start-AiWorker $f after;Wait-AiPath (Join-Path $f.control 'after.ready') $p;Signal-AiGo $f;$rp=Join-Path $f.control 'after.result';Wait-AiPath $rp $p;$end=[DateTime]::UtcNow.AddSeconds(5);$v='';while([DateTime]::UtcNow -lt $end){try{$v=[IO.File]::ReadAllText($rp)}catch{};if($v -match '^\d+$'){break};Start-Sleep -Milliseconds 25};if($v -cne '0' -or $p.HasExited){throw 'not published before crash'};Stop-AiWorker $p;Assert-AiContent $f.dest after;Write-AiLog 'P03-crash-after' @{committed=$true;sha256=(Get-FileHash $f.dest).Hash}
 foreach($id in @('collision','hard','junction')){$f=New-AiFixture $id;$sent=Join-Path $f.control sentinel;[IO.File]::WriteAllText($sent,'FOREIGN SENTINEL')
  if($id -eq 'collision'){[IO.File]::WriteAllText($f.dest,'FOREIGN SENTINEL')}
  if($id -eq 'hard'){New-Item -ItemType HardLink -Path $f.dest -Target $sent|Out-Null}
  if($id -eq 'junction'){$out=Join-Path $f.control outside;[IO.Directory]::CreateDirectory($out)|Out-Null;[IO.File]::WriteAllText((Join-Path $out sentinel),'FOREIGN SENTINEL');New-Item -ItemType Junction -Path $f.dest -Target $out|Out-Null}
  $hash=(Get-FileHash $sent).Hash;$p=Start-AiWorker $f $id;Wait-AiPath (Join-Path $f.control "$id.ready") $p;Signal-AiGo $f;$rc=Get-AiResult $f $id $p;if($rc -eq 0){throw 'foreign target overwritten'};Assert-AiContent (Join-Path $f.dir "stage-$id.tmp") $id;if((Get-FileHash $sent).Hash -ne $hash){throw 'sentinel changed'}
  if($id -ne 'junction' -and [IO.File]::ReadAllText($f.dest) -cne 'FOREIGN SENTINEL'){throw 'foreign destination changed'}
  if($id -eq 'junction' -and [IO.File]::ReadAllText((Join-Path $out sentinel)) -cne 'FOREIGN SENTINEL'){throw 'junction target changed'}
  Write-AiLog "P04-$id-relative-collision" @{error=$rc;preserved=$true}
 }
 Write-Host 'AI native directory-relative publication PASS; process crash tests only, not power-loss durability or production authority.'
}finally{foreach($p in $ps){Stop-AiWorker $p;$p.Dispose()}}