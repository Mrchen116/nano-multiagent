# feat-1219 Gate 4 审查结论与验收证据

- **受审版本**：`d442a2d00`（原 Gate 4 独立审定提交 `946c1c2f369995633e227b312ff7731d0bb51040` + 合入 `origin/develop` `11e49b4a0` 后 `remove_conversation` 托盘目标同步对齐与本机实测复验）
- **总体结论**：`Approved`
- **独立审查员**：`97abd924-7a96-41ed-ae75-6f9c11eeaf6b`
- **delta-spec 校对**：`aligned`（`docs/specs/im/desktop-client.md`）
- **Findings**：`0 CRITICAL / 0 WARNING / 1 NOTE`（本版已更新 `review.md` 受审版本为 `946c1c2f3` 并在下方《桌面原生验收表》覆盖 `托盘`、`通知`、`系统确认`、`外链与协议`）

## 审查结果汇总

| 审查编组 / 能力 | 判断 | 证据摘要 |
|---|---|---|
| `change-code-review` | `pass` | 完整审阅 `origin/develop..946c1c2f3` 全部 diff：`apps/desktop/src/taskbar_badge.rs` 彻底移除 `set_overlay_icon` 与 32×32 红点数字角标渲染，改为 `WindowsTaskbarAttentionTracker`（含 `zero_unread_alert` 与 `show_tray_unread_dot()`）、直接 Win32 `FlashWindowEx`（`FLASHW_TRAY, 4` / 无条件 `FLASHW_STOP, 0`）以及 4×4 超采样无数字托盘右上角小红点合成器 `render_windows_tray_icon_rgba`（零边缘裁切像素断言）；`notifications/unread.rs` 与 `delivery.rs` 精确追踪最新未读路由（重连保留排序与 `?thread=`、已读自动回退次新未读、按 `has_unread_for_route` 隔离零未读提醒与普通未读）；`tray.rs` 覆盖 6 处 Windows 托盘红点同步点（含 `--background` 无主窗口态）、先释放锁再调 Win32/托盘 API，左键点击托盘图标优先直达最新未读或待看提醒路由，macOS Dock 角标与单色模板菜单栏零退化且条件编译零告警；Windows 安装器 `CrewdenDesktop.iss`（`AppName=Crewden`、`Crewden.lnk`、`[InstallDelete]` 清理旧 `Crewden Desktop.lnk`、`URL:Crewden`）、`DesktopGatewayHost.cs`、宿主提示与测试统一去 `Desktop` 改为 `Crewden` 并完整保留全部升级兼容标识；`docs/specs/im/desktop-client.md` 与实现完全一致。 |

## 桌面原生验收表

- 桌面操作范围：托盘、通知、系统确认、外链与协议

| 桌面操作 | 客户端 | 验收 | 受审提交 | 系统输入 | 最终观察 | 证据或原因 |
| --- | --- | --- | --- | --- | --- | --- |
| 托盘 | macOS WKWebView | 缺口 | — | — | — | 当前本机为 Windows 10/11 主机，无 macOS 交互桌面环境；macOS 保持既有 `set_badge_count` Dock 数字角标与单色模板菜单栏图标，托盘 tooltip 统一改为 `Crewden` 并同步接入左键点击直达最新未读会话，待 macOS CI 编译与 macOS 真机核验 |
| 托盘 | Windows WebView2 | 实测 | d442a2d00 | 启动隔离本地 IM 与本机编译 `crewden-desktop.exe`（`d442a2d00`），窗口停在 `/settings/general` 并最小化，由 Bob 发真实消息点亮托盘小红点后，真实鼠标左键点击右下角系统托盘 `Crewden` 图标 `(2329, 1415)`；另经 5 帧任务栏+托盘截屏核验空闲、未读、聚焦、再收消息与跨端已读全周期 | PE `ProductName=Crewden`、`FileDescription=Crewden`，主窗口标题与托盘悬停提示均为 `Crewden`；空闲态托盘图标无红点，收到新消息后右上角呈现清晰无数字小红点，左键点击托盘图标立即恢复窗口（`IsIconic=False`）并直接导航至 `/chat/c_mskngl`；跨端标为已读后托盘小红点自动消失恢复原图标 | `C:/Users/Administrator/.gemini/antigravity/brain/dce505b8-2632-456b-91a6-44196372f37e/scratch/windows-tray-click-verify.log` 与 `windows-live-e2e.log`（含 `taskbar-1-idle.png` 至 `taskbar-5-cleared-by-remote-read.png`） |
| 通知 | macOS WKWebView | 不涉及 | d442a2d00 | — | macOS 未修改 `macos_notify.rs` 原生通知流程，且 Windows 任务栏高亮逻辑在非 Windows 平台为空操作不触发 Dock 弹跳 | macOS 原生通知逻辑无行为变更 |
| 通知 | Windows WebView2 | 实测 | d442a2d00 | 启动隔离本地 IM（`http://127.0.0.1:18793`）与本机编译 `crewden-desktop.exe`（`d442a2d00`），注册登录 Alice 与 Bob 建立单聊；依次执行：1) 最小化 Crewden 截屏；2) Bob 发第 1 条真实消息；3) 恢复并聚焦 Crewden 后再最小化；4) Bob 发第 2 条真实消息；5) 窗口保持最小化时由 Alice 远端接口标为已读 | 5 张真实 `Shell_TrayWnd`（`2560×50`）截屏逐帧确认：1) 空闲态深色无红点角标且托盘图标干净；2) 收到第 1 条消息后 `Crewden` 任务栏按钮点亮 Windows 原生橙色高亮（无叠加角标）且托盘亮起右上角小红点；3) 窗口获取前台焦点后任务栏高亮熄灭、托盘红点因仍有未读继续保留；4) 收到第 2 条消息后任务栏再次点亮橙色高亮；5) 跨端已读后窗口仍在最小化态即经 `FLASHW_STOP` 熄灭任务栏高亮并清除托盘红点，全过程干净退出并回收临时目录 | `C:/Users/Administrator/.gemini/antigravity/brain/dce505b8-2632-456b-91a6-44196372f37e/scratch/windows-live-e2e.log`（含 `taskbar-1-idle.png` 至 `taskbar-5-cleared-by-remote-read.png`） |
| 系统确认 | macOS WKWebView | 缺口 | — | — | — | 本机为 Windows 主机；`diagnostics.rs` macOS `display alert` 标题已统一更新为 `Crewden`，待 macOS 实机确认 |
| 系统确认 | Windows WebView2 | 缺口 | — | — | — | `diagnostics.rs` `MessageBoxW` 与 `DesktopGatewayHost.cs` `MessageBox.Show` 标题已改为 `Crewden` 且 `DesktopGatewayHost.cs` 已用 `csc.exe` 0 警告编译通过，未在交互桌面手动触发致命错误弹窗 |
| 外链与协议 | macOS WKWebView | 不涉及 | d442a2d00 | — | 仅修改 Windows 注册表 `HKCU\Software\Classes\crewden-desktop` 协议描述为 `URL:Crewden`，macOS `CFBundleURLTypes` 与外链逻辑未变更 | macOS 协议注册无变更 |
| 外链与协议 | Windows WebView2 | 缺口 | — | — | — | 当前本机未安装 Inno Setup 编译器，未运行完整安装包并由浏览器拉起协议确认弹窗；`CrewdenDesktop.iss` 与 `windows_notify.rs` 已统一为 `URL:Crewden` 与 `Crewden.lnk` 并由 `test_desktop_packaging.py` 与 Windows CI `smoke.ps1` 覆盖 |

## 自动化验证记录

- Rust 任务栏高亮与托盘红点单测：`cargo test --manifest-path apps/desktop/Cargo.toml --lib taskbar_badge` -> `5 passed, 0 failed`
- Rust 托盘文案与点击目标路由单测：`cargo test --manifest-path apps/desktop/Cargo.toml --lib tray::tests` -> `7 passed, 0 failed`
- Rust 通知、最新未读路由与会话作用域单测：`cargo test --manifest-path apps/desktop/Cargo.toml --lib notifications` -> `34 passed, 0 failed`（含合入 `feat-1217` 后的 `remove_conversation_drops_entry_and_updates_unread_badge` 托盘最新未读路由回退/清零断言与 `stream_handles_conversation_hidden_and_unhidden_events`）
- Rust 编译与二进制构建：`cargo check --manifest-path apps/desktop/Cargo.toml --tests` 与 `cargo build --manifest-path apps/desktop/Cargo.toml --bin crewden-desktop` -> `0 errors`（本次修改文件 `0 warnings`）
- Windows C# 宿主编译：`csc.exe` 编译 `packaging/desktop/windows/DesktopGatewayHost.cs` -> `exit 0, 0 warnings`
- Windows 打包契约单测：`python -m pytest tests/unit/test_desktop_packaging.py -k "not build_graph and not layout_verify"` -> `14 passed`（含 `AppName=Crewden`、`Crewden.lnk`、`[InstallDelete]` 清理旧 `Crewden Desktop.lnk` 与 `URL:Crewden` 断言）
- Windows 端到端实时收消息与托盘左键直达实测：起隔离本地 IM + 编译版 `crewden-desktop.exe`（`946c1c2f3`），5 张真实 `Shell_TrayWnd` 截屏（`taskbar-1-idle.png` ~ `taskbar-5-cleared-by-remote-read.png`）与左键点击托盘实测日志（`windows-tray-click-verify.log`）验证任务栏高亮、托盘无数字小红点、跨端已读双熄灭及点击托盘直达 `/chat/c_siymnm` 全部通过
- 仓级门禁：`check_source_size.py`（阻断 0 份）、`check_platform_parity.py --base-ref origin/develop`、`check_desktop_acceptance.py --base-ref origin/develop`、`check_change_unit_archived.py --base-ref origin/develop` 全部通过

## 流程收口

- **最终结论**：`Approved`
- **开放问题**：无
- **归档路径**：`docs/changes/archive/feat-1219-windows-taskbar-highlight-and-app-name/`
