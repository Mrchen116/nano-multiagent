# feat-1219: Windows 任务栏新消息原生高亮提醒与去 Desktop 后缀更名

## 背景与问题

1. **Windows 任务栏叠加红点数字角标观感不佳，不符合现代 Windows 应用交互习惯**：
   - `feat-1205` 在 `apps/desktop/src/taskbar_badge.rs` 与 `apps/desktop/src/tray.rs` 中通过 `Window::set_overlay_icon` 为 Windows 任务栏图标绘制 `32×32` 点阵红圆数字角标（`1–9` / `9+`）。
   - 在 Windows 10/11 任务栏中，现代聊天应用（微信、飞书、Slack、Teams 等）普遍不叠加红圆数字角标，而是通过 Windows 原生任务栏高亮（`FlashWindowEx` / `FLASHW_TRAY`）在后台收到新消息时轻闪提示并保持强调色/橙色高亮，待用户切回窗口或未读归零时自动熄灭。
2. **Windows 客户端用户可见名称残留 `Desktop` 后缀，与 macOS 不一致**：
   - macOS 客户端已统一使用简洁产品名 `Crewden`（`Crewden.app`、`CFBundleDisplayName = Crewden`、主窗口标题 `Crewden`），而 Windows 端在开始菜单快捷方式、桌面快捷方式、Windows「已安装的应用」名称、安装向导文案、系统托盘悬停提示、启动准备页、协议注册说明与系统错误弹窗等处仍显示 `Crewden Desktop`。

## 范围与目标

### In Scope

1. **Windows 任务栏移除叠加数字角标，改为原生任务栏高亮提醒（`apps/desktop/src/taskbar_badge.rs`、`apps/desktop/src/tray.rs`、`apps/desktop/src/notifications/{ui,unread,delivery}.rs`）**：
   - 彻底移除 `taskbar_badge.rs` 中手绘 `32×32` 红色数字角标渲染与 `win.set_overlay_icon` 调用，同时移除不再需要的 `tray.rs` 250ms 任务栏叠加图标异步补刷定时器。
   - 在 `taskbar_badge.rs` 中实现跨平台可单测的纯 Rust 状态机 `WindowsTaskbarAttentionTracker` 与动作枚举 `WindowsTaskbarAttentionAction`（`Noop` / `Highlight` / `Clear`），统一管理 Windows 任务栏高亮状态：
     - **冷启动与切服/切号基线建立不误闪**：`last_unread: Option<u64>` 初始为 `None`，登出/切换账号/切换服务时通过专用会话重置路径复位为 `None` 并熄灭既有高亮；新会话首次未读同步仅建立基线（`None -> Some(N)`），不为既有历史未读误闪任务栏。
     - **触发高亮**：主窗口当前拥有任务栏按钮（`is_visible == true`，含正常后台窗口与最小化窗口，不含隐藏至托盘的无任务栏按钮状态）且未处于前台聚焦（`!is_focused || is_minimized`）时，若在既有基线上未读总数严格递增（`Some(prev) -> total_unread > prev`）或收到当前有效会话的符合提醒资格的原生通知（覆盖静音会话中的 `@提及`、待决工具审批、管理员入队申请等不递增总未读的场景），且当前尚未处于高亮态，则调用 Win32 `FlashWindowEx`（`FLASHW_TRAY`, `uCount = 4`），轻闪后由 Windows 保持任务栏强调色/橙色高亮；
     - **防抖与零未读通知高亮保护**：重连同值同步（`N -> N`）、未读部分减少（`3 -> 1`）或任务栏已处于高亮态时均返回 `Noop` 不重复闪动；零未读会话收到的静音 `@提及`/待决审批高亮不会被后续同为 `0` 的会话更新（`Some(0) -> 0`）误清除；
     - **可靠熄灭**：当用户切回/聚焦主窗口（`WindowEvent::Focused(true)` 或经托盘/通知/快捷方式激活 `ensure_main_window`）、当前会话未读从正数归零（`prev > 0 && total_unread == 0`，如跨设备已读或静音）或退出登录/切换账号/切换服务时，在有任务栏按钮时通过直接调用 Win32 `FlashWindowEx(FLASHW_STOP, uCount = 0)` 无条件可靠熄灭（绕过 `tao-0.37.3` 对活跃窗口静默跳过 `FLASHW_STOP` 的限制）；窗口隐藏至托盘时复位内部高亮标志。
   - **macOS 与系统托盘兼容不变**：macOS 继续通过 `win.set_badge_count` 保持原生 Dock 数字角标（含 `i64::MAX` 钳制与新建/恢复显示/实时变更/清理四处同步）；Windows 与 macOS 系统托盘悬停文案与菜单状态行继续实时展示准确未读数。

2. **Windows 系统托盘极简小红点（无数字）与左键点击托盘直达最新未读会话（`apps/desktop/src/taskbar_badge.rs`、`apps/desktop/src/tray.rs`、`apps/desktop/src/notifications/{ui,unread,delivery}.rs`）**：
   - **托盘极简红点（不画数字）**：Windows 系统托盘图标（含右下角 `^` 隐藏图标溢出区与常驻托盘区）在存在未读消息（`total_unread > 0`）或后台/藏入托盘期间收到零未读提醒（静音会话 `@提及`、待决审批、管理员入队申请）时，于彩色品牌图标右上角合成一个简洁抗锯齿红点（配白色描边分隔，不绘像素数字）；当未读归零且无待看零未读提醒（或切回主窗口/切换账号登出）时自动恢复无红点原图标。macOS 菜单栏继续保持既有单色模板图标。
   - **左键点击托盘图标直达最新未读会话**：当存在未读会话或待看后台通知路由时，左键单击系统托盘图标在唤醒置顶主窗口的同时直接导航至最新收到未读消息的会话/群话题（若最新未读会话已跨端标为已读，则自动回退到次新仍未读会话；若无未读且无待看提醒，则保持主窗口原所在页面不变）。登出或切换账号/服务时立即清空未读目标路由，绝不跨账号/跨服泄漏导航。

3. **Windows 用户可见产品名称统一去除 `Desktop` 后缀，改名为 `Crewden`**：
   - **Inno Setup 安装包与快捷方式（`packaging/desktop/windows/CrewdenDesktop.iss`）**：
     - `AppName=Crewden`（Windows「已安装的应用」与安装向导标题显示 `Crewden`）；
     - 开始菜单与桌面快捷方式名改为 `{userprograms}\Crewden` 与 `{userdesktop}\Crewden`；
     - 在 `[InstallDelete]` 中新增清理旧版 `{userprograms}\Crewden Desktop.lnk` 与 `{userdesktop}\Crewden Desktop.lnk`，避免旧版用户覆盖升级后残留双快捷方式；
     - 注册表协议说明改为 `URL:Crewden`，安装向导英文/中文完成页文案、快捷方式描述与卸载自启失败提示统一改为 `Crewden`。
   - **桌面宿主原生提示、弹窗、托盘与启动准备页**：
     - `apps/desktop/src/tray.rs`：系统托盘悬停提示改为 `Crewden`、`Crewden（N 条未读）` / `Crewden (N unread)`；
     - `apps/desktop/src/notifications/windows_notify.rs`：运行时兜底写入的协议说明改为 `URL:Crewden`；
     - `apps/desktop/src/config/diagnostics.rs`、`apps/desktop/src/config/paths.rs`、`apps/desktop/src/lib.rs`、`packaging/desktop/windows/DesktopGatewayHost.cs`：原生弹窗标题、启动提示与计划任务描述中的 `Crewden Desktop` 统一改为 `Crewden`；
     - `apps/desktop/src/host_server/startup_page.rs` & `apps/desktop/ui-placeholder/index.html`：准备页 `<title>` 与品牌标识改为 `Crewden` / `crewden`。
   - **严格保留的内部升级兼容标识（不修改）**：
     - Inno Setup `AppId={{7D9E4A21-6C15-4D88-9E23-4B0F8819C790}`、默认安装目录 `{localappdata}\CrewdenDesktop\bin`、可执行文件名 `CrewdenDesktop.exe`、发布安装包文件名 `Crewden-Desktop-Setup-x64.exe`、注册表自启键名 `CrewdenDesktop`、`Software\Crewden\Desktop` 数据根键、`work.crewden.desktop` AUMID 与 `crewden-desktop://` 协议名全部保持不变，确保既有用户平滑覆盖升级、自启与热更新零破坏。

4. **契约与测试同步**：
   - 更新 `docs/specs/im/desktop-client.md` 中 Windows 任务栏提醒方式（由叠加红色数字角标改为原生任务栏高亮及熄灭条件）、Windows 系统托盘无数字未读小红点与左键点击托盘直达最新未读会话，以及 Windows 快捷方式/应用展示名称（`Crewden` 及覆盖升级清理旧快捷方式）；
   - 更新 `packaging/desktop/windows/smoke.ps1` 与 `tests/unit/test_desktop_packaging.py` 的快捷方式名称与旧快捷方式清理断言；
   - 补齐 `taskbar_badge.rs`（含托盘红点合成与状态机单测）、`notifications/unread_tests.rs`（含最新未读路由选择、已读回退与切号清理单测）与 `tray_tests.rs`（托盘文案与点击目标路由单测）。

### Out of Scope

- 不改变未读数计算逻辑、静音/只读过滤规则、Windows Toast 通知内容或撤回逻辑；
- 不改动前后端 HTTP/IPC 协议（无需提升 `shell_protocol`）；
- 不修改 macOS `.dmg` 卷标以外的内部打包结构或 iOS / Web 端界面文案。

## 验收标准

1. **Windows 任务栏无叠加角标，仅使用原生任务栏高亮**：代码不再调用 `set_overlay_icon`；冷启动或切号/切服首次同步不为历史未读误闪；窗口在后台或最小化时收到新未读消息或当前会话符合资格的原生通知（含静音会话 `@提及`/待决审批）触发一次 `FLASHW_TRAY` 高亮，不因重连同值同步、未读递减、已高亮态重复触发，也不因零未读下的无关 `conversation.updated` 误清除；窗口聚焦、未读从正数归零或会话切换/登出时通过 `FLASHW_STOP` 可靠清除；隐藏至托盘时不误触发高亮。
2. **Windows 系统托盘红点与左键直达准确可靠**：有未读或后台零未读提醒时 Windows 托盘图标右上角展示无数字抗锯齿红点（未读归零/聚焦清零后恢复原图）；左键点击托盘图标时优先直达最新未读会话/通知目标（读完最新会话自动回退至次新未读会话；无未读时保留当前页；切号/登出清零绝不串路由）。
3. **macOS Dock 角标与系统托盘行为无退化**：macOS 继续正常更新 `set_badge_count` 与单色模板菜单栏图标；系统托盘悬停提示显示 `Crewden` / `Crewden（N 条未读）` / `Crewden (N unread)`。
4. **Windows 用户可见应用名统一为 `Crewden` 且升级无双快捷方式**：安装向导 `AppName`、开始菜单/桌面快捷方式、托盘提示、启动准备页、协议说明与弹窗标题均不含 `Desktop` 后缀，`[InstallDelete]` 自动清理旧 `Crewden Desktop.lnk`，内部升级兼容键/路径/可执行名均保持不变。
5. **验证与仓级门禁全绿**：Windows 本机 `cargo test --manifest-path apps/desktop/Cargo.toml`、`pytest tests/unit/test_desktop_packaging.py`、实时端到端 GUI 验证与 `check_source_size.py`、`check_platform_parity.py`、`docs_check.py`、`check_desktop_acceptance.py`、`check_change_unit_archived.py` 全部通过。
