param(
  [Parameter(Mandatory = $true)]
  [ValidatePattern('^[0-9a-fA-F]{40}$')]
  [string]$ExpectedSha
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$script:steps = [System.Collections.Generic.List[object]]::new()
$script:failureMessage = $null
$script:phase = 'PREFLIGHT'
$script:ownedDirectories = @()
$script:evidenceRoot = $null
$script:zipPath = $null
$script:gitExe = $null
$script:nodeExe = $null
$script:npmExe = $null
$script:repoRoot = $null
$script:actualSha = $null
$script:branch = $null
$script:nodeVersion = $null
$script:npmVersion = $null
$script:tempSetup = $null
$script:startedAt = [DateTimeOffset]::Now.ToString('o')
$script:runId = [guid]::NewGuid().ToString('N')
$script:expectedSha = $ExpectedSha.ToLowerInvariant()

$loggingHelperPath = Join-Path $PSScriptRoot 'fix02b-f-local-logging.ps1'
if (-not (Test-Path -LiteralPath $loggingHelperPath -PathType Leaf)) {
  throw "Required UTF-8 logging helper missing: $loggingHelperPath"
}
. $loggingHelperPath

function Invoke-LoggedStep {
  param(
    [Parameter(Mandatory = $true)][string]$Name,
    [Parameter(Mandatory = $true)][string]$Executable,
    [Parameter(Mandatory = $true)][string[]]$ArgList,
    [switch]$AllowFailure
  )

  $logPath = Join-Path $script:evidenceRoot ($Name + '.log')
  $result = Invoke-Fix02bLoggedProcess -Name $Name -Executable $Executable -ArgList $ArgList -LogPath $logPath

  $code = $result.exitCode
  $script:steps.Add([pscustomobject]@{
    name = $Name
    exitCode = $code
    log = $result.log
  })
  Write-Host ("STEP {0} EXIT {1}" -f $Name, $code)

  if ($code -ne 0 -and -not $AllowFailure) {
    throw "Gate '$Name' failed with native exit code $code. Remaining gates were not executed."
  }
  return $code
}

function Add-AssertionStep {
  param(
    [Parameter(Mandatory = $true)][string]$Name,
    [Parameter(Mandatory = $true)][bool]$Passed,
    [Parameter(Mandatory = $true)][string]$Details
  )
  $logPath = Join-Path $script:evidenceRoot ($Name + '.json')
  $Details | Set-Content -LiteralPath $logPath -Encoding UTF8
  $code = if ($Passed) { 0 } else { 1 }
  $script:steps.Add([pscustomobject]@{
    name = $Name
    exitCode = $code
    log = $logPath
  })
  Write-Host ("STEP {0} EXIT {1}" -f $Name, $code)
  if (-not $Passed) {
    throw "Assertion '$Name' failed. Remaining gates were not executed."
  }
}

try {
  $script:gitExe = (Get-Command git.exe -ErrorAction Stop).Source
  $script:nodeExe = (Get-Command node.exe -ErrorAction Stop).Source
  $script:npmExe = (Get-Command npm.cmd -ErrorAction Stop).Source

  $repoRootOutput = & $script:gitExe rev-parse --show-toplevel 2>&1
  $repoRootExit = $LASTEXITCODE
  $script:repoRoot = ($repoRootOutput | Out-String).Trim()
  if ($repoRootExit -ne 0 -or [string]::IsNullOrWhiteSpace($script:repoRoot)) {
    throw 'Not inside a Git repository'
  }
  Set-Location -LiteralPath $script:repoRoot

  $shaOutput = & $script:gitExe rev-parse HEAD 2>&1
  $shaExit = $LASTEXITCODE
  $script:actualSha = ($shaOutput | Out-String).Trim().ToLowerInvariant()
  if ($shaExit -ne 0 -or $script:actualSha -ne $script:expectedSha) {
    throw "HEAD mismatch: expected $script:expectedSha, actual $script:actualSha"
  }

  # rev-parse --abbrev-ref HEAD returns the literal string HEAD in detached state.
  # This is the state required by the WorkBuddy task.
  $branchOutput = & $script:gitExe rev-parse --abbrev-ref HEAD 2>&1
  $branchExit = $LASTEXITCODE
  $script:branch = ($branchOutput | Out-String).Trim()
  if ($branchExit -ne 0 -or [string]::IsNullOrWhiteSpace($script:branch)) {
    throw 'Unable to determine current branch/detached state'
  }

  $initialStatus = @(& $script:gitExe status --porcelain --untracked-files=all 2>&1)
  $initialStatusExit = $LASTEXITCODE
  if ($initialStatusExit -ne 0) { throw 'Unable to inspect initial Git status' }
  if ($initialStatus.Count -gt 0) {
    throw "Working tree is not clean; stop without changing it: $($initialStatus -join '; ')"
  }

  $workbuddyState = 'absent'
  $workbuddyIgnoreRule = $null
  if (Test-Path -LiteralPath '.workbuddy') {
    $ignoreOutput = & $script:gitExe check-ignore -v .workbuddy 2>&1
    $ignoreExit = $LASTEXITCODE
    if ($ignoreExit -ne 0) {
      throw '.workbuddy exists but is not ignored; stop and report, do not inspect or modify it'
    }
    $workbuddyState = 'present-ignored-local-noncanonical'
    $workbuddyIgnoreRule = ($ignoreOutput | Out-String).Trim()
  }

  $script:nodeVersion = (& $script:nodeExe --version | Out-String).Trim()
  if ($LASTEXITCODE -ne 0) { throw 'Unable to read Node.js version' }
  $script:npmVersion = (& $script:npmExe --version | Out-String).Trim()
  if ($LASTEXITCODE -ne 0) { throw 'Unable to read npm version' }
  $runtimeParity = ($script:nodeVersion -eq 'v22.23.5' -and $script:npmVersion -eq '10.9.9')

  # Resolve the user's current TEMP to its canonical long path before creating
  # any evidence or test roots. This avoids 8.3 aliases being treated as
  # untrusted resolutions by the production path-safety contract.
  $canonicalParentScript = "import {realpathSync} from 'node:fs';import {tmpdir} from 'node:os';console.log(realpathSync.native(tmpdir()))"
  $canonicalParentOutput = & $script:nodeExe --input-type=module -e $canonicalParentScript 2>&1
  $canonicalParentExit = $LASTEXITCODE
  $canonicalParent = ($canonicalParentOutput | Out-String).Trim()
  if ($canonicalParentExit -ne 0 -or [string]::IsNullOrWhiteSpace($canonicalParent)) {
    throw 'Unable to resolve canonical TEMP parent with realpathSync.native'
  }

  $script:evidenceRoot = Join-Path $canonicalParent ('ws-fix02b-f-workbuddy-' + $script:runId)
  $script:zipPath = Join-Path $canonicalParent ('ws-fix02b-f-workbuddy-' + $script:runId + '.zip')
  New-Item -ItemType Directory -Path $script:evidenceRoot | Out-Null
  $env:WS_F2_EVIDENCE_ROOT = $script:evidenceRoot

  $tempSetupScript = @'
import { mkdtempSync, realpathSync, statSync, lstatSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const oldTemp = tmpdir();
const canonicalParent = realpathSync.native(oldTemp);
const parentStat = statSync(canonicalParent, { bigint: true });
const made = [];

function makeOwned(prefix) {
  const path = mkdtempSync(join(canonicalParent, prefix));
  const stat = lstatSync(path, { bigint: true });
  const row = {
    path,
    dev: stat.dev.toString(),
    ino: stat.ino.toString(),
    birthtimeNs: stat.birthtimeNs.toString(),
    token: [stat.dev, stat.ino, stat.birthtimeNs].join(':'),
  };
  made.push(row);
  const real = realpathSync.native(path);
  if (!stat.isDirectory() || stat.isSymbolicLink() ||
      stat.dev !== parentStat.dev ||
      real.toLowerCase() !== path.toLowerCase()) {
    throw new Error('Owned TEMP failed canonical/same-volume checks: ' + path);
  }
  return row;
}

try {
  const temp = makeOwned('ws-fix02b-f-temp-');
  const runnerTemp = makeOwned('ws-fix02b-f-runner-');
  console.log(JSON.stringify({
    oldTemp,
    canonicalParent,
    parentDev: parentStat.dev.toString(),
    temp,
    runnerTemp,
  }));
} catch (error) {
  for (const row of [...made].reverse()) {
    try {
      const stat = lstatSync(row.path, { bigint: true });
      const token = [stat.dev, stat.ino, stat.birthtimeNs].join(':');
      if (stat.isDirectory() && !stat.isSymbolicLink() && token === row.token &&
          realpathSync.native(row.path).toLowerCase() === row.path.toLowerCase()) {
        rmSync(row.path, { recursive: true });
      }
    } catch {
      // Preserve an unverified directory rather than deleting by path alone.
    }
  }
  throw error;
}
'@

  $null = Invoke-LoggedStep -Name 'canonical-temp-setup' -Executable $script:nodeExe -ArgList @('--input-type=module', '-e', $tempSetupScript)
  $setupLog = Join-Path $script:evidenceRoot 'canonical-temp-setup.log'
  $setupJsonLines = @(Get-Content -LiteralPath $setupLog | Where-Object { $_.TrimStart().StartsWith('{') })
  if ($setupJsonLines.Count -ne 1) {
    throw "Expected one canonical TEMP setup JSON record, found $($setupJsonLines.Count)"
  }
  $script:tempSetup = $setupJsonLines[0] | ConvertFrom-Json
  $script:ownedDirectories = @($script:tempSetup.temp, $script:tempSetup.runnerTemp)

  $env:TEMP = $script:tempSetup.temp.path
  $env:TMP = $script:tempSetup.temp.path
  $env:RUNNER_TEMP = $script:tempSetup.runnerTemp.path

  $verifyTempScript = @'
import { realpathSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';

const temp = tmpdir();
const tempReal = realpathSync.native(temp);
const runner = process.env.RUNNER_TEMP;
const runnerReal = realpathSync.native(runner);
const evidence = process.env.WS_F2_EVIDENCE_ROOT;
const evidenceReal = realpathSync.native(evidence);
const lower = (value) => value.toLowerCase();

if (!process.env.TEMP || !process.env.TMP || !runner || !evidence ||
    lower(temp) !== lower(process.env.TEMP) ||
    lower(temp) !== lower(process.env.TMP) ||
    lower(temp) !== lower(tempReal) ||
    lower(runner) !== lower(runnerReal) ||
    lower(evidence) !== lower(evidenceReal)) {
  throw new Error('TEMP/TMP/RUNNER_TEMP/evidence paths are not canonical and aligned');
}

const facts = (path) => {
  const s = statSync(path, { bigint: true });
  return { path, realpath: realpathSync.native(path), dev: s.dev.toString(),
    ino: s.ino.toString(), birthtimeNs: s.birthtimeNs.toString() };
};
console.log(JSON.stringify({
  temp,
  tmp: process.env.TMP,
  runnerTemp: runner,
  evidenceRoot: evidence,
  tempIdentity: facts(temp),
  runnerIdentity: facts(runner),
  evidenceIdentity: facts(evidence),
}));
'@
  $null = Invoke-LoggedStep -Name 'canonical-temp-verify' -Executable $script:nodeExe -ArgList @('--input-type=module', '-e', $verifyTempScript)

  $os = Get-CimInstance Win32_OperatingSystem | Select-Object Caption, Version, BuildNumber
  $volumes = @(Get-CimInstance Win32_LogicalDisk | Select-Object DeviceID, FileSystem, DriveType)
  $environment = [ordered]@{
    expectedSha = $script:expectedSha
    actualSha = $script:actualSha
    branch = $script:branch
    repoRoot = $script:repoRoot
    node = $script:nodeVersion
    npm = $script:npmVersion
    runtimeMatchesHostedWindowsCI = $runtimeParity
    os = $os
    volumes = $volumes
    workbuddyDirectory = $workbuddyState
    workbuddyIgnoreRule = $workbuddyIgnoreRule
    originalTemp = $script:tempSetup.oldTemp
    canonicalTempParent = $script:tempSetup.canonicalParent
    ownedTemp = $script:tempSetup.temp
    ownedRunnerTemp = $script:tempSetup.runnerTemp
    evidenceRoot = $script:evidenceRoot
    startedAt = $script:startedAt
  }
  $environment | ConvertTo-Json -Depth 10 |
    Set-Content -LiteralPath (Join-Path $script:evidenceRoot 'environment.json') -Encoding UTF8

  $identityScript = @'
import { statSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
for (const [label, path] of [
  ['checkout', process.cwd()],
  ['temp', tmpdir()],
  ['runner-temp', process.env.RUNNER_TEMP],
]) {
  const stat = statSync(path, { bigint: true });
  console.log(JSON.stringify({
    label,
    path,
    realpath: realpathSync.native(path),
    dev: stat.dev.toString(),
    ino: stat.ino.toString(),
    birthtimeNs: stat.birthtimeNs.toString(),
  }));
}
'@
  $null = Invoke-LoggedStep -Name 'filesystem-bigint-identities' -Executable $script:nodeExe -ArgList @('--input-type=module', '-e', $identityScript)

  $null = Invoke-LoggedStep -Name 'ntfs-junction-probe' -Executable $script:nodeExe -ArgList @('tools/dev/ci-environment-probe.mjs')
  $probeLog = Join-Path $script:evidenceRoot 'ntfs-junction-probe.log'
  $probeEvents = @(
    Get-Content -LiteralPath $probeLog |
      Where-Object { $_.TrimStart().StartsWith('{') } |
      ForEach-Object { $_ | ConvertFrom-Json }
  )
  $requiredLabels = @('default-temp', 'checkout', 'runner-temp')
  $ordinary = @($probeEvents | Where-Object {
    $_.event -eq 'ordinary' -and
    $_.inspection.status -eq 'READY' -and
    $_.volume.ok -eq $true -and
    $_.volume.value.FileSystem -eq 'NTFS'
  })
  $links = @($probeEvents | Where-Object {
    $_.event -eq 'link-control' -and
    $_.status -eq 'REJECTED' -and
    $_.inspection.status -eq 'UNAVAILABLE' -and
    $_.link.ok -eq $true -and
    $_.link.value -eq $true
  })
  $ordinaryLabels = @($ordinary | ForEach-Object { $_.label } | Sort-Object -Unique)
  $linkLabels = @($links | ForEach-Object { $_.label } | Sort-Object -Unique)
  $ordinaryExact = ($ordinary.Count -eq 3 -and
    (@(Compare-Object $requiredLabels $ordinaryLabels).Count -eq 0))
  $linksExact = ($links.Count -eq 3 -and
    (@(Compare-Object $requiredLabels $linkLabels).Count -eq 0))
  $probeDetails = [ordered]@{
    ordinaryReadyCount = $ordinary.Count
    ordinaryLabels = $ordinaryLabels
    junctionRejectedCount = $links.Count
    junctionLabels = $linkLabels
    requiredLabels = $requiredLabels
    allOrdinaryNtfsReady = $ordinaryExact
    allJunctionsRejected = $linksExact
  } | ConvertTo-Json -Depth 6
  Add-AssertionStep -Name 'ntfs-junction-3x3-assertion' -Passed ($ordinaryExact -and $linksExact) -Details $probeDetails

  $script:phase = 'GATES'

  $null = Invoke-LoggedStep -Name 'npm-root-ci' -Executable $script:npmExe -ArgList @('ci')
  $null = Invoke-LoggedStep -Name 'npm-shell-ci' -Executable $script:npmExe -ArgList @('ci', '--prefix', 'apps/shell')
  $null = Invoke-LoggedStep -Name 'typecheck-core' -Executable $script:npmExe -ArgList @('run', 'typecheck')
  $null = Invoke-LoggedStep -Name 'typecheck-apps' -Executable $script:npmExe -ArgList @('run', 'typecheck:apps')
  $null = Invoke-LoggedStep -Name 'build-shell' -Executable $script:npmExe -ArgList @('run', 'build:shell')
  $null = Invoke-LoggedStep -Name 'check-package' -Executable $script:npmExe -ArgList @('run', 'check:package')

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
  $focusedRc = Invoke-LoggedStep -Name 'focused-cross-layer-tests' -Executable $script:nodeExe -ArgList $focusedArgs -AllowFailure
  $focusedLog = Join-Path $script:evidenceRoot 'focused-cross-layer-tests.log'
  $null = Invoke-LoggedStep -Name 'focused-cross-layer-verifier' -Executable $script:nodeExe -ArgList @('tools/dev/verify-fix02b-f-focused.mjs', $focusedLog, "$focusedRc")

  $p0Rc = Invoke-LoggedStep -Name 'full-p0' -Executable $script:npmExe -ArgList @('run', 'test:p0') -AllowFailure
  $p0Log = Join-Path $script:evidenceRoot 'full-p0.log'
  $null = Invoke-LoggedStep -Name 'full-p0-verifier' -Executable $script:nodeExe -ArgList @('tools/dev/verify-fix02b-f-p0.mjs', $p0Log, "$p0Rc")
}
catch {
  $script:failureMessage = $_.Exception.Message
  Write-Host ("FIX-02B-F2 STOPPED: {0}" -f $script:failureMessage)
  if ($script:evidenceRoot) {
    $script:failureMessage | Set-Content -LiteralPath (Join-Path $script:evidenceRoot 'run-error.txt') -Encoding UTF8
  }
}
finally {
  if ($script:evidenceRoot) {
    # Final repository checks always run, even when an earlier gate stopped.
    if ($script:gitExe -and $script:repoRoot) {
      $finalHeadLines = @(& $script:gitExe rev-parse HEAD 2>&1)
      $finalHeadRc = $LASTEXITCODE
      $finalHead = ($finalHeadLines -join [Environment]::NewLine).Trim().ToLowerInvariant()
      $headCode = if ($finalHeadRc -eq 0 -and $finalHead -eq $script:expectedSha) { 0 } else { 1 }
      $finalHead | Set-Content -LiteralPath (Join-Path $script:evidenceRoot 'git-head-final.txt') -Encoding UTF8
      $script:steps.Add([pscustomobject]@{
        name = 'git-head-final'
        exitCode = $headCode
        log = (Join-Path $script:evidenceRoot 'git-head-final.txt')
      })

      $trackedLog = Join-Path $script:evidenceRoot 'git-diff-tracked.log'
      & $script:gitExe diff --exit-code HEAD -- 2>&1 |
        Tee-Object -FilePath $trackedLog |
        Out-Host
      $trackedRc = $LASTEXITCODE
      $script:steps.Add([pscustomobject]@{ name = 'git-diff-tracked'; exitCode = $trackedRc; log = $trackedLog })

      $stagedLog = Join-Path $script:evidenceRoot 'git-diff-staged.log'
      & $script:gitExe diff --cached --exit-code -- 2>&1 |
        Tee-Object -FilePath $stagedLog |
        Out-Host
      $stagedRc = $LASTEXITCODE
      $script:steps.Add([pscustomobject]@{ name = 'git-diff-staged'; exitCode = $stagedRc; log = $stagedLog })

      $finalStatusLines = @(& $script:gitExe status --porcelain --untracked-files=all 2>&1)
      $finalStatusRc = $LASTEXITCODE
      $finalStatusText = ($finalStatusLines -join [Environment]::NewLine).Trim()
      $finalStatusText | Set-Content -LiteralPath (Join-Path $script:evidenceRoot 'git-status-final.txt') -Encoding UTF8
      $statusCode = if ($finalStatusRc -eq 0 -and $finalStatusText -eq '') { 0 } else { 1 }
      $script:steps.Add([pscustomobject]@{
        name = 'git-status-final'
        exitCode = $statusCode
        log = (Join-Path $script:evidenceRoot 'git-status-final.txt')
      })
    }

    # Clean only directories created by this run, after checking each
    # directory's BigInt dev/ino/birthtimeNs token and canonical path.
    if ($script:nodeExe -and $script:ownedDirectories.Count -gt 0) {
      $ownedJson = @($script:ownedDirectories | ForEach-Object {
        [ordered]@{
          path = $_.path
          dev = $_.dev
          ino = $_.ino
          birthtimeNs = $_.birthtimeNs
          token = $_.token
        }
      }) | ConvertTo-Json -Compress
      $ownedBase64 = [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($ownedJson))
      $cleanupScript = @'
import { lstatSync, realpathSync, rmSync } from 'node:fs';
const rows = JSON.parse(Buffer.from(process.argv[1], 'base64').toString('utf8'));
const removed = [];
for (const row of [...rows].reverse()) {
  const stat = lstatSync(row.path, { bigint: true });
  const token = [stat.dev, stat.ino, stat.birthtimeNs].join(':');
  const real = realpathSync.native(row.path);
  if (!stat.isDirectory() || stat.isSymbolicLink() ||
      token !== row.token || real.toLowerCase() !== row.path.toLowerCase()) {
    throw new Error('Refusing cleanup; owned TEMP identity/path changed: ' + row.path);
  }
  rmSync(row.path, { recursive: true });
  removed.push(row.path);
}
console.log(JSON.stringify({ removed }));
'@
      try {
        $null = Invoke-LoggedStep -Name 'cleanup-owned-temp' -Executable $script:nodeExe -ArgList @('--input-type=module', '-e', $cleanupScript, $ownedBase64) -AllowFailure
      }
      catch {
        $_.Exception.Message | Set-Content -LiteralPath (Join-Path $script:evidenceRoot 'cleanup-error.txt') -Encoding UTF8
        $script:steps.Add([pscustomobject]@{
          name = 'cleanup-owned-temp-exception'
          exitCode = 1
          log = (Join-Path $script:evidenceRoot 'cleanup-error.txt')
        })
      }
    }

    if ($script:failureMessage -and @($script:steps | Where-Object { $_.exitCode -ne 0 }).Count -eq 0) {
      $exceptionLog = Join-Path $script:evidenceRoot 'script-exception.log'
      $script:failureMessage | Set-Content -LiteralPath $exceptionLog -Encoding UTF8
      $script:steps.Add([pscustomobject]@{ name = 'script-exception'; exitCode = 1; log = $exceptionLog })
    }

    $failedCount = @($script:steps | Where-Object { $_.exitCode -ne 0 }).Count
    $status = if ($failedCount -eq 0 -and -not $script:failureMessage) {
      'WORKBUDDY_LOCAL_PASS'
    } elseif ($script:phase -eq 'PREFLIGHT') {
      'BLOCKED'
    } else {
      'VALIDATION_FAILED'
    }

    $manifest = [ordered]@{
      status = $status
      expectedSha = $script:expectedSha
      actualSha = $script:actualSha
      branch = $script:branch
      repoRoot = $script:repoRoot
      node = $script:nodeVersion
      npm = $script:npmVersion
      runtimeMatchesHostedWindowsCI = ($script:nodeVersion -eq 'v22.23.5' -and $script:npmVersion -eq '10.9.9')
      tempSetup = $script:tempSetup
      ownedDirectories = $script:ownedDirectories
      steps = @($script:steps)
      failedSteps = $failedCount
      failureMessage = $script:failureMessage
      phase = $script:phase
      startedAt = $script:startedAt
      finishedAt = [DateTimeOffset]::Now.ToString('o')
    }
    $manifest | ConvertTo-Json -Depth 12 |
      Set-Content -LiteralPath (Join-Path $script:evidenceRoot 'manifest.json') -Encoding UTF8

    try {
      Compress-Archive -Path (Join-Path $script:evidenceRoot '*') -DestinationPath $script:zipPath -Force
      $zipItem = Get-Item -LiteralPath $script:zipPath
      $zipHash = (Get-FileHash -LiteralPath $script:zipPath -Algorithm SHA256).Hash.ToLowerInvariant()
      Write-Host ("WORKBUDDY_STATUS={0}" -f $status)
      Write-Host ("WORKBUDDY_EVIDENCE_DIR={0}" -f $script:evidenceRoot)
      Write-Host ("WORKBUDDY_EVIDENCE_ZIP={0}" -f $script:zipPath)
      Write-Host ("WORKBUDDY_EVIDENCE_SIZE={0}" -f $zipItem.Length)
      Write-Host ("WORKBUDDY_EVIDENCE_SHA256={0}" -f $zipHash)
      Write-Host ("WORKBUDDY_FAILED_STEPS={0}" -f $failedCount)
    }
    catch {
      $archiveError = $_.Exception.Message
      $archiveLog = Join-Path $script:evidenceRoot 'evidence-zip-error.log'
      $archiveError | Set-Content -LiteralPath $archiveLog -Encoding UTF8
      $script:steps.Add([pscustomobject]@{
        name = 'evidence-zip'
        exitCode = 1
        log = $archiveLog
      })
      if (-not $script:failureMessage) {
        $script:failureMessage = "Evidence ZIP creation failed: $archiveError"
      }
      $manifest.status = 'VALIDATION_FAILED'
      $manifest.failedSteps = @($script:steps | Where-Object { $_.exitCode -ne 0 }).Count
      $manifest.failureMessage = $script:failureMessage
      $manifest.steps = @($script:steps)
      $manifest | ConvertTo-Json -Depth 12 |
        Set-Content -LiteralPath (Join-Path $script:evidenceRoot 'manifest.json') -Encoding UTF8
      Write-Host ("Unable to create evidence ZIP: {0}" -f $archiveError)
      Write-Host ("WORKBUDDY_EVIDENCE_DIR={0}" -f $script:evidenceRoot)
    }
  } else {
    Write-Host 'No evidence directory could be created; report preflight failure and preserve repository state.'
  }
}

$finalFailedCount = @($script:steps | Where-Object { $_.exitCode -ne 0 }).Count
if (-not $script:evidenceRoot -or $finalFailedCount -gt 0 -or $script:failureMessage) {
  exit 1
}
exit 0
