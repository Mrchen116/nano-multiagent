# bugfix-1060: Windows 节点版引导器 `crewden://` 协议解析、弹窗置前与管理窗口单实例修复

## Relations

- Related: feat-781-windows-node-install

## 原始报告

Windows 10/11 实测报告（`nano-windows-bug-report-2026-12-21.md`）记录节点版 Windows 引导器（`packaging/windows/Launcher.cs`）两类实测缺陷（W2、W5）：

> **W2：节点版 `crewden://` 协议连接在 Windows 上不可用**
> 从系统打开 `crewden://connect?origin=...` 时，节点版弹出“无法识别此 Crewden 连接。”。同一个地址直接交给 `Crewden.exe uri`，能正常弹出“允许这台电脑连接以下 IM 站点？”确认框。
> 通过系统协议打开：`Start-Process 'crewden://connect?origin=https%3A%2F%2Fim.example.invalid%2F'`。查看新进程命令行，实际收到的是：`Crewden.exe uri "crewden://connect/?origin=https%3A%2F%2Fim.example.invalid%2F"`，Windows 在 host `connect` 后面补了一个 `/`。

> **W5：节点版对话框可能在其他窗口后面，管理窗口可以多开**
> 只要弹出时有别的窗口在前台，节点版新进程的对话框就不会被提到前面，与地址是否合法、是否经协议发起无关。
> 已有一个节点版管理窗口时，从开始菜单快捷方式再启动，会出现第二个“Crewden 电脑端”窗口……`packaging/windows/Launcher.cs` 没有单实例互斥。

## 现象 / 复现

1. **协议连接必败（W2）**：网页侧 `apps/im-server/src/install.ts` 生成 `crewden://connect?origin=<encoded>`。在 Windows 上经浏览器点击或 `Start-Process` 唤起自定义协议后，Windows Shell 规范化 URL 为 `crewden://connect/?origin=<encoded>`，节点版 `Crewden.exe uri "%1"` 拒绝该地址并弹出“无法识别此 Crewden 连接。”。
2. **对话框被遮挡（W5-a）**：从浏览器或桌面端在前台时触发 `crewden://` 协议，节点版确认框或错误框调用无所属窗口的 `MessageBox.Show`，受 Windows 前台锁限制排在其他窗口后面，用户看不到提示。
3. **管理窗口多开（W5-b）**：从开始菜单多次打开“Crewden 电脑端”或直接多次执行 `Crewden.exe`，会同时打开多个互不感知的管理窗口进程。

## 根因

1. `feat-781-windows-node-install` 引入 `packaging/windows/Launcher.cs` 时，`ParseUri` 采用硬编码前缀 `raw.StartsWith("crewden://connect?origin=", StringComparison.Ordinal)` 匹配，未考虑 Windows Shell 对自定义协议 URL 在 authority 与 query 间自动补 `/`（以及大小写规范化）的行为；且 `packaging/windows/smoke.ps1` 与 `Smoke.cs` 未覆盖 `ParseUri` 单元测试。
2. `Launcher.cs` 的 `Connect` 确认框与 `Main` 错误框直接调用无 owner 的 `MessageBox.Show`，且新建窗口（`Connect` / `Manage`）未在首次显示时主动置前；新进程无前台权限时会被 Windows 前台锁定挡在现有窗口之后。
3. `Launcher.cs` 的 `Manage()` 缺少当前用户级命名 `Mutex` 单实例保护与已有实例唤醒通道。

原始设计意图与修复必须保住的不变量（溯源 `feat-781-windows-node-install`）：
- `crewden://` 仅接受单一 `origin` 参数、禁止 shell 注入与额外参数（长度 `<= 4096`，禁止 `&`、`#`、`\`、`"`、`\r`、`\n`，仅允许完整 HTTPS origin，不放宽任何安全校验）。
- 单实例锁按作用面隔离（`Manage()` 与顶层 `uri` 连接入口 `Connect(confirmed == false)` 各用独立互斥锁），不阻断候选重分派（`connect`，`confirmed == true`）及 `install` / `prepare` 等命令行动作。
- 必须保持 `.NET Framework 4.0/4.7.2` 自带 `csc.exe`（C# 5.0 语法）与既有编译引用列表兼容，不新增外部依赖或扩展安装器 5 MiB 预算。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| M1-fix | `Launcher.cs` 的 `ParseUri` 规范化兼容与安全不变量、对话框置前机制、`Manage()` 单实例互斥与唤醒逻辑，以及 `Smoke.cs` 回归校验是否在 C# 5.0 / .NET Framework 4.7.2 约束下正确无回归 | change-code-review | 代码与语法/契约静态核对、`Smoke.cs` 覆盖双形态合法与非法 URI 断言、仓库门禁脚本核验与远端 Windows CI (`windows-candidate`) 编译实测 |

**关键旅程录屏**: 不录：节点版 Windows WinForms 引导器（`.NET Framework 4.7.2`）协议解析与窗口控制修复，本地为 macOS 环境，待远端 Windows CI `windows-candidate` 验证编译与 `Smoke.exe` 回归。

## 修复

- `packaging/windows/Launcher.cs`：
  - 将 `ParseUri` 提升为 `internal static`，兼容 Windows 规范化补斜杠后的 `crewden://connect/?origin=` 与原始 `crewden://connect?origin=` 两种形态（前缀大小写不敏感），并完整保留长度上限（`<= 4096`）、禁止字符（`&`、`#`、`\`、`"`、`\r`、`\n`）、非空编码值与 `Package.Origin` 严格 HTTPS origin 校验。
  - 新增 `ShowDialogBox`（通过居中、不可见且 `TopMost = true` 的 owner `Form` 承载 `MessageBox.Show`，并调用 `SetForegroundWindow`）与 `BringToFront`（`Window()` 首次显示时短暂置前并激活），确保连接确认框、错误提示框与连接/管理窗口不会被前台其他应用遮挡。
  - 为 `Manage()` 与 `Connect()`（仅顶层 `uri` 入口，`confirmed == false`）分别增加按当前用户 SID 隔离的命名互斥锁与唤醒事件（`Local\CrewdenManage-<SID>` / `Local\CrewdenConnect-<SID>`）：重复打开管理窗口或连点网页连接链接时均唤醒已有窗口并退出，不再叠弹多个确认框或管理窗；受控候选重分派（`connect`，`confirmed == true`）与 `install` / `prepare` 不受阻塞。
- `packaging/windows/Smoke.cs`：
  - 新增 `VerifyLauncherUriParsing()`，在 Windows CI `smoke.ps1` 编译并运行 `Smoke.exe` 时自动验证 `Launcher.ParseUri` 对直传形态、Windows 补斜杠形态、末尾斜杠与大小写混合形态的接受，以及空参数、明文 HTTP、附加查询参数、fragment、异常路径/主机、引号注入与超长 URI 的拒绝。

## 验证

- `git diff --check`：无空白或补丁格式异常。
- `python3 -m pytest -q tests/contract/test_ci_feedback.py`：29 passed（`packaging/windows/Launcher.cs` CI 路由与反馈契约通过）。
- `python3 scripts/docs_check.py` / 仓库门禁：待归档阶段复核。
- 本地为 macOS 环境无 `.NET Framework 4.x csc.exe`，已按 C# 5.0 语法与既有 `/r:` 程序集列表逐项核对；真实编译与 `Smoke.exe`（含 `VerifyLauncherUriParsing()`）将在 PR 远端 Windows CI（`windows-candidate`）执行验证。
