// Test-only CreateProcessW pipe transport. The child receives only stdin,
// stdout and NUL stderr through PROC_THREAD_ATTRIBUTE_HANDLE_LIST.
using System;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public sealed partial class SpikeJob {
    [StructLayout(LayoutKind.Sequential)]
    struct PipeSecurityAttributes {
        public int length;
        public IntPtr securityDescriptor;
        public int inheritHandle;
    }
    [DllImport("kernel32.dll",SetLastError=true)]
    static extern bool CreatePipe(out IntPtr readPipe,out IntPtr writePipe,ref PipeSecurityAttributes attributes,uint size);
    [DllImport("kernel32.dll",SetLastError=true)]
    static extern bool SetHandleInformation(IntPtr handle,uint mask,uint flags);
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true,ExactSpelling=true)]
    static extern IntPtr CreateFileW(string name,uint access,uint share,ref PipeSecurityAttributes attributes,uint creation,uint flags,IntPtr template);
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true,ExactSpelling=true)]
    static extern IntPtr CreateEventW(ref PipeSecurityAttributes attributes,bool manualReset,bool initialState,string name);
    [DllImport("kernel32.dll",SetLastError=true)]
    static extern bool GetHandleInformation(IntPtr handle,out uint flags);
    [DllImport("kernel32.dll",SetLastError=true)]
    static extern bool ReadFile(IntPtr handle,byte[] buffer,uint count,out uint read,IntPtr overlapped);
    [DllImport("kernel32.dll",SetLastError=true)]
    static extern bool WriteFile(IntPtr handle,byte[] buffer,uint count,out uint written,IntPtr overlapped);
    [DllImport("kernel32.dll",SetLastError=true)]
    static extern bool PeekNamedPipe(IntPtr handle,IntPtr buffer,uint size,IntPtr bytesRead,out uint available,IntPtr left);
    public bool ContainsProcessHandle(IntPtr process) {
        RequireOpen();
        if(process==IntPtr.Zero)throw new ArgumentOutOfRangeException("process");
        return InJob(process,handle);
    }
    public SpikePipeFixture CreateSuspendedPipeFixture(string node,string script,string sessionId,uint generation) {
        RequireOpen();
        node=FixturePath(node);script=FixturePath(script);
        if(!String.Equals(Path.GetFileName(node),"node.exe",StringComparison.OrdinalIgnoreCase)||
           !String.Equals(Path.GetFileName(script),"pipe-frame-fixture.cjs",StringComparison.Ordinal)||
           !File.Exists(node)||!File.Exists(script)||String.IsNullOrWhiteSpace(sessionId)||
           sessionId.Length>128||generation==0)
            throw new ArgumentException("expected fixed Node pipe fixture and bounded identity");
        IntPtr childRead=IntPtr.Zero,parentWrite=IntPtr.Zero,parentRead=IntPtr.Zero,childWrite=IntPtr.Zero;
        IntPtr nul=IntPtr.Zero,sentinel=IntPtr.Zero,list=IntPtr.Zero,jobValues=IntPtr.Zero,handleValues=IntPtr.Zero,environment=IntPtr.Zero;
        bool initialized=false,transferred=false,createdOk=false;
        Created created=new Created();
        try {
            var sa=new PipeSecurityAttributes();
            sa.length=Marshal.SizeOf(typeof(PipeSecurityAttributes));
            sa.securityDescriptor=IntPtr.Zero;sa.inheritHandle=1;
            // Child stdin: childRead; parent writes through parentWrite.
            Require(CreatePipe(out childRead,out parentWrite,ref sa,0));
            // Child stdout: childWrite; parent reads through parentRead.
            Require(CreatePipe(out parentRead,out childWrite,ref sa,0));
            // Parent ends must never be inherited.
            Require(SetHandleInformation(parentWrite,1,0));
            Require(SetHandleInformation(parentRead,1,0));
            nul=CreateFileW("NUL",0x40000000,0x00000003,ref sa,3,0x00000080,IntPtr.Zero);
            if(nul==IntPtr.Zero||nul==new IntPtr(-1))throw new Win32Exception(Marshal.GetLastWin32Error());
            // Inheritable canary is deliberately excluded from HANDLE_LIST.
            sentinel=CreateEventW(ref sa,true,false,null);
            if(sentinel==IntPtr.Zero)throw new Win32Exception(Marshal.GetLastWin32Error());
            uint sentinelFlags;
            if(!GetHandleInformation(sentinel,out sentinelFlags)||(sentinelFlags&1)==0)
                throw new InvalidOperationException("sentinel canary is not inheritable");

            UIntPtr bytes=UIntPtr.Zero;
            bool sizing=InitializeProcThreadAttributeList(IntPtr.Zero,2,0,ref bytes);
            int error=Marshal.GetLastWin32Error();
            if(sizing||error!=122||bytes==UIntPtr.Zero)throw new Win32Exception(error);
            list=Marshal.AllocHGlobal(checked((int)bytes.ToUInt64()));
            Require(InitializeProcThreadAttributeList(list,2,0,ref bytes));initialized=true;

            jobValues=Marshal.AllocHGlobal(IntPtr.Size);
            Marshal.WriteIntPtr(jobValues,handle);
            Require(UpdateProcThreadAttribute(list,0,new UIntPtr(0x0002000D),jobValues,
                new UIntPtr((uint)IntPtr.Size),IntPtr.Zero,IntPtr.Zero));

            handleValues=Marshal.AllocHGlobal(IntPtr.Size*3);
            Marshal.WriteIntPtr(handleValues,0,childRead);
            Marshal.WriteIntPtr(handleValues,IntPtr.Size,childWrite);
            Marshal.WriteIntPtr(handleValues,IntPtr.Size*2,nul);
            // PROC_THREAD_ATTRIBUTE_HANDLE_LIST; all listed handles are inheritable.
            Require(UpdateProcThreadAttribute(list,0,new UIntPtr(0x00020002),handleValues,
                new UIntPtr((uint)(IntPtr.Size*3)),IntPtr.Zero,IntPtr.Zero));

            environment=FixtureEnvironment();
            var startup=new StartupEx();
            startup.info.cb=(uint)Marshal.SizeOf(typeof(StartupEx));
            startup.info.flags=0x00000100; // STARTF_USESTDHANDLES
            startup.info.input=childRead;
            startup.info.output=childWrite;
            startup.info.error=nul;
            startup.attributes=list;
            var command=new StringBuilder(Quote(node)+" "+Quote(script)+" "+Quote(sessionId)+" "+generation.ToString(System.Globalization.CultureInfo.InvariantCulture));
            uint flags=Suspended|UnicodeEnvironment|ExtendedStartup|NoWindow;
            Require(CreateProcessW(node,command,IntPtr.Zero,IntPtr.Zero,true,flags,environment,
                Path.GetDirectoryName(script),ref startup,out created));
            createdOk=true;

            // The parent must not retain child-side pipe handles or NUL.
            ClosePipeHandle(ref childRead);ClosePipeHandle(ref childWrite);ClosePipeHandle(ref nul);
            var fixture=new SpikePipeFixture(created.process,created.thread,parentRead,parentWrite,sentinel,created.pid);
            created.process=IntPtr.Zero;created.thread=IntPtr.Zero;
            parentRead=IntPtr.Zero;parentWrite=IntPtr.Zero;sentinel=IntPtr.Zero;transferred=true;
            return fixture;
        } finally {
            if(initialized)DeleteProcThreadAttributeList(list);
            if(jobValues!=IntPtr.Zero)Marshal.FreeHGlobal(jobValues);
            if(handleValues!=IntPtr.Zero)Marshal.FreeHGlobal(handleValues);
            if(list!=IntPtr.Zero)Marshal.FreeHGlobal(list);
            if(environment!=IntPtr.Zero)Marshal.FreeHGlobal(environment);
            ClosePipeHandle(ref childRead);ClosePipeHandle(ref childWrite);ClosePipeHandle(ref nul);ClosePipeHandle(ref sentinel);
            ClosePipeHandle(ref parentRead);ClosePipeHandle(ref parentWrite);
            if(createdOk&&!transferred){
                if(created.process!=IntPtr.Zero){
                    if(WaitForSingleObject(created.process,0)==WaitTimeout){
                        TerminateProcess(created.process,1);
                        WaitForSingleObject(created.process,5000);
                    }
                    CloseHandle(created.process);
                }
                if(created.thread!=IntPtr.Zero)CloseHandle(created.thread);
            }
        }
    }
    static void ClosePipeHandle(ref IntPtr handle) {
        if(handle!=IntPtr.Zero&&handle!=new IntPtr(-1)){CloseHandle(handle);handle=IntPtr.Zero;}
    }
}

public sealed class SpikePipeFixture : IDisposable {
    const uint WaitSignaled=0,WaitTimeout=258;
    IntPtr process,thread,readPipe,writePipe,sentinel;
    readonly uint originalPid;
    bool resumed;
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll",SetLastError=true)] static extern uint WaitForSingleObject(IntPtr handle,uint ms);
    [DllImport("kernel32.dll",SetLastError=true)] static extern uint ResumeThread(IntPtr thread);
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool TerminateProcess(IntPtr process,uint code);
    [DllImport("kernel32.dll",SetLastError=true)] static extern uint GetProcessId(IntPtr process);
    [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool DuplicateHandle(IntPtr sourceProcess,IntPtr sourceHandle,IntPtr targetProcess,out IntPtr targetHandle,uint access,bool inherit,uint options);
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool CompareObjectHandles(IntPtr first,IntPtr second);
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetHandleInformation(IntPtr handle,out uint flags);
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetExitCodeProcess(IntPtr process,out uint code);
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool ReadFile(IntPtr handle,byte[] buffer,uint count,out uint read,IntPtr overlapped);
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool WriteFile(IntPtr handle,byte[] buffer,uint count,out uint written,IntPtr overlapped);
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool PeekNamedPipe(IntPtr handle,IntPtr buffer,uint size,IntPtr bytesRead,out uint available,IntPtr left);
    public SpikePipeFixture(IntPtr process,IntPtr thread,IntPtr readPipe,IntPtr writePipe,IntPtr sentinel,uint pid) {
        if(process==IntPtr.Zero||thread==IntPtr.Zero||readPipe==IntPtr.Zero||writePipe==IntPtr.Zero||sentinel==IntPtr.Zero||pid==0)
            throw new ArgumentException("invalid pipe process fixture");
        this.process=process;this.thread=thread;this.readPipe=readPipe;this.writePipe=writePipe;this.sentinel=sentinel;originalPid=pid;
    }
    void RequireOpen(){if(process==IntPtr.Zero)throw new ObjectDisposedException("SpikePipeFixture");}
    public uint DiagnosticId {get{RequireOpen();return originalPid;}}
    public bool IdentityStillOriginal {get{RequireOpen();return GetProcessId(process)==originalPid;}}
    public bool SentinelNotInherited {
        get{
            RequireOpen();
            uint flags;
            if(!GetHandleInformation(sentinel,out flags)||(flags&1)==0)
                throw new InvalidOperationException("parent sentinel lost its inheritable flag");
            IntPtr duplicate=IntPtr.Zero;
            if(!DuplicateHandle(process,sentinel,GetCurrentProcess(),out duplicate,0,false,2)){
                int error=Marshal.GetLastWin32Error();
                if(error==6)return true; // ERROR_INVALID_HANDLE: child has no such inherited handle.
                throw new Win32Exception(error);
            }
            try{return !CompareObjectHandles(duplicate,sentinel);}
            finally{if(!CloseHandle(duplicate))throw new Win32Exception(Marshal.GetLastWin32Error());}
        }
    }
    public bool IsIn(SpikeJob job){RequireOpen();if(job==null)throw new ArgumentNullException("job");return job.ContainsProcessHandle(process);}
    public void Resume(){
        RequireOpen();
        if(resumed||thread==IntPtr.Zero||WaitForSingleObject(process,0)!=WaitTimeout||!IdentityStillOriginal)
            throw new InvalidOperationException("pipe fixture not eligible for resume");
        resumed=true;
        uint previous=ResumeThread(thread);
        if(previous==UInt32.MaxValue)throw new Win32Exception(Marshal.GetLastWin32Error());
        if(previous!=1)throw new InvalidOperationException("unexpected pipe fixture suspend count");
    }
    public void WriteBytes(byte[] bytes){
        RequireOpen();if(writePipe==IntPtr.Zero)throw new ObjectDisposedException("pipe input");
        if(bytes==null)throw new ArgumentNullException("bytes");
        int offset=0;
        while(offset<bytes.Length){
            int count=bytes.Length-offset;byte[] chunk=bytes;
            if(offset!=0){chunk=new byte[count];Buffer.BlockCopy(bytes,offset,chunk,0,count);}
            uint written;
            if(!WriteFile(writePipe,chunk,(uint)count,out written,IntPtr.Zero))throw new Win32Exception(Marshal.GetLastWin32Error());
            if(written==0)throw new EndOfStreamException("pipe write returned zero");
            offset+=(int)written;
        }
    }
    public byte[] ReadFrame(uint timeoutMs,uint maxFrameBytes){
        byte[] header=ReadExact(4,timeoutMs);
        uint length=BitConverter.ToUInt32(header,0);
        if(length==0||length>maxFrameBytes)throw new InvalidDataException("pipe frame length outside configured limit");
        return ReadExact(checked((int)length),timeoutMs);
    }
    byte[] ReadExact(int count,uint timeoutMs){
        RequireOpen();if(readPipe==IntPtr.Zero)throw new ObjectDisposedException("pipe output");
        var timer=Stopwatch.StartNew();var result=new byte[count];int offset=0;
        while(offset<count){
            uint available;
            if(!PeekNamedPipe(readPipe,IntPtr.Zero,0,IntPtr.Zero,out available,IntPtr.Zero)){
                int error=Marshal.GetLastWin32Error();
                if(error==109)throw new EndOfStreamException("child pipe closed");
                throw new Win32Exception(error);
            }
            if(available==0){
                uint state=WaitForSingleObject(process,0);
                if(state==WaitSignaled)throw new EndOfStreamException("child exited before frame completed");
                if(timer.ElapsedMilliseconds>=timeoutMs)throw new TimeoutException("pipe frame read deadline");
                Thread.Sleep(5);continue;
            }
            uint want=(uint)Math.Min(count-offset,(int)available);byte[] chunk=new byte[(int)want];uint got;
            if(!ReadFile(readPipe,chunk,want,out got,IntPtr.Zero))throw new Win32Exception(Marshal.GetLastWin32Error());
            if(got==0)throw new EndOfStreamException("pipe read returned zero");
            Buffer.BlockCopy(chunk,0,result,offset,(int)got);offset+=(int)got;
        }
        return result;
    }
    public void CloseInput(){
        if(writePipe!=IntPtr.Zero){IntPtr h=writePipe;writePipe=IntPtr.Zero;if(!CloseHandle(h))throw new Win32Exception(Marshal.GetLastWin32Error());}
    }
    public bool WaitExit(uint ms){
        RequireOpen();uint state=WaitForSingleObject(process,ms);
        if(state==WaitSignaled)return true;if(state==WaitTimeout)return false;
        throw new Win32Exception(Marshal.GetLastWin32Error());
    }
    public uint ExitCode {
        get{RequireOpen();uint code;if(!GetExitCodeProcess(process,out code))throw new Win32Exception(Marshal.GetLastWin32Error());return code;}
    }
    public void Dispose(){
        if(process==IntPtr.Zero&&thread==IntPtr.Zero&&readPipe==IntPtr.Zero&&writePipe==IntPtr.Zero&&sentinel==IntPtr.Zero)return;
        Exception failure=null;
        try{
            if(process!=IntPtr.Zero&&WaitForSingleObject(process,0)==WaitTimeout){
                bool requested=TerminateProcess(process,1);int error=Marshal.GetLastWin32Error();
                if(WaitForSingleObject(process,5000)!=WaitSignaled)throw new Win32Exception(requested?1460:error);
            }
        }catch(Exception e){failure=e;}
        ClosePipeHandle(ref writePipe,ref failure);ClosePipeHandle(ref readPipe,ref failure);ClosePipeHandle(ref sentinel,ref failure);
        ClosePipeHandle(ref thread,ref failure);ClosePipeHandle(ref process,ref failure);
        if(failure!=null)throw new InvalidOperationException("pipe fixture cleanup unconfirmed",failure);
    }
    static void ClosePipeHandle(ref IntPtr handle,ref Exception failure){
        if(handle==IntPtr.Zero)return;IntPtr h=handle;handle=IntPtr.Zero;
        if(!CloseHandle(h)&&failure==null)failure=new Win32Exception(Marshal.GetLastWin32Error());
    }
}
