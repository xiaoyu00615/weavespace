# Focused DOC-TOOLS-02C native input gate. Disposable Windows CI only.
$ErrorActionPreference = 'Stop'
$root = (Get-Location).Path
if ((git rev-parse HEAD) -ne $env:GITHUB_SHA) { throw 'Fixed SHA mismatch' }
$ev = Join-Path $env:RUNNER_TEMP "doc02c-$env:GITHUB_RUN_ID-$env:GITHUB_RUN_ATTEMPT"
if (Test-Path -LiteralPath $ev) { throw 'Evidence directory already exists' }
New-Item -ItemType Directory -Path $ev | Out-Null
$info = node --input-type=module -e "import {realpathSync,mkdtempSync,statSync} from 'node:fs';import {tmpdir} from 'node:os';import {join} from 'node:path';const p=mkdtempSync(join(realpathSync.native(tmpdir()),'ws-doc02c-')),s=statSync(p,{bigint:true});console.log(JSON.stringify({p,token:[s.dev,s.ino,s.birthtimeNs].join(':')}))"
if ($LASTEXITCODE -ne 0) { throw 'Owned temp creation failed' }
$owned = $info | ConvertFrom-Json
$env:WS_DOC02C_TEMP = $owned.p
$env:WS_DOC02C_TOKEN = $owned.token
$env:WS_A11Y_APP_URL = 'http://127.0.0.1:5178/'
$env:WS_A11Y_CDP_PORT = '9225'
$env:WS_A11Y_EVIDENCE = $ev
$env:WS_API_TARGET = 'http://127.0.0.1:5177'
$chromePath = @(
 (Join-Path $env:ProgramFiles 'Google\Chrome\Application\chrome.exe'),
 (Join-Path ([Environment]::GetEnvironmentVariable('ProgramFiles(x86)')) 'Google\Chrome\Application\chrome.exe')
) | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
$nodePath = (Get-Command node -ErrorAction Stop).Source
$fixture = Join-Path $owned.p 'fixture'
$profile = Join-Path $owned.p 'chrome'
$hostProc = $null; $vite = $null; $chrome = $null
function Wait-Ready([scriptblock]$check, [System.Diagnostics.Process]$process, [string]$label) {
 for ($i=0; $i -lt 60; $i++) {
  if ($process.HasExited) { throw "$label exited: $($process.ExitCode)" }
  try { if (& $check) { return } } catch { }
  Start-Sleep -Seconds 1
 }
 throw "$label startup timed out"
}
function Stop-Owned([System.Diagnostics.Process]$process) {
 if ($null -ne $process -and -not $process.HasExited) {
  & taskkill.exe /PID $process.Id /T /F 2>&1 | Out-Host
  if (-not $process.WaitForExit(15000)) { throw 'Owned process did not exit' }
 }
}
try {
 if (-not $chromePath) { throw 'Chrome missing' }
 foreach ($port in @(5177,5178,9225)) {
  if (Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue) { throw "Unexpected listener on $port" }
 }
 $hostProc = Start-Process -FilePath $nodePath -ArgumentList @('tools/browser/side-dock-managed-host.mjs','--port','5177','--base',('"' + $fixture + '"')) -WorkingDirectory $root -RedirectStandardOutput (Join-Path $ev 'host.stdout.log') -RedirectStandardError (Join-Path $ev 'host.stderr.log') -PassThru
 Wait-Ready { $s=Invoke-RestMethod -Uri 'http://127.0.0.1:5177/api/workspace/state' -TimeoutSec 2; $s.status -eq 'APPLIED' -and $s.projects.Count -eq 2 } $hostProc 'Managed Host'
 $doc = Join-Path $fixture 'project-a/README.md'
 $utf8 = [System.Text.UTF8Encoding]::new($false)
 $emoji = [char]::ConvertFromUtf32(0x1F600)
 [System.IO.File]::WriteAllText($doc,("first"+[char]13+[char]10+"second"+[char]13+"third"+[char]10+"last "+$emoji),$utf8)
 $before = (Get-FileHash -LiteralPath $doc -Algorithm SHA256).Hash
 $notes = Join-Path $fixture 'project-a/notes.md'
 $notesBefore = (Get-FileHash -LiteralPath $notes -Algorithm SHA256).Hash
 $plain = Join-Path $fixture 'project-a/plain.txt'
 $plainBefore = (Get-FileHash -LiteralPath $plain -Algorithm SHA256).Hash
 $json = Join-Path $fixture 'project-a/lossless.json'
 $jsonBefore = (Get-FileHash -LiteralPath $json -Algorithm SHA256).Hash
 # Native-only fourth valid path; no global fixture changes.
 [System.IO.File]::Copy((Join-Path $fixture 'project-a/fixture.png'),(Join-Path $fixture 'project-a/fixture-copy.png'))
 node tests/browser/img06-fixtures.mjs (Join-Path $fixture 'project-a')
 if ($LASTEXITCODE -ne 0) { throw 'IMG06 fixture generation failed' }
 $imageNames = @('fixture.png','fixture.jpg','fixture.webp','invalid.png','fixture-copy.png','compare-wide.png','compare-large.png')
 # Explicit local comparison fixtures live outside both project roots.
 $quickDir = Join-Path $owned.p 'quick-only'
 New-Item -ItemType Directory -Path $quickDir | Out-Null
 $quickCopies = @{ 'quick-outside-a.png'='fixture.png'; 'quick-outside-b.jpg'='fixture.jpg'; 'quick-outside-c.webp'='fixture.webp'; 'quick-outside-d.png'='compare-wide.png'; 'quick-outside-invalid.png'='invalid.png' }
 $quickBefore = @{}
 foreach ($name in $quickCopies.Keys) {
  [System.IO.File]::Copy((Join-Path $fixture ('project-a/'+$quickCopies[$name])),(Join-Path $quickDir $name))
  $quickBefore[$name] = (Get-FileHash -LiteralPath (Join-Path $quickDir $name) -Algorithm SHA256).Hash
 }
 $imageBefore = @{}
 foreach ($name in $imageNames) { $imageBefore[$name] = (Get-FileHash -LiteralPath (Join-Path $fixture ('project-a/'+$name)) -Algorithm SHA256).Hash }
 $vite = Start-Process -FilePath $nodePath -ArgumentList @('node_modules/vite/bin/vite.js','--host','127.0.0.1','--port','5178','--strictPort') -WorkingDirectory (Join-Path $root 'apps/shell') -RedirectStandardOutput (Join-Path $ev 'shell.stdout.log') -RedirectStandardError (Join-Path $ev 'shell.stderr.log') -PassThru
 Wait-Ready { (Invoke-WebRequest -Uri $env:WS_A11Y_APP_URL -TimeoutSec 2).StatusCode -eq 200 } $vite 'Shell'
 $chrome = Start-Process -FilePath $chromePath -ArgumentList @('--headless=new','--no-first-run','--no-default-browser-check','--disable-background-networking','--remote-debugging-address=127.0.0.1','--remote-debugging-port=9225',('--user-data-dir="' + $profile + '"'),'--window-size=1280,900',$env:WS_A11Y_APP_URL) -RedirectStandardOutput (Join-Path $ev 'chrome.stdout.log') -RedirectStandardError (Join-Path $ev 'chrome.stderr.log') -PassThru
 Wait-Ready { @((Invoke-RestMethod -Uri 'http://127.0.0.1:9225/json/list' -TimeoutSec 2) | Where-Object { $_.type -eq 'page' -and $_.url -eq $env:WS_A11Y_APP_URL }).Count -eq 1 } $chrome 'Chrome CDP'
 node tests/browser/222-document-editor-native.test.mjs 2>&1 | Tee-Object -FilePath (Join-Path $ev 'native.log')
 $rc = $LASTEXITCODE
 $after = (Get-FileHash -LiteralPath $doc -Algorithm SHA256).Hash
 $notesAfter = (Get-FileHash -LiteralPath $notes -Algorithm SHA256).Hash
 $plainAfter = (Get-FileHash -LiteralPath $plain -Algorithm SHA256).Hash
 $jsonAfter = (Get-FileHash -LiteralPath $json -Algorithm SHA256).Hash
 @{before=$before;after=$after;unchanged=($before -eq $after);notesBefore=$notesBefore;notesAfter=$notesAfter;notesUnchanged=($notesBefore -eq $notesAfter);plainBefore=$plainBefore;plainAfter=$plainAfter;plainUnchanged=($plainBefore -eq $plainAfter);jsonBefore=$jsonBefore;jsonAfter=$jsonAfter;jsonUnchanged=($jsonBefore -eq $jsonAfter);exit=$rc;sha=$env:GITHUB_SHA} | ConvertTo-Json | Set-Content -Encoding utf8 (Join-Path $ev 'fixture-integrity.json')
 if ($before -ne $after -or $notesBefore -ne $notesAfter -or $plainBefore -ne $plainAfter -or $jsonBefore -ne $jsonAfter) { throw 'Unexpected implicit disk write' }
 $imageEvidence = @()
 foreach ($name in $imageNames) {
  $hash = (Get-FileHash -LiteralPath (Join-Path $fixture ('project-a/'+$name)) -Algorithm SHA256).Hash
  $imageEvidence += @{name=$name;before=$imageBefore[$name];after=$hash;unchanged=($hash -eq $imageBefore[$name])}
 }
 $imageEvidence | ConvertTo-Json | Set-Content -Encoding utf8 (Join-Path $ev 'resource-fixture-integrity.json')
 if (@($imageEvidence | Where-Object { -not $_.unchanged }).Count -ne 0) { throw 'Unexpected resource fixture write' }
 Write-Host 'IMG03C image fixture SHA256 integrity PASS'
 $quickEvidence = @()
 foreach ($name in $quickCopies.Keys) {
  $hash = (Get-FileHash -LiteralPath (Join-Path $quickDir $name) -Algorithm SHA256).Hash
  $quickEvidence += @{name=$name;before=$quickBefore[$name];after=$hash;unchanged=($hash -eq $quickBefore[$name])}
 }
 $quickEvidence | ConvertTo-Json | Set-Content -Encoding utf8 (Join-Path $ev 'quick-fixture-integrity.json')
 if (@($quickEvidence | Where-Object { -not $_.unchanged }).Count -ne 0) { throw 'Unexpected local fixture write' }
 Write-Host 'IMG07AB local fixture SHA256 integrity PASS'
 if ($rc -ne 0) { throw "DOC02C native gate failed: $rc" }
} finally {
 try { Stop-Owned $chrome } finally { try { Stop-Owned $vite } finally { Stop-Owned $hostProc } }
 node --input-type=module -e "import {lstatSync,realpathSync,rmSync} from 'node:fs';const p=process.env.WS_DOC02C_TEMP,s=lstatSync(p,{bigint:true});if(!s.isDirectory()||s.isSymbolicLink()||realpathSync.native(p).toLowerCase()!==p.toLowerCase()||[s.dev,s.ino,s.birthtimeNs].join(':')!==process.env.WS_DOC02C_TOKEN)throw Error('Owned TEMP identity changed');rmSync(p,{recursive:true});"
 if ($LASTEXITCODE -ne 0) { throw 'Owned TEMP cleanup failed' }
}
