using Microsoft.Win32;
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Net;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;

internal static class Launcher {
    static readonly string Self = Assembly.GetExecutingAssembly().Location;
    static readonly string Shortcut = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Programs), "Crewden.lnk");
    const string Scheme = @"Software\Classes\crewden";
    const int AsfwAny = -1;

    [DllImport("user32.dll")]
    static extern bool SetForegroundWindow(IntPtr hWnd);

    [DllImport("user32.dll")]
    static extern bool AllowSetForegroundWindow(int processId);

    static void BringToFront(Form window) {
        if (window == null || window.IsDisposed) return;
        if (window.WindowState == FormWindowState.Minimized)
            window.WindowState = FormWindowState.Normal;
        window.TopMost = true;
        window.Show();
        window.Activate();
        SetForegroundWindow(window.Handle);
        window.TopMost = false;
    }

    static DialogResult ShowDialogBox(string text, string caption, MessageBoxButtons buttons,
        MessageBoxIcon icon, MessageBoxDefaultButton defaultButton) {
        using (var owner = new Form {
            TopMost = true,
            ShowInTaskbar = false,
            FormBorderStyle = FormBorderStyle.None,
            StartPosition = FormStartPosition.CenterScreen,
            Size = new Size(1, 1),
            Opacity = 0
        }) {
            owner.Show();
            owner.Activate();
            SetForegroundWindow(owner.Handle);
            return MessageBox.Show(owner, text, caption, buttons, icon, defaultButton);
        }
    }

    // ProcessStartInfo.ArgumentList is unavailable on the inbox .NET Framework.
    static string Quote(string value) {
        return "\"" + Regex.Replace(value, "(\\\\*)(\"|$)", delegate(Match m) {
            return new string('\\', m.Groups[1].Length * 2) + (m.Groups[2].Length == 0 ? "" : "\\\"");
        }) + "\"";
    }
    internal static string Run(string exe, params string[] args) {
        var info = new ProcessStartInfo(exe, String.Join(" ", args.Select(Quote))) {
            UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true,
            StandardOutputEncoding = Encoding.UTF8, StandardErrorEncoding = Encoding.UTF8
        };
        using (var process = Process.Start(info)) {
            var output = process.StandardOutput.ReadToEndAsync();
            var error = process.StandardError.ReadToEndAsync();
            process.WaitForExit();
            if (process.ExitCode != 0)
                throw new InvalidOperationException((error.Result + "\n" + output.Result).Trim());
            return output.Result.Trim();
        }
    }
    static void Register(string exe, bool firstOnly) {
        using (var current = Registry.CurrentUser.OpenSubKey(Scheme)) {
            if (firstOnly && (current != null || File.Exists(Shortcut))) return;
        }
        dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
        dynamic link = shell.CreateShortcut(Shortcut);
        link.TargetPath = exe;
        link.WorkingDirectory = Path.GetDirectoryName(exe);
        link.Description = "Crewden 电脑端";
        link.Save();
        using (var key = Registry.CurrentUser.CreateSubKey(Scheme)) {
            key.SetValue("", "URL:Crewden");
            key.SetValue("URL Protocol", "");
            using (var command = key.CreateSubKey(@"shell\open\command"))
                command.SetValue("", Quote(exe) + " uri \"%1\"");
        }
    }
    static string Candidate(string hash) { return Path.Combine(Package.Home, "installers", hash); }
    static void Install(string source) {
        Package.PrivateRoot();
        var hash = Package.Hash(source);
        var directory = Candidate(hash);
        Directory.CreateDirectory(Path.GetDirectoryName(directory));
        if (!Directory.Exists(directory)) {
            var stage = Directory.CreateDirectory(directory + "-" + Guid.NewGuid().ToString("N")).FullName;
            try {
                var copy = Path.Combine(stage, Package.Setup);
                File.Copy(source, copy);
                Package.Check(Package.Hash(copy) == hash, "安装器发生变化，请重新下载。");
                File.Copy(Self, Path.Combine(stage, "Crewden.exe"));
                File.Copy(Self + ".config", Path.Combine(stage, "Crewden.exe.config"));
                try { Directory.Move(stage, directory); }
                catch (IOException) { if (!Directory.Exists(directory)) throw; }
            } finally { if (Directory.Exists(stage)) Directory.Delete(stage, true); }
        }
        Register(Path.Combine(directory, "Crewden.exe"), true);
    }
    static string GatewayTaskKey(string config) {
        var user = WindowsIdentity.GetCurrent().User;
        using (var digest = SHA256.Create())
            return "Crewden-Gateway-" + BitConverter.ToString(digest.ComputeHash(
                new UTF8Encoding(false).GetBytes(user.Value + "|" + Path.GetFullPath(config).ToUpperInvariant())
            )).Replace("-", "").Substring(0, 24);
    }
    static dynamic FindScheduledTask(dynamic folder, string name) {
        try { return folder.GetTask(name); }
        catch (Exception ex) {
            if (ex.HResult == unchecked((int)0x80070002)) return null;
            throw;
        }
    }
    static void DeleteScheduledTask(dynamic folder, string name) {
        dynamic task = FindScheduledTask(folder, name);
        if (task == null) return;
        task.Enabled = false;
        if (task.GetInstances(0).Count != 0) {
            task.Stop(0);
            for (int i = 0; i < 100 && task.GetInstances(0).Count != 0; i++) Thread.Sleep(100);
            if (task.GetInstances(0).Count != 0)
                throw new IOException("未能停止 Crewden 后台任务，请稍后重试。");
        }
        folder.DeleteTask(name, 0);
    }
    static List<string> FindUpdateTaskNames(dynamic folder, string baseKey) {
        var names = new List<string>();
        foreach (dynamic task in folder.GetTasks(0)) {
            string name = task.Name;
            if (String.Equals(name, baseKey + "-Update", StringComparison.OrdinalIgnoreCase) ||
                Regex.IsMatch(name, "^" + Regex.Escape(baseKey) + @"-Update-[0-9a-f]{32}$", RegexOptions.IgnoreCase)) {
                names.Add(name);
            }
        }
        return names;
    }
    static void CloseInstalledLaunchers() {
        int currentPid = Process.GetCurrentProcess().Id;
        string homePrefix = Path.GetFullPath(Package.Home).TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
        foreach (var process in Process.GetProcessesByName("Crewden")) {
            using (process) {
                if (process.Id == currentPid) continue;
                string exePath;
                try { exePath = process.MainModule.FileName; }
                catch (InvalidOperationException) { continue; }
                catch (Win32Exception ex) {
                    if (ex.NativeErrorCode == 5 || ex.NativeErrorCode == 299 || ex.NativeErrorCode == 87) continue;
                    throw;
                }
                if (!exePath.StartsWith(homePrefix, StringComparison.OrdinalIgnoreCase)) continue;
                try {
                    if (process.CloseMainWindow() && process.WaitForExit(3000)) continue;
                } catch (InvalidOperationException) { continue; }
                try {
                    process.Kill();
                    if (!process.WaitForExit(10000))
                        throw new IOException("未能关闭正在运行的 Crewden 窗口。");
                } catch (InvalidOperationException) { }
            }
        }
    }
    static void Uninstall() {
        // Acquire the prepare mutex before any destructive action so a concurrent update aborts cleanly with zero side effects.
        using (var mutex = new Mutex(false, Package.PrepareMutexName())) {
            try {
                if (!mutex.WaitOne(TimeSpan.FromSeconds(30)))
                    throw new IOException("其他安装或更新正在运行，请稍后重试。");
            } catch (AbandonedMutexException) { }
            try {
                var installRoot = Environment.GetEnvironmentVariable("NANO_INSTALL_ROOT") ??
                    Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".nanoassistant");
                var configs = Path.Combine(installRoot, "connections");
                var standaloneConnections = new List<KeyValuePair<string, string>>();
                if (Directory.Exists(configs)) {
                    foreach (var dir in Directory.GetDirectories(configs)) {
                        if (!File.Exists(Path.Combine(dir, ".windows-active.json"))) continue;
                        // Connections taken over by Crewden Desktop stay untouched.
                        if (File.Exists(Path.Combine(dir, ".desktop-active.json"))) continue;
                        var config = Path.Combine(dir, "config.yaml");
                        if (!File.Exists(config)) continue;
                        string versionRoot = null;
                        try {
                            var data = Package.Json.Deserialize<Dictionary<string, string>>(
                                File.ReadAllText(Path.Combine(dir, ".windows-active.json")));
                            string sha;
                            if (data != null && data.TryGetValue("sha256", out sha) && Package.Digest(sha))
                                versionRoot = Path.Combine(Package.Home, "versions", sha);
                        } catch (Exception) {
                            versionRoot = null;
                        }
                        standaloneConnections.Add(new KeyValuePair<string, string>(config, versionRoot));
                    }
                }

                dynamic scheduler = Activator.CreateInstance(Type.GetTypeFromProgID("Schedule.Service"));
                scheduler.Connect();
                dynamic folder = scheduler.GetFolder("\\");
                foreach (var entry in standaloneConnections) {
                    string baseKey = GatewayTaskKey(entry.Key);
                    foreach (string updateName in FindUpdateTaskNames(folder, baseKey)) {
                        var updateTask = FindScheduledTask(folder, updateName);
                        if (updateTask != null && updateTask.GetInstances(0).Count != 0)
                            throw new IOException("更新正在运行，请等待更新结束后重试。");
                    }
                }

                // Close any Manage/Connect windows launched from installers\<hash>\Crewden.exe before deleting files.
                CloseInstalledLaunchers();

                foreach (var entry in standaloneConnections) {
                    string config = entry.Key;
                    string versionRoot = entry.Value;
                    if (versionRoot != null &&
                        File.Exists(Path.Combine(versionRoot, "runtime", "node.exe")) &&
                        File.Exists(Path.Combine(versionRoot, "apps/node/lib/cli.js"))) {
                        Cli(versionRoot, "autostart-off", "--config", config);
                        Cli(versionRoot, "stop", "--config", config);
                    }
                    string key = GatewayTaskKey(config);
                    DeleteScheduledTask(folder, key);
                    DeleteScheduledTask(folder, key + "-Update");
                    foreach (string updateName in FindUpdateTaskNames(folder, key)) {
                        DeleteScheduledTask(folder, updateName);
                    }
                }

                if (Directory.Exists(Package.Home)) {
                    foreach (var subdir in new[] { "versions", "cache", "installers" }) {
                        var target = Path.Combine(Package.Home, subdir);
                        if (Directory.Exists(target) && (File.GetAttributes(target) & FileAttributes.ReparsePoint) == 0)
                            Package.RemoveTree(target);
                    }
                    foreach (var left in Directory.GetDirectories(Package.Home, "stage-*")) {
                        if (Regex.IsMatch(Path.GetFileName(left), @"\Astage-[0-9a-f]{32}\z") &&
                            (File.GetAttributes(left) & FileAttributes.ReparsePoint) == 0)
                            Package.RemoveTree(left);
                    }
                }

                if (File.Exists(Shortcut)) File.Delete(Shortcut);
                Registry.CurrentUser.DeleteSubKeyTree(Scheme, false);
            } finally { mutex.ReleaseMutex(); }
        }
    }
    internal static string ParseUri(string raw) {
        const string invalid = "无法识别此 Crewden 连接。";
        Package.Check(raw != null && raw.Length <= 4096 &&
            raw.IndexOfAny(new char[] {'&', '#', '\\', '"', '\r', '\n'}) < 0, invalid);
        const string withoutSlash = "crewden://connect?origin=";
        const string withSlash = "crewden://connect/?origin=";
        string encoded = null;
        if (raw.StartsWith(withoutSlash, StringComparison.OrdinalIgnoreCase))
            encoded = raw.Substring(withoutSlash.Length);
        else if (raw.StartsWith(withSlash, StringComparison.OrdinalIgnoreCase))
            encoded = raw.Substring(withSlash.Length);
        Package.Check(!String.IsNullOrEmpty(encoded), invalid);
        return Package.Origin(Uri.UnescapeDataString(encoded));
    }
    static string Cli(string root, params string[] args) {
        return Run(Path.Combine(root, "runtime", "node.exe"),
            new string[] { Path.Combine(root, "apps/node/lib/cli.js") }.Concat(args).ToArray());
    }
    static Form Window(string title, int height) {
        var form = new Form { Text = title, ClientSize = new Size(530, height), MinimumSize = new Size(470, height + 40),
            StartPosition = FormStartPosition.CenterScreen, AutoScaleMode = AutoScaleMode.Dpi,
            Font = new Font("Microsoft YaHei UI", 10F) };
        form.Shown += delegate { BringToFront(form); };
        return form;
    }
    static void RunConnectWindow(string origin, bool confirmed, EventWaitHandle activateEvent) {
        using (var window = Window("连接 Crewden", 150)) {
            var text = new Label { Dock = DockStyle.Fill, Padding = new Padding(20), Text = "正在获取 " + origin + " 指定的版本…" };
            window.Controls.Add(text);
            bool running = true;
            window.FormClosing += delegate(object sender, FormClosingEventArgs e) { e.Cancel = running; };
            Action<string> report = msg => window.Invoke(new Action(delegate { text.Text = msg; }));
            window.Shown += async delegate {
                try {
                    await Task.Run(delegate {
                        var manifest = Package.Manifest(origin);
                        var candidate = Candidate(manifest.installer.sha256);
                        var exe = Path.Combine(candidate, Package.Setup);
                        var gui = Path.Combine(candidate, "Crewden.exe");
                        Package.Check(File.Exists(exe) && File.Exists(gui) && new FileInfo(exe).Length == manifest.installer.size &&
                            Package.Hash(exe) == manifest.installer.sha256, "这台电脑还没有此 IM 指定的安装器。请返回网页重新下载、安装，再点击连接。");
                        if (!String.Equals(Self, gui, StringComparison.OrdinalIgnoreCase)) {
                            // Dispatch only a candidate whose original installer matches this IM.
                            Run(gui, "connect", origin);
                            return;
                        }
                        var root = Package.Prepare(manifest, report);
                        Register(gui, false);
                        report("请在默认浏览器中确认连接。完成后，回到 IM 查看电脑的上线状态。");
                        Cli(root, "setup", "--im-service-url", origin);
                    });
                    text.Text = "请回到原网页查看连接进度。";
                } catch (Exception error) {
                    text.Text = "连接未完成。请返回原网页重试。\n\n" + error.Message;
                } finally { running = false; }
                if (!confirmed && !String.Equals(text.Text, "请回到原网页查看连接进度。", StringComparison.Ordinal)) return;
                if (text.Text == "请回到原网页查看连接进度。") window.Close();
            };
            RegisteredWaitHandle waitHandle = null;
            if (activateEvent != null) {
                waitHandle = ThreadPool.RegisterWaitForSingleObject(activateEvent, delegate(object state, bool timedOut) {
                    if (timedOut || window.IsDisposed || !window.IsHandleCreated) return;
                    try { window.BeginInvoke(new Action(delegate { BringToFront(window); })); }
                    catch (ObjectDisposedException) { }
                    catch (InvalidOperationException) { }
                }, null, Timeout.Infinite, false);
            }
            try {
                Application.Run(window);
            } finally {
                if (waitHandle != null) {
                    using (var unregistered = new ManualResetEvent(false)) {
                        if (waitHandle.Unregister(unregistered))
                            unregistered.WaitOne(1000);
                    }
                }
            }
        }
    }
    static void Connect(string origin, bool confirmed) {
        if (confirmed) {
            RunConnectWindow(origin, true, null);
            return;
        }
        var sid = WindowsIdentity.GetCurrent().User.Value;
        var mutexName = @"Local\CrewdenConnect-" + sid;
        var activateName = @"Local\CrewdenConnectActivate-" + sid;
        bool createdNew;
        using (var connectLock = new Mutex(true, mutexName, out createdNew)) {
            if (!createdNew) {
                SignalExistingWindow(activateName);
                return;
            }
            try {
                using (var activateEvent = new EventWaitHandle(false, EventResetMode.AutoReset, activateName)) {
                    if (ShowDialogBox("允许这台电脑连接以下 IM 站点？\n\n" + origin,
                            "连接 Crewden", MessageBoxButtons.OKCancel, MessageBoxIcon.Question, MessageBoxDefaultButton.Button2)
                            != DialogResult.OK) return;
                    RunConnectWindow(origin, false, activateEvent);
                }
            } finally {
                try { connectLock.ReleaseMutex(); }
                catch (ApplicationException) { }
            }
        }
    }
    sealed class Connection {
        internal string Config;
        internal string Name;
        internal string Root {
            get {
                var data = Package.Json.Deserialize<Dictionary<string, string>>(File.ReadAllText(
                    Path.Combine(Path.GetDirectoryName(Config), ".windows-active.json")));
                Package.Check(Package.Digest(data["sha256"]), "电脑的当前版本无效。");
                var root = Path.Combine(Package.Home, "versions", data["sha256"]);
                Package.Check(File.Exists(Path.Combine(root, ".ready")), "请从原网页重新打开电脑端安装程序。");
                return root;
            }
        }
        public override string ToString() { return Name; }
    }
    static void SignalExistingWindow(string activateName) {
        AllowSetForegroundWindow(AsfwAny);
        for (int attempt = 0; attempt < 10; attempt++) {
            try {
                using (var existing = EventWaitHandle.OpenExisting(activateName)) {
                    existing.Set();
                    return;
                }
            } catch (WaitHandleCannotBeOpenedException) {
                Thread.Sleep(50);
            }
        }
    }
    static void Manage() {
        var sid = WindowsIdentity.GetCurrent().User.Value;
        var mutexName = @"Local\CrewdenManage-" + sid;
        var activateName = @"Local\CrewdenManageActivate-" + sid;
        bool createdNew;
        using (var singleInstance = new Mutex(true, mutexName, out createdNew)) {
            if (!createdNew) {
                SignalExistingWindow(activateName);
                return;
            }
            try {
                using (var activateEvent = new EventWaitHandle(false, EventResetMode.AutoReset, activateName))
                using (var window = Window("Crewden 电脑端", 200)) {
                    var panel = new FlowLayoutPanel { Dock = DockStyle.Fill, Padding = new Padding(14), AutoScroll = true };
                    var list = new ComboBox { DropDownStyle = ComboBoxStyle.DropDownList, Width = 465 };
                    var status = new Label { Width = 465, Height = 60, Text = "返回 IM 网页，点击「连接这台电脑」。" };
                    panel.Controls.Add(list);
                    panel.Controls.Add(status);
                    window.Controls.Add(panel);
                    var buttons = new List<Button>();
                    var root = Environment.GetEnvironmentVariable("NANO_INSTALL_ROOT") ??
                        Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".nanoassistant");
                    var configs = Path.Combine(root, "connections");
                    var connections = new List<Connection>();
                    if (Directory.Exists(configs)) foreach (var dir in Directory.GetDirectories(configs)) {
                        if (!File.Exists(Path.Combine(dir, ".windows-active.json"))) continue;
                        var item = new Connection { Config = Path.Combine(dir, "config.yaml"), Name = Path.GetFileName(dir) };
                        connections.Add(item);
                        list.Items.Add(item);
                    }
                    bool refreshingNames = false;
                    Func<string, Task> action = async verb => {
                        var selected = (Connection)list.SelectedItem;
                        if (selected == null) return;
                        list.Enabled = false;
                        buttons.ForEach(button => button.Enabled = false);
                        status.Text = "正在读取电脑状态…";
                        try {
                            status.Text = await Task.Run(delegate {
                                if (verb != "status") Cli(selected.Root, verb, "--config", selected.Config);
                                var auto = Cli(selected.Root, "autostart-status", "--config", selected.Config);
                                string state;
                                try { state = Cli(selected.Root, "status", "--config", selected.Config); }
                                catch (InvalidOperationException e) { state = e.Message; }
                                return state + "\n登录自启" + (auto == "enabled" ? "已开启" : "已关闭");
                            });
                        } catch (Exception error) { status.Text = error.Message; }
                        finally { list.Enabled = true; buttons.ForEach(button => button.Enabled = true); }
                    };
                    var labels = new[] { "启动", "停止", "开启登录自启", "关闭登录自启" };
                    var verbs = new[] { "start", "stop", "autostart-on", "autostart-off" };
                    for (int i = 0; i < labels.Length; i++) {
                        string verb = verbs[i];
                        var button = new Button { Text = labels[i], AutoSize = true, Enabled = list.Items.Count > 0 };
                        button.Click += async delegate { await action(verb); };
                        panel.Controls.Add(button);
                        buttons.Add(button);
                    }
                    list.SelectedIndexChanged += async delegate {
                        if (refreshingNames) return;
                        await action("status");
                    };
                    window.Shown += delegate {
                        if (list.Items.Count != 0) list.SelectedIndex = 0;
                        // Populate friendly connection names asynchronously so Application.Run displays the window immediately.
                        for (int idx = 0; idx < connections.Count; idx++) {
                            int itemIndex = idx;
                            var item = connections[idx];
                            Task.Run(delegate {
                                string resolved;
                                try {
                                    resolved = Run(Path.Combine(item.Root, "runtime/node.exe"), Path.Combine(item.Root, "connection-name.cjs"), item.Config);
                                } catch (Exception) {
                                    // Keep the repairable connection visible under its fallback folder name.
                                    return;
                                }
                                if (String.IsNullOrEmpty(resolved) || String.Equals(resolved, item.Name, StringComparison.Ordinal)) return;
                                if (window.IsDisposed || !window.IsHandleCreated) return;
                                try {
                                    window.BeginInvoke(new Action(delegate {
                                        if (window.IsDisposed || itemIndex >= list.Items.Count) return;
                                        item.Name = resolved;
                                        refreshingNames = true;
                                        try { list.Items[itemIndex] = item; }
                                        finally { refreshingNames = false; }
                                    }));
                                } catch (ObjectDisposedException) { }
                                catch (InvalidOperationException) { }
                            });
                        }
                    };
                    RegisteredWaitHandle waitHandle = ThreadPool.RegisterWaitForSingleObject(activateEvent, delegate(object state, bool timedOut) {
                        if (timedOut || window.IsDisposed || !window.IsHandleCreated) return;
                        try { window.BeginInvoke(new Action(delegate { BringToFront(window); })); }
                        catch (ObjectDisposedException) { }
                        catch (InvalidOperationException) { }
                    }, null, Timeout.Infinite, false);
                    try {
                        Application.Run(window);
                    } finally {
                        using (var unregistered = new ManualResetEvent(false)) {
                            if (waitHandle.Unregister(unregistered))
                                unregistered.WaitOne(1000);
                        }
                    }
                }
            } finally {
                try { singleInstance.ReleaseMutex(); }
                catch (ApplicationException) { }
            }
        }
    }
    [STAThread]
    static int Main(string[] args) {
        Application.EnableVisualStyles();
        ServicePointManager.SecurityProtocol = SecurityProtocolType.Tls12;
        bool unattended = args.Length > 0 && (args[0] == "prepare" || args[0] == "uninstall");
        try {
            if (args.Length == 0) Manage();
            else if (args.Length == 1 && args[0] == "uninstall") Uninstall();
            else if (args.Length == 2 && args[0] == "install") Install(Path.GetFullPath(args[1]));
            else if (args.Length == 2 && args[0] == "uri") Connect(ParseUri(args[1]), false);
            else if (args.Length == 2 && args[0] == "connect") Connect(Package.Origin(args[1]), true);
            else if (args.Length == 3 && args[0] == "prepare") {
                var m = Package.Manifest(Package.Origin(args[1]));
                Package.Check(Package.Digest(args[2]) && m.sha256 == args[2], "IM 已更换目标版本，请重试。");
                Package.Prepare(m, Console.WriteLine);
            } else throw new ArgumentException("无法识别此 Crewden 操作。");
            return 0;
        } catch (Exception error) {
            if (unattended) Console.Error.WriteLine(error.Message);
            else ShowDialogBox(error.Message, "Crewden", MessageBoxButtons.OK, MessageBoxIcon.Error, MessageBoxDefaultButton.Button1);
            return 1;
        }
    }
}
