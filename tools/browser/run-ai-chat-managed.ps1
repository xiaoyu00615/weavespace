# UI-F06-02 real Chrome CDP, actual Shell and disposable isolated legacy Host.
# Browser 156 remains byte-for-byte frozen; no physical keyboard/IME or Managed Multi claim.
$ErrorActionPreference = 'Stop'
$root = (Get-Location).Path
$actual = git rev-parse HEAD
if ($LASTEXITCODE -ne 0 -or $actual -ne $env:GITHUB_SHA) { throw 'Fixed SHA mismatch' }
$ev = Join-Path $env:RUNNER_TEMP "ai-chat-managed-$env:GITHUB_RUN_ID-$env:GITHUB_RUN_ATTEMPT"
if (Test-Path -LiteralPath $ev) { throw 'Evidence directory already exists' }
New-Item -ItemType Directory -Path $ev | Out-Null
$profile = Join-Path $env:WS_CI_OWNED_TEMP 'ai-chat-chrome-profile'
$chromePath = @(
  (Join-Path $env:ProgramFiles 'Google\Chrome\Application\chrome.exe'),
  (Join-Path ${env:ProgramFiles(x86)} 'Google\Chrome\Application\chrome.exe')
) | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
if (-not $chromePath) { throw 'Chrome executable not found on Windows runner' }
$nodePath = (Get-Command node -ErrorAction Stop).Source
$env:WS_A11Y_APP_URL = 'http://127.0.0.1:5178/'
$env:WS_A11Y_CDP_PORT = '9225'
$env:WS_A11Y_EVIDENCE = $ev
$env:WS_API_TARGET = 'http://127.0.0.1:5177'
$vite = $null
$chrome = $null
$dockHost = $null
function Wait-Ready([scriptblock]$check, [System.Diagnostics.Process]$process, [string]$label) {
  for ($i=0; $i -lt 60; $i++) {
    if ($process.HasExited) { throw "$label process exited: $($process.ExitCode)" }
    try { if (& $check) { return } } catch { }
    Start-Sleep -Seconds 1
  }
  throw "$label startup timed out"
}
function Stop-Owned([System.Diagnostics.Process]$process) {
  if ($null -ne $process -and -not $process.HasExited) {
    & taskkill.exe /PID $process.Id /T /F 2>&1 | Out-Host
    if (-not $process.WaitForExit(15000)) { throw "Owned process did not exit: $($process.Id)" }
  }
}
try {
  foreach ($port in @(5177,5178,9225)) {
    if (Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue) { throw "Unexpected listener on $port" }
  }
  $vite = Start-Process -FilePath $nodePath -ArgumentList @('node_modules/vite/bin/vite.js','--host','127.0.0.1','--port','5178','--strictPort') -WorkingDirectory (Join-Path $root 'apps/shell') -RedirectStandardOutput (Join-Path $ev 'shell.stdout.log') -RedirectStandardError (Join-Path $ev 'shell.stderr.log') -PassThru
  Wait-Ready { (Invoke-WebRequest -Uri $env:WS_A11Y_APP_URL -TimeoutSec 2).StatusCode -eq 200 } $vite 'Shell'
  $chrome = Start-Process -FilePath $chromePath -ArgumentList @('--headless=new','--no-first-run','--no-default-browser-check','--disable-background-networking','--remote-debugging-address=127.0.0.1','--remote-debugging-port=9225',('--user-data-dir="' + $profile + '"'),'--window-size=1280,900',$env:WS_A11Y_APP_URL) -RedirectStandardOutput (Join-Path $ev 'chrome.stdout.log') -RedirectStandardError (Join-Path $ev 'chrome.stderr.log') -PassThru
  Wait-Ready { @((Invoke-RestMethod -Uri 'http://127.0.0.1:9225/json/list' -TimeoutSec 2) | Where-Object { $_.type -eq 'page' -and $_.url -eq $env:WS_A11Y_APP_URL }).Count -eq 1 } $chrome 'Chrome CDP'
  @{ sha=$actual; scope='real Shell / managed Multi Host / headless Chrome CDP'; chrome=$chromePath; shellPid=$vite.Id; chromePid=$chrome.Id } | ConvertTo-Json | Set-Content -Encoding utf8 (Join-Path $ev 'ci-browser-context.json')
  $fixture = Join-Path $env:WS_CI_OWNED_TEMP 'ai-chat-managed-fixture'
  if (Test-Path -LiteralPath $fixture) { throw 'Managed fixture already exists' }
  $dockHost = Start-Process -FilePath $nodePath -ArgumentList @('tools/browser/ai-chat-managed-host.mjs','--port','5177','--base',('"' + $fixture + '"')) -WorkingDirectory $root -RedirectStandardOutput (Join-Path $ev 'managed-host.stdout.log') -RedirectStandardError (Join-Path $ev 'managed-host.stderr.log') -PassThru
  Wait-Ready { $s=Invoke-RestMethod -Uri 'http://127.0.0.1:5177/api/workspace/state' -TimeoutSec 2; $s.status -eq 'APPLIED' -and $s.projects.Count -eq 2 -and $s.workspaceMode -eq 'multi' } $dockHost 'Managed Host'
  $doc = Join-Path $fixture 'project-a/README.md'
  $before = (Get-FileHash -LiteralPath $doc -Algorithm SHA256).Hash
  node tests/browser/ai-chat-managed.test.mjs 2>&1 | Tee-Object -FilePath (Join-Path $ev 'ai-chat-browser-native.log')
  $rc = $LASTEXITCODE
  $after = (Get-FileHash -LiteralPath $doc -Algorithm SHA256).Hash
  @{ before=$before; after=$after; unchanged=($before -eq $after) } | ConvertTo-Json | Set-Content -Encoding utf8 (Join-Path $ev 'managed-fixture-hash.json')
  "ai-chat-browser-native=$rc" | Tee-Object -FilePath (Join-Path $root 'ci-exits.log') -Append
  if ($before -ne $after) { throw 'Managed fixture file changed' }
  if ($rc -ne 0) { throw "AI chat browser failed: $rc" }
  Stop-Owned $dockHost
  $dockHost = $null
  $emptyFixture = Join-Path $env:WS_CI_OWNED_TEMP 'ai-chat-empty-catalog-fixture'
  if (Test-Path -LiteralPath $emptyFixture) { throw 'Empty-catalog fixture already exists' }
  $dockHost = Start-Process -FilePath $nodePath -ArgumentList @('tools/browser/ai-chat-managed-host.mjs','--port','5177','--base',('"' + $emptyFixture + '"'),'--empty-catalog') -WorkingDirectory $root -RedirectStandardOutput (Join-Path $ev 'empty-catalog-host.stdout.log') -RedirectStandardError (Join-Path $ev 'empty-catalog-host.stderr.log') -PassThru
  Wait-Ready { $s=Invoke-RestMethod -Uri 'http://127.0.0.1:5177/api/workspace/state' -TimeoutSec 2; $s.status -eq 'APPLIED' -and $s.projects.Count -eq 2 -and $s.workspaceMode -eq 'multi' } $dockHost 'Empty-catalog Host'
  $emptyDoc = Join-Path $emptyFixture 'project-a/README.md'
  $emptyBefore = (Get-FileHash -LiteralPath $emptyDoc -Algorithm SHA256).Hash
  node tests/browser/ai-chat-empty-catalog.test.mjs 2>&1 | Tee-Object -FilePath (Join-Path $ev 'ai-chat-empty-catalog-native.log')
  $emptyRc = $LASTEXITCODE
  $emptyAfter = (Get-FileHash -LiteralPath $emptyDoc -Algorithm SHA256).Hash
  @{ before=$emptyBefore; after=$emptyAfter; unchanged=($emptyBefore -eq $emptyAfter) } | ConvertTo-Json | Set-Content -Encoding utf8 (Join-Path $ev 'empty-catalog-fixture-hash.json')
  "ai-chat-empty-catalog-native=$emptyRc" | Tee-Object -FilePath (Join-Path $root 'ci-exits.log') -Append
  if ($emptyBefore -ne $emptyAfter) { throw 'Empty-catalog fixture file changed' }
  if ($emptyRc -ne 0) { throw "AI empty-catalog browser failed: $emptyRc" }
} finally {
  try { Stop-Owned $chrome } finally { try { Stop-Owned $vite } finally { Stop-Owned $dockHost } }
}
