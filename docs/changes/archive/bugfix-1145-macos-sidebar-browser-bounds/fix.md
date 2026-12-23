# macOS 桌面端侧边栏原生网页遮挡地址栏（bugfix-1145）

> Platform-Parity-Exempt: 仅修复 macOS 桌面宿主 `FullSizeContentView` 标题栏高度导致的侧边栏子 `WKWebView` 纵坐标偏移；Windows `WebView2` 走 Win32 客户区坐标不存在同因，Web/iOS/Node 不含桌面原生侧边栏子 WebView。

## 原始反馈

- J 原话（首次反馈）：「不管是打得开还是打不开网页，为什么看不到上面的网址栏？这是符合预期的吗？我们当时是模仿的T三Code吧？」
  - 附件一：`/Users/czj/Repos/nano-multiagent/.nano-downloads/a_7da25a-image.png`（侧边栏网页白屏态，标签栏下方仅见圆角地址框上缘细边，工具栏其余部分被白屏遮挡）
  - 附件二：`/Users/czj/Repos/nano-multiagent/.nano-downloads/a_e8c2a8-image.png`（侧边栏成功加载的深色原型网页，标签栏下方同样仅见地址框上缘细边，且网页底部与窗口底边间留出约 `28pt` 纯白空隙）
- J 原话（追问与立项确认）：「地址栏的问题，windows是否也有？以及最新代码中是否还有？有的话，这个问题要开unit修」

## 现象与复现

1. **受影响版本与分支核实**：
   - 用户本机已安装版本（`/Applications/Crewden.app` `v2.12.0`，macOS SDK `15.5`）与最新 `origin/develop`（`2178374a0`）、`v2.13.0`（`a9c3dffe0`）及在途分支 `#919`（`unit/bugfix-1130-macos-child-webview-keydown`）、`#925`（`unit/feat-1134-desktop-four-pane-workspace`）在 `apps/desktop/src/sidebar_browser/mod.rs`、`apps/desktop/src/tray.rs` 与 `apps/desktop/Cargo.lock`（`tauri 2.12.7`、`tauri-runtime-wry 2.12.5`、`wry 0.57.4`、`tao 0.37.3`）上的子 WebView 边界定位逻辑完全一致，**最新 `origin/develop` 仍存在该问题**。
   - 核对 `docs/specs/im/desktop-client.md`（L497–505）及 `docs/changes/archive/feat-1031-desktop-sidebar-workspace/spec.md`：右侧浏览器标签页应在 `38pt` 标签栏正下方始终展示 `36pt` 单行紧凑地址栏（含后退/前进/刷新、非编辑态域名/点击或 `⌘L` 编辑完整 URL、搜索/复制/外跳）。
2. **真机截图逐像素观测**：
   - 截图一（`2940×1722px @ 2x = 1470×861pt`）：顶部标题栏 `0–28pt`，标签栏 `28–66pt`，地址栏背景从 `66pt` 开始、地址框圆角顶边在 `71pt`；但 `74pt` 起即被原生 `WKWebView` 白色视图覆盖，地址栏仅露出顶部约 `8pt`（地址框顶端 `3pt`）。
   - 截图二（`1342×1716px @ 2x`）：深色原型页同样在标签栏底边下方 `8pt`（地址框顶边下方 `3pt`）直接开始，且在窗口底边上方正好留出 `56px = 28pt` 纯白空隙，说明整个原生子 `WKWebView` 高度正确但**整体上移了 `28pt`**。
3. **跨端（Windows `WebView2`）核对**：
   - 逐行核对 `wry-0.57.4/src/webview2/mod.rs`（`create_container_hwnd`、`set_bounds`、`set_bounds_inner`）与 `apps/desktop/src/tray.rs`：Windows 上 `main-ui` 与侧边栏子 WebView 均挂载为父 `HWND` 的标准 `WS_CHILD` 窗口，`CreateWindowExW` / `SetWindowPos` 坐标原点天然位于 Win32 标题栏下方的客户区左上角，不存在 macOS `FullSizeContentView` 将标题栏算入 `contentView` 高度的机制。本机无 Windows 真机，Windows 侧以源码核对为主并在 `review.md` 如实标注未真机实测缺口。
4. **范围边界**：
   - 仅修复 macOS 侧边栏原生子 `WKWebView` 纵坐标偏移导致遮挡地址栏（含页内搜索条/提示横幅）的问题；不延展至网页连通性排查（截图一 `127.0.0.1` 失败态行为）、不修改前端样式或 Windows `WebView2` 定位逻辑。

## 根因

1. `apps/desktop/src/tray.rs` 通过 `tauri::window::WindowBuilder::new` 创建 macOS 主窗口；`tauri-runtime-wry 2.12.5`（`src/lib.rs:779,1116-1120`）在 macOS 默认应用 `TitleBarStyle::Visible`，会同时开启 `NSWindowStyleMask::FullSizeContentView`（`titlebarAppearsTransparent = false`）。
2. 在 `FullSizeContentView` 窗口中，`NSWindow.contentView` 的高度包含顶部系统标题栏（macOS 15 SDK 为 `28pt`，macOS 26 SDK 为 `32pt`），而 `NSWindow.contentLayoutRect` 仅覆盖标题栏下方安全区域。挂载于 `contentView` 的主前端 `main-ui` `WKWebView` 会自动应用顶部安全区内边距（`safeAreaInsets.top == 标题栏高度`），因此前端 DOM 中 `viewportRef.current.getBoundingClientRect().top` 是从**标题栏下沿**起算（标签栏 `38pt` + 地址栏 `36pt` = `74pt`）。
3. `apps/desktop/src/sidebar_browser/mod.rs` 在创建子 WebView（`create_native_child_webview`）及更新位置（`open_or_activate_tab` 已存活分支、`set_bounds`）时，将前端传来的 DOM `bounds.y` 未加标题栏顶部内边距便直接传给 `Window::add_child` / `Webview::set_bounds`。`wry 0.57.4`（`src/wkwebview/mod.rs:1553-1555`）按 `contentView.frame.size.height - y - height` 换算 AppKit 底左坐标时，等价于把子 `WKWebView` 整体上移了一个标题栏高度（`28pt`/`32pt`），从而向上覆盖地址栏下部的 `28pt` 并在窗口底部留出等高白边。
4. 与在途 PR 兼容性：`#919`（`CrewdenWebViewHostView` 替换 `contentView`）与 `#925`（四栏工作台）均未消除该偏移；在 `sidebar_browser` 独立 macOS 坐标模块按实时 `NSWindow.contentView` 与 `NSWindow.contentLayoutRect` 动态计算顶部内边距，可同时兼容 macOS 15/26 SDK、原生全屏（标题栏隐藏时内边距自动归 `0`）以及 `#919`/`#925` 且零冲突。

## 修复

1. 新增 macOS 专属坐标换算模块 `apps/desktop/src/sidebar_browser/macos_bounds.rs`（仅使用公开 AppKit API `NSWindow::contentView`、`NSWindow::contentLayoutRect`、`NSView::bounds`、`NSView::convertRect_fromView` 与 `NSView::isFlipped`，零私有 SPI）：
   - `compute_top_content_inset` 纯函数计算 `contentView` 顶边与 `contentLayoutRect` 顶边之间的垂直逻辑像素差（非有限值与负值安全收敛为 `0.0`）。
   - `top_content_inset_for_ns_window` / `top_content_inset_for_window` / `resolve_native_bounds` 严格在 AppKit 主线程实时读取主窗口标题栏顶部内边距（普通 `FullSizeContentView` 窗口自动匹配 macOS 15 SDK `28pt` / macOS 26 SDK `32pt`，原生全屏或无 `FullSizeContentView` 时自动归 `0pt`，且兼容 `#919` 替换 `contentView`）。
2. 在 `apps/desktop/src/sidebar_browser/mod.rs` 新增 `LogicalBounds::with_top_inset` 与 `resolve_child_bounds_on_main_thread`，并在全部 3 处侧边栏子 WebView 定位路径（均已运行在主线程）统一换算：
   - 新建子视图：`create_native_child_webview` 调用 `main_win.add_child` 前；
   - 切回已存活标签：`open_or_activate_tab` 已存活分支调用 `wv.set_bounds` 前；
   - 动态布局同步：`set_bounds` 调用 `wv.set_bounds` 前。
   - 非 macOS 平台保持 `bounds.clamped()` 原样透传，不改动 Windows `WebView2` 定位逻辑、`tray.rs`、`macos.rs` 或任何前端样式/协议文件，与在途 `#919`、`#925` 零冲突。

## 验证

1. **Rust 单元测试与编译检查**：
   - `cargo check --manifest-path apps/desktop/Cargo.toml --all-targets`：通过，零新增告警。
   - `cargo test --manifest-path apps/desktop/Cargo.toml --lib sidebar_browser`：9/9 通过（含新增 `macos_bounds::tests` 4 项坐标/标题栏/全屏/翻转/复现截图几何测试与 `sidebar_browser::tests::logical_bounds_with_top_inset_shifts_only_y_and_guards_invalid_offsets`）。
   - `cargo test --manifest-path apps/desktop/Cargo.toml --lib tray::tests`（4/4）、`sidebar_state::tests`（3/3）、全量 `cargo test --lib` 除 2 项依赖未安装 `node_modules` 的既有测试外 165/165 通过（2 ignored）。
2. **本机 macOS 26.5.2 原生组合窗口隔离实测（合成数据，不触碰日常账号/客户端或 CuaDriver）**：
   - **修复前复现对照**（独立 AppKit + 双 `WKWebView` 组合窗口探针，复刻 Tauri `TitleBarStyle::Visible` / `FullSizeContentView` + `wry` `window_position`）：实测 `cvH=840.0`、`layoutH=808.0`、`topInset=32.0`、`mainWV.safeArea.top=32.0`、`DOM.innerH=808.0`、`toolbar=[38.0..74.0]`；修复前未补偿时 `childFrame.originY=32.0`、`toolbarOverlap=32.0pt`、`bottomGap=32.0pt`，精确复现 J 真机截图中的顶部遮挡与底部白边。
   - **修复后真实 Tauri 2 + `crewden_desktop` 组合窗口实测**（临时隔离探针直接链接本分支 `crewden_desktop::sidebar_browser::SidebarBrowserManager` + `tauri 2.12.7` + `wry 0.57.4` + `tao 0.37.3`，加载本地合成 `main-ui` 与深色合成网页）：
     - 新建路径（`open_or_activate_tab` create）：`cvH=840.0`、`layoutH=808.0`、`topInset=32.0`、`childFrame=(740.0, 0.0, 540.0, 734.0)`、`childTop=106.0 == toolbarBottom=106.0`、`bottomGap=0.0`；
     - `⌘F` 页内搜索条展开（`set_bounds`，`+34pt`）：`childTop=140.0 == expected=140.0`、`bottomGap=0.0`；
     - 切回已存活标签（`open_or_activate_tab` reactivate）：`childTop=106.0 == toolbarBottom=106.0`、`bottomGap=0.0`；
     - 窗口缩放至 J 截图同尺寸 `1470×861pt`：`domH=829.0 == layoutH=829.0`、`topInset=32.0`、`childTop=106.0 == toolbarBottom=106.0`、`bottomGap=0.0`。
   - 临时探针目录 `/tmp/bugfix-1145-native-verify` 已清理。
3. **验证边界与未实测项**：
   - 尚未在完整打包的 `Crewden.app`（`macOS SDK 15.5`）中做真人目视截屏与 macOS 原生全屏切换手测（未触碰日常安装客户端与 CuaDriver 系统权限）。
   - Windows `WebView2` 本机无 Windows 10/11 宿主机，仅完成 `wry 0.57.4` / `tray.rs` / `sidebar_browser/mod.rs` 源码核对（无 `FullSizeContentView` 机制，本次改动受 `#[cfg(target_os = "macos")]` 门控不影响 Windows），未在 Windows 真机实测。
