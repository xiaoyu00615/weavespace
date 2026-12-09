param(
  [Parameter(Mandatory=$true)][ValidateNotNullOrEmpty()][string]$WorkspaceStore,
  [switch]$NoBrowser,
  [switch]$SmokeTest,
  [string]$LogDirectory = ''
)

$ErrorActionPreference = 'Stop'
$hostProcess = $null
$shellProcess = $null
$runId = [Guid]::NewGuid().ToString('N')

function Quote-Argument([string]$Value) {
  # Windows file paths cannot contain a double quote, so wrapping is sufficient
  # for the path arguments used by this launcher.
  return '"' + $Value + '"'
}

function Stop-OwnedProcess([System.Diagnostics.Process]$Process, [string]$Label) {
  if ($null -eq $Process -or $Process.HasExited) { return }
  & taskkill.exe /PID $Process.Id /T /F 2>&1 | Out-Null
  if (-not $Process.WaitForExit(15000)) {
    throw "$Label process tree did not exit: $($Process.Id)"
  }
}

function Wait-HttpReady(
  [string]$Url,
  [System.Diagnostics.Process]$Process,
  [string]$Label,
  [string]$Stdout,
  [string]$Stderr
) {
  for ($i = 0; $i -lt 60; $i++) {
    if ($Process.HasExited) {
      throw "$Label exited with code $($Process.ExitCode). Logs: $Stdout ; $Stderr"
    }
    try {
      $response = Invoke-WebRequest -UseBasicParsing -Uri $Url -TimeoutSec 2
      if ($response.StatusCode -eq 200) { return }
    } catch { }
    Start-Sleep -Seconds 1
  }
  throw "$Label startup timed out. Logs: $Stdout ; $Stderr"
}

try {
  if ($env:OS -ne 'Windows_NT') { throw 'This launcher currently supports Windows only.' }

  $root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
  if (-not (Test-Path -LiteralPath (Join-Path $root 'package.json') -PathType Leaf) -or
      -not (Test-Path -LiteralPath (Join-Path $root 'apps/server/src/main.ts') -PathType Leaf)) {
    throw 'Run this script from a WeaveSpace repository checkout.'
  }

  $store = [System.IO.Path]::GetFullPath($WorkspaceStore)
  if (-not (Test-Path -LiteralPath $store -PathType Container)) {
    throw "Workspace store directory does not exist: $store"
  }

  $nodeCommand = Get-Command node.exe -ErrorAction SilentlyContinue
  if ($null -eq $nodeCommand) { $nodeCommand = Get-Command node -ErrorAction Stop }
  $nodePath = $nodeCommand.Source
  $nodeVersionText = (& $nodePath --version).Trim()
  if ($LASTEXITCODE -ne 0 -or $nodeVersionText -notmatch '^v(\d+)\.(\d+)\.(\d+)') {
    throw "Cannot determine Node.js version: $nodeVersionText"
  }
  $nodeVersion = [version]("$($Matches[1]).$($Matches[2]).$($Matches[3])")
  if ($nodeVersion -lt [version]'22.18.0') {
    throw "Node.js 22.18.0 or newer is required; found $nodeVersionText"
  }

  $shellEntry = Join-Path $root 'apps/shell/node_modules/vite/bin/vite.js'
  if (-not (Test-Path -LiteralPath $shellEntry -PathType Leaf)) {
    throw 'Shell dependencies are missing. Run: npm ci --prefix apps/shell'
  }
  if (-not (Test-Path -LiteralPath (Join-Path $root 'node_modules') -PathType Container)) {
    throw 'Root dependencies are missing. Run: npm ci'
  }

  $nativeModules = @(
    (Join-Path $root 'packages/storage/native/windows/build/Release/ai_session_native.node'),
    (Join-Path $root 'packages/ai/native/windows/build/Release/ai_credential_vault.node')
  )
  $missingNative = @($nativeModules | Where-Object { -not (Test-Path -LiteralPath $_ -PathType Leaf) })
  if ($missingNative.Count -gt 0) {
    Write-Host '[WeaveSpace] Building the two Windows AI native modules...'
    & npm.cmd run build:ai-native
    if ($LASTEXITCODE -ne 0) { throw "AI native module build failed with exit code $LASTEXITCODE" }
    $stillMissing = @($nativeModules | Where-Object { -not (Test-Path -LiteralPath $_ -PathType Leaf) })
    if ($stillMissing.Count -gt 0) { throw "Native module build did not produce: $($stillMissing -join ', ')" }
  }

  if ([string]::IsNullOrWhiteSpace($LogDirectory)) {
    if (-not [string]::IsNullOrWhiteSpace($env:LOCALAPPDATA)) {
      $LogDirectory = Join-Path $env:LOCALAPPDATA 'WeaveSpace/logs'
    } else {
      $LogDirectory = Join-Path $env:TEMP 'WeaveSpace/logs'
    }
  }
  $LogDirectory = [System.IO.Path]::GetFullPath($LogDirectory)
  New-Item -ItemType Directory -Path $LogDirectory -Force | Out-Null
  $hostOut = Join-Path $LogDirectory "host-$runId.stdout.log"
  $hostErr = Join-Path $LogDirectory "host-$runId.stderr.log"
  $shellOut = Join-Path $LogDirectory "shell-$runId.stdout.log"
  $shellErr = Join-Path $LogDirectory "shell-$runId.stderr.log"

  foreach ($port in @(5177, 5178)) {
    $listener = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue
    if ($listener) { throw "Port $port is already in use. The launcher will not terminate an existing process." }
  }

  $hostArgs = @((Quote-Argument 'apps/server/src/main.ts'), (Quote-Argument '--workspace-store'), (Quote-Argument $store), '5177') -join ' '
  $hostProcess = Start-Process -FilePath $nodePath -ArgumentList $hostArgs -WorkingDirectory $root -RedirectStandardOutput $hostOut -RedirectStandardError $hostErr -PassThru

  Wait-HttpReady 'http://127.0.0.1:5177/api/health' $hostProcess 'WeaveSpace Host' $hostOut $hostErr

  $shellArgs = @((Quote-Argument $shellEntry), '--host', '127.0.0.1', '--port', '5178', '--strictPort') -join ' '
  $shellProcess = Start-Process -FilePath $nodePath -ArgumentList $shellArgs -WorkingDirectory (Join-Path $root 'apps/shell') -RedirectStandardOutput $shellOut -RedirectStandardError $shellErr -PassThru

  Wait-HttpReady 'http://127.0.0.1:5178/' $shellProcess 'WeaveSpace Shell' $shellOut $shellErr

  $url = 'http://127.0.0.1:5178/'
  Write-Host ''
  Write-Host 'WeaveSpace is ready.'
  Write-Host "Workspace store: $store"
  Write-Host "Workbench: $url"
  Write-Host "Logs: $LogDirectory"
  Write-Host 'Host API is bound to 127.0.0.1:5177; Shell is bound to 127.0.0.1:5178.'
  Write-Host 'DSH Agent is not enabled by this launcher.'
  Write-Host 'Press Ctrl+C to stop the two processes started by this script.'

  if (-not $NoBrowser -and -not $SmokeTest) { Start-Process $url }

  if ($SmokeTest) {
    Write-Host 'Launcher smoke test passed.'
    return
  }

  while ($true) {
    if ($hostProcess.HasExited) {
      throw "WeaveSpace Host exited with code $($hostProcess.ExitCode). Logs: $hostOut ; $hostErr"
    }
    if ($shellProcess.HasExited) {
      throw "WeaveSpace Shell exited with code $($shellProcess.ExitCode). Logs: $shellOut ; $shellErr"
    }
    Start-Sleep -Milliseconds 500
  }
} finally {
  try { Stop-OwnedProcess $shellProcess 'WeaveSpace Shell' }
  finally { Stop-OwnedProcess $hostProcess 'WeaveSpace Host' }
}
