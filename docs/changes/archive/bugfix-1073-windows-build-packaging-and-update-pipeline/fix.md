# bugfix-1073-windows-build-packaging-and-update-pipeline: Fix

## 问题与复现背景

本次 Bugfix lite 变更集中修复 Windows 构建、打包、发布与更新链路中的 5 类确定性故障与缺口（对应内网/跨平台排查项 A5、B12、B13、Grok §16 `.Split` 及 Q6 独立安装器卸载支持）：

1. **Windows 构建与发布链路确定性失败（A5）**：
   - `apps/im-server/package.json` 的 `build` 脚本使用 Unix `cp src/schema.sql lib/schema.sql`，在 Windows 原生 shell 中必然失败。
   - `scripts/build-node-release.mjs`、`scripts/publish-node-release.mjs`、`scripts/release-im-image.mjs`、`scripts/build-windows-installer.ps1` 直接调用裸 `tar` / `tar.exe`，在安装有 Git Bash 的 Windows 机器上易命中 GNU tar，将 `D:\...` 盘符误解析为远程主机。
   - `scripts/publish-desktop-release.py` 激活 manifest 时的 `pointer.replace(...)` 无瞬时锁重试，Windows 上被杀毒软件或并发读取短暂占用时会直接抛出 `PermissionError`（WinError 5/32）。
2. **更新链路超时失配、整包读入内存校验与旧版本堆积（B12）**：
   - `apps/node/src/update-worker.ts` 计算 SHA-256 时使用 `readFile(...)` 将 ~84MB 归档一次性读入内存。
   - `update-worker.ts` 调用 `Crewden.exe prepare` 的 `exec` 超时（10 分钟）短于 `packaging/windows/Package.cs` 的准备互斥锁等待（15 分钟），锁竞争时子进程会被直接强杀而非返回清晰错误；`curl` 下载硬编码 5 分钟总超时且缺少连接/低速停滞保护。
   - `Package.cs` 完成 `Prepare` 后不会清理历史未引用的 `versions/` 与 `cache/` 产物。
3. **Python 打包静默丢弃 >260 字符 Windows 路径文件（B13）**：
   - `scripts/desktop_archive_graph.py` 的 `collect_files` 未在 Windows 上启用 `\\?\` 扩展路径，且 `os.walk` 未传 `onerror`、`path.is_file()` 会吞掉 `OSError` 并返回 `False`，导致超长或不可读路径文件从发行归档中被静默遗漏。
4. **C# `.Split('x')` 跨编译重载风险（Grok §16）**：
   - `scripts/render-windows-host-contract.ts`（及其生成产物 `packaging/windows-host/WindowsHostContract.generated.cs`）与 `packaging/windows/Package.cs` 使用单字符 `.Split(' ')` / `.Split('/')`，在 .NET Core / Mono 编译器下可能绑定到 `String.Split(Char, StringSplitOptions)`，导致 Windows 10 `.NET Framework 4.x` 运行时抛出 `MissingMethodException`。
5. **Windows 独立节点安装器不支持卸载（Q6）**：
   - `packaging/windows/Crewden.iss` 配置为 `Uninstallable=no` 且 `CreateAppDir=no`，用户无法通过 Windows「应用和功能」干净卸载独立节点端。

## 根因与修复方案

1. **A5 跨平台构建与发布链路**：
   - `apps/im-server/package.json`：`build` 改为 `tsc -p tsconfig.json && node -e "require('node:fs').copyFileSync('src/schema.sql', 'lib/schema.sql')"`。
   - `scripts/release-im-image.mjs` 导出 `resolveTarBin(...)`，在 `win32` 上优先解析 `%SystemRoot%\System32\tar.exe`（回退 `C:\Windows\System32\tar.exe` 与 `tar`），并在 `scripts/build-node-release.mjs`、`scripts/publish-node-release.mjs`、`scripts/release-im-image.mjs` 统一复用；`scripts/build-windows-installer.ps1` 同步解析 `$env:SystemRoot\System32\tar.exe`。
   - `scripts/publish-desktop-release.py` 新增 `replace_with_retry(...)`，对 `PermissionError` 执行短指数退避重试（默认 5 次，`0.05s` 起步）。
2. **B12 流式哈希、超时对齐与旧产物清理**：
   - `apps/node/src/update-worker.ts` 新增流式 `sha256File(...)`（基于 `createReadStream`）替代 `readFile` 全量缓冲；新增 `buildCurlDownloadArgs(...)` 配置 `--connect-timeout 30 --speed-time 60 --speed-limit 1024` 并将下载与 Windows `prepare` 的 `exec` 超时统一调整为 15 分钟（`CURL_DOWNLOAD_EXEC_TIMEOUT_MS` / `WINDOWS_PREPARE_EXEC_TIMEOUT_MS`）。
   - `packaging/windows/Package.cs` 将 `PrepareMutexTimeout` 设为 5 分钟（严格小于 `update-worker.ts` 15 分钟 `exec` 超时），并在 `Prepare` 写入 `.ready` 后调用 `PruneStaleArtifacts(...)` 安全回收未引用的 `versions/` 与 `cache/`（保留目标版本、所有 `.windows-active.json`/`.windows-switch.json` 引用版本、最近一个其他就绪回滚版本以及所有剩余版本描述文件引用的缓存；元数据异常时 fail-closed 不删除，目录清理复用防重解析点穿透的 `RemoveTree`）。
3. **B13 Windows 长路径支持与显式失败**：
   - `scripts/desktop_archive_graph.py` 新增 `windows_extended_path(...)` 在 `os.name == "nt"` 下转换为 `\\?\` / `\\?\UNC\`；`collect_files` 对 `os.walk` 传入 `onerror=_raise_walk_error`，并改用 `os.stat(path)` + `stat.S_ISREG` 避免吞掉 `OSError`；`build_graph` 对可选的 `package / "lib"` 先判断 `is_dir()`。
4. **Grok §16 `.Split` 显式字符数组**：
   - 将 `scripts/render-windows-host-contract.ts` 与 `packaging/windows/Package.cs` 中的 `.Split(' ')` / `.Split('/')` 替换为 `.Split(new[] { ' ' })` / `.Split(new[] { '/' })`，并重新运行 `scripts/generate-client-contracts.ts` 同步生成 `packaging/windows-host/WindowsHostContract.generated.cs`。
5. **Q6 Windows 独立安装器干净卸载**：
   - `packaging/windows/Crewden.iss` 改为 `Uninstallable=yes`、`CreateAppDir=yes`、`AppPublisher=Crewden`、`CloseApplications=yes`，补充 `UninstallDisplayName`、`UninstallDisplayIcon={app}\Crewden.exe`，将 `Crewden.exe` / `Crewden.exe.config` 安装到 `{app}`，并在 `CurUninstallStepChanged(usUninstall)` 调用 `{app}\Crewden.exe uninstall`（主程序缺失时回退清理注册表与快捷方式）。
   - `packaging/windows/Launcher.cs` 新增无人值守 `uninstall` 命令：先获取 `CrewdenPrepare` 互斥锁并确认无进行中的 `-Update` 计划任务，随后关闭位于 `%LocalAppData%\Crewden` 下的 `Crewden.exe` 窗口、停止并关闭独立节点连接（跳过已被 Crewden Desktop 接管含 `.desktop-active.json` 的连接，绝不删除 `%USERPROFILE%\.nanoassistant` 用户数据）、删除对应的 `Crewden-Gateway-<hash>` 及 `-Update` Windows 计划任务，使用 `Package.RemoveTree`（不穿透 junction）清理 `versions/`、`cache/`、`installers/`、`stage-*`，最后移除开始菜单快捷方式 `Crewden.lnk` 与 `HKCU\Software\Classes\crewden` 协议注册表项。同时强化 `Package.PrivateRoot()` 在目录已存在时仍校验并收紧每用户私有 ACL。

## 边界与非目标

- 按 Q6 明确决策，不修改 `src/IM/frontend/package.json` 中的 `xlsx` 依赖。
- 卸载过程不删除用户数据目录 `%USERPROFILE%\.nanoassistant`，不触碰 Crewden Desktop 管理的连接或 `crewden-desktop` 协议。
- 本单不改动共享业务协议或五端产品交互（无 spec delta）。

## 验证计划

- 构建验证：`pnpm --filter @nano/im-server... build`、`pnpm --filter @nano/node... build`、`pnpm exec tsx scripts/generate-client-contracts.ts --check`。
- 自动化测试：`pytest`（`test_desktop_packaging.py`、`test_desktop_release_publication.py`、`test_windows_packaging_pipeline.py`、`test_client_contract_parity.py`）、`node --test tests/integration/release-im-image.test.mjs`、`vitest`（`update-worker-pipeline.test.ts`、`node-release.test.ts`、`node-updater.test.ts`、`update-process.test.ts`、`desktop-update-publication.test.ts`）。
- 仓库门禁：执行全部 5 项归档/对齐/桌面验收/文档/测试契约检查脚本。
