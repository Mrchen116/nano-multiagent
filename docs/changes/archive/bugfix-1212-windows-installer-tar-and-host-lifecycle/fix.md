# bugfix-1212: Windows 安装器、Unicode tar 解压与主机宿主生命周期修复

## 原始问题

覆盖 Windows 安装、种子/OTA 解压与 GatewayHost / DesktopGatewayHost 生命周期中的 9 项缺陷（BUG-W02、W08、W09、W10、W11、W12、W13、W27、W28）：

1. **BUG-W02（P0）**：Windows 内置 `System32\tar.exe` 使用窄 ANSI `argv`，在英文系统（CP1252）下将含中文等非 ACP Unicode 字符的归档路径或 `-C` 目标路径破坏为 `??`，导致首次种子解压与 OTA 更新失败。
2. **BUG-W08（P1 / DEC-W02）**：自定义安装目录浏览时未自动追加默认子目录，且 `PrepareInstall` 拒绝用户新建空目录或提权管理员（`TokenOwner` 为 `BUILTIN\Administrators`）保留 `data\` 目录后的重装。
3. **BUG-W09（P1）**：`DesktopGatewayHost.cs` 与 `GatewayHost.cs` 的 `Birth(int pid)` 仅忽略 `ERROR_INVALID_PARAMETER (87)`，当旧 PID 被 SYSTEM / 提权 / PPL 进程复用返回 `ERROR_ACCESS_DENIED (5)` 时抛出异常，卡死状态查询、启停、锁回收与更新流程。
4. **BUG-W10（P1）**：`DesktopGatewayHost.cs::StopInstallation` 的覆盖安装（`prepare-overwrite`）分支对旧版 `CrewdenDesktop.exe --stop` 无超时与异常兜底，损坏或卡死的旧可执行文件会无限阻塞或中断修复安装。
5. **BUG-W11（P1）**：`CrewdenDesktop.iss` 卸载阶段未先判断 `DesktopGatewayHost.exe` 是否存在（被 Defender 隔离时用户无法卸载）；`StopInstallation` 停止运行中任务时仅捕获 `TimeoutException`，管道关闭竞态会导致未能回退到 `task.Stop(0)`。
6. **BUG-W12（P1 / DEC-W03）**：`CrewdenDesktop.iss` 在 `ssPostInstall` 才检测并在线安装 WebView2 Runtime，离线或受防火墙拦截失败后会遗留已写入的文件、快捷方式与注册表项。
7. **BUG-W13（P1）**：`update-worker.ts` 在启动并验证新版本前就覆盖写入 `.desktop-active.json`，切换期间崩溃或断电会将活跃指针永久留在未验证目标版本上，未能复用 `.desktop-switch.json` 租约回退语义。
8. **BUG-W27（P2 / DEC-W04）**：`CrewdenDesktop.iss` `MinVersion=10.0` 未限定 Windows 10 1809+（`10.0.17763`，对应 ConPTY / .NET 4.7.2 / 内置 `tar.exe` & `curl.exe` 基线）。
9. **BUG-W28（P2）**：
   - `DesktopGatewayHost.cs` 在 `Serve()` 重启循环未刷新 `ApplyDesktopHostEnv`，导致代理端口变更后复用过期配置；`--dev-repo-root` 下 `package\..\..` 不含 `versions\` 时未能从 `config` 派生同级 `desktop\proxy-broker.json`；`task.Run` 返回值未判空就调用 `started.Stop()`；
   - `DesktopGatewayHost.cs` 与 `GatewayHost.cs` 的 `Stop` 路径在管道超时/断开时未统一回退到进程/任务终止；`Read()` 与 `SelectedPackage()` 缺少共享冲突重试与安全字典访问，瞬时文件锁或损坏的 switch JSON 会导致 `Serve()` 崩溃；
   - `GatewayHost.cs` 缺少 `StripVerbatimPrefix` 且未设置 `def.Settings.Priority = 4`。

## 修复

- **Unicode 安全 `.tar.gz` 解压（BUG-W02）**：
  - `apps/desktop/src/local_node/archive.rs`：`extract_tar_members` 改用 `fs::File::open(archive)` 作为 `Stdio::from(file)` 标准输入并配合 `Command::current_dir(normalize_windows_verbatim_path(dest))` 调用 `tar -xzf - [members...]`，避免经 `tar.exe` 窄字符 `argv` 传递非 ACP 路径；同时校验 `members` 拒绝 `-` 选项注入、绝对路径与 `..` 穿越。
  - `apps/node/src/update-slot-integrity.ts` 与 `apps/node/src/update-worker.ts`：新增 `extractTarGz(archivePath, destDir, signal)`，通过 `createReadStream(archivePath)` 管道写入 `execFile(TAR_BIN, ['-xzf', '-'], { cwd: workDir })` 替换全部 `tar -xzf <archive> -C <dest>` 调用，兼容 `release-commands.cjs` 预加载测试桩并正确处理 Unicode 路径与中止信号。
- **Windows 安装器（BUG-W08 / W11 / W12 / W27）**：
  - `packaging/desktop/windows/CrewdenDesktop.iss`：设置 `MinVersion=10.0.17763` 并保持 `AppendDefaultDirName=no`（因 `DefaultDirName` 以 `\bin` 结尾，避免“浏览”向用户新建目录追加 `\bin`，空目录与管理员重装由 `PrepareInstall` 放行）；卸载阶段增加 `if FileExists(HostExe) then` 守卫；将 `IsWebView2Installed()` 与 `MicrosoftEdgeWebView2Setup.exe /silent /install` 前移至 `PrepareToInstall`（早于目录创建、停止旧服务及 `[Files]`/`[Icons]`/`[Registry]` 写入）并提供清晰中英文离线独立安装包指引，移除 `ssPostInstall` 安装逻辑。
  - `packaging/desktop/windows/install-location.ps1`：调整非空无关目录拒绝测试顺序以与 DEC-W02 允许用户新建空目录的契约保持一致。
- **DesktopGatewayHost 与 GatewayHost 生命周期加固（BUG-W08 / W09 / W10 / W11 / W13 / W28）**：
  - `packaging/desktop/windows/DesktopGatewayHost.cs`：
    - `PrepareInstall` 识别 `User` 与提权 `TokenOwner`（`WindowsIdentity.GetCurrent().Owner`）；允许非根、非重解析点、归属合法的完全空目录并施加受保护单用户 ACL；非空目录仅允许既有 Crewden Desktop 目录（匹配受保护 ACL 或含 `CrewdenDesktop.exe`/`DesktopGatewayHost.exe`/`data\{desktop,nano,webview}` 标记）并修复 ACL，其余非空目录拒绝且不改 ACL。
    - `Birth(int pid)` 对 `error == 87 || error == 5` 统一返回 `""`。
    - `StopInstallation` 统一以 `try/catch` + `WaitForExit(35000)` 包裹覆盖安装与卸载的 `--stop` 调用并回退到进程 `Kill()`；任务管道停止改为 `catch (Exception)` 回退 `task.Stop(0)`；`InstalledTasks` 与 `RemoveOwnedPointers` 新增 `CanonicalPath` 统一展开 8.3 短路径与 verbatim 前缀，避免安装路径含 8.3 短段（如 `ADMINI~1`）时卸载遗留计划任务。
    - `Stop` 对 `TimeoutException`/`IOException` 回退 `TerminateMatchingProcess` 与 `task.Stop(0)`（保留身份不匹配异常抛出）；`Start` 退出栅栏保护判空 `started != null`。
    - `Serve()` 每次重启循环迭代刷新 `ApplyDesktopHostEnv(package, config)`，并在 `ResolveDesktopHomeForProxy` 支持从 `config` 推导 `--dev-repo-root` 同级 `desktop\proxy-broker.json`。
    - `Read()` 增加 `FileShare.ReadWrite | FileShare.Delete` 共享冲突重试及格式异常容错；`SelectedPackage()` 使用 `TryGetValue` 安全取值并严格校验 `.desktop-switch.json` 与 `.node-update.json` 活跃租约。
  - `packaging/windows-host/GatewayHost.cs`：
    - `Birth(int pid)` 对 `error == 87 || error == 5` 返回 `""`；
    - 补齐 `StripVerbatimPrefix`、`TerminateMatchingProcess`、`Stop` 管道异常回退、`def.Settings.Priority = 4` 以及加固后的 `Read()`/`SelectedPackage()`。
- **Desktop OTA 延迟提交 `.desktop-active.json`（BUG-W13）**：
  - `apps/node/src/update-worker.ts`：桌面端 OTA 切换先写 `.desktop-switch.json` 并启动/验证新版本，待 `verify(target, old.pid)` 成功后才原子提交 `.desktop-active.json`、清理 `.desktop-switch.json` 并通知宿主重载。

## 验证

- `pnpm install --frozen-lockfile --prefer-offline --config.package-import-method=copy && pnpm build`：全部 9 个 workspace 包编译通过。
- `./tests/integration/windows/build-helpers.ps1`：`GatewayHost.exe`、`DesktopGatewayHost.exe`、`WindowsJobRunner.exe` 全部零告警编译通过。
- `node --test apps/node/tests/desktop-windows-host.test.mjs`：2 passed（覆盖 BUG-W08 空目录/无关目录/保留 `data\` 目录、BUG-W09 `Birth` 系统 PID、BUG-W10 损坏壳覆盖停止、BUG-W13/W28 `.desktop-switch.json` 活跃租约选择与损坏回退、`--dev-repo-root` 同级 `proxy-broker.json` 发现）。
- `node --test apps/node/tests/windows-host.test.mjs`：2 passed（覆盖 BUG-W09 `Birth`、BUG-W28 `\\?\` 路径、损坏 `.windows-switch.json` 回退及 `Priority == 4`）。
- `pnpm exec vitest run --no-file-parallelism apps/node/tests/node-updater.test.ts apps/node/tests/update-worker-pipeline.test.ts apps/node/tests/update-worker-windows-integrity.test.ts apps/node/tests/desktop-update-publication.test.ts apps/node/tests/update-process.test.ts`：5 files / 27 tests passed（覆盖中文+空格路径 `extractTarGz` 回归与 `.desktop-active.json` 验证后提交顺序）。
- `cargo test --locked --manifest-path apps/desktop/Cargo.toml --lib local_node`：18 passed（覆盖中文+空格路径 `extract_tar_gz` / `extract_tar_members` 及不安全成员路径拦截）。
- `ISCC.exe packaging\desktop\windows\CrewdenDesktop.iss`：Inno Setup 6.7.3 编译通过（exit 0）。
- `python scripts/check_source_size.py`：阻断 0 份（exit 0）。
