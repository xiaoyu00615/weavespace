$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

if ($PSVersionTable.PSVersion.Major -ne 5 -or $PSVersionTable.PSVersion.Minor -ne 1) {
  throw "This regression must execute under Windows PowerShell 5.1; actual=$($PSVersionTable.PSVersion)"
}

$mainScript = Join-Path $PSScriptRoot 'verify-fix02b-f-local.ps1'
$helperScript = Join-Path $PSScriptRoot 'fix02b-f-local-logging.ps1'
foreach ($path in @($mainScript, $helperScript)) {
  if (-not (Test-Path -LiteralPath $path -PathType Leaf)) {
    throw "Required script missing: $path"
  }
  $tokens = $null
  $parseErrors = $null
  [System.Management.Automation.Language.Parser]::ParseFile($path, [ref]$tokens, [ref]$parseErrors) | Out-Null
  if ($parseErrors.Count -gt 0) {
    $parseErrors | Format-List | Out-String | Write-Host
    throw "PowerShell 5.1 parser rejected: $path"
  }
}

. $helperScript

$testRoot = Join-Path ([System.IO.Path]::GetTempPath()) ('ws-fix02b-logtest-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $testRoot | Out-Null

try {
  $powershellExe = Join-Path $PSHOME 'powershell.exe'
  if (-not (Test-Path -LiteralPath $powershellExe -PathType Leaf)) {
    throw "Windows PowerShell executable not found: $powershellExe"
  }

  $successScript = Join-Path $testRoot 'emit-success.ps1'
  @'
[Console]::Out.WriteLine('{"event":"ordinary","label":"runner-temp","status":"READY"}')
[Console]::Error.WriteLine('STDERR-ENCODING-CHECK')
exit 0
'@ | Set-Content -LiteralPath $successScript -Encoding UTF8

  $successLog = Join-Path $testRoot 'success.log'
  $successArgs = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $successScript)
  $expectedErrorActionPreference = $ErrorActionPreference
  $success = Invoke-Fix02bLoggedProcess -Name 'encoding-success' -Executable $powershellExe -ArgList $successArgs -LogPath $successLog

  if ($ErrorActionPreference -ne $expectedErrorActionPreference) {
    throw 'Logger did not restore the caller ErrorActionPreference after native stderr capture'
  }
  if ($success.exitCode -ne 0) {
    throw "Expected child exit 0, received $($success.exitCode)"
  }

  $bytes = [System.IO.File]::ReadAllBytes($successLog)
  if ($bytes.Length -lt 4 -or $bytes[0] -ne 0xEF -or $bytes[1] -ne 0xBB -or $bytes[2] -ne 0xBF) {
    throw 'Log does not begin with exactly the expected UTF-8 BOM'
  }
  if (@($bytes | Where-Object { $_ -eq 0 }).Count -gt 0) {
    throw 'Log contains NUL bytes; mixed UTF-16LE/UTF-8 output is forbidden'
  }

  $strictUtf8 = [System.Text.UTF8Encoding]::new($false, $true)
  $decoded = $strictUtf8.GetString($bytes, 3, $bytes.Length - 3)
  if ($decoded.IndexOf([char]0) -ge 0) {
    throw 'Decoded log contains NUL characters'
  }
  if (-not $decoded.Contains('STDERR-ENCODING-CHECK')) {
    throw 'Merged stderr output was not preserved in the log'
  }

  # Re-read exactly as the production verifier does and parse the JSON record.
  $jsonLines = @(Get-Content -LiteralPath $successLog | Where-Object {
    $_.TrimStart().StartsWith('{"event":"ordinary"')
  })
  if ($jsonLines.Count -ne 1) {
    throw "Expected one parseable JSON line after Get-Content; found $($jsonLines.Count)"
  }
  $row = $jsonLines[0] | ConvertFrom-Json
  if ($row.event -ne 'ordinary' -or $row.label -ne 'runner-temp' -or $row.status -ne 'READY') {
    throw 'JSON values changed during log write/read round trip'
  }

  $failureScript = Join-Path $testRoot 'emit-failure.ps1'
  @'
[Console]::Out.WriteLine('EXPECTED-NONZERO-EXIT')
exit 17
'@ | Set-Content -LiteralPath $failureScript -Encoding UTF8

  $failureLog = Join-Path $testRoot 'failure.log'
  $failureArgs = @('-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', $failureScript)
  $failure = Invoke-Fix02bLoggedProcess -Name 'exit-code-preservation' -Executable $powershellExe -ArgList $failureArgs -LogPath $failureLog

  if ($ErrorActionPreference -ne $expectedErrorActionPreference) {
    throw 'Logger did not restore the caller ErrorActionPreference after nonzero process capture'
  }
  if ($failure.exitCode -ne 17) {
    throw "Native nonzero exit code was not preserved; expected=17 actual=$($failure.exitCode)"
  }
  $failureBytes = [System.IO.File]::ReadAllBytes($failureLog)
  if (@($failureBytes | Where-Object { $_ -eq 0 }).Count -gt 0) {
    throw 'Nonzero-exit log contains NUL bytes'
  }
  $null = $strictUtf8.GetString($failureBytes, 3, $failureBytes.Length - 3)

  # The child exit code 17 has been captured and asserted above. Reset the
  # test process exit code so GitHub Actions does not mistake the expected
  # negative-control child result for a failed regression script.
  $global:LASTEXITCODE = 0

  Write-Host 'FIX-02B Windows PowerShell 5.1 logger regression: PASS'
  Write-Host 'UTF-8 BOM + payload encoding: PASS'
  Write-Host 'Get-Content / ConvertFrom-Json round trip: PASS'
  Write-Host 'Merged stdout/stderr preservation: PASS'
  Write-Host 'Native exit-code preservation (0 and 17): PASS'
  Write-Host 'Caller ErrorActionPreference restoration: PASS'
}
finally {
  if (Test-Path -LiteralPath $testRoot) {
    Remove-Item -LiteralPath $testRoot -Recurse -Force
  }
}
