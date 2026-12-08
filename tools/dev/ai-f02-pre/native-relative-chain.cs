using System;
using System.ComponentModel;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;
public static class WsAiDirectoryChain {
 [StructLayout(LayoutKind.Sequential)] struct IoStatus { public IntPtr Status; public UIntPtr Information; }
 [StructLayout(LayoutKind.Sequential)] struct UnicodeString { public ushort Length; public ushort MaximumLength; public IntPtr Buffer; }
 [StructLayout(LayoutKind.Sequential)] struct ObjectAttributes { public int Length; public IntPtr RootDirectory; public IntPtr ObjectName; public uint Attributes; public IntPtr SecurityDescriptor; public IntPtr SecurityQualityOfService; }
 [StructLayout(LayoutKind.Sequential)] struct Info { public uint Attributes; public System.Runtime.InteropServices.ComTypes.FILETIME Creation,Access,Write; public uint Volume,SizeHigh,SizeLow,Links,IndexHigh,IndexLow; }
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern SafeFileHandle CreateFileW(string path,uint access,uint share,IntPtr security,uint disposition,uint flags,IntPtr template);
 [DllImport("kernel32.dll",SetLastError=true)] [return:MarshalAs(UnmanagedType.Bool)] static extern bool GetFileInformationByHandle(SafeFileHandle h,out Info info);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern uint GetFinalPathNameByHandleW(SafeFileHandle h,StringBuilder path,uint length,uint flags);
 [DllImport("ntdll.dll")] static extern int NtCreateFile(out IntPtr handle,uint desiredAccess,ref ObjectAttributes attributes,out IoStatus io,IntPtr allocationSize,uint fileAttributes,uint shareAccess,uint disposition,uint options,IntPtr ea,uint eaLength);
 [DllImport("ntdll.dll")] static extern uint RtlNtStatusToDosError(int status);
 [DllImport("kernel32.dll",SetLastError=true)] [return:MarshalAs(UnmanagedType.Bool)] static extern bool CloseHandle(IntPtr h);
 const uint ACCESS_ANCESTOR=0x001000A1; // LIST_DIRECTORY | TRAVERSE | READ_ATTRIBUTES | SYNCHRONIZE
 const uint ACCESS_LEAF=0x001000A3; // above + ADD_FILE
 const uint SHARE_READ_WRITE=3; // deliberately no SHARE_DELETE
 const uint OPEN_EXISTING=3, BACKUP_AND_OPEN_REPARSE=0x02200000;
 const uint OBJ_CASE_INSENSITIVE=0x40, FILE_OPEN=1;
 const uint DIRECTORY_OPEN_OPTIONS=0x00200021; // DIRECTORY_FILE | OPEN_REPARSE_POINT | SYNCHRONOUS_IO_NONALERT
 static void NtCheck(int status){if(status<0)throw new Win32Exception(unchecked((int)RtlNtStatusToDosError(status)),"NTSTATUS 0x"+unchecked((uint)status).ToString("x8"));}
 static Info CheckDirectory(SafeFileHandle h,string expected){
  Info i;if(!GetFileInformationByHandle(h,out i))throw new Win32Exception(Marshal.GetLastWin32Error());
  if((i.Attributes&0x10)==0)throw new InvalidOperationException("component is not a directory");
  if((i.Attributes&0x400)!=0)throw new InvalidOperationException("reparse-point component rejected");
  string final=FinalPath(h);
  if(!String.Equals(final,expected,StringComparison.OrdinalIgnoreCase))throw new InvalidOperationException("handle final path differs from canonical component");
  return i;
 }
 static string FinalPath(SafeFileHandle h){
  var b=new StringBuilder(32768);uint n=GetFinalPathNameByHandleW(h,b,(uint)b.Capacity,0);
  if(n==0||n>=b.Capacity)throw new Win32Exception(Marshal.GetLastWin32Error());
  string p=b.ToString();
  if(p.StartsWith(@"\\?\UNC\",StringComparison.OrdinalIgnoreCase))throw new InvalidOperationException("UNC path rejected");
  if(p.StartsWith(@"\\?\",StringComparison.Ordinal))p=p.Substring(4);
  return p;
 }
 static void CheckComponent(string name){
  if(String.IsNullOrEmpty(name)||name=="."||name==".."||name.Length>255||
    name.IndexOfAny(new[]{'\\','/','\0',':'})>=0||
    !String.Equals(name,name.TrimEnd(' ','.'),StringComparison.Ordinal))
    throw new ArgumentException("one canonical path component required");
 }
 static SafeFileHandle OpenChild(SafeFileHandle parent,string name,string expected,bool leaf){
  CheckComponent(name);
  IntPtr text=Marshal.StringToHGlobalUni(name),up=IntPtr.Zero,raw=IntPtr.Zero;
  try{
   UnicodeString u=new UnicodeString{Length=(ushort)(name.Length*2),MaximumLength=(ushort)(name.Length*2+2),Buffer=text};
   up=Marshal.AllocHGlobal(Marshal.SizeOf<UnicodeString>());Marshal.StructureToPtr(u,up,false);
   ObjectAttributes oa=new ObjectAttributes{Length=Marshal.SizeOf<ObjectAttributes>(),RootDirectory=parent.DangerousGetHandle(),ObjectName=up,Attributes=OBJ_CASE_INSENSITIVE};
   IoStatus io;int status=NtCreateFile(out raw,leaf?ACCESS_LEAF:ACCESS_ANCESTOR,ref oa,out io,IntPtr.Zero,0x80,SHARE_READ_WRITE,FILE_OPEN,DIRECTORY_OPEN_OPTIONS,IntPtr.Zero,0);
   NtCheck(status);
   var h=new SafeFileHandle(raw,true);raw=IntPtr.Zero;
   try{CheckDirectory(h,expected);return h;}catch{h.Dispose();throw;}
  }finally{if(raw!=IntPtr.Zero)CloseHandle(raw);if(up!=IntPtr.Zero)Marshal.FreeHGlobal(up);if(text!=IntPtr.Zero)Marshal.FreeHGlobal(text);}
 }
 public static SafeFileHandle[] PinPath(string path){
  if(String.IsNullOrEmpty(path)||path.StartsWith(@"\\",StringComparison.Ordinal)||path.StartsWith(@"\\?\",StringComparison.Ordinal)||path.StartsWith(@"\\.\",StringComparison.Ordinal))throw new ArgumentException("only ordinary local DOS paths are accepted");
  string full=Path.GetFullPath(path);
  if(!String.Equals(full,path,StringComparison.OrdinalIgnoreCase))throw new ArgumentException("path must already be canonical");
  string root=Path.GetPathRoot(full);
  if(root==null||root.Length!=3||root[1]!=':'||root[2]!='\\')throw new ArgumentException("local drive-rooted path required");
  var handles=new List<SafeFileHandle>();
  try{
   var anchor=CreateFileW(root,ACCESS_ANCESTOR,SHARE_READ_WRITE,IntPtr.Zero,OPEN_EXISTING,BACKUP_AND_OPEN_REPARSE,IntPtr.Zero);
   if(anchor.IsInvalid){int e=Marshal.GetLastWin32Error();anchor.Dispose();throw new Win32Exception(e);}
   handles.Add(anchor);CheckDirectory(anchor,root);
   string rest=full.Substring(root.Length);
   if(rest.Length==0)return handles.ToArray();
   string[] parts=rest.Split('\\');
   string prefix=root;
   for(int i=0;i<parts.Length;i++){
    string part=parts[i];CheckComponent(part);
    prefix=Path.Combine(prefix,part);
    SafeFileHandle child=OpenChild(handles[handles.Count-1],part,prefix,i==parts.Length-1);
    handles.Add(child);
   }
   return handles.ToArray();
  }catch{for(int i=handles.Count-1;i>=0;i--)handles[i].Dispose();throw;}
 }
 public static string Identity(SafeFileHandle h){
  Info i;if(!GetFileInformationByHandle(h,out i))throw new Win32Exception(Marshal.GetLastWin32Error());
  return i.Volume.ToString("x8")+":"+i.IndexHigh.ToString("x8")+i.IndexLow.ToString("x8");
 }
 public static string Final(SafeFileHandle h){return FinalPath(h);}
}