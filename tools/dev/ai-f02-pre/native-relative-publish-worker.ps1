param([string]$Dir,[ValidateSet('a','b','before','after','collision','hard','junction')][string]$Id,[string]$Control)
$ErrorActionPreference='Stop';Add-Type -Path (Join-Path $PSScriptRoot 'native-relative-publish.cs')
$dh=[WsAiRelativePublishTrial]::PinDirectory($Dir);$fh=$null
try{$name="stage-$Id.tmp";$bytes=[Text.Encoding]::UTF8.GetBytes(('{"synthetic":"'+$Id+'"}'));$fh=[WsAiRelativePublishTrial]::Stage($dh,$name,$bytes)
 [IO.File]::WriteAllText((Join-Path $Control "$Id.ready"),'ready');$deadline=[DateTime]::UtcNow.AddSeconds(25)
 while(-not(Test-Path (Join-Path $Control 'go'))){if([DateTime]::UtcNow -gt $deadline){throw 'go timeout'};Start-Sleep -Milliseconds 25}
 $rc=[WsAiRelativePublishTrial]::Publish($dh,$fh,$bytes.Length,'revision-000001.json');[IO.File]::WriteAllText((Join-Path $Control "$Id.result"),[string]$rc)
 if($Id -eq 'after'){while([DateTime]::UtcNow -lt $deadline){Start-Sleep -Milliseconds 50}}
}finally{if($fh){$fh.Dispose()};$dh.Dispose()}