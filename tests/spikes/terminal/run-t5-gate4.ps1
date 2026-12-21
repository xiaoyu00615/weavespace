param(
    [Parameter(Mandatory = $true)][string]$Evidence
)
# T5 gate 4: in-sandbox entry for the real local terminal approval dialog and
# parent-prompt contention acceptance. Verifies the bundle manifest, then runs
# the interactive operator runner attached to the console.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$here = $PSScriptRoot
$repo = (Resolve-Path -LiteralPath (Join-Path $here '..\..\..')).Path

function Get-Sha256Hex {
    param([Parameter(Mandatory = $true)][string]$Path)
    $sha = [System.Security.Cryptography.SHA256]::Create()
    $stream = [System.IO.File]::OpenRead($Path)
    try {
        return ([BitConverter]::ToString($sha.ComputeHash($stream)) -replace '-', '').ToLowerInvariant()
    } finally {
        $stream.Dispose()
        $sha.Dispose()
    }
}

try {
    if ($env:CI -or $env:GITHUB_ACTIONS) { throw 'T5 gate 4 refuses CI' }
    if (-not (Test-Path -LiteralPath $Evidence -PathType Container)) { throw ('Evidence directory does not exist: ' + $Evidence) }
    $evidenceRoot = (Resolve-Path -LiteralPath $Evidence).Path
    if ($env:OS -ne 'Windows_NT' -or [IntPtr]::Size -ne 8) { throw 'Windows x64 only; no fallback' }
    $build = [Environment]::OSVersion.Version.Build
    if ($build -lt 26100) { throw ('Windows 11 x64 build >= 26100 required; found ' + $build) }
    $nodeText = & node -p 'process.execPath'
    if ($LASTEXITCODE -ne 0 -or -not $nodeText) { throw 'Node executable unavailable' }
    $node = (($nodeText -split "`r?`n")[0]).Trim()
    if (-not (Test-Path -LiteralPath $node -PathType Leaf)) { throw 'Node executable unavailable' }
    $nodeVersion = (& node -p 'process.version').Trim()
    $psVersion = $PSVersionTable.PSVersion.ToString()

    $commit = $null
    $manifestPath = Join-Path $repo 't5-gate4-manifest.json'
    if (Test-Path -LiteralPath $manifestPath) {
        $manifest = [IO.File]::ReadAllText($manifestPath) | ConvertFrom-Json
        $checked = 0
        foreach ($property in $manifest.sourceFiles.PSObject.Properties) {
            $relative = [string]$property.Name
            $full = Join-Path $repo ($relative -replace '/', '\')
            if (-not (Test-Path -LiteralPath $full -PathType Leaf)) { throw ('Bundle manifest file missing: ' + $relative) }
            $actual = Get-Sha256Hex -Path $full
            if ($actual -ne [string]$property.Value) { throw ('Bundle manifest hash mismatch: ' + $relative) }
            $checked++
        }
        $launcherRelative = [string]$manifest.nativeLauncher.path
        $launcherFull = Join-Path $repo ($launcherRelative -replace '/', '\')
        if (-not (Test-Path -LiteralPath $launcherFull -PathType Leaf)) { throw 'Bundle native launcher missing' }
        $launcherHash = Get-Sha256Hex -Path $launcherFull
        if ($launcherHash -ne [string]$manifest.nativeLauncher.sha256) { throw 'Bundle native launcher hash mismatch' }
        $commit = [string]$manifest.commit
        Write-Host ('bundle manifest ok: ' + $checked + ' files @ ' + $commit)
    }

    $stamp = [DateTime]::UtcNow.ToString('yyyyMMdd-HHmmss')
    $runDir = Join-Path $evidenceRoot ('run-' + $stamp)
    $suffix = 1
    while (Test-Path -LiteralPath $runDir) {
        $runDir = Join-Path $evidenceRoot ('run-' + $stamp + '-' + $suffix)
        $suffix++
    }
    New-Item -ItemType Directory -Path $runDir | Out-Null
    $env:T5_GATE4_COMMIT = if ($commit) { $commit } else { '' }

    Write-Host ('T5 gate 4 run directory: ' + $runDir)
    Write-Host ('windowsBuild=' + $build + ' node=' + $nodeVersion + ' ps=' + $psVersion)
    $runner = Join-Path $here '..\..\acceptance\fixtures\t5-gate4-approval-runner.mjs'
    & $node '--experimental-strip-types' $runner ('--evidence=' + $runDir)
    $rc = $LASTEXITCODE
    Write-Host ''
    if ($rc -eq 0) { Write-Host 'T5 GATE 4 OPERATOR ACCEPTANCE PASS' } else { Write-Host ('T5 GATE 4 OPERATOR ACCEPTANCE INCOMPLETE (exit ' + $rc + ')') }
    Write-Host ('evidence: ' + (Join-Path $runDir 'gate4-approval-evidence.json'))
    exit $rc
} catch {
    Write-Host ''
    Write-Host ('T5 GATE 4 ERROR: ' + $_.Exception.Message)
    Write-Host $_.ScriptStackTrace
    exit 1
}
