// Test-only same-directory, handle-bound rename. No product API.
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;
public static class WsAiHandlePublishTrial {
 [StructLayout(LayoutKind.Sequential)]
 struct IoStatusBlock { public IntPtr Status; public UIntPtr Information; }
 [StructLayout(LayoutKind.Sequential)]
 struct Info {
  public uint Attributes;
  public System.Runtime.InteropServices.ComTypes.FILETIME Creation, Access, Write;
  public uint Volume, SizeHigh, SizeLow, Links, IndexHigh, IndexLow;
 }
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]
 static extern SafeFileHandle CreateFileW(string path,uint access,uint share,IntPtr security,uint disposition,uint flags,IntPtr template);
 [DllImport("kernel32.dll",SetLastError=true)]
 [return:MarshalAs(UnmanagedType.Bool)]
 static extern bool WriteFile(SafeFileHandle file,byte[] bytes,uint length,out uint written,IntPtr overlapped);
 [DllImport("kernel32.dll",SetLastError=true)]
 [return:MarshalAs(UnmanagedType.Bool)]
 static extern bool FlushFileBuffers(SafeFileHandle file);
 [DllImport("kernel32.dll",SetLastError=true)]
 [return:MarshalAs(UnmanagedType.Bool)]
 static extern bool GetFileInformationByHandle(SafeFileHandle file,out Info info);
 [DllImport("ntdll.dll")]
 static extern int NtSetInformationFile(SafeFileHandle file,out IoStatusBlock status,IntPtr info,uint length,int infoClass);
 [DllImport("ntdll.dll")]
 static extern uint RtlNtStatusToDosError(int status);
 static void Check(SafeFileHandle h,uint size) {
  Info i;
  if(!GetFileInformationByHandle(h,out i))throw new Win32Exception(Marshal.GetLastWin32Error());
  if((i.Attributes&0x410)!=0||i.Links!=1||i.SizeHigh!=0||i.SizeLow!=size)throw new InvalidOperationException("unexpected stage object");
 }
 public static SafeFileHandle Stage(string path,byte[] bytes) {
  if(bytes==null||bytes.Length==0||bytes.Length>4096)throw new ArgumentException("fixture byte bound");
  // GENERIC_WRITE | DELETE | FILE_READ_ATTRIBUTES, share none, CREATE_NEW,
  // WRITE_THROUGH | OPEN_REPARSE_POINT. Keep this handle through rename.
  var h=CreateFileW(path,0x40010080,0,IntPtr.Zero,1,0x80200000,IntPtr.Zero);
  if(h.IsInvalid){int e=Marshal.GetLastWin32Error();h.Dispose();throw new Win32Exception(e);}
  try{
   Check(h,0);
   uint n;if(!WriteFile(h,bytes,(uint)bytes.Length,out n,IntPtr.Zero))throw new Win32Exception(Marshal.GetLastWin32Error());
   if(n!=(uint)bytes.Length)throw new InvalidOperationException("short stage write");
   if(!FlushFileBuffers(h))throw new Win32Exception(Marshal.GetLastWin32Error());
   Check(h,n);return h;
  }catch{h.Dispose();throw;}
 }
 public static int Publish(SafeFileHandle h,int size) {
  Check(h,(uint)size);
  // FILE_RENAME_INFORMATION: ReplaceIfExists=FALSE, RootDirectory=NULL,
  // simple basename only => same parent of the already-open source object.
  byte[] name=Encoding.Unicode.GetBytes("revision-000001.json");
  int rootOffset=IntPtr.Size, lengthOffset=2*IntPtr.Size, nameOffset=lengthOffset+4;
  int len=nameOffset+name.Length;
  IntPtr info=Marshal.AllocHGlobal(len);
  try{
   Marshal.Copy(new byte[len],0,info,len);
   Marshal.WriteIntPtr(info,rootOffset,IntPtr.Zero);
   Marshal.WriteInt32(info,lengthOffset,name.Length);
   Marshal.Copy(name,0,IntPtr.Add(info,nameOffset),name.Length);
   IoStatusBlock ios;int status=NtSetInformationFile(h,out ios,info,(uint)len,10);
   Console.WriteLine("native-rename-status=0x"+unchecked((uint)status).ToString("x8"));
   if(status!=0)return unchecked((int)RtlNtStatusToDosError(status));
   Check(h,(uint)size);
   return 0;
  }finally{Marshal.FreeHGlobal(info);}
 }
}
