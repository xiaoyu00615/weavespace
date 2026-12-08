$ErrorActionPreference='Stop'
$PSNativeCommandUseErrorActionPreference=$false
$root=(Get-Location).Path
if ((git rev-parse HEAD) -ne $env:GITHUB_SHA) { throw 'SHA mismatch' }
$ev=Join-Path $env:RUNNER_TEMP "lifecycle-browser-$env:GITHUB_RUN_ID-$env:GITHUB_RUN_ATTEMPT"
New-Item -ItemType Directory -Path $ev | Out-Null
$tsx=Join-Path $root 'apps/shell/src/__lifecycle_fixture.tsx'
$html=Join-Path $root 'apps/shell/__lifecycle_fixture.html'
if ((Test-Path $tsx) -or (Test-Path $html)) {throw 'Fixture destination exists'}
$profile=Join-Path $ev 'chrome-profile'
$chromePath=@((Join-Path $env:ProgramFiles 'Google\Chrome\Application\chrome.exe'),(Join-Path ${env:ProgramFiles(x86)} 'Google\Chrome\Application\chrome.exe')) | Where-Object {Test-Path $_} | Select-Object -First 1
if (-not $chromePath) {throw 'Chrome unavailable'}
$env:WS_A11Y_APP_URL='http://127.0.0.1:5188/__lifecycle_fixture.html'
$env:WS_A11Y_CDP_PORT='9235'
$env:WS_A11Y_EVIDENCE=$ev
$node=(Get-Command node).Source
$vite=$null;$chrome=$null
function Ready([scriptblock]$check,$process){
 for($i=0;$i -lt 60;$i++){if($process.HasExited){throw "process exited $($process.ExitCode)"};try{if (& $check){return}}catch{};Start-Sleep -Seconds 1};throw 'readiness timeout'
}
function Stop-Owned($p){if($null -ne $p -and -not $p.HasExited){& taskkill.exe /PID $p.Id /T /F | Out-Host;if(-not $p.WaitForExit(15000)){throw 'process cleanup failed'}}}
try{
 foreach($port in @(5188,9235)){if(Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue){throw "Unexpected listener $port"}}
 Copy-Item tools/browser/ui-f06-03a-lifecycle-fixture.tsx $tsx
 Copy-Item tools/browser/ui-f06-03a-lifecycle-fixture.html $html
 $vite=Start-Process -FilePath $node -ArgumentList @('node_modules/vite/bin/vite.js','--host','127.0.0.1','--port','5188','--strictPort') -WorkingDirectory (Join-Path $root 'apps/shell') -RedirectStandardOutput (Join-Path $ev 'vite.out.log') -RedirectStandardError (Join-Path $ev 'vite.err.log') -PassThru
 Ready {(Invoke-WebRequest -Uri $env:WS_A11Y_APP_URL -TimeoutSec 2).StatusCode -eq 200} $vite
 $chrome=Start-Process -FilePath $chromePath -ArgumentList @('--headless=new','--no-first-run','--disable-background-networking','--remote-debugging-address=127.0.0.1','--remote-debugging-port=9235',('--user-data-dir="'+$profile+'"'),'--window-size=1280,900',$env:WS_A11Y_APP_URL) -RedirectStandardOutput (Join-Path $ev 'chrome.out.log') -RedirectStandardError (Join-Path $ev 'chrome.err.log') -PassThru
 Ready {@((Invoke-RestMethod 'http://127.0.0.1:9235/json/list' -TimeoutSec 2)|Where-Object {$_.type -eq 'page' -and $_.url -eq $env:WS_A11Y_APP_URL}).Count -eq 1} $chrome
 node tests/browser/165-ui-f06-03a-lifecycle.test.mjs 2>&1 | Tee-Object (Join-Path $ev 'native.log')
 $rc=$LASTEXITCODE
 "browser-lifecycle=$rc" | Set-Content (Join-Path $ev 'exits.log')
 if($rc -ne 0){throw "Lifecycle browser failed $rc"}
}finally{
 try{Stop-Owned $chrome}finally{try{Stop-Owned $vite}finally{if(Test-Path $tsx){Remove-Item -LiteralPath $tsx};if(Test-Path $html){Remove-Item -LiteralPath $html}}}
}
git diff --exit-code HEAD --
exit $LASTEXITCODE
