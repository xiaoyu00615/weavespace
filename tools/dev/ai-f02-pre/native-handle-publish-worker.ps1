param([Parameter(Mandatory=$true)][string]$Dir,[Parameter(Mandatory=$true)][ValidateSet('a','b','before','after','collision','hard','junction')][string]$Id,[Parameter(Mandatory=$true)][string]$Control)
$ErrorActionPreference='Stop'
Add-Type -Path (Join-Path $PSScriptRoot 'native-handle-publish-trial.cs')
$stage=Join-Path $Dir ("stage-$Id.tmp")
$destination=Join-Path $Dir 'revision-000001.json'
$bytes=[Text.Encoding]::UTF8.GetBytes(('{"synthetic":"'+$Id+'"}'))
$handle=[WsAiHandlePublishTrial]::Stage($stage,$bytes)
try{
[IO.File]::WriteAllText((Join-Path $Control "$Id.ready"),'ready')
$deadline=[DateTime]::UtcNow.AddSeconds(25)
while(-not(Test-Path -LiteralPath (Join-Path $Control 'go'))){
 if([DateTime]::UtcNow -gt $deadline){throw 'go timeout'}
 Start-Sleep -Milliseconds 25
}
$rc=[WsAiHandlePublishTrial]::Publish($handle,$bytes.Length)
[IO.File]::WriteAllText((Join-Path $Control "$Id.result"),[string]$rc)
if($Id -eq 'after'){
 while([DateTime]::UtcNow -lt $deadline){Start-Sleep -Milliseconds 50}
}

}finally{$handle.Dispose()}
