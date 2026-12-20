# feat-1031: Desktop 右侧工作台统一启动页、内嵌网页浏览与本机终端 — 技术方案

> 对齐: [spec.md](spec.md) v1

## Changelog

## 现状分析

### 涉及范围

- **桌面宿主窗口与原生能力层（`apps/desktop/`）**：
  - `apps/desktop/Cargo.toml`：启用 `tauri` 的 `unstable` 特性以解锁多子 WebView（`Window::add_child`）；引入纯 Rust `portable-pty` 承载 macOS POSIX PTY 与 Windows ConPTY；macOS 补齐 `objc2-web-kit`（对齐 `Cargo.lock` 锁定的 `0.3.2`）、`objc2-app-kit`（`NSEvent` / `NSView`）、`objc2-foundation`（`NSUUID`）与 `block2` 公开绑定（零私有 Apple SPI）；Windows 将既有 `windows = "0.61"` 升级对齐为 `windows = "0.62"`（与 `wry 0.57.4` / `webview2-com 0.39.1` 锁定的 `windows = "0.62"` / `windows-core = "0.62"` 完全同版，消除 COM 编译冲突），补充 `webview2-com = "0.39"` / `webview2-com-sys = "0.39"` 与 `windows` 的 `Win32_System_Diagnostics_ToolHelp` 特性。
  - `apps/desktop/src/win_job.rs`（新增内部共享工具）：从 `apps/desktop/src/local_im.rs:55-162` 抽取既有 `WindowsJobObject`（`attach_kill_on_close_job`，直接 `kernel32` FFI），供 `local_im.rs` 与 `sidebar_terminal.rs` 共同复用，不重复实现且无需额外 `Win32_System_JobObjects` 特性。
  - `apps/desktop/src/tray.rs` & `apps/desktop/src/lib.rs`：将 `tray.rs` 当前单 `WebviewWindow`（`MAIN_WINDOW_LABEL = "main"`，共 10 处 `get_webview_window` 调用点）重构为父 `tauri::Window`（`MAIN_WINDOW_LABEL = "main"`）+ 铺满窗口且 `auto_resize()` 的主前端子 `tauri::Webview`（`MAIN_WEBVIEW_LABEL = "main-ui"`）+ 动态侧栏网页子 `tauri::Webview`（`sidebar-web-<tab_id>`）与受控隔离登录弹窗（`sidebar-popup-<id>`）；在 `lib.rs` 注册 `tauri::Builder::on_web_content_process_terminate` 复用 Tauri 原生渲染进程崩溃钩子，并替换 macOS `Menu::default` 中默认的 `Cmd+W` 关窗菜单项，使右侧栏获焦时 `Cmd+W` 仅关闭当前右侧标签而非误关主窗口。
  - `apps/desktop/src/sidebar_browser.rs`（新增，按 `#[cfg(target_os = "macos")]` / `#[cfg(target_os = "windows")]` 拆分平台适配子模块）：承载子 WebView 生命周期、有界 LRU 保活（上限 6）与休眠、逻辑坐标 `set_bounds`、遮挡前原生截图快照（`WKWebView.takeSnapshotWithConfiguration` / `ICoreWebView2::CapturePreview`）、独立持久化存储分区（macOS `WKWebsiteDataStore(forIdentifier:)` / Windows `<desktop_home>/sidebar-browser-profiles/<partition_uuid>`）、导航拦截（放行普通 `localhost`，精确阻断 `bootstrap_port` 与 `solo_im_port`，拦截外部协议）、macOS 转发型 `WKNavigationDelegate` + 自管 `WKDownloadDelegate` 与 Windows `ICoreWebView2_4::add_DownloadStarting`（完整进度/取消/失败重试/凭 `download_id` 定位）、`target="_blank"` 与 OAuth `NewWindowResponse::Create` 独立小窗分流、敏感权限默认拒绝（覆盖摄像头/麦克风/定位/录屏/通知）、隔离 `WKContentWorld` 桥接（`⌘F` CSS Custom Highlight API、Favicon、`<audio>`/`<video>` 观测）与受限 `pageWorld` 垫片（敏感权限拒绝与 Web Audio 静音）、双端网页焦点快捷键与点击穿透监听、以及 `(storage_key, user_id)` 维度的待恢复标签与隐私过滤「最近使用」持久化。
  - `apps/desktop/src/sidebar_terminal.rs`（新增）：承载 `portable-pty` 本机交互式终端会话、登录 Shell 解析、经宿主鉴权校验后的本机 Agent `workspace_root`（降级回 `dirs::home_dir()`）默认 `cwd`、256 KiB UTF-8 输出重放环缓、`/desktop/ws/terminal` 双向流与 `resize`、活跃子进程检测（macOS `tcgetpgrp` + `proc_listchildpids`；Windows `CreateToolhelp32Snapshot`）、复用 `win_job::WindowsJobObject` 与 Unix 进程组优雅终止。
  - `apps/desktop/src/host_server.rs` & `apps/desktop/src/quit.rs`：在 `host_server.rs` 中保留薄层 Axum HTTP/WS 路由适配（使 Rust WS 升级句柄继续归属已登记的 `host_server.rs`），并在统一生命周期单点——`clear_auth_session_for_origin`、`store_authenticated_session`（`principal_changed` 分支）、`handle_put_server`、`handle_post_workspaces_manage`（`action: "remove"`）与 `quit::finish`——接入精确区分「退登/切号/移除团队彻底清场」与「切团队仅停活实例、保留原团队分区」的钩子。
- **共享桌面契约、代码生成与传输盘点（`packages/product-contracts/src/`、`scripts/`）**：
  - `packages/product-contracts/src/desktop-http.ts`：注册新增的 `/desktop/v1/sidebar/*` HTTP 路由（响应全部严格符合 `render-desktop-local.ts` 校验器支持集：使用数组与整数，不使用 `z.record` 或浮点 `z.number()`；快照字节复用 `rawRoute` + 固定路径与 `desktopQueries`）及 `/desktop/ws/sidebar-events`、`/desktop/ws/terminal` WebSocket 路由，并在 `desktopQueries` 登记全部 4 条带 query 的端点。
  - `scripts/generate-desktop-http.ts`：登记新增 handler 映射并重生成 `apps/desktop/src/generated_desktop_http.rs`。
  - `scripts/contract-inventory/transport-owners.ts`：在 `owners.websocket` 中登记新增的前端本机 WS 传输模块 `src/IM/frontend/src/desktop/desktop-sidebar-stream.ts` 与 `src/IM/frontend/src/desktop/desktop-terminal-stream.ts`（Rust WS 升级函数留在已登记的 `apps/desktop/src/host_server.rs`）。
- **共享前端右侧工作台、外链路由与偏好设置（`src/IM/frontend/`）**：
  - `src/IM/frontend/package.json`：新增 `@xterm/xterm`、`@xterm/addon-fit`、`@xterm/addon-search`、`@xterm/addon-web-links`（仅在 Desktop 终端面板惰性 `import()`，不增加 Web 首包体积）。
  - `src/IM/frontend/src/features/chat/components/message-pane.tsx`（L1881 顶栏文件按钮，紧邻 L1892 `ListTodo` 本会话任务按钮）：Desktop 端替换为标准右侧边栏开关图标（`PanelRight` / `PanelRightClose`）与 `⌘\` / `Ctrl+\` 提示；Web 端保留既有文件入口。
  - `src/IM/frontend/src/features/chat/components/message-content-policy.ts`（L288–305）及 `message-pane.tsx` / `thread-column.tsx` / `interactive/interactive-card.tsx` / `artifacts/artifact-content-view.tsx`：在 Desktop 下为外部 `http(s)` 链接补齐统一轻量右键菜单（「在侧边栏打开」「在系统浏览器打开」「复制链接地址」），保留站内链接、受保护附件、选中文本及 Web 原生右键菜单行为。
  - `src/IM/frontend/src/features/chat/artifacts/{artifact-types,artifact-context,artifact-panel,artifact-panel.css}`：扩展 `ArtifactSource`（`browser` / `terminal`）、`view: "artifact" | "files" | "launcher"` 与 per-conversation `closedStack`（`⌘⇧T`）；为 `ArtifactPanel` 预留清晰的 `BrowserViewSlot` / `TerminalViewSlot` 视图槽位；新增居中「打开面板」启动页（仅 Desktop）；补齐自适应宽度动态溢出「更多标签」菜单、6px 阈值指针拖拽重排、中键关闭、`Ctrl+Tab`/`Ctrl+Shift+Tab`/`⌘1~9`/`⌘T` 快捷键、全类型统一右键菜单、跨会话空栏自动收起与有标签自动恢复、关闭最后一个标签自动收起。
  - `src/IM/frontend/src/features/chat/artifacts/{sidebar-launcher,sidebar-browser-view,sidebar-terminal-view,overlay-occlusion}.tsx`（新增）：分别承载启动页、原生网页占位与紧凑单行工具栏/「最近使用」/页内搜索条/下载与权限与外协议横幅/惰性恢复与崩溃恢复卡片、本机终端视图与统一浮层遮挡快照协调器（兼容 Radix 及全部 `createPortal(..., document.body)` 浮层）。
  - `src/IM/frontend/src/features/chat/components/conversation-sidebar.tsx`：消费 `conversationAudioMap`，在非当前会话仍有后台保活网页出声时于左侧会话行展示轻量发声标记。
  - `src/IM/frontend/src/desktop/{desktop-api.ts,desktop-link-router.ts,desktop-sidebar-stream.ts,desktop-terminal-stream.ts,use-desktop-unsaved-form.tsx}` 与 `src/IM/frontend/src/features/chat/attachments/html-preview-frame.tsx`：统一经 `openDesktopWebLink(url, options)` 路由所有聊天/话题/卡片/预览/终端外部 `http(s)` 链接。
  - `src/IM/frontend/src/features/settings/account/account-page.tsx`（L470 `<DesktopHistorySettings />` 同级）：新增仅 Desktop 渲染的「侧边栏浏览器偏好」卡片（默认链接打开方式、地址栏默认搜索引擎）；由于修改 `account-page.tsx` 会命中 `scripts/ci_change_scope.py` `JOURNEYS["account"]`，同步在实施 `review.md` 声明 `account/iOS | retained`。

### 既有约束

- **架构边界红线（`AGENTS.md` & `SPEC.md`）**：不触碰 `packages/dsh-integration`、`apps/node` DSH 执行循环或 `apps/im-server`；`apps/desktop` 仅通过本地回环受控路由与前端通信，不引入新后台服务或第二套 Agent Loop。
- **主界面安全、鉴权与零 Tauri IPC 暴露边界（`docs/specs/im/desktop-client.md`）**：
  - 所有 `/desktop/v1/*` 与 `/desktop/ws/*` 路由必须通过既有 `verify_capability_guard`（capability cookie + 严格 `Origin: http://127.0.0.1:<bootstrap_port>` + 显式 `context_epoch` 与 `(storage_key, user_id)` 锁序一致校验）；
  - 侧栏第三方网页与 OAuth 弹窗绝不携带 Crewden IM 凭据、绝不可访问 `bootstrap_port` 或 `solo_im_port`、绝不调用本地节点管理接口；
  - 已知 `tauri 2.12.7`（`tauri-2.12.7/src/manager/webview.rs:165`）会向外部 URL 子 WebView 注入 `window.__TAURI_INTERNALS__`，但 `apps/desktop/src/lib.rs` 不注册任何 `invoke_handler` 命令且不向外部源授予任何 Tauri capability，因此在 M2 须显式以自动化验证证明 `sidebar-web-*` / `sidebar-popup-*` 中可调用 Tauri 命令面为零（防后续迭代误挂命令暴露给第三方网页）。
- **禁用私有 Apple SPI**：macOS 15.0+（`tauri.conf.json` `minimumSystemVersion = "15.0"`）仅使用公开 AppKit / WebKit / `WKContentWorld` / `CSS.highlights` API，不依赖 `_findString:` 或 `_setPageMuted:` 等私有选择器。
- **非目标与多端守门**：Web 与 iOS 不呈现 Desktop 专属浏览器、搜索引擎或本机终端入口；「文件 (`F`)」不新增本机工作区目录树浏览器；不做远端节点 SSH；不做多人聊天 `localhost` 跨机转发；保持 `⌘K` / `Ctrl+K` 全局为 Crewden 聊天搜索（不在终端覆写为清屏）。
- **模型上下文影响判断（`docs/development/agent-context-engineering.md`）**：**无影响**。本需求全部为 Desktop 用户侧伴随工作台与本机交互终端，不新增或修改任何模型工具、提示词、Skill、记忆或 KV 缓存前缀；无需 `agent-context-review`。

### 可复用能力

- **`apps/desktop/src/system_actions.rs`（复用模式与辅助函数）**：已具备 `Session::snapshot(state, headers, context_epoch)`、系统 `Downloads` 目录解析、不覆盖重名编号与无 shell 插值的 Finder/Explorer `launch(target, reveal=true)`；侧栏浏览器下载直接复用其目标路径生成与 `reveal` 机制，绝不接受前端传入任意本地路径。
- **`apps/desktop/src/local_im.rs:55-162`（抽取复用 `WindowsJobObject`）**：已有基于 `kernel32` FFI 的 `attach_kill_on_close_job`，抽取至 `apps/desktop/src/win_job.rs` 供 Solo IM 与本机终端共同复用。
- **`apps/desktop/src/host_server.rs` 既有统一生命周期单点与工作区校验（复用）**：
  - `/desktop/v1/work/prepare` + `/desktop/ws/work` 的 20s 一次性票据、`desktopQueries` 与 `revoked` 断连模式复用于 `/desktop/ws/sidebar-events` 与 `/desktop/ws/terminal`；
  - `clear_auth_session_for_origin`、`store_authenticated_session`（`principal_changed`）、`handle_put_server`、`handle_post_workspaces_manage`（`remove`）与 `quit::finish`（10s `DESKTOP_QUIT_GRACE` 预算）直接挂接清理/切换回调；
  - `handle_workspace_open` 中的 `WORKSPACE_AUTHORIZE` + `LocalAdminCommand::ResolveWorkspace`（配合本机节点已保存配置缓存兜底）直接用于服务端/宿主侧二次核实终端 `agent_id` 工作目录。
- **`src/IM/frontend/src/desktop/use-desktop-local-agents.ts`（复用）**：`useDesktopLocalAgentMap()` 用于前端判断当前单聊对象是否为本机节点 Agent 并将 `agent_id` 传给宿主（路径权威归宿主校验）。
- **`src/IM/frontend/src/desktop/use-desktop-unsaved-form.tsx`（改用统一外链入口）**：既有 `useDesktopGlobalLinkNavigation` 已完整实现 `resolveInAppImRoute` → `protectedResourceUrl` → `resolveDesktopExternalFallbackUrl` 优先级链；在其出口统一接入 `openDesktopWebLink`，并补齐 `⌘/Ctrl+点击` 显式外跳系统浏览器。
- **`src/IM/frontend/src/features/chat/artifacts/artifact-context.tsx` & `artifact-panel.tsx`（扩展复用）**：保留现有 12+ 文件预览渲染器、批注回聊、只读 Agent Work 标签、拖拽调宽、全宽展开、窄屏抽屉及与 `desktopTasksOpen` 互斥逻辑（`chat-workspace-page.tsx:1277`）。

### 相关历史

- **`feat-1022`（`docs/changes/archive/feat-1022-sidebar-agent-work-live-stream`，已合入 `origin/develop`）**：已在 `ArtifactPanel` 中引入 `agent_work` 只读标签页、`/desktop/ws/work` 本机直连模式与 `render-desktop-local.ts` 整数校验规范；本需求基于 `origin/develop` 直接设计并完全遵循其契约生成约束。
- **`feat-1010`（`docs/changes/archive/feat-1010-artifact-viewer`）**：奠定了右侧并行 `ArtifactPanel` 宽屏分栏、话题折叠与拖拽调宽基线，本需求保持其全部既有渲染器、响应式断点与 `desktopTasksOpen` 互斥契约。
- **`feat-999` / `refactor-991`（`docs/specs/im/desktop-client.md` 现行基线）**：确立了站内链接应用内导航、附件 `Downloads` 保存与定位、多团队隔离、Windows 自定义安装目录（`DesktopPaths.desktop_home`）与 `quit.rs` 优雅停机规范。

## 架构总览

本改造将 Crewden Desktop 的原生窗口层从单 WebView 升级为「父 `Window` + 主 UI 子 `Webview` + 动态侧栏子 `Webview` 池 + 本机 PTY 管理器」，前端沿既有 `ArtifactPanel` 扩展统一启动页与多类型标签栏，两者通过受 capability cookie、`context_epoch` 与一次性票据保护的本地回环 HTTP/WS 协同。

```mermaid
flowchart LR
  subgraph MainWin["Tauri Parent Window (MAIN_WINDOW_LABEL = 'main')"]
    subgraph MainUI["Primary Child Webview ('main-ui', auto_resize)"]
      Chat["Chat / Thread / Cards / Topbar Toggle + Link Context Menu"]
      Panel["ArtifactPanel (Unified Tab Strip + Launcher + Files + Work + Slots)"]
      BView["SidebarBrowserView (Toolbar / Find / Recent / Snapshot / Fallback)"]
      TView["SidebarTerminalView (Lazy xterm.js Pool + Find + Link Handler)"]
      Occ["OverlayOcclusionCoordinator (MutationObserver + Geometry + Drag Shield)"]
      ConvList["ConversationSidebar (Cross-Conv Audio Badge)"]
    end

    subgraph ChildWebviews["Dynamic Native Child Webviews (LRU Cap = 6, Isolated Storage)"]
      CW1["sidebar-web-<tab_1> (WKWebView / WebView2)"]
      CW2["sidebar-web-<tab_2> (Hidden / Playing Audio)"]
    end
  end

  Popup["Controlled OAuth Popup Window ('sidebar-popup-<id>', Same Isolated Store)"]

  subgraph Host["apps/desktop Rust Host (127.0.0.1:<bootstrap_port>)"]
    Router["Axum Router (host_server.rs + generated_desktop_http.rs) + Capability & Epoch Guard"]
    BMgr["SidebarBrowserManager (macOS Forwarding Delegates / Win WebView2 COM)"]
    TMgr["SidebarTerminalManager (portable-pty + Child-Proc Check + win_job)"]
    Store["Private JSON Store (<desktop_home>/sidebar-{preferences,partitions,state})"]
    Hooks["Auth/Team Lifecycle Hooks (clear_auth/store_session/put_server/remove/quit)"]
  end

  OS["OS Shell / Downloads / Finder & Explorer / System Browser"]

  Chat -->|"openDesktopWebLink()"| Panel
  TView -->|"⌘/Ctrl+Click URL"| Panel
  Panel --> BView
  Panel --> TView
  BView <-->|"HTTP /desktop/v1/sidebar/* & WS /desktop/ws/sidebar-events"| Router
  Occ -->|"capture_and_hide / show + bounds"| Router
  TView <-->|"HTTP /desktop/v1/sidebar/terminal/* & WS /desktop/ws/terminal"| Router
  Router --> BMgr
  Router --> TMgr
  BMgr <-->|"set_bounds / navigate / find / mute / download / snapshot"| ChildWebviews
  BMgr -->|"NewWindowResponse::Create"| Popup
  BMgr --> Store
  BMgr -->|"Downloads + reveal(download_id) / external"| OS
  TMgr <-->|"POSIX PTY / ConPTY"| OS
  Hooks -->|"Logout/SwitchAcct/Remove: Wipe & Rotate | SwitchTeam: Stop Live Only"| BMgr
  Hooks -->|"Kill PTY Group / Job Object"| TMgr
  BView -.->|"audio_state_changed"| ConvList
```

- **改造前（Before）**：Desktop 只有单一 `WebviewWindow` 承载 React 前端；聊天顶栏右上角为纯文件图标（「本会话文件与产物」）；点击任意外部网页链接一律跳往系统浏览器且右键走原生 WebView 菜单；右侧工作台仅支持文件/代码块与只读 Agent Work，无启动页、无内嵌网页、无本机终端，多标签交互缺少拖拽排序、自适应溢出收纳、中键关闭与撤销关闭。
- **改造后（After）**：父 `Window` 将主 UI（`main-ui`）与按需挂载的第三方网页子 WebView（`sidebar-web-*`）在原生层隔离解耦；右侧工作台成为统一多能力伴随工作区，通过 `OverlayOcclusionCoordinator`（全量覆盖 Radix 与非 Radix `createPortal` 浮层 + 拖拽盾）彻底消除原生子视图穿模与拖拽掉焦点；本机终端由 Rust `portable-pty` 直接承载并通过 WS 驱动惰性加载的 `xterm.js`。

## 关键决策

### 1. 主窗口重构为父 `Window` + `main-ui` 子 `Webview` + 侧栏子 `Webview` 池，不使用 `<iframe>` 或内嵌 Chromium
**采用 Tauri 2 `Window::add_child` 原生多子 WebView 架构（macOS `WKWebView` + Windows `WebView2`），拒绝 `<iframe>` 与捆绑 Electron/CEF。**
- **理由**：主流站点设置 `X-Frame-Options: DENY` / `frame-ancestors 'none'`，`<iframe>` 无法正常加载且无法隔离登录/下载/缩放/搜索；Tauri 2.12.7 已内置 `Window::add_child` 与双端隔离存储，不膨胀安装包；`tray.rs` 仅 10 处 `get_webview_window` 调用点，窗口级操作迁至 `get_window(MAIN_WINDOW_LABEL)`、前端执行操作迁至 `get_webview(MAIN_WEBVIEW_LABEL)`，边界集中可控。
- **拒绝备选**：① `<iframe>`（被安全头拦截）；② 内嵌 CEF/Electron（显著膨胀体积、破坏单 Rust 宿主与签名公证链路）。
- **风险**：Tauri `unstable` 多子视图 API 随大版本可能调整；将全部 `add_child` / `set_bounds` / 平台句柄操作封装在 `sidebar_browser.rs` 单一模块控制升级面。

### 2. macOS 严守公开 API（零私有 Apple SPI）与双端原生能力完整闭合
**macOS 与 Windows 通过统一 `PlatformBrowserAdapter` trait 对接同一状态机；绕开 `wry 0.57.4` 的 5 处封装缺口，在公开底层原生委托与 COM 接口上一次闭合导航失败/状态码、下载进度取消重试、全五类敏感权限拒绝、双世界媒体静音与 OAuth 弹窗，并将 Windows 依赖升级对齐至 `windows = "0.62"`。**
- **具体平台闭环**：
  1. **导航失败页、HTTP 4xx/5xx 过滤与崩溃自愈**：
     - macOS：在 `with_webview` 取得 `wry` 既有 `navigationDelegate` 并强持有，安装**转发型 `SidebarNavigationDelegateProxy`**（向原 `wry` 委托完整转发 `decidePolicyForNavigationAction:`、`didCommitNavigation:`、`didFinishNavigation:` 等保持 `wry` 链路完整），同时补齐 `wry` 缺失的 `didFailProvisionalNavigation:withError:` / `didFailNavigation:withError:`（忽略 `-999` 取消码，其余回报 `navigation_failed` 以展示结构化错误页并排除出 `recent_urls`）及 `decidePolicyForNavigationResponse:decisionHandler:`（读取 `NSHTTPURLResponse.statusCode` 供 4xx/5xx 过滤，且对 `!canShowMIMEType` 或 `Content-Disposition: attachment` 返回 `WKNavigationResponsePolicyDownload`）。渲染进程崩溃在双端统一复用 `tauri::Builder::on_web_content_process_terminate`（匹配 `sidebar-web-*` 发 `crashed`）。
     - Windows：通过 `ICoreWebView2::add_NavigationCompleted`（读取 `IsSuccess`、`WebErrorStatus`、`HttpStatusCode`）与 `add_ProcessFailed` 闭合。
  2. **复用登录态下载（进度、取消、失败重试、凭 `download_id` 定位）**：
     - 侧栏子 WebView **不绑定** Tauri `WebviewBuilder::on_download`（避免与底层接管双绑且绕开 `wry` 无进度/无取消句柄/macOS `path: None` 缺陷）。
     - macOS：由转发型 `SidebarNavigationDelegateProxy` 的 `didBecomeDownload:` 挂接自管 `SidebarDownloadDelegate`（`WKDownloadDelegate`），按 `download_id` 持有 `WKDownload` 句柄，经 `system_actions.rs` 同源重名编号落盘至 `dirs::download_dir()`，通过 KVO 观察 `download.progress` 节流（~150ms）推送 `download_updated`，支持 `WKDownload.cancel:` 取消并清理半成品，支持凭宿主记录的 `source_url` 在来源标签执行 `WKWebView.startDownloadUsingRequest:completionHandler:` 实现**失败重试**。
     - Windows：直接挂接 `ICoreWebView2_4::add_DownloadStarting`（设 `Handled = TRUE` 隐藏默认下载条并写唯一目标路径至 `dirs::download_dir()`），按 `download_id` 持有 `ICoreWebView2DownloadOperation`，订阅 `BytesReceivedChanged` / `StateChanged`，取消调用 `Cancel()`，失败重试经宿主记录的 `source_url` 在原认证会话重新发起下载（若原标签已关闭则返回可理解的不可重试提示引导在浏览器打开）。
  3. **全五类敏感权限统一默认拒绝（摄像头、麦克风、定位、录屏、通知）**：
     - Windows：`ICoreWebView2::add_PermissionRequested` 对 `Camera`、`Microphone`、`Geolocation`、`Notifications`、`OtherSensors` / `WindowManagement` 一律 `DENY` + `SetSavesInProfile(FALSE)` 并推送 `permission_denied`；交互式 `ClipboardRead` 保持可用。
     - macOS：`WKUIDelegate` 转发代理拦截 `requestMediaCapturePermissionForOrigin:`（覆盖摄像头/麦克风/屏幕共享）直接 `WKPermissionDecisionDeny` 并上报 `permission_denied`；因 `wry 0.57.4` 在 macOS 不支持 Geolocation/Notifications/DisplayCapture 回调，辅以 `pageWorld` 文档起始拒绝垫片覆盖 `navigator.geolocation.{getCurrentPosition,watchPosition}`、`Notification.requestPermission`、`navigator.mediaDevices.getDisplayMedia` 与 `navigator.permissions.query`（立即返回拒绝并触发下方隔离桥通知），杜绝不可控 macOS 系统定位/通知弹窗且保证顶部引导条必出。
  4. **macOS 双世界（隔离 `WKContentWorld` vs 受限 `pageWorld`）边界、`WKScriptMessageHandler` 与音视频静音**：
     - **隔离 `WKContentWorld`（`"crewden-sidebar-bridge"`）**：**唯一**绑定 `WKUserContentController::addScriptMessageHandler:contentWorld:name:("sidebarBridge")` 的世界（`pageWorld` 严禁注册任何消息处理器，第三方页面无法伪造宿主调用）。承担：① `⌘F` 页内搜索（标准 **CSS Custom Highlight API `CSS.highlights`**，零 DOM 改写，精确 `active / total` 计数与滚动定位，支持主文档与同源子帧）；② Favicon 读取；③ 全帧 DOM `<audio>` / `<video>` 播放态观测与静音控制（记录元素原静音态并在取消静音时还原）；④ 监听由 `pageWorld` 垫片经单页随机 nonce 标记的 `CustomEvent` 转发的受控闭集信号（仅接受 4 个固定权限枚举与 Web Audio 活跃布尔值，拒绝任意载荷）。
     - **受限 `pageWorld` 文档起始脚本（`forMainFrameOnly: false`，零特权接口）**：除上述敏感权限拒绝垫片外，轻量包装 `AudioContext` / `webkitAudioContext` 构造与输出连接（在最终 `destination` 前插入受控 master `GainNode`），向隔离世界报告活跃状态并响应隔离世界发出的标签静音/恢复指令（导航提交后由宿主重申当前标签静音态，跨页内导航持续保持）。
     - Windows：原生 `ICoreWebView2_28::Find()`（`ICoreWebView2Find`）与 `ICoreWebView2_8::add_IsDocumentPlayingAudioChanged` / `SetIsMuted` 原生闭合。
  5. **`target="_blank"` vs OAuth 独立登录小窗分流 & `windows = "0.62"`**：
     - `on_new_window(url, features)` 判定规则：满足任一条件——① 携带显式弹窗尺寸/弹窗特性（`features.size().is_some()`）；② 初始为 `about:blank` 且由脚本 `opener` 打开（经典 OAuth 跳转前开窗模式）；③ 命中常见 OAuth/SSO 授权路径或域名（`/oauth`、`/authorize`、`/login/oauth`、`accounts.google.com`、`github.com/login/oauth`、`login.microsoftonline.com`、`appleid.apple.com`、`open.feishu.cn/open-apis/authen`、`passport.feishu.cn`）——走 **OAuth 独立隔离小窗**（`NewWindowResponse::Create` 挂载 `sidebar-popup-<id>`，520×680 居中，macOS 使用 `WebviewBuilder::with_webview_configuration(features.opener().target_configuration)`、Windows 使用 `WebviewBuilder::with_environment(features.opener().environment)` 共享侧栏持久化存储与 `window.opener`，同时继承完整的受阻端口/`file:`/`javascript:` 导航守卫与权限拒绝，无任何 Tauri IPC 命令）。其余常规 `http(s)` `target="_blank"` 返回 `NewWindowResponse::Deny` 并推送 `new_tab_requested` 在当前会话右侧新开标签。
     - `apps/desktop/Cargo.toml` 升级对齐 `windows = "0.62"`，直接编译复用 `webview2-com 0.39.1`。
- **拒绝备选**：① 调用 macOS 私有 `_findString:` / `_setPageMuted:` SPI；② 依赖 `wry::on_download`（缺进度/取消/路径）；③ 向 `pageWorld` 暴露 `WKScriptMessageHandler`（带来安全注入面）。
- **风险**：macOS CSS Custom Highlight API 对跨源 `<iframe>` 内部文本不可穿透（Windows `ICoreWebView2Find` 支持跨帧）；极少数不经 `AudioContext` 常规管线的非标音频插件可能无法拦截，但主流视频/音频/Web Audio 站点均稳定覆盖，客观平台差异诚实记入文档与验收。

### 3. 通用浮层遮挡快照协调器（兼容 Radix 与全部 20+ 非 Radix `createPortal` 浮层 + 拖拽防丢手）
**`OverlayOcclusionCoordinator` 通过 `document.body` `MutationObserver` + 视口几何相交检测统一覆盖 Radix 浮层与全部自定义 `createPortal(..., document.body)` 浮层，叠加分割线拖拽与抽屉切换引用计数；遮挡发生前 120ms 预算内抓拍原生快照并原位绘制 `<img>` 后隐藏子 WebView，解除后先 `set_bounds` 再显现。**
- **理由**：实查 `src/IM/frontend/src/` 存在 20 余处直接调用 `createPortal(..., document.body)` 的非 Radix 弹窗/名片/右键菜单（`IdentityCardPopover`、`AttachmentChip` 菜单、`DesktopWorkspaceSwitchDialog`、`LanPanel`、`NewGroupModal`、`Cmd+K` 搜索框等）；仅挂接 Radix 回调必然漏遮挡导致原生穿模。统一以 `MutationObserver` 监测 `document.body` 顶层浮层节点（匹配 `[data-radix-portal]`、`[data-radix-popper-content-wrapper]`、`[role="dialog"]`、`[aria-modal="true"]`、`[role="menu"]`、`[role="listbox"]` 及高 `z-index` fixed/absolute 浮层容器）并核对 `getBoundingClientRect()` 是否与 `.sidebar-browser-viewport` 相交，既避免无关局部 Toast 误触发隐藏，又零遗漏覆盖全部弹窗与菜单；拖拽调宽期间冻结为快照并铺设透明拖拽盾，彻底杜绝鼠标滑入原生子 WebView 丢手问题。
- **拒绝备选**：① 手动在 20+ 组件逐一埋点（极易遗漏后续新增弹窗）；② 遮挡时不抓快照直接 `hide()`（产生白/黑闪屏）。
- **风险**：高频 DOM 变更若不节流会增加主线程开销；只监听 `document.body` 直接子节点 `childList` 与浮层容器属性变化并用单帧 `requestAnimationFrame` 合批计算。

### 4. 存储分区、切团队 vs 退登/切号/移除团队语义、与统一宿主生命周期单点
**以 `(storage_key, user_id)` 映射独立可轮换 `partition_uuid`；将清理逻辑唯一锚定在 `host_server.rs` 四个既有生命周期单点，明确区分「切团队（仅停活实例、保留原团队持久化分区）」与「退登/换号/移除团队（销毁活实例、清浏览数据、轮换失效 `partition_uuid` 并清理状态）」。**
- **四大生命周期单点行为表**：
  - `clear_auth_session_for_origin(storage_key)`（覆盖主动登出与 refresh 401/凭据吊销）：立即关闭活跃团队下全部活 WebView、OAuth 弹窗与 PTY；删除该 `(storage_key, old.user_id)` 的 `sidebar-state/<hash>.json`；调用 `clear_all_browsing_data`、移除并轮换 `partition_uuid`、排队异步及启动清扫旧 `WKWebsiteDataStore` / Windows profile 目录。
  - `store_authenticated_session`（`principal_changed == true` 分支，统一覆盖 `login`/`register`/`setup`/`pair_redeem` 与刷新换主体）：对 `previous.user_id` 执行与上同等的彻底清场与分区轮换。
  - `handle_post_workspaces_manage`（`action: "remove"`）：若为当前活跃团队先关闭全部活实例，并彻底清理 `target_key` 下所有账号的持久化状态与存储分区。
  - `handle_put_server`（团队/服务切换）：关闭并释放切出团队的活 WebView、OAuth 弹窗与 PTY 进程（向旧 WS 发 `revoked`），但**完整保留**切出团队的 `partition_uuid`、`sidebar-state/<hash>.json`（待恢复标签与最近使用），确保切回团队后第三方登录态与惰性恢复列表原样保留、团队间隔离不串台。
- **拒绝备选**：① 切团队时一并清空原团队分区（会导致频繁切团队的用户反复重登外部站点）；② 在前端事件里零散调清理接口（覆盖不到 refresh 失效与移除已保存团队）。
- **风险**：Windows 删除旧 WebView2 profile 目录受进程文件锁延迟释放影响；通过轮换 `partition_uuid` 让新登录立即隔离至新目录，并在 Desktop 启动初始化阶段按 `sidebar-partitions.json` 白名单清扫未引用的孤立目录与 macOS data store。

### 5. 有界保活（上限 6）与重启惰性恢复，本机终端复用 `win_job` 与宿主权威 `cwd` 校验
**侧栏活 WebView 全局上限 6（LRU 淘汰非活跃标签，优先淘汰未发声标签，休眠保留标题/URL/图标、切回重加载；休眠发声标签时同步推送 `audio_state_changed(false)`）；冷重启一律以 `lazy_restore` 占位呈现、点「恢复页面」或刷新才拉起。本机终端由 Rust `portable-pty` 承载，复用 `win_job::WindowsJobObject`，`cwd` 经宿主侧二次核实并在节点停机或目录缺失时优雅回退 `dirs::home_dir()`。**
- **终端 `cwd` 宿主核实规则**：当 `POST /desktop/v1/sidebar/terminal/create` 携带可选 `agent_id` 时，宿主先按 `Session::snapshot(state, headers, context_epoch)` 核验身份，随后优先复用 `handle_workspace_open` 相同的 `WORKSPACE_AUTHORIZE` + `LocalAdminCommand::ResolveWorkspace`（本机节点处于 `managed_stopped` 或离线时读取当前 `(storage_key, user_id)` 已保存的本机节点 Agent 归属记录），校验 `workspace_root` 属于当前授权用户且 `std::fs::metadata(&path).is_ok_and(|m| m.is_dir())`；若任一条件不满足（真人聊天、群聊、远端 Agent、节点未绑定或目录已被删），**优雅回退至 `dirs::home_dir()`**，绝不报错 500 阻断用户打开终端。
- **拒绝备选**：① 信任前端直接传入任意本地 `cwd` 路径（路径越权风险）；② 节点停机时终端打开报错（破坏用户日常体验）。
- **风险**：并行停机需保证不拖慢应用退出；在 `quit::finish` 中与节点停机并行执行 PTY 进程组终止（1.5s 优雅宽限 + 强杀，Windows 叠加 `WindowsJobObject` 句柄关闭即杀进程树），远小于 10s `DESKTOP_QUIT_GRACE`。

### 6. 单一外链分流、聊天外链右键菜单、与双焦点快捷键路由（解决 macOS `Menu::default` `Cmd+W` 冲突）
**所有聊天、话题、交互卡片、HTML/Markdown 预览与终端点击外链统一经 `openDesktopWebLink(url, { forceExternal?, fromTerminal? })` 分流；Desktop 聊天外部 `http(s)` 链接补齐统一轻量右键菜单；macOS 替换 `Menu::default` 默认 `Cmd+W` 关窗菜单项，建立 `main-ui` 右侧栏 DOM 焦点与原生子 WebView 焦点的双焦点快捷键路由表。**
- **聊天外链右键菜单落点**：在 `src/IM/frontend/src/features/chat/components/message-content-policy.ts`（L288–305）区分 Desktop 下指向外部 `http(s)` 的 `<a href>`（排除 `imOrigin` 站内路由、受保护附件链接及跨链接非空文本选区），在 `message-pane.tsx` / `thread-column.tsx` / `interactive-card.tsx` / `artifact-content-view.tsx` 弹出轻量右键菜单，提供「在侧边栏打开」「在系统浏览器打开」「复制链接地址」；站内链接、受保护附件与 Web 端保持原有右键行为不变。
- **macOS `Menu::default` `Cmd+W` 与双焦点快捷键路由表**：在 `apps/desktop/src/lib.rs` 替换 macOS `Menu::default` 中默认 `CloseWindow`（`Cmd+W`）为受控 `window-close` 菜单项；触发时查询活动焦点是否位于右侧工作台（含子 WebView 或 `main-ui` 右侧栏 DOM）：是则仅关闭当前右侧标签，否则执行原隐藏/关闭主窗口。完整双焦点快捷键矩阵如下：

| 快捷键 | 焦点在活动侧栏子 WebView（macOS `NSEvent` / Win `AcceleratorKeyPressed` 拦截） | 焦点在 `main-ui` 右侧栏 DOM（标签栏/地址栏/空白浏览器/终端/文件/Work） | 焦点在 `main-ui` 左侧聊天区 |
|---|---|---|---|
| `⌘W` / `Ctrl+W` | 仅关闭当前网页标签（不关主窗） | 仅关闭当前右侧标签（macOS 经受控 `window-close` 菜单转发，不关主窗） | 原有主窗关闭/隐藏行为 |
| `⌘R` / `Ctrl+R`（Win 含 `F5`） | 仅刷新当前网页标签（不刷主窗） | 网页标签获焦时刷新该网页；非网页无害拦截不刷新整个主窗 | 原有行为 |
| `⌘L` / `Ctrl+L` | 展开并全选当前网页地址栏 | 网页标签下展开并全选地址栏 | 原有行为 |
| `⌘F` / `Ctrl+F` | 展开/聚焦网页页内搜索条 | 网页/终端/代码标签展开各自搜索条 | 原有行为 |
| `⌘T` / `Ctrl+T` | 在当前会话打开「打开面板」启动页 | 在当前会话打开「打开面板」启动页 | 在当前会话打开右侧栏启动页 |
| `⌘\` / `Ctrl+\` | 切换展开/收起右侧工作台 | 切换展开/收起右侧工作台 | 切换展开/收起右侧工作台 |
| `⌘K` / `Ctrl+K` | 转发触发 Crewden 全局聊天搜索 | **始终触发 Crewden 全局聊天搜索**（终端 `customKeyEventHandler` 返回 `false` 透传，不覆写为清屏） | Crewden 全局聊天搜索 |
| `⌘[` / `⌘]`（Win `Alt+←` / `Alt+→`） | 仅当前网页后退/前进（起点无操作，不触发主应用导航） | 网页标签下后退/前进 | 原有行为 |
| `⌘+` / `⌘-` / `⌘0`（Win `Ctrl+`/`-`/`0`） | 仅缩放/重置当前网页（50%–200%，整数步进 10%） | 网页标签下缩放/重置该网页（不缩放主 UI） | 原有行为 |
| `Ctrl+Tab` / `Ctrl+Shift+Tab` | 正/反向切换右侧工作台标签 | 正/反向切换右侧工作台标签 | 右侧栏展开时切标签 |
| `⌘1`–`⌘9` / `Ctrl+1`–`9` | 切换右侧工作台第 `1..9` 个标签 | 切换右侧工作台第 `1..9` 个标签 | 原有行为 |
| `⌘⇧T` / `Ctrl+Shift+T` | 撤销关闭本会话最近关闭的非终端标签 | 撤销关闭本会话最近关闭的非终端标签 | 撤销关闭本会话最近关闭的非终端标签 |
| `⌘C`/`V`/`X`/`A`/`Z` & 常规输入/IME | **不拦截**，走原生 Responder 链/WebView2 与系统输入法 | 原生输入法与剪贴板（地址栏 `isComposing` 期间忽略回车提交） | 原有行为 |

## 接口与数据流

### 1. Desktop 本地回环契约增量（`packages/product-contracts/src/desktop-http.ts`）

所有新增端点严格兼容 `scripts/render-desktop-local.ts` 校验器支持集（响应禁止 `z.record(...)` 与浮点 `z.number()`，一律使用确定字段对象数组与 `z.number().int()`）、严格兼容 `scripts/contract-inventory/http-query.ts` 固定路径与 `desktopQueries` 登记规范；所有账号作用域端点均在入参显式携带 `context_epoch: z.number().int()` 并复用 `system_actions.rs::Session::snapshot(state, headers, context_epoch)` 锁序守卫；Rust WS 升级函数留在已登记于 `transport-owners.ts` 的 `apps/desktop/src/host_server.rs` 中并委托给 `sidebar_browser` / `sidebar_terminal` 内部服务。

| 操作名 | 方法与固定路径 | `desktopQueries` / 请求体 | 响应 / 帧语义（兼容 `render-desktop-local.ts`） |
|---|---|---|---|
| `sidebarBootstrap` | `GET /desktop/v1/sidebar/state` | 无 query（读当前有效会话与偏好） | `{ context_epoch: int, preferences: SidebarPreferences, conversations: Array<{ conversation_id: string, tabs: PersistedBrowserTab[] }>, recent_urls: RecentBrowserEntry[], active_audio: AudioStateItem[] }` |
| `sidebarUpdatePrefs` | `PUT /desktop/v1/sidebar/preferences` | `{ link_open_mode?: 'sidebar' \| 'external', search_engine?: 'google' \| 'bing' \| 'duckduckgo' \| 'baidu' }` | `{ ok: true, preferences: SidebarPreferences }` |
| `sidebarEventsPrepare` | `POST /desktop/v1/sidebar/events/prepare` | `{ context_epoch: int }` | `{ ticket: string }`（20s 一次性票据） |
| `sidebarEventsSocket` | `GET /desktop/ws/sidebar-events` | `desktopQueries`: `required: ['ticket']` | 双向 JSON：前端推送高频 `bounds`（整数逻辑像素）；宿主推送 `nav_state`、`navigation_failed`、`favicon`、`audio_state_changed`、`new_tab_requested`、`external_scheme_requested`、`permission_denied`、`download_updated`、`find_result`、`shortcut`、`pointer_down`、`crashed`、`navigation_blocked`、`revoked` |
| `sidebarBrowserOpen` | `POST /desktop/v1/sidebar/browser/open` | `{ context_epoch: int, tab_id, conversation_id, url, bounds: { x: int, y: int, width: int, height: int } }` | 创建/激活子 WebView（超 6 触发 LRU 休眠），校验协议与受阻回环端口；返回 `{ ok: true, evicted_tab_ids: string[] }` 或 `400/403`（`invalid_scheme` / `blocked_internal_port`） |
| `sidebarBrowserAction` | `POST /desktop/v1/sidebar/browser/action` | `{ context_epoch: int, tab_id, action: 'navigate' \| 'back' \| 'forward' \| 'reload' \| 'stop' \| 'show' \| 'hide' \| 'close' \| 'set_muted' \| 'set_zoom' \| 'find_start' \| 'find_next' \| 'find_prev' \| 'find_stop', url?, muted?, zoom_percent?: int, query? }` | 执行原生操作；`zoom_percent` 为整数 `50..200`（默认 `100`）；返回 `{ ok: true, zoom_percent?: int, muted?: boolean }` |
| `sidebarBrowserSnapshot` | `POST /desktop/v1/sidebar/browser/snapshot` | `{ context_epoch: int, tab_id, hide_after: boolean }` | 120ms 预算内抓图入宿主内存并可选隐藏；返回 `{ ok: true, snapshot_seq: int, timed_out: boolean }` |
| `sidebarBrowserSnapshotBytes` | `rawRoute('GET', '/desktop/v1/sidebar/browser/snapshot', 'none')` | `desktopQueries`: `required: ['tab_id', 'v']` | 返回宿主内存 PNG（`image/png`、`Cache-Control: no-store`），带 capability 守卫，tab 关闭即释放 |
| `sidebarBrowserDownloadAction` | `POST /desktop/v1/sidebar/browser/download/action` | `{ context_epoch: int, download_id, action: 'reveal' \| 'cancel' \| 'retry' }` | 仅认本会话宿主签发 `download_id`（不接受路径）；`reveal` 安全定位、`cancel` 取消并清半成品、`retry` 经原认证会话重发起下载 |
| `sidebarRecentDelete` | `POST /desktop/v1/sidebar/recent/delete` | `{ context_epoch: int, url }` | 从当前 `(storage_key, user_id)` 移除单条「最近使用」记录，返回 `{ ok: true }` |
| `sidebarConversationClose` | `POST /desktop/v1/sidebar/conversation/close` | `{ context_epoch: int, conversation_id, reason: 'revoked' \| 'closed' }` | 销毁该会话全部活 WebView/弹窗/PTY 并移除待恢复网页记录，返回 `{ ok: true }` |
| `sidebarTerminalCreate` | `POST /desktop/v1/sidebar/terminal/create` | `{ context_epoch: int, tab_id, conversation_id, agent_id?: string, cols: int, rows: int }` | 宿主校验 `agent_id` 确定 `cwd`（否则回退 `home_dir()`），拉起 `portable-pty` 返回 `{ session_id, ticket, cwd, cwd_label, shell_name }` |
| `sidebarTerminalSocket` | `GET /desktop/ws/terminal` | `desktopQueries`: `required: ['ticket', 'session_id']` | 双向 JSON：`input` / `resize` 与 `output`（连上即回放 256 KiB 环缓）/ `exit` / `error` / `revoked` |
| `sidebarTerminalStatus` | `GET /desktop/v1/sidebar/terminal/status` | `desktopQueries`: `required: ['session_id', 'context_epoch']` | `{ running: boolean, exit_code: int \| null, has_active_child: boolean, active_process_name: string \| null }` |
| `sidebarTerminalClose` | `POST /desktop/v1/sidebar/terminal/close` | `{ context_epoch: int, session_id }` | 优雅终止进程组 / 关闭 `WindowsJobObject`（1.5s 后强杀）并释放会话，返回 `{ ok: true }` |

### 2. 持久化与安全过滤模型

- **偏好文件**：`<desktop_home>/sidebar-preferences.json`（`0600` 私有 JSON），跨重启保留 `link_open_mode`（默认 `"sidebar"`）与 `search_engine`（默认 `"google"`）。
- **分区映射文件**：`<desktop_home>/sidebar-partitions.json`（`0600`），记录 `accountScopeHash = sha256(storage_key + "\0" + user_id)` 到 `partition_uuid` 的映射。退登/切号/移除团队时删除映射、清浏览数据并轮换 UUID；切团队保留原映射。
- **会话与最近使用文件**：`<desktop_home>/sidebar-state/<accountScopeHash>.json`（`0600`）：
  - `conversations`: 仅在网页成功加载（非失败页、HTTP 状态 `< 400`、非受阻页）有效 `http(s)` URL 后落盘（不含空网页、已显式关闭标签与终端标签）；冷重启后前端一律以 `runtimeState: "lazy_restore"` 载入。
  - `recent_urls`: 上限 30 条，按 `last_visited_at` 倒序；**写入前隐私过滤器**在 Rust 侧执行：丢弃加载失败、HTTP 4xx–5xx 或受阻页，拒绝含 `user:pass@` 或命中敏感凭据查询参数名（`token`、`access_token`、`id_token`、`refresh_token`、`code`、`auth`、`key`、`api_key`、`apikey`、`secret`、`password`、`passwd`、`pwd`、`session`、`session_id`、`sid`、`jwt`、`sig`、`signature`、`credential`、`x-amz-signature`、`x-amz-credential`，大小写不敏感）的 URL。
- **本机端口精确守卫**：`SidebarBrowserManager` 在每次 `open` / `navigate` / `on_navigation`（含重定向与 OAuth 弹窗）比对目标 host 是否属于回环地址（`localhost`、`*.localhost`、`127.0.0.0/8`、`[::1]`、`0.0.0.0`），若端口等于 `state.bootstrap_port` 或 `state.host_config.solo_im_port`（及活跃受管 Solo IM 端口），立即阻断并推送 `navigation_blocked { reason: "internal_host_port" }`；其余普通本机开发端口正常放行，永不做跨机转发。

### 3. 核心交互时序

#### 时序 A：聊天/终端点击链接 → 侧栏网页打开、通用浮层快照防穿模与登录弹窗

```mermaid
sequenceDiagram
  autonumber
  participant User as 用户
  participant UI as main-ui (React ArtifactPanel)
  participant Occ as OverlayOcclusionCoordinator
  participant Host as Rust SidebarBrowserManager
  participant Web as Child Webview (WKWebView / WebView2)

  User->>UI: 普通点击聊天/卡片/预览外链（或终端 ⌘/Ctrl+点击）
  UI->>UI: openDesktopWebLink(): 站内/受保护/修饰键/偏好判定 → 去重匹配已有 tab 或新建 browser tab
  UI->>Host: POST /desktop/v1/sidebar/browser/open { context_epoch, tab_id, conv_id, url, bounds }
  Host->>Host: 校验 capability/epoch/scheme/非受阻端口；超 6 则 LRU 休眠最旧非活跃子视图
  Host->>Web: Window::add_child(isolated store, bounds, url)
  Web-->>Host: nav_state / navigation_failed / favicon / audio_state_changed / download_updated
  Host-->>UI: WS /desktop/ws/sidebar-events 实时推送

  Note over User,Web: 任意 Radix / createPortal 浮层覆盖右侧栏或开始拖拽分割线
  User->>UI: 触发弹窗/菜单/⌘K 或开始拖拽分割线
  UI->>Occ: MutationObserver 几何相交或 drag refcount (0 -> >0)
  Occ->>Host: POST /desktop/v1/sidebar/browser/snapshot { context_epoch, tab_id, hide_after: true }
  Host->>Web: takeSnapshot / CapturePreview (120ms 预算) → hide()
  Host-->>Occ: { snapshot_seq }
  Occ->>UI: 原位绘制 /desktop/v1/sidebar/browser/snapshot?tab_id=...&v=... 快照 <img>
  User->>UI: 关闭浮层或 pointerup 结束拖拽
  Occ->>Host: WS bounds(newRect) + POST action('show')
  Host->>Web: set_bounds(newRect) → show()
```

#### 时序 B：本机终端生命周期、活跃子进程防误关与退登/退出清理

```mermaid
sequenceDiagram
  autonumber
  participant User as 用户
  participant TView as SidebarTerminalView (xterm.js)
  participant Host as Rust SidebarTerminalManager
  participant PTY as Local Shell (POSIX PTY / ConPTY + win_job)

  User->>TView: 在启动页按 T（或点「终端」）
  TView->>Host: POST /desktop/v1/sidebar/terminal/create { context_epoch, tab_id, conv_id, agent_id? }
  Host->>Host: 校验 epoch 与 agent_id 归属/目录存在（异常或非本机单聊均优雅回退 home_dir）
  Host->>PTY: portable-pty spawn login shell (+ win_job::WindowsJobObject)
  Host-->>TView: { session_id, ticket, cwd_label }
  TView->>Host: WS /desktop/ws/terminal?ticket=...&session_id=...
  PTY-->>TView: 实时字节流（运行内保活 + 256 KiB 重放环缓）

  User->>TView: 尝试关闭终端标签
  TView->>Host: GET /desktop/v1/sidebar/terminal/status?session_id=...&context_epoch=...
  alt has_active_child == true
    Host-->>TView: { running: true, has_active_child: true, active_process_name: "pnpm" }
    TView->>User: 展示轻量应用内确认框（取消保留 / 确认终止）
  else 空闲或已退出
    TView->>Host: POST /desktop/v1/sidebar/terminal/close { context_epoch, session_id }
  end
  Host->>PTY: SIGHUP/SIGTERM 或关闭 ConPTY/Job Object（1.5s 后强杀，零孤儿进程）
```

## 前端原型

- **要通过原型判断的设计决定**：
  1. Desktop 聊天顶栏以标准右侧边栏开关图标（毗邻现有 `ListTodo` 本会话任务按钮）替代「本会话文件与产物」文件图标后，在现有 Crewden 亮紫浅色体系下是否一眼可辨且不冲突；
  2. 空会话（0 标签）展开居中「打开面板」启动页（`B`/`T`/`F`/`W` 单键快捷键）与点进「浏览器」后展开单行地址栏 + 干净「最近使用」卡片的二级渐进节奏是否清晰流畅；
  3. 在 `360px` 窄侧边栏与 `460px` 标准宽度下，同时承载 6+ 混合标签（Favicon、防闪烁加载态、喇叭静音、拖拽顺序、溢出「更多标签」菜单）、单行紧凑地址栏、`⌘F` 页内搜索条、单行终端头（运行态/退出态不折行不溢出）+ 终端 `⌘F` 上下跳转搜索条、惰性恢复/崩溃自愈卡以及跨会话自动收起/左侧会话行发声指示是否无拥挤、无折行错位、无信息缺失。
- **原型入口**：[prototype.html](prototype.html)（直接复用 `src/IM/frontend/src/styles/global.css` 的 Crewden CSS 变量与配色；所有演示模拟触发器收口在外层深色演示条，产品区内零演示控件与零内部规格文案；已交由 Gate 2 `change-design-reviewer` 独立审阅）。
- **用户目标与体验方案**：
  - 共享核心目标：在左侧主聊天保持草稿与阅读位不动的前提下，于右侧伴随工作区流畅完成多标签浏览、对照查阅与本机终端操作。
  - Desktop 专属增量：顶栏右侧边栏开关（`⌘\` / `Ctrl+\`）、居中「打开面板」启动页、浏览器标签（单行紧凑地址栏、`⌘F`、「最近使用」、发声静音、惰性/崩溃恢复）与本机终端标签（单行状态头、`⌘F`、链接直达浏览器、退出留存与活跃进程防误关）。
  - Web/移动端边界：保持既有外链新标签页打开及文件/Agent Work 入口，共享多标签栏基础交互，不呈现 Desktop 专属浏览器、搜索引擎或终端入口。
- **用户需要判断的问题**：① 顶栏右侧边栏图标与 0 标签居中启动页层级是否自然；② `360px` 窄栏下混合标签、单行地址栏与单行终端头是否清晰不折行；③ 切到空会话自动收起右侧栏 + 左侧会话行后台发声标记是否直观可控。
- **呈现方式与覆盖范围**：在 Crewden 三栏聊天主壳（左侧导航栏 + 会话列表 + 含任务/侧边栏双顶栏按钮的聊天区）右侧嵌入真实增量工作台，提供 5 个可切换连续场景（1. 0 标签空会话启动页与顶栏开关；2. 浏览器加载 + `⌘F` + 混合多标签；3. 浏览器空白页 + 可单条移除的「最近使用」；4. 惰性恢复与崩溃自愈；5. 本机终端 + `⌘F` 上下跳转 + 链接直达浏览器 + 退出/活跃确认），判断决定条默认展开可折叠，所有模拟触发器置于外层深色演示条。
- **交互边界**：外层深色演示条（场景切换、460px/360px 宽度、判断决定折叠、模拟下载/权限拒绝/崩溃/终端退出、橙色新增标注）仅为原型辅助；产品区内的会话切换、顶栏开关、启动页单键 `B`/`T`/`F`/`W`、多标签切换/中键/溢出菜单/右键菜单（含关闭其他/关闭右侧）、聊天外链右键菜单、地址栏编辑/域名折叠、`⌘F` 上下跳转、最近使用点击与单条移除、终端链接跳转与退出重开均为可交互演示。

### 现有 UX grounding

| 当前产品入口 | 画面与操作基线 | 沿用或改善的体验及原因 | 本次设计 |
|---|---|---|---|
| 聊天顶栏右上角（`src/IM/frontend/src/features/chat/components/message-pane.tsx:1881` 及 L1892 `ListTodo`） | 现为叠加双文件图标（「本会话文件与产物」），紧邻 `ListTodo` 任务按钮 | 升级为通用右侧工作台，避免文件图标误导用户认为右侧只能看文件 | Desktop 替换为标准右侧边栏开关图标（`PanelRight` / `PanelRightClose`，悬停「右侧工作台 `⌘\`」），与相邻任务图标保持一致权重与互斥关系；Web 保持既有文件入口 |
| 右侧 `ArtifactPanel` 标签栏与容器（`src/IM/frontend/src/features/chat/artifacts/artifact-panel.tsx`、`artifact-panel.css`） | 已有 `--im-surface` / `--im-border`、可拖拽调宽（默认 `460px`、最小 `340px`）、全宽展开、附件与只读 Work 共存 | 延续既有视觉 Token、拖拽调宽与任务栏互斥，消除开 5+ 标签时的拥挤、缺右键与手滑误关痛点 | 统一多类型标签栏，按实宽（单标签可读宽度预算 ≥ `122px`、普通 `min-width: 96px` / 激活 `118px`，非激活悬停显关闭钮）动态溢出「更多标签」菜单，支持 Favicon/防闪烁加载、喇叭静音、6px 阈值拖拽重排、中键关闭、统一右键菜单与 `⌘⇧T` 撤销关闭 |
| 右侧空白态与新增入口（`artifact-context.tsx`） | 无标签打开直接进「本会话文件」清单，无统一能力分流入口 | 参照 T3 Code 渐进披露，空白态先让用户选能力、点进浏览器后再现地址栏 | Desktop 0 标签空白态与点 `+` / `⌘T` 呈现居中「打开面板」启动页，竖列 浏览器(`B`) / 终端(`T`) / 文件(`F`) / 工作记录(`W`) |
| 左侧会话列表行（`src/IM/frontend/src/features/chat/components/conversation-sidebar.tsx`） | 已有置顶、未读徽章、消息静音与草稿/失败指示 | 切走后若原会话后台网页仍在出声，用户需要一眼定位声音来源 | 仅在该非当前会话存在发声保活网页时，于会话行右侧增加轻量发声喇叭标记（静音或停止即同步更新/消失） |
| 账号设置页（`src/IM/frontend/src/features/settings/account/account-page.tsx:470`） | 已有 Desktop 专属卡片区（`<DesktopHistorySettings />`） | 偏好收口在用户熟悉的设置页，不污染聊天主画面 | 在 Desktop 端新增紧凑「侧边栏浏览器」设置卡（链接默认打开方式、地址栏默认搜索引擎），Web 端不渲染 |

### 原型对齐契约

| 原型区域 / 状态 | 对齐级别 | 产品入口 | 必验 viewport / 状态 | 下游验收投影 |
|---|---|---|---|---|
| 顶栏标准右侧边栏开关图标（毗邻任务图标）与展开/收起联动 | `must-match` | Desktop `MessagePane` 顶栏右上角 | 桌面宽屏（`1280×840`）0 标签空会话 / 有标签会话 / 收起与展开 | `M1-R1`、`M1-W4` |
| 居中「打开面板」启动页（`B`/`T`/`F`/`W` 单键快捷键，0 标签空白态无残留标签条挤压） | `must-match` | Desktop `ArtifactPanel` 空白态 & `+` / `⌘T` 入口 | `460px` & `360px` 右侧栏；有/无可读 Agent 两种状态 | `M1-R1`、`M1-W4` |
| 混合多标签栏宽度自适应溢出（可见标签可读不截断图标、非激活态悬停显关闭钮、Favicon + 喇叭静音 + 溢出「更多标签」菜单严格与可见区互斥 + 全类型右键菜单） | `must-match` | `ArtifactPanel` 顶栏标签条 | `460px` & `360px` 下 6+ 混合标签共存、拖拽、中键、溢出切换、右键关闭其他/右侧 | `M1-R2`、`M1-W4` |
| 切到无标签会话自动收起右侧栏 + 切回有标签会话自动恢复 + 左侧会话行后台发声标记 | `must-match` | `ChatWorkspacePage` + `ConversationSidebar` | 会话 A（含发声网页）↔ 会话 B（空标签）来回切换 | `M1-R3`、`M2-R5`、`M2-W4` |
| 浏览器单行紧凑地址栏（未编辑态展示域名 / 点击或 `⌘L` 展开完整 URL、`⌘F` 页内搜索条含 `↑`/`↓`、空白页聚焦输入框 + 纯净「最近使用」卡片含单条移除 `×`） | `must-match` | Desktop `SidebarBrowserView` | `460px` & `360px` 已加载态 / 编辑态 / `⌘F` 展开态 / 空白态 | `M2-R2`、`M2-W4` |
| 浏览器惰性恢复占位视图与崩溃自愈恢复卡片（含权限/外协议/下载进度取消重试定位顶部轻量提示条） | `must-match` | Desktop `SidebarBrowserView` | `460px` & `360px` 冷重启恢复态 / 进程崩溃态 / 权限拒绝与下载横幅 | `M2-R3`、`M2-R5`、`M2-W4` |
| 右侧本机终端视图（`360px` 下严格单行不折行状态头 + 省略号 `cwd`、`⌘F` 含 `↑`/`↓` 输出搜索条、`⌘/Ctrl+点击` 链接跳转浏览器、进程退出留存栏与活跃进程关闭确认弹窗） | `must-match` | Desktop `SidebarTerminalView` | `460px` & `360px` 运行态 / 搜索态 / 退出留存态 / 确认弹窗 | `M3-R1`、`M3-R2`、`M3-W4` |
| 外层深色演示切换栏、模拟触发按钮、判断决定条、橙色「本次新增」标注与静态示例聊天内容 | `out-of-scope` | 仅 `prototype.html` | N/A | N/A |
| 图标具体线宽微调、动画时长毫秒级曲线与本地化英文文案细节 | `may-adapt` | `ArtifactPanel` 与设置卡片（遵循既有 Crewden Design Tokens） | 中英文切换不换行不溢出 | `M1-W4`、`M2-W4`、`M3-W4` |

### 原型走查

- **实际渲染与走查范围**：使用本机 Playwright Chromium 实渲并交互测试 `prototype.html`（`1280×800` 桌面主窗，完整覆盖 `460px` 标准栏与 `360px` 窄侧边栏双宽度，包括 `360px` 终端运行态/搜索态/退出态与场景 4 溢出菜单交互校验），全部视口水平/垂直零溢出（`overflowX=false, overflowY=false`）。
- **当前产品对照及代表性截图**（保存于本机证据目录 `/Users/czj/.cache/nano-evidence/feat-1031/prototype/`，共 10 张）：
  - 0 标签空会话启动页与顶栏（含相邻任务按钮）：`01-launcher-annotated.png`、`01-launcher-clean.png`；
  - 浏览器加载 + `⌘F` + 混合标签双宽度：`02-browser-loaded-460.png`、`02b-browser-loaded-360-narrow.png`；
  - 空白浏览器 + 纯净「最近使用」可移除卡片：`03-browser-empty-recent.png`；
  - 惰性恢复与溢出菜单：`04-browser-lazy-restore.png`；
  - 本机终端（460px 运行、360px 运行 + 搜索、360px 退出）：`05-terminal-active.png`、`05b-terminal-360-narrow.png`、`05c-terminal-exited-360.png`；
  - 跨会话自动收起 + 左侧会话行后台发声标：`06-conv-switch-auto-collapse-audio.png`。
- **体验判断与修正**：
  1. **主壳高度裁切修正**：将 `.app-frame` 从写死 `calc(100vh - 42px)` 改为 `body` 纵向 Flex 弹性布局，消除底部输入框下缘裁切。
  2. **窄栏多标签可读性与溢出一致性修正**：由固定标签槽位升级为按可用宽度与单标签 `122px` 预算动态溢出，且溢出菜单与可见区共享同一 `orderedTabs` 切片，彻底消除 `360px`/`460px` 标题挤成单字、喇叭图标边缘裁切及场景 4 溢出项重复/丢失问题。
  3. **Round 1 独立审查发现的 `360px` 终端头折行与产品区去噪修正**：将全部演示模拟按钮迁出产品区至外层深色演示条；收紧 `.terminal-subheader` 为严格单行 `white-space: nowrap` + 短状态标签（`● 运行中` / `○ 已退出 (0)`）并实测 `360px` 运行态与退出态零折行零上溢（`hdrHeight=32, pillHeight=16`）；移除「最近使用」标题中的内部实现说明并补齐单条 `×` 移除按钮；补齐 `#term-find-bar` 的 `↑`/`↓` 跳转按钮、0 标签启动页首屏、聊天顶栏 `ListTodo` 参照按钮、启动页 `B`/`T`/`F`/`W` 键盘监听与右键菜单完整关闭逻辑。
- **未验证项**：原生 `WKWebView` / `WebView2` 合成层压层快照、macOS 触控板双指滑动与真机 PTY 进程回收无法在静态 HTML 原型验证，已全部投影至 M2 / M3 真实原生桌面客户端验收与录屏计划。

## 五端对齐矩阵

| 端 | 归属 | 范围或豁免理由 |
|---|---|---|
| `Web` | `shared` | 共享 `ArtifactPanel` 多标签交互升级（6px 阈值拖拽重排、中键关闭、自适应宽度溢出「更多标签」菜单、`Ctrl+Tab`/`Ctrl+Shift+Tab`/`⌘1~9` 切换、全类型统一右键菜单、`⌘⇧T` 撤销关闭、跨会话空栏自动收起与恢复）；严格按 `spec.md` 非目标保持 Web 外链在新浏览器标签页打开及既有文件/Agent Work 入口，不渲染仅限 Desktop 的启动页、内嵌网页浏览器、搜索引擎设置或本机终端。 |
| `Desktop (macOS)` | `native-sync` | 核心交付端：父 `Window` + `main-ui` 子 `Webview` + `WKWebView` 侧栏子视图池、独立 `WKWebsiteDataStore(forIdentifier:)`、零私有 Apple SPI 的转发型 `WKNavigationDelegate`/`WKUIDelegate` + 自管 `WKDownloadDelegate` + 隔离 `WKContentWorld`（CSS Custom Highlight API `⌘F` / Favicon / 媒体观测）与受限 `pageWorld` 垫片、`NewWindowResponse::Create` 隔离登录弹窗、`NSEvent` 双焦点快捷键与防穿透监听、双指触控板导航、`portable-pty` 本机终端与 `quit.rs` 优雅清场。 |
| `Desktop (Windows)` | `native-sync` | 核心交付端：`windows = "0.62"` 对齐 `webview2-com 0.39.1`，实现 `WebView2` 侧栏子视图池、独立 `data_directory`（跟随自定义安装目录）、原生 `ICoreWebView2Find` 页内搜索、`ICoreWebView2_8` 发声检测与静音、`ICoreWebView2_4` 下载进度取消重试、`PermissionRequested` 默认拒绝、`CapturePreview` 防闪白快照、`AcceleratorKeyPressed` 快捷键拦截、ConPTY 本机终端 + 复用 `win_job::WindowsJobObject` 进程树回收与 `ToolHelp` 活跃子进程检测。 |
| `iOS` | `platform-exempt` | iOS 移动端无桌面并行多标签右侧工作台且不支持本机交互式终端，`spec.md` 明确将 iOS 列为非目标（不新增侧边栏内嵌网页浏览器、搜索引擎设置或本机终端），且本需求不修改任何 IM 服务端共享消息或账号契约（实施时在 `review.md` 同步登记 `account/iOS | retained` 满足 `JOURNEYS["account"]` 门禁）。 |
| `Node (macOS / Windows / Linux)` | `platform-exempt` | 本需求为纯 Desktop 客户端原生窗口、侧栏网页与本机 PTY 终端能力，不修改 `apps/node` 后台守护进程、DSH 集成、网关中继或模型可见上下文；单聊本机 Agent 默认终端工作目录直接复用既有 `WORKSPACE_AUTHORIZE` / `LocalAdminCommand::ResolveWorkspace` 与本机节点配置。 |

## 本次审查安排

按 `docs/development/skill-composition.md` 与 `docs/development/frontend-experience.md#桌面原生验收表`，将审查划分为 2 个独立编组（共享代码/契约材料归入组 A，共享真实桌面运行现场与体验核验归入组 B，避免重复起栈）：

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| **组 A：代码、契约与安全隔离审查** | ① `tray.rs` 多 WebView 生命周期、macOS 转发委托/下载/双世界隔离、Windows `windows 0.62` COM 接线、有界 LRU（6）与 `quit.rs`/`win_job.rs` 优雅终止是否无句柄/进程泄漏；② `desktop-http.ts` / `desktopQueries` / `render-desktop-local.ts` / `transport-owners.ts` / `generated_desktop_http.rs` 是否闭合且全部路由受 capability cookie + 回环 Origin + `context_epoch` 保护；③ 受阻本地宿主/Solo 端口、零暴露 Tauri invoke 命令面、隐私 URL 过滤、四大宿主单点（切团队保留 vs 退登/换号/移除团队轮换清理）、下载 `download_id` 白名单与跨端边界（含 `review.md` `account/iOS | retained` 声明）是否严密；④ delta-spec 与既有契约是否无回归。 | `change-code-review`（M1/M2/M3 收尾及终审） | 审阅完整 diff、`cargo test --lib`、`pnpm run check:client-contracts`、`pnpm run inventory:contracts`、`pnpm build && pnpm typecheck`、`vitest`、Python 门禁（`docs_check.py`、`check_platform_parity.py --base-ref origin/develop`、`test_runtime_dependency_contract.py`、`check_desktop_acceptance.py --base-ref origin/develop`）。 |
| **组 B：原生桌面产品旅程与前端体验审查** | ① 真实 macOS `WKWebView` 与 Windows `WebView2` 隔离客户端（构建自受审分支提交）是否完整兑现 `spec.md` 全部 22 条场景及 `prototype.html` 所有 `must-match` 项（含 `460px` & `360px` 窄栏排版、浮层无穿模防闪白、拖拽调宽跟手）；② 逐项实测并独立申报全部受影响桌面原生操作：**`文件保存`、`剪贴板`、`系统确认`、`外链与协议`、`快捷键`、`右键`、`视频播放`、`全屏`、`托盘`、`通知`**（并回归聊天文件`拖放`未受 `main-ui` 子视图重构影响），真实验证 `Cmd+W` 双焦点不误关主窗、终端进程无孤儿残留及退登后站点登录态彻底清除；③ Web 浏览器对照验证既有行为未退化。 | `product-journey-review` + `frontend-experience-review`（M1 前端实测，M2/M3 真实原生桌面联合实测，共用同一隔离桌面栈与证据目录） | 启动隔离回环 IM + 受审提交构建的真实 Crewden Desktop（macOS `WKWebView` 实测；Windows `WebView2` 若本机无可用 Windows 交互宿主则在 `review.md` 原生验收表如实记录为 `缺口` 并以 Windows CI 构建/单测佐证，不以 Chromium/mock 冒充原生实测），并在 `review.md` 按 `check_platform_parity.py` 要求补录 `account/iOS | retained | src/IM/ios/UITests/LocalFirstLaunchUITests.swift` 关键场景复核行；同时核对 Web 端 Playwright 回归与 3 条关键旅程 H.264 MP4 录屏 + 抽帧视觉核验。 |

**关键旅程录屏**：**需要录制**（高可见度跨进程桌面 UI 与交互改造）。在受审分支构建的真实隔离 macOS Crewden Desktop（`1280×840`，覆盖 `460px` 标准栏与 `360px` 窄栏）录制 H.264 MP4 并抽关键帧核验以下 3 条核心连续旅程：
1. **旅程 1（M1+M2 核心流）**：点击顶栏右侧边栏开关 → 0 标签居中「打开面板」按 `B` 进浏览器 → 聊天左键/右键外链并列展开 → `360px` 窄栏下 6+ 混合标签溢出切换、单行紧凑地址栏、`⌘F` 页内高亮跳转 → 触发 `⌘K` / 非 Radix 弹窗浮层覆盖验证零穿模防闪白 → 播放音频并切空会话验证自动收起 + 左侧会话行发声标记 + 一键静音。
2. **旅程 2（M2 闭环流）**：侧边栏下载文件至 `Downloads`（进度/取消/失败重试/定位）→ 敏感权限拒绝顶栏提示条（含定位/通知/摄像头）→ 阻断本机宿主端口与普通 `localhost` 正常加载及不可达错误页 → 重启客户端呈现惰性「恢复页面」占位并点击恢复。
3. **旅程 3（M3 终端与联动）**：本机 Agent 单聊按 `T` 开终端确认自动落入工作目录 → `360px` 窄栏单行终端头与 `⌘F` 上下跳转搜索 → `⌘K` 保持全局聊天搜索 → 输出 `http://localhost:...` `⌘+点击` 直达右侧浏览器预览 → 尝试关闭活跃进程触发确认框 → `exit` 退出留存重开与退出客户端零孤儿核验。

（不需录前后对照，录屏与关键帧截图保存至 `~/.cache/nano-evidence/feat-1031/`。）

## 契约层增量 (delta-spec)

- `docs/specs/im/desktop-client.md`：MODIFIED + ADDED — 详见 [specs/im/desktop-client.md](specs/im/desktop-client.md)（修改现有站内/外链 Requirement 的桌面聊天外链默认打开规则同时完整保留站内导航、受保护资源鉴权与外链无凭据/不静默切服边界；新增 4 条 Requirement 覆盖 Desktop 右侧工作台开关与统一启动页、内嵌原生网页浏览完整闭环含下载失败重试、本机交互式终端联动、发声控制/浮层无遮挡/有界活跃保活/惰性恢复/账号隔离）。
- `docs/specs/im/web-chat-ux.md`：MODIFIED — 详见 [specs/im/web-chat-ux.md](specs/im/web-chat-ux.md)（在既有 `Web IM 聊天支持右侧并行 Artifact 工作台与多格式文件查看` Requirement 中保留全部原有 Scenario，补充共享多标签栏交互能力与 Web/移动端不暴露 Desktop 专属浏览器/搜索引擎/终端入口的显式保证）。
- `docs/specs/im/spec.md`：MODIFIED — 详见 [specs/im/spec.md](specs/im/spec.md)（更新 `Canonical Areas` 表中 `Desktop Client` 摘要与 Requirement 计数 `21 → 25`，`Web Chat UX` 摘要补充多标签交互增强、计数维持 `66`）。

## 风险与回退

- **风险 1：`tray.rs` 从 `WebviewWindow` 迁移至父 `Window` + `main-ui` 子 `Webview` 引发托盘、原生通知唤起、窗口缩放或聊天文件拖放回归**
  - 缓解：在 M2 统一迁移 `tray.rs` 全部 10 处调用点并在 `main-ui` 保持 `disable_drag_drop_handler()`，在组 B 原生验收表独立实测 `托盘`、`通知` 与聊天文件`拖放`回归。
- **风险 2：macOS 转发型 `WKNavigationDelegate` / `WKUIDelegate` 或 `NSEvent` / `Menu::default` 接管干扰主窗或输入法**
  - 缓解：转发代理强持有原 `wry` 委托并透传全部未拦截 selector；`Cmd+W` 仅在右侧工作台获焦时转为关闭右侧标签；常规字符键、IME 合成事件与 `⌘C`/`V`/`X`/`A`/`Z` 零拦截透传。
- **风险 3：Windows `windows = "0.62"` 升级与 `WebView2` 无法在当前 macOS 开发机交互手测**
  - 缓解：`apps/desktop/src/` 既有 `windows` API 调用同步适配 `0.62` 并在 CI Windows 构建与单测验证编译与逻辑；`review.md` 原生验收表对无 Windows 交互宿主项严格按规范标记 `缺口`，绝不以 Chromium/mock 冒充。
- **风险 4：重型第三方页面或失控子进程引发内存或 CPU 膨胀**
  - 缓解：活 WebView 硬上限 6 + LRU 休眠；终端单会话重放环缓硬上限 256 KiB；单标签关闭与 `quit::finish` 均实行 1.5s 优雅终止 + 强杀兜底（Windows 叠加 `win_job::WindowsJobObject` 兜底进程树）。
- **回退方案**：无数据库结构迁移、无 IM 服务端协议改动；若上线后桌面端出现严重原生回归，用户可在设置一键切回「外部浏览器」或通过单一前端开关回退顶栏启动页/子 WebView 挂载，原 `ArtifactPanel` 文件与只读 Agent Work 能力完全不受影响。

## 一次性部署迁移

无。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离回环 IM + 本地节点测试栈（供桌面客户端连接） | `./scripts/e2e-down.sh` | `./scripts/e2e-up.sh --profile default`（获取隔离 `IM_URL` 与测试账号） | `curl -fsS "$IM_URL/health"` 返回 `{"status":"ok"}` |
| 受审版本隔离 Crewden Desktop（macOS） | 退出隔离桌面进程（或 `pkill -f "$ISOLATED_ROOT"`） | `pnpm --filter "@nano/im-frontend" build && cd apps/desktop && cargo build --bin crewden-desktop && ./target/debug/crewden-desktop --isolated-root "$ISOLATED_ROOT" --dev-repo-root "$PWD/../.." --im-origin "$IM_URL"` | 隔离目录 `$ISOLATED_ROOT/desktop/host-state.json` 就绪（见 `apps/desktop/src/config.rs:501`）且主窗口可正常登录操作 |
| 本地测试目标网页（`localhost` 放行 / 音频 / 下载 / OAuth 弹窗 / 权限测试桩） | 停止测试脚本子进程 | 验收时在临时随机空闲端口起轻量本地 HTTP 测试页（提供长文本、`<audio>` + `AudioContext` 播放、`Content-Disposition: attachment` 慢速/可中断下载、`window.open` 登录弹窗及五类权限申请按钮） | `curl -fsS "http://127.0.0.1:<port>/"` 返回 `200` |
| Desktop Rust 宿主单测 / 契约与多端门禁 | 无常驻服务 | `cd apps/desktop && cargo test --lib`；仓根运行 `pnpm run check:client-contracts && pnpm run inventory:contracts && python3 scripts/docs_check.py && python3 scripts/check_platform_parity.py --base-ref origin/develop && python3 scripts/check_desktop_acceptance.py --base-ref origin/develop` | 全部命令退出码 `0` |

**Review 驱动方式**：
- 组 A（代码与契约）通过 git diff + 上述自动化契约/单测/构建/门禁命令完成；
- 组 B（原生桌面体验与旅程）先核实构建产物对应当前受审提交，再以隔离回环 IM + 真实 macOS `WKWebView` 桌面客户端逐条实操 22 条场景与 10 项独立申报的桌面原生操作（外加聊天文件拖放回归），同时用 Playwright 验证 Web 端未暴露 Desktop 专属入口；录屏与截图写入 `~/.cache/nano-evidence/feat-1031/`，结束时回收 `$ISOLATED_ROOT` 与临时本地测试服务。

**验收前置**：
- macOS 15.0+ Apple Silicon 本机环境（含 Rust toolchain、Node 24、`pnpm`、`ffmpeg`、已安装 Playwright Chromium）；可用性检查：`rustc --version && node -v && ffmpeg -version`；
- Windows 10/11 x64 交互真机环境（若审查环境无 Windows 桌面宿主，以 GitHub Actions `windows-candidate` / `ci` 编译与 Rust 单测检验编译正确性，并在 `review.md` 原生验收表如实记录 Windows 交互实测为 `缺口`）。

## Milestones

> 拆分依据：本需求包含三个强依赖层次——① 共享右侧工作台壳层、多标签交互与桌面回环契约骨架；② `tray.rs` 多 WebView 窗口重构与双端原生内嵌浏览器闭环；③ 本机交互式终端及其与侧栏浏览器的 `⌘/Ctrl+点击` 联动及联合退登/退出终验。由于 M2 重构了主窗口壳体且 M3 的终端→浏览器联动与联合真机清场验收硬依赖 M2，按串行阶段切片拆分为 `M1-sidebar-shell` → `M2-embedded-browser` → `M3-local-terminal`（`G1` → `G2` → `G3`），每阶段均具备独立可验证的用户价值且零并行文件冲突。

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| `M1-sidebar-shell` | 顶栏标准开关、统一启动页、完整多标签栏与桌面契约骨架 | 无 | `G1` | `packages/product-contracts/src/desktop-http.ts`、`scripts/generate-desktop-http.ts`、`scripts/contract-inventory/transport-owners.ts`、`apps/desktop/src/{generated_desktop_http.rs,host_server.rs}`（全部 `/desktop/v1/sidebar/*` 与 `/desktop/ws/*` 契约、偏好读写与未就绪占位）；`src/IM/frontend/src/features/chat/{components/message-pane.tsx,chat-workspace-page.tsx,artifacts/artifact-types.ts,artifacts/artifact-context.tsx,artifacts/artifact-panel.tsx,artifacts/artifact-panel.css,artifacts/sidebar-launcher.tsx}`、`src/IM/frontend/src/desktop/{desktop-api.ts,desktop-link-router.ts}`、`src/IM/frontend/src/features/settings/account/account-page.tsx`、`src/IM/frontend/src/i18n/*` | **`[reviewer]`**: `M1-R1` Desktop 顶栏呈现标准右侧边栏开关图标（毗邻任务图标、`⌘\`/`Ctrl+\`），0 标签展开及点 `+`/`⌘T` 呈现居中「打开面板」启动页（`B`/`T`/`F`/`W` 与单键快捷键，无可读 Agent 时 `W` 置灰/隐藏），关闭最后标签自动收起；`M1-R2` 混合多标签栏在 `460px` 与 `360px` 窄栏下按单标签可读宽度预算动态溢出进「更多标签」菜单（可见区与溢出菜单严格互斥），支持 6px 阈值拖拽重排、中键关闭、`Ctrl+Tab`/`Ctrl+Shift+Tab`/`⌘1~9` 切换、全类型统一右键菜单（含关闭其他/关闭右侧）与 `⌘⇧T` 撤销关闭（非终端）；`M1-R3` 切到空会话自动收起右侧栏、切回有标签会话自动恢复；`M1-R4` Web 与移动端不展示启动页、浏览器、搜索引擎设置或终端入口且外链保持新标签页打开。<br>**`[worker]`**: `M1-W1` `pnpm run check:client-contracts` 与 `pnpm run inventory:contracts` 全绿（验证无 `z.record`/浮点 schema 报错且 `desktopQueries` 全覆盖）；`M1-W2` `pnpm build && pnpm typecheck` 及前端 Vitest 单测覆盖多标签拖拽/中键/溢出/右键/撤销/跨会话收起与 Web 隔离（单测文件 `<= 400` 行）；`M1-W3` Desktop 设置页偏好卡片持久化读写与 `cargo test --lib` 通过，并在 `review.md` 登记 `account/iOS | retained` 复核行；`M1-W4` 保存 `460px` 与 `360px` 实渲截图并对照原型契约记入证据目录。 |
| `M2-embedded-browser` | macOS + Windows 多 WebView 主窗重构与原生内嵌浏览器全闭环 | `M1-sidebar-shell` | `G2` | `apps/desktop/{Cargo.toml,Cargo.lock,src/tray.rs,src/lib.rs,src/sidebar_browser.rs,src/sidebar_browser/*,src/host_server.rs,src/quit.rs}`；`src/IM/frontend/src/desktop/{desktop-sidebar-stream.ts,use-desktop-unsaved-form.tsx}`、`src/IM/frontend/src/features/chat/{components/message-content-policy.ts,components/message-pane.tsx,components/thread-column.tsx,components/conversation-sidebar.tsx,artifacts/sidebar-browser-view.tsx,artifacts/overlay-occlusion.tsx,artifacts/artifact-content-view.tsx,attachments/html-preview-frame.tsx,interactive/interactive-card.tsx}` | **`[reviewer]`**: `M2-R1` Desktop 聊天/话题/交互卡片/预览左键外链默认在侧边栏打开并去重聚焦，`⌘/Ctrl+点击`、聊天外链右键菜单「在系统浏览器打开」与设置切回系统浏览器均正常外跳且不携带 IM 凭据；站内 `imOrigin` 路由与受保护附件端内鉴权无回归；`M2-R2` 空白浏览器自动聚焦「搜索或输入 URL」并展示隐私过滤后的纯净「最近使用」（支持点击与单条 `×` 移除，过滤失败页/4xx–5xx/凭据 URL），支持域名补 `https://`、`localhost` 补 `http://`、关键词走可配置搜索引擎、拒绝 `file:`/`javascript:`；`460px` & `360px` 下单行紧凑地址栏（未编辑显域名/点击或 `⌘L` 展开全选/IME 回车防护）、`⌘F`/`Ctrl+F` 实时高亮与 `2/8` 计数（含 `↑`/`↓` 及 `Esc` 清除）、双焦点快捷键（含 macOS `Menu::default` `Cmd+W` 接管、`⌘R`/`⌘L`/`⌘T`/`⌘[`/`⌘]`/`Alt+←`/`Alt+→`/macOS 双指滑动/`⌘+`/`⌘-`/`⌘0`）不误伤主窗口；`M2-R3` `target="_blank"` 侧栏开新签，OAuth 独立隔离小窗共享侧栏登录态且完成后回传；下载复用登录态直存 `Downloads`（重名不覆盖）+ 进度/取消/失败重试/定位且不自动执行；五类敏感权限（摄像头/麦克风/定位/录屏/通知）默认拒绝并弹顶部引导条（保留剪贴板），外部协议出提示条；放行普通 `localhost`、精确阻断宿主/Solo 端口、无多人跨机转发、不可达错误页与进程崩溃一键重载均清晰可用；`M2-R4` 通用浮层协调器覆盖 Radix 与全部 `createPortal` 浮层及拖拽调宽，通过快照防穿模、零长时间闪白黑、不丢手，网页点击自动收起悬浮菜单，保留与任务栏互斥及聊天文件拖放/托盘/原生通知唤起无回归；`M2-R5` 活跃上限 6 + 休眠保活、标签发声喇叭静音（含 `<audio>`/`<video>`/`AudioContext` 跨导航保持）与左侧会话行后台发声标记、冷重启惰性「恢复页面」占位、第三方登录态跨重启保留且零暴露 Tauri invoke 命令面（Windows 跟随自定义数据目录）；切团队仅停活实例保留原团队分区与恢复状态，退登/换号/移除团队立即清场并轮换存储分区，会话失权立即关闭清理。<br>**`[worker]`**: `M2-W1` Rust 双端（macOS + Windows `windows 0.62` cfg）编译与 `cargo test --lib` 覆盖 URL/端口守卫、4xx–5xx 与隐私过滤、LRU 淘汰、四大生命周期钩子（切团队保留 vs 退登/换号/移除清场）、下载 `download_id` 白名单与重试、零 Tauri invoke 命令面验证；`M2-W2` macOS 禁用私有 SPI 静态检查与 `test_runtime_dependency_contract.py` 全绿；`M2-W3` 前端单测覆盖外链路由与右键菜单、地址栏补全/IME/搜索、通用遮挡协调器与音频状态同步；`M2-W4` 真实隔离 macOS Desktop 完整实操与旅程 1/2 H.264 MP4 录屏+关键帧核验，更新原生验收表（含 `托盘`、`通知`、`拖放` 回归，Windows 若无真机如实标注缺口）。 |
| `M3-local-terminal` | macOS + Windows 右侧本机交互式终端、终端→浏览器联动与全栈清场终验 | `M2-embedded-browser` | `G3` | `apps/desktop/{Cargo.toml,Cargo.lock,src/win_job.rs,src/local_im.rs,src/sidebar_terminal.rs,src/host_server.rs,src/quit.rs,src/lib.rs}`；`src/IM/frontend/{package.json,src/desktop/desktop-terminal-stream.ts,src/features/chat/artifacts/sidebar-terminal-view.tsx}` 及终端/浏览器联动与退登/切团队/失权/退出联合回归测试 | **`[reviewer]`**: `M3-R1` Desktop 启动页按 `T` 打开本机交互式终端：本机节点 1:1 Agent 单聊经宿主核实默认落在该 Agent 工作目录，真人/群聊/远端 Agent/停机或目录缺失优雅回退用户主目录；`460px` 与 `360px` 窄栏终端头严格单行不折行不溢出；支持多终端标签、彩色输出、复制粘贴、`Ctrl+C`、拖拽调宽/全宽重排、`⌘F`/`Ctrl+F` 输出搜索（含 `↑`/`↓` 跳转与计数），同时 `⌘K`/`Ctrl+K` 保持 Crewden 全局聊天搜索不变；`M3-R2` 终端内 `⌘/Ctrl+点击` URL（含 `http://localhost:...` 与公网网址）遵循默认链接偏好直达当前会话右侧浏览器标签（切偏好则走系统浏览器）；`M3-R3` 切标签/收起栏/切会话期间终端保活且跨会话隔离；关闭空闲终端秒关，关闭含活跃子进程终端弹出轻量确认（取消保留/确认终止）；shell 自行退出保留历史输出并显示退出码与「重新启动 / 关闭」；关闭标签、退登、换号、切团队、会话失权与退出客户端优雅终止进程不留孤儿，重启不自动重跑旧终端。<br>**`[worker]`**: `M3-W1` Rust `cargo test --lib` 覆盖宿主 `cwd` 鉴权与回退、`portable-pty` 输入输出/缩放/256 KiB 环缓、活跃子进程检测、退出码事件、复用 `win_job::WindowsJobObject` 与 `quit::finish` 清理（实证退出后零残留子进程）；`M3-W2` `@xterm/*` 惰性分包验证（Web 首包不含 xterm）与前端 Vitest 单测覆盖终端搜索、`⌘K` 透传、链接跳转、退出留存与误关确认；`M3-W3` `docs_check.py`、`check_platform_parity.py --base-ref origin/develop`（含 `review.md` `account/iOS | retained`）、`check_desktop_acceptance.py --base-ref origin/develop` 全通过；`M3-W4` 真实隔离 macOS Desktop 完成旅程 3 H.264 MP4 录屏+关键帧核验并与 M2 联合完成退登/换号/切团队/移除团队/失权端到端清场终验。 |
