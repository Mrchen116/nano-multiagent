# bugfix-1048: Windows 桌面网关宿主、自启动状态与打包预检修复

## Relations

- Related: feat-1030-desktop-unified-network-proxy, feat-984-windows-install-location, feat-976-desktop-quit, feat-790-desktop-client

## 原始报告

Phase 1 桌面宿主与打包全量代码审计确认 6 项 Windows 桌面宿主、安装包及构建/开发脚本缺陷（`NODE-1`、`DESK-4b`、`DESK-5`、`DESK-8`、`SCRIPT-1`、`SCRIPT-2`）：

1. `NODE-1`：正式安装的 Windows 桌面进程名为 `CrewdenDesktop`（`CrewdenDesktop.exe`），但 `DesktopGatewayHost.cs` 的 `IsLiveCrewdenDesktopPid` 仅匹配开发态二进制名 `crewden-desktop`，导致统一网络代理 broker 环境变量在 Windows 正式安装包中始终不注入。
2. `DESK-4b`：Windows inbox `.NET Framework 4.x` 的 `Path.*` / `DirectoryInfo` 遇到 Rust `std::fs::canonicalize` 产出的 `\\?\C:\...` 或 `\\?\UNC\...` 扩展路径前缀会抛 `ArgumentException: Illegal characters in path`。
3. `DESK-5`：用户在 Windows 任务管理器或系统设置禁用“开机自启”后，系统保留 `CurrentVersion\Run\CrewdenDesktop` 并在 `Explorer\StartupApproved\Run\CrewdenDesktop` 写入奇数禁用标志字节；桌面端仍误判自启动开启，重新打开自启动或卸载重装也未清理该禁用记录。
4. `DESK-8`：`DesktopGatewayHost.exe uninstall` 跳过了 `CrewdenDesktop.exe --stop` 的有界优雅退出，直接强杀桌面主进程，遗留 Solo IM `node.exe`、Tailscale `serve` 映射、待落盘凭据轮换与托盘残留图标。
5. `SCRIPT-1`：`scripts/build-desktop-archives.py` 在构建 `desktop-win32-x64` 分发包时，若 `dist/desktop-windows-build/DesktopGatewayHost.exe` 缺失会静默跳过打入 `apps/node/lib/DesktopGatewayHost.exe`，产出损坏的热更新包。
6. `SCRIPT-2`：`scripts/dev_host.py check` 在 Windows 上只查 `python3` 且不校验退出码，既会把 Microsoft Store `WindowsApps\python3.exe` 占位桩（退出码 9009）误判为已就绪，又无法回退识别标准 `python.exe`。

## 现象 / 复现

- Windows 安装版开启桌面代理后，`proxy-broker.json` 记录 `CrewdenDesktop.exe` 的 PID，`DesktopGatewayHost.exe` 启动受管节点或更新 worker 时因进程名不匹配拒绝注入 `HTTP_PROXY` / `CREWDEN_DESKTOP_PROXY_BROKER_URL`。
- `.desktop-active.json` 的 `version_root` 或宿主命令行参数携带 `\\?\C:\...` / `\\?\UNC\...` 时，`DesktopGatewayHost.exe` 在 `Path.GetFullPath` / `Path.GetDirectoryName` 处直接崩溃。
- Windows 任务管理器禁用 `CrewdenDesktop` 启动项后，桌面设置仍显示“开机自动启动”已开启；用户在桌面内重开自启动或卸载后重新安装，系统仍阻止登录自启。
- Windows 卸载运行中的桌面端后，后台 Solo IM 子进程可能继续占用端口与数据目录，系统通知区域残留失效图标。
- 未先编译 `DesktopGatewayHost.exe` 即运行 `build-desktop-archives.py --platform desktop-win32-x64` 时脚本退出码为 0，但产出的 `desktop-app-win32-x64.tar.gz` 缺少 `apps/node/lib/DesktopGatewayHost.exe`。
- Windows 开发机仅有官方 `python.exe` 或含 Microsoft Store `python3.exe` 别名桩时，`python3 scripts/dev_host.py check` 给出失真诊断。

## 根因

- `feat-1030`（`c8f187c90`）在 `DesktopGatewayHost.cs` 校验 `proxy-broker.json` 所属桌面进程时按 Cargo `[[bin]]` 名称硬编码了 `"crewden-desktop"`，忽略了 `scripts/build-desktop-windows.ps1` 与 `CrewdenDesktop.iss` 将发行版重命名为 `CrewdenDesktop.exe`（`.NET` `Process.ProcessName` 为 `"CrewdenDesktop"`）。
- `DesktopGatewayHost.cs` 使用系统内置 `.NET Framework 4.x` `csc.exe` 编译，不支持 Win32 `\\?\` verbatim 路径前缀，而 Rust 标准库在 Windows 规范化路径时默认附加该前缀。
- `feat-790` 引入 `apps/desktop/src/autostart.rs` 与 `CrewdenDesktop.iss` 时只读写 `HKCU\Software\Microsoft\Windows\CurrentVersion\Run\CrewdenDesktop`，未考虑 Windows Explorer 用 `StartupApproved\Run` 二进制首字节奇偶位叠加的启用/禁用覆盖层。
- `feat-976` / `feat-984` 在 `StopInstallation` 中仅对升级覆盖（`!uninstall`）调用 `shell --stop`，卸载分支为避免损坏二进制阻塞卸载而完全跳过 `--stop`。
- `build-desktop-archives.py` 对 `desktop_host_exe.is_file()` 采用了条件可选写入而非缺失报错；`dev_host.py` 仅用 `shutil.which` 判断命令存在，未验证 `--version` 退出码也未兼容 Windows 的 `python.exe` 命名。

修复必须保住的不变量：
- `IsLiveCrewdenDesktopPid` 必须同时兼容发行版 `CrewdenDesktop` 与本地 Cargo 构建 `crewden-desktop`（大小写不敏感），继续拒绝无关进程复用 PID。
- `StripVerbatimPrefix` 必须把 `\\?\UNC\server\share\...` 还原为 `\\server\share\...`、把 `\\?\C:\...` 还原为 `C:\...`，不改动普通路径。
- 升级覆盖（`prepare-overwrite`）保持严格校验 `--stop` 退出码；卸载（`uninstall`）必须以有界超时尝试 `--stop`，超时或二进制异常时降级到原有的进程终止与计划任务清理，绝不阻塞卸载。
- 卸载清理 `Run` 与 `StartupApproved\Run` 时，若 `Run\CrewdenDesktop` 指向其他安装目录则不得误删。
- `dev_host.py check` 输出 JSON 的 `commands["python3"]` 键名保持不变，非 Windows 平台不得回退到 `python`（避免误选 Python 2）。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| M1-fix | Windows 网关宿主进程名识别、`\\?\` 路径归一化、卸载有界优雅停止、`StartupApproved\Run` 状态同步与清理、Windows 分发归档强校验及 `dev_host.py` Windows Python 探测是否全部闭环且无回归 | change-code-review | Rust 单元测试 + `x86_64-pc-windows-gnu` `--locked` 跨平台编译检查、`desktop-windows-host.test.mjs`、`test_desktop_packaging.py`、`test_dev_host.py` 与文档/门禁脚本核验 |

**关键旅程录屏**: 不录：Windows 网关宿主 C# 工具、Inno Setup 卸载脚本、注册表自启动状态及构建/开发预检脚本内部缺陷修复，无新增前端或跨端交互界面。

## 修复

- `packaging/desktop/windows/DesktopGatewayHost.cs`：
  - 新增 `StripVerbatimPrefix`，在 `Main` 参数入口、`SelectedPackage`、`RemoveOwnedPointers` 与异常日志写盘前统一剥离 `\\?\UNC\` 与 `\\?\<Drive>:` 前缀。
  - `IsLiveCrewdenDesktopPid` 通过 `IsLiveCrewdenDesktopProcessName` 同时接受 `"CrewdenDesktop"` 与 `"crewden-desktop"`（忽略大小写）。
  - `StopInstallation` 在 `uninstall` 分支若 `shell` 存在，先以 `CreateNoWindow = true` 和 35 秒有界超时运行 `CrewdenDesktop.exe --stop`（对齐桌面端 30 秒内部停机上限），异常或超时后兜底终止并用原有 `Process.Kill()` 与计划任务清理收尾；`!uninstall` 分支保留严格退出码校验并补齐 `CreateNoWindow = true`。
- `apps/desktop/src/autostart.rs` 与 `packaging/desktop/windows/CrewdenDesktop.iss`：
  - `autostart.rs` 提取跨平台可测的 `is_windows_startup_approved_bytes`，`get_desktop_login_autostart` 在 Windows 上遇到 `StartupApproved\Run\CrewdenDesktop` 首字节奇数（被系统/任务管理器禁用）时返回 `false`；`set_desktop_login_autostart` 在启用或禁用时同步清理 `StartupApproved\Run\CrewdenDesktop`。
  - `CrewdenDesktop.iss` 在 `CurUninstallStepChanged(usUninstall)` 删除本安装实例拥有的 `Run\CrewdenDesktop`（或确认无其他实例占有 `Run\CrewdenDesktop`）时，同步删除 `StartupApproved\Run\CrewdenDesktop`。
- `scripts/build-desktop-archives.py`：提取 `attach_platform_runtime_and_host`，在 `desktop-win32-x64` 构建缺少 `dist/desktop-windows-build/DesktopGatewayHost.exe` 时立即抛出 `RuntimeError`。
- `scripts/dev_host.py`：提取 `_probe_command`，要求 `--version` 退出码为 `0` 才认定工具可用，并在 Windows 探测 `python3` 失败或命中非零退出桩时自动回退探测 `python`。
- `apps/node/tests/desktop-windows-host.test.mjs` 与 `tests/unit/test_desktop_packaging.py`：补充针对上述 6 项修复的单元测试与 Windows 集成回归断言。

## 验证

- Rust 自启动单测与 Windows 交叉目标类型检查：
  - `cargo test --locked --lib --manifest-path apps/desktop/Cargo.toml autostart`：2/2 通过（覆盖 `StartupApproved\Run` 偶数字节允许、奇数字节禁用及测试目录标记幂等切换）。
  - `cargo check --locked --manifest-path apps/desktop/Cargo.toml --target x86_64-pc-windows-gnu`：退出码 0，Windows `winreg` 分支在 `--locked` 下零错误通过类型检查。
- Python 打包与主机预检单测 / 集成测试 / 代码规范：
  - `pytest tests/unit/test_desktop_packaging.py tests/integration/test_dev_host.py -q`：26/26 通过（覆盖 `desktop-win32-x64` 缺少 `DesktopGatewayHost.exe` 抛 `RuntimeError`、Windows `WindowsApps\python3.exe` 9009 / `OSError` 拒绝与 `python.exe` 回退、POSIX 禁止回退非版本化 `python`、以及 `CrewdenDesktop.iss` 卸载清理 `StartupApproved\Run`）。
  - `ruff check` 与 `ruff format --check`（`scripts/build-desktop-archives.py`、`scripts/dev_host.py`、`tests/unit/test_desktop_packaging.py`）：全部通过。
- Node / Windows 宿主契约检查：
  - `node --test apps/node/tests/desktop-windows-host.test.mjs`：通过（含 C# `CrewdenDesktop` / `crewden-desktop` 进程名兼容、`StripVerbatimPrefix` `\\?\` 剥离与 35s 有界卸载 `--stop` 契约校验，并在 win32 集成测试中覆盖 `\\?\` 参数与 `CrewdenDesktop.exe` 代理 broker 环境变量注入）。
  - `compareWindowsHostSources` 与 `compareExternalBoundaries` 契约清单校验：`hostErrors: []`、`extUnmapped: []`。
- 仓库门禁：`./scripts/docs-check`、`check_platform_parity.py`、`check_desktop_acceptance.py` 及契约测试均通过。
