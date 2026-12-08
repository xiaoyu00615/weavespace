# PRE experiment only. Requires identity-verified owned CI TEMP.
$ErrorActionPreference='Stop'
$PSNativeCommandUseErrorActionPreference=$false
if($env:RUNNER_OS -ne 'Windows' -or -not $env:WS_CI_OWNED_TEMP){throw 'Windows CI owned TEMP required'}
$root=(Resolve-Path (Join-Path $PSScriptRoot '../../..')).Path
$child=Join-Path $PSScriptRoot 'native-directory-child.mjs'
Add-Type -Path (Join-Path $PSScriptRoot 'native-directory-probe.cs')
$base=Join-Path $env:WS_CI_OWNED_TEMP 'ai-native-primitive'
if(Test-Path -LiteralPath $base){throw 'fixture already exists'}
$outer=Join-Path $base 'outer';$project=Join-Path $outer 'root';$owner=Join-Path $project '.weavespace';$ai=Join-Path $owner 'ai';$outside=Join-Path $base 'outside'
[IO.Directory]::CreateDirectory($ai)|Out-Null
[IO.Directory]::CreateDirectory($outside)|Out-Null
$sentinel=Join-Path $outside 'sentinel.txt'
[IO.File]::WriteAllText($sentinel,'OUTSIDE SENTINEL')
$original=Join-Path $ai 'existing.txt'
[IO.File]::WriteAllText($original,'EXISTING SENTINEL')
$outsideHash=(Get-FileHash -LiteralPath $sentinel).Hash;$originalHash=(Get-FileHash -LiteralPath $original).Hash
# Build hostile fixture entries BEFORE acquiring pins: fixture setup is not a permitted writer operation.
$hard=Join-Path $ai 'hard.txt'
New-Item -ItemType HardLink -Path $hard -Target $sentinel | Out-Null
$junction=Join-Path $ai 'junction'
New-Item -ItemType Junction -Path $junction -Target $outside | Out-Null
# Independent physical preconditions (not merely checking names).
$fixtureEvidence = & node --input-type=module -e "import {lstatSync,realpathSync} from 'node:fs';const [h,s,j,o]=process.argv.slice(1),a=lstatSync(h,{bigint:true}),b=lstatSync(s,{bigint:true});if(a.dev!==b.dev||a.ino!==b.ino||a.nlink<2n||realpathSync.native(j)!==realpathSync.native(o))throw Error('invalid link fixture');console.log(JSON.stringify({hardlink:true,junction:true,links:String(a.nlink)}))" $hard $sentinel $junction $outside
if($LASTEXITCODE -ne 0){throw 'link fixture validation failed'}
Write-Host $fixtureEvidence
$handles=[Collections.Generic.List[Microsoft.Win32.SafeHandles.SafeFileHandle]]::new()
function Invoke-Child([string]$op,[string]$a,[string]$b=''){
 $json=& node $child $op $a $b
 if($LASTEXITCODE -ne 0){throw 'child process failed'}
 $result=$json|ConvertFrom-Json
 if($null -eq $result.ok){throw 'missing child result'}
 return $result
}
function Evidence([string]$id,$value){[ordered]@{id=$id;result=$value}|ConvertTo-Json -Depth 5 -Compress|Write-Host}
try{
 $park=Join-Path $base 'parked'
 $p=Invoke-Child 'rename' $outer $park;Evidence 'N01-unlocked-rename-positive' $p
 if(-not $p.ok){throw 'unlocked positive failed'}
 $p=Invoke-Child 'rename' $park $outer;if(-not $p.ok){throw 'restore fixture failed'}
 foreach($path in @($outer,$project,$owner,$ai)){
  $h=[WsAiDirectoryProbe]::PinDirectory($path);$handles.Add($h)
  Evidence 'N02-pinned-directory' @{name=(Split-Path -Leaf $path);identity=[WsAiDirectoryProbe]::Identity($h)}
 }
 foreach($path in @($outer,$project,$owner,$ai)){
  $p=Invoke-Child 'rename' $path ($path+'.parked');Evidence 'N03-rename-during-pin' @{name=(Split-Path -Leaf $path);attempt=$p}
  if($p.ok){throw 'directory rename was not blocked by handle pin'}
  if($p.code -notin @('EPERM','EACCES','EBUSY')){throw 'unexpected rename failure; not sharing evidence'}
  if(-not(Test-Path -LiteralPath $path)){throw 'directory disappeared'}
 }
 $fresh=Join-Path $ai 'segment-1.txt'
 $p=Invoke-Child 'create' $fresh;Evidence 'N04-exclusive-create-positive' $p
 if(-not $p.ok -or [IO.File]::ReadAllText($fresh) -ne "synthetic segment`n"){throw 'ordinary create not usable under pins'}
 $p=Invoke-Child 'create' $original;Evidence 'N05-existing-file-reject' $p
 if($p.ok -or $p.code -ne 'EEXIST' -or (Get-FileHash -LiteralPath $original).Hash -ne $originalHash){throw 'exclusive collision changed existing bytes'}
 $p=Invoke-Child 'create' $hard;Evidence 'N06-hardlink-collision-reject' $p
 if($p.ok -or $p.code -ne 'EEXIST' -or (Get-FileHash -LiteralPath $sentinel).Hash -ne $outsideHash){throw 'hardlink collision modified outside bytes'}
 $rejected=$false
 try{$jh=[WsAiDirectoryProbe]::PinDirectory($junction);$jh.Dispose()}catch{$rejected=$true;Evidence 'N07-real-junction-denied' @{error=$_.Exception.Message}}
 if(-not $rejected){throw 'junction pin admitted'}
 if((Get-FileHash -LiteralPath $sentinel).Hash -ne $outsideHash){throw 'outside sentinel changed'}
}finally{
 for($i=$handles.Count-1;$i -ge 0;$i--){$handles[$i].Dispose()}
}
$p=Invoke-Child 'rename' $outer $park;Evidence 'N08-post-release-rename-positive' $p
if(-not $p.ok){throw 'released handle did not restore ordinary rename'}
$p=Invoke-Child 'rename' $park $outer;if(-not $p.ok){throw 'fixture restore failed'}
Write-Host 'AI native directory experiment PASS; not a production confinement proof.'
