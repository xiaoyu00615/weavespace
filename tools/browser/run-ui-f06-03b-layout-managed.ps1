# UI-F06-02 real Chrome CDP, actual Shell and disposable isolated legacy Host.
# Browser 156 remains byte-for-byte frozen; no physical keyboard/IME or Managed Multi claim.
$ErrorActionPreference = 'Stop'
$root = (Get-Location).Path
$actual = git rev-parse HEAD
if ($LASTEXITCODE -ne 0 -or $actual -ne $env:GITHUB_SHA) { throw 'Fixed SHA mismatch' }
$ev = Join-Path $env:RUNNER_TEMP "uif06-layout-managed-$env:GITHUB_RUN_ID-$env:GITHUB_RUN_ATTEMPT"
if (Test-Path -LiteralPath $ev) { throw 'Evidence directory already exists' }
New-Item -ItemType Directory -Path $ev | Out-Null
$profile = Join-Path $env:WS_CI_OWNED_TEMP 'side-layout-chrome-profile'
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
  $fixture = Join-Path $env:WS_CI_OWNED_TEMP 'side166-managed'
  if (Test-Path -LiteralPath $fixture) { throw 'Managed fixture already exists' }
  $env:WS_MOVE_PICKER_FIXTURE = '1'
  $dockHost = Start-Process -FilePath $nodePath -ArgumentList @('tools/browser/side-dock-managed-host.mjs','--port','5177','--base',('"' + $fixture + '"')) -WorkingDirectory $root -RedirectStandardOutput (Join-Path $ev 'managed-host.stdout.log') -RedirectStandardError (Join-Path $ev 'managed-host.stderr.log') -PassThru
  Wait-Ready { $s=Invoke-RestMethod -Uri 'http://127.0.0.1:5177/api/workspace/state' -TimeoutSec 2; $s.status -eq 'APPLIED' -and $s.projects.Count -eq 2 -and $s.workspaceMode -eq 'multi' } $dockHost 'Managed Host'
  $doc = Join-Path $fixture 'project-a/README.md'
  $before = (Get-FileHash -LiteralPath $doc -Algorithm SHA256).Hash
  $fallback = Join-Path $fixture 'project-a/fallback.json'
  $fallbackBefore = (Get-FileHash -LiteralPath $fallback -Algorithm SHA256).Hash
  $imageHashes = @{}
  foreach ($name in @('fixture.png','fixture.jpg','fixture.webp','invalid.png','rename-source.custom')) { $imageHashes[$name] = (Get-FileHash -LiteralPath (Join-Path $fixture "project-a/$name") -Algorithm SHA256).Hash }
  $moveSource = Join-Path $fixture 'project-a/move-source.bin'
  $moveTarget = Join-Path $fixture 'project-a/move-dest/zz-target/move-source.bin'
  $moveBefore = (Get-FileHash -LiteralPath $moveSource -Algorithm SHA256).Hash
  if (Test-Path -LiteralPath $moveTarget) { throw 'Move target exists before test' }
  $cutSource = Join-Path $fixture 'project-a/cut-source.bin'
  $cutTarget = Join-Path $fixture 'project-a/cut-dest/cut-source.bin'
  $cutBefore = (Get-FileHash -LiteralPath $cutSource -Algorithm SHA256).Hash
  if (Test-Path -LiteralPath $cutTarget) { throw 'Cut target exists before test' }
  $copySource = Join-Path $fixture 'project-a/copy-source.bin'
  $copyTarget = Join-Path $fixture 'project-a/copy-dest/copy-source.bin'
  $copySibling = Join-Path $fixture 'project-a/copy-sibling.bin'
  $copyBefore = (Get-FileHash -LiteralPath $copySource -Algorithm SHA256).Hash
  if ((Test-Path -LiteralPath $copyTarget) -or (Test-Path -LiteralPath $copySibling)) { throw 'Copy target exists before test' }
  $trashSource = Join-Path $fixture 'project-a/trash-feedback.bin'
  $trashBefore = (Get-FileHash -LiteralPath $trashSource -Algorithm SHA256).Hash
  node tests/browser/166-ui-f06-03b-layout-managed.test.mjs 2>&1 | Tee-Object -FilePath (Join-Path $ev 'browser166-native.log')
  $rc = $LASTEXITCODE
  $after = (Get-FileHash -LiteralPath $doc -Algorithm SHA256).Hash
  @{ before=$before; after=$after; unchanged=($before -eq $after) } | ConvertTo-Json | Set-Content -Encoding utf8 (Join-Path $ev 'managed-fixture-hash.json')
  "browser166-native=$rc" | Tee-Object -FilePath (Join-Path $root 'ci-exits.log') -Append
  $fallbackAfter = (Get-FileHash -LiteralPath $fallback -Algorithm SHA256).Hash
  @{ before=$fallbackBefore; after=$fallbackAfter; unchanged=($fallbackBefore -eq $fallbackAfter) } | ConvertTo-Json | Set-Content -Encoding utf8 (Join-Path $ev 'fallback-fixture-hash.json')
  if ($before -ne $after -or $fallbackBefore -ne $fallbackAfter) { throw 'Managed fixture file changed' }
  $imageEvidence = foreach ($name in $imageHashes.Keys) { $actualHash = (Get-FileHash -LiteralPath (Join-Path $fixture "project-a/$name") -Algorithm SHA256).Hash; @{name=$name;before=$imageHashes[$name];after=$actualHash;unchanged=($actualHash -eq $imageHashes[$name])} }
  $imageEvidence | ConvertTo-Json -Depth 4 | Set-Content -Encoding utf8 (Join-Path $ev 'image-fixture-hashes.json')
  if (@($imageEvidence | Where-Object { -not $_.unchanged }).Count -ne 0) { throw 'Image fixture changed' }
  $moveSourceExists = Test-Path -LiteralPath $moveSource
  $moveTargetExists = Test-Path -LiteralPath $moveTarget
  $moveAfter = if ($moveTargetExists) { (Get-FileHash -LiteralPath $moveTarget -Algorithm SHA256).Hash } else { $null }
  @{ before=$moveBefore; after=$moveAfter; sourceExists=$moveSourceExists; targetExists=$moveTargetExists; unchanged=($moveBefore -eq $moveAfter) } | ConvertTo-Json | Set-Content -Encoding utf8 (Join-Path $ev 'move-fixture-hash.json')
  if ($rc -ne 0) { throw "Browser 166 failed: $rc" }
  if ($moveSourceExists -or -not $moveTargetExists -or $moveAfter -ne $moveBefore) { throw 'Move fixture did not preserve exact bytes' }
  $cutSourceExists = Test-Path -LiteralPath $cutSource
  $cutTargetExists = Test-Path -LiteralPath $cutTarget
  $cutAfter = if ($cutTargetExists) { (Get-FileHash -LiteralPath $cutTarget -Algorithm SHA256).Hash } else { $null }
  @{ before=$cutBefore; after=$cutAfter; sourceExists=$cutSourceExists; targetExists=$cutTargetExists; unchanged=($cutBefore -eq $cutAfter) } | ConvertTo-Json | Set-Content -Encoding utf8 (Join-Path $ev 'cut-fixture-hash.json')
  if ($cutSourceExists -or -not $cutTargetExists -or $cutAfter -ne $cutBefore) { throw 'Cut fixture did not preserve exact bytes' }
  $copyEvidence = foreach ($p in @($copySource, $copyTarget, $copySibling)) {
    $exists = Test-Path -LiteralPath $p
    $hash = if ($exists) { (Get-FileHash -LiteralPath $p -Algorithm SHA256).Hash } else { $null }
    @{ path=$p; exists=$exists; before=$copyBefore; after=$hash; unchanged=($hash -eq $copyBefore) }
  }
  $copyEvidence | ConvertTo-Json -Depth 4 | Set-Content -Encoding utf8 (Join-Path $ev 'copy-fixture-hashes.json')
  if (@($copyEvidence | Where-Object { -not $_.exists -or -not $_.unchanged }).Count -ne 0) { throw 'Copy source or target bytes changed' }
  if (@(Get-ChildItem -LiteralPath (Join-Path $fixture 'project-a') -Recurse -Force -Filter '.ws-copy-*').Count -ne 0) { throw 'Unexpected copy staging artifact' }
  $trashExists = Test-Path -LiteralPath $trashSource
  $trashAfter = if ($trashExists) { (Get-FileHash -LiteralPath $trashSource -Algorithm SHA256).Hash } else { $null }
  @{before=$trashBefore;after=$trashAfter;exists=$trashExists;unchanged=($trashBefore -eq $trashAfter)} | ConvertTo-Json | Set-Content -Encoding utf8 (Join-Path $ev 'trash-restored-hash.json')
  if (-not $trashExists -or $trashBefore -ne $trashAfter) { throw 'Trash restore did not preserve exact original bytes' }
  # Actual Chrome process restart, same isolated profile and Shell origin.
  $previousPid = $chrome.Id
  foreach ($phase in @('true:false','false:true','true:keep')) {
    $env:WS_IMAGE_RESTART_PHASE = $phase
    $label = $phase.Replace(':','-')
    node tests/browser/179-image-preference-restart.test.mjs 2>&1 | Tee-Object -FilePath (Join-Path $ev "image-restart-$label.log")
    if ($LASTEXITCODE -ne 0) { throw "Image restart phase failed: $phase" }
    if ($phase -eq 'true:keep') { break }
    if (-not $chrome.WaitForExit(15000)) { throw 'Chrome did not close gracefully' }
    if (Get-NetTCPConnection -LocalPort 9225 -State Listen -ErrorAction SilentlyContinue) { throw 'Old CDP listener still present' }
    $chrome = Start-Process -FilePath $chromePath -ArgumentList @('--headless=new','--no-first-run','--no-default-browser-check','--disable-background-networking','--remote-debugging-address=127.0.0.1','--remote-debugging-port=9225',('--user-data-dir="' + $profile + '"'),'--window-size=1280,900',$env:WS_A11Y_APP_URL) -RedirectStandardOutput (Join-Path $ev "chrome-restart-$label.stdout.log") -RedirectStandardError (Join-Path $ev "chrome-restart-$label.stderr.log") -PassThru
    if ($chrome.Id -eq $previousPid) { throw 'Chrome PID did not change' }
    @{ phase=$phase;previousPid=$previousPid;newPid=$chrome.Id;sameOrigin=$env:WS_A11Y_APP_URL;profileReused=$true } | ConvertTo-Json | Set-Content -Encoding utf8 (Join-Path $ev "image-restart-$label-pid.json")
    $previousPid=$chrome.Id
    Wait-Ready { @((Invoke-RestMethod -Uri 'http://127.0.0.1:9225/json/list' -TimeoutSec 2) | Where-Object { $_.type -eq 'page' -and $_.url -eq $env:WS_A11Y_APP_URL }).Count -eq 1 } $chrome 'Restarted Chrome CDP'
  }
} finally {
  try { Stop-Owned $chrome } finally { try { Stop-Owned $vite } finally { Stop-Owned $dockHost } }
}
