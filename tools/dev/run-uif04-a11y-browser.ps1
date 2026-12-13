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
  if ($env:WS_DOCK158 -eq '1') {
    # Only the disposable CI runner's canonical owned TEMP is used. No picker, grants or Store.
    if (Get-NetTCPConnection -LocalPort 5177 -State Listen -ErrorAction SilentlyContinue) { throw 'Unexpected listener on 5177' }
    $fixture = Join-Path $env:WS_CI_OWNED_TEMP 'dock158-fixture'
    if (Test-Path -LiteralPath $fixture) { throw 'Dock fixture already exists' }
    New-Item -ItemType Directory -Path $fixture | Out-Null
    $doc = Join-Path $fixture 'dock-fixture.md'
    Set-Content -LiteralPath $doc -Value '# Dock owned fixture' -Encoding utf8NoBOM
    Set-Content -LiteralPath (Join-Path $fixture 'dock-second.md') -Value '# Second owned fixture' -Encoding utf8NoBOM
    Set-Content -LiteralPath (Join-Path $fixture 'dock-third.md') -Value '# Third owned fixture' -Encoding utf8NoBOM
    # Existing fixture identity/count stays unchanged. Exercise a paragraph and a deliberately wide fenced block.
    $previewFixture = @(
      '# Fourth owned fixture'
      ''
      ('Markdown preview content follows the pane width. 中文预览内容随窗格宽度调整。 ' * 12)
      ''
      '```text'
      ('preview-code-content-' * 140)
      '```'
    )
    Set-Content -LiteralPath (Join-Path $fixture 'dock-fourth-a-long-filename-for-horizontal-overflow.md') -Value $previewFixture -Encoding utf8NoBOM
    foreach ($folder in @('left','right')) {
      $folderPath = Join-Path $fixture $folder
      New-Item -ItemType Directory -Path $folderPath | Out-Null
      Set-Content -LiteralPath (Join-Path $folderPath 'same.md') -Value "# Same document from $folder" -Encoding utf8NoBOM
    }
    $fixtureBefore = @(Get-ChildItem -LiteralPath $fixture -File -Recurse | Sort-Object FullName | ForEach-Object {
      [ordered]@{ path=$_.FullName.Substring($fixture.Length + 1).Replace([char]92,'/'); sha256=(Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash }
    })
    $fixtureBeforeJson = ConvertTo-Json -InputObject $fixtureBefore -Depth 4 -Compress
    $fixtureBeforeJson | Set-Content -Encoding utf8 (Join-Path $ev 'fixture-before.json')
    $before = (Get-FileHash -LiteralPath $doc -Algorithm SHA256).Hash
    $dockHost = Start-Process -FilePath $nodePath -ArgumentList @('apps/server/src/main.ts',('"' + $fixture + '"'),'5177') -WorkingDirectory $root -RedirectStandardOutput (Join-Path $ev 'dock-host.stdout.log') -RedirectStandardError (Join-Path $ev 'dock-host.stderr.log') -PassThru
    Wait-Ready { (Invoke-WebRequest -Uri 'http://127.0.0.1:5177/api/health' -TimeoutSec 2).StatusCode -eq 200 } $dockHost 'Dock isolated legacy Host'
    @{ scope='legacy Host / owned NTFS fixture / no picker'; root=$fixture; pid=$dockHost.Id; port=5177; sha=$actual } | ConvertTo-Json | Set-Content -Encoding utf8 (Join-Path $ev 'dock-host-context.json')
    $env:WS_DOCK158_LIVE = '1'
    node tests/browser/158-ui-f04-02-dock.test.mjs 2>&1 | Tee-Object -FilePath (Join-Path $ev 'browser158-native.log')
    $rc = $LASTEXITCODE
    $after = (Get-FileHash -LiteralPath $doc -Algorithm SHA256).Hash
    @{ before=$before; after=$after; unchanged=($before -eq $after) } | ConvertTo-Json | Set-Content -Encoding utf8 (Join-Path $ev 'dock-fixture-hash.json')
    "browser158-native=$rc" | Tee-Object -FilePath (Join-Path $root 'ci-exits.log') -Append
    if ($before -ne $after) { throw 'Dock dirty test wrote fixture bytes' }
    if ($rc -ne 0) { throw "Browser 158 failed: $rc" }
    if ($env:WS_THEME159 -eq '1') {
      node tests/browser/159-ui-f04-03-theme.test.mjs 2>&1 | Tee-Object -FilePath (Join-Path $ev 'browser159-native.log')
      $rc = $LASTEXITCODE
      "browser159-native=$rc" | Tee-Object -FilePath (Join-Path $root 'ci-exits.log') -Append
      $themeAfter = (Get-FileHash -LiteralPath $doc -Algorithm SHA256).Hash
      @{ before=$before; after=$themeAfter; unchanged=($before -eq $themeAfter) } | ConvertTo-Json | Set-Content -Encoding utf8 (Join-Path $ev 'theme-fixture-hash.json')
      if ($before -ne $themeAfter) { throw 'Theme dirty test wrote fixture bytes' }
      if ($rc -ne 0) { throw "Browser 159 failed: $rc" }
      $themeReport = Get-Content -Raw (Join-Path $ev 'browser159-theme.json') | ConvertFrom-Json
      if ($themeReport.head -ne $actual -or $themeReport.exit -ne 0 -or $themeReport.cases.Count -ne 5 -or @($themeReport.cases | Where-Object { $_.ok -ne $true }).Count -ne 0) { throw 'Incomplete Browser 159 evidence' }
    }
    if ($env:WS_LINES160 -eq '1') {
      node tests/browser/160-ui-f04-04-line-numbers.test.mjs 2>&1 | Tee-Object -FilePath (Join-Path $ev 'browser160-native.log')
      $rc = $LASTEXITCODE
      "browser160-native=$rc" | Tee-Object -FilePath (Join-Path $root 'ci-exits.log') -Append
      $lineAfter = (Get-FileHash -LiteralPath $doc -Algorithm SHA256).Hash
      @{ before=$before; after=$lineAfter; unchanged=($before -eq $lineAfter) } | ConvertTo-Json | Set-Content -Encoding utf8 (Join-Path $ev 'lines-fixture-hash.json')
      if ($before -ne $lineAfter) { throw 'Line-number test wrote fixture bytes' }
      if ($rc -ne 0) { throw "Browser 160 failed: $rc" }
      $lineReport = Get-Content -Raw (Join-Path $ev 'browser160-lines.json') | ConvertFrom-Json
      # Require the exact expanded case set, including the width-rejection and idle Markdown regressions.
      $expectedLineCases = @(
        'L01-native-input-and-initial-gutter',
        'L02-wrap-blank-trailing-and-exact-input',
        'L03-scroll-and-caret',
        'L04-resize-and-dirty-preservation',
        'L05-no-save-and-live-edit-response',
        'L07-measurement-rejection-keeps-editor-width-stable',
        'L08-mixed-markdown-bottom-scroll-remains-stable',
        'L06-oversized-document-hides-gutter-but-remains-editable'
      )
      $actualLineCases = @($lineReport.cases | ForEach-Object { $_.id })
      $lineCaseDiff = @(Compare-Object -ReferenceObject ($expectedLineCases | Sort-Object) -DifferenceObject ($actualLineCases | Sort-Object) -CaseSensitive)
      if ($lineReport.head -ne $actual -or $lineReport.exit -ne 0 -or $lineReport.cases.Count -ne $expectedLineCases.Count -or $lineCaseDiff.Count -ne 0 -or @($lineReport.cases | Where-Object { $_.ok -ne $true }).Count -ne 0 -or $lineReport.browser -notmatch '^Chrome/') { throw 'Incomplete Browser 160 evidence' }
    }
    if ($env:WS_ADAPTIVE161 -eq '1') {
      # Browser160 intentionally leaves an unsaved in-memory edit. Restart the disposable Host so Browser161 starts from disk-backed fixture bytes.
      Stop-Owned $dockHost
      $dockHost = $null
      for ($i=0; $i -lt 40; $i++) {
        if (-not (Get-NetTCPConnection -LocalPort 5177 -State Listen -ErrorAction SilentlyContinue)) { break }
        Start-Sleep -Milliseconds 250
      }
      if (Get-NetTCPConnection -LocalPort 5177 -State Listen -ErrorAction SilentlyContinue) { throw 'Previous Host listener did not release port 5177' }
      $dockHost = Start-Process -FilePath $nodePath -ArgumentList @('apps/server/src/main.ts',('"' + $fixture + '"'),'5177') -WorkingDirectory $root -RedirectStandardOutput (Join-Path $ev 'dock-host161.stdout.log') -RedirectStandardError (Join-Path $ev 'dock-host161.stderr.log') -PassThru
      Wait-Ready { (Invoke-WebRequest -Uri 'http://127.0.0.1:5177/api/health' -TimeoutSec 2).StatusCode -eq 200 } $dockHost 'Fresh isolated legacy Host Browser161'
      @{ scope='fresh legacy Host / same owned NTFS fixture / cleared in-memory edits'; root=$fixture; pid=$dockHost.Id; port=5177; sha=$actual } | ConvertTo-Json | Set-Content -Encoding utf8 (Join-Path $ev 'dock-host161-context.json')
      # Browser160 also stresses the renderer; isolate Browser161 in a fresh Chrome process/profile.
      Stop-Owned $chrome
      $chrome = $null
      for ($i=0; $i -lt 40; $i++) {
        if (-not (Get-NetTCPConnection -LocalPort 9225 -State Listen -ErrorAction SilentlyContinue)) { break }
        Start-Sleep -Milliseconds 250
      }
      if (Get-NetTCPConnection -LocalPort 9225 -State Listen -ErrorAction SilentlyContinue) { throw 'Previous Chrome CDP listener did not release port 9225' }
      $profile161 = Join-Path $env:WS_CI_OWNED_TEMP 'a11y-chrome-profile-161'
      if (Test-Path -LiteralPath $profile161) { throw 'Browser161 profile already exists' }
      $chrome = Start-Process -FilePath $chromePath -ArgumentList @('--headless=new','--no-first-run','--no-default-browser-check','--disable-background-networking','--remote-debugging-address=127.0.0.1','--remote-debugging-port=9225',('--user-data-dir="' + $profile161 + '"'),'--window-size=1600,900',$env:WS_A11Y_APP_URL) -RedirectStandardOutput (Join-Path $ev 'chrome161.stdout.log') -RedirectStandardError (Join-Path $ev 'chrome161.stderr.log') -PassThru
      Wait-Ready { @((Invoke-RestMethod -Uri 'http://127.0.0.1:9225/json/list' -TimeoutSec 2) | Where-Object { $_.type -eq 'page' -and $_.url -eq $env:WS_A11Y_APP_URL }).Count -eq 1 } $chrome 'Fresh Chrome CDP Browser161'
      @{ sha=$actual; scope='real Shell / owned Host fixture / fresh Chrome process and profile'; chrome=$chromePath; profile=$profile161; chromePid=$chrome.Id } | ConvertTo-Json | Set-Content -Encoding utf8 (Join-Path $ev 'browser161-context.json')
      node tests/browser/161-ui-f04-05-adaptive-toolbar.test.mjs 2>&1 | Tee-Object -FilePath (Join-Path $ev 'browser161-native.log')
      $rc = $LASTEXITCODE
      "browser161-native=$rc" | Tee-Object -FilePath (Join-Path $root 'ci-exits.log') -Append
      $fixtureAfter = @(Get-ChildItem -LiteralPath $fixture -File -Recurse | Sort-Object FullName | ForEach-Object {
        [ordered]@{ path=$_.FullName.Substring($fixture.Length + 1).Replace([char]92,'/'); sha256=(Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash }
      })
      $fixtureAfterJson = ConvertTo-Json -InputObject $fixtureAfter -Depth 4 -Compress
      [ordered]@{ before=$fixtureBefore; after=$fixtureAfter; unchanged=($fixtureBeforeJson -ceq $fixtureAfterJson) } | ConvertTo-Json -Depth 6 | Set-Content -Encoding utf8 (Join-Path $ev 'fixture-hashes.json')
      if ($fixtureBeforeJson -cne $fixtureAfterJson) { throw 'Adaptive toolbar browser test changed or added fixture files' }
      if ($rc -ne 0) { throw "Browser 161 failed: $rc" }
      $adaptiveReport = Get-Content -Raw (Join-Path $ev 'browser161-toolbar.json') | ConvertFrom-Json
      $expectedAdaptiveCases = @(
        'H01-wide-toolbar-and-document-quick-select-share-one-row',
        'H02-multi-document-quick-select-scroll-and-same-name-origin',
        'H03-document-management-menu-escape-outside-and-close-semantics',
        'H04-narrow-container-query-second-row-no-page-overflow',
        'H05-quick-file-readonly-removes-save-and-doc-switch-exits-preview',
        'H06-no-save-or-edit-request-and-live-source-guards-still-present',
        'H07-markdown-preview-fills-resizable-split-pane'
      )
      $actualAdaptiveCases = @($adaptiveReport.cases | ForEach-Object { $_.id })
      $adaptiveCaseDiff = @(Compare-Object -ReferenceObject ($expectedAdaptiveCases | Sort-Object) -DifferenceObject ($actualAdaptiveCases | Sort-Object) -CaseSensitive)
      if ($adaptiveReport.head -ne $actual -or $adaptiveReport.exit -ne 0 -or $adaptiveReport.cases.Count -ne $expectedAdaptiveCases.Count -or $adaptiveCaseDiff.Count -ne 0 -or @($adaptiveReport.cases | Where-Object { $_.ok -ne $true }).Count -ne 0 -or $adaptiveReport.browser -notmatch '^Chrome/') { throw 'Incomplete Browser 161 evidence' }
    }
  }
} finally {
  try { Stop-Owned $chrome } finally { try { Stop-Owned $vite } finally { Stop-Owned $dockHost } }
}
