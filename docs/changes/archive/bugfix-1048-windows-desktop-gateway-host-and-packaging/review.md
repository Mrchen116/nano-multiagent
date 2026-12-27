# bugfix-1048: Windows 桌面网关宿主、自启动状态与打包预检修复 — 独立审查记录

## 范围与版本

- 审查范围见 [fix.md](fix.md)，涵盖 `NODE-1`、`DESK-4b`、`DESK-5`、`DESK-8`、`SCRIPT-1`、`SCRIPT-2` 共 6 项修复与回归测试。
- executed_base: 04a90a67da432541866cde2e14cd3817442bce2d
- validated_at: a3c98912a352d6d7bb3e7c27f67b390cca6610d7
- effective_base: 04a90a67da432541866cde2e14cd3817442bce2d
- effective_through: a3c98912a352d6d7bb3e7c27f67b390cca6610d7
- 整体结论：Approved

## 审查结果

| 审查项 | 能力 | 判断 | 证据与说明 |
|---|---|---|---|
| `NODE-1`、`DESK-4b`、`DESK-8` Windows `DesktopGatewayHost.cs` 进程名兼容、`\\?\` 前缀剥离与卸载有界优雅停机 | `change-code-review`，独立审查者 `pr-reviewer-core` | `pass` | 受审版本 `a3c98912a352d6d7bb3e7c27f67b390cca6610d7`：`IsLiveCrewdenDesktopProcessName` 大小写不敏感兼容正式版 `CrewdenDesktop` 与开发态 `crewden-desktop`；`StripVerbatimPrefix` 在全部 `.NET 4.x` `Path.*` / `DirectoryInfo` 入口剥离 `\\?\UNC\` 与 `\\?\<Drive>:`；`StopInstallation` 在 `uninstall` 分支以 `CreateNoWindow = true` + 35s 超时执行 `--stop` 后兜底回收，`!uninstall` 保留严格退出码检查；`desktop-windows-host.test.mjs` 与 `windowsHostErrors: []` 通过 |
| `DESK-5` Windows `Explorer\StartupApproved\Run` 登录自启禁用态识别、切换清理与卸载同步删除 | `change-code-review`，独立审查者 `pr-reviewer-core` | `pass` | `apps/desktop/src/autostart.rs` 通过 `is_windows_startup_approved_bytes` 识别奇数字节禁用态并在 `set_desktop_login_autostart` 时清理 `StartupApproved\Run\CrewdenDesktop`；`CrewdenDesktop.iss` 在卸载归属实例或无残留外来 `Run` 项时同步清理该键；`cargo test --locked autostart`（2/2）与 `test_desktop_packaging.py` 通过 |
| `SCRIPT-1` & `SCRIPT-2` Windows 归档 `DesktopGatewayHost.exe` 缺失阻断与 `dev_host.py` Windows Python 探测回退 | `change-code-review`，独立审查者 `pr-reviewer-core` | `pass` | `build-desktop-archives.py` 在 `desktop-win32-x64` 缺少 `DesktopGatewayHost.exe` 时立即抛 `RuntimeError`；`dev_host.py` `_probe_command` 校验 `--version` 退出码 `0` 并在 Windows 上拒绝 Microsoft Store 9009 占位桩、回退识别 `python.exe`（POSIX 严格保留 `python3`）；`test_desktop_packaging.py`、`test_dev_host.py` 与 `ruff` 全部通过 |
| 架构依赖边界与平台门禁核对（corrected-delta） | `change-code-review`，独立审查者 `pr-reviewer-core` | `no spec delta` | `test_runtime_dependency_contract.py`、`GITHUB_BASE_REF=develop test_test_naming_and_size_contract.py`、`docs_check.py`、`check_platform_parity.py` 与 `check_desktop_acceptance.py`（涉及操作：无）全部通过 |

## Findings 与关闭

- 无阻断或遗留问题（0 CRITICAL / 0 WARNING）。

## 流程收口

- 重要目标和关键设计覆盖：6 项审计缺陷全部覆盖并由独立审查者复验通过。
- 开放问题 / pending / inconclusive：无。
- 最终 delta 校对：no spec delta。
- 版本变化后保留 / 补验的判断与依据：`a3c98912a352d6d7bb3e7c27f67b390cca6610d7` 审查通过后仅新增本审查记录并执行归档提交，无代码改动。
- 关键旅程录屏：不录（Windows 宿主 C# 工具、卸载脚本、注册表自启动状态与构建/开发预检脚本内部缺陷修复，无新增前端界面）。
- 测试资源回收结果：未启动常驻服务或模拟器；清理交叉检查生成的未跟踪 schema 文件，保留干净 worktree。
- 交付范围与剩余事项：推送分支并向 `develop` 提交 PR，未合入或部署。
