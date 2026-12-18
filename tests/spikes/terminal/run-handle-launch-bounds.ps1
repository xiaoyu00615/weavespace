param(
    [Parameter(Mandatory=$true)][string]$Evidence
)
$ErrorActionPreference='Stop'
if(Test-Path -LiteralPath $Evidence){throw 'evidence directory must be fresh'}
New-Item -ItemType Directory -Path $Evidence | Out-Null
Add-Type -Path @(
    (Join-Path $PSScriptRoot 'SpikeJob.cs'),
    (Join-Path $PSScriptRoot 'SpikeHandleLaunch.cs')
)
function Assert-H08C([bool]$condition,[string]$message){
    if(!$condition){throw $message}
}
$node='C:\n'
$script='C:\s'
$exactMarker='C:\'+('m'*32747)
$exact=[SpikeJob]::GetFixtureCommandLineCharacterCountForTest($node,$script,$exactMarker)
Assert-H08C ($exact -eq 32767) 'C# command line exact boundary including NUL mismatch'
$overMarker='C:\'+('m'*32748)
$overRejected=$false
try {
    [void][SpikeJob]::GetFixtureCommandLineCharacterCountForTest($node,$script,$overMarker)
} catch {
    $overRejected=$_.Exception.Message -like '*32767 UTF-16 characters including NUL*'
}
Assert-H08C $overRejected 'C# command line one-character overflow was not rejected'
$summary=[ordered]@{
    platform=$env:OS
    pointerSize=[IntPtr]::Size
    psVersion=$PSVersionTable.PSVersion.ToString()
    osVersion=[Environment]::OSVersion.Version.ToString()
    commandLineLimitIncludingNul=32767
    exactBoundaryCharacters=$exact
    exactBoundaryAccepted=$true
    oneCharacterOverflowRejected=$true
    CreateProcessCalled=$false
}
$summary|ConvertTo-Json -Depth 5|Set-Content -LiteralPath (Join-Path $Evidence 'summary.json') -Encoding UTF8
Write-Output 'H08-RED-04C C# command line boundary PASS'
