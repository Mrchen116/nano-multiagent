# bugfix-1060: Windows 节点版引导器 `crewden://` 协议解析、弹窗置前与管理窗口单实例修复 — 独立审查记录

## 范围与版本

- 审查范围见 [fix.md](fix.md)，涵盖 Windows 节点版引导器 `packaging/windows/Launcher.cs` 协议解析兼容（W2）、对话框/窗口置前与管理窗口单实例（W5）及 `packaging/windows/Smoke.cs` 回归校验。
- executed_base: 8c622a52b9e2add9727ff97fef242de42794c1ec
- validated_at: e52e4bf6829df25193dce99c4bcfa4085e27e758
- effective_base: 8c622a52b9e2add9727ff97fef242de42794c1ec
- effective_through: e52e4bf6829df25193dce99c4bcfa4085e27e758
- 整体结论：Approved

## 审查结果

| 审查项 | 能力 | 判断 | 证据与说明 |
|---|---|---|---|
| `ParseUri` 规范化兼容与安全不变量 | `change-code-review`，独立审查者 `Independent Code Reviewer (bugfix-1060)` | `pass` | 受审版本 `e52e4bf6829df25193dce99c4bcfa4085e27e758`：`packaging/windows/Launcher.cs:115-128` 兼容 `crewden://connect?origin=` 与 Windows 规范化补斜杠 `crewden://connect/?origin=`，保留 `raw != null`、`Length <= 4096`、禁字符过滤、非空编码值与 `Package.Origin` 强制 HTTPS 校验，无绕过风险 |
| `ShowDialogBox` / `BringToFront` 置前与 `Manage()` 单实例互斥/唤醒 | `change-code-review`，独立审查者 `Independent Code Reviewer (bugfix-1060)` | `pass` | `Launcher.cs:22-56,133-143,194-308`：`ShowDialogBox` 用 `using` 托管不可见 `TopMost` owner `Form` 确保无句柄泄漏并保留取消默认按钮及 `unattended` 无弹窗边界；`Manage()` 用 `Local\CrewdenManage-<SID>` 互斥锁与 `EventWaitHandle` + `AllowSetForegroundWindow` 唤醒，有界 1 秒 `Unregister` 防挂起且采用 `BeginInvoke` 避免死锁，不阻塞 `install`/`uri`/`connect`/`prepare` |
| C# 5.0 / `.NET Framework 4.0/4.7.2` `csc.exe` 语法与 `/r:` 引用兼容及 `Smoke.cs` 断言 | `change-code-review`，独立审查者 `Independent Code Reviewer (bugfix-1060)` | `pass` | 核对 `Launcher.cs`、`Smoke.cs`、`scripts/build-windows-installer.ps1` 与 `packaging/windows/smoke.ps1`：严格遵循 C# 5.0 语法与既有程序集引用，`Smoke.cs` 补充 12 组正反 URI 断言，将在 PR 远端 Windows CI (`windows-candidate`) 实测编译与执行 |
| `fix.md` 一致性与契约校对（corrected-delta） | `change-code-review`，独立审查者 `Independent Code Reviewer (bugfix-1060)` | `no spec delta` | 实际 diff 与 `fix.md` 完全一致；`git diff --check`、`docs_check.py` 与 `tests/contract/test_ci_feedback.py`（29 passed）全部通过，不改变对外产品契约 |

## Findings 与关闭

- 无阻塞或存活 findings。

## 流程收口

- 重要目标和关键设计覆盖：W2 与 W5 对应缺陷已全部修复并补充 `Smoke.cs` 自动化断言，独立代码审查首轮 `Approved`。
- 开放问题 / pending / inconclusive：无。
- 最终 delta 校对：no spec delta。
- 未验证边界与后续验证：本地为 macOS 环境无 `.NET Framework 4.x csc.exe` 与 Windows 桌面会话，PR 创建后由远端 Windows CI `windows-candidate` 验证真实 `csc.exe` 编译、5 MiB 安装器预算与 `Smoke.exe` 12 组 `ParseUri` 断言，并在后续 Windows 10/11 真机复核交互弹窗层级与管理窗单实例唤醒。
- 关键旅程录屏：不录（Windows 节点版 WinForms 引导器协议解析与窗口控制修复，本地为 macOS 环境）。
- 测试资源回收结果：未启动后台服务或临时运行目录；开发 worktree 依规则保留至 PR 合入后清理。
- 交付范围与剩余事项：归档 unit、推送分支并向 `develop` 提交 PR，等待远端 CI 通过后由人工审查与合入。
