# bugfix-1063: Windows 安装器自定义目录长路径前置校验与桌面端 `longPathAware` 清单 — 独立审查记录

## 范围与版本

- 审查范围见 [fix.md](fix.md)，涵盖 `packaging/desktop/windows/DesktopGatewayHost.cs`、`packaging/desktop/windows/CrewdenDesktop.iss`、`apps/desktop/build.rs`、`packaging/desktop/windows/install-location.ps1` 与 `tests/unit/test_desktop_packaging.py`。
- executed_base: 8c622a52b9e2add9727ff97fef242de42794c1ec
- validated_at: c3091a43369031a674e95e9aea40b99cada0da1a
- effective_base: 8c622a52b9e2add9727ff97fef242de42794c1ec
- effective_through: c3091a43369031a674e95e9aea40b99cada0da1a
- 整体结论：Approved

## 审查结果

| 审查项 | 能力 | 判断 | 证据与说明 |
|---|---|---|---|
| `DesktopGatewayHost.cs` 长路径前置校验顺序、`LongPathsEnabled` 判定、`ExitCode = 2` 与 C# 5.0 / `windows-host` 契约兼容 | `change-code-review`，独立审查者 `Independent Code Reviewer (bugfix-1063)` | `retained` | R1 受审版本 `dc41c1669217daec21fe07dd37cb4c5ba2716753`（R2 未改）：在 `new DirectoryInfo` 与 `dir.Create(acl)` 之前双重校验长度，捕获 `InstallPathTooLongException` / `PathTooLongException` 返回 `ExitCodePathTooLong = 2`，不影响 `PrivateDirectory` 与默认/升级路径，`vitest run apps/im-server/tests/windows-host-inventory.test.ts` 2 passed |
| `CrewdenDesktop.iss` 退出码分流与中英文 `PathTooLong` 引导文案 | `change-code-review`，独立审查者 `Independent Code Reviewer (bugfix-1063)` | `retained` | R1 受审版本 `dc41c1669`（R2 未改）：独立处理 `Exec` 失败与 `ExitCode = 2` 分支避免 Win32 `GetLastError() = 2` 误判，补齐 `en.PathTooLong` / `zh.PathTooLong` 且保持 Pascal 语法与既有安装约束 |
| `apps/desktop/build.rs` `WINDOWS_APP_MANIFEST`（Common-Controls v6 + `longPathAware`） | `change-code-review`，独立审查者 `Independent Code Reviewer (bugfix-1063)` | `retained` | R1 受审版本 `dc41c1669`（R2 未改）：XML 命名空间与层级符合 Win32 SxS 规范，`cargo check --locked` 与完整命名空间 `ElementTree` 断言均通过 |
| `install-location.ps1`、`test_desktop_packaging.py` 回归覆盖与契约校对（corrected-delta） | `change-code-review`，独立审查者 `Independent Code Reviewer (bugfix-1063)` | `no spec delta` | R2 受审版本 `c3091a43369031a674e95e9aea40b99cada0da1a`：`install-location.ps1` 在可抛弃 `github-hosted` Windows CI 上通过 `try/finally` 临时设置 `LongPathsEnabled = 0` 强制实测 `DesktopGatewayHost.exe prepare-install` 退出码 `2`（>80 与 >248 字符）及安装器零目录创建；`test_desktop_packaging.py` 13 passed，无对外 spec delta |

## Findings 与关闭

- **F1（Medium，已关闭）**：首轮 `dc41c1669` 中 `install-location.ps1` 使用 `if ($longPathsEnabled -ne 1)` 守卫，在默认开启 `LongPathsEnabled = 1` 的 GitHub-hosted `windows-2022` runner 上会被静默跳过。`c3091a433` 改为在 `try/finally` 内保存并临时将 `LongPathsEnabled` 置为 `0`（退出恢复原值），强制执行 `DesktopGatewayHost.exe prepare-install` 对 `>80` / `>248` 字符返回退出码 `2` 及安装器拒绝且不创建 `$tooLongRoot` 的端到端验证，并同步收紧 `test_desktop_packaging.py` 的完整命名空间与顺序断言，经独立复验关闭。

## 流程收口

- 重要目标和关键设计覆盖：W3 方案 A 全部目标达成，两轮独立审查闭合并获 `Approved`。
- 开放问题 / pending / inconclusive：无。
- 最终 delta 校对：no spec delta。
- 版本变化后保留 / 补验的判断与依据：`dc41c1669..c3091a433` 仅修改 `install-location.ps1`、`test_desktop_packaging.py` 与 `fix.md`，R1 已通过的 `DesktopGatewayHost.cs`、`CrewdenDesktop.iss` 与 `apps/desktop/build.rs` 保留有效，增量部分在 `c3091a433` 经独立复验通过。
- 关键旅程录屏：不录（Windows 安装器目录前置校验与清单 XML 修复，无桌面界面交互改动）。
- 测试资源回收结果：未遗留后台服务或临时目录；开发 worktree 依规则保留至 PR 合入后清理。
- 交付范围与剩余事项：归档 unit、推送分支并向 `develop` 提交 PR，等待远端 Windows CI 编译与 `install-location.ps1` 实测后由人工审查与合入。
