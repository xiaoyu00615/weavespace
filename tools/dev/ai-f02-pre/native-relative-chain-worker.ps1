param([string]$Path,[ValidateSet('a','b','before','after','collision','hard','junction')][string]$Id,[string]$Control,[string]$Gate)
$ErrorActionPreference='Stop'
Add-Type -Path (Join-Path $PSScriptRoot 'native-relative-publish.cs')
Add-Type -Path (Join-Path $PSScriptRoot 'native-relative-chain.cs')
$handles=[WsAiDirectoryChain]::PinPath($Path);$file=$null
try{
 $leaf=$handles[$handles.Length-1]
 $bytes=[Text.Encoding]::UTF8.GetBytes(('{"chain":"'+$Id+'"}'))
 $file=[WsAiRelativePublishTrial]::Stage($leaf,"stage-$Id.tmp",$bytes)
 [IO.File]::WriteAllText((Join-Path $Control "$Id.ready"),'ready')
 $deadline=[DateTime]::UtcNow.AddSeconds(25)
 while(-not(Test-Path (Join-Path $Control "$Gate.go"))){if([DateTime]::UtcNow -gt $deadline){throw 'go timeout'};Start-Sleep -Milliseconds 25}
 $rc=[WsAiRelativePublishTrial]::Publish($leaf,$file,$bytes.Length,'revision-000001.json')
 [IO.File]::WriteAllText((Join-Path $Control "$Id.result"),[string]$rc)
 if($Id -eq 'after'){while([DateTime]::UtcNow -lt $deadline){Start-Sleep -Milliseconds 50}}
}finally{
 if($file){$file.Dispose()}
 for($i=$handles.Length-1;$i -ge 0;$i--){$handles[$i].Dispose()}
}