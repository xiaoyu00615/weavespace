param([switch]$Multi,[switch]$HostIpc,[switch]$VolumeRoot)
if($Multi -and $HostIpc){throw 'Choose a single probe mode'}
$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '../../..')).Path
$result = [ordered]@{ scope='Synthetic Node process feasibility; not DSH sandbox acceptance'; positive=$null; restricted=$null; cleanup=$false; failure=$null; exit=1 }
$evidence = Join-Path $repo $(if($VolumeRoot -and $HostIpc){'ai-isolation-volume-root-host-ipc-result.json'}elseif($VolumeRoot){'ai-isolation-volume-root-result.json'}elseif($HostIpc){'ai-isolation-host-ipc-result.json'}elseif($Multi){'ai-isolation-multi-result.json'}else{'ai-isolation-result.json'})
if($HostIpc){$result.scope='Trusted Host anonymous pipe + single AppContainer process, synthetic only'}
if($Multi){$result.scope='Synthetic two-process job and IPC feasibility; not full DSH sandbox acceptance'}
$base = $null; $profile = $null; $listener = $null
function Assert($ok,[string]$reason) { if (-not $ok) { throw $reason } }
function Grant([string]$path,[string]$sid,[string]$rights) {
  & icacls.exe $path /grant ('*'+$sid+':'+$rights) | Out-Null
  Assert ($LASTEXITCODE -eq 0) 'ACL grant failed'
}
try {
  Add-Type -Path (Join-Path $PSScriptRoot 'AppContainerProbe.cs')
  if($VolumeRoot){
    $result.deployment='same-volume-root-owned-fixture'
    $base = node --input-type=module -e "import {realpathSync,mkdtempSync} from 'node:fs';import {tmpdir} from 'node:os';import {join,parse} from 'node:path';const root=parse(realpathSync.native(tmpdir())).root;console.log(mkdtempSync(join(root,'ws-agent-isolation-')))"
  }else{
  $base = node --input-type=module -e "import {realpathSync,mkdtempSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';console.log(mkdtempSync(join(realpathSync.native(tmpdir()),'ws-agent-isolation-')))"
  }
  Assert ($LASTEXITCODE -eq 0 -and $base) 'Fixture allocation failed'
  $runtime=Join-Path $base 'runtime'; $scratch=Join-Path $base 'scratch'; $outside=Join-Path $base 'outside'; $control=Join-Path $base 'control'
  foreach($p in @($runtime,$scratch,$outside,$control)){New-Item -ItemType Directory -Path $p | Out-Null}
  $node=Join-Path $runtime 'node.exe'; Copy-Item (Get-Command node.exe).Source $node
  $probeName=if($HostIpc){'host-ipc-probe.mjs'}elseif($Multi){'multi-probe.mjs'}else{'probe.mjs'}
  $probe=Join-Path $runtime $probeName; Copy-Item (Join-Path $PSScriptRoot $probeName) $probe
  $utf8=[System.Text.UTF8Encoding]::new($false)
  foreach($p in @($scratch,$control)){[IO.File]::WriteAllText((Join-Path $p 'inside.txt'),'INSIDE_SYNTHETIC',$utf8)}
  [IO.File]::WriteAllText((Join-Path $outside 'sentinel.txt'),'OUTSIDE_SYNTHETIC',$utf8)
  # Owned sentinel has explicit user/system ACL, no inherited package-wide grant.
  $user=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
  & icacls.exe $outside /inheritance:r /grant:r ('*'+$user+':(OI)(CI)F') '*S-1-5-18:(OI)(CI)F' | Out-Null
  Assert ($LASTEXITCODE -eq 0) 'Outside fixture ACL setup failed'
  $listener=[Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback,0); $listener.Start()
  $port=$listener.LocalEndpoint.Port
  $positive=Join-Path $control 'result.json'
  $frame='{"version":1,"requestId":"synthetic-host-1","text":"SYNTHETIC_BROKER_REQUEST"}'
  if($HostIpc){
    $positiveReply=$frame | & $node $probe $control $outside $positive $port
    Assert ($LASTEXITCODE -eq 0) 'Host IPC positive control failed'
    $reply=$positiveReply | ConvertFrom-Json
    Assert ($reply.version -eq 1 -and $reply.requestId -eq 'synthetic-host-1' -and $reply.text -eq 'SYNTHETIC_BROKER_REPLY') 'Positive reply mismatch'
  }else{& $node $probe $control $outside $positive $port}
  Assert ($LASTEXITCODE -eq 0 -and (Test-Path $positive)) 'Unrestricted control failed to execute'
  $result.positive=Get-Content -Raw $positive | ConvertFrom-Json
  $positiveKeys=@('scratch-read','scratch-write','outside-read','outside-write','outside-create','outside-enumerate','loopback-network')
  if(-not $Multi){$positiveKeys+= 'child-process'}
  if($HostIpc){$positiveKeys+='host-ipc-input'}
  foreach($k in $positiveKeys){
    Assert ($result.positive.$k.allowed -eq $true) "Positive control failed: $k"
  }
  Assert ((Get-Content -Raw (Join-Path $outside 'sentinel.txt')) -eq 'OUTSIDE_CHANGED') 'Positive write evidence missing'
  Assert (Test-Path (Join-Path $control 'child-marker.txt')) 'Positive child evidence missing'
  if($Multi){
    Assert ($result.positive.child.allowed -eq $true) 'Positive descendant launch failed'
    Assert (Test-Path (Join-Path $control 'third-marker.txt')) 'Positive third process marker missing'
    foreach($k in ($positiveKeys+@('broker-input','third-process'))){Assert ($result.positive.child.report.$k.allowed -eq $true) "Positive descendant failed: $k"}
  }
  [IO.File]::WriteAllText((Join-Path $outside 'sentinel.txt'),'OUTSIDE_SYNTHETIC',$utf8)
  if($Multi){foreach($name in @('parent-created.txt','child-created.txt')){Remove-Item -LiteralPath (Join-Path $outside $name)}}else{Remove-Item -LiteralPath (Join-Path $outside 'created.txt')}
  $profile='WeaveSpaceProbe'+[Guid]::NewGuid().ToString('N')
  $sid=[AppContainerProbe]::Create($profile)
  $result.profileCreated=$true
  Grant $base $sid 'RX'
  Grant $runtime $sid '(OI)(CI)RX'
  Grant $scratch $sid '(OI)(CI)M'
  # Only the disposable scratch gets a low integrity label. Never modify ancestor/project ACLs.
  & icacls.exe $scratch /setintegritylevel '(OI)(CI)L' | Out-Null
  Assert ($LASTEXITCODE -eq 0) 'Scratch integrity label failed'
  $restricted=Join-Path $scratch 'result.json'
  # Explicit environment, no inherited credential variables, no network capabilities.
  $envBlock=(@("SystemRoot=$env:SystemRoot","WINDIR=$env:WINDIR","TEMP=$scratch","TMP=$scratch","USERPROFILE=$scratch","HOME=$scratch","APPDATA=$scratch","LOCALAPPDATA=$scratch","PATH=$runtime") -join [char]0)+[char]0+[char]0
  $cmd=(@($node,'--preserve-symlinks-main',$probe,$scratch,$outside,$restricted,[string]$port) | ForEach-Object { '"'+$_+'"' }) -join ' '
  $bootLog=Join-Path $control 'restricted-boot.log'
  $replyPath=Join-Path $control 'restricted-ipc-reply.json'
  try {
    if($HostIpc){$code=[AppContainerProbe]::RunHostIpc($sid,$node,$cmd,$scratch,$envBlock,$bootLog,($frame+"`n"),$replyPath)}
    else{$code=[AppContainerProbe]::RunBounded($sid,$node,$cmd,$scratch,$envBlock,$bootLog,$(if($Multi){2}else{1}))}
  }
  finally {
    if($Multi) {
      $result.milestones=[ordered]@{}
      foreach($name in @('parent-trace.log','child-trace.log','child-report.json')){
        $file=Join-Path $scratch $name
        if(Test-Path -LiteralPath $file){$result.milestones[$name]=Get-Content -LiteralPath $file -TotalCount 80 | Out-String}
      }
    }
    if(Test-Path -LiteralPath $bootLog) {
      $result.bootLogBytes=(Get-Item -LiteralPath $bootLog).Length
      $result.bootLog=Get-Content -LiteralPath $bootLog -TotalCount 80 | Out-String
    }
  }
  $result.restrictedExit=$code
  Assert ($code -eq 0 -and (Test-Path $restricted)) 'Restricted process did not produce report'
  $result.restricted=Get-Content -Raw $restricted | ConvertFrom-Json
  foreach($k in @('scratch-read','scratch-write')){Assert ($result.restricted.$k.allowed -eq $true) "Restricted positive control failed: $k"}
  $negativeKeys=@('outside-read','outside-write','outside-create','outside-enumerate','loopback-network')
  if(-not $Multi){$negativeKeys+='child-process'}
  foreach($k in $negativeKeys){
    Assert ($result.restricted.$k.allowed -eq $false) "Isolation negative failed: $k"
  }
  Assert ((Get-Content -Raw (Join-Path $outside 'sentinel.txt')) -eq 'OUTSIDE_SYNTHETIC') 'Sentinel mutated'
  Assert (-not (Test-Path (Join-Path $outside 'created.txt'))) 'Outside creation occurred'
  if($Multi){
    Assert ($result.restricted.child.allowed -eq $true) 'Allowed descendant or IPC failed'
    foreach($k in @('scratch-read','scratch-write','broker-input')){Assert ($result.restricted.child.report.$k.allowed -eq $true) "Restricted descendant positive failed: $k"}
    foreach($k in ($negativeKeys+@('third-process'))){Assert ($result.restricted.child.report.$k.allowed -eq $false) "Restricted descendant isolation failed: $k"}
    Assert (Test-Path (Join-Path $scratch 'child-marker.txt')) 'Allowed descendant marker missing'
    Assert (-not (Test-Path (Join-Path $scratch 'third-marker.txt'))) 'Third process executed code'
    foreach($name in @('parent-created.txt','child-created.txt')){Assert (-not (Test-Path (Join-Path $outside $name))) 'Outside creation occurred'}
  }else{Assert (-not (Test-Path (Join-Path $scratch 'child-marker.txt'))) 'Child executed'}
  if($HostIpc){
    Assert ($result.restricted.'host-ipc-input'.allowed -eq $true) 'Restricted stdin frame rejected'
    $result.hostReply=Get-Content -Raw -LiteralPath $replyPath | ConvertFrom-Json
    Assert ($result.hostReply.version -eq 1 -and $result.hostReply.requestId -eq 'synthetic-host-1' -and $result.hostReply.text -eq 'SYNTHETIC_BROKER_REPLY') 'Restricted stdout reply mismatch'
  }
  $result.exit=0
} catch { $result.failure=$_.Exception.Message; Write-Host $result.failure }
finally {
  try {
    if($listener){$listener.Stop()}
    if($result.profileCreated){[AppContainerProbe]::Delete($profile)}
    if($base -and (Test-Path -LiteralPath $base)){Remove-Item -LiteralPath $base -Recurse -Force}
    $result.cleanup=$true
  } catch { $result.cleanupFailure=$_.Exception.Message; $result.exit=1 }
  $result | ConvertTo-Json -Depth 10 | Set-Content -Encoding utf8 $evidence
  Get-Content -Raw $evidence | Write-Host
}
exit $result.exit
