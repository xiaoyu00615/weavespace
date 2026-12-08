# UI-F04-01 A11Y: real Chrome CDP against the actual fixed-SHA Shell, Demo scope only.
# Browser 156 remains byte-for-byte frozen; no physical keyboard/IME or Managed Multi claim.
$ErrorActionPreference = 'Stop'
$root = (Get-Location).Path
$actual = git rev-parse HEAD
if ($LASTEXITCODE -ne 0 -or $actual -ne $env:GITHUB_SHA) { throw 'Fixed SHA mismatch' }
$ev = Join-Path $env:RUNNER_TEMP "uif04-a11y-$env:GITHUB_RUN_ID-$env:GITHUB_RUN_ATTEMPT"
if (Test-Path -LiteralPath $ev) { throw 'Evidence directory already exists' }
New-Item -ItemType Directory -Path $ev | Out-Null
$profile = Join-Path $env:WS_CI_OWNED_TEMP 'a11y-chrome-profile'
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
  foreach ($port in @(5178,9225)) {
    if (Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue) { throw "Unexpected listener on $port" }
  }
  $vite = Start-Process -FilePath $nodePath -ArgumentList @('node_modules/vite/bin/vite.js','--host','127.0.0.1','--port','5178','--strictPort') -WorkingDirectory (Join-Path $root 'apps/shell') -RedirectStandardOutput (Join-Path $ev 'shell.stdout.log') -RedirectStandardError (Join-Path $ev 'shell.stderr.log') -PassThru
  Wait-Ready { (Invoke-WebRequest -Uri $env:WS_A11Y_APP_URL -TimeoutSec 2).StatusCode -eq 200 } $vite 'Shell'
  $chrome = Start-Process -FilePath $chromePath -ArgumentList @('--headless=new','--no-first-run','--no-default-browser-check','--disable-background-networking','--remote-debugging-address=127.0.0.1','--remote-debugging-port=9225',('--user-data-dir="' + $profile + '"'),'--window-size=1280,900',$env:WS_A11Y_APP_URL) -RedirectStandardOutput (Join-Path $ev 'chrome.stdout.log') -RedirectStandardError (Join-Path $ev 'chrome.stderr.log') -PassThru
  Wait-Ready { @((Invoke-RestMethod -Uri 'http://127.0.0.1:9225/json/list' -TimeoutSec 2) | Where-Object { $_.type -eq 'page' -and $_.url -eq $env:WS_A11Y_APP_URL }).Count -eq 1 } $chrome 'Chrome CDP'
  @{ sha=$actual; scope='real Shell Demo / headless Chrome CDP'; chrome=$chromePath; shellPid=$vite.Id; chromePid=$chrome.Id } | ConvertTo-Json | Set-Content -Encoding utf8 (Join-Path $ev 'ci-browser-context.json')
  node tests/browser/156-ui-f04-01-a11y-command-palette.test.mjs 2>&1 | Tee-Object -FilePath (Join-Path $ev 'browser156-native.log')
  $rc = $LASTEXITCODE
  "browser156-native=$rc" | Tee-Object -FilePath (Join-Path $root 'ci-exits.log') -Append
  if ($rc -ne 0) { throw "Browser 156 failed: $rc" }
  $report = Get-Content -Raw (Join-Path $ev 'assertions.json') | ConvertFrom-Json
  $envReport = Get-Content -Raw (Join-Path $ev 'environment.json') | ConvertFrom-Json
  $ids = @(1..10 | ForEach-Object { 'A{0:D2}' -f $_ })
  if (($report.results.Count -ne 10) -or (($report.results.id -join ',') -ne ($ids -join ',')) -or @($report.results | Where-Object { $_.ok -ne $true }).Count -ne 0) { throw 'Incomplete Browser 156 assertions' }
  if ($envReport.inputMode -ne 'cdp' -or $envReport.source.head -ne $actual -or $envReport.browser -notmatch '^Chrome/') { throw 'Browser evidence mode or SHA mismatch' }
  'browser156-evidence=0' | Tee-Object -FilePath (Join-Path $root 'ci-exits.log') -Append
  if ($env:WS_FOCUS157 -eq '1') {
    node tests/browser/157-ui-f04-01-palette-focus.test.mjs 2>&1 | Tee-Object -FilePath (Join-Path $ev 'browser157-native.log')
    $rc = $LASTEXITCODE
    "browser157-native=$rc" | Tee-Object -FilePath (Join-Path $root 'ci-exits.log') -Append
    if ($rc -ne 0) { throw "Browser 157 failed: $rc" }
  }
  if ($env:WS_E4_158 -eq '1') {
    node tests/browser/158-ui-f04-01-blocked-shortcut-consume.test.mjs 2>&1 | Tee-Object -FilePath (Join-Path $ev 'browser158-native.log')
    $rc = $LASTEXITCODE
    "browser158-native=$rc" | Tee-Object -FilePath (Join-Path $root 'ci-exits.log') -Append
    if ($rc -ne 0) { throw "Browser 158 failed: $rc" }
  }
} finally {
  try { Stop-Owned $chrome } finally { Stop-Owned $vite }
}
