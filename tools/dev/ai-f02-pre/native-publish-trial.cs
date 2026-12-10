// PRE test only, not a production capability. Same-volume, no replacement or copy flag.
using System;
using System.Runtime.InteropServices;
public static class WsAiPublishTrial {
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)]
 [return:MarshalAs(UnmanagedType.Bool)]
 static extern bool MoveFileExW(string source,string destination,uint flags);
 public static int Publish(string source,string destination) {
   return MoveFileExW(source,destination,8) ? 0 : Marshal.GetLastWin32Error();
 }
}
