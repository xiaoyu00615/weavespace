param(
  [Parameter(Mandatory = $true)]
  [ValidatePattern('^[0-9a-fA-F]{40}$')]
  [string]$ExpectedSha
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$gitExe = (Get-Command git.exe -ErrorAction Stop).Source
$nodeExe = (Get-Command node.exe -ErrorAction Stop).Source
$npmExe = (Get-Command npm.cmd -ErrorAction Stop).Source
$repoRoot = (& $gitExe rev-parse --show-toplevel).Trim()
if ($LASTEXITCODE -ne 0 -or -not $repoRoot) { throw 'Not inside a Git repository' }
Set-Location $repoRoot

$actualSha = (& $gitExe rev-parse HEAD).Trim()
if ($LASTEXITCODE -ne 0 -or $actualSha -ne $ExpectedSha.ToLowerInvariant()) {
  throw "HEAD mismatch: expected $ExpectedSha, actual $actualSha"
}
$branch = (& $gitExe branch --show-current).Trim()
$initialStatus = @(& $gitExe status --porcelain --untracked-files=all)
if ($LASTEXITCODE -ne 0) { throw 'Unable to inspect initial Git status' }
if ($initialStatus.Count -gt 0) { throw "Working tree is not clean; stop without changing it: $($initialStatus -join '; ')" }

$workbuddyState = 'absent'
$workbuddyIgnoreRule = $null
if (Test-Path '.workbuddy') {
  $ignoreOutput = & $gitExe check-ignore -v .workbuddy 2>&1
  $ignoreExit = $LASTEXITCODE
  if ($ignoreExit -ne 0) { throw '.workbuddy exists but is not ignored; stop and report, do not inspect or modify it' }
  $workbuddyState = 'present-ignored-local-noncanonical'
  $workbuddyIgnoreRule = ($ignoreOutput | Out-String).Trim()
}

$nodeVersion = (& $nodeExe --version).Trim()
$npmVersion = (& $npmExe --version).Trim()
$runtimeParity = ($nodeVersion -eq 'v22.23.5' -and $npmVersion -eq '10.9.9')
$evidenceRoot = Join-Path ([System.IO.Path]::GetTempPath()) ('ws-fix02b-f-workbuddy-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $evidenceRoot | Out-Null
$script:steps = [System.Collections.Generic.List[object]]::new()

function Invoke-LoggedStep {
  param(
    [Parameter(Mandatory = $true)][string]$Name,
    [Parameter(Mandatory = $true)][string]$Executable,
    [Parameter(Mandatory = $true)][string[]]$ArgList
  )
  $logPath = Join-Path $evidenceRoot ($Name + '.log')
  ('COMMAND: ' + $Executable + ' ' + ($ArgList -join ' ')) | Set-Content -Path $logPath -Encoding UTF8
  & $Executable @ArgList 2>&1 | Tee-Object -FilePath $logPath -Append | Out-Host
  $code = $LASTEXITCODE
  $script:steps.Add([pscustomobject]@{ name = $Name; exitCode = $code; log = $logPath })
  Write-Host ("STEP {0} EXIT {1}" -f $Name, $code)
  return $code
}

$os = Get-CimInstance Win32_OperatingSystem | Select-Object Caption, Version, BuildNumber
$volumes = @(Get-CimInstance Win32_LogicalDisk | Select-Object DeviceID, FileSystem, DriveType)
$environment = [ordered]@{
  expectedSha = $ExpectedSha.ToLowerInvariant()
  actualSha = $actualSha
  branch = $branch
  repoRoot = $repoRoot
  node = $nodeVersion
  npm = $npmVersion
  runtimeMatchesHostedWindowsCI = $runtimeParity
  os = $os
  volumes = $volumes
  workbuddyDirectory = $workbuddyState
  workbuddyIgnoreRule = $workbuddyIgnoreRule
  evidenceRoot = $evidenceRoot
  startedAt = [DateTimeOffset]::Now.ToString('o')
}
$environment | ConvertTo-Json -Depth 8 | Set-Content -Path (Join-Path $evidenceRoot 'environment.json') -Encoding UTF8

$identityScript = "import {statSync,realpathSync} from 'node:fs';import {tmpdir} from 'node:os';for(const [label,p] of [['checkout',process.cwd()],['temp',tmpdir()]]){const s=statSync(p,{bigint:true});console.log(JSON.stringify({label,path:p,realpath:realpathSync.native(p),dev:s.dev.toString(),ino:s.ino.toString(),birthtimeNs:s.birthtimeNs.toString()}))}"
$null = Invoke-LoggedStep -Name 'filesystem-bigint-identities' -Executable $nodeExe -ArgList @('--input-type=module', '-e', $identityScript)
$null = Invoke-LoggedStep -Name 'ntfs-junction-probe' -Executable $nodeExe -ArgList @('tools/dev/ci-environment-probe.mjs')

$null = Invoke-LoggedStep -Name 'npm-root-ci' -Executable $npmExe -ArgList @('ci')
$null = Invoke-LoggedStep -Name 'npm-shell-ci' -Executable $npmExe -ArgList @('ci', '--prefix', 'apps/shell')
$null = Invoke-LoggedStep -Name 'typecheck-core' -Executable $npmExe -ArgList @('run', 'typecheck')
$null = Invoke-LoggedStep -Name 'typecheck-apps' -Executable $npmExe -ArgList @('run', 'typecheck:apps')
$null = Invoke-LoggedStep -Name 'build-shell' -Executable $npmExe -ArgList @('run', 'build:shell')
$null = Invoke-LoggedStep -Name 'check-package' -Executable $npmExe -ArgList @('run', 'check:package')

$focusedFiles = @(
  'tests/suites/86-s11ux02c03p1r1-visibility-fixes.test.ts',
  'tests/suites/87-s11ux02c03p2-trash-host.test.ts',
  'tests/suites/88-s11ux02c03p2-trash-guards.test.ts',
  'tests/suites/89-s11ux02c03p2-trash-crash.test.ts',
  'tests/suites/90-s11ux02c03p2r1-trash-provider-safety.test.ts',
  'tests/suites/91-s11ux02c03p2r1-trash-concurrency.test.ts',
  'tests/suites/92-s11ux02c03p2r1-trash-reconcile.test.ts',
  'tests/suites/93-s11ux02c03p2r2-trash-provider-hardening.test.ts',
  'tests/suites/103-s11ux02c04r1-metadata-identity-host.test.ts',
  'tests/suites/140-fs-identity-provider-reader.test.ts',
  'tests/suites/141-fs-identity-d2-and-provider-reads.test.ts',
  'tests/suites/143-fs-identity-cutover-red.test.ts',
  'tests/suites/144-fs-identity-storage-compat.test.ts',
  'tests/suites/145-fs-identity-host-compat.test.ts',
  'tests/suites/146-fs-identity-host-migration.test.ts',
  'tests/suites/147-fs-identity-store-compat.test.ts'
)
$focusedArgs = @('--test', '--test-concurrency=1', '--test-timeout=60000') + $focusedFiles
$focusedRc = Invoke-LoggedStep -Name 'focused-cross-layer-tests' -Executable $nodeExe -ArgList $focusedArgs
$focusedLog = Join-Path $evidenceRoot 'focused-cross-layer-tests.log'
$null = Invoke-LoggedStep -Name 'focused-cross-layer-verifier' -Executable $nodeExe -ArgList @('tools/dev/verify-fix02b-f-focused.mjs', $focusedLog, "$focusedRc")

$p0Rc = Invoke-LoggedStep -Name 'full-p0' -Executable $npmExe -ArgList @('run', 'test:p0')
$p0Log = Join-Path $evidenceRoot 'full-p0.log'
$null = Invoke-LoggedStep -Name 'full-p0-verifier' -Executable $nodeExe -ArgList @('tools/dev/verify-fix02b-f-p0.mjs', $p0Log, "$p0Rc")

$null = Invoke-LoggedStep -Name 'git-diff-tracked' -Executable $gitExe -ArgList @('diff', '--exit-code', 'HEAD', '--')
$null = Invoke-LoggedStep -Name 'git-diff-staged' -Executable $gitExe -ArgList @('diff', '--cached', '--exit-code', '--')
$finalStatusLines = @(& $gitExe status --porcelain --untracked-files=all 2>&1)
$finalStatusRc = $LASTEXITCODE
$finalStatusText = ($finalStatusLines -join "`n").Trim()
$finalStatusText | Set-Content -Path (Join-Path $evidenceRoot 'git-status-final.txt') -Encoding UTF8
$statusExit = 0
if ($finalStatusRc -ne 0 -or $finalStatusText -ne '') { $statusExit = 1 }
$script:steps.Add([pscustomobject]@{ name = 'git-status-final'; exitCode = $statusExit; log = (Join-Path $evidenceRoot 'git-status-final.txt') })

$failedCount = @($script:steps | Where-Object { $_.exitCode -ne 0 }).Count
$manifest = [ordered]@{
  expectedSha = $ExpectedSha.ToLowerInvariant()
  actualSha = $actualSha
  branch = $branch
  node = $nodeVersion
  npm = $npmVersion
  runtimeMatchesHostedWindowsCI = $runtimeParity
  workbuddyDirectory = $workbuddyState
  steps = @($script:steps)
  failedSteps = $failedCount
  finishedAt = [DateTimeOffset]::Now.ToString('o')
}
$manifest | ConvertTo-Json -Depth 8 | Set-Content -Path (Join-Path $evidenceRoot 'manifest.json') -Encoding UTF8
$zipPath = $evidenceRoot + '.zip'
Compress-Archive -Path (Join-Path $evidenceRoot '*') -DestinationPath $zipPath -Force
Write-Host ("WORKBUDDY_EVIDENCE_DIR={0}" -f $evidenceRoot)
Write-Host ("WORKBUDDY_EVIDENCE_ZIP={0}" -f $zipPath)
Write-Host ("WORKBUDDY_FAILED_STEPS={0}" -f $failedCount)
if ($failedCount -gt 0) { exit 1 }
exit 0
