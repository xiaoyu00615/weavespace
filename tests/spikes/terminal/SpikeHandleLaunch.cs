// Test-only creation-time Job association. Reuses SpikeJob's existing
// non-inherited kill-on-close Job, membership query and close implementation.
using System;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

public sealed partial class SpikeJob {
    private SpikeJob(IntPtr existing){if(existing==IntPtr.Zero)throw new ArgumentOutOfRangeException("existing");handle=existing;}
    public static SpikeJob AttachExistingHandle(long existing){return new SpikeJob(new IntPtr(existing));}
    const uint Suspended=0x00000004, UnicodeEnvironment=0x00000400,
        ExtendedStartup=0x00080000, NoWindow=0x08000000, DetachedProcess=0x00000008;
    const uint WaitSignaled=0, WaitTimeout=258;
    [StructLayout(LayoutKind.Sequential)] struct Startup {
        public uint cb; public IntPtr reserved,desktop,title;
        public uint x,y,xSize,ySize,xChars,yChars,fill,flags;
        public ushort show,reserved2Bytes; public IntPtr reserved2,input,output,error;
    }
    [StructLayout(LayoutKind.Sequential)] struct StartupEx {
        public Startup info; public IntPtr attributes;
    }
    [StructLayout(LayoutKind.Sequential)] struct Created {
        public IntPtr process,thread; public uint pid,tid;
    }
    [DllImport("kernel32.dll",SetLastError=true)]
    static extern bool InitializeProcThreadAttributeList(IntPtr list,int count,uint flags,ref UIntPtr size);
    [DllImport("kernel32.dll",SetLastError=true)]
    static extern bool UpdateProcThreadAttribute(IntPtr list,uint flags,UIntPtr attribute,IntPtr value,UIntPtr bytes,IntPtr previous,IntPtr returned);
    [DllImport("kernel32.dll")] static extern void DeleteProcThreadAttributeList(IntPtr list);
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true,ExactSpelling=true)]
    static extern bool CreateProcessW(string application,StringBuilder command,IntPtr processAttributes,IntPtr threadAttributes,
        bool inherit,uint flags,IntPtr environment,string directory,ref StartupEx startup,out Created created);
    [DllImport("kernel32.dll",SetLastError=true)] static extern uint ResumeThread(IntPtr thread);
    [DllImport("kernel32.dll",SetLastError=true)] static extern uint WaitForSingleObject(IntPtr process,uint ms);
    [DllImport("kernel32.dll",SetLastError=true)] static extern uint GetProcessId(IntPtr process);
    [DllImport("kernel32.dll",SetLastError=true)] static extern IntPtr OpenProcess(uint access,bool inherit,uint pid);
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool DuplicateHandle(IntPtr sourceProcess,IntPtr sourceHandle,IntPtr targetProcess,out IntPtr targetHandle,uint access,bool inherit,uint options);
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool TerminateProcess(IntPtr process,uint code);
    [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
    static void Require(bool ok) { if(!ok)throw new Win32Exception(Marshal.GetLastWin32Error()); }
    static bool InJob(IntPtr process,IntPtr job) {bool yes;Require(IsProcessInJob(process,job,out yes));return yes;}
    public static bool CreatorInAnyJob(){return InJob(GetCurrentProcess(),IntPtr.Zero);}
    public void AssignCurrentProcess(){
        RequireOpen();Require(AssignProcessToJobObject(handle,GetCurrentProcess()));
        if(!ContainsCurrentProcess())throw new InvalidOperationException("creator not associated with cleanup Job");
    }
    public long DuplicateJobHandleTo(uint supervisorPid){
        RequireOpen();if(supervisorPid==0)throw new ArgumentOutOfRangeException("supervisorPid");
        IntPtr supervisor=OpenProcess(0x0040,false,supervisorPid);
        if(supervisor==IntPtr.Zero)throw new Win32Exception(Marshal.GetLastWin32Error());
        try{
            IntPtr remote;
            Require(DuplicateHandle(GetCurrentProcess(),handle,supervisor,out remote,0x0005,false,0));
            return remote.ToInt64();
        }finally{if(!CloseHandle(supervisor))throw new Win32Exception(Marshal.GetLastWin32Error());}
    }
    void RequireOpen(){if(handle==IntPtr.Zero)throw new ObjectDisposedException("SpikeJob");}
    static string FixturePath(string p){
        if(String.IsNullOrEmpty(p)||!Path.IsPathRooted(p)||p.IndexOf('"')>=0||p.IndexOf('\0')>=0)
            throw new ArgumentException("invalid fixture path");
        return Path.GetFullPath(p);
    }
    static string Quote(string p){
        if(String.IsNullOrEmpty(p)||p.IndexOf('"')>=0||p.IndexOf('\0')>=0)
            throw new ArgumentException("invalid fixture command argument");
        return "\""+p+"\"";
    }
    static string BuildFixtureCommandLine(string node,string script,string marker,bool exitAfterMarker,string childMarker){
        string command=childMarker==null
            ? Quote(node)+" "+Quote(script)+" "+Quote(marker)+(exitAfterMarker?" exit":" hold")
            : Quote(node)+" "+Quote(script)+" "+Quote(marker)+" "+Quote(childMarker)+" root";
        if(command.Length+1>32767)
            throw new ArgumentException("command line exceeds 32767 UTF-16 characters including NUL");
        return command;
    }
    public static int GetFixtureCommandLineCharacterCountForTest(string node,string script,string marker){
        return BuildFixtureCommandLine(node,script,marker,false,null).Length+1;
    }
    static string FixtureEnvironmentText(){
        var env=new StringBuilder();
        foreach(string key in new[]{"SystemRoot","TEMP","TMP","WINDIR"}){
            string value=Environment.GetEnvironmentVariable(key);
            if(!String.IsNullOrEmpty(value))env.Append(key).Append('=').Append(value).Append('\0');
        }
        env.Append('\0');
        string result=env.ToString();
        if(result.Length>32767)throw new InvalidOperationException("minimal environment block exceeds 32767 UTF-16 characters");
        return result;
    }
    public static int GetFixtureEnvironmentCharacterCount(){return FixtureEnvironmentText().Length;}
    static IntPtr FixtureEnvironment(){return Marshal.StringToHGlobalUni(FixtureEnvironmentText());}
    // Only the inert Node marker fixture. No shell, arbitrary argument list,
    // PID reopening, raw HANDLE export or fallback after attribute failure.
    public OwnedFixture CreateSuspendedFixture(string node,string script,string marker,bool exitAfterMarker,SpikeJob inner,SpikeJob parent=null,bool detached=false){
        return CreateSuspendedFixtureCore(node,script,marker,exitAfterMarker,inner,parent,true,detached,null);
    }
    // Test-only fixed process-tree fixture. The root Node process starts one
    // fixed inert Node child; both inherit the same outer/inner Job chain.
    public OwnedFixture CreateSuspendedTreeFixture(string node,string script,string rootMarker,string childMarker){
        return CreateSuspendedFixtureCore(node,script,rootMarker,false,null,null,true,false,childMarker);
    }
    // Test-only old ordering control: create suspended outside this Job, then let
    // the creator die before it can call AssignProcessToJobObject.
    public OwnedFixture CreateSuspendedUnassignedFixture(string node,string script,string marker,bool exitAfterMarker,bool detached=true){
        return CreateSuspendedFixtureCore(node,script,marker,exitAfterMarker,null,null,false,detached,null);
    }
    private OwnedFixture CreateSuspendedFixtureCore(string node,string script,string marker,bool exitAfterMarker,
        SpikeJob inner,SpikeJob parent,bool assignJobs,bool detached,string childMarker=null){
        RequireOpen();
        if(assignJobs){
            if(inner!=null){inner.RequireOpen();if(Object.ReferenceEquals(this,inner))throw new ArgumentException("duplicate Job");}
            if(parent!=null){parent.RequireOpen();if(Object.ReferenceEquals(parent,this)||Object.ReferenceEquals(parent,inner))throw new ArgumentException("duplicate parent Job");}
        }else if(inner!=null||parent!=null)throw new ArgumentException("unassigned control cannot include Job list");
        node=FixturePath(node);script=FixturePath(script);marker=FixturePath(marker);
        if(!String.Equals(Path.GetFileName(node),"node.exe",StringComparison.OrdinalIgnoreCase)||!File.Exists(node))
            throw new ArgumentException("expected owned Node executable");
        if(childMarker==null){
            if(!String.Equals(Path.GetFileName(script),"handle-marker-fixture.cjs",StringComparison.Ordinal)||
               !File.Exists(script)||File.Exists(marker)||!Directory.Exists(Path.GetDirectoryName(marker)))
                throw new ArgumentException("expected owned inert marker fixture");
        }else{
            childMarker=FixturePath(childMarker);
            if(!String.Equals(Path.GetFileName(script),"handle-tree-marker-fixture.cjs",StringComparison.Ordinal)||
               !File.Exists(script)||File.Exists(marker)||File.Exists(childMarker)||
               String.Equals(marker,childMarker,StringComparison.OrdinalIgnoreCase)||
               !Directory.Exists(Path.GetDirectoryName(marker))||
               !Directory.Exists(Path.GetDirectoryName(childMarker)))
                throw new ArgumentException("expected owned fixed process-tree fixture");
        }
        IntPtr list=IntPtr.Zero,values=IntPtr.Zero,environment=IntPtr.Zero;bool initialized=false;
        try{
            if(assignJobs){
                UIntPtr bytes=UIntPtr.Zero;
                bool sizing=InitializeProcThreadAttributeList(IntPtr.Zero,1,0,ref bytes);
                int error=Marshal.GetLastWin32Error();
                if(sizing||error!=122||bytes==UIntPtr.Zero)throw new Win32Exception(error);
                list=Marshal.AllocHGlobal(checked((int)bytes.ToUInt64()));
                Require(InitializeProcThreadAttributeList(list,1,0,ref bytes));initialized=true;
                int count=1+(inner==null?0:1)+(parent==null?0:1);
                values=Marshal.AllocHGlobal(IntPtr.Size*count);
                int index=0;
                if(parent!=null)Marshal.WriteIntPtr(values,IntPtr.Size*index++,parent.handle);
                Marshal.WriteIntPtr(values,IntPtr.Size*index++,handle);
                if(inner!=null)Marshal.WriteIntPtr(values,IntPtr.Size*index++,inner.handle);
                // PROC_THREAD_ATTRIBUTE_JOB_LIST; ordered handles remain alive through deletion.
                Require(UpdateProcThreadAttribute(list,0,new UIntPtr(0x0002000D),values,
                    new UIntPtr((uint)(IntPtr.Size*count)),IntPtr.Zero,IntPtr.Zero));
            }
            environment=FixtureEnvironment();
            var startup=new StartupEx();
            startup.info.cb=(uint)(assignJobs?Marshal.SizeOf(typeof(StartupEx)):Marshal.SizeOf(typeof(Startup)));
            startup.attributes=list;
            var command=new StringBuilder(BuildFixtureCommandLine(node,script,marker,exitAfterMarker,childMarker));
            Created created;
            uint flags=Suspended|UnicodeEnvironment|NoWindow|(detached?DetachedProcess:0);
            if(assignJobs)flags|=ExtendedStartup;
            Require(CreateProcessW(node,command,IntPtr.Zero,IntPtr.Zero,false,flags,environment,
                Path.GetDirectoryName(marker),ref startup,out created));
            var owned=new OwnedFixture(assignJobs?(parent??this):this,
                assignJobs?(parent!=null?this:inner):null,
                assignJobs&&parent!=null?inner:null,created.process,created.thread,created.pid);
            try{
                bool membership=assignJobs
                    ? owned.IsIn(this)&&(inner==null||owned.IsIn(inner))&&(parent==null||owned.IsIn(parent))
                    : !owned.IsIn(this);
                if(!owned.IdentityStillOriginal||!membership||owned.WaitExited(0))
                    throw new InvalidOperationException("creation identity or expected Job membership missing");
                return owned;
            }catch{owned.Dispose();throw;}
        }finally{
            if(initialized)DeleteProcThreadAttributeList(list);
            if(values!=IntPtr.Zero)Marshal.FreeHGlobal(values);
            if(list!=IntPtr.Zero)Marshal.FreeHGlobal(list);
            if(environment!=IntPtr.Zero)Marshal.FreeHGlobal(environment);
        }
    }
    public sealed class OwnedFixture : IDisposable {
        readonly SpikeJob first,second,third; readonly uint originalId;
        IntPtr process,thread; bool resumed;
        internal OwnedFixture(SpikeJob first,SpikeJob second,SpikeJob third,IntPtr process,IntPtr thread,uint pid){
            this.first=first;this.second=second;this.third=third;this.process=process;this.thread=thread;originalId=pid;
        }
        void RequireProcess(){if(process==IntPtr.Zero)throw new ObjectDisposedException("OwnedFixture");}
        public bool IdentityStillOriginal {get{RequireProcess();return originalId!=0&&GetProcessId(process)==originalId;}}
        // Numeric ID is diagnostic only; never accepted as a lookup/kill target.
        public uint DiagnosticId {get{RequireProcess();return originalId;}}
        public bool IsIn(SpikeJob job){RequireProcess();job.RequireOpen();return InJob(process,job.handle);}
        public bool WaitExited(uint ms){
            RequireProcess();uint state=WaitForSingleObject(process,ms);
            if(state==WaitSignaled)return true;if(state==WaitTimeout)return false;
            throw new Win32Exception(Marshal.GetLastWin32Error());
        }
        // Test-only: duplicate the original process HANDLE into a supervisor.
        // The target process itself is never reopened by PID.
        public long DuplicateProcessHandleTo(uint supervisorPid){
            RequireProcess();if(supervisorPid==0)throw new ArgumentOutOfRangeException("supervisorPid");
            IntPtr supervisor=OpenProcess(0x0040,false,supervisorPid);
            if(supervisor==IntPtr.Zero)throw new Win32Exception(Marshal.GetLastWin32Error());
            try{
                IntPtr remote;
                Require(DuplicateHandle(GetCurrentProcess(),process,supervisor,out remote,0x00101001,false,0));
                return remote.ToInt64();
            }finally{if(!CloseHandle(supervisor))throw new Win32Exception(Marshal.GetLastWin32Error());}
        }
        public void AssignTo(SpikeJob job){
            RequireProcess();if(job==null)throw new ArgumentNullException("job");job.RequireOpen();
            Require(AssignProcessToJobObject(job.handle,process));
            if(!IsIn(job))throw new InvalidOperationException("original-handle Job assignment not observed");
        }
        public void Resume(){
            RequireProcess();
            if(resumed||thread==IntPtr.Zero||WaitExited(0)||!IdentityStillOriginal||
               !IsIn(first)||(second!=null&&!IsIn(second))||(third!=null&&!IsIn(third)))throw new InvalidOperationException("fixture not eligible for resume");
            // Consume resume permission before the call; no retry on ambiguous failure.
            resumed=true;
            uint previous=ResumeThread(thread);
            if(previous==UInt32.MaxValue)throw new Win32Exception(Marshal.GetLastWin32Error());
            if(previous!=1)throw new InvalidOperationException("unexpected suspend count");
        }
        public void Dispose(){
            if(process==IntPtr.Zero&&thread==IntPtr.Zero)return;
            Exception failure=null;
            try{
                if(process!=IntPtr.Zero&&!WaitExited(0)){
                    bool requested=TerminateProcess(process,1);
                    int error=Marshal.GetLastWin32Error();
                    if(!WaitExited(5000))throw new Win32Exception(requested?1460:error);
                }
            }catch(Exception e){failure=e;}
            // Each original handle is consumed once, even if CloseHandle fails.
            IntPtr t=thread,p=process;thread=IntPtr.Zero;process=IntPtr.Zero;
            if(t!=IntPtr.Zero&&!CloseHandle(t)&&failure==null)failure=new Win32Exception(Marshal.GetLastWin32Error());
            if(p!=IntPtr.Zero&&!CloseHandle(p)&&failure==null)failure=new Win32Exception(Marshal.GetLastWin32Error());
            if(failure!=null)throw new InvalidOperationException("owned fixture cleanup unconfirmed",failure);
        }
    }
}

public static class SpikeHandleSupervisor {
    [StructLayout(LayoutKind.Sequential)] struct Accounting {
        public long TotalUserTime, TotalKernelTime, ThisPeriodTotalUserTime, ThisPeriodTotalKernelTime;
        public uint TotalPageFaultCount, TotalProcesses, ActiveProcesses, TotalTerminatedProcesses;
    }
    [DllImport("kernel32.dll",SetLastError=true)] static extern uint WaitForSingleObject(IntPtr handle,uint ms);
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool TerminateProcess(IntPtr process,uint code);
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll",SetLastError=true)] static extern uint GetProcessId(IntPtr process);
    [DllImport("kernel32.dll",SetLastError=true)] static extern bool QueryInformationJobObject(IntPtr h,int c,ref Accounting info,uint len,out uint returned);
    public static bool WaitSignaled(long remoteHandle,uint ms){
        if(remoteHandle==0)throw new ArgumentOutOfRangeException("remoteHandle");
        uint state=WaitForSingleObject(new IntPtr(remoteHandle),ms);
        if(state==0)return true;if(state==258)return false;
        throw new Win32Exception(Marshal.GetLastWin32Error());
    }
    public static uint GetProcessIdFromOriginalHandle(long remoteHandle){
        if(remoteHandle==0)throw new ArgumentOutOfRangeException("remoteHandle");
        uint pid=GetProcessId(new IntPtr(remoteHandle));
        if(pid==0)throw new Win32Exception(Marshal.GetLastWin32Error());
        return pid;
    }
    public static uint GetJobActiveProcessCount(long remoteHandle){
        if(remoteHandle==0)throw new ArgumentOutOfRangeException("remoteHandle");
        var info=new Accounting();uint returned;
        if(!QueryInformationJobObject(new IntPtr(remoteHandle),1,ref info,(uint)Marshal.SizeOf<Accounting>(),out returned))
            throw new Win32Exception(Marshal.GetLastWin32Error());
        return info.ActiveProcesses;
    }
    public static void Terminate(long remoteHandle,uint code){
        if(remoteHandle==0||!TerminateProcess(new IntPtr(remoteHandle),code))throw new Win32Exception(Marshal.GetLastWin32Error());
    }
    public static void Close(long remoteHandle){
        if(remoteHandle==0||!CloseHandle(new IntPtr(remoteHandle)))throw new Win32Exception(Marshal.GetLastWin32Error());
    }
}
