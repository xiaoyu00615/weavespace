// Test-only Windows Job Object handle owner. No production dependency.
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Diagnostics;
public sealed class SpikeJob : IDisposable {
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
        public Basic Basic;
        public Io Io;
        public UIntPtr ProcessMemory, JobMemory, PeakProcessMemory, PeakJobMemory;
    }
    [DllImport("kernel32.dll", SetLastError=true)] static extern IntPtr CreateJobObjectW(IntPtr a, IntPtr n);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool SetInformationJobObject(IntPtr h, int c, ref Extended info, uint len);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool AssignProcessToJobObject(IntPtr h, IntPtr p);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool IsProcessInJob(IntPtr p, IntPtr h, out bool result);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool CloseHandle(IntPtr h);
    IntPtr handle;
    public SpikeJob() {
        handle=CreateJobObjectW(IntPtr.Zero, IntPtr.Zero);
        if(handle==IntPtr.Zero) throw new Win32Exception();
        var info=new Extended();
        info.Basic.Flags=0x2000; // KILL_ON_JOB_CLOSE, no breakaway flags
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
    public void Dispose() {
        if(handle!=IntPtr.Zero) {
            var h=handle; handle=IntPtr.Zero;
            if(!CloseHandle(h)) throw new Win32Exception();
        }
    }
}
