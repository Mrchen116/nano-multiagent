# feat-1031: Review

## 范围与版本

- 本次问题与需求/设计位置：`docs/changes/archive/feat-1031-desktop-sidebar-workspace/spec.md`、`docs/changes/archive/feat-1031-desktop-sidebar-workspace/design.md`、`docs/changes/archive/feat-1031-desktop-sidebar-workspace/design-review.md` 及 `specs/im/{desktop-client,web-chat-ux,spec}.md`
- 实际 `executed_base` / `validated_at`：`c073e9e5e18a04c20181b93fac5e6fb02e82e5f2` / `58fd1bf2f4fe41e1989560687e653b472bf54d0b`
- 最终 `effective_base` / `effective_through` 与保留依据：`773e252c1`（`origin/develop`，含 `feat-1030` 与 `bugfix-1029`） / `dab792ed0`（集成合入并保留双方全部业务保证：`feat-1030` 代理 `im_client` 所有权适配、将 `network_proxy.broker_port()` 纳入侧边栏受保护端口清单、`quit.rs` 双侧清理共存、`DesktopRouteAttentionLayout` 同时挂载 `DesktopNetworkProxyHost` 与 `DesktopLinkContextMenu`；`bugfix-1029` `requestedMessageId`/`sameLocalFile`/`AgentWorkArtifactSource` 完整保留；合并树通过 107/107 Rust 测试 0 警告、114/114 合并 Vitest 与全部契约门禁，并交独立审查者 Group A 完成合并后集成复核）
- 整体结论：`Approved`

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 全量代码正确性、安全边界（零私有 Apple SPI、零新增 Tauri command、15 个 loopback 契约、4 条生命周期清理、Windows WebView2 绑定与 STA 线程）及 delta-spec 校对 | `change-code-review`（独立审查者 Group A `e6d43ab4`，Round 1 + Delta Re-review @ `58fd1bf2f`） | `pass` | `cargo test --lib` 97 passed / 0 failed / 0 warnings；`check:client-contracts` & `inventory:contracts` 0 errors；`test_runtime_dependency_contract.py` 16 passed；`docs_check.py` 257 sources pass；Vitest 侧边栏 14 passed；静态核对 `macos.rs` 零私有 SPI 与 `windows.rs` 对齐 `webview2-com 0.39.1` / `windows 0.62`；Windows 实际编译留待 CI 验证。 |
| 3 条核心产品旅程（侧栏壳与启动页/多标签、内嵌浏览器生命周期/下载/权限/外部协议/错误提示/发声/LRU 保活、本机 PTY 终端与浏览联动/防误关/退出留存）及 Web 严格隔离 | `product-journey-review`（独立审查者 Group B `6278c1c7`，Round 1 + Delta Re-review @ `58fd1bf2f`） | `pass` | 基于实时隔离 IM（`127.0.0.1:55470`）与实时重编 macOS `crewden-desktop`（`58fd1bf2f`）独立执行 14/14 增量验证与全链路检查全绿；刷新原生 `WKWebView` 快照（`macos-real-wkwebview-snapshot.png`、`macos-real-wkwebview-page2.png`）与 3 条 H.264 录屏；Web 端无启动页/浏览器/终端/设置项且初始包零 `xterm` 代码；Windows 实机与 macOS TCC 物理键鼠项见下方桌面原生验收表客观缺口声明。 |
| 桌面侧栏视觉层级、Crewden 轻暖色连续性、`460px`/`360px` 窄栏响应式单行工具栏与终端头、浮层遮挡快照协调、右键菜单对齐与中英文文案一致性 | `frontend-experience-review`（独立审查者 Group B `6278c1c7`，Round 1 + Delta Re-review @ `58fd1bf2f`） | `pass` | 独立逐帧核查原型对照与 7 张 `58fd1bf2f` 增量实测截图（含 `360px` 窄栏标签溢出、2 行折行横幅、左对齐外链右键菜单、无转圈标签恢复、中文/英文双态与 Desktop 设置卡），无阻塞体验缺陷。 |
| 平台契约与跨端隔离回归（Desktop 偏好设置、聊天/卡片/附件链接路由、会话列表跨会话发声角标） | `change-code-review` + `product-journey-review`（独立复核 @ `58fd1bf2f`） | `pass` | 8 套相关 Vitest（89/89 passed）与 Web 端实时验收（`web-isolation-check.png`）确认 Web/iOS/Node 行为不受 Desktop 侧边栏改造破坏。 |

## 五端场景保留说明

| 场景/端 | 判断 | 测试 | 理由 |
|---|---|---|---|
| account/iOS | retained | src/IM/ios/UITests/LocalFirstLaunchUITests.swift | 仅在 Desktop 账号设置页新增侧栏浏览器偏好卡，iOS 无对应入口且不修改服务端账号契约 |

## 桌面原生验收表

桌面操作范围：文件保存、剪贴板、系统确认、外链与协议、快捷键、右键、视频播放、全屏、托盘、通知、拖放

| 桌面操作 | 客户端 | 验收 | 受审提交 | 系统输入 | 最终观察 | 证据或原因 |
|---|---|---|---|---|---|---|
| 文件保存 | macOS WKWebView | 缺口 | `58fd1bf2f` | 代理环境无 macOS Accessibility/Screen Recording TCC 物理键鼠授权，未做 Finder 物理点击与手动拖拽操作 | 已在实时 `crewden-desktop`（`58fd1bf2f`）`WKWebView` + `WKDownloadDelegate` 实测写入 `~/Downloads/crewden-j2-download.txt`、慢速进度轮询、主线程取消与重试恢复（`~/.cache/nano-evidence/feat-1031/j2-04-download-banner.png`、`journey-2-browser-lifecycle-security.mp4`），原生 Finder 定位交互待 macOS 真人桌面补验 | 客观宿主权限边界：代理终端未获 macOS TCC 辅助功能/录屏授权，不篡改系统权限 |
| 文件保存 | Windows WebView2 | 缺口 | `58fd1bf2f` | 无 Windows 10/11 交互宿主机 | 未在真实 Windows 10/11 客户端实测 `ICoreWebView2_4::DownloadStarting` 落盘与 Explorer 定位；已在 `apps/desktop/src/sidebar_browser/windows.rs` 对齐 `webview2-com 0.39.1` STA 主线程取消及 `USER_CANCELED` 状态判断 | 客观宿主环境边界：当前为 macOS Apple Silicon 宿主机，待 Windows 候选包真机补验 |
| 剪贴板 | macOS WKWebView | 缺口 | `58fd1bf2f` | 代理环境无 macOS TCC 物理键鼠授权，未跨外部系统应用执行物理 `⌘C`/`⌘V` 粘贴比对 | 已验证工具栏「复制链接」、标签/外链右键复制与 xterm 复制快捷键接线，未在原生 AppKit 窗口内跨外部 App 实测粘贴 | 客观宿主权限边界：待 macOS 真人桌面补验跨应用粘贴对比 |
| 剪贴板 | Windows WebView2 | 缺口 | `58fd1bf2f` | 无 Windows 10/11 交互宿主机 | `windows.rs` 显式放行 `COREWEBVIEW2_PERMISSION_KIND_CLIPBOARD_READ` 并阻断敏感设备权限，未在真机执行跨应用粘贴对比 | 客观宿主环境边界：无 Windows 宿主机，待 Windows 真机补验 |
| 系统确认 | macOS WKWebView | 缺口 | `58fd1bf2f` | 代理环境无 macOS TCC 物理键鼠授权，未在原生 AppKit 顶层窗口物理点击 | 已在实时 `crewden-desktop`（`58fd1bf2f`）验证运行中 `sleep 30 &` 终端关闭与批量关闭触发应用内确认弹窗（取消保留进程、确认终止并关闭，见 `j3-04-terminal-active-child-confirm.png`、`journey-3-local-terminal-linkage.mp4`），待 macOS 原生窗口真机复核 | 客观宿主权限边界：代理终端未获 macOS TCC 物理桌面操作授权 |
| 系统确认 | Windows WebView2 | 缺口 | `58fd1bf2f` | 无 Windows 10/11 交互宿主机 | 终端活跃子进程检测（`CreateToolhelp32Snapshot`）与应用内防误关确认共用前端交互与 `sidebar_terminal.rs` 契约，未在真机执行 | 客观宿主环境边界：无 Windows 宿主机，待 Windows 真机补验 |
| 外链与协议 | macOS WKWebView | 缺口 | `58fd1bf2f` | 代理环境无 macOS TCC 物理键鼠授权且启用 `CREWDEN_SUPPRESS_OS_OPEN=1` 避免弹窗 | 已在实时 `crewden-desktop`（`58fd1bf2f`）实测聊天/终端 `⌘+点击` 开侧栏浏览器、`file://` 拒绝、`127.0.0.1` 受保护宿主端口 403 阻断、`mailto:` 顶部提示条点击「允许打开」返回 HTTP 200 并写入 `open-actions.jsonl`（`j2-02`、`j2-03`、`j3-02b`、`fix-verify-blank-blocked-port.png`），真实唤起 Mail/Safari 与原生 OAuth 弹窗登录回传待真人桌面补验 | 客观宿主权限边界：未在原生桌面实测外部系统默认应用唤起与 OAuth 弹窗手工登录 |
| 外链与协议 | Windows WebView2 | 缺口 | `58fd1bf2f` | 无 Windows 10/11 交互宿主机 | `windows.rs` 与 `local_node.rs` 实现了受保护端口阻断、`open_external_scheme_url`（`Start-Process`）与 OAuth `NewWindowResponse::Create`，未在真机实测 | 客观宿主环境边界：无 Windows 宿主机，待 Windows 真机补验 |
| 快捷键 | macOS WKWebView | 缺口 | `58fd1bf2f` | 代理环境无 macOS TCC 物理键鼠授权，无法向原生 `WKWebView` 第一响应者发送物理 `NSEvent` / 触控板双指滑动 | 已通过回环桌面前端实测 `⌘\`、`⌘T`、`B/T/F/W`、`⌘F`、`⌘K`、`⌘⇧T`、`Ctrl+Tab` 及静态核对 `macos.rs` `NSEvent::addLocalMonitorForEventsMatchingMask`、`NSBackTabCharacter` 与 `Menu::default` `Cmd+W` 三分流（弹窗/侧栏/隐藏主窗），原生 `WKWebView` 获焦物理按键与触控板滑动待真人补验 | 客观宿主权限边界：未获 macOS Accessibility TCC 授权 |
| 快捷键 | Windows WebView2 | 缺口 | `58fd1bf2f` | 无 Windows 10/11 交互宿主机 | `windows.rs` 实现了 `AcceleratorKeyPressedEventHandler`（`Ctrl+F/L/R/W/T/Shift+T/\/K/Tab/1~9/+-0`、`Alt+←/→`、`F5`）与 `main-ui` 焦点回交，未在真机实测 | 客观宿主环境边界：无 Windows 宿主机，待 Windows 真机补验 |
| 右键 | macOS WKWebView | 缺口 | `58fd1bf2f` | 代理环境无 macOS TCC 物理键鼠授权，未在原生 AppKit 窗口物理右键 | 已在实时 `crewden-desktop`（`58fd1bf2f`）实测标签栏统一右键菜单（含 `WKWebView` 真实原生 PNG 快照无遮挡渲染 `j1-05-tab-context-menu-occlusion.png`）、聊天外链左对齐右键菜单（`fix-verify-link-context-menu.png`）及选区跨链接退让原生复制，原生窗口物理右键待真人复核 | 客观宿主权限边界：未获 macOS TCC 物理桌面输入授权 |
| 右键 | Windows WebView2 | 缺口 | `58fd1bf2f` | 无 Windows 10/11 交互宿主机 | 与 macOS 共用主界面右键菜单与 `OverlayOcclusionCoordinator`，未在 Windows 原生窗口实测 | 客观宿主环境边界：无 Windows 宿主机，待 Windows 真机补验 |
| 视频播放 | macOS WKWebView | 缺口 | `58fd1bf2f` | 代理环境无 macOS TCC 录屏与物理音视频观察条件 | 已在实时 `crewden-desktop`（`58fd1bf2f`）`WKWebView` 实测 `<audio>`/`AudioContext` 发声检测、标签喇叭图标、静音切换及跨导航保持静音与跨会话左侧发声标记，原生画面流畅播放与扬声器听感待真人桌面补验 | 客观宿主权限边界：代理环境无法直接听音或录屏观察原生视频播放 |
| 视频播放 | Windows WebView2 | 缺口 | `58fd1bf2f` | 无 Windows 10/11 交互宿主机 | `windows.rs` 已接 `ICoreWebView2_8::IsDocumentPlayingAudio` 与 `SetIsMuted`，未在 Windows 真机实测音视频播放 | 客观宿主环境边界：无 Windows 宿主机，待 Windows 真机补验 |
| 全屏 | macOS WKWebView | 缺口 | `58fd1bf2f` | 代理环境无 macOS TCC 物理窗口与录屏授权 | 未在 macOS 原生窗口物理触发网页内 HTML5 视频全屏进出与焦点恢复 | 客观宿主权限边界：待 macOS 真人桌面补验网页全屏进出与焦点恢复 |
| 全屏 | Windows WebView2 | 缺口 | `58fd1bf2f` | 无 Windows 10/11 交互宿主机 | 未在 Windows 10/11 真机验证网页视频全屏进出与焦点恢复 | 客观宿主环境边界：无 Windows 宿主机，待 Windows 真机补验 |
| 托盘 | macOS WKWebView | 缺口 | `58fd1bf2f` | 代理环境无 macOS TCC 物理菜单栏点击授权 | `lib.rs` 已修正 `Cmd+W` 隐藏主窗同步调用 `coord.set_window_hidden()` 与 `maybe_auto_apply_when_hidden(&state)`，物理点击系统托盘显隐主窗与恢复侧栏待真人补验 | 客观宿主权限边界：未获 macOS Accessibility TCC 授权 |
| 托盘 | Windows WebView2 | 缺口 | `58fd1bf2f` | 无 Windows 10/11 交互宿主机 | 未在 Windows 真机点击托盘图标验证主窗显隐与侧栏恢复 | 客观宿主环境边界：无 Windows 宿主机，待 Windows 真机补验 |
| 通知 | macOS WKWebView | 缺口 | `58fd1bf2f` | 代理环境无 macOS TCC 通知中心点击授权 | 已在实时 `WKWebView` 实测网页 `Notification.requestPermission()` 默认拒绝并展示顶部引导条（无系统权限弹窗），macOS 通知中心点击唤起主窗回归待真人补验 | 客观宿主权限边界：未获 macOS TCC 授权，无法在系统通知中心物理点击 |
| 通知 | Windows WebView2 | 缺口 | `58fd1bf2f` | 无 Windows 10/11 交互宿主机 | `windows.rs` 已对 `COREWEBVIEW2_PERMISSION_KIND_NOTIFICATIONS` 默认拒绝且 `SetSavesInProfile(false)`，Windows 通知中心点击回归待真机补验 | 客观宿主环境边界：无 Windows 宿主机，待 Windows 真机补验 |
| 拖放 | macOS WKWebView | 缺口 | `58fd1bf2f` | 代理环境无 macOS TCC Finder 拖放授权 | `sidebar_browser/mod.rs` 对 `sidebar-web-*` 子视图与弹窗均显式调用 `.disable_drag_drop_handler()`，确保不抢占主窗 `main-ui` 原生文件拖放；从 Finder 物理拖文件进主聊天/话题栏回归待真人桌面补验 | 客观宿主权限边界：未获 macOS TCC 物理拖拽授权，待真人按 `file-journey.mjs` 补验 |
| 拖放 | Windows WebView2 | 缺口 | `58fd1bf2f` | 无 Windows 10/11 交互宿主机 | 子视图与弹窗均显式禁用原生拖放处理器，从资源管理器物理拖文件进主窗回归待 Windows 真机补验 | 客观宿主环境边界：无 Windows 宿主机，待 Windows 真机补验 |

## Findings 与关闭

Round 1（受审提交 `efe1d269f44541b752655c575f64b3302738c9cb`）共识别 11 项独立阻塞缺陷（Group A 9 项 + Group B 4 项，其中 2 项同因合并）与全部非阻塞项，已集中修复于 `eac444bee`、`3405ee2df`、`58fd1bf2f` 并经 Group A 与 Group B 独立增量复审全部关闭：

| ID | 位置与触发条件 | 严重度 / 状态 | Resolution | 独立关闭依据 |
|---|---|---|---|---|
| F-01 | `apps/desktop/src/sidebar_browser/macos.rs`：`ACTIVE_DOWNLOADS` 主线程 `thread_local!` 被 Tokio 后台进度轮询与取消接口跨线程读取 | Blocking / confirmed | `eac444bee`：`DownloadDelegateIvars` 持有 `AppHandle`，进度轮询与 `macos::cancel_download(&app, id)` 均派发至 AppKit 主线程；`didFailWithError` 过滤用户取消 `-999` | Group A Delta Re-review @ `58fd1bf2f` closed |
| F-02 | `apps/desktop/src/sidebar_browser/macos.rs`：`webViewWebContentProcessDidTerminate` 未通知管理器触发崩溃恢复 | Blocking / confirmed | `eac444bee`：接入 `manager.on_web_content_process_terminated(&label)`，清理失效视图/委托并发出 `crashed` 事件 | Group A Delta Re-review @ `58fd1bf2f` closed |
| F-03 | `apps/desktop/src/sidebar_browser/windows.rs`：`ICoreWebView2Find::Options` 不存在、`find.Start` 缺泛型、`cancel_download` 跨 STA 线程、`take_pwstr` 泄漏、`SetSavesInProfile(false)` 缺失及 `USER_CANCELED` 误报失败 | Blocking / confirmed | `eac444bee`：改用 `ICoreWebView2_2::Environment` → `ICoreWebView2Environment15::CreateFindOptions` + `FindStartCompletedHandler`、主线程取消、`webview2_com::take_pwstr`、`SetSavesInProfile(false)`、`COREWEBVIEW2_DOWNLOAD_INTERRUPT_REASON_USER_CANCELED` | Group A Delta Re-review @ `58fd1bf2f` 逐项核对 `Cargo.lock` crate 源码 closed |
| F-04 | `sidebar-browser-view.tsx` + `local_node.rs`：外部协议提示条点击「允许打开」调用仅允许 `http(s)` 的 `/desktop/v1/open-external` 恒报 400 | Blocking / confirmed | `eac444bee`：在契约新增 `open_external_scheme` action 与 `local_node::open_external_scheme_url`（白放用户确认外部应用协议、严格封禁危险协议与 `http(s)`）并补 Rust/Vitest 单测 | Group A（单测）+ Group B（实时 `mailto:` HTTP 200 + `open-actions.jsonl` 日志）@ `58fd1bf2f` closed |
| F-05 | `apps/desktop/src/sidebar_browser/macos.rs`：页内导航后静音状态丢失（检查 `active_audio_items` 且注入时机为 `AtDocumentEnd`） | Blocking / confirmed | `eac444bee`：新增 `is_tab_muted(&tab_id)`、隔离桥改为 `AtDocumentStart` 注入并在 `didCommitNavigation` 与 `didFinishNavigation` 均重施静音 | Group A + Group B（实时跨导航 `muted1=true → muted2=true`）@ `58fd1bf2f` closed |
| F-06 | `host_server.rs` + `sidebar_browser/{mod,macos}.rs`：不可达页面（`59999`）与 HTTP `404`/`500` 提前落盘进「最近使用」和重启惰性恢复（含 Group B B1） | Blocking / confirmed | `eac444bee` + `3405ee2df`：移除 `open` 时的提前 `record_loaded_tab`；仅在 `didStartProvisionalNavigation` 重置 HTTP 状态码确保 `404/500` 跨越 `didCommitNavigation` 留存；仅 `< 400` 成功完成后落盘 | Group A + Group B（实时 `404`/`500`/`59999` `leakedRecent=[]`、`leakedConvs=[]`）@ `58fd1bf2f` closed |
| F-07 | `apps/desktop/src/lib.rs` + `sidebar_browser/mod.rs`：macOS `Cmd+W` 仅判 `any(visible)` 劫持左聊窗口、无法关闭 OAuth 弹窗且遗漏隐藏状态通知 | Blocking / confirmed | `eac444bee`：`has_focused_sidebar_pane()` 仅看焦点；新增 `macos::resolve_cmd_w_action` 依次判断 OAuth 弹窗、侧栏 `WKWebView` 第一响应者、侧栏 DOM 焦点，否则隐藏主窗并同步 `coord.set_window_hidden()` 与 `maybe_auto_apply_when_hidden` | Group A Delta Re-review @ `58fd1bf2f` closed |
| F-08 | `desktop-sidebar-host-panel.tsx` + `macos.rs` / `windows.rs`：侧栏网页获焦按 `⌘K`/`Ctrl+K` 时选择器未匹配 `input.chat-sidebar-search` 且未归还 `main-ui` 焦点 | Blocking / confirmed | `eac444bee`：修正选择器匹配 `input.chat-sidebar-search`，并在 macOS/Windows 原生监听拦截全局/栏内输入快捷键时主动 `main_ui.set_focus()` | Group A Delta Re-review @ `58fd1bf2f` closed |
| F-09 | `sidebar-browser-view.tsx`：在空白或惰性恢复标签输入受保护宿主端口，403 后立即清空提示横幅并污染标签标题（含 Group B B2） | Blocking / confirmed | `eac444bee`：将 `setLocalError(null)` 收敛至 `[tabId]` 切换且延后至 `openDesktopSidebarBrowser` 成功后才更新标题/URL/状态，并补 Vitest 回归 | Group A + Group B（`delta-02`、`delta-03` 横幅常驻且标题保持原样）@ `58fd1bf2f` closed |
| F-10 | `desktop-link-context-menu.tsx`：聊天外链右键菜单图标与文字分居两端（Group B B3） | Blocking / confirmed | `eac444bee`：用 `.artifact-tab-menu-label` 包裹每项图标与文案，统一左对齐 7px 间距 | Group B（`delta-01-link-ctx-menu.png` `gap=7px`）@ `58fd1bf2f` closed |
| F-11 | `sidebar_browser/mod.rs` + `sidebar-browser-view.tsx`：恢复或切回已存活同 URL 标签时死转圈、覆盖真实标题或重置 SPA 状态（Group B B4 + Group A NB3） | Blocking / confirmed | `eac444bee` + `58fd1bf2f`：已存活标签仅 `set_bounds` + `show` 并在主线程后发出 `nav_state { is_loading: false }`，不强行重新导航；前端不以 raw host 覆盖真实标题或误置 `isLoading: true` | Group A + Group B（`delta-04-already-live-restore.png` 真实标题/图标且不转圈）@ `58fd1bf2f` closed |
| F-12 | 非阻塞项合集（`TAB_DELEGATES`/`POPUP_DELEGATES` 清理、`NSBackTabCharacter`、快照 `visibility_gen` 竞态防误隐藏、生命周期 `teardown_all_async`、批量关标签走活跃子进程确认、`reloadNonceByTab`、`interactive-card` 修饰键、弹窗权限拒绝、选区跨链接退让原生右键、横幅 2 行折行、平台感知 `⌘F`/`Ctrl+F`、输入态忽略 `⌘⇧T`、设置下拉留白、坏 Favicon 回退、生成常量零 warning） | Non-blocking / confirmed | `eac444bee` + `58fd1bf2f` 全部合入修复 | Group A + Group B 全部确认 closed（仅余 1 条纯视觉微瑕：`360px` 折行横幅左侧图标无 `flex-shrink: 0` 轻微压窄，非阻塞） |

- 存活阻塞 findings：无。

## 流程收口

- 重要目标和关键设计覆盖：7 项 Requirement / 22 个 Scenario（M1 侧栏壳与启动页多标签、M2 双端原生内嵌浏览器与存储/安全/生命周期、M3 本机交互式 PTY 终端与浏览联动）已全部实现并通过独立代码与产品体验审查；Web/iOS/Node 严格隔离。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对：已将 `docs/changes/archive/feat-1031-desktop-sidebar-workspace/specs/im/{desktop-client,web-chat-ux,spec}.md` 归并入 `docs/specs/im/{desktop-client,web-chat-ux,spec}.md`，并将 `docs/specs/im/spec.md` `Desktop Client` Requirement 计数校准为 `26`（`feat-1030` 后的 `22` + 新增 `4`）。
- 版本变化后保留 / 补验的判断与依据：Round 1（`efe1d269f`）后 3 个修复提交（`eac444bee`、`3405ee2df`、`58fd1bf2f`）均已由 Group A 与 Group B 完成独立增量复审并双双给出 `Approved`；与 `origin/develop`（`773e252c1`）合并至 `dab792ed0` 后已全量复跑 107/107 Rust、114/114 合并 Vitest 与全部契约检查，原有独立代码与产品体验结论在无功能退化前提下有效沿用，并由 Group A 独立核验合并增量。
- 关键旅程录屏：已基于冻结提交 `58fd1bf2f` 在同一隔离现场交付全部 3 条 H.264 录屏：
  - `/Users/czj/.cache/nano-evidence/feat-1031/journey-1-sidebar-shell-browser.mp4`
  - `/Users/czj/.cache/nano-evidence/feat-1031/journey-2-browser-lifecycle-security.mp4`
  - `/Users/czj/.cache/nano-evidence/feat-1031/journey-3-local-terminal-linkage.mp4`
  - 原生 Apple `WKWebView` 实拍快照：`/Users/czj/.cache/nano-evidence/feat-1031/macos-real-wkwebview-snapshot.png`、`/Users/czj/.cache/nano-evidence/feat-1031/macos-real-wkwebview-page2.png`
- 测试资源回收结果：已完成本轮全部临时资源回收——停止隔离 `crewden-desktop` 守护进程、停止本地测试夹具服务器、执行 `./scripts/e2e-down.sh` 回收隔离 E2E 栈、删除 `/tmp/feat-1031-desktop-iso` 与 `.gateway-config.yaml.deletions.sqlite3*`，并通过 `ps aux` 核实无残留 worktree 进程（个人已安装的 `/Applications/Crewden.app` 未受影响）。
- 交付范围与剩余事项：完整交付 macOS/Windows 侧边栏并行工作台实现、契约、测试、文档归档与 PR（目标分支 `develop`）；桌面原生验收表所列 Windows 10/11 真机 `WebView2` 及 macOS TCC 物理键鼠项待 CI Windows 编译与候选包真人双端验收补齐。
