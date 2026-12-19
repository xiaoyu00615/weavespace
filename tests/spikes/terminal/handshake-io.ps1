# Shared handshake file I/O for native-handle fixtures and runners.
# Writers publish complete files atomically (temp file + rename). Readers retry
# transient sharing violations so a waiter that sees a path never reads a
# half-written or share-locked file (observed in Windows Sandbox H07 case C).
function Write-HandshakeText {
    param(
        [Parameter(Mandatory=$true)][string]$Path,
        [Parameter(Mandatory=$true)][AllowEmptyString()][string]$Text,
        [switch]$Ascii
    )
    $dir=Split-Path -Parent $Path
    if(!(Test-Path -LiteralPath $dir)){New-Item -ItemType Directory -Force -Path $dir|Out-Null}
    $tmp=Join-Path $dir ('.' + [IO.Path]::GetFileName($Path) + '.tmp-' + [Guid]::NewGuid().ToString('n'))
    $encoding=if($Ascii){[Text.Encoding]::ASCII}else{[Text.Encoding]::UTF8}
    try{
        [IO.File]::WriteAllText($tmp,$Text,$encoding)
        [IO.File]::Move($tmp,$Path)
    }finally{
        if(Test-Path -LiteralPath $tmp){Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue}
    }
}
function Read-HandshakeText {
    param(
        [Parameter(Mandatory=$true)][string]$Path,
        [int]$TimeoutMilliseconds=5000
    )
    $timer=[Diagnostics.Stopwatch]::StartNew()
    while($true){
        try{
            return [IO.File]::ReadAllText($Path)
        }catch{
            $e=$_.Exception
            $retryable=$false
            while($e){
                if($e -is [IO.IOException]){$retryable=$true;break}
                $e=$e.InnerException
            }
            if(!$retryable -or $timer.ElapsedMilliseconds -ge $TimeoutMilliseconds){throw}
            Start-Sleep -Milliseconds 20
        }
    }
}
