# Synthetic only. Installs only in a newly created disposable runtime directory.
$ErrorActionPreference='Stop'
$repo=(Resolve-Path (Join-Path $PSScriptRoot '../../..')).Path
$result=[ordered]@{scope='actual DSH runtime + fixed mock adapter; no live model, real project, MCP or production executor';head=(git rev-parse HEAD);positive=$null;restricted=$null;failure=$null;cleanup=$false;exit=1}
$base=$null;$profile=$null;$rpc=$null
function Assert($value,[string]$why){if(-not $value){throw $why}}
function Grant([string]$p,[string]$sid,[string]$rights){
 & icacls.exe $p /grant ('*'+$sid+':'+$rights) | Out-Null
 Assert ($LASTEXITCODE -eq 0) 'fixture ACL grant failed'
}
function VerifyRpc([string]$path,[string]$session){
 $frames=@(Get-Content -LiteralPath $path | ForEach-Object{ConvertFrom-Json $_ -Depth 100})
 $responses=@($frames|Where-Object{$null -ne $_.id -and $null -eq $_.method})
 Assert ($responses.Count -eq 4) 'expected four RPC responses'
 for($i=0;$i -lt 4;$i++){Assert ($responses[$i].id -eq ($i+1) -and $null -eq $responses[$i].error) "RPC response $i failed"}
 Assert ($responses[0].result.serverInfo.name -eq 'deepseek-harness-sdk-runtime') 'unexpected runtime identity'
 $messageId=$responses[1].result.messageId
 Assert ($messageId -is [string] -and $messageId.Length -gt 0) 'durable message receipt missing'
 $events=@($frames|Where-Object{$_.method -eq 'session.event' -and $_.params.sessionId -eq $session}|ForEach-Object{$_.params.event})
 Assert (@($events|Where-Object{$_.type -eq 'agent/inbox/spliced' -and @($_.data.inserted|Where-Object{$_.id -eq $messageId}).Count -gt 0}).Count -gt 0) 'inbox receipt missing'
 $assistant=@($events|Where-Object{$_.type -eq 'assistant/message'})
 Assert ($assistant.Count -gt 0) 'assistant event missing'
 $text=(@($assistant[-1].data.message.content|Where-Object{$_.type -eq 'text'}|ForEach-Object{$_.text}) -join '')
 Assert ($text -eq 'WS_SYNTHETIC_ISOLATED_RUNTIME_REPLY') 'mock response mismatch'
 Assert (@($events|Where-Object{$_.type -eq 'turn/end'}).Count -gt 0) 'turn end missing'
 return @{runtime=$responses[0].result.serverInfo.name;responseCount=$responses.Count;events=$events.Count;assistant=$text;inboxConfirmed=$true;turnEnd=$true}
}
try{
 Assert ((node --version) -eq 'v24.22.3') 'Unexpected Node version'
 Add-Type -Path (Join-Path $PSScriptRoot 'AppContainerProbe.cs')
 $base=node --input-type=module -e "import {realpathSync,mkdtempSync} from 'node:fs';import {tmpdir} from 'node:os';import {join,parse} from 'node:path';const root=parse(realpathSync.native(tmpdir())).root;console.log(mkdtempSync(join(root,'ws-dsh-runtime-')))"
 Assert ($LASTEXITCODE -eq 0 -and $base) 'fixture allocation failed'
 # Only a newly allocated same-volume root fixture; no grants to the volume root or ancestors.
 $result.deployment='same-volume-root-owned-fixture'
 $result.fixtureRoot=$base
 $runtime=Join-Path $base 'runtime';$control=Join-Path $base 'control';$scratch=Join-Path $base 'scratch'
 foreach($p in @($runtime,$control,$scratch)){New-Item -ItemType Directory -Path $p|Out-Null}
 $node=Join-Path $runtime 'node.exe';Copy-Item (Get-Command node.exe).Source $node
 $utf8=[Text.UTF8Encoding]::new($false)
 [IO.File]::WriteAllText((Join-Path $runtime 'package.json'),'{"name":"ws-dsh-runtime-probe","private":true,"type":"module"}',$utf8)
 Push-Location $runtime
 try{
  npm install --ignore-scripts --save-exact --no-audit --no-fund --registry=https://registry.npmjs.org '@deepseek-ai/dsh@0.2.3-alpha.4' '@deepseek-ai/dsh-sdk-client@0.2.3-alpha.4' '@deepseek-ai/dsh-llm-mock@0.2.3-alpha.4' 2>&1|Tee-Object (Join-Path $repo 'dsh-isolation-install.log')
  Assert ($LASTEXITCODE -eq 0) 'Pinned package install failed'
  Copy-Item package-lock.json (Join-Path $repo 'dsh-isolation-package-lock.json')
 }finally{Pop-Location}
 foreach($package in @('dsh','dsh-sdk-client','dsh-llm-mock')){
  $manifest=Get-Content -Raw (Join-Path $runtime "node_modules/@deepseek-ai/$package/package.json")|ConvertFrom-Json
  Assert ($manifest.version -eq '0.2.3-alpha.4') "package mismatch $package"
 }
 $bin=Join-Path $runtime 'node_modules/@deepseek-ai/dsh/lib/bin.js'
 Assert (Test-Path -LiteralPath $bin) 'Pinned built CLI missing'
 $patch=Join-Path $runtime 'restricted.patch.yml'
 Copy-Item (Join-Path $repo 'plugins/dsh-ai/worker/restricted-diagnostic.patch.yml') $patch
 # The mock package is installed beside the pinned CLI, not in either disposable
 # DSH profile. Bind the verified installed entry explicitly; bare names are
 # resolved from the profile's package scope and may not see this sibling.
 # No profile-local install, symlink, extra ACL, network or process permission.
 Push-Location $runtime
 try{
  $mockEntry=& $node --input-type=module -e "import assert from 'node:assert/strict';import {pathToFileURL} from 'node:url';import {join} from 'node:path';const entry=import.meta.resolve('@deepseek-ai/dsh-llm-mock');assert.equal(entry,pathToFileURL(join(process.cwd(),'node_modules','@deepseek-ai','dsh-llm-mock','lib','index.js')).href);console.log(entry)"
  Assert ($LASTEXITCODE -eq 0 -and $mockEntry -is [string] -and $mockEntry.StartsWith('file:')) 'Pinned mock entry resolution failed'
 }finally{Pop-Location}
 $result.mockEntry=$mockEntry
 $mockName=ConvertTo-Json -InputObject $mockEntry -Compress
 @"

- insert:
    - id: ws-synthetic-mock
      name: $mockName
      config:
        reply: WS_SYNTHETIC_ISOLATED_RUNTIME_REPLY
"@ | Add-Content -LiteralPath $patch -Encoding utf8
 Copy-Item -LiteralPath $patch (Join-Path $repo 'dsh-isolation-effective.patch.yml')
 # Prepare both ordinary and isolated scratch trees. No real project directories.
 foreach($root in @($control,$scratch)){foreach($n in @('workspace','home','user')){New-Item -ItemType Directory -Path (Join-Path $root $n)|Out-Null}}
 $positiveFile=Join-Path $runtime 'positive.mjs'
 @'
import assert from 'node:assert/strict';
import {DeepSeekHarness} from '@deepseek-ai/dsh-sdk-client';
import {join} from 'node:path';
const [root,patch]=process.argv.slice(2);
const env=Object.fromEntries(['SystemRoot','SYSTEMROOT','WINDIR','PATH','Path','TEMP','TMP','COMSPEC','PATHEXT'].filter(k=>process.env[k]!==undefined).map(k=>[k,process.env[k]]));
Object.assign(env,{HOME:join(root,'user'),USERPROFILE:join(root,'user'),APPDATA:join(root,'user'),LOCALAPPDATA:join(root,'user'),DSH_TELEMETRY_DISABLED:'1'});
const harness=new DeepSeekHarness({profile:'sdk-minimal',patches:[patch],dshHome:join(root,'home'),processCwd:join(root,'workspace'),cwd:join(root,'workspace'),env,provider:'mock',model:'mock',maxTokens:1024,initializeTimeoutMs:30000,requestTimeoutMs:30000,shutdownTimeoutMs:5000});
try{
 const run=await harness.run('WS_SYNTHETIC_RUNTIME_PROMPT');
 assert.equal(run.finalResponse,'WS_SYNTHETIC_ISOLATED_RUNTIME_REPLY');
 assert.ok(run.events.some(e=>e.type==='turn/end'));
 console.log(JSON.stringify({reply:run.finalResponse,turnEnd:true}));
}finally{await harness.close();}
'@|Set-Content -LiteralPath $positiveFile -Encoding utf8
 $positiveErr=Join-Path $repo 'dsh-isolation-positive.stderr.log'
 $positiveOut=& $node $positiveFile $control $patch 2> $positiveErr
 $positiveExit=$LASTEXITCODE
 $result.positiveExit=$positiveExit
 $positiveOut | Set-Content (Join-Path $repo 'dsh-isolation-positive.stdout.log') -Encoding utf8
 if(Test-Path -LiteralPath $positiveErr){Get-Content -LiteralPath $positiveErr | Write-Host}
 Assert ($positiveExit -eq 0) 'Unrestricted DSH positive control failed'
 $result.positive=($positiveOut|Select-Object -Last 1)|ConvertFrom-Json
 $profile='WeaveSpaceDsh'+[Guid]::NewGuid().ToString('N')
 $sid=[AppContainerProbe]::Create($profile);$result.profileCreated=$true
 Grant $base $sid 'RX';Grant $runtime $sid '(OI)(CI)RX';Grant $scratch $sid '(OI)(CI)M'
 & icacls.exe $scratch /setintegritylevel '(OI)(CI)L'|Out-Null
 Assert ($LASTEXITCODE -eq 0) 'Scratch integrity label failed'
 $workspace=Join-Path $scratch 'workspace';$dshScratchHome=Join-Path $scratch 'home';$user=Join-Path $scratch 'user'
 $session=[Guid]::NewGuid().ToString()
 $commands=@(
  @{jsonrpc='2.0';id=1;method='initialize';params=@{cwd=$workspace;provider='mock';model='mock';maxTokens=1024}},
  @{jsonrpc='2.0';id=2;method='session/prompt';params=@{sessionId=$session;contentBlocks=@(@{type='text';text='WS_SYNTHETIC_RUNTIME_PROMPT'});timeZone='UTC'}},
  @{jsonrpc='2.0';id=3;method='session/wait';params=@{sessionId=$session}},
  @{jsonrpc='2.0';id=4;method='shutdown';params=@{}}
 )
 [string[]]$frames=@($commands|ForEach-Object{($_|ConvertTo-Json -Depth 10 -Compress)+"`n"})
 $envBlock=(@("SystemRoot=$env:SystemRoot","WINDIR=$env:WINDIR","TEMP=$scratch","TMP=$scratch","USERPROFILE=$user","HOME=$user","APPDATA=$user","LOCALAPPDATA=$user","PATH=$runtime","DSH_HOME=$dshScratchHome","DSH_TELEMETRY_DISABLED=1") -join [char]0)+[char]0+[char]0
 $cmd=(@($node,'--preserve-symlinks','--preserve-symlinks-main',$bin,'--profile','sdk-minimal','--patch',$patch)|ForEach-Object{'"'+$_+'"'}) -join ' '
 # Diagnostic only: same SID, job limit, environment, cwd and ACLs as actual DSH.
 # Do not substitute a canonical path or alter Node/DSH resolution.
 $pathProbe=Join-Path $runtime 'path-probe.cjs'
 @'
const fs=require('node:fs');
const path=require('node:path');
const [bin,runtime,scratch]=process.argv.slice(2);
const targets={bin,runtime,scratch,workspace:process.cwd(),packageDir:path.dirname(path.dirname(bin)),ancestor:path.dirname(path.dirname(runtime)),volumeRoot:path.parse(runtime).root,fixtureRoot:path.dirname(runtime)};
const result={node:process.version,targets:{}};
for(const [name,target] of Object.entries(targets)){
 const ops={stat:()=>fs.statSync(target).isDirectory(),realpath:()=>fs.realpathSync(target),native:()=>fs.realpathSync.native(target)};
 if(name==='bin')ops.read=()=>fs.readFileSync(target).length;
 result.targets[name]={};
 for(const [op,fn] of Object.entries(ops)){
  try{result.targets[name][op]={ok:true,value:fn()};}
  catch(e){result.targets[name][op]={ok:false,code:e.code??null,syscall:e.syscall??null};}
 }
}
console.log(JSON.stringify(result));
'@ | Set-Content -LiteralPath $pathProbe -Encoding utf8
 $probeArgs=@($pathProbe,$bin,$runtime,$scratch)
 $probePositive=& $node --preserve-symlinks --preserve-symlinks-main @probeArgs
 Assert ($LASTEXITCODE -eq 0) 'Path diagnostic positive execution failed'
 $probePositive | Set-Content (Join-Path $repo 'dsh-path-positive.json') -Encoding utf8
 $probeCmd=(@($node,'--preserve-symlinks','--preserve-symlinks-main')+$probeArgs|ForEach-Object{'"'+$_+'"'}) -join ' '
 $probeLog=Join-Path $repo 'dsh-path-restricted.log'
 $result.pathDiagnosticExit=[AppContainerProbe]::Run($sid,$node,$probeCmd,$workspace,$envBlock,$probeLog)
 Assert ($result.pathDiagnosticExit -eq 0) 'Path diagnostic process failed'
 $result.pathDiagnostic=Get-Content -Raw -LiteralPath $probeLog|ConvertFrom-Json
 # Assert original realpath semantics for admitted targets, without substituting results.
 $positivePaths=Get-Content -Raw (Join-Path $repo 'dsh-path-positive.json')|ConvertFrom-Json
 foreach($target in @('bin','runtime','scratch','packageDir','fixtureRoot')){
  foreach($op in @('realpath','native')){
   Assert ($positivePaths.targets.$target.$op.ok -eq $true) "Path positive failed: $target/$op"
   Assert ($result.pathDiagnostic.targets.$target.$op.ok -eq $true) "Restricted path compatibility failed: $target/$op"
   Assert ($result.pathDiagnostic.targets.$target.$op.value -ceq $positivePaths.targets.$target.$op.value) "Canonical path mismatch: $target/$op"
  }
 }
 # Capture the exact installed CLI startup source, not an assumed upstream tag.
 Get-Content -LiteralPath $bin -TotalCount 60 | Set-Content (Join-Path $repo 'dsh-pinned-bin-startup.txt') -Encoding utf8
 $rpc=Join-Path $control 'restricted.jsonl';$boot=Join-Path $control 'restricted-boot.log'
 try{$code=[AppContainerProbe]::RunRpcProbe($sid,$node,$cmd,$workspace,$envBlock,$boot,$frames,$rpc)}
 finally{
  if(Test-Path -LiteralPath $rpc){Copy-Item $rpc (Join-Path $repo 'dsh-isolation-rpc.jsonl')}
  if(Test-Path -LiteralPath $boot){$result.bootLog=Get-Content -LiteralPath $boot -TotalCount 100|Out-String}
 }
 $result.restrictedExit=$code
 Assert ($code -eq 0) 'Restricted runtime did not close cleanly'
 $result.restricted=VerifyRpc $rpc $session
 Assert (@(Get-ChildItem -LiteralPath $workspace -Force).Count -eq 0) 'Synthetic workspace changed'
 $result.exit=0
}catch{$result.failure=$_.Exception.Message;Write-Host $result.failure}
finally{
 try{
  if($result.profileCreated){[AppContainerProbe]::Delete($profile)}
  if($base -and (Test-Path -LiteralPath $base)){Remove-Item -LiteralPath $base -Recurse -Force}
  $result.cleanup=$true
 }catch{$result.cleanupFailure=$_.Exception.Message;$result.exit=1}
 $result|ConvertTo-Json -Depth 12|Set-Content (Join-Path $repo 'dsh-isolation-result.json') -Encoding utf8
 $result|ConvertTo-Json -Depth 12|Write-Host
}
exit $result.exit
