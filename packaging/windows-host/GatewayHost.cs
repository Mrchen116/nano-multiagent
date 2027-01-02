// Built against the Windows inbox .NET Framework. The scheduled task and the
// Job Object deliberately have different lifetimes from an authorized update.
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.IO.Pipes;
using System.Management;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;

internal static class GatewayHost {
    static readonly string Exe = Assembly.GetExecutingAssembly().Location;
    static readonly string Package = Path.GetFullPath(Path.Combine(Path.GetDirectoryName(Exe), @"..\..\.."));
    static readonly SecurityIdentifier User = WindowsIdentity.GetCurrent().User;
    static readonly UTF8Encoding Utf8 = new UTF8Encoding(false);
    static readonly JavaScriptSerializer Json = new JavaScriptSerializer();
    const long MaxLogBytes = 10L * 1024 * 1024;

    static void RotateLogIfNeeded(string logPath) {
        try {
            var info = new FileInfo(logPath);
            if (!info.Exists || info.Length < MaxLogBytes) return;
            string prev = logPath + ".prev";
            if (File.Exists(prev)) File.Delete(prev);
            File.Move(logPath, prev);
        } catch (IOException) {
        } catch (UnauthorizedAccessException) { }
    }

    static string StripVerbatimPrefix(string path) {
        if (String.IsNullOrEmpty(path)) return path;
        if (path.StartsWith(@"\\?\UNC\", StringComparison.OrdinalIgnoreCase))
            return @"\\" + path.Substring(8);
        if (path.StartsWith(@"\\?\", StringComparison.Ordinal) && path.Length >= 6 && path[5] == ':')
            return path.Substring(4);
        return path;
    }

    static int Main(string[] args) {
        Console.SetOut(new StreamWriter(Console.OpenStandardOutput(), Utf8) {AutoFlush = true});
        Console.SetError(new StreamWriter(Console.OpenStandardError(), Utf8) {AutoFlush = true});
        try {
            var call = WindowsHostCall.Parse(args, false);
            switch (call.Name) {
                case WindowsHostCall.Birth: call.Write(Birth(Int32.Parse(call.ArgPid))); return 0;
                case WindowsHostCall.Boot:
                case WindowsHostCall.BootFiletime:
                    DateTime boot = QuerySystemBootUtc();
                    call.Write(call.Name == WindowsHostCall.BootFiletime ? boot.ToFileTimeUtc() : boot.Ticks);
                    return 0;
                case WindowsHostCall.OpenBrowser:
                    var url = new Uri(call.ArgUrl, UriKind.Absolute);
                    if ((url.Scheme != "https" && url.Scheme != "http") || url.UserInfo != "") throw new Exception("Invalid account confirmation URL");
                    Process.Start(new ProcessStartInfo(url.AbsoluteUri) {UseShellExecute = true}); return 0;
                case WindowsHostCall.ConfirmTransfer:
                    var answer = MessageBox.Show(call.ArgMessage, "Crewden", MessageBoxButtons.YesNo, MessageBoxIcon.Question, MessageBoxDefaultButton.Button2);
                    call.Write(answer == DialogResult.Yes ? "yes" : "no"); return 0;
                case WindowsHostCall.PrivateDirectory:
                    var acl = new DirectorySecurity();
                    acl.SetAccessRuleProtection(true, false);
                    acl.AddAccessRule(new FileSystemAccessRule(User, FileSystemRights.FullControl,
                        InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit, PropagationFlags.None, AccessControlType.Allow));
                    var dir = new DirectoryInfo(StripVerbatimPrefix(call.ArgDirectory));
                    if (!dir.Exists) dir.Create(acl);
                    else if (call.ArgRepair == "managed") {
                        // Repair existing product connection roots, never an explicit shared config parent.
                        if ((dir.Attributes & FileAttributes.ReparsePoint) != 0)
                            throw new IOException("Refusing to change the ACL of a linked connection directory");
                        var section = AccessControlSections.Access;
                        if (dir.GetAccessControl(section).GetSecurityDescriptorSddlForm(section) != acl.GetSecurityDescriptorSddlForm(section))
                            dir.SetAccessControl(acl);
                    }
                    return 0;
            }
            string config = Path.GetFullPath(StripVerbatimPrefix(call.ArgConfig));
            string key = Key(config);
            if (call.Name == WindowsHostCall.Serve) return Serve(config, key, Int32.Parse(call.ArgGraceMs), call.ArgEncodedOrigin);
            if (call.Name == WindowsHostCall.Worker) return Worker(config, call.ArgOperation, StripVerbatimPrefix(call.ArgPackage));
            if (call.Name == WindowsHostCall.LaunchWorker) {
                Request(key, WindowsPipeCall.Worker(call.ArgPid, call.ArgBirth, call.ArgOperation));
                return 0;
            }
            dynamic service = Activator.CreateInstance(Type.GetTypeFromProgID("Schedule.Service"));
            service.Connect();
            dynamic folder = service.GetFolder("\\");
            dynamic task = FindTask(folder, key);
            switch (call.Name) {
                case WindowsHostCall.Stop:
                    if (call.ArgPid != "0" || (task != null && task.GetInstances(0).Count != 0)) {
                        try {
                            Request(key, WindowsPipeCall.Stop(call.ArgPid, call.ArgBirth));
                        } catch (TimeoutException) {
                            TerminateMatchingProcess(call.ArgPid, call.ArgBirth);
                            if (task != null) task.Stop(0);
                        } catch (IOException) {
                            TerminateMatchingProcess(call.ArgPid, call.ArgBirth);
                            if (task != null) task.Stop(0);
                        }
                        // Wait for the scheduler to release its instance before an immediate restart.
                        for (int i = 0; i < 100 && task != null && task.GetInstances(0).Count != 0; i++) Thread.Sleep(100);
                        if (task != null && task.GetInstances(0).Count != 0) throw new Exception("Windows task did not finish");
                    }
                    if (task != null) task.Stop(0);
                    return 0;
                case WindowsHostCall.AutostartStatus:
                    call.Write(Enabled(task) ? "enabled" : "disabled"); return 0;
                case WindowsHostCall.AutostartOn:
                case WindowsHostCall.AutostartOff:
                case WindowsHostCall.Start:
                    bool start = call.Name == WindowsHostCall.Start;
                    bool configured = Boolean.Parse(call.ArgAutostart);
                    string source = "Crewden gateway.autostart=" + configured;
                    // Preserve an applied GUI choice until an explicit change to gateway.autostart.
                    bool enable = start ? (task != null && task.Definition.RegistrationInfo.Description == source ? Enabled(task) : configured) : call.Name == WindowsHostCall.AutostartOn;
                    task = Register(service, folder, key, enable, WindowsHostCall.ServeArguments(config: Quote(config), graceMs: Int32.Parse(call.ArgGraceMs).ToString(), encodedOrigin: "$(Arg0)"), source);
                    if (Enabled(task) != enable) throw new Exception("Windows did not apply the requested login setting");
                    if (start) {
                        string origin = call.ArgOrigin != null ? Convert.ToBase64String(Utf8.GetBytes(call.ArgOrigin)) : "-";
                        task.Run(origin);
                    }
                    call.Write(enable ? "enabled" : "disabled"); return 0;
                default: throw new Exception("Unknown GatewayHost command");
            }
        } catch (Exception ex) {
            Console.Error.WriteLine(ex.Message);
            if (args.Length > 1 && (args[0] == "serve" || args[0] == "worker")) {
                string errDir = Path.GetDirectoryName(StripVerbatimPrefix(args[1]));
                if (!String.IsNullOrEmpty(errDir)) {
                    string errLog = Path.Combine(errDir, "gateway.log");
                    RotateLogIfNeeded(errLog);
                    File.AppendAllText(errLog, ex.ToString() + Environment.NewLine);
                }
            }
            return 1;
        }
    }

    static void TerminateMatchingProcess(string rawPid, string expectedBirth) {
        int pid;
        if (!Int32.TryParse(rawPid, out pid) || pid <= 0 || String.IsNullOrEmpty(expectedBirth)) return;
        IntPtr handle = OpenProcess(0x101001, false, pid); // SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_TERMINATE
        if (handle == IntPtr.Zero) return;
        try {
            if (WaitForSingleObject(handle, 0) == 258 && Birth(handle) == expectedBirth) {
                TerminateProcess(handle, 0);
                WaitForSingleObject(handle, 5000);
            }
        } finally { CloseHandle(handle); }
    }

    static string Key(string config) {
        using (var digest = SHA256.Create())
            return "Crewden-Gateway-" + BitConverter.ToString(digest.ComputeHash(Utf8.GetBytes(User.Value + "|" + config.ToUpperInvariant()))).Replace("-", "").Substring(0, 24);
    }
    static dynamic FindTask(dynamic folder, string name) {
        try { return folder.GetTask(name); }
        catch (Exception ex) {
            if (ex.HResult == unchecked((int)0x80070002)) return null;
            throw;
        }
    }
    static bool Enabled(dynamic task) {
        return task != null && task.Enabled && task.Definition.Triggers.Count > 0 && task.Definition.Settings.RestartCount > 0;
    }
    static dynamic Register(dynamic service, dynamic folder, string name, bool login, string args, string description) {
        dynamic def = service.NewTask(0);
        def.RegistrationInfo.Description = description;
        def.Principal.UserId = User.Value;
        def.Principal.LogonType = 3; // TASK_LOGON_INTERACTIVE_TOKEN
        def.Principal.RunLevel = 0;
        def.Settings.Priority = 4;
        def.Settings.ExecutionTimeLimit = "PT0S";
        def.Settings.StopIfGoingOnBatteries = false;
        def.Settings.DisallowStartIfOnBatteries = false;
        def.Settings.MultipleInstances = 2; // TASK_INSTANCES_IGNORE_NEW
        if (login) {
            dynamic trigger = def.Triggers.Create(9); // TASK_TRIGGER_LOGON
            trigger.UserId = User.Value;
            def.Settings.RestartInterval = "PT1M";
            def.Settings.RestartCount = 999;
        }
        dynamic action = def.Actions.Create(0);
        action.Path = Exe;
        action.Arguments = args;
        action.WorkingDirectory = Package;
        return folder.RegisterTaskDefinition(name, def, 6, User.Value, null, 3); // create or update
    }
    static string UpdateTaskName(string key, Guid operationId) {
        return key + "-Update-" + operationId.ToString("N");
    }
    static bool IsUpdateTaskForBase(string taskName, string expectedBase) {
        return String.Equals(taskName, expectedBase + "-Update", StringComparison.OrdinalIgnoreCase) ||
            Regex.IsMatch(taskName, "^" + Regex.Escape(expectedBase) + @"-Update-[0-9a-f]{32}$", RegexOptions.IgnoreCase);
    }
    static void DeleteTaskIfPresent(dynamic folder, string name) {
        try { folder.DeleteTask(name, 0); }
        catch (Exception ex) {
            if (ex.HResult != unchecked((int)0x80070002)) throw;
        }
    }
    static void DeleteLegacyUpdateTaskIfMatches(dynamic folder, string key, Guid opId) {
        string legacyName = key + "-Update";
        dynamic task = FindTask(folder, legacyName);
        if (task == null) return;
        try {
            string opD = opId.ToString("D");
            string opN = opId.ToString("N");
            bool matches = false;
            foreach (dynamic action in task.Definition.Actions) {
                try {
                    string args = Convert.ToString(action.Arguments);
                    if (!String.IsNullOrEmpty(args) &&
                        (args.IndexOf(opD, StringComparison.OrdinalIgnoreCase) >= 0 ||
                         args.IndexOf(opN, StringComparison.OrdinalIgnoreCase) >= 0)) {
                        matches = true;
                        break;
                    }
                } catch { }
            }
            if (matches) DeleteTaskIfPresent(folder, legacyName);
        } catch { }
    }
    static void CleanupFinishedUpdateTasks(dynamic folder, string key, string keepName) {
        try {
            foreach (dynamic existing in folder.GetTasks(0)) {
                string existingName = existing.Name;
                if (String.Equals(existingName, keepName, StringComparison.OrdinalIgnoreCase)) continue;
                if (!IsUpdateTaskForBase(existingName, key)) continue;
                try {
                    if (existing.GetInstances(0).Count == 0) DeleteTaskIfPresent(folder, existingName);
                } catch { }
            }
        } catch { }
    }
    static void ScheduleWorker(string config, string key, string operation, string package) {
        Guid opId = Guid.Parse(operation);
        dynamic service = Activator.CreateInstance(Type.GetTypeFromProgID("Schedule.Service"));
        service.Connect();
        dynamic folder = service.GetFolder("\\");
        // Scope update tasks per operationId so a finishing task can never drop or delete a newer operation.
        string name = UpdateTaskName(key, opId);
        CleanupFinishedUpdateTasks(folder, key, name);
        dynamic task = FindTask(folder, name);
        if (task != null && task.GetInstances(0).Count > 0) return;
        task = Register(service, folder, name, false, WindowsHostCall.WorkerArguments(config: Quote(config), operation: opId.ToString(), package: Quote(package)), "Crewden update coordinator");
        task.Run(null);
    }
    static int Worker(string config, string operation, string package) {
        Guid opId = Guid.Parse(operation);
        var start = new ProcessStartInfo(Path.Combine(package, @"runtime\node.exe"),
            Quote(Path.Combine(package, @"apps\node\lib\update-worker.js")) + " " + Quote(config) + " " + opId.ToString()) {
            UseShellExecute = false, CreateNoWindow = true, WorkingDirectory = package,
            RedirectStandardOutput = true, RedirectStandardError = true,
            StandardOutputEncoding = Utf8, StandardErrorEncoding = Utf8
        };
        string updateLogPath = Path.Combine(Path.GetDirectoryName(config), "node-update.log");
        RotateLogIfNeeded(updateLogPath);
        using (var log = TextWriter.Synchronized(new StreamWriter(updateLogPath, true, Utf8)))
        using (var worker = new Process {StartInfo = start}) {
            worker.OutputDataReceived += (s, e) => { if (e.Data != null) { log.WriteLine(e.Data); log.Flush(); } };
            worker.ErrorDataReceived += (s, e) => { if (e.Data != null) { log.WriteLine(e.Data); log.Flush(); } };
            worker.Start(); worker.BeginOutputReadLine(); worker.BeginErrorReadLine(); worker.WaitForExit();
            int code = worker.ExitCode;
            // The coordinator is already gone. Retire only this operation's one-shot task
            // (and any legacy `<key>-Update` task that launched this exact operationId).
            dynamic service = Activator.CreateInstance(Type.GetTypeFromProgID("Schedule.Service"));
            service.Connect();
            dynamic folder = service.GetFolder("\\");
            string taskKey = Key(config);
            DeleteTaskIfPresent(folder, UpdateTaskName(taskKey, opId));
            DeleteLegacyUpdateTaskIfMatches(folder, taskKey, opId);
            return code;
        }
    }
    static Dictionary<string, object> Read(string folder, string file) {
        if (String.IsNullOrEmpty(folder)) return null;
        string path = Path.Combine(folder, file);
        for (int attempt = 0; attempt < 5; attempt++) {
            try {
                using (var stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
                using (var reader = new StreamReader(stream, Utf8)) {
                    return Json.Deserialize<Dictionary<string, object>>(reader.ReadToEnd());
                }
            } catch (FileNotFoundException) {
                return null;
            } catch (DirectoryNotFoundException) {
                return null;
            } catch (ArgumentException) {
                return null;
            } catch (InvalidOperationException) {
                return null;
            } catch (IOException) {
                if (attempt == 4) return null;
                Thread.Sleep(25 * (attempt + 1));
            }
        }
        return null;
    }
    static string GetString(Dictionary<string, object> dict, string key) {
        object val;
        return dict != null && dict.TryGetValue(key, out val) ? val as string : null;
    }
    static bool TryGetInt64(Dictionary<string, object> dict, string key, out long result) {
        result = 0;
        object val;
        if (dict == null || !dict.TryGetValue(key, out val) || val == null) return false;
        try { result = Convert.ToInt64(val, CultureInfo.InvariantCulture); return true; }
        catch { return false; }
    }
    static string SelectedPackage(string config) {
        string folder = Path.GetDirectoryName(config);
        var active = Read(folder, ".windows-active.json");
        var change = Read(folder, ".windows-switch.json");
        string sha = GetString(active, "sha256") ?? GetString(change, "previous_sha256") ?? Path.GetFileName(Package);
        if (change != null) {
            var lease = Read(folder, ".node-update.json");
            long changePid, leasePid, heartbeat;
            string changeOp = GetString(change, "operation_id");
            string leaseOp = GetString(lease, "operation_id");
            string changeBirth = GetString(change, "worker_birth");
            string leaseBirth = GetString(lease, "worker_birth");
            string leaseState = GetString(lease, "state");
            string targetSha = GetString(change, "target_sha256");
            if (lease != null && !String.IsNullOrEmpty(changeOp) && changeOp == leaseOp &&
                !String.IsNullOrEmpty(changeBirth) && changeBirth == leaseBirth &&
                !String.IsNullOrEmpty(targetSha) &&
                TryGetInt64(change, "worker_pid", out changePid) &&
                TryGetInt64(lease, "worker_pid", out leasePid) &&
                changePid == leasePid && leasePid > 0 && leasePid <= Int32.MaxValue &&
                TryGetInt64(lease, "heartbeat", out heartbeat) &&
                Birth((int)leasePid) == leaseBirth &&
                DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() - heartbeat < 15000 &&
                (leaseState == "switching" || leaseState == "verifying"))
                sha = targetSha;
        }
        if (sha == null || !Regex.IsMatch(sha, @"\A[a-f0-9]{64}\z")) throw new Exception("Invalid active Windows release identity");
        string selected = Path.Combine(Path.GetDirectoryName(Package), sha);
        if (File.ReadAllText(Path.Combine(selected, ".ready")).Trim() != sha)
            throw new Exception("Windows release has not finished preparation");
        return selected;
    }
    static string Birth(int pid) {
        IntPtr handle = OpenProcess(0x101000, false, pid); // SYNCHRONIZE | PROCESS_QUERY_LIMITED_INFORMATION
        if (handle == IntPtr.Zero) {
            int error = Marshal.GetLastWin32Error();
            // 87=ERROR_INVALID_PARAMETER (exited), 5=ERROR_ACCESS_DENIED (PID reused by SYSTEM/elevated/PPL).
            if (error == 87 || error == 5) return "";
            throw new Win32Exception(error);
        }
        try {
            uint state = WaitForSingleObject(handle, 0);
            Check(state == 0 || state == 258);
            return state == 258 ? Birth(handle) : "";
        } finally { CloseHandle(handle); }
    }
    static string Birth(IntPtr handle) {
        long start, exit, kernel, user;
        Check(GetProcessTimes(handle, out start, out exit, out kernel, out user));
        return start.ToString(CultureInfo.InvariantCulture);
    }

    static void Request(string key, WindowsPipeCall command) {
        using (var pipe = new NamedPipeClientStream(".", key, PipeDirection.InOut, PipeOptions.None, TokenImpersonationLevel.Identification)) {
            pipe.Connect(5000);
            using (var writer = new StreamWriter(pipe, Utf8, 1024, true))
            using (var reader = new StreamReader(pipe, Utf8, false, 1024, true)) {
                writer.WriteLine(command.Encode()); writer.Flush();
                string reply = reader.ReadLine();
                if (reply == null) throw new IOException("Gateway control channel closed");
                if (reply != WindowsPipeCall.Acknowledged) throw new Exception(reply);
            }
        }
    }
    static NamedPipeServerStream ControlPipe(string key) {
        var acl = new PipeSecurity();
        acl.SetAccessRuleProtection(true, false);
        acl.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(WellKnownSidType.NetworkSid, null), PipeAccessRights.FullControl, AccessControlType.Deny));
        acl.AddAccessRule(new PipeAccessRule(User, PipeAccessRights.FullControl, AccessControlType.Allow));
        return new NamedPipeServerStream(key, PipeDirection.InOut, 1, PipeTransmissionMode.Byte, PipeOptions.Asynchronous, 4096, 4096, acl);
    }
    static int Serve(string config, string key, int grace, string encodedOrigin) {
        string package = SelectedPackage(config);
        string node = Path.Combine(package, @"runtime\node.exe");
        string args = Quote(node) + " " + Quote(Path.Combine(package, @"apps\node\lib\cli.js")) + " --foreground --config " + Quote(config);
        if (!String.IsNullOrEmpty(encodedOrigin) && encodedOrigin != "-" && encodedOrigin != "$(Arg0)")
            args += " --im-service-url " + Quote(Utf8.GetString(Convert.FromBase64String(encodedOrigin)));
        using (var pipe = ControlPipe(key))
        using (var graceful = new ManualResetEvent(false)) {
            var gate = new object();
            GatewayJob child = null;
            var control = new Thread(() => {
                try {
                    while (!graceful.WaitOne(0)) {
                        try {
                            IAsyncResult pending = pipe.BeginWaitForConnection(null, null);
                            if (WaitHandle.WaitAny(new WaitHandle[] { pending.AsyncWaitHandle, graceful }) == 1) return;
                            pipe.EndWaitForConnection(pending);
                            using (var reader = new StreamReader(pipe, Utf8, false, 1024, true))
                            using (var writer = new StreamWriter(pipe, Utf8, 1024, true)) {
                                try {
                                    var request = WindowsPipeCall.Decode(reader.ReadLine());
                                    bool stop = request.StopsGateway;
                                    lock (gate) {
                                        if (!(stop && request.Pid == 0) && (child == null || request.Pid != child.Pid || request.Birth != child.Birth))
                                            throw new Exception("Gateway process identity changed");
                                        if (stop) {
                                            graceful.Set();
                                            if (child != null) child.Stop(grace);
                                        } else ScheduleWorker(config, key, request.Operation.Value.ToString(), package);
                                    }
                                    writer.WriteLine(WindowsPipeCall.Acknowledged);
                                } catch (Exception e) { writer.WriteLine(e.Message); }
                                writer.Flush();
                            }
                            try { pipe.Disconnect(); } catch { }
                            if (graceful.WaitOne(0)) return;
                        } catch (ObjectDisposedException) { return; }
                        catch (IOException) {
                            // Unconditionally call Disconnect() so PipeState.Broken (IsConnected == false) resets cleanly.
                            try { pipe.Disconnect(); } catch { }
                            if (graceful.WaitOne(0)) return;
                        } catch (InvalidOperationException) {
                            try { pipe.Disconnect(); } catch { }
                            if (graceful.WaitOne(0)) return;
                        }
                    }
                } catch (ObjectDisposedException) { }
            });
            control.IsBackground = true;
            control.Start();
            try {
                while (true) {
                    lock (gate) {
                        if (graceful.WaitOne(0)) break;
                        child = new GatewayJob(node, args, package, Path.Combine(Path.GetDirectoryName(config), "gateway.log"));
                    }
                    try { child.Wait(); }
                    finally { lock (gate) { child.Dispose(); child = null; } }
                    if (graceful.WaitOne(0)) break;
                    // A task started on demand can finish with exit code 1 without a scheduler retry.
                    // Keep its control pipe available during recovery so Stop and updates still work.
                    dynamic scheduler = Activator.CreateInstance(Type.GetTypeFromProgID("Schedule.Service"));
                    scheduler.Connect();
                    dynamic folder = scheduler.GetFolder("\\");
                    dynamic task = FindTask(folder, key);
                    if (task == null) return 1;
                    if (!Enabled(task)) return 0;
                    // The terminated Gateway's runtime lock expires after ten seconds.
                    if (graceful.WaitOne(15000)) break;
                    if (!Enabled(FindTask(folder, key))) return 0;
                }
                return 0;
            } finally {
                graceful.Set();
                control.Join(5000);
            }
        }
    }

    // CommandLineToArgvW escaping for paths, including trailing backslashes.
    static string Quote(string arg) {
        return "\"" + Regex.Replace(arg, "(\\\\*)(\"|$)", m =>
            new string('\\', m.Groups[1].Length * 2) + (m.Groups[2].Value == "\"" ? "\\\"" : "")) + "\"";
    }

    sealed class GatewayJob : IDisposable {
        IntPtr job, process;
        AnonymousPipeServerStream input;
        internal int Pid;
        internal string Birth;

        internal GatewayJob(string node, string args, string cwd, string logPath) {
            IntPtr log = IntPtr.Zero;
            var info = new ProcessInfo();
            try {
                job = CreateJobObject(IntPtr.Zero, null);
                Check(job != IntPtr.Zero);
                var limits = new ExtendedLimits();
                limits.Basic.LimitFlags = 0x2000; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
                Check(SetInformationJobObject(job, 9, ref limits, Marshal.SizeOf(limits)));
                input = new AnonymousPipeServerStream(PipeDirection.Out, HandleInheritability.Inheritable);
                var security = new SecurityAttributes {Length = Marshal.SizeOf(typeof(SecurityAttributes)), Inherit = true};
                RotateLogIfNeeded(logPath);
                log = CreateFile(logPath, 4, 3, ref security, 4, 0x80, IntPtr.Zero); // FILE_APPEND_DATA, OPEN_ALWAYS
                Check(log != new IntPtr(-1));
                var startup = new Startup {Size = Marshal.SizeOf(typeof(Startup)), Flags = 0x100,
                    Input = input.ClientSafePipeHandle.DangerousGetHandle(), Output = log, Error = log};
                Environment.SetEnvironmentVariable("CREWDEN_SUPERVISED_GATEWAY", "1");
                // Assignment precedes the child's first instruction, including the first DSH spawn.
                Check(CreateProcess(node, new StringBuilder(args), IntPtr.Zero, IntPtr.Zero, true, 0x08000004,
                    IntPtr.Zero, cwd, ref startup, out info)); // CREATE_NO_WINDOW | CREATE_SUSPENDED
                process = info.Process;
                Check(AssignProcessToJobObject(job, process));
                Pid = info.Pid;
                Birth = GatewayHost.Birth(process);
                Check(ResumeThread(info.Thread) != UInt32.MaxValue);
                input.DisposeLocalCopyOfClientHandle();
            } catch {
                if (process != IntPtr.Zero) TerminateProcess(process, 1);
                Dispose();
                throw;
            } finally {
                if (log != IntPtr.Zero && log != new IntPtr(-1)) CloseHandle(log);
                if (info.Thread != IntPtr.Zero) CloseHandle(info.Thread);
            }
        }
        internal void Wait() { Check(WaitForSingleObject(process, UInt32.MaxValue) == 0); }
        internal void Stop(int grace) {
            try {
                byte[] message = Utf8.GetBytes("stop\n");
                input.Write(message, 0, message.Length);
                input.Flush();
            } catch (IOException) { /* Child already closed stdin. Its job is still ours. */ }
            uint wait = WaitForSingleObject(process, (uint)grace);
            Check(wait == 0 || wait == 258);
            Check(TerminateJobObject(job, 0));
            // A signalled Gateway handle alone does not establish that DSH and its children exited.
            for (int i = 0; i < 100; i++) {
                Accounting counts;
                Check(QueryInformationJobObject(job, 1, out counts, Marshal.SizeOf(typeof(Accounting)), IntPtr.Zero));
                if (counts.ActiveProcesses == 0) return;
                Thread.Sleep(50);
            }
            throw new Exception("The Gateway job still has running processes");
        }
        public void Dispose() {
            if (job != IntPtr.Zero) { CloseHandle(job); job = IntPtr.Zero; }
            if (process != IntPtr.Zero) { CloseHandle(process); process = IntPtr.Zero; }
            if (input != null) input.Dispose();
        }
    }
    static void Check(bool ok) { if (!ok) throw new Win32Exception(Marshal.GetLastWin32Error()); }
    [StructLayout(LayoutKind.Sequential)] struct BasicLimits {
        internal long PerProcessUserTime, PerJobUserTime;
        internal uint LimitFlags;
        internal UIntPtr MinWorkingSet, MaxWorkingSet;
        internal uint ActiveProcessLimit;
        internal UIntPtr Affinity;
        internal uint Priority, SchedulingClass;
    }
    [StructLayout(LayoutKind.Sequential)] struct ExtendedLimits {
        internal BasicLimits Basic;
        internal ulong ReadOps, WriteOps, OtherOps, ReadBytes, WriteBytes, OtherBytes;
        internal UIntPtr ProcessMemoryLimit, JobMemoryLimit, PeakProcessMemory, PeakJobMemory;
    }
    [StructLayout(LayoutKind.Sequential)] struct Accounting {
        internal long TotalUserTime, TotalKernelTime, PeriodUserTime, PeriodKernelTime;
        internal uint PageFaults, TotalProcesses, ActiveProcesses, TerminatedProcesses;
    }
    [StructLayout(LayoutKind.Sequential)] struct Startup {
        internal int Size;
        internal IntPtr Reserved, Desktop, Title;
        internal int X, Y, XSize, YSize, XChars, YChars, Fill, Flags;
        internal short Show, ReservedSize;
        internal IntPtr ReservedPtr, Input, Output, Error;
    }
    [StructLayout(LayoutKind.Sequential)] struct ProcessInfo { internal IntPtr Process, Thread; internal int Pid, Tid; }
    [StructLayout(LayoutKind.Sequential)] struct SecurityAttributes {
        internal int Length; internal IntPtr Descriptor; [MarshalAs(UnmanagedType.Bool)] internal bool Inherit;
    }
    [DllImport("kernel32.dll", SetLastError=true, CharSet=CharSet.Unicode)] static extern IntPtr CreateJobObject(IntPtr attrs, string name);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool SetInformationJobObject(IntPtr job, int kind, ref ExtendedLimits limits, int length);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool QueryInformationJobObject(IntPtr job, int kind, out Accounting data, int len, IntPtr returned);
    [DllImport("kernel32.dll", SetLastError=true, CharSet=CharSet.Unicode)] static extern IntPtr CreateFile(string path, uint access, uint share, ref SecurityAttributes security, uint creation, uint flags, IntPtr template);
    [DllImport("kernel32.dll", SetLastError=true, CharSet=CharSet.Unicode)] static extern bool CreateProcess(string file, StringBuilder args, IntPtr processAttrs, IntPtr threadAttrs, bool inherit, uint flags, IntPtr environment, string cwd, ref Startup startup, out ProcessInfo process);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    [DllImport("kernel32.dll", SetLastError=true)] static extern uint ResumeThread(IntPtr thread);
    [DllImport("kernel32.dll", SetLastError=true)] static extern uint WaitForSingleObject(IntPtr handle, uint timeout);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool TerminateJobObject(IntPtr job, uint code);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool TerminateProcess(IntPtr process, uint code);
    static DateTime QuerySystemBootUtc() {
        SystemTimeOfDayInfo info;
        int status = NtQuerySystemInformation(3, out info, Marshal.SizeOf(typeof(SystemTimeOfDayInfo)), IntPtr.Zero);
        if (status == 0 && info.BootTime > 0) {
            return DateTime.FromFileTimeUtc(info.BootTime);
        }
        return DateTime.UtcNow - TimeSpan.FromMilliseconds(GetTickCount64());
    }
    [StructLayout(LayoutKind.Sequential)] struct SystemTimeOfDayInfo {
        internal long BootTime, CurrentTime, TimeZoneBias;
        internal uint TimeZoneId, Reserved;
        internal ulong BootTimeBias, SleepTimeBias;
    }
    [DllImport("ntdll.dll")] static extern int NtQuerySystemInformation(int kind, out SystemTimeOfDayInfo info, int len, IntPtr returned);
    [DllImport("kernel32.dll")] static extern ulong GetTickCount64();
    [DllImport("kernel32.dll", SetLastError=true)] static extern IntPtr OpenProcess(uint rights, bool inherit, int pid);
    [DllImport("kernel32.dll", SetLastError=true)] static extern bool GetProcessTimes(IntPtr process, out long start, out long exit, out long kernel, out long user);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
}
