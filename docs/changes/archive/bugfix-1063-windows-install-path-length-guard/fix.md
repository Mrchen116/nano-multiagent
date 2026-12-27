# bugfix-1063: Windows 安装器自定义目录长路径前置校验与桌面端 `longPathAware` 清单

## Relations

- Related: feat-984-windows-install-location, bugfix-1047-desktop-windows-paths-splash-and-tray

## 原始报告

Windows 10 实测报告（`nano-windows-bug-report-2026-12-21.md`）记录长路径安装初始化失败与卸载残留难以删除问题（W3）：

> **W3：长路径下运行环境初始化失败**
> 安装目录较长、且系统长路径支持关闭时，安装和启动都成功，之后界面显示“运行环境初始化未完成”，错误为：`Run C:\CrewdenLong\...\bin\data\desktop\runtimes\<64位sha>\layout.mjs with ...\node.exe: 系统找不到指定的路径。 (os error 3)`。
> 卸载后 `bin\data` 保留，其中约 19618 个文件路径长度 ≥ 260，最长 354。PowerShell `Remove-Item` 报“未能找到路径的一部分”，22158 个文件一个都没删掉。

用户已确认采用成熟商业 Windows 软件策略（方案 A）：
1. 在安装器选择自定义目录的前置校验阶段，当系统未开启长路径支持（`LongPathsEnabled != 1`）且所选目录超过安全长度上限（80 字符）时，直接拦截并给出明确中英文指引让用户改选短目录（如 `D:\Crewden`），避免先装完再在初始化/运行时/卸载阶段大面积踩 `MAX_PATH`。
2. 同时在 `apps/desktop/build.rs` 嵌入的 Windows 应用清单中声明 `longPathAware`，使已开启系统级长路径支持的 Windows 机器原生受益。

## 现象 / 复现

- 在 `HKLM\SYSTEM\CurrentControlSet\Control\FileSystem\LongPathsEnabled = 0`（Windows 10/11 默认状态）下，用户通过自定义目录安装到超长路径（如 194 字符）时，安装器直接放行并创建目录完成安装。
- 首次启动解压内置运行环境后，`data\desktop\runtimes\<64位sha>\node.exe`、`data\desktop\versions\<64位sha>\runtime\node.exe` 及深层 `node_modules`（在安装目录后追加约 160 字符）均超过 260 字符上限，导致初始化失败、后续服务无法启动，且卸载后的残留文件无法通过常规 PowerShell/资源管理器删除。

## 根因

1. `feat-984-windows-install-location` 在 `packaging/desktop/windows/CrewdenDesktop.iss` 与 `packaging/desktop/windows/DesktopGatewayHost.cs::PrepareInstall` 中仅校验自定义目录为本地 NTFS 分区、非重解析点、所有权与可写性，未在未开启系统长路径时检查安装路径长度上限；且 `new DirectoryInfo(rawPath)` 在路径本身超过 248 字符时会直接抛出 `PathTooLongException`。
2. `apps/desktop/build.rs` 嵌入的 Windows 清单仅声明了 `Microsoft.Windows.Common-Controls 6.0.0.0`，未包含 `<longPathAware>true</longPathAware>`。

原始设计意图与修复必须保住的不变量（溯源 `feat-984-windows-install-location`）：
- 默认目录 `%LOCALAPPDATA%\CrewdenDesktop\bin` 与既有升级维护安装（`PreviousDir <> ''`）不受影响。
- 未触及 `PrepareInstallHostArgs` 参数契约与 `windows-host` 契约清单（仍沿用既有 `prepare-install` 命令），仅区分退出码（`2` 表示路径过长，其余非零表示位置无效）。
- 当自定义路径被拒时（含超长路径），绝不提前创建目录或修改既有无关目录 ACL。
- `DesktopGatewayHost.cs` 严格保持 `.NET Framework 4.0/4.7.2` `csc.exe`（C# 5.0 语法）与既有引用集合兼容；`apps/desktop/build.rs` 保持 `Common-Controls 6.0.0.0` 对 `[[bin]]` 与 `--lib` 测试目标均生效。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| M1-fix | `DesktopGatewayHost.cs` 长度校验顺序（先于 `new DirectoryInfo`/`dir.Create`）、`LongPathsEnabled` 注册表读取、`ExitCode = 2` 传递、`CrewdenDesktop.iss` 中英文提示分流以及 `apps/desktop/build.rs` 清单 XML 合法性是否全部正确且通过打包/契约测试 | change-code-review | `tests/unit/test_desktop_packaging.py`、`apps/im-server/tests/windows-host-inventory.test.ts`、`apps/desktop` 构建测试及远端 Windows CI 编译与 `install-location.ps1` 验证 |

**关键旅程录屏**: 不录：Windows 安装器目录前置校验与 Win32 清单 XML 修复，无桌面主界面交互改动。

## 修复

- `packaging/desktop/windows/DesktopGatewayHost.cs`：
  - 新增 `MaxLegacyInstallPathLength = 80`、`ExitCodePathTooLong = 2`、`InstallPathTooLongException`、`WindowsLongPathsEnabled()`（读取 `HKLM\SYSTEM\CurrentControlSet\Control\FileSystem\LongPathsEnabled` 是否为 `1`）与 `ValidateInstallPathLength(rawPath, longPathsEnabled)`。
  - 在 `Main` 的 `PrepareInstall` 分支调用 `new DirectoryInfo(rawDir)` 之前、以及 `PrepareInstall(DirectoryInfo, DirectorySecurity)` 创建目录之前双重校验路径长度（先剥离 `\\?\` 与尾部分隔符），确保未开启系统长路径时超过 80 字符（含超过 248 字符触发 `PathTooLongException`）的自定义目录被拒绝、返回退出码 `2`，且不创建空目录或改动既有目录 ACL。
- `packaging/desktop/windows/CrewdenDesktop.iss`：
  - 新增 `NextButtonClick(wpSelectDir)` 只读前置长度校验：交互式安装中用户在目录选择页点“下一步”即立刻拦截超长自定义路径并弹窗留在当前页（不创建任何目录），无需走到安装页再点“上一步”；静默安装继续由 `PrepareToInstall` 调 `DesktopGatewayHost.exe prepare-install` 兜底。
  - 在 `PrepareToInstall` 中区分 `DesktopGatewayHost.exe prepare-install` 退出码：`ExitCode = 2` 返回更新后的中英文 `PathTooLong` 提示（同时适配目录页直接提示与超过 248 字符边界场景），其余非零退出码保持 `InvalidLocation`。
- `apps/desktop/build.rs`：
  - 将嵌入的 Windows 应用清单重命名为 `WINDOWS_APP_MANIFEST`，在保留 `Microsoft.Windows.Common-Controls 6.0.0.0` 依赖的同时追加 `<application xmlns="urn:schemas-microsoft-com:asm.v3"><windowsSettings><longPathAware xmlns="http://schemas.microsoft.com/SMI/2016/WindowsSettings">true</longPathAware></windowsSettings></application>`，让已开启系统级长路径支持的 Windows 机器原生受益。
- `packaging/desktop/windows/install-location.ps1` 与 `tests/unit/test_desktop_packaging.py`：
  - 在 `install-location.ps1`（仅限可抛弃的 `github-hosted` Windows CI runner）通过 `try/finally` 临时将 `LongPathsEnabled` 置为 `0` 并在退出时恢复原值，实际执行 `DesktopGatewayHost.exe prepare-install` 对 `>80` 与 `>248` 字符路径返回精确退出码 `2` 的校验，以及安装器拒绝超长自定义目录且不创建任何父/子目录的端到端断言。
  - 在 `test_desktop_packaging.py` 扩展 Inno Setup 断言并新增 `test_windows_desktop_long_path_guard_and_manifest`，校验 `DesktopGatewayHost.cs` 长度拦截早于 `new DirectoryInfo` 与 `apps/desktop/build.rs` 清单完整命名空间 XML 合法性。

## 验证

- `git diff --check`：无空白或补丁格式异常。
- `python3 -m pytest -q tests/unit/test_desktop_packaging.py -k "not test_build_graph_closes"`：13 passed（含新增 `test_windows_desktop_long_path_guard_and_manifest` 与更新的 `test_windows_desktop_offers_location_only_for_first_install`；`test_build_graph_closes` 依赖 worktree 内 `pnpm install`，与本改动无关）。
- `vitest run apps/im-server/tests/windows-host-inventory.test.ts`：2 passed（验证 `DesktopGatewayHost.cs` 与 `CrewdenDesktop.iss` 完整满足 Windows host 命令契约清单）。
- `xml.etree.ElementTree` 解析验证 `apps/desktop/build.rs` 内嵌清单 XML 合法。
- 说明：本地为 macOS 环境无 `csc.exe` / Inno Setup，Windows 原生编译与 `install-location.ps1` 端到端安装测试将由 PR 远端 Windows CI 验证。
