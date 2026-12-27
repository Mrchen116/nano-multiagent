# bugfix-1192-windows-node-updater-and-host-stop

## 现象与背景

Windows 端节点更新器（`update-worker.ts`、`Package.cs`）与宿主机服务适配器（`DesktopGatewayHost.cs`、`GatewayHost.cs`、`Launcher.cs`、`windows-platform.ts`、`render-windows-host-contract.ts`）存在以下根因缺陷：

1. **更新缓存与版本槽位完整性盲信（外部 01 Node/C# + 我方 P1-4）**：
   - `update-worker.ts` 的 `prepareSplitArchiveUpdate` 仅凭 `.ready` 存在即短路返回，不校验 `.ready` 摘要、`layout.mjs verify` 或核心产物；当 `finalRuntimeRoot` / `finalVersionRoot` 残留未就绪目录或失效 junction 时，`publishDirectory` 直接返回 `false` 或抛错导致后续更新永久失败。
   - `packaging/windows/Package.cs` 的 `Cache()` 与 `Prepare()` 仅凭 `.complete` / `.ready` 与单个文件存在即跳过校验，未校验摘要内容与 `layout.mjs verify`；且当 `cache/<sha>` 存在损坏目录时 `Directory.Move(stage, final)` 永久失败。
2. **`update-worker.ts` Windows 路径、锁重试与 `%SystemRoot%` 硬编码（我方 P1-5、P2-8、P3-1）**：
   - `CURL_BIN` / `TAR_BIN` 硬编码 `C:\Windows\System32` 而未尊重 `%SystemRoot%` / `%WINDIR%`。
   - `downloadVerifiedAsset` 使用裸 `rename` 而非 `renameWithRetry`，易触发 Windows 杀毒/索引 `EPERM`/`EBUSY`。
   - 入口守卫与 `verify()` 中 `state.config_path === config.path` 未做 `realpathSync.native` + Windows 大小写/`\\?\` 规范化，遇 8.3 短路径或 junction 时静默退出或误判回滚。
3. **Windows Gateway 停止超时与 C# `Serve()` 控制线程死锁（外部 04）**：
   - `manageGateway` 调用 `windowsHost("stop", ...)` 使用固定 30s 超时，与可配 `shutdown_grace_seconds` 冲突；`update-worker.ts` 调用 `stop` 也未按 grace 缩放超时。
   - `DesktopGatewayHost.cs` 与 `GatewayHost.cs` 的 `Serve()` 控制线程在 `catch (IOException)` 中未检查 `graceful`，且主线程 `control.Join()` 阻塞在同步 `pipe.WaitForConnection()` 上，客户端早断时永久死锁。
4. **`-Update` 计划任务单槽位竞争与误删（外部候选 F）**：
   - `DesktopGatewayHost.cs` / `GatewayHost.cs` 将更新任务固定命名为 `<taskKey>-Update`，前一次更新收尾删任务阶段收到新操作时 `ScheduleWorker` 静默返回导致 `worker_lost`，或旧任务 `DeleteTask` 误删新任务。
5. **`PrepareInstall` 重试空私有目录误拒（外部候选 A）**：
   - Inno Setup 失败回滚后，之前由 `PrepareInstall` 创建的空私有目录（已设单用户受保护 DACL 且为空）因无 `data/` 子目录被二次安装拒为 `Folder already in use`。
6. **`.NET 4.x` 长路径支持、进程句柄异常处理、日志编码与构建脚本（我方 P1-2、P2-2/4/7/22、P3-4）**：
   - `DesktopGatewayHost.exe` 与 `GatewayHost.exe` 缺少 `.exe.config`（`Switch.System.IO.UseLegacyPathHandling=false;Switch.System.IO.BlockLongPaths=false`）及 `<longPathAware>true</longPathAware>` manifest。
   - `StopInstallation` 与 `Launcher.cs::CloseInstalledLaunchers` 未忽略 `Win32Exception(299/87)` 且 `desktopHome` 尾部反斜杠未规范化；`Worker()` 重定向 stdout/stderr 未设 UTF-8 编码。
   - `render-windows-host-contract.ts` 生成的 Inno Setup 参数未对路径尾部反斜杠做 `CommandLineToArgvW` 转义。
   - `build-windows-installer.ps1` 缺少用户级 `ISCC.exe` 兜底，`build-desktop-windows.ps1` 读取 manifest 缺少 `-Encoding UTF8`。

## 根因与修复方案

- **更新完整性与自愈**：
  - 新增 `apps/node/src/update-slot-integrity.ts`（并由 `update-worker.ts` 复用与导出）：
    - `resolveWindowsSystemBinary` 优先基于 `%SystemRoot%` / `%WINDIR%` 解析 `curl.exe`/`tar.exe`。
    - `canonicalizePathForComparison` / `isDirectEntrypoint` 使用 `realpathSync.native` + `\\?\` 剥离 + `win32` 大小写折叠，统一用于入口守卫与 `verify()` 路径比对；`downloadVerifiedAsset` 改用 `renameWithRetry`。
    - `isRuntimeSlotHealthy` 与 `verifyReadyVersionSlot` 在 `.ready` 快速路径前校验摘要、manifest、依赖边与 `layout.mjs verify`；发现损坏槽位或失效 junction 时在 publish lock 内隔离（rename aside + 安全清理）并重新解包发布，同时保留对冲突版本 manifest 的严格拒绝。
  - `packaging/windows/Package.cs`：`IsCacheComplete` / `IsVersionReady` 校验 `.complete`/`.ready` 摘要、关键文件与 `layout.mjs verify`；替换损坏槽位前先原子移走并用 `MoveDirectoryWithRetry` 重试瞬态锁冲突。
- **Windows 停止超时与 `Serve()` 异步管道退出**：
  - `apps/node/src/windows-platform.ts` 导出 `windowsStopTimeoutMs(graceSeconds)`（`max(30_000, graceMs + 25_000)`），`lifecycle.ts` 与 `update-worker.ts` 均按 grace 动态计算 stop 超时。
  - `DesktopGatewayHost.cs` 与 `GatewayHost.cs` 将控制管道切换为 `PipeOptions.Asynchronous` + `BeginWaitForConnection` + `WaitHandle.WaitAny([asyncWaitHandle, graceful])`，并在循环条件与 `catch (IOException)` 中检查 `graceful.WaitOne(0)`，彻底消除 `control.Join()` 死锁。
- **按 `operationId` 隔离更新计划任务**：
  - `DesktopGatewayHost.cs` 与 `GatewayHost.cs` 将更新任务命名为 `<taskKey>-Update-<operationGuidN>`，`Worker()` 仅删除自身任务；`InstalledTasks()` 与 `Launcher.cs::Uninstall()` 兼容发现并清理旧式 `-Update` 与新式 `-Update-<32hex>` 任务。
- **`PrepareInstall` 私有空目录重用 & 宿主健壮性**：
  - `DesktopGatewayHost.cs::PrepareInstall` 在验证 owner、非 reparse point 且 DACL SDDL 与受保护单用户 ACL 完全一致后，允许重用包含 `data/` 或完全为空的私有目录（仍拒绝任意已有继承权限或含无关文件的目录）。
  - `StopInstallation` 与 `Launcher.cs::CloseInstalledLaunchers` 规范化 `desktopHome`/`shell` 尾部斜杠，并安全跳过 `InvalidOperationException` 及 `Win32Exception` 5/299/87。
  - `DesktopGatewayHost.cs` 与 `GatewayHost.cs` 的 `Worker()` 显式设置 `StandardOutputEncoding = Utf8` / `StandardErrorEncoding = Utf8` 与 UTF-8 日志流。
- **长路径配置、Inno 参数转义与打包脚本**：
  - 新增 `packaging/windows-host/long-path.manifest`、`packaging/desktop/windows/DesktopGatewayHost.exe.config`、`packaging/windows-host/GatewayHost.exe.config`，并在所有构建/打包/测试脚本与 `.iss` 中编译嵌入 manifest 并随 `.exe` 一同分发 `.exe.config`。
  - `scripts/render-windows-host-contract.ts` 生成 `QuoteWindowsHostArg` 做 `CommandLineToArgvW` 规则转义并重新生成 `packaging/desktop/windows/WindowsHostArgs.generated.iss`。
  - 修复 `scripts/build-windows-installer.ps1`（`ISCC.exe` 兜底）与 `scripts/build-desktop-windows.ps1`（`-Encoding UTF8`）。

## 回归验证计划

1. 新增/扩展单元测试覆盖：
   - `apps/node/tests/update-worker-windows-integrity.test.ts`：`%SystemRoot%` 二进制解析、`canonicalizePathForComparison`/`isDirectEntrypoint`、损坏 `.ready` 版本与损坏/悬空 runtime 槽位自动恢复、冲突版本拒绝、`windowsStopTimeoutMs` 与 `manageGateway`/`update-worker` 行为。
   - 扩展 `apps/node/tests/desktop-windows-host.test.mjs`、`tests/unit/test_desktop_packaging.py`、`tests/unit/test_windows_packaging_pipeline.py` 验证 C# `Serve()` 异步退出、`operationId` 任务隔离、`PrepareInstall` 空目录重用、`Win32Exception(299/87)`、UTF-8 编码、`.exe.config` + `long-path.manifest` 打包与 Inno 参数尾部反斜杠转义。
2. 运行：
   - `pnpm exec tsx scripts/generate-client-contracts.ts --check`
   - `pnpm exec vitest run apps/node/tests/update-worker-windows-integrity.test.ts apps/node/tests/desktop-update-publication.test.ts apps/node/tests/update-worker-pipeline.test.ts apps/node/tests/headless-updater.test.ts apps/node/tests/update-process.test.ts apps/node/tests/lifecycle.test.ts apps/node/tests/node-windows-and-ready-fixes.test.ts`
   - `node --test apps/node/tests/desktop-windows-host.test.mjs apps/node/tests/windows-host-wire.test.mjs apps/node/tests/windows-host.test.mjs`
   - `pytest tests/unit/test_desktop_packaging.py tests/unit/test_windows_packaging_pipeline.py tests/contract/test_runtime_dependency_contract.py tests/contract/test_test_naming_and_size_contract.py -q`
   - `python3 scripts/check_source_size.py --base origin/develop` & `./scripts/docs-check`
