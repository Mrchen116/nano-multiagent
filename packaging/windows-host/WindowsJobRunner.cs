// Minimal zero-dependency Windows Job Object wrapper for external CLI workers (.NET 4.x / C# 5.0).
// Compiles with inbox csc.exe (/target:exe /platform:x64 /optimize+ /codepage:65001 /r:System.Web.Extensions.dll).
// Never writes to stdout (reserved for child NDJSON protocol); fatal wrapper errors go to UTF-8 stderr only.

using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;

internal static class WindowsJobRunner {
    private const uint JOB_OBJECT_LIMIT_BREAKAWAY_OK = 0x0800;
    private const uint JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x2000;
    private const uint STARTF_USESTDHANDLES = 0x00000100;
    private const uint CREATE_SUSPENDED = 0x00000004;
    private const uint CREATE_UNICODE_ENVIRONMENT = 0x00000400;
    private const uint CREATE_NO_WINDOW = 0x08000000;
    private const uint PROCESS_PARENT_WATCH_ACCESS = 0x00101000; // SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION
    private const uint WAIT_OBJECT_0 = 0x00000000;
    private const uint WAIT_TIMEOUT = 0x00000102;
    private const uint INFINITE = 0xFFFFFFFF;
    private const int STD_INPUT_HANDLE = -10;
    private const int STD_OUTPUT_HANDLE = -11;
    private const int STD_ERROR_HANDLE = -12;
    private const int JOB_DRAIN_TIMEOUT_MS = 3000;
    private const int JOB_DRAIN_POLL_MS = 25;

    public static int Main(string[] args) {
        IntPtr hParent = IntPtr.Zero;
        IntPtr hStartupJob = IntPtr.Zero;
        IntPtr hJob = IntPtr.Zero;
        IntPtr hChildProcess = IntPtr.Zero;
        IntPtr hChildThread = IntPtr.Zero;

        try {
            string envKey = ParseSpecEnvArg(args);
            string rawSpec = Environment.GetEnvironmentVariable(envKey);
            // Strip the internal spec variable immediately so the wrapped child never inherits it.
            Environment.SetEnvironmentVariable(envKey, null);
            if (string.IsNullOrEmpty(rawSpec)) {
                return Fail("Missing job runner spec in environment variable: " + envKey);
            }

            var serializer = new JavaScriptSerializer();
            serializer.MaxJsonLength = 1024 * 1024;
            var spec = serializer.DeserializeObject(rawSpec) as Dictionary<string, object>;
            if (spec == null) {
                return Fail("Invalid JSON job runner spec");
            }

            string commandLine = ReadOptionalString(spec, "commandLine");
            if (string.IsNullOrEmpty(commandLine)) {
                return Fail("Job runner spec missing commandLine");
            }
            string application = ReadOptionalString(spec, "application");
            int parentPid = ReadOptionalInt(spec, "parentPid");

            // Verify parent process BEFORE spawning the child so parent PID reuse cannot leak an orphan tree.
            if (parentPid > 0) {
                hParent = OpenProcess(PROCESS_PARENT_WATCH_ACCESS, false, parentPid);
                if (hParent == IntPtr.Zero) {
                    return Fail("Parent process is no longer accessible: " + parentPid);
                }
                if (WaitForSingleObject(hParent, 0) != WAIT_TIMEOUT) {
                    return Fail("Parent process already exited: " + parentPid);
                }
                ulong parentCreated;
                ulong selfCreated;
                if (!TryGetCreationTime(hParent, out parentCreated) ||
                    !TryGetCreationTime(GetCurrentProcess(), out selfCreated) ||
                    parentCreated > selfCreated) {
                    return Fail("Parent process identity mismatch (possible PID reuse): " + parentPid);
                }
            }

            // Place the runner itself in a temporary startup Job Object BEFORE CreateProcess so the
            // suspended child atomically inherits KILL_ON_JOB_CLOSE from birth. If taskkill /t /f kills
            // this wrapper between CreateProcess and AssignProcessToJobObject(hJob, hChildProcess), the
            // kernel closes hStartupJob and immediately reaps the suspended child instead of leaking its
            // inherited stdio pipes.
            hStartupJob = CreateJobObject(IntPtr.Zero, null);
            Check(hStartupJob != IntPtr.Zero, "CreateJobObject(startup)");
            var startupLimits = new ExtendedLimits();
            startupLimits.Basic.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_BREAKAWAY_OK;
            Check(SetInformationJobObject(hStartupJob, 9, ref startupLimits, Marshal.SizeOf(startupLimits)), "SetInformationJobObject(startup)");
            Check(AssignProcessToJobObject(hStartupJob, GetCurrentProcess()), "AssignProcessToJobObject(startup)");

            // Create the child-only Job Object (nested under hStartupJob on Windows 8+) with
            // KILL_ON_JOB_CLOSE | BREAKAWAY_OK so TerminateAndDrainJob can drain the child tree
            // without prematurely terminating this wrapper process.
            hJob = CreateJobObject(IntPtr.Zero, null);
            Check(hJob != IntPtr.Zero, "CreateJobObject");

            var limits = new ExtendedLimits();
            limits.Basic.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_BREAKAWAY_OK;
            Check(SetInformationJobObject(hJob, 9, ref limits, Marshal.SizeOf(limits)), "SetInformationJobObject");

            var startup = new Startup();
            startup.Size = Marshal.SizeOf(typeof(Startup));
            startup.Flags = (int)STARTF_USESTDHANDLES;
            startup.Input = GetStdHandle(STD_INPUT_HANDLE);
            startup.Output = GetStdHandle(STD_OUTPUT_HANDLE);
            startup.Error = GetStdHandle(STD_ERROR_HANDLE);

            // Only pass lpApplicationName when rooted and present on disk so extensionless paths
            // (e.g. C:\Tools\node) still resolve via CreateProcessW's quoted commandLine search.
            string appName = null;
            if (!string.IsNullOrEmpty(application) && Path.IsPathRooted(application) && File.Exists(application)) {
                appName = application;
            }

            var cmdBuilder = new StringBuilder(commandLine);
            ProcessInfo pi;
            uint creationFlags = CREATE_SUSPENDED | CREATE_UNICODE_ENVIRONMENT | CREATE_NO_WINDOW;
            Check(
                CreateProcess(
                    appName,
                    cmdBuilder,
                    IntPtr.Zero,
                    IntPtr.Zero,
                    true,
                    creationFlags,
                    IntPtr.Zero,
                    null,
                    ref startup,
                    out pi),
                "CreateProcess");
            hChildProcess = pi.Process;
            hChildThread = pi.Thread;

            // Attach the suspended process to the child-only Job BEFORE resuming its first instruction,
            // then disarm hStartupJob explicitly so a failed disarm reports a diagnosable Win32 error
            // before finally closes the startup handle (which would otherwise kill both processes silently).
            if (!AssignProcessToJobObject(hJob, hChildProcess)) {
                int assignErr = Marshal.GetLastWin32Error();
                TerminateProcess(hChildProcess, 1);
                throw new Win32Exception(assignErr, "AssignProcessToJobObject failed");
            }
            var releaseStartup = new ExtendedLimits();
            releaseStartup.Basic.LimitFlags = JOB_OBJECT_LIMIT_BREAKAWAY_OK;
            if (!SetInformationJobObject(hStartupJob, 9, ref releaseStartup, Marshal.SizeOf(releaseStartup))) {
                int releaseErr = Marshal.GetLastWin32Error();
                TerminateAndDrainJob(hJob, 1, JOB_DRAIN_TIMEOUT_MS);
                throw new Win32Exception(
                    releaseErr,
                    "SetInformationJobObject(release startup) failed (Win32 error " + releaseErr + ")");
            }
            CloseHandle(hStartupJob);
            hStartupJob = IntPtr.Zero;

            if (ResumeThread(hChildThread) == UInt32.MaxValue) {
                int resumeErr = Marshal.GetLastWin32Error();
                TerminateAndDrainJob(hJob, 1, JOB_DRAIN_TIMEOUT_MS);
                throw new Win32Exception(resumeErr, "ResumeThread failed");
            }
            CloseHandle(hChildThread);
            hChildThread = IntPtr.Zero;

            uint exitCode = 1;
            if (hParent != IntPtr.Zero) {
                var handles = new IntPtr[] { hChildProcess, hParent };
                uint waited = WaitForMultipleObjects(2, handles, false, INFINITE);
                if (waited == WAIT_OBJECT_0) {
                    if (!GetExitCodeProcess(hChildProcess, out exitCode)) {
                        exitCode = 1;
                    }
                    if (exitCode == 0) {
                        // Mirror Orca releaseJob() & macOS/Linux normal exit: do not kill apps/services
                        // intentionally launched by a cleanly-finishing CLI.
                        ReleaseJob(hJob);
                        return 0;
                    }
                    TerminateAndDrainJob(hJob, exitCode, JOB_DRAIN_TIMEOUT_MS);
                    return unchecked((int)exitCode);
                }
                // Parent process died or wait failed: sweep the entire child tree immediately.
                TerminateAndDrainJob(hJob, 1, JOB_DRAIN_TIMEOUT_MS);
                return 1;
            } else {
                uint waited = WaitForSingleObject(hChildProcess, INFINITE);
                if (waited == WAIT_OBJECT_0 && GetExitCodeProcess(hChildProcess, out exitCode)) {
                    if (exitCode == 0) {
                        ReleaseJob(hJob);
                        return 0;
                    }
                    TerminateAndDrainJob(hJob, exitCode, JOB_DRAIN_TIMEOUT_MS);
                    return unchecked((int)exitCode);
                }
                TerminateAndDrainJob(hJob, 1, JOB_DRAIN_TIMEOUT_MS);
                return 1;
            }
        } catch (Exception ex) {
            int failCode = Fail(ex.Message);
            if (hJob != IntPtr.Zero) {
                TerminateAndDrainJob(hJob, 1, JOB_DRAIN_TIMEOUT_MS);
            } else if (hChildProcess != IntPtr.Zero) {
                TerminateProcess(hChildProcess, 1);
            }
            if (hStartupJob != IntPtr.Zero) {
                ReleaseJob(hStartupJob);
            }
            return failCode;
        } finally {
            if (hChildThread != IntPtr.Zero) CloseHandle(hChildThread);
            if (hChildProcess != IntPtr.Zero) CloseHandle(hChildProcess);
            if (hParent != IntPtr.Zero) CloseHandle(hParent);
            if (hJob != IntPtr.Zero) CloseHandle(hJob);
            if (hStartupJob != IntPtr.Zero) CloseHandle(hStartupJob);
        }
    }

    private static string ParseSpecEnvArg(string[] args) {
        if (args != null) {
            for (int i = 0; i < args.Length - 1; i++) {
                if (string.Equals(args[i], "--spec-env", StringComparison.Ordinal) &&
                    !string.IsNullOrEmpty(args[i + 1])) {
                    return args[i + 1];
                }
            }
        }
        return "NANO_JOB_RUNNER_SPEC";
    }

    private static string ReadOptionalString(Dictionary<string, object> dict, string key) {
        object val;
        if (!dict.TryGetValue(key, out val) || val == null) return null;
        return val as string;
    }

    private static int ReadOptionalInt(Dictionary<string, object> dict, string key) {
        object val;
        if (!dict.TryGetValue(key, out val) || val == null) return 0;
        if (val is int) return (int)val;
        if (val is long) return (int)(long)val;
        if (val is double) return (int)(double)val;
        return 0;
    }

    private static bool TryGetCreationTime(IntPtr handle, out ulong creationTime) {
        long created;
        long exited;
        long kernel;
        long user;
        if (!GetProcessTimes(handle, out created, out exited, out kernel, out user)) {
            creationTime = 0;
            return false;
        }
        creationTime = unchecked((ulong)created);
        return true;
    }

    private static void ReleaseJob(IntPtr hJob) {
        try {
            var limits = new ExtendedLimits();
            limits.Basic.LimitFlags = JOB_OBJECT_LIMIT_BREAKAWAY_OK;
            SetInformationJobObject(hJob, 9, ref limits, Marshal.SizeOf(limits));
        } catch {
            // Best-effort release on clean exit; avoids killing intentionally opened apps/services.
        }
    }

    private static void TerminateAndDrainJob(IntPtr hJob, uint exitCode, int maxWaitMs) {
        try {
            TerminateJobObject(hJob, exitCode);
            var sw = Stopwatch.StartNew();
            while (sw.ElapsedMilliseconds < maxWaitMs) {
                Accounting counts;
                if (!QueryInformationJobObject(
                        hJob,
                        1,
                        out counts,
                        Marshal.SizeOf(typeof(Accounting)),
                        IntPtr.Zero)) {
                    return;
                }
                if (counts.ActiveProcesses == 0) {
                    return;
                }
                Thread.Sleep(JOB_DRAIN_POLL_MS);
            }
        } catch {
            // Best-effort drain on exit; closing hJob enforces KILL_ON_JOB_CLOSE in kernel.
        }
    }

    private static void Check(bool ok, string operation) {
        if (!ok) {
            int err = Marshal.GetLastWin32Error();
            throw new Win32Exception(err, operation + " failed (Win32 error " + err + ")");
        }
    }

    private static int Fail(string message) {
        try {
            byte[] bytes = new UTF8Encoding(false).GetBytes("WindowsJobRunner: " + message + "\n");
            using (Stream stderr = Console.OpenStandardError()) {
                stderr.Write(bytes, 0, bytes.Length);
                stderr.Flush();
            }
        } catch {
            // Ignore stderr write errors during fatal exit.
        }
        return 1;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct BasicLimits {
        internal long PerProcessUserTime, PerJobUserTime;
        internal uint LimitFlags;
        internal UIntPtr MinWorkingSet, MaxWorkingSet;
        internal uint ActiveProcessLimit;
        internal UIntPtr Affinity;
        internal uint Priority, SchedulingClass;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct ExtendedLimits {
        internal BasicLimits Basic;
        internal ulong ReadOps, WriteOps, OtherOps, ReadBytes, WriteBytes, OtherBytes;
        internal UIntPtr ProcessMemoryLimit, JobMemoryLimit, PeakProcessMemory, PeakJobMemory;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct Accounting {
        internal long TotalUserTime, TotalKernelTime, PeriodUserTime, PeriodKernelTime;
        internal uint PageFaults, TotalProcesses, ActiveProcesses, TerminatedProcesses;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct Startup {
        internal int Size;
        internal IntPtr Reserved, Desktop, Title;
        internal int X, Y, XSize, YSize, XChars, YChars, Fill, Flags;
        internal short Show, ReservedSize;
        internal IntPtr ReservedPtr, Input, Output, Error;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct ProcessInfo {
        internal IntPtr Process, Thread;
        internal int Pid, Tid;
    }

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern IntPtr CreateJobObject(IntPtr attrs, string name);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetInformationJobObject(IntPtr job, int kind, ref ExtendedLimits limits, int length);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool QueryInformationJobObject(IntPtr job, int kind, out Accounting data, int len, IntPtr returned);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool TerminateJobObject(IntPtr job, uint exitCode);

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    private static extern bool CreateProcess(
        string applicationName,
        StringBuilder commandLine,
        IntPtr processAttrs,
        IntPtr threadAttrs,
        bool inheritHandles,
        uint creationFlags,
        IntPtr environment,
        string currentDirectory,
        ref Startup startupInfo,
        out ProcessInfo processInfo);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint ResumeThread(IntPtr thread);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr OpenProcess(uint access, bool inheritHandle, int pid);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr GetCurrentProcess();

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetProcessTimes(
        IntPtr process,
        out long creationTime,
        out long exitTime,
        out long kernelTime,
        out long userTime);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern IntPtr GetStdHandle(int stdHandle);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint WaitForSingleObject(IntPtr handle, uint timeout);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern uint WaitForMultipleObjects(uint count, IntPtr[] handles, bool waitAll, uint timeout);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool GetExitCodeProcess(IntPtr process, out uint exitCode);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool TerminateProcess(IntPtr process, uint exitCode);

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool CloseHandle(IntPtr handle);
}
