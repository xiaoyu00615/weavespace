// Test-only Windows handle sharing experiment. Never a product or agent API.
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
public static class WsAiDirectoryProbe {
 [StructLayout(LayoutKind.Sequential)]
 struct Info {
  public uint Attributes;
  public System.Runtime.InteropServices.ComTypes.FILETIME Creation, Access, Write;
  public uint Volume, SizeHigh, SizeLow, Links, IndexHigh, IndexLow;
 }
 [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
 static extern SafeFileHandle CreateFileW(string path,uint desired,uint share,IntPtr security,uint disposition,uint flags,IntPtr template);
 [DllImport("kernel32.dll",SetLastError=true)]
 [return:MarshalAs(UnmanagedType.Bool)]
 static extern bool GetFileInformationByHandle(SafeFileHandle h,out Info info);
 public static SafeFileHandle PinDirectory(string path) {
  // FILE_LIST_DIRECTORY|FILE_READ_ATTRIBUTES, FILE_SHARE_READ only, OPEN_EXISTING,
  // BACKUP_SEMANTICS|OPEN_REPARSE_POINT. No delete/write sharing; no backup privilege enabled.
  var h=CreateFileW(path,0x81,1,IntPtr.Zero,3,0x02200000,IntPtr.Zero);
  if(h.IsInvalid){int e=Marshal.GetLastWin32Error();h.Dispose();throw new Win32Exception(e);}
  try{
   Info i;
   if(!GetFileInformationByHandle(h,out i))throw new Win32Exception(Marshal.GetLastWin32Error());
   if((i.Attributes&0x10)==0||(i.Attributes&0x400)!=0)throw new InvalidOperationException("not an ordinary directory");
   return h;
  }catch{h.Dispose();throw;}
 }
 public static string Identity(SafeFileHandle h) {
  Info i;if(!GetFileInformationByHandle(h,out i))throw new Win32Exception(Marshal.GetLastWin32Error());
  return i.Volume.ToString("x8")+":"+i.IndexHigh.ToString("x8")+i.IndexLow.ToString("x8");
 }
}