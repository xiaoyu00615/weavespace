// Test-only Windows Job Object owner.
using System;
using System.ComponentModel;
using System.Diagnostics;
using System.Runtime.InteropServices;
public sealed partial class SpikeJob : IDisposable {
    [StructLayout(LayoutKind.Sequential)] struct Basic {
        public long ProcessTime, JobTime;
        public uint Flags;
        public UIntPtr MinWorkingSet, MaxWorkingSet;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint Priority, Scheduling;
    }
    [StructLayout(LayoutKind.Sequential)] struct Io {
        public ulong ReadOps, WriteOps, OtherOps, ReadBytes, WriteBytes, OtherBytes;
    }
    [StructLayout(LayoutKind.Sequential)] struct Extended {
        public Basic Basic; public Io Io;
        public UIntPtr ProcessMemory, JobMemory, PeakProcessMemory, PeakJobMemory;
    }
    [StructLayout(LayoutKind.Sequential)] struct Accounting {
        public long TotalUserTime, TotalKernelTime, ThisPeriodTotalUserTime, ThisPeriodTotalKernelTime;
        public uint TotalPageFaultCount, TotalProcesses, ActiveProcesses, TotalTerminatedProcesses;
    }
    [DllImport("kernel32.dll", SetLastError=true)] static extern IntPtr CreateJobObjectW(IntPtr a, IntPtr n);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool SetInformationJobObject(IntPtr h, int c, ref Extended info, uint len);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool AssignProcessToJobObject(IntPtr h, IntPtr p);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool IsProcessInJob(IntPtr p, IntPtr h, out bool result);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool QueryInformationJobObject(IntPtr h,int c,IntPtr info,uint len,out uint returned);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool QueryInformationJobObject(IntPtr h,int c,ref Accounting info,uint len,out uint returned);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool CloseHandle(IntPtr h);
    IntPtr handle;
    public SpikeJob() {
        handle=CreateJobObjectW(IntPtr.Zero, IntPtr.Zero);
        if(handle==IntPtr.Zero) throw new Win32Exception();
        var info=new Extended(); info.Basic.Flags=0x2000;
        if(!SetInformationJobObject(handle,9,ref info,(uint)Marshal.SizeOf<Extended>())) {
            int error=Marshal.GetLastWin32Error(); Dispose(); throw new Win32Exception(error);
        }
    }
    public void Assign(Process p) {
        if(handle==IntPtr.Zero) throw new ObjectDisposedException("SpikeJob");
        if(!AssignProcessToJobObject(handle,p.Handle)) throw new Win32Exception();
        if(!Contains(p)) throw new InvalidOperationException("worker not associated");
    }
    public bool Contains(Process p) {
        bool result;
        if(handle==IntPtr.Zero) throw new ObjectDisposedException("SpikeJob");
        if(!IsProcessInJob(p.Handle,handle,out result)) throw new Win32Exception();
        return result;
    }
    public uint GetActiveProcessCount() {
        if(handle==IntPtr.Zero) throw new ObjectDisposedException("SpikeJob");
        var info=new Accounting();uint returned;
        if(!QueryInformationJobObject(handle,1,ref info,(uint)Marshal.SizeOf<Accounting>(),out returned)) throw new Win32Exception();
        return info.ActiveProcesses;
    }
    public bool ContainsCurrentProcess() {
        if(handle==IntPtr.Zero) throw new ObjectDisposedException("SpikeJob");
        return InJob(GetCurrentProcess(),handle);
    }
    public long[] GetProcessIds() {
        if(handle==IntPtr.Zero) throw new ObjectDisposedException("SpikeJob");
        int capacity=64;
        while(true) {
            int bytes=8+capacity*IntPtr.Size;
            IntPtr buffer=Marshal.AllocHGlobal(bytes);
            try {
                uint returned;
                bool ok=QueryInformationJobObject(handle,3,buffer,(uint)bytes,out returned);
                int assigned=Marshal.ReadInt32(buffer,0);
                int count=Marshal.ReadInt32(buffer,4);
                if(!ok) {
                    int error=Marshal.GetLastWin32Error();
                    if(error==234 || error==122) { capacity=Math.Max(capacity*2,assigned); continue; }
                    throw new Win32Exception(error);
                }
                var ids=new long[count];
                for(int i=0;i<count;i++) ids[i]=Marshal.ReadIntPtr(buffer,8+i*IntPtr.Size).ToInt64();
                return ids;
            } finally { Marshal.FreeHGlobal(buffer); }
        }
    }
    public void Dispose() {
        if(handle!=IntPtr.Zero) { var h=handle; handle=IntPtr.Zero; if(!CloseHandle(h)) throw new Win32Exception(); }
    }
}
