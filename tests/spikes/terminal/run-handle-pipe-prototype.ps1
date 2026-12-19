param([Parameter(Mandatory=$true)][string]$Evidence)
$ErrorActionPreference='Stop'
$here=$PSScriptRoot
if(Test-Path -LiteralPath $Evidence){throw 'expected fresh H08 pipe evidence directory'}
New-Item -ItemType Directory -Path $Evidence | Out-Null
$root=(Resolve-Path -LiteralPath $Evidence).Path
if($env:OS -ne 'Windows_NT' -or [IntPtr]::Size -ne 8){throw 'Windows x64 only; no fallback'}
$node=& node -p 'process.execPath'
if($LASTEXITCODE -ne 0 -or !(Test-Path -LiteralPath $node -PathType Leaf)){throw 'Node executable unavailable'}
$fixture=Join-Path $here 'pipe-frame-fixture.cjs'
$session='h08-pipe-session'
$generation=[uint32]7
Add-Type -Path @((Join-Path $here 'SpikeJob.cs'),(Join-Path $here 'SpikeHandleLaunch.cs'),(Join-Path $here 'SpikePipeLaunch.cs'))
$results=New-Object 'System.Collections.Generic.List[object]'
function Assert-H08([bool]$Condition,[string]$Message){if(!$Condition){throw $Message}}
function New-H08Frame([object]$Value){
    $json=ConvertTo-Json -InputObject $Value -Compress -Depth 8
    $payload=[Text.Encoding]::UTF8.GetBytes($json)
    if($payload.Length -gt 262144){throw 'test helper attempted to create oversized control frame'}
    $header=[BitConverter]::GetBytes([uint32]$payload.Length)
    $frame=New-Object byte[] (4+$payload.Length)
    [Array]::Copy($header,0,$frame,0,4)
    [Array]::Copy($payload,0,$frame,4,$payload.Length)
    return ,$frame
}
function Join-H08Bytes([byte[]]$A,[byte[]]$B){
    $joined=New-Object byte[] ($A.Length+$B.Length)
    [Array]::Copy($A,0,$joined,0,$A.Length)
    [Array]::Copy($B,0,$joined,$A.Length,$B.Length)
    return ,$joined
}
function New-H08ExactControlFrame([uint32]$Sequence){
    $prefix='{"kind":"echo","sessionId":"' + $session + '","generation":' + $generation + ',"seq":' + $Sequence + ',"text":"'
    $suffix='"}'
    $textLength=262144-[Text.Encoding]::UTF8.GetByteCount($prefix)-[Text.Encoding]::UTF8.GetByteCount($suffix)
    if($textLength -lt 0){throw 'exact control boundary prefix too large'}
    $json=$prefix+('A' * $textLength)+$suffix
    $payload=[Text.Encoding]::UTF8.GetBytes($json)
    if($payload.Length -ne 262144){throw "exact control frame payload is $($payload.Length), expected 262144"}
    return (Join-H08Bytes ([BitConverter]::GetBytes([uint32]$payload.Length)) $payload)
}
function Read-H08Message([SpikePipeFixture]$Pipe,[uint32]$Timeout=5000){
    $bytes=$Pipe.ReadFrame($Timeout,[uint32]262144)
    $json=[Text.Encoding]::UTF8.GetString($bytes)
    return (ConvertFrom-Json -InputObject $json)
}
function Start-H08PipeCase {
    $job=$null;$pipe=$null
    try{
        $job=[SpikeJob]::new()
        $pipe=$job.CreateSuspendedPipeFixture($node,$fixture,$session,$generation)
        Assert-H08 $pipe.IdentityStillOriginal 'pipe child original process HANDLE identity mismatch'
        Assert-H08 ($pipe.DiagnosticId -gt 0) 'pipe child diagnostic PID missing'
        Assert-H08 ($pipe.IsIn($job)) 'pipe child not in creation-time Job before resume'
        Assert-H08 $pipe.SentinelNotInherited 'unrelated inheritable sentinel handle leaked into child'
        try{
            [void]$pipe.ReadFrame([uint32]100,[uint32]262144)
            throw 'pipe child executed before explicit resume'
        }catch [System.TimeoutException]{
            # Expected: suspended child has not emitted the ready frame.
        }
        $pipe.Resume()
        $ready=Read-H08Message $pipe
        Assert-H08 ($ready.kind -eq 'ready' -and $ready.sessionId -eq $session -and $ready.generation -eq $generation) 'pipe child ready identity mismatch'
        Assert-H08 ([string]$ready.nodeVersion -match '^v\d+\.') 'Node runtime version missing from pipe handshake'
        $script:observedNodeVersion=[string]$ready.nodeVersion
        return [ordered]@{job=$job;pipe=$pipe;nodeVersion=[string]$ready.nodeVersion}
    }catch{
        if($pipe){try{$pipe.Dispose()}catch{}}
        if($job){try{$job.Dispose()}catch{}}
        throw
    }
}
function Close-H08PipeCase($Case){
    if($Case.pipe){try{$Case.pipe.Dispose()}catch{}}
    if($Case.job){try{$Case.job.Dispose()}catch{}}
}
function Invoke-H08PartialCoalesced {
    $c=$null
    try{
        $c=Start-H08PipeCase
        $one=New-H08Frame ([ordered]@{kind='echo';sessionId=$session;generation=$generation;seq=1;text='partial-header-and-body'})
        $two=New-H08Frame ([ordered]@{kind='echo';sessionId=$session;generation=$generation;seq=2;text='coalesced-second-frame'})
        $c.pipe.WriteBytes([byte[]]@($one[0],$one[1]))
        Start-Sleep -Milliseconds 25
        $c.pipe.WriteBytes([byte[]]@($one[2],$one[3],$one[4],$one[5]))
        Start-Sleep -Milliseconds 25
        $tail=New-Object byte[] (($one.Length-6)+$two.Length)
        [Array]::Copy($one,6,$tail,0,$one.Length-6)
        [Array]::Copy($two,0,$tail,$one.Length-6,$two.Length)
        $c.pipe.WriteBytes($tail)
        $a=Read-H08Message $c.pipe
        $b=Read-H08Message $c.pipe
        Assert-H08 ($a.kind -eq 'ack' -and $a.seq -eq 1 -and $a.text -eq 'partial-header-and-body') 'partial frame was not reconstructed'
        Assert-H08 ($b.kind -eq 'ack' -and $b.seq -eq 2 -and $b.text -eq 'coalesced-second-frame') 'coalesced frame was not separated'
        $c.pipe.WriteBytes((New-H08Frame ([ordered]@{kind='close';sessionId=$session;generation=$generation;seq=3})))
        $bye=Read-H08Message $c.pipe
        Assert-H08 ($bye.kind -eq 'bye') 'close acknowledgement missing'
        Assert-H08 ($c.pipe.WaitExit(5000) -and $c.pipe.ExitCode -eq 0) 'partial/coalesced fixture did not exit cleanly'
        [ordered]@{case='partial-header-body-and-coalesced-frames';pass=$true;creationJobMembership=$true;noPreResumeExecution=$true}
    }finally{if($c){Close-H08PipeCase $c}}
}
function Invoke-H08ExactControlBoundary {
    $c=$null
    try{
        $c=Start-H08PipeCase
        $frame=New-H08ExactControlFrame 1
        $c.pipe.WriteBytes($frame)
        $ack=Read-H08Message $c.pipe
        $prefix='{"kind":"echo","sessionId":"' + $session + '","generation":' + $generation + ',"seq":1,"text":"'
        $expectedTextLength=262144-[Text.Encoding]::UTF8.GetByteCount($prefix)-2
        Assert-H08 ($ack.kind -eq 'ack' -and $ack.seq -eq 1 -and $ack.text.Length -eq $expectedTextLength) 'exact 256 KiB control frame was not accepted'
        $c.pipe.WriteBytes((New-H08Frame ([ordered]@{kind='close';sessionId=$session;generation=$generation;seq=2})))
        $bye=Read-H08Message $c.pipe
        Assert-H08 ($bye.kind -eq 'bye') 'exact control boundary close missing'
        Assert-H08 ($c.pipe.WaitExit(5000) -and $c.pipe.ExitCode -eq 0) 'exact control boundary child did not exit cleanly'
        [ordered]@{case='exact-256KiB-control-frame-accepted';pass=$true;payloadBytes=262144}
    }finally{if($c){Close-H08PipeCase $c}}
}
function Invoke-H08ExactPtyBoundary {
    $c=$null
    try{
        $c=Start-H08PipeCase
        $c.pipe.WriteBytes((New-H08Frame ([ordered]@{kind='pty-data';sessionId=$session;generation=$generation;seq=1;text=('A'*4096)})))
        $ack=Read-H08Message $c.pipe
        Assert-H08 ($ack.kind -eq 'pty-ack' -and $ack.seq -eq 1) 'exact 4096-byte PTY frame was not accepted'
        $c.pipe.WriteBytes((New-H08Frame ([ordered]@{kind='close';sessionId=$session;generation=$generation;seq=2})))
        $bye=Read-H08Message $c.pipe
        Assert-H08 ($bye.kind -eq 'bye') 'exact PTY boundary close missing'
        Assert-H08 ($c.pipe.WaitExit(5000) -and $c.pipe.ExitCode -eq 0) 'exact PTY boundary child did not exit cleanly'
        [ordered]@{case='exact-4096-byte-pty-frame-accepted';pass=$true;payloadBytes=4096}
    }finally{if($c){Close-H08PipeCase $c}}
}
function Invoke-H08QueueByteLimit {
    $c=$null
    try{
        $c=Start-H08PipeCase
        $c.pipe.WriteBytes((New-H08Frame ([ordered]@{kind='queue-probe';sessionId=$session;generation=$generation;seq=1;count=33;frameBytes=8192})))
        for($i=1;$i -le 16;$i++){
            $payload=$c.pipe.ReadFrame([uint32]5000,[uint32]262144)
            Assert-H08 (($payload.Length+4) -eq 8192) "queue probe output $i was not exactly 8192 bytes"
            $message=ConvertFrom-Json -InputObject ([Text.Encoding]::UTF8.GetString($payload))
            Assert-H08 ($message.kind -eq 'pty-output' -and $message.seq -eq $i) "queue probe output $i missing or out of order"
        }
        $errorMessage=Read-H08Message $c.pipe
        Assert-H08 ($errorMessage.kind -eq 'error' -and $errorMessage.code -eq 'QUEUE_LIMIT_EXCEEDED') '128 KiB pending queue overflow was not rejected'
        Assert-H08 ($c.pipe.WaitExit(5000) -and $c.pipe.ExitCode -eq 10) 'queue byte-limit fixture wrong exit code'
        [ordered]@{case='128KiB-pending-output-queue-cap';pass=$true;maxPendingBytes=131072;frameBytes=8192;outstandingCredits=16;overflowRejected=$true}
    }finally{if($c){Close-H08PipeCase $c}}
}
function Invoke-H08ErrorCase([string]$Name,[byte[]]$Bytes,[string]$ExpectedCode,[uint32]$ExpectedExit){
    $c=$null
    try{
        $c=Start-H08PipeCase
        $c.pipe.WriteBytes($Bytes)
        $response=Read-H08Message $c.pipe
        Assert-H08 ($response.kind -eq 'error' -and $response.code -eq $ExpectedCode) "$Name expected $ExpectedCode"
        Assert-H08 ($c.pipe.WaitExit(5000) -and $c.pipe.ExitCode -eq $ExpectedExit) "$Name wrong exit code"
        [ordered]@{case=$Name;pass=$true;errorCode=$ExpectedCode;exitCode=$ExpectedExit}
    }finally{if($c){Close-H08PipeCase $c}}
}
function Invoke-H08Replay {
    $c=$null
    try{
        $c=Start-H08PipeCase
        $frame=New-H08Frame ([ordered]@{kind='echo';sessionId=$session;generation=$generation;seq=1;text='once'})
        $c.pipe.WriteBytes($frame)
        $ack=Read-H08Message $c.pipe
        Assert-H08 ($ack.kind -eq 'ack' -and $ack.seq -eq 1) 'first sequence not accepted'
        $c.pipe.WriteBytes($frame)
        $error=Read-H08Message $c.pipe
        Assert-H08 ($error.kind -eq 'error' -and $error.code -eq 'SEQUENCE_REPLAY') 'replayed sequence not rejected'
        Assert-H08 ($c.pipe.WaitExit(5000) -and $c.pipe.ExitCode -eq 6) 'replay fixture wrong exit code'
        [ordered]@{case='monotonic-sequence-replay';pass=$true;replayRejected=$true}
    }finally{if($c){Close-H08PipeCase $c}}
}
function Invoke-H08Backpressure {
    $c=$null
    try{
        $c=Start-H08PipeCase
        $c.pipe.WriteBytes((New-H08Frame ([ordered]@{kind='burst';sessionId=$session;generation=$generation;seq=1;count=17})))
        for($i=1;$i -le 16;$i++){
            $message=Read-H08Message $c.pipe
            Assert-H08 ($message.kind -eq 'pty-output' -and $message.seq -eq $i) "output credit frame $i missing or out of order"
        }
        $blocked=$false
        try{[void]$c.pipe.ReadFrame([uint32]150,[uint32]262144)}catch [System.TimeoutException]{$blocked=$true}
        Assert-H08 $blocked '17th output escaped the 16-credit window'
        $c.pipe.WriteBytes((New-H08Frame ([ordered]@{kind='credit';sessionId=$session;generation=$generation;seq=2;credits=1})))
        $seventeenth=Read-H08Message $c.pipe
        Assert-H08 ($seventeenth.kind -eq 'pty-output' -and $seventeenth.seq -eq 17) 'credit did not release queued 17th frame'
        $c.pipe.WriteBytes((New-H08Frame ([ordered]@{kind='close';sessionId=$session;generation=$generation;seq=3})))
        $bye=Read-H08Message $c.pipe
        Assert-H08 ($bye.kind -eq 'bye') 'backpressure fixture close missing'
        Assert-H08 ($c.pipe.WaitExit(5000) -and $c.pipe.ExitCode -eq 0) 'backpressure fixture did not exit cleanly'
        [ordered]@{case='16-credit-output-backpressure';pass=$true;maxOutstanding=16;queuedFrameReleasedAfterCredit=$true}
    }finally{if($c){Close-H08PipeCase $c}}
}
function Invoke-H08Disconnect {
    $c=$null
    try{
        $c=Start-H08PipeCase
        $c.pipe.CloseInput()
        $eof=Read-H08Message $c.pipe
        Assert-H08 ($eof.kind -eq 'eof') 'child did not observe parent pipe disconnect'
        Assert-H08 ($c.pipe.WaitExit(5000) -and $c.pipe.ExitCode -eq 0) 'disconnect fixture did not exit cleanly'
        [ordered]@{case='parent-input-disconnect';pass=$true;childObservedEOF=$true}
    }finally{if($c){Close-H08PipeCase $c}}
}
try{
    $environmentChars=[SpikeJob]::GetFixtureEnvironmentCharacterCount()
    Assert-H08 ($environmentChars -le 32767) 'minimal environment block exceeds Windows limit'
    $results.Add((Invoke-H08PartialCoalesced))
    $results.Add((Invoke-H08ExactControlBoundary))
    $results.Add((Invoke-H08ExactPtyBoundary))
    $results.Add((Invoke-H08ErrorCase 'oversized-control-frame' ([BitConverter]::GetBytes([uint32](262144+1))) 'FRAME_TOO_LARGE' 2))
    $badUtf8=Join-H08Bytes ([BitConverter]::GetBytes([uint32]2)) ([byte[]]@(0xC3,0x28))
    $results.Add((Invoke-H08ErrorCase 'invalid-utf8' $badUtf8 'INVALID_UTF8_OR_JSON' 3))
    $badJson=Join-H08Bytes ([BitConverter]::GetBytes([uint32]1)) ([Text.Encoding]::UTF8.GetBytes('{'))
    $results.Add((Invoke-H08ErrorCase 'malformed-json' $badJson 'INVALID_UTF8_OR_JSON' 3))
    $wrong=New-H08Frame ([ordered]@{kind='echo';sessionId='wrong-session';generation=$generation;seq=1;text='wrong'})
    $results.Add((Invoke-H08ErrorCase 'wrong-session-identity' $wrong 'IDENTITY_MISMATCH' 5))
    $wrongGeneration=New-H08Frame ([ordered]@{kind='echo';sessionId=$session;generation=($generation+1);seq=1;text='wrong-generation'})
    $results.Add((Invoke-H08ErrorCase 'wrong-generation-identity' $wrongGeneration 'IDENTITY_MISMATCH' 5))
    $results.Add((Invoke-H08Replay))
    $tooLarge=New-H08Frame ([ordered]@{kind='pty-data';sessionId=$session;generation=$generation;seq=1;text=('A'*4097)})
    $results.Add((Invoke-H08ErrorCase 'oversized-pty-frame' $tooLarge 'PTY_FRAME_TOO_LARGE' 7))
    $results.Add((Invoke-H08Backpressure))
    $results.Add((Invoke-H08QueueByteLimit))
    $results.Add((Invoke-H08Disconnect))
    $summary=[ordered]@{
        platform=$env:OS
        pointerSize=[IntPtr]::Size
        psVersion=$PSVersionTable.PSVersion.ToString()
        osVersion=[Environment]::OSVersion.Version.ToString()
        osBuild=[Environment]::OSVersion.Version.Build
        creatorRuntime='Node process via CreateProcessW'
        nodeVersion=$script:observedNodeVersion
        cases=@($results.ToArray())
        passed=$results.Count
        failed=0
        createProcessExtendedStartupInfo=$true
        jobListAttribute=$true
        handleListAttribute=$true
        inheritedHandles=@('stdin pipe','stdout pipe','NUL stderr')
        handleListEntryCount=3
        unrelatedHandleCanaryProbePerformed=$true
        canaryHandleInherited=$false
        environmentBlockCharacters=$environmentChars
        environmentBlockLimit=32767
        pendingOutputQueueLimitBytes=131072
        targetOpenedByPid=$false
        targetTerminatedByPid=$false
        privateNodeForkInternalsUsed=$false
    }
    $summary|ConvertTo-Json -Depth 8|Set-Content -LiteralPath (Join-Path $root 'summary.json') -Encoding UTF8
    Write-Output 'H08-RED-04A exact 256KiB/4096-byte frame boundaries PASS'
    Write-Output 'H08-RED-04A 128KiB pending queue, inheritable canary and environment bounds PASS'
    Write-Output 'H08 pipe protocol regression PASS'
    exit 0
}catch{
    $summary=[ordered]@{platform=$env:OS;pointerSize=[IntPtr]::Size;psVersion=$PSVersionTable.PSVersion.ToString();osVersion=[Environment]::OSVersion.Version.ToString();osBuild=[Environment]::OSVersion.Version.Build;cases=@($results.ToArray());passed=$results.Count;failed=1;error=$_.Exception.Message;stack=$_.ScriptStackTrace;targetOpenedByPid=$false;targetTerminatedByPid=$false;privateNodeForkInternalsUsed=$false}
    $summary|ConvertTo-Json -Depth 8|Set-Content -LiteralPath (Join-Path $root 'summary.json') -Encoding UTF8
    Write-Output "H08-RED-02 FAIL: $($_.Exception.Message)"
    exit 1
}
