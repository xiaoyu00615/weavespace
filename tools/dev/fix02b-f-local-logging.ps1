function Invoke-Fix02bLoggedProcess {
  [CmdletBinding()]
  param(
    [Parameter(Mandatory = $true)][string]$Name,
    [Parameter(Mandatory = $true)][string]$Executable,
    [Parameter(Mandatory = $true)][string[]]$ArgList,
    [Parameter(Mandatory = $true)][string]$LogPath
  )

  # Windows PowerShell 5.1 Tee-Object -Append writes UTF-16LE by default.
  # The previous logger created a UTF-8/BOM file with Set-Content and then
  # appended UTF-16LE bytes, corrupting every log read back as UTF-8.
  # Use one StreamWriter for the entire file and one explicit UTF-8 encoding.
  $encoding = [System.Text.UTF8Encoding]::new($true)
  $writer = [System.IO.StreamWriter]::new($LogPath, $false, $encoding)
  $exitCode = 1

  try {
    $writer.WriteLine('COMMAND: ' + $Executable + ' ' + ($ArgList -join ' '))

    & $Executable @ArgList 2>&1 | ForEach-Object {
      $line = $_.ToString()
      $writer.WriteLine($line)
      [System.Console]::Out.WriteLine($line)
    }

    # Capture the native exit code immediately after the process pipeline.
    $exitCode = $LASTEXITCODE
    $writer.Flush()
  }
  finally {
    $writer.Dispose()
  }

  return [pscustomobject]@{
    name = $Name
    exitCode = [int]$exitCode
    log = $LogPath
  }
}
