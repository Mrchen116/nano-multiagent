# bugfix-1212 Independent Code Review

## 范围与版本

- Reviewed HEAD: `1ca802e9e53b09c44c79d99e08cca5e707af9aa8`（初审基线 `41567f2fed7b9ca3d5b5d735cf867a3bc1c75440`）
- Validated At: `1ca802e9e53b09c44c79d99e08cca5e707af9aa8`
- Base Ref: `origin/develop`
- Spec Delta: No Spec Delta（Bugfix lite，仅修复 Windows 安装器、Unicode tar 解压与宿主生命周期缺陷，无跨包公共接口或产品规格变更）
- 整体结论: Approved

## 审查结果

| 维度 | 检查范围与核验结论 | Verdict |
|---|---|---|
| BUG-W02 Unicode tar 解压与成员安全校验 | `archive.rs` 与 `update-slot-integrity.ts` / `update-worker.ts` 均通过 stdin 流式传入归档并由 `current_dir`/`cwd` 传递已去 verbatim 前缀的目标目录，规避 Windows `tar.exe` 窄 ANSI `argv` 破坏；复审补齐 Rust 侧 `Component::RootDir` / `Component::Prefix(_)` 拦截（覆盖 Windows 下 `/etc/passwd`、`\absolute.txt`、`C:drive-relative.txt`）及 Node 侧 `EOF`/`ECONNRESET` 管道错误兼容。 | Pass |
| BUG-W08 安装目录体验与权限重装 | `CrewdenDesktop.iss` 保持 `AppendDefaultDirName=no`（避免浏览时将 `DefaultDirName` 末段 `\bin` 追加到用户新建目录）；`DesktopGatewayHost.cs::PrepareInstall` 允许非根、非重解析点、归属 `User` 或提权 `TokenOwner` 的完全空目录及含 Crewden 标记/`data\` 的既有安装目录，拒绝非空无关目录且不改动其 ACL；`install-location.ps1` 测试顺序同步更新。 | Pass |
| BUG-W09/W10/W11 宿主 `Birth`/覆盖停止/卸载守卫 | `DesktopGatewayHost.cs` 与 `GatewayHost.cs` 的 `Birth(int pid)` 均对 `error == 87 \|\| error == 5` 返回 `""`；`StopInstallation` 统一为覆盖安装与卸载提供 `35000ms` 超时 + `Kill()` 兜底及 `catch (Exception)` 回退 `task.Stop(0)`；`CrewdenDesktop.iss` 卸载阶段已加 `if FileExists(HostExe)` 守卫并保留 contract-inventory 静态契约匹配。 | Pass |
| BUG-W12/W27 WebView2 前置安装与最低系统基线 | `CrewdenDesktop.iss` 设置 `MinVersion=10.0.17763`，将 WebView2 检测与 `ExtractTemporaryFile('MicrosoftEdgeWebView2Setup.exe')` 前移至 `PrepareToInstall` 并移除 `ssPostInstall`；复审补齐 `WizardForm.PreparingLabel` 可见性/文案 `try..finally` 恢复与 `WizardForm.Repaint()`，避免安装期间进度提示不可见或失败页标题残留。 | Pass |
| BUG-W13/W28 OTA 延迟提交与宿主生命周期健壮性 | `update-worker.ts` 改为先写 `.desktop-switch.json` 并完成 `verify(target, old.pid)` 后再提交 `.desktop-active.json` 与清理租约；`DesktopGatewayHost.cs` 补齐 `Serve()` 每次重启刷新 `ApplyDesktopHostEnv`、`--dev-repo-root` 派生同级 `desktop\proxy-broker.json`、`started != null` 判空、`Read()` 共享冲突重试及 `SelectedPackage()` 安全字典取值；`GatewayHost.cs` 补齐 `StripVerbatimPrefix`、`Priority = 4` 与安全读取；复审修复 `Request()` 管道 EOF 抛出 `IOException` 以确保 `Stop`/`StopForExit` 正确回退，并将 `Main()` 内 `Stop` 异常捕获收敛为显式 `TimeoutException`/`IOException` 以满足契约扫描。 | Pass |
| 契约、构建、单测与分支隔离 | 与同批兄弟分支（`bugfix-1210`、`bugfix-1211`、`bugfix-1213`）零文件重叠；`pnpm typecheck`、`pnpm inventory:contracts`（`windowsHostErrors: []`）、`build-helpers.ps1`、`desktop-windows-host.test.mjs`（2/2）、`windows-host.test.mjs`（2/2）、Vitest updater 套件（5 files / 27 tests）、Rust `local_node`（18/18）、`test_windows_desktop_offers_location_only_for_first_install`、`ISCC.exe` 编译及 `scripts/check_source_size.py`（阻断 0 份）全部通过。 | Pass |

## Findings

1. **Contract inventory 回归（已修复于 `1ca802e9e`）**：初审运行 `pnpm inventory:contracts` 报 9 项 `windowsHostErrors`——`GatewayHost.cs` 与 `DesktopGatewayHost.cs` 在 `Main()` 内 `case WindowsHostCall.Stop:` 新增的 `} catch (Exception ex)` 命中了 `scripts/contract-inventory/windows-host.ts` 的 `Main()` 截断标记，且 `CrewdenDesktop.iss` 将 `Exec(ExpandConstant('{app}\DesktopGatewayHost.exe'), ...)` 改为变量 `HostExe` 导致漏检 `uninstall` 调用方。已改为显式 `catch (TimeoutException)` / `catch (IOException)`，并在保留 `if FileExists(HostExe)` 守卫的前提下恢复 `Exec(ExpandConstant('{app}\DesktopGatewayHost.exe'), UninstallHostArgs(...))`，修复后 `pnpm inventory:contracts` 全零错误通过。
2. **WebView2 `PrepareToInstall` 进度标签可见性与状态恢复（已修复于 `1ca802e9e`）**：Inno Setup 中 `WizardForm.PreparingLabel` 在 `PrepareToInstall` 期间默认隐藏且在失败时承载错误页头部。已改为 `try..finally` 保存/恢复 `Caption` 与 `Visible`，安装前显式 `Visible := True` + `WizardForm.Repaint()`。
3. **Windows 路径形态下的 tar 成员安全守卫（已修复于 `1ca802e9e`）**：Windows 上 Rust `Path::is_absolute()` 对 `/etc/passwd`、`\absolute.txt`、`C:drive-relative.txt` 返回 `false`。已在 `archive.rs::extract_tar_members` 增补 `Component::RootDir | Component::Prefix(_)` 拦截并在 `tests.rs` 补充回归断言；同步在 `update-slot-integrity.ts::extractTarGz` 忽略 `EOF`/`ECONNRESET` 以便 `tar.exe` 提前退出时透出真实 `stderr`。
4. **控制管道 EOF 回退缺口（已修复于 `1ca802e9e`）**：`DesktopGatewayHost.cs` 与 `GatewayHost.cs` 的 `Request()` 在 `reader.ReadLine()` 返回 `null` 时抛出普通 `Exception`，无法被 `Stop`/`StopForExit` 的 `IOException` 回退分支捕获。已改为 `reply == null` 抛出 `IOException`，同时保持显式服务端拒绝消息（如 `Gateway process identity changed`）继续向上抛出。

5. **真机安装器实测发现并闭环的两项细节**：
   - `DesktopGatewayHost.cs::InstalledTasks` 与 `RemoveOwnedPointers` 仅对 `versions` 调用 `Path.GetFullPath`，未对计划任务 `action.Path` 展开 8.3 短路径（如 `ADMINI~1` vs `Administrator`），导致从短路径安装后卸载会遗留计划任务。已新增 `CanonicalPath` 对两端统一展开 8.3 短段与 verbatim 前缀，真机卸载复测 `tasksLeft=0`。
   - `CrewdenDesktop.iss` 的 `DefaultDirName` 末段为 `\bin`，开启 `AppendDefaultDirName=yes` 会令向导“浏览”向用户所选目录追加 `\bin`。已改回 `AppendDefaultDirName=no` 并同步更新 `test_desktop_packaging.py`。

## 流程收口

- 变更单元类型: Bugfix lite（`docs/changes/archive/bugfix-1212-windows-installer-tar-and-host-lifecycle/fix.md` + `review.md`）
- 开放问题: 无
