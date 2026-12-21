param(
    [string]$OutputRoot = '',
    [string]$PortableNodeDir = '',
    [switch]$Force
)
# Packages the T5 gate 3 Windows Sandbox acceptance bundle from the current clean
# commit: a mapped folder with a clean runtime subset of the repository, the pinned
# portable Node runtime, host-built native launcher, integrity manifest and a .wsb.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$script:Utf8NoBom = New-Object System.Text.UTF8Encoding($false)
$script:Utf8Bom = New-Object System.Text.UTF8Encoding($true)
$repo = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\..')).Path
$repoTrim = $repo.TrimEnd('\')

function Write-TextAtomic {
    param([Parameter(Mandatory = $true)][string]$Path, [Parameter(Mandatory = $true)][AllowEmptyString()][string]$Text, [System.Text.Encoding]$Encoding = $script:Utf8NoBom)
    $dir = Split-Path -Parent $Path
    if (-not (Test-Path -LiteralPath $dir)) { New-Item -ItemType Directory -Path $dir -Force | Out-Null }
    $tmp = Join-Path $dir ('.' + [IO.Path]::GetFileName($Path) + '.tmp-' + [Guid]::NewGuid().ToString('n'))
    try {
        [IO.File]::WriteAllText($tmp, $Text, $Encoding)
        [IO.File]::Move($tmp, $Path)
    } finally {
        if (Test-Path -LiteralPath $tmp) { Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue }
    }
}
function Write-JsonAtomic {
    param([Parameter(Mandatory = $true)][string]$Path, [Parameter(Mandatory = $true)]$Object, [int]$Depth = 12)
    Write-TextAtomic -Path $Path -Text (($Object | ConvertTo-Json -Depth $Depth) + "`n")
}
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

if (-not $OutputRoot) { $OutputRoot = Join-Path (Split-Path -Parent $repo) 'weavespace-t5-gate3-sandbox' }
$OutputRoot = [IO.Path]::GetFullPath($OutputRoot).TrimEnd('\')
if ($OutputRoot.Length -lt 12) { throw 'OutputRoot path is too short' }
if ($OutputRoot.Equals($repoTrim, [StringComparison]::OrdinalIgnoreCase) -or
    $OutputRoot.StartsWith($repoTrim + '\', [StringComparison]::OrdinalIgnoreCase)) {
    throw 'OutputRoot must be outside the repository'
}

# --- pinned portable Node runtime (same version as CI) ---
if (-not $PortableNodeDir) {
    $parent = Split-Path -Parent $repo
    $candidates = @(
        (Join-Path $repo 'tools\node-v22.23.5-win-x64'),
        (Join-Path $parent 'weavespace-auth-sandbox-bundle\tools\node-v22.23.5-win-x64'),
        (Join-Path $parent 'weavespace-auth03-sandbox-bundle\tools\node-v22.23.5-win-x64'),
        (Join-Path $parent 'weavespace-sandbox-bundle\tools\node-v22.23.5-win-x64')
    )
    foreach ($candidate in $candidates) {
        if (Test-Path -LiteralPath (Join-Path $candidate 'node.exe') -PathType Leaf) { $PortableNodeDir = $candidate; break }
    }
}
if (-not $PortableNodeDir -or -not (Test-Path -LiteralPath (Join-Path $PortableNodeDir 'node.exe') -PathType Leaf)) {
    throw 'Portable Node 22.23.5 directory not found; pass -PortableNodeDir <dir containing node.exe>'
}
$portableNodeVersion = (& (Join-Path $PortableNodeDir 'node.exe') --version).Trim()
if ($portableNodeVersion -ne 'v22.23.5') { throw ('Portable Node must be v22.23.5; found ' + $portableNodeVersion) }

# --- clean repository at a fixed commit ---
$gitStatus = @(& git -C $repo status --porcelain)
if ($LASTEXITCODE -ne 0) { throw 'git status failed' }
if (($gitStatus -join '').Trim().Length -ne 0) {
    throw 'Repository working tree is not clean; commit all changes before packaging'
}
$commit = (& git -C $repo rev-parse HEAD).Trim()
$branch = (& git -C $repo rev-parse --abbrev-ref HEAD).Trim()
if ($LASTEXITCODE -ne 0 -or $commit -notmatch '^[0-9a-f]{40}$') { throw 'Cannot resolve HEAD commit' }

$nodeModulesSource = Join-Path $repo 'tests\spikes\terminal\node_modules'
if (-not (Test-Path -LiteralPath (Join-Path $nodeModulesSource 'node-pty\package.json') -PathType Leaf)) {
    throw 'tests/spikes/terminal/node_modules is missing; run: cd tests/spikes/terminal; npm ci --ignore-scripts --no-audit --no-fund'
}

# --- output root safety ---
$markerName = '.t5-gate3-bundle'
if (Test-Path -LiteralPath $OutputRoot) {
    if (-not $Force) { throw ('OutputRoot already exists; pass -Force to rebuild: ' + $OutputRoot) }
    if (-not (Test-Path -LiteralPath (Join-Path $OutputRoot $markerName) -PathType Leaf)) {
        throw ('Refusing to delete an existing directory not created by this packager: ' + $OutputRoot)
    }
    Remove-Item -LiteralPath $OutputRoot -Recurse -Force
}
New-Item -ItemType Directory -Path $OutputRoot | Out-Null
Write-TextAtomic -Path (Join-Path $OutputRoot $markerName) -Text ("weavespace-t5-gate3-sandbox`n$commit`n")

$bundle = Join-Path $OutputRoot 'bundle'
$bundleRepo = Join-Path $bundle 'repo'
$bundleTools = Join-Path $bundle 'tools'
$bundleEvidence = Join-Path $bundle 'evidence'
New-Item -ItemType Directory -Path $bundleRepo, $bundleTools, $bundleEvidence -Force | Out-Null

# --- clean export of tracked files at HEAD ---
$tmpZip = Join-Path $env:TEMP ('ws-t5-gate3-' + [Guid]::NewGuid().ToString('n') + '.zip')
try {
    & git -C $repo archive --format=zip ("--output=" + $tmpZip) $commit
    if ($LASTEXITCODE -ne 0) { throw 'git archive failed' }
    Expand-Archive -LiteralPath $tmpZip -DestinationPath $bundleRepo -Force
} finally {
    if (Test-Path -LiteralPath $tmpZip) { Remove-Item -LiteralPath $tmpZip -Force -ErrorAction SilentlyContinue }
}
$excluded = @('docs', 'diagrams', 'references', '.github')
foreach ($dir in $excluded) {
    $path = Join-Path $bundleRepo $dir
    if (Test-Path -LiteralPath $path) { Remove-Item -LiteralPath $path -Recurse -Force }
}

Copy-Item -LiteralPath $nodeModulesSource -Destination (Join-Path $bundleRepo 'tests\spikes\terminal\node_modules') -Recurse -Force

$toolsNode = Join-Path $bundleTools 'node-v22.23.5-win-x64'
New-Item -ItemType Directory -Path $toolsNode -Force | Out-Null
Copy-Item -Path (Join-Path $PortableNodeDir '*') -Destination $toolsNode -Recurse -Force
$copiedNodeVersion = (& (Join-Path $toolsNode 'node.exe') --version).Trim()
if ($copiedNodeVersion -ne 'v22.23.5') { throw ('Bundled Node version mismatch: ' + $copiedNodeVersion) }

# --- build the native launcher from the bundle's own sources ---
Push-Location -LiteralPath $bundleRepo
try {
    & node tools/build-terminal-launcher-native.mjs
    $buildCode = $LASTEXITCODE
} finally { Pop-Location }
if ($buildCode -ne 0) { throw 'Terminal native launcher build failed inside the bundle' }
$launcherRelative = 'plugins/terminal/native/windows/build/Release/terminal_launcher.node'
$launcherFull = Join-Path $bundleRepo ($launcherRelative -replace '/', '\')
if (-not (Test-Path -LiteralPath $launcherFull -PathType Leaf)) { throw 'Native launcher build produced no module' }

# --- integrity manifest of the bundled sources and native artifact ---
$skipPrefixes = @('tests/spikes/terminal/node_modules/', 'plugins/terminal/native/windows/build/')
$sourceFiles = [ordered]@{}
$repoPrefixLength = $bundleRepo.TrimEnd('\').Length + 1
foreach ($file in (Get-ChildItem -LiteralPath $bundleRepo -Recurse -File -Force)) {
    $relative = $file.FullName.Substring($repoPrefixLength).Replace('\', '/')
    if ($relative -eq 't5-gate3-manifest.json') { continue }
    $skip = $false
    foreach ($prefix in $skipPrefixes) {
        if ($relative.StartsWith($prefix, [StringComparison]::OrdinalIgnoreCase)) { $skip = $true; break }
    }
    if ($skip) { continue }
    $sourceFiles[$relative] = Get-Sha256Hex -Path $file.FullName
}
$lockPath = Join-Path $bundleRepo 'tests\spikes\terminal\package-lock.json'
$manifest = [ordered]@{
    schema = 1
    kind = 'T5 gate 3 Windows Sandbox bundle'
    commit = $commit
    branch = $branch
    generatedAt = [DateTime]::UtcNow.ToString('o')
    excludedFromBundle = $excluded
    sourceFileCount = $sourceFiles.Count
    sourceFiles = $sourceFiles
    nativeLauncher = [ordered]@{
        path = $launcherRelative
        sha256 = Get-Sha256Hex -Path $launcherFull
        bytes = (Get-Item -LiteralPath $launcherFull).Length
    }
    nodeModules = [ordered]@{
        path = 'tests/spikes/terminal/node_modules'
        packageLockSha256 = Get-Sha256Hex -Path $lockPath
    }
    portableNode = [ordered]@{
        path = 'tools/node-v22.23.5-win-x64'
        version = $copiedNodeVersion
    }
    hostBuild = [ordered]@{
        node = (& node --version).Trim()
        npm = (& npm --version).Trim()
    }
}
$manifestPath = Join-Path $bundleRepo 't5-gate3-manifest.json'
Write-JsonAtomic -Path $manifestPath -Object $manifest -Depth 8

# --- sandbox entry script, readme and .wsb ---
$runCmd = @(
    '@echo off',
    'setlocal',
    'title WeaveSpace T5 gate 3 independent Windows acceptance',
    'set "BUNDLE=%~dp0"',
    'set "PATH=%BUNDLE%tools\node-v22.23.5-win-x64;%PATH%"',
    'set "TEMP=C:\Users\WDAGUtilityAccount\AppData\Local\Temp"',
    'set "TMPDIR=%TEMP%"',
    'set "TMP=%TEMP%"',
    'echo WeaveSpace T5 gate 3 (production native launch chain, independent of runner Job)',
    ('echo Fixed commit: ' + $commit),
    'powershell.exe -NoLogo -NoProfile -ExecutionPolicy Bypass -File "%BUNDLE%repo\tests\spikes\terminal\run-t5-gate3.ps1" -Evidence "%BUNDLE%evidence"',
    'set RC=%ERRORLEVEL%',
    'echo.',
    'echo T5 gate 3 finished. Exit code: %RC%',
    'echo Evidence is under %BUNDLE%evidence\run-*  (summary.json is the main result)',
    'echo Press any key to close this window.',
    'pause >nul',
    'exit /b %RC%',
    ''
) -join "`r`n"
Write-TextAtomic -Path (Join-Path $bundle 'run-gate3.cmd') -Text $runCmd -Encoding ([Text.Encoding]::ASCII)

$readme = @(
    'WeaveSpace T5 门禁 3 · 独立于 runner Job 的 Windows 实测（Windows Sandbox 一次性环境）',
    '',
    ('固定提交：' + $commit + '（分支 ' + $branch + '）'),
    '预期网络：已禁用（Windows Sandbox Networking=Disable）',
    '预计耗时：约 1 分钟，全程自动，无需键盘输入',
    '',
    '步骤：',
    '1. 等待沙盒桌面出现。桌面上会有 gate3bundle 文件夹（映射自宿主机的 bundle 目录）。',
    '2. 打开 gate3bundle，双击 run-gate3.cmd。',
    '3. 窗口会自动运行三个场景：CMD 生产会话、PowerShell 5.1 生产会话、宿主硬杀级联清理。',
    '   最后应显示 T5 GATE 3 PASS（退出码 0）。如果显示 FAIL，请不要重复运行，保留现场结果即可。',
    '4. 关闭沙盒窗口（沙盒内数据自动销毁）。',
    '5. 把宿主机以下目录整体保留并发回：',
    '   ' + (Join-Path $OutputRoot 'bundle\evidence'),
    '   （每次运行生成一个 run-<UTC时间戳> 子目录；核心文档是其中的 summary.json）',
    '',
    ('打包时间（UTC）：' + [DateTime]::UtcNow.ToString('o'))
) -join "`r`n"
Write-TextAtomic -Path (Join-Path $bundle 'README.txt') -Text $readme -Encoding $script:Utf8Bom

$wsbPath = Join-Path $OutputRoot 'WeaveSpace-T5-Gate3.wsb'
$bundleEscaped = [System.Security.SecurityElement]::Escape($bundle)
$wsb = @(
    '<Configuration>',
    '  <Networking>Disable</Networking>',
    '  <ClipboardRedirection>Disable</ClipboardRedirection>',
    '  <MappedFolders>',
    '    <MappedFolder>',
    ('      <HostFolder>' + $bundleEscaped + '</HostFolder>'),
    '      <SandboxFolder>C:\Users\WDAGUtilityAccount\Desktop\gate3bundle</SandboxFolder>',
    '      <ReadOnly>false</ReadOnly>',
    '    </MappedFolder>',
    '  </MappedFolders>',
    '</Configuration>',
    ''
) -join "`r`n"
Write-TextAtomic -Path $wsbPath -Text $wsb -Encoding $script:Utf8Bom

Write-Host ''
Write-Host 'T5 gate 3 Windows Sandbox bundle ready'
Write-Host ('  commit   : ' + $commit + ' (' + $branch + ')')
Write-Host ('  output   : ' + $OutputRoot)
Write-Host ('  wsb      : ' + $wsbPath)
Write-Host ('  manifest : ' + $manifestPath + ' (' + $sourceFiles.Count + ' source files)')
Write-Host ('  launcher : sha256 ' + $manifest.nativeLauncher.sha256)
Write-Host ''
Write-Host 'Next steps:'
Write-Host '  1) Double-click the .wsb file above.'
Write-Host '  2) In the sandbox desktop open gate3bundle and double-click run-gate3.cmd.'
Write-Host ('  3) Send back ' + (Join-Path $OutputRoot 'bundle\evidence\run-*\summary.json') + ' (and sibling evidence files).')
