// T5 gate 3 test-only probe: job membership questions without any new runtime dependency.
// IsProcessInJob(handle, NULL) tests whether the process is running under ANY job
// (Microsoft Learn, jobapi.h). IsProcessInJob never terminates or mutates anything.
using System;
using System.Runtime.InteropServices;

public static class T5Gate3JobProbe
{
    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool IsProcessInJob(IntPtr processHandle, IntPtr jobHandle, out bool result);

    [DllImport("kernel32.dll")]
    private static extern IntPtr GetCurrentProcess();

    public static bool SelfInAnyJob()
    {
        bool result;
        if (!IsProcessInJob(GetCurrentProcess(), IntPtr.Zero, out result))
            throw new InvalidOperationException("IsProcessInJob failed: " + Marshal.GetLastWin32Error());
        return result;
    }

    public static bool ProcessInAnyJob(IntPtr processHandle)
    {
        if (processHandle == IntPtr.Zero) throw new ArgumentException("process handle is required");
        bool result;
        if (!IsProcessInJob(processHandle, IntPtr.Zero, out result))
            throw new InvalidOperationException("IsProcessInJob failed: " + Marshal.GetLastWin32Error());
        return result;
    }
}
