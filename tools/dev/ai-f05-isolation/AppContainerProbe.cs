// PRE-C diagnostic only. Not a production launcher. Owned synthetic fixtures only.
using System;
using System.Text;
using System.Runtime.InteropServices;
using System.ComponentModel;
using System.IO;
using System.Threading.Tasks;
using System.Text.Json;
using Microsoft.Win32.SafeHandles;
public static class AppContainerProbe {
 [StructLayout(LayoutKind.Sequential)] struct SECURITY_ATTRIBUTES {
  public int nLength;public IntPtr lpSecurityDescriptor;
  [MarshalAs(UnmanagedType.Bool)]public bool bInheritHandle;
 }
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern IntPtr CreateFile(string name,uint access,uint share,ref SECURITY_ATTRIBUTES sa,uint disposition,uint flags,IntPtr template);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool CreatePipe(out IntPtr read,out IntPtr write,ref SECURITY_ATTRIBUTES sa,uint size);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool SetHandleInformation(IntPtr h,uint mask,uint flags);
 [StructLayout(LayoutKind.Sequential)] struct SECURITY_CAPABILITIES {
  public IntPtr AppContainerSid, Capabilities;
  public uint CapabilityCount, Reserved;
 }
 [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] struct STARTUPINFO {
  public int cb; public string lpReserved,lpDesktop,lpTitle;
  public int dwX,dwY,dwXSize,dwYSize,dwXCountChars,dwYCountChars,dwFillAttribute,dwFlags;
  public short wShowWindow,cbReserved2; public IntPtr lpReserved2,hStdInput,hStdOutput,hStdError;
 }
 [StructLayout(LayoutKind.Sequential)] struct STARTUPINFOEX { public STARTUPINFO StartupInfo;public IntPtr lpAttributeList; }
 [StructLayout(LayoutKind.Sequential)] struct PROCESS_INFORMATION { public IntPtr hProcess,hThread;public uint dwProcessId,dwThreadId; }
 [StructLayout(LayoutKind.Sequential)] struct BASIC_LIMIT {
  public long PerProcessUserTimeLimit,PerJobUserTimeLimit;
  public uint LimitFlags;public UIntPtr MinimumWorkingSetSize,MaximumWorkingSetSize;public uint ActiveProcessLimit;
  public UIntPtr Affinity; public uint PriorityClass,SchedulingClass;
 }
 [StructLayout(LayoutKind.Sequential)] struct IO_COUNTERS {
  public ulong ReadOperationCount,WriteOperationCount,OtherOperationCount,ReadTransferCount,WriteTransferCount,OtherTransferCount;
 }
 [StructLayout(LayoutKind.Sequential)] struct EXTENDED_LIMIT {
  public BASIC_LIMIT BasicLimitInformation;public IO_COUNTERS IoInfo;
  public UIntPtr ProcessMemoryLimit,JobMemoryLimit,PeakProcessMemoryUsed,PeakJobMemoryUsed;
 }
 [DllImport("userenv.dll",CharSet=CharSet.Unicode)] static extern int CreateAppContainerProfile(string name,string display,string description,IntPtr capabilities,uint count,out IntPtr sid);
 [DllImport("userenv.dll",CharSet=CharSet.Unicode)] static extern int DeleteAppContainerProfile(string name);
 [DllImport("advapi32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool ConvertSidToStringSid(IntPtr sid,out IntPtr text);
 [DllImport("advapi32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool ConvertStringSidToSid(string text,out IntPtr sid);
 [DllImport("advapi32.dll")] static extern IntPtr FreeSid(IntPtr sid);
 [DllImport("kernel32.dll")] static extern IntPtr LocalFree(IntPtr h);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool InitializeProcThreadAttributeList(IntPtr list,int count,int flags,ref IntPtr bytes);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool UpdateProcThreadAttribute(IntPtr list,uint flags,IntPtr attribute,IntPtr value,IntPtr size,IntPtr previous,IntPtr returned);
 [DllImport("kernel32.dll")] static extern void DeleteProcThreadAttributeList(IntPtr list);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool CreateProcess(string application,StringBuilder cmd,IntPtr pa,IntPtr ta,bool inherit,uint flags,IntPtr env,string cwd,ref STARTUPINFOEX si,out PROCESS_INFORMATION pi);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern IntPtr CreateJobObject(IntPtr attrs,string name);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool SetInformationJobObject(IntPtr job,int info,ref EXTENDED_LIMIT limit,uint size);
 [StructLayout(LayoutKind.Sequential)] struct BASIC_ACCOUNTING {
  public long TotalUserTime,TotalKernelTime,ThisPeriodTotalUserTime,ThisPeriodTotalKernelTime;
  public uint TotalPageFaultCount,TotalProcesses,ActiveProcesses,TotalTerminatedProcesses;
 }
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool QueryInformationJobObject(IntPtr job,int info,out BASIC_ACCOUNTING data,uint size,out uint returned);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool TerminateJobObject(IntPtr job,uint code);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool AssignProcessToJobObject(IntPtr job,IntPtr process);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool IsProcessInJob(IntPtr process,IntPtr job,out bool result);
 [DllImport("advapi32.dll",SetLastError=true)] static extern bool OpenProcessToken(IntPtr process,uint access,out IntPtr token);
 [DllImport("advapi32.dll",SetLastError=true)] static extern bool GetTokenInformation(IntPtr token,int cls,IntPtr data,uint len,out uint returned);
 [DllImport("advapi32.dll")] static extern bool EqualSid(IntPtr a,IntPtr b);
 [DllImport("kernel32.dll",SetLastError=true)] static extern uint ResumeThread(IntPtr thread);
 [DllImport("kernel32.dll",SetLastError=true)] static extern uint WaitForSingleObject(IntPtr handle,uint millis);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetExitCodeProcess(IntPtr process,out uint code);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool TerminateProcess(IntPtr process,uint code);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool CloseHandle(IntPtr handle);
 static void Check(bool value,string stage) { if(!value) throw new Win32Exception(Marshal.GetLastWin32Error(),stage); }
 public static string Create(string name) {
  IntPtr sid=IntPtr.Zero,text=IntPtr.Zero;
  int hr=CreateAppContainerProfile(name,name,"Disposable WeaveSpace isolation feasibility probe",IntPtr.Zero,0,out sid);
  if(hr!=0) Marshal.ThrowExceptionForHR(hr);
  try {Check(ConvertSidToStringSid(sid,out text),"ConvertSidToStringSid");return Marshal.PtrToStringUni(text);}
  finally {if(text!=IntPtr.Zero)LocalFree(text);if(sid!=IntPtr.Zero)FreeSid(sid);}
 }
 public static void Delete(string name) {int hr=DeleteAppContainerProfile(name);if(hr!=0)Marshal.ThrowExceptionForHR(hr);}
 static void VerifyToken(IntPtr process,IntPtr expected) {
  IntPtr token=IntPtr.Zero,buf=IntPtr.Zero;uint size=0;
  try {
   Check(OpenProcessToken(process,8,out token),"OpenProcessToken");
   buf=Marshal.AllocHGlobal(4);
   Check(GetTokenInformation(token,29,buf,4,out size),"TokenIsAppContainer");
   if(Marshal.ReadInt32(buf)!=1)throw new Exception("AppContainer token missing");
   Marshal.FreeHGlobal(buf);buf=IntPtr.Zero;
   GetTokenInformation(token,31,IntPtr.Zero,0,out size);
   if(size==0||size>4096)throw new Exception("AppContainer SID query size invalid");
   buf=Marshal.AllocHGlobal((int)size);
   Check(GetTokenInformation(token,31,buf,size,out size),"TokenAppContainerSid");
   if(!EqualSid(Marshal.ReadIntPtr(buf),expected))throw new Exception("AppContainer SID mismatch");
  }finally {if(buf!=IntPtr.Zero)Marshal.FreeHGlobal(buf);if(token!=IntPtr.Zero)CloseHandle(token);}
 }
 public static uint Run(string sidText,string exe,string cmd,string cwd,string environment,string diagnosticPath) {
  return RunBounded(sidText,exe,cmd,cwd,environment,diagnosticPath,1);
 }
 public static uint RunBounded(string sidText,string exe,string cmd,string cwd,string environment,string diagnosticPath,uint maxProcesses) {
  return RunCore(sidText,exe,cmd,cwd,environment,diagnosticPath,maxProcesses,null,null,null);
 }
 // Explicit synthetic one-request stdin, bounded stdout; no network or project access.
 public static uint RunHostIpc(string sidText,string exe,string cmd,string cwd,string environment,string diagnosticPath,string request,string replyPath) {
  if(request==null||Encoding.UTF8.GetByteCount(request)>4096||!request.EndsWith("\n"))throw new ArgumentException("diagnostic frame");
  return RunCore(sidText,exe,cmd,cwd,environment,diagnosticPath,1,request,replyPath,null);
 }
 // Diagnostic transcript: fixed trusted requests; wait for exact response before sending next.
 public static uint RunRpcProbe(string sidText,string exe,string cmd,string cwd,string environment,string diagnosticPath,string[] frames,string replyPath) {
  if(frames==null||frames.Length<1||frames.Length>8)throw new ArgumentException("diagnostic sequence limit");
  foreach(string frame in frames)if(frame==null||Encoding.UTF8.GetByteCount(frame)>4096||!frame.EndsWith("\n"))throw new ArgumentException("diagnostic frame");
  return RunCore(sidText,exe,cmd,cwd,environment,diagnosticPath,1,"",replyPath,frames);
 }
 static string ExchangeRpc(SafeFileHandle writer,SafeFileHandle reader,string[] frames,string replyPath) {
  var utf8=new UTF8Encoding(false,true);
  int bytes=0,lines=0;
  using(var input=new FileStream(writer,FileAccess.Write))
  using(var output=new FileStream(reader,FileAccess.Read))
  using(var log=new StreamWriter(replyPath,false,utf8)){
   log.AutoFlush=true;
   for(int i=0;i<frames.Length;i++){
    byte[] data=utf8.GetBytes(frames[i]);input.Write(data,0,data.Length);input.Flush();
    while(true){
     using(var line=new MemoryStream()){
      int b;
      while((b=output.ReadByte())!=-1&&b!=10){
       if(++bytes>1048576||line.Length>=131072)throw new Exception("RPC output limit");
       line.WriteByte((byte)b);
      }
      if(b==-1)throw new Exception("RPC ended before response "+(i+1));
      if(++lines>1024)throw new Exception("RPC frame count limit");
      string text=utf8.GetString(line.ToArray());log.WriteLine(text);
      using(var doc=JsonDocument.Parse(text)){
       var root=doc.RootElement;
       JsonElement version,id,method,result,error;
       if(root.ValueKind!=JsonValueKind.Object||!root.TryGetProperty("jsonrpc",out version)||version.GetString()!="2.0")throw new Exception("RPC version");
       if(root.TryGetProperty("method",out method)){
        if(root.TryGetProperty("id",out id))throw new Exception("runtime requested ungranted host action");
        continue;
       }
       if(!root.TryGetProperty("id",out id)||id.ValueKind!=JsonValueKind.Number||id.GetInt32()!=i+1)throw new Exception("unexpected RPC response id");
       if(root.TryGetProperty("error",out error))throw new Exception("RPC rejected at step "+(i+1));
       if(!root.TryGetProperty("result",out result))throw new Exception("RPC result missing");
       break;
      }
     }
    }
   }
   // Keep stdin open through shutdown response; close after accepted shutdown.
   return "scripted-rpc-complete";
  }
 }
 static uint RunCore(string sidText,string exe,string cmd,string cwd,string environment,string diagnosticPath,uint maxProcesses,string request,string replyPath,string[] frames) {
  if(maxProcesses!=1&&maxProcesses!=2)throw new ArgumentException("diagnostic job limit");
  bool ipc=request!=null;
  IntPtr parentIn=IntPtr.Zero,parentOut=IntPtr.Zero,childOut=IntPtr.Zero;
  Task<string> readTask=null;Task writeTask=null;

  IntPtr sid=IntPtr.Zero,list=IntPtr.Zero,cap=IntPtr.Zero,env=IntPtr.Zero,job=IntPtr.Zero,output=IntPtr.Zero,input=IntPtr.Zero,handleList=IntPtr.Zero;
  PROCESS_INFORMATION pi=new PROCESS_INFORMATION();bool initialized=false,exited=false,assigned=false;
  try {
   Check(ConvertStringSidToSid(sidText,out sid),"ConvertStringSidToSid");
   IntPtr bytes=IntPtr.Zero;InitializeProcThreadAttributeList(IntPtr.Zero,2,0,ref bytes);
   if(bytes.ToInt64()<=0||bytes.ToInt64()>1048576)throw new Exception("attribute list size invalid");
   list=Marshal.AllocHGlobal(bytes);Check(InitializeProcThreadAttributeList(list,2,0,ref bytes),"InitializeProcThreadAttributeList");initialized=true;
   var sc=new SECURITY_CAPABILITIES{AppContainerSid=sid,Capabilities=IntPtr.Zero,CapabilityCount=0,Reserved=0};
   cap=Marshal.AllocHGlobal(Marshal.SizeOf(sc));Marshal.StructureToPtr(sc,cap,false);
   Check(UpdateProcThreadAttribute(list,0,new IntPtr(0x00020009),cap,new IntPtr(Marshal.SizeOf(sc)),IntPtr.Zero,IntPtr.Zero),"SECURITY_CAPABILITIES");
   // Explicitly inherit only disposable diagnostic output and NUL input.
   // Never inherit Host handles, pipes, credentials or access to real files.
   var sa=new SECURITY_ATTRIBUTES{nLength=Marshal.SizeOf<SECURITY_ATTRIBUTES>(),bInheritHandle=true};
   output=CreateFile(diagnosticPath,0x40000000,1,ref sa,1,0x80,IntPtr.Zero);
   Check(output!=new IntPtr(-1),"Create diagnostic output");
   if(ipc){
    Check(CreatePipe(out input,out parentIn,ref sa,8192),"Create stdin pipe");
    Check(SetHandleInformation(parentIn,1,0),"parent stdin noninheritable");
    Check(CreatePipe(out parentOut,out childOut,ref sa,8192),"Create stdout pipe");
    Check(SetHandleInformation(parentOut,1,0),"parent stdout noninheritable");
   }else{
    input=CreateFile("NUL",0x80000000,3,ref sa,3,0x80,IntPtr.Zero);
    Check(input!=new IntPtr(-1),"Open diagnostic NUL");
   }
   int handles=ipc?3:2;
   handleList=Marshal.AllocHGlobal(handles*IntPtr.Size);
   Marshal.WriteIntPtr(handleList,0,input);Marshal.WriteIntPtr(handleList,IntPtr.Size,output);
   if(ipc)Marshal.WriteIntPtr(handleList,2*IntPtr.Size,childOut);
   Check(UpdateProcThreadAttribute(list,0,new IntPtr(0x00020002),handleList,new IntPtr(handles*IntPtr.Size),IntPtr.Zero,IntPtr.Zero),"HANDLE_LIST");
   job=CreateJobObject(IntPtr.Zero,null);Check(job!=IntPtr.Zero,"CreateJobObject");
   var limit=new EXTENDED_LIMIT();limit.BasicLimitInformation.LimitFlags=0x2008;limit.BasicLimitInformation.ActiveProcessLimit=maxProcesses;
   Check(SetInformationJobObject(job,9,ref limit,(uint)Marshal.SizeOf(limit)),"SetInformationJobObject");
   var si=new STARTUPINFOEX();si.StartupInfo.cb=Marshal.SizeOf(si);si.lpAttributeList=list;
   si.StartupInfo.dwFlags=0x100;si.StartupInfo.hStdInput=input;si.StartupInfo.hStdOutput=ipc?childOut:output;si.StartupInfo.hStdError=output;
   env=Marshal.StringToHGlobalUni(environment);
   // EXTENDED_STARTUPINFO_PRESENT | CREATE_SUSPENDED | CREATE_UNICODE_ENVIRONMENT | CREATE_NO_WINDOW
   Check(CreateProcess(exe,new StringBuilder(cmd),IntPtr.Zero,IntPtr.Zero,true,0x08080404,env,cwd,ref si,out pi),"CreateProcess AppContainer suspended");
   VerifyToken(pi.hProcess,sid);
   Check(AssignProcessToJobObject(job,pi.hProcess),"AssignProcessToJobObject");assigned=true;
   bool member;Check(IsProcessInJob(pi.hProcess,job,out member),"IsProcessInJob");if(!member)throw new Exception("job membership missing");
   if(ipc){
    CloseHandle(input);input=IntPtr.Zero;CloseHandle(childOut);childOut=IntPtr.Zero;
    var writer=new SafeFileHandle(parentIn,true);parentIn=IntPtr.Zero;
    var reader=new SafeFileHandle(parentOut,true);parentOut=IntPtr.Zero;
    if(frames!=null){
     writeTask=Task.CompletedTask;
     readTask=Task.Run(()=>ExchangeRpc(writer,reader,frames,replyPath));
    }else{
    writeTask=Task.Run(()=>{
     using(var stream=new FileStream(writer,FileAccess.Write)){
      byte[] data=Encoding.UTF8.GetBytes(request);stream.Write(data,0,data.Length);stream.Flush();
     }
    });
    readTask=Task.Run(()=>{
     using(var stream=new FileStream(reader,FileAccess.Read)){
      byte[] buf=new byte[4096];using(var memory=new MemoryStream()){
       int n;while((n=stream.Read(buf,0,buf.Length))>0){
        if(memory.Length+n>65536)throw new Exception("IPC output limit");
        memory.Write(buf,0,n);
       }
       return new UTF8Encoding(false,true).GetString(memory.ToArray());
      }
     }
    });
    }
   }
   if(ResumeThread(pi.hThread)==0xffffffff)Check(false,"ResumeThread");
   if(WaitForSingleObject(pi.hProcess,frames==null?30000u:90000u)!=0)throw new Exception("sandbox process timed out");
   exited=true;uint code;Check(GetExitCodeProcess(pi.hProcess,out code),"GetExitCodeProcess");
   if(ipc){
    if(!Task.WaitAll(new Task[]{writeTask,readTask},5000))throw new Exception("host IPC did not settle");
    if(frames==null)File.WriteAllText(replyPath,readTask.Result,new UTF8Encoding(false));
   }
   return code;
  }finally {
   // Preserve job accounting and prove descendant teardown, even after timeout.
   string cleanupError=null;
   if(assigned){
    BASIC_ACCOUNTING data;uint returned;
    try{
     Check(QueryInformationJobObject(job,1,out data,(uint)Marshal.SizeOf<BASIC_ACCOUNTING>(),out returned),"Query job before teardown");
     Console.WriteLine("JOB_BEFORE_TEARDOWN total="+data.TotalProcesses+" active="+data.ActiveProcesses);
     if(data.ActiveProcesses!=0)Check(TerminateJobObject(job,1),"TerminateJobObject");
     var watch=System.Diagnostics.Stopwatch.StartNew();
     do{
      Check(QueryInformationJobObject(job,1,out data,(uint)Marshal.SizeOf<BASIC_ACCOUNTING>(),out returned),"Query job after teardown");
      if(data.ActiveProcesses==0)break;
      System.Threading.Thread.Sleep(50);
     }while(watch.ElapsedMilliseconds<5000);
     Console.WriteLine("JOB_AFTER_TEARDOWN active="+data.ActiveProcesses);
     if(data.ActiveProcesses!=0)throw new Exception("job descendants not reaped");
    }catch(Exception e){cleanupError=e.Message;}
   }else if(pi.hProcess!=IntPtr.Zero&&!exited){
    TerminateProcess(pi.hProcess,1);WaitForSingleObject(pi.hProcess,5000);
   }
   if(job!=IntPtr.Zero)CloseHandle(job);
   if(parentIn!=IntPtr.Zero)CloseHandle(parentIn);
   if(parentOut!=IntPtr.Zero)CloseHandle(parentOut);
   if(childOut!=IntPtr.Zero)CloseHandle(childOut);
   if(ipc&&readTask!=null&&writeTask!=null){
    try{if(!Task.WaitAll(new Task[]{writeTask,readTask},5000)&&cleanupError==null)cleanupError="host pipe cleanup timeout";}
    catch(Exception){if(cleanupError==null)cleanupError="host pipe cleanup failed";}
   }
   if(pi.hThread!=IntPtr.Zero)CloseHandle(pi.hThread);if(pi.hProcess!=IntPtr.Zero)CloseHandle(pi.hProcess);
   if(initialized)DeleteProcThreadAttributeList(list);
   if(handleList!=IntPtr.Zero)Marshal.FreeHGlobal(handleList);
   if(output!=IntPtr.Zero&&output!=new IntPtr(-1))CloseHandle(output);
   if(input!=IntPtr.Zero&&input!=new IntPtr(-1))CloseHandle(input);
   if(list!=IntPtr.Zero)Marshal.FreeHGlobal(list);if(cap!=IntPtr.Zero)Marshal.FreeHGlobal(cap);
   if(env!=IntPtr.Zero)Marshal.FreeHGlobal(env);if(sid!=IntPtr.Zero)LocalFree(sid);
   if(cleanupError!=null)throw new Exception(cleanupError);
  }
 }
}
