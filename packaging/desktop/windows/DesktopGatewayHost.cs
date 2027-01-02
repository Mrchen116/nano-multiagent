// Built against the Windows inbox .NET Framework. Uses CrewdenDesktop-<hash>
// task and crewden-desktop-host-<hash> control pipe so Crewden Desktop coexists
// cleanly with feat-781's lightweight Crewden-Gateway-<hash> installation.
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

internal static class DesktopGatewayHost {
    // Task Scheduler priority 4 gives interactive work normal CPU, I/O and memory priority.
    const int InteractiveTaskPriority = 4;
    const int BackgroundTaskPriority = 7;
    // Bundled runtime + pnpm node_modules paths add ~160 chars beneath `<install_dir>\data`.
    // Reject overly deep custom folders up front when Windows LongPathsEnabled is off.
    const int MaxLegacyInstallPathLength = 80;
    const int ExitCodePathTooLong = 2;
    static readonly string Exe = Assembly.GetExecutingAssembly().Location;

    sealed class InstallPathTooLongException : IOException {
        internal InstallPathTooLongException(string message) : base(message) {}
    }

    static bool WindowsLongPathsEnabled() {
        object value = Microsoft.Win32.Registry.GetValue(
            @"HKEY_LOCAL_MACHINE\SYSTEM\CurrentControlSet\Control\FileSystem",
            "LongPathsEnabled",
            0);
        return value is int && (int)value == 1;
    }

    static void ValidateInstallPathLength(string rawPath, bool longPathsEnabled) {
        if (longPathsEnabled || String.IsNullOrEmpty(rawPath)) return;
        string trimmed = rawPath.TrimEnd('\\', '/');
        if (trimmed.Length > MaxLegacyInstallPathLength) {
            throw new InstallPathTooLongException(
                "Install path length (" + trimmed.Length + ") exceeds " + MaxLegacyInstallPathLength +
                " characters while Windows LongPathsEnabled is disabled.");
        }
    }
    static readonly string Package = Path.GetFullPath(Path.Combine(Path.GetDirectoryName(Exe), @"..\..\.."));
    static readonly SecurityIdentifier User = WindowsIdentity.GetCurrent().User;
    static readonly SecurityIdentifier TokenOwner = WindowsIdentity.GetCurrent().Owner;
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
            var call = WindowsHostCall.Parse(args, true);
            switch (call.Name) {
                case WindowsHostCall.PrepareOverwrite:
                case WindowsHostCall.Uninstall: StopInstallation(StripVerbatimPrefix(call.ArgApp), StripVerbatimPrefix(call.ArgDesktopHome), call.Name == WindowsHostCall.Uninstall); return 0;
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
                case WindowsHostCall.PrepareInstall:
                case WindowsHostCall.PrivateDirectory:
                    var acl = new DirectorySecurity();
                    acl.SetAccessRuleProtection(true, false);
                    acl.AddAccessRule(new FileSystemAccessRule(User, FileSystemRights.FullControl,
                        InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit, PropagationFlags.None, AccessControlType.Allow));
                    var rawDir = StripVerbatimPrefix(call.ArgDirectory);
                    if (call.Name == WindowsHostCall.PrepareInstall) {
                        ValidateInstallPathLength(rawDir, WindowsLongPathsEnabled());
                        PrepareInstall(new DirectoryInfo(rawDir), acl);
                        return 0;
                    }
                    var dir = new DirectoryInfo(rawDir);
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
            string taskKey = TaskKey(config);
            string pipeKey = PipeKey(config);
            if (call.Name == WindowsHostCall.Serve) return Serve(config, taskKey, pipeKey, Int32.Parse(call.ArgGraceMs), call.ArgEncodedOrigin);
            if (call.Name == WindowsHostCall.Worker) return Worker(config, call.ArgOperation, StripVerbatimPrefix(call.ArgPackage));
            if (call.Name == WindowsHostCall.LaunchWorker) {
                Request(pipeKey, WindowsPipeCall.Worker(call.ArgPid, call.ArgBirth, call.ArgOperation));
                return 0;
            }
            dynamic service = Activator.CreateInstance(Type.GetTypeFromProgID("Schedule.Service"));
            service.Connect();
            dynamic folder = service.GetFolder("\\");
            if (call.Name == WindowsHostCall.RetireStandalone) {
                RetireStandalone(folder, config);
                call.Write("retired");
                return 0;
            }
            dynamic task = FindTask(folder, taskKey);
            switch (call.Name) {
                case WindowsHostCall.Stop:
                    long deadline;
                    if (Int64.TryParse(Environment.GetEnvironmentVariable("CREWDEN_DESKTOP_EXIT_DEADLINE_MS"), out deadline)) {
                        StopForExit(task, config, pipeKey, deadline);
                        return 0;
                    }
                    if (task == null) {
                        dynamic standalone = FindTask(folder, StandaloneKey(config));
                        if (standalone != null) {
                            if (call.ArgPid != "0" || standalone.GetInstances(0).Count != 0) {
                                try { Request(StandaloneKey(config), WindowsPipeCall.Stop(call.ArgPid, call.ArgBirth)); }
                                catch (TimeoutException) { }
                                catch (IOException) { }
                                for (int i = 0; i < 100 && standalone.GetInstances(0).Count != 0; i++) Thread.Sleep(100);
                            }
                            standalone.Stop(0);
                            return 0;
                        }
                    }
                    if (call.ArgPid != "0" || (task != null && task.GetInstances(0).Count != 0)) {
                        try {
                            Request(pipeKey, WindowsPipeCall.Stop(call.ArgPid, call.ArgBirth));
                        } catch (TimeoutException) {
                            TerminateMatchingProcess(call.ArgPid, call.ArgBirth);
                            if (task != null) task.Stop(0);
                        } catch (IOException) {
                            TerminateMatchingProcess(call.ArgPid, call.ArgBirth);
                            if (task != null) task.Stop(0);
                        }
                        for (int i = 0; i < 100 && task != null && task.GetInstances(0).Count != 0; i++) Thread.Sleep(100);
                        if (task != null && task.GetInstances(0).Count != 0) throw new Exception("Windows desktop gateway task did not finish");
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
                    string source = "CrewdenDesktop gateway.autostart=" + configured;
                    bool enable = start ? (task != null && task.Definition.RegistrationInfo.Description == source ? Enabled(task) : configured) : call.Name == WindowsHostCall.AutostartOn;
                    task = Register(service, folder, taskKey, enable, WindowsHostCall.ServeArguments(config: Quote(config), graceMs: Int32.Parse(call.ArgGraceMs).ToString(), encodedOrigin: "$(Arg0)"), source, InteractiveTaskPriority);
                    if (Enabled(task) != enable) throw new Exception("Windows did not apply the requested desktop login setting");
                    if (start) {
                        string origin = call.ArgOrigin != null ? Convert.ToBase64String(Utf8.GetBytes(call.ArgOrigin)) : "-";
                        string fence = Environment.GetEnvironmentVariable("CREWDEN_DESKTOP_EXIT_FILE");
                        if (File.Exists(fence)) throw new Exception("Desktop is exiting");
                        dynamic started = task.Run(origin);
                        // A concurrent stop may have observed no instance before task.Run.
                        if (File.Exists(fence)) {
                            if (started != null) started.Stop();
                            else task.Stop(0);
                        }
                    }
                    call.Write(enable ? "enabled" : "disabled"); return 0;
                default: throw new Exception("Unknown DesktopGatewayHost command");
            }
        } catch (Exception ex) {
            Console.Error.WriteLine(ex.Message);
            if (ex is InstallPathTooLongException || ex is PathTooLongException) {
                return ExitCodePathTooLong;
            }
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

    static bool IsAcceptedInstallOwner(SecurityIdentifier owner) {
        if (owner == null) return false;
        return User.Equals(owner) || (TokenOwner != null && TokenOwner.Equals(owner));
    }

    static bool HasCrewdenDesktopMarkers(string dirPath) {
        return File.Exists(Path.Combine(dirPath, "CrewdenDesktop.exe")) ||
            File.Exists(Path.Combine(dirPath, "DesktopGatewayHost.exe")) ||
            Directory.Exists(Path.Combine(dirPath, "data", "desktop")) ||
            Directory.Exists(Path.Combine(dirPath, "data", "nano")) ||
            Directory.Exists(Path.Combine(dirPath, "data", "webview"));
    }

    // The program and its data both need a private parent on shared local drives.
    static void PrepareInstall(DirectoryInfo dir, DirectorySecurity acl) {
        ValidateInstallPathLength(dir.FullName, WindowsLongPathsEnabled());
        var drive = new DriveInfo(dir.Root.FullName);
        if (dir.Parent == null || drive.DriveType != DriveType.Fixed || drive.DriveFormat != "NTFS")
            throw new IOException("Expected a local NTFS folder");
        if (!dir.Exists) {
            dir.Create(acl);
        } else {
            // Never replace permissions on an unrelated non-empty folder. Allow completely empty
            // user/admin-owned folders (e.g. Browse -> Make New Folder) and existing Crewden Desktop
            // folders (preserving data\ across uninstall/reinstall, including elevated installs).
            if ((dir.Attributes & FileAttributes.ReparsePoint) != 0)
                throw new IOException("Expected a dedicated user folder");
            var currentAcl = dir.GetAccessControl(AccessControlSections.Owner | AccessControlSections.Access);
            var owner = currentAcl.GetOwner(typeof(SecurityIdentifier)) as SecurityIdentifier;
            if (!IsAcceptedInstallOwner(owner))
                throw new IOException("Expected a dedicated user folder");
            bool isEmpty;
            using (var entries = Directory.EnumerateFileSystemEntries(dir.FullName).GetEnumerator()) {
                isEmpty = !entries.MoveNext();
            }
            string expectedSddl = acl.GetSecurityDescriptorSddlForm(AccessControlSections.Access);
            bool aclMatches = currentAcl.GetSecurityDescriptorSddlForm(AccessControlSections.Access) == expectedSddl;
            bool reusable = isEmpty || HasCrewdenDesktopMarkers(dir.FullName) ||
                (aclMatches && Directory.Exists(Path.Combine(dir.FullName, "data")));
            if (!reusable)
                throw new IOException("Folder already in use");
            if (!aclMatches)
                dir.SetAccessControl(acl);
        }
        using (File.Create(Path.Combine(dir.FullName, Path.GetRandomFileName()), 4096, FileOptions.DeleteOnClose)) {}
    }

    static string InstalledDataRoot() {
        return Microsoft.Win32.Registry.GetValue(@"HKEY_CURRENT_USER\Software\Crewden\Desktop", "DataRoot", null) as string;
    }

    // Never fall through to the standalone task or kill by PID on Desktop quit.
    // Keep the specific instance so a later login cannot be stopped by this request.
    static void StopForExit(dynamic task, string config, string pipeKey, long deadline) {
        if (task == null) return;
        dynamic actions = task.Definition.Actions;
        if (actions.Count != 1 || actions[1].Type != 0 ||
            !String.Equals(Path.GetFileName((string)actions[1].Path), "DesktopGatewayHost.exe", StringComparison.OrdinalIgnoreCase) ||
            !((string)actions[1].Arguments).StartsWith("serve " + Quote(config) + " ", StringComparison.OrdinalIgnoreCase))
            throw new Exception("Refusing to stop an unrelated task");
        dynamic instances = task.GetInstances(0);
        if (instances.Count == 0) return;
        dynamic instance = instances[1];
        // The synchronous pipe reply waits for Job drain, which may use a much
        // longer grace on an existing installation. Bound both connect and reply.
        Exception error = null;
        var request = new Thread(() => {
            // This verified instance owns its current Job. The last published PID
            // can belong to the previous generation during crash recovery.
            try { Request(pipeKey, WindowsPipeCall.Stop("0", "")); }
            catch (Exception ex) { error = ex; }
        });
        request.IsBackground = true;
        request.Start();
        int remaining = (int)Math.Max(0L, Math.Min(5000L, deadline - DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() - 500));
        if (request.Join(remaining)) {
            if (error == null) return;
            if (!(error is TimeoutException || error is IOException)) throw error;
        }
        // Closing this verified host's job handle kills its descendants too.
        instance.Stop();
    }

    static string Hash24(string config) {
        using (var digest = SHA256.Create())
            return BitConverter.ToString(digest.ComputeHash(Utf8.GetBytes(User.Value + "|" + config.ToUpperInvariant()))).Replace("-", "").Substring(0, 24);
    }
    static string TaskKey(string config) { return "CrewdenDesktop-" + Hash24(config); }
    static string PipeKey(string config) { return "crewden-desktop-host-" + Hash24(config); }
    static string StandaloneKey(string config) { return "Crewden-Gateway-" + Hash24(config); }

    static string UpdateTaskName(string taskKey, Guid operationId) {
        return taskKey + "-Update-" + operationId.ToString("N");
    }
    static bool IsUpdateTaskForBase(string taskName, string expectedBase) {
        return String.Equals(taskName, expectedBase + "-Update", StringComparison.OrdinalIgnoreCase) ||
            Regex.IsMatch(taskName, "^" + Regex.Escape(expectedBase) + @"-Update-[0-9a-f]{32}$", RegexOptions.IgnoreCase);
    }

    static string CanonicalPath(string raw) {
        string clean = StripVerbatimPrefix(raw);
        if (String.IsNullOrEmpty(clean)) return clean;
        try { clean = Path.GetFullPath(clean); } catch { }
        // Expand 8.3 short segments on the deepest existing ancestor even if the leaf was deleted.
        try {
            string probe = clean;
            var suffix = new Stack<string>();
            while (!String.IsNullOrEmpty(probe) && !Directory.Exists(probe) && !File.Exists(probe)) {
                string parent = Path.GetDirectoryName(probe);
                if (String.IsNullOrEmpty(parent) || String.Equals(parent, probe, StringComparison.OrdinalIgnoreCase)) break;
                suffix.Push(Path.GetFileName(probe));
                probe = parent;
            }
            if (!String.IsNullOrEmpty(probe) && (Directory.Exists(probe) || File.Exists(probe))) {
                string expanded = Path.GetFullPath(probe);
                while (suffix.Count > 0) expanded = Path.Combine(expanded, suffix.Pop());
                clean = expanded;
            }
        } catch { }
        return clean;
    }

    // Uninstall cannot depend on an active session or a current version pointer:
    // an old version can still own the registered action after logout or an upgrade.
    static List<string> InstalledTasks(dynamic folder, string versions, bool updates) {
        string normalizedVersions = CanonicalPath(versions).TrimEnd('\\', '/');
        var names = new List<string>();
        foreach (dynamic task in folder.GetTasks(0)) {
            string name = task.Name;
            if (!Regex.IsMatch(name, updates ? @"^CrewdenDesktop-[0-9A-F]{24}-Update(?:-[0-9a-f]{32})?$" : @"^CrewdenDesktop-[0-9A-F]{24}$", RegexOptions.IgnoreCase)) continue;
            dynamic actions = task.Definition.Actions;
            if (actions.Count != 1) continue;
            dynamic action = actions[1];
            if (action.Type != 0) continue;
            string path = CanonicalPath((string)action.Path);
            if (!Regex.IsMatch(path, "^" + Regex.Escape(normalizedVersions) + @"\\[a-f0-9]{64}\\apps\\node\\lib\\DesktopGatewayHost\.exe$", RegexOptions.IgnoreCase)) continue;
            Match args = Regex.Match((string)action.Arguments, updates ? "^worker \"([^\"]+)\" " : "^serve \"([^\"]+)\" ");
            if (!args.Success) continue;
            string expectedBase = TaskKey(args.Groups[1].Value);
            bool matched = updates
                ? IsUpdateTaskForBase(name, expectedBase)
                : String.Equals(name, expectedBase, StringComparison.OrdinalIgnoreCase);
            if (matched) names.Add(name);
        }
        return names;
    }

    static void StopInstallation(string shell, string desktopHome, bool uninstall) {
        shell = String.IsNullOrEmpty(shell) ? shell : Path.GetFullPath(StripVerbatimPrefix(shell));
        desktopHome = Path.GetFullPath(StripVerbatimPrefix(desktopHome)).TrimEnd('\\', '/');
        string versions = Path.Combine(desktopHome, "versions");
        dynamic service = Activator.CreateInstance(Type.GetTypeFromProgID("Schedule.Service"));
        service.Connect();
        dynamic folder = service.GetFolder("\\");
        foreach (string update in InstalledTasks(folder, versions, true)) {
            dynamic task = FindTask(folder, update);
            if (task != null && task.GetInstances(0).Count != 0) throw new IOException("Desktop update still running");
        }
        if (!String.IsNullOrEmpty(shell) && File.Exists(shell)) {
            // Allow up to 35s (above Desktop's 30s internal shutdown deadline) for Solo IM,
            // Tailscale serve, and pending token rotation to drain before falling back to Kill().
            // Wrap both overwrite and uninstall so a corrupted/hanging shell cannot wedge repair.
            try {
                using (var stop = Process.Start(new ProcessStartInfo(shell, "--stop") {UseShellExecute = false, CreateNoWindow = true})) {
                    if (stop != null && !stop.WaitForExit(35000)) {
                        try { stop.Kill(); } catch { }
                    }
                }
            } catch { }
        }
        // Stop the tray supervisor first so it cannot recreate a gateway task.
        if (!String.IsNullOrEmpty(shell)) {
            foreach (var process in Process.GetProcessesByName(Path.GetFileNameWithoutExtension(shell))) {
                using (process) {
                    try {
                        if (!String.Equals(process.MainModule.FileName, shell, StringComparison.OrdinalIgnoreCase)) continue;
                    } catch (InvalidOperationException) { continue; } // Process exited between enumeration and inspection.
                    catch (Win32Exception ex) {
                        // 5=ACCESS_DENIED, 299=PARTIAL_COPY (32/64-bit or exiting), 87=INVALID_PARAMETER (exited).
                        if (ex.NativeErrorCode == 5 || ex.NativeErrorCode == 299 || ex.NativeErrorCode == 87) continue;
                        throw;
                    }
                    try {
                        process.Kill();
                        if (!process.WaitForExit(10000)) throw new IOException("Desktop shell did not stop");
                    } catch (InvalidOperationException) { }
                }
            }
        }
        foreach (string name in InstalledTasks(folder, versions, false)) {
            dynamic task = folder.GetTask(name);
            if (uninstall) task.Enabled = false;
            if (task.GetInstances(0).Count != 0) {
                try { Request("crewden-desktop-host-" + name.Substring("CrewdenDesktop-".Length), WindowsPipeCall.Stop("0", "")); }
                catch (Exception) { } // A host still starting or closing its pipe still falls through to task.Stop(0).
                task.Stop(0); // Closing the host's job handle also terminates remaining children.
                for (int i = 0; i < 100 && task.GetInstances(0).Count != 0; i++) Thread.Sleep(100);
                if (task.GetInstances(0).Count != 0) throw new IOException("Desktop gateway did not stop");
            }
            if (uninstall) folder.DeleteTask(name, 0);
        }
        if (!uninstall) return;
        foreach (string name in InstalledTasks(folder, versions, true)) {
            dynamic task = FindTask(folder, name);
            if (task == null) continue; // A finishing update removes its own task.
            if (task.GetInstances(0).Count != 0) throw new IOException("Desktop update still running");
            folder.DeleteTask(name, 0);
        }

        string legacy = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".nanoassistant");
        string install = Environment.GetEnvironmentVariable("NANO_INSTALL_ROOT");
        string data = InstalledDataRoot();
        if (install == null && data != null) RemoveOwnedPointers(Path.Combine(data, "nano"), versions);
        RemoveOwnedPointers(install ?? legacy, versions);
    }

    static void RemoveOwnedPointers(string install, string versions) {
        install = StripVerbatimPrefix(install);
        string normalizedVersions = CanonicalPath(versions).TrimEnd('\\', '/');
        string connections = Path.Combine(install, "connections");
        if (!Directory.Exists(connections)) return;
        foreach (string connection in Directory.GetDirectories(connections)) {
            var active = Read(connection, ".desktop-active.json");
            object owner, root;
            if (active != null && active.TryGetValue("managed_by", out owner) && Equals(owner, "crewden-desktop") &&
                active.TryGetValue("version_root", out root) && root is string) {
                string parent = Path.GetDirectoryName(StripVerbatimPrefix((string)root));
                if (!String.IsNullOrEmpty(parent) &&
                    String.Equals(CanonicalPath(parent).TrimEnd('\\', '/'), normalizedVersions, StringComparison.OrdinalIgnoreCase))
                    File.Delete(Path.Combine(connection, ".desktop-active.json"));
            }
        }
    }

    static void RetireStandalone(dynamic folder, string config) {
        string legacyKey = StandaloneKey(config);
        dynamic standalone = FindTask(folder, legacyKey);
        if (standalone == null) return;
        if (standalone.GetInstances(0).Count != 0) {
            try { Request(legacyKey, WindowsPipeCall.Stop("0", "")); }
            catch (Exception) { }
            for (int i = 0; i < 100 && standalone.GetInstances(0).Count != 0; i++) Thread.Sleep(100);
            try { standalone.Stop(0); } catch (Exception) { }
        }
        try { folder.DeleteTask(legacyKey, 0); } catch (Exception) { }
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
    static dynamic Register(dynamic service, dynamic folder, string name, bool login, string args, string description, int priority) {
        dynamic def = service.NewTask(0);
        def.RegistrationInfo.Description = description;
        def.Principal.UserId = User.Value;
        def.Principal.LogonType = 3; // TASK_LOGON_INTERACTIVE_TOKEN
        def.Principal.RunLevel = 0;
        def.Settings.Priority = priority;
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
        return folder.RegisterTaskDefinition(name, def, 6, User.Value, null, 3);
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
    static void CleanupFinishedUpdateTasks(dynamic folder, string taskKey, string keepName) {
        try {
            foreach (dynamic existing in folder.GetTasks(0)) {
                string existingName = existing.Name;
                if (String.Equals(existingName, keepName, StringComparison.OrdinalIgnoreCase)) continue;
                if (!IsUpdateTaskForBase(existingName, taskKey)) continue;
                try {
                    if (existing.GetInstances(0).Count == 0) DeleteTaskIfPresent(folder, existingName);
                } catch { }
            }
        } catch { }
    }
    static void ScheduleWorker(string config, string taskKey, string operation, string package) {
        Guid opId = Guid.Parse(operation);
        dynamic service = Activator.CreateInstance(Type.GetTypeFromProgID("Schedule.Service"));
        service.Connect();
        dynamic folder = service.GetFolder("\\");
        // Scope update tasks per operationId so a finishing task can never drop or delete a newer operation.
        string name = UpdateTaskName(taskKey, opId);
        CleanupFinishedUpdateTasks(folder, taskKey, name);
        dynamic task = FindTask(folder, name);
        if (task != null && task.GetInstances(0).Count > 0) return;
        task = Register(service, folder, name, false, WindowsHostCall.WorkerArguments(config: Quote(config), operation: opId.ToString(), package: Quote(package)), "Crewden update coordinator", BackgroundTaskPriority);
        task.Run(null);
    }
    static readonly string[] DesktopProxyEnvKeys = new[] {
        "HTTP_PROXY", "http_proxy", "HTTPS_PROXY", "https_proxy",
        "ALL_PROXY", "all_proxy", "NO_PROXY", "no_proxy",
        "NODE_USE_ENV_PROXY", "CREWDEN_DESKTOP_PROXY_BROKER_URL", "CREWDEN_DESKTOP_PROXY_GENERATION"
    };
    static bool IsLiveCrewdenDesktopProcessName(string processName) {
        return String.Equals(processName, "CrewdenDesktop", StringComparison.OrdinalIgnoreCase) ||
            String.Equals(processName, "crewden-desktop", StringComparison.OrdinalIgnoreCase);
    }
    static bool IsLiveCrewdenDesktopPid(int pid) {
        if (pid <= 0) return false;
        try {
            using (var proc = Process.GetProcessById(pid)) {
                return !proc.HasExited && IsLiveCrewdenDesktopProcessName(proc.ProcessName);
            }
        } catch {
            return false;
        }
    }
    static void ApplyDesktopProxyBrokerEnv(string desktopHome) {
        desktopHome = StripVerbatimPrefix(desktopHome);
        foreach (string key in DesktopProxyEnvKeys) {
            Environment.SetEnvironmentVariable(key, null);
        }
        if (String.IsNullOrEmpty(desktopHome)) return;
        Dictionary<string, object> desc;
        try {
            desc = Read(desktopHome, "proxy-broker.json");
        } catch {
            return;
        }
        if (desc == null) return;
        object portObj, tokenObj, genObj, pidObj;
        if (!desc.TryGetValue("port", out portObj) || !desc.TryGetValue("token", out tokenObj)
            || !desc.TryGetValue("generation", out genObj) || !desc.TryGetValue("pid", out pidObj))
            return;
        int port, pid;
        try {
            port = Convert.ToInt32(portObj);
            pid = Convert.ToInt32(pidObj);
        } catch {
            return;
        }
        string token = tokenObj as string;
        string generation = genObj as string;
        if (port <= 0 || port > 65535 || String.IsNullOrEmpty(token) || String.IsNullOrEmpty(generation))
            return;
        if (!IsLiveCrewdenDesktopPid(pid)) return;
        string brokerUrl = "http://crewden:" + token + "@127.0.0.1:" + port;
        string noProxy = "localhost,127.0.0.1,::1,[::1]";
        Environment.SetEnvironmentVariable("CREWDEN_DESKTOP_PROXY_BROKER_URL", brokerUrl);
        Environment.SetEnvironmentVariable("CREWDEN_DESKTOP_PROXY_GENERATION", generation);
        Environment.SetEnvironmentVariable("NODE_USE_ENV_PROXY", "1");
        Environment.SetEnvironmentVariable("HTTP_PROXY", brokerUrl);
        Environment.SetEnvironmentVariable("http_proxy", brokerUrl);
        Environment.SetEnvironmentVariable("HTTPS_PROXY", brokerUrl);
        Environment.SetEnvironmentVariable("https_proxy", brokerUrl);
        Environment.SetEnvironmentVariable("ALL_PROXY", brokerUrl);
        Environment.SetEnvironmentVariable("all_proxy", brokerUrl);
        Environment.SetEnvironmentVariable("NO_PROXY", noProxy);
        Environment.SetEnvironmentVariable("no_proxy", noProxy);
    }
    static string ResolveDesktopHomeForProxy(string package, string config) {
        string existing = Environment.GetEnvironmentVariable("CREWDEN_DESKTOP_HOME");
        if (!String.IsNullOrEmpty(existing)) return existing;
        string candidate = Path.GetFullPath(Path.Combine(package, @"..\.."));
        if (Directory.Exists(Path.Combine(candidate, "versions"))) return candidate;
        // Under --dev-repo-root, package is the repo root (no sibling versions\); derive
        // sibling desktop\ from `<root>\nano\connections\<id>\config.yaml`.
        string configDir = !String.IsNullOrEmpty(config) ? Path.GetDirectoryName(config) : null;
        if (!String.IsNullOrEmpty(configDir)) {
            string siblingDesktop = Path.GetFullPath(Path.Combine(configDir, @"..\..\..\desktop"));
            if (File.Exists(Path.Combine(siblingDesktop, "proxy-broker.json")) ||
                Directory.Exists(Path.Combine(siblingDesktop, "versions")))
                return siblingDesktop;
            string legacyNano = Path.GetFullPath(Path.Combine(
                Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".nanoassistant", "connections"));
            if (configDir.StartsWith(legacyNano + "\\", StringComparison.OrdinalIgnoreCase)) {
                string defaultDesktop = Path.Combine(
                    Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "CrewdenDesktop");
                if (File.Exists(Path.Combine(defaultDesktop, "proxy-broker.json")))
                    return defaultDesktop;
            }
        }
        string data = InstalledDataRoot();
        if (!String.IsNullOrEmpty(data) && !String.IsNullOrEmpty(configDir)) {
            string dataNano = Path.GetFullPath(Path.Combine(data, "nano"));
            if (configDir.StartsWith(dataNano + "\\", StringComparison.OrdinalIgnoreCase)) {
                string dataDesktop = Path.Combine(data, "desktop");
                if (File.Exists(Path.Combine(dataDesktop, "proxy-broker.json")) ||
                    Directory.Exists(Path.Combine(dataDesktop, "versions")))
                    return dataDesktop;
            }
        }
        return null;
    }
    static void ApplyDesktopHostEnv(string package, string config) {
        Environment.SetEnvironmentVariable("CREWDEN_DESKTOP_MANAGED", "1");
        string desktopHome = ResolveDesktopHomeForProxy(package, config);
        if (!String.IsNullOrEmpty(desktopHome) && String.IsNullOrEmpty(Environment.GetEnvironmentVariable("CREWDEN_DESKTOP_HOME")))
            Environment.SetEnvironmentVariable("CREWDEN_DESKTOP_HOME", desktopHome);
        string data = InstalledDataRoot();
        if (data != null && Environment.GetEnvironmentVariable("NANO_INSTALL_ROOT") == null)
            Environment.SetEnvironmentVariable("NANO_INSTALL_ROOT", Path.Combine(data, "nano"));
        ApplyDesktopProxyBrokerEnv(desktopHome);
    }
    static int Worker(string config, string operation, string package) {
        Guid opId = Guid.Parse(operation);
        ApplyDesktopHostEnv(package, config);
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
            dynamic service = Activator.CreateInstance(Type.GetTypeFromProgID("Schedule.Service"));
            service.Connect();
            dynamic folder = service.GetFolder("\\");
            DeleteTaskIfPresent(folder, UpdateTaskName(TaskKey(config), opId));
            DeleteLegacyUpdateTaskIfMatches(folder, TaskKey(config), opId);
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
        var active = Read(folder, ".desktop-active.json");
        var change = Read(folder, ".desktop-switch.json");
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
        string activeVersionRoot = GetString(active, "version_root");
        if (sha != null && Regex.IsMatch(sha, @"\A[a-f0-9]{64}\z")) {
            string versionsDir = Path.GetDirectoryName(Package);
            if (!String.IsNullOrEmpty(activeVersionRoot)) {
                string candidateParent = Path.GetDirectoryName(StripVerbatimPrefix(activeVersionRoot));
                if (!String.IsNullOrEmpty(candidateParent) && Directory.Exists(candidateParent)) versionsDir = candidateParent;
            }
            string selected = Path.Combine(versionsDir, sha);
            if (File.ReadAllText(Path.Combine(selected, ".ready")).Trim() != sha)
                throw new Exception("Desktop Windows release has not finished preparation");
            return selected;
        }
        if (!String.IsNullOrEmpty(activeVersionRoot)) {
            string root = StripVerbatimPrefix(activeVersionRoot);
            if (!String.IsNullOrEmpty(root) && File.Exists(Path.Combine(root, @"apps\node\lib\cli.js")))
                return root;
        }
        if (File.Exists(Path.Combine(Package, @"apps\node\lib\cli.js")))
            return Package;
        throw new Exception("Invalid active Crewden Desktop Windows release identity");
    }
    static string Birth(int pid) {
        IntPtr handle = OpenProcess(0x101000, false, pid);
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

    static void Request(string pipeKey, WindowsPipeCall command) {
        using (var pipe = new NamedPipeClientStream(".", pipeKey, PipeDirection.InOut, PipeOptions.None, TokenImpersonationLevel.Identification)) {
            pipe.Connect(5000);
            using (var writer = new StreamWriter(pipe, Utf8, 1024, true))
            using (var reader = new StreamReader(pipe, Utf8, false, 1024, true)) {
                writer.WriteLine(command.Encode()); writer.Flush();
                string reply = reader.ReadLine();
                if (reply == null) throw new IOException("Desktop gateway control channel closed");
                if (reply != WindowsPipeCall.Acknowledged) throw new Exception(reply);
            }
        }
    }
    static NamedPipeServerStream ControlPipe(string pipeKey) {
        var acl = new PipeSecurity();
        acl.SetAccessRuleProtection(true, false);
        acl.AddAccessRule(new PipeAccessRule(new SecurityIdentifier(WellKnownSidType.NetworkSid, null), PipeAccessRights.FullControl, AccessControlType.Deny));
        acl.AddAccessRule(new PipeAccessRule(User, PipeAccessRights.FullControl, AccessControlType.Allow));
        return new NamedPipeServerStream(pipeKey, PipeDirection.InOut, 1, PipeTransmissionMode.Byte, PipeOptions.Asynchronous, 4096, 4096, acl);
    }
    static string ResolveNodeBinary(string package) {
        string bundled = Path.Combine(package, @"runtime\node.exe");
        if (File.Exists(bundled)) return bundled;
        string envNode = Environment.GetEnvironmentVariable("CREWDEN_NODE_BIN");
        if (!String.IsNullOrEmpty(envNode) && File.Exists(envNode)) return envNode;
        string pin = Path.Combine(package, @"packaging\node-version");
        if (File.Exists(pin)) {
            string version = File.ReadAllText(pin).Trim();
            string cached = Path.Combine(package, @".cache\desktop-archives", "node-v" + version + "-win-x64", "node.exe");
            if (File.Exists(cached)) return cached;
        }
        return bundled;
    }
    static int Serve(string config, string taskKey, string pipeKey, int grace, string encodedOrigin) {
        string package = SelectedPackage(config);
        ApplyDesktopHostEnv(package, config);
        string node = ResolveNodeBinary(package);
        string args = Quote(node) + " " + Quote(Path.Combine(package, @"apps\node\lib\cli.js")) + " --foreground --config " + Quote(config);
        if (!String.IsNullOrEmpty(encodedOrigin) && encodedOrigin != "-" && encodedOrigin != "$(Arg0)")
            args += " --im-service-url " + Quote(Utf8.GetString(Convert.FromBase64String(encodedOrigin)));
        using (var pipe = ControlPipe(pipeKey))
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
                                        } else ScheduleWorker(config, taskKey, request.Operation.Value.ToString(), package);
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
            int[] crashBackoffMs = new int[] { 1000, 2000, 5000, 15000 };
            int rapidCrashStreak = 0;
            try {
                while (true) {
                    var runTimer = Stopwatch.StartNew();
                    lock (gate) {
                        if (graceful.WaitOne(0)) break;
                        // Refresh proxy-broker.json env on every spawn so dead ports are never reused.
                        ApplyDesktopHostEnv(package, config);
                        child = new GatewayJob(node, args, package, Path.Combine(Path.GetDirectoryName(config), "gateway.log"));
                    }
                    try { child.Wait(); }
                    finally { lock (gate) { child.Dispose(); child = null; } }
                    runTimer.Stop();
                    if (graceful.WaitOne(0)) break;
                    dynamic scheduler = Activator.CreateInstance(Type.GetTypeFromProgID("Schedule.Service"));
                    scheduler.Connect();
                    dynamic folder = scheduler.GetFolder("\\");
                    dynamic task = FindTask(folder, taskKey);
                    if (task == null) return 1;
                    if (!Enabled(task)) return 0;
                    int waitMs = 2000;
                    if (runTimer.ElapsedMilliseconds < 5000) {
                        waitMs = crashBackoffMs[Math.Min(rapidCrashStreak, crashBackoffMs.Length - 1)];
                        rapidCrashStreak++;
                    } else {
                        rapidCrashStreak = 0;
                    }
                    // Back off rapid deterministic startup crashes while preserving recovery after transient exits.
                    if (graceful.WaitOne(waitMs)) break;
                    if (!Enabled(FindTask(folder, taskKey))) return 0;
                }
                return 0;
            } finally {
                graceful.Set();
                control.Join(5000);
            }
        }
    }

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
                log = CreateFile(logPath, 4, 3, ref security, 4, 0x80, IntPtr.Zero);
                Check(log != new IntPtr(-1));
                var startup = new Startup {Size = Marshal.SizeOf(typeof(Startup)), Flags = 0x100,
                    Input = input.ClientSafePipeHandle.DangerousGetHandle(), Output = log, Error = log};
                Environment.SetEnvironmentVariable("CREWDEN_SUPERVISED_GATEWAY", "1");
                Check(CreateProcess(node, new StringBuilder(args), IntPtr.Zero, IntPtr.Zero, true, 0x08000004,
                    IntPtr.Zero, cwd, ref startup, out info));
                process = info.Process;
                Check(AssignProcessToJobObject(job, process));
                Pid = info.Pid;
                Birth = DesktopGatewayHost.Birth(process);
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
            } catch (IOException) { }
            uint wait = WaitForSingleObject(process, (uint)grace);
            Check(wait == 0 || wait == 258);
            Check(TerminateJobObject(job, 0));
            for (int i = 0; i < 100; i++) {
                Accounting counts;
                Check(QueryInformationJobObject(job, 1, out counts, Marshal.SizeOf(typeof(Accounting)), IntPtr.Zero));
                if (counts.ActiveProcesses == 0) return;
                Thread.Sleep(50);
            }
            throw new Exception("The Desktop Gateway job still has running processes");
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
