param([Parameter(Mandatory=$true)][string]$Source,[Parameter(Mandatory=$true)][string]$Evidence)
$ErrorActionPreference='Stop'
if($PSVersionTable.PSVersion.Major -ne 5 -or $PSVersionTable.PSVersion.Minor -ne 1){throw "Expected Windows PowerShell 5.1, got $($PSVersionTable.PSVersion)"}
$node=& node -p 'process.execPath'
if($LASTEXITCODE -ne 0 -or !(Test-Path -LiteralPath $node -PathType Leaf)){throw 'Cannot resolve Node executable'}
$npm=Join-Path (Split-Path $node -Parent) 'npm.cmd'
if(!(Test-Path -LiteralPath $npm -PathType Leaf)){throw 'npm.cmd missing beside Node'}
$dest=Join-Path $Evidence 'ps51-standard-install'
New-Item -ItemType Directory -Force $dest|Out-Null
Copy-Item (Join-Path $Source 'package.json') $dest
Copy-Item (Join-Path $Source 'package-lock.json') $dest
$log=Join-Path $Evidence 'ps51-npm-ci.log'
Push-Location $dest
try{
  "PowerShell=$($PSVersionTable.PSVersion); Node=$(& $node --version); npm=$(& $npm --version)"|Set-Content (Join-Path $Evidence 'ps51-environment.txt')
  & $npm ci --no-audit --no-fund 2>&1|Tee-Object -FilePath $log
  if($LASTEXITCODE -ne 0){throw "npm ci with lifecycle scripts failed: $LASTEXITCODE"}
  & $node -e "const p=require('node-pty');const j=require('@seydx/win-job');if(!j.supported)throw Error('Job Object binding unsupported');console.log(JSON.stringify({node:process.version,napi:process.versions.napi,pty:typeof p.spawn,jobSupported:j.supported}))"
  if($LASTEXITCODE -ne 0){throw 'native module load failed after standard install'}
}finally{Pop-Location}
