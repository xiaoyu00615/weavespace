[CmdletBinding()]
param(
  [Parameter(Mandatory=$true)][string]$StoreDir,
  [Parameter(Mandatory=$true)][string]$CatalogFile,
  [string[]]$ProjectId = @(),
  [switch]$AllEligibleProjects,
  [int]$Port = 5177
)
if ($AllEligibleProjects -and $ProjectId.Count -gt 0) { throw '请使用 -AllEligibleProjects 或 -ProjectId，不能同时指定。' }
if (-not $AllEligibleProjects -and $ProjectId.Count -eq 0) { throw '必须显式指定 -ProjectId，或显式指定 -AllEligibleProjects。' }
$store = (Resolve-Path -LiteralPath $StoreDir).Path
$catalog = (Resolve-Path -LiteralPath $CatalogFile).Path
$config = Join-Path $store 'ai-host-config.json'
$builderArgs = @('--experimental-strip-types','tools/build-ai-host-config.mjs','--store',$store,'--catalog',$catalog,'--output',$config,'--overwrite')
if ($AllEligibleProjects) { $builderArgs += '--all' }
else { foreach ($id in $ProjectId) { $builderArgs += @('--project-id', $id) } }
& node @builderArgs
if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
# API Key 不在此配置文件中；用户在 AI Chat 设置界面输入后由 Windows Credential Manager 保存。
$hadPreviousAiConfig = Test-Path Env:WS_AI_HOST_CONFIG
$previousAiConfig = $env:WS_AI_HOST_CONFIG
$serverExitCode = 0
try {
  $env:WS_AI_HOST_CONFIG = Get-Content -LiteralPath $config -Raw
  & npm --prefix apps/server run start -- --workspace-store $store $Port
  $serverExitCode = $LASTEXITCODE
} finally {
  if ($hadPreviousAiConfig) {
    $env:WS_AI_HOST_CONFIG = $previousAiConfig
  } else {
    Remove-Item Env:WS_AI_HOST_CONFIG -ErrorAction SilentlyContinue
  }
}
exit $serverExitCode
