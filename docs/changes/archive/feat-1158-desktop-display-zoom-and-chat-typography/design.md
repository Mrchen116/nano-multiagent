# feat-1158: 桌面端界面缩放与聊天默认排版微调 — 技术方案

> 对齐: [spec.md](spec.md)

## Changelog

## 现状分析

### 涉及范围

- **共享桌面契约与代码生成（`packages/product-contracts/`、`scripts/`）**：
  - `packages/product-contracts/src/desktop-http.ts`：在 `context`（`GET /desktop/v1/context`）新增可选字段 `display_zoom_percent`，新增 `PUT /desktop/v1/display/preferences`（支持更新 `zoom_percent` / `action` 与可选 `locale`）。
  - `packages/product-contracts/src/desktop-local-wire.ts`：在 `desktopBootPayload` 新增可选字段 `displayZoomPercent`，保障冷启动与热更新首帧同步拿到缩放因子。
  - `packages/product-contracts/src/window-bridge.ts`：在 `desktopWindowEvents` 新增 `displayZoom: 'crewden:display-zoom-changed'`。
  - `scripts/generate-desktop-http.ts`：为 `displayUpdatePrefs` 登记 Rust 处理器映射，运行 `npx tsx scripts/generate-desktop-http.ts` 同步生成 `apps/desktop/src/generated_desktop_http.rs`（含事件常量）与 `apps/desktop/src/generated_desktop_local.rs`，通过 `pnpm run check:client-contracts` 与 `pnpm run inventory:contracts`。
- **桌面原生宿主（`apps/desktop/src/`）**：
  - 新增独立模块 `apps/desktop/src/display_zoom.rs`（严守 800 行源码门禁，不撑大既有 `lib.rs` 1284 行与 `tray.rs` 1257 行）：承载缩放常量（`80..=150`、离散档位 `[80, 90, 100, 110, 125, 140, 150]`）、单调步进/夹紧逻辑、主 WebView `set_zoom` 与前端同步事件派发，以及在 macOS `Menu::default` 已有 `"View"` 子菜单中就地插入并维护「实际大小 / 放大 / 缩小」句柄（含中英标题/文案与边界禁用态同步）。
  - `apps/desktop/src/config/workspace.rs`（526 行）：在机级 `PersistedHostConfig` 中增加 `#[serde(default = "default_display_zoom_percent")] pub display_zoom_percent: u16`（默认 `100`）与 `#[serde(default, skip_serializing_if = "Option::is_none")] pub display_locale: Option<String>`（保存客户端显式选择的界面语言）。
  - `apps/desktop/src/notifications/ui.rs`（100 行）：在 `DesktopUiBridge` trait 新增 `fn apply_display_zoom(&self, _zoom_percent: u16) {}`，并在 `NoopUiBridge` 记录 `display_zoom_percent` 以便无头/单元测试校验。
  - `apps/desktop/src/notifications.rs`：通知流同步服务端 `user["locale"]` 时，仅在 `PersistedHostConfig.display_locale` 为 `None` 时作为默认回退，避免重连覆写用户刚在界面切换的菜单语言。
  - `apps/desktop/src/host_server/diagnostics.rs`、`apps/desktop/src/host_server/boot_context.rs`、`apps/desktop/src/host_server/host_control.rs`、`apps/desktop/src/host_server.rs`：`GET /desktop/v1/context`（`diagnostics.rs`）与首帧注入脚本（`boot_context.rs`）透出 `display_zoom_percent`；`PUT /desktop/v1/display/preferences`（`host_control.rs`）完成校验、落盘并经 `state.ui_bridge.apply_display_zoom` / `state.ui_bridge.set_locale` 生效。
  - `apps/desktop/src/tray.rs`（轻量接入）：创建主 WebView（`MAIN_WEBVIEW_LABEL`）时显式配置 `.zoom_hotkeys_enabled(false)` 并在创建后与 `reload_webview` 后应用持久化缩放；实现 `DesktopUiBridge::apply_display_zoom` 委托给 `display_zoom.rs`；在 `set_locale` 回调同步刷新 macOS「显示 / View」子菜单标题与项文案；初始化语言优先读取 `PersistedHostConfig.display_locale`。
  - `apps/desktop/src/lib.rs`（轻量接入）：macOS `setup` 钩子调用 `display_zoom.rs` 就地扩展已有 `"View"` 子菜单并路由 `display-zoom-in` / `display-zoom-out` / `display-zoom-reset` 菜单事件。
  - `apps/desktop/src/sidebar_browser/windows.rs`（小键盘补齐）：在 `AcceleratorKeyPressed` 缩放匹配中补充 `VK_ADD` / `VK_SUBTRACT` / `VK_NUMPAD0`，与主窗口小键盘缩放保持一致。
- **Web 与 Desktop 共享前端（`src/IM/frontend/src/`）**：
  - 排版样式微调：
    - `src/IM/frontend/src/styles/global.css`：`--im-font-sans` 补 `"Microsoft YaHei UI", "Microsoft YaHei"`；`.chat-bubble-sender` 从 `0.72rem` 调至 `13px`；`.chat-bubble-avatar-spacer` 与 `.chat-thread-avatar-spacer` 均从 `30px` 调至 `32px`；`.chat-thread-byline strong` 从 `0.875rem` 调至 `13px`；`.chat-bubble-card` 维持 `0.875rem = 14px`，不改对方气泡底色与连发间距。
    - `src/IM/frontend/src/features/chat/components/identity-card-popover.css`：将 `.chat-sender-mention-btn`（`0.72rem`）与 `.chat-thread-byline .chat-sender-mention-btn`（`0.8rem`）统一调整为 `13px`，消除后加载样式表对群聊可点击人名与侧边话题人名的级联覆写。
    - `src/IM/frontend/src/features/chat/components/use-message-identities.tsx` 与 `message-frame.tsx`：主消息流与侧边话题头像 `size={30}` → `size={32}`。
  - 新增独立模块 `src/IM/frontend/src/desktop/desktop-display-zoom.ts`：维护前端同步缩放缓存（首帧同步读取 `desktopBootPayload.displayZoomPercent`，运行期响应 `desktopWindowEvents.displayZoom` 与 `/desktop/v1/context`），绑定主窗口键盘缩放快捷键（兼容主键盘与小键盘 `NumpadAdd` / `NumpadSubtract` / `Numpad0`，当 `event.target` 位于 `.sidebar-browser-root` 内时放行给既有 `desktop-sidebar-host-panel.tsx`），并在初始化与语言变更时向 Desktop 宿主同步 `locale`。
  - 新增独立组件 `src/IM/frontend/src/features/settings/account/display-preferences-card.tsx`：复刻 `DesktopSidebarPreferencesCard` 卡片规范渲染「界面与显示」卡片，接入 `account-page.tsx`（582 行，仅增加引入与挂载行）。
  - 轻量接入：
    - `src/IM/frontend/src/desktop/use-desktop-unsaved-form.tsx`（`DesktopRouteAttentionLayout`）：在全路由根布局挂载桌面主窗口缩放水合、语言同步与全局键盘监听，覆盖 `/login`、`/register`、`/onboarding`、`/setup`、`/pair`、`/bind/confirm`、`/join` 及所有已登录页面。
    - `src/IM/frontend/src/i18n/index.ts`：在 `setLanguage(next)` 中额外通知轻量订阅者（或 Desktop 桥接钩子），使任意入口切换语言均实时同步到 Desktop 宿主。
    - `src/IM/frontend/src/desktop/desktop-api.ts`（671 行）：增加 `updateDesktopDisplayPreferences` 封装。
    - `src/IM/frontend/src/features/chat/artifacts/sidebar-browser-view.tsx`：按主窗口缩放因子将 `getBoundingClientRect()` CSS 像素换算为 Tauri 逻辑窗口坐标（`rect * (displayZoomPercent / 100)`），并监听 `desktopWindowEvents.displayZoom` 在 `requestAnimationFrame` 中重测并同步 bounds。
    - `src/IM/frontend/src/i18n/{zh,en}.json`：补充「界面与显示」卡片与缩放控件中英文文案。

### 既有约束

- 严守 `AGENTS.md` 分层与 800 行源码门禁（`scripts/check_source_size.py`）：`lib.rs`（1284 行）、`tray.rs`（1257 行）、`sidebar-browser-view.tsx`（1062 行）为存量超限文件，`desktop-sidebar-host-panel.tsx` 已 781 行（本单无需修改该文件）；新增逻辑全部落入独立新模块 `display_zoom.rs`、`desktop-display-zoom.ts`、`display-preferences-card.tsx`。
- 严守 `host_server` → Tauri UI 隔离边界：HTTP 处理器不直接持有 `AppHandle`，统一通过 `DesktopUiBridge` 调用 Tauri 主线程，保持 `NoopUiBridge` 无头单测能力。
- 严守桌面契约生成管线：`packages/product-contracts/src/{desktop-http,desktop-local-wire,window-bridge}.ts` 经 `scripts/generate-desktop-http.ts` 生成 `apps/desktop/src/{generated_desktop_http,generated_desktop_local}.rs`，禁止手改生成物；通过 `check:client-contracts` 与 `inventory:contracts`。
- 严守向后兼容：旧版 `config.json` 通过 `#[serde(default)]` 默认 `display_zoom_percent = 100`、`display_locale = None`；旧版宿主缺省 `display_zoom_percent` / `displayZoomPercent` 时前端默认 `100`，零数据迁移。
- 不触及 `apps/im-server/`、`apps/node/`、`packages/dsh-integration/`、`packages/personal-assistant/`、随包内置 Skills 与 `src/IM/ios/`。

### 可复用能力

- **机级持久化配置 `PersistedHostConfig`**：`apps/desktop/src/config/workspace.rs` 的 `config.json` 位于 `desktop_home` 根目录，跨账号、跨服务器、跨热更新与重启持久化——直接挂载 `display_zoom_percent` 与 `display_locale` 即可天然满足本机持久化且不跨设备覆盖。
- **首帧同步注入 `desktopBootPayload` / `boot_context.rs`**：`inject_desktop_boot_script` 在每次下发 `index.html` 时同步写入 `<head>`，直接增加可选 `displayZoomPercent` 即可在首帧消除 `sidebar-browser` bounds 的异步水合竞态。
- **Tauri WebView 原生缩放 `wv.set_zoom(f64)`**：`wry` 在 macOS 调用 `WKWebView.setPageZoom`、在 Windows 调用 `ICoreWebView2Controller::SetZoomFactor`，且 `.zoom_hotkeys_enabled(false)` 在 WebView2 关闭原生缩放热键与捏合缩放，已在 `sidebar_browser/mod.rs` 验证。
- **侧边内置浏览器既有焦点门控**：
  - 原生子 WebView 网页获焦时，`sidebar_browser/macos.rs:1370` 的本地事件监听与 `sidebar_browser/windows.rs:434` 的 `AcceleratorKeyPressed` 会在到达主窗口菜单或主 WebView 之前拦截 `⌘/Ctrl + / = / - / 0`；
  - 主 WebView 内侧边浏览器工具栏/地址栏获焦时，`desktop-sidebar-host-panel.tsx:504` 已通过 `sidebarHasDomFocusRef.current`（作用域 `.desktop-sidebar-focus-scope` / 浏览器根 `.sidebar-browser-root`）仅在侧边栏获焦时响应，不会在焦点位于主聊天区时抢占事件。
- **原生菜单与多语言同步通道 `DesktopUiBridge::set_locale`**：`tray.rs:634` 已在主线程动态更新托盘菜单文案，但此前仅由 `notifications.rs` 从服务端 `user["locale"]` 驱动；本单新增前端 → 宿主的显式 `locale` 同步并接入同一 `set_locale` 通道，即可在用户切换语言时立即刷新 macOS「显示 / View」菜单与托盘文案。
- **设置卡片视觉体系 `settings-card settings-section` + `settings-row`**：`DesktopSidebarPreferencesCard` 已提供现成视觉规范，`DisplayPreferencesCard` 直接复用，无需另造 HTML 原型。

### 相关历史

- `feat-1134`（桌面四栏工作台，PR `#925`）与 `bugfix-1145`（macOS 侧边浏览器 bounds 修复）：两者均依赖 `sidebar-browser-view.tsx` 测量 `.sidebar-browser-viewport` 下发窗口逻辑坐标。主窗口启用 `set_zoom` 后，按 `displayZoomPercent / 100` 换算 CSS 坐标可完整保持四栏与子 WebView 对齐。
- `feat-1144`（主会话与侧边话题首次未读锚定）：聚焦消息区滚动与未读状态，与本单正交无冲突。

## 架构总览

```mermaid
flowchart LR
  subgraph Triggers["三路触发入口（共享同一真源）"]
    MENU["macOS 顶栏已有 View 子菜单\n显示 / View\n(lib.rs -> display_zoom.rs)"]
    KEYS["全路由快捷键监听\nDesktopRouteAttentionLayout\n(desktop-display-zoom.ts)"]
    CARD["账号设置卡片\n界面与显示\n(display-preferences-card.tsx)"]
  end

  subgraph Host["Desktop Rust 宿主 (apps/desktop)"]
    API["PUT /desktop/v1/display/preferences\nGET /desktop/v1/context\nboot_context.rs 首帧注入"]
    BRIDGE["DesktopUiBridge\napply_display_zoom / set_locale\n(notifications/ui.rs -> tray.rs)"]
    MOD["display_zoom.rs\n档位 [80,90,100,110,125,140,150]\nclamp + set_zoom + 菜单同步"]
    CFG[("PersistedHostConfig\nconfig.json\ndisplay_zoom_percent\ndisplay_locale")]
    WV["Main WebView\nwv.set_zoom(pct / 100.0)\nzoom_hotkeys_enabled(false)"]
  end

  subgraph WebUI["Web & Desktop 共享前端 (src/IM/frontend)"]
    STORE["desktop-display-zoom.ts\n首帧 bootPayload 水合 + 订阅广播"]
    BOUNDS["sidebar-browser-view.tsx\nrAF(CSS rect × zoomFactor) -> LogicalBounds"]
    TYPO["global.css / identity-card-popover.css / avatar\n头像/spacer 32px · 姓名 13px · 正文 14px\n+ Microsoft YaHei UI"]
  end

  MENU --> MOD
  KEYS --> API
  CARD --> API
  API --> CFG
  API --> BRIDGE
  BRIDGE --> MOD
  MOD --> CFG
  MOD --> WV
  MOD -- "先 set_zoom 后派发\ncrewden:display-zoom-changed" --> STORE
  STORE --> CARD
  STORE --> BOUNDS
```

- **改前**：聊天头像/spacer `30px`、主消息姓名 `11.52px`（含 `identity-card-popover.css` 覆写）、侧边话题姓名 `12.8px`/`14px`、字体链缺 Windows 中文界面字体；Desktop 主窗口无原生缩放管理与机级持久化，前端语言切换不通知桌面宿主菜单，账号设置无「界面与显示」卡片。
- **改后**：主消息流与侧边话题头像/spacer 统一 `32px`、发言人姓名统一 `13px`、正文维持 `14px`、补齐 `Microsoft YaHei UI`；Desktop 主窗口经 `DesktopUiBridge` + `display_zoom.rs` + `PersistedHostConfig` 统一管理 `80%–150%` 缩放与本机语言同步，首帧通过 `desktopBootPayload` 零竞态水合，全路由支持快捷键，右侧内置浏览器保持焦点隔离与缩放坐标贴合。

## 关键决策

### 1. 主窗口缩放单一真源放在 Rust 宿主（`PersistedHostConfig` + `DesktopUiBridge` + 原生 `wv.set_zoom`），关闭主 WebView 内置缩放热键

- **结论**：由 `apps/desktop/src/display_zoom.rs` 作为唯一缩放状态机，将 `display_zoom_percent`（默认 `100`，范围 `80..=150`，离散档位 `[80, 90, 100, 110, 125, 140, 150]`）持久化在机级 `PersistedHostConfig`（`config.json`）。`host_server` 通过 `DesktopUiBridge::apply_display_zoom` 调用 `TauriUiCoordinator`，在主线程先执行 `main_wv.set_zoom(pct as f64 / 100.0)`，再同步更新 `window.__CREWDEN_DISPLAY_ZOOM__` 并派发 `crewden:display-zoom-changed`；主 WebView 显式设置 `.zoom_hotkeys_enabled(false)`，并在 `ensure_main_window` 与 `reload_webview` 后重申持久化缩放。
- **理由**：
  - 原生 `set_zoom` 跨 macOS WKWebView 与 Windows WebView2 等比缩放全界面且不破坏浮层定位与滚动计算；
  - 经 `DesktopUiBridge` 转发严格保留 `NoopUiBridge` 无头单测能力；
  - 先 `set_zoom` 后派发事件、前端在 `requestAnimationFrame` 重测 `getBoundingClientRect()`，避免旧布局尺寸乘以新缩放因子的短暂闪烁（采纳 R1-R2）；
  - 通过 `desktopBootPayload.displayZoomPercent`（`boot_context.rs`）随 `index.html` 首帧同步注入，保证冷启动和热更新第 0 帧即可拿到真实缩放因子。
- **拒绝备选**：仅靠前端 `localStorage` + CSS `zoom`（切服丢状态、破坏浮层几何与首帧一致性）；或让 `HostSharedState` 直接持有 `AppHandle`（破坏既有桥接分层与单测隔离）。

### 2. 主窗口缩放与右侧原生内置浏览器（`sidebar_browser`）的焦点隔离、全路由监听与坐标换算

- **结论**：
  1. **全路由挂点与 DOM 焦点分流**：
     - 将 `useDesktopDisplayZoom()` 挂载于 `DesktopRouteAttentionLayout`（`src/IM/frontend/src/desktop/use-desktop-unsaved-form.tsx`），覆盖登录、注册、引导、配对与全部已登录主路由，避免 Windows 关闭 `.zoom_hotkeys_enabled(false)` 后登录/引导页快捷键失灵。
     - `desktop-display-zoom.ts` 监听 `⌘/Ctrl + (= / + / NumpadAdd)`、`⌘/Ctrl + (- / NumpadSubtract)`、`⌘/Ctrl + (0 / Numpad0)`（同时在 `apps/desktop/src/sidebar_browser/windows.rs` 补齐 `VK_ADD` / `VK_SUBTRACT` / `VK_NUMPAD0`，采纳 R1-R1）。
     - 当 `event.target` 位于 `.sidebar-browser-root` 内时，`desktop-display-zoom.ts` 立即 `return` 不调用 `preventDefault()`，把事件完整留给 `desktop-sidebar-host-panel.tsx`（后者已有 `sidebarHasDomFocusRef.current` 门控，无需改动 781 行的该文件）。
  2. **macOS 已有 `"View"` 子菜单就地扩展与快捷键一致性**：
     - `display_zoom.rs` 在 `tauri::menu::Menu::default(&handle)` 中定位既有的 `"View"` 子菜单（保留原生全屏项），就地插入分隔线与「实际大小 (`Cmd+0`)」「放大 (`Cmd+=`)」「缩小 (`Cmd+-`)」，并保存 `Submenu` 与三个 `MenuItem` 句柄以供语言与边界启用态同步。
     - 当焦点在右侧内置浏览器子 WKWebView 网页内容内时，`sidebar_browser/macos.rs:1370` 的本地事件监听在 AppKit 菜单之前消费 `Cmd + / = / - / 0` 并仅缩放该网页标签页；当焦点在主界面 DOM 时，macOS `Cmd+= / - / 0` 由顶部菜单触发主窗口缩放（达到 `80%`/`100%`/`150%` 菜单项禁用导致按键落入 DOM 时，`desktop-display-zoom.ts` 识别为边界态并调用 `preventDefault()` 静默吸收，绝不漏传），`Cmd+Shift+=` 与小键盘键由 `desktop-display-zoom.ts` 兜底触发同一宿主接口。
     - 行为边界明确：焦点在右侧内置浏览器网页内容内时（两端）或焦点在 Windows 侧边浏览器地址栏/工具栏内时，缩放作用于右侧网页；焦点在主界面其余任意区域或用户主动点击 macOS 顶栏「显示 / View」菜单时，缩放作用于主窗口。
  3. **原生子 WebView 几何坐标换算**：
     - `sidebar-browser-view.tsx` 的 `measureViewportBounds()` 与 `syncBoundsNow()` 统一将 `getBoundingClientRect()` 乘以 `getDesktopDisplayZoomFactor()`（`displayZoomPercent / 100`）换算为 Tauri 窗口 `LogicalBounds`；收到 `desktopWindowEvents.displayZoom` 时清除 bounds 缓存并在 `requestAnimationFrame` 内强制重测同步。

### 3. 前端切换语言实时同步 Desktop 宿主菜单，并确立机级显式语言优先级

- **结论**：
  - 复用 `PUT /desktop/v1/display/preferences` 支持可选 `locale: "zh" | "en"` 字段（可与缩放独立提交），由宿主写入 `PersistedHostConfig.display_locale` 并调用 `state.ui_bridge.set_locale(&normalized)`；
  - `src/IM/frontend/src/i18n/index.ts` 在 `setLanguage(next)` 触发轻量监听回调，由 `desktop-display-zoom.ts`（在 Desktop 环境初始化水合及每次切换语言时）调用 `PUT /desktop/v1/display/preferences { locale: next }`；
  - `apps/desktop/src/tray.rs` 启动初始化 locale 优先取 `PersistedHostConfig.display_locale`，`set_locale` 同步更新托盘文案与 macOS「显示 / View」子菜单标题及三个缩放项文案；`apps/desktop/src/notifications.rs` 仅在 `display_locale` 为 `None` 时用服务端 `user["locale"]` 回退，防止重连把用户刚切换的菜单语言覆写回旧值。

### 4. 设置页「界面与显示」卡片收口为固定控件形态，复用单列卡片体系

- **结论**：在 `/settings/account` 新增独立组件 `DisplayPreferencesCard`（位于 `AccountSecurityCard` 之后、`DesktopSidebarPreferencesCard` 之前），复用 `settings-card settings-section` + `settings-row` 设计系统：
  - **界面语言**（Web 与 Desktop 均展示）：`<select>` 切换 `中文` / `English`，直接调用 `setLanguage()`，即时生效并持久化。
  - **界面缩放**（仅 `isDesktopClient()` 展示）：收口为固定复合控件——`-`（缩小按钮，80% 时禁用）+ 7 档 `<select>` 下拉选档（`80%` / `90%` / `100%` / `110%` / `125%` / `140%` / `150%`）+ `+`（放大按钮，150% 时禁用）+ `重置 / Reset` 按钮（100% 时禁用），并在行描述展示平台对应快捷键提示（macOS `⌘ + / ⌘ - / ⌘ 0`，Windows `Ctrl + / Ctrl - / Ctrl 0`）。
  - Web 端不展示界面缩放，也不新增独立的「聊天文字大小」开关（遵循方案 B）。

### 5. 聊天默认排版全路径统一样式微调（含群聊可点击人名与侧边话题）

- **结论**：
  - `src/IM/frontend/src/styles/global.css`：
    - `--im-font-sans` 调整为 `"Helvetica Neue", "PingFang SC", "Segoe UI", "Microsoft YaHei UI", "Microsoft YaHei", ui-sans-serif, system-ui, -apple-system, sans-serif`；
    - `.chat-bubble-sender` 与 `.chat-thread-byline strong` 统一为 `font-size: 13px`；
    - `.chat-bubble-avatar-spacer` 与 `.chat-thread-avatar-spacer` 统一从 `30px` 调整为 `32px`；
    - `.chat-bubble-card` 保持 `0.875rem`（`14px`），对方气泡底色 `--im-surface-2` 与连发消息垂直间距保持原状。
  - `src/IM/frontend/src/features/chat/components/identity-card-popover.css`：
    - `.chat-sender-mention-btn`（原 `0.72rem`）与 `.chat-thread-byline .chat-sender-mention-btn`（原 `0.8rem`）统一调整为 `font-size: 13px`，彻底消除群聊可点击发言人姓名与侧边话题人名的样式覆写。
  - `use-message-identities.tsx`（第 203 行）与 `message-frame.tsx`（第 74 行）：聊天消息与侧边话题头像由 `size={30}` 调整为 `size={32}`（会话列表 `36px` 与回执小头像 `24px` 保持不变）。

## 接口与数据流

### 契约增量（`packages/product-contracts/`）

1. **`src/desktop-local-wire.ts`**：
   - `desktopDisplayZoomPercent = z.number().int().min(80).max(150)`
   - `desktopBootPayload` 新增可选字段：`displayZoomPercent: desktopDisplayZoomPercent.optional()`
2. **`src/desktop-http.ts`**：
   - `context`（`GET /desktop/v1/context`）新增可选字段：`display_zoom_percent: desktopDisplayZoomPercent.optional()`
   - 新增 `displayUpdatePrefs: jsonRoute('PUT', '/desktop/v1/display/preferences', 'json', desktopDisplayPreferencesReply)`：
     - 请求体：`{ zoom_percent?: number, action?: "zoom_in" | "zoom_out" | "zoom_reset", locale?: "zh" | "en" }`（三者至少其一有效，仅传 `locale` 时不改变缩放，仅传缩放时不改变语言）
     - 响应体：`{ zoom_percent: desktopDisplayZoomPercent, locale: z.enum(['zh', 'en']).optional() }`
3. **`src/window-bridge.ts`**：
   - `desktopWindowEvents.displayZoom = 'crewden:display-zoom-changed'`

### 主流程时序图（三路缩放与语言同步）

```mermaid
sequenceDiagram
  autonumber
  actor User as 用户 (macOS / Windows)
  participant UI as 前端 (DesktopRouteAttentionLayout / 设置卡片)
  participant Host as Desktop Rust (host_control / display_zoom)
  participant Bridge as DesktopUiBridge (tray.rs)
  participant Cfg as config.json (PersistedHostConfig)
  participant WV as Main WebView (WKWebView / WebView2)
  participant SB as sidebar-browser-view (若有打开)

  alt 从设置页或全路由快捷键触发
    User->>UI: 点击缩放控件 / 切换语言 / 按 ⌘/Ctrl + - 0
    UI->>Host: PUT /desktop/v1/display/preferences {action | zoom_percent | locale}
    Host->>Cfg: 原子写入 display_zoom_percent / display_locale
    Host->>Bridge: apply_display_zoom(pct) / set_locale(locale)
  else 从 macOS 顶栏已有 View 子菜单触发
    User->>Bridge: 点击 放大 / 缩小 / 实际大小
    Bridge->>Cfg: 计算下一档位并原子写入 display_zoom_percent
  end

  Bridge->>WV: 1. 先执行 main_wv.set_zoom(pct / 100.0)
  Bridge->>WV: 2. 再 eval 更新 __CREWDEN_DISPLAY_ZOOM__ 并派发 crewden:display-zoom-changed
  Bridge->>Bridge: 3. (macOS) 更新 View 子菜单标题/文案与边界禁用态
  WV-->>UI: 收到事件更新设置卡片百分比与按钮禁用态
  WV-->>SB: 收到事件后在 rAF 内按 CSS rect × (pct / 100) 重算并下发 LogicalBounds
```

## 五端对齐矩阵

| 平台 | 处置方式 | 验证投影 |
|---|---|---|
| Web | native-sync | 共享前端更新聊天默认排版（主消息与侧边话题头像/spacer `32px`、全部发言人姓名 `13px`、正文 `14px`、Windows 字体栈）与账号设置页「界面与显示」卡片（仅显示界面语言，不暴露桌面缩放控件）；通过 Vitest 组件测试与隔离 Chromium 真实页面核对。 |
| Desktop (macOS) | native-sync | 新增 `apps/desktop/src/display_zoom.rs`，经 `DesktopUiBridge` 对主 WebView 应用 `set_zoom`（含 `ensure_main_window` 与 `reload_webview`），就地扩展 `Menu::default` 已有 `"View"` 子菜单并接入前端语言同步，支持全路由快捷键、重启/切服持久化、设置页联动以及与侧边内置浏览器焦点与 bounds 隔离；通过 Rust 单测、前端单测与隔离 macOS 原生 WKWebView 实测。 |
| Desktop (Windows) | native-sync | 共享 `display_zoom.rs`、`DesktopUiBridge`、`PersistedHostConfig`、`desktopBootPayload`、`.zoom_hotkeys_enabled(false)` + WebView2 `set_zoom`、全路由 `Ctrl + / - / 0`（含小键盘）与 `sidebar_browser/windows.rs` 焦点隔离及 bounds 换算，保持无传统菜单条的简洁标题栏；通过 Rust 单测、交叉检查与《桌面原生验收表》如实登记（本机无交互 Windows 环境时记缺口并说明原因）。 |
| iOS | platform-exempt | 本单为桌面端主窗口缩放与 Web/Desktop 共享前端聊天默认排版微调；iOS 原生 SwiftUI 客户端遵循系统 Dynamic Type 与原生排版体系，不涉及 iOS 协议或界面改动。 |
| Node (macOS / Windows / Linux) | platform-exempt | 本单不触及 Node 运行时、Gateway、DSH、外部 CLI、PA 或随包内置 Skills。 |

## 本次审查安排

桌面操作范围：`快捷键`（主窗口全路由 `⌘/Ctrl + / - / 0` 含小键盘、macOS 顶栏已有 View 子菜单与右侧内置浏览器快捷键焦点隔离）。

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| G1：桌面缩放契约、宿主持久化、语言同步、坐标换算与前端接线正确性 | `PersistedHostConfig` 持久化、`DesktopUiBridge` 隔离、`desktopBootPayload` 首帧注入、`generate-desktop-http` 契约闭环、`setLanguage` → 宿主菜单同步与 `notifications.rs` 优先级、`identity-card-popover.css` 级联覆盖修复、800 行门禁、全路由快捷键与 `sidebar-browser` bounds 换算是否正确；delta-spec 与实现是否逐条一致 | `change-code-review`（Gate 4 独立完整审查 + delta 校对） | Rust 单测（`cargo test`）、前端 Vitest + TypeScript、契约校验（`check:client-contracts` / `inventory:contracts`）、`check_source_size.py`、`check_platform_parity.py`、`check_desktop_acceptance.py` 与最终 diff 核对 |
| G2：聊天默认排版、设置页「界面与显示」卡片与桌面原生缩放真实体验 | 默认 100% 下主会话（含群聊可点击人名）与侧边话题头像 `32px`/spacer 对齐/姓名 `13px`/正文 `14px` 是否清晰且未改气泡底色与连发间距；Web/Desktop 设置页差异与控件形态是否正确；macOS 原生窗口快捷键/顶栏 View 菜单（无重复菜单、保留全屏项、随语言即时刷新）/80%–150% 边界态/重启与热更新保留/右侧内置浏览器焦点隔离与 125% 缩放下几何零错位是否真实成立 | `frontend-experience-review` + `product-journey-review`（Gate 4 独立审查，共享同一隔离运行现场） | 隔离 Web + 隔离 macOS 原生 Desktop 实测（覆盖中英文、默认 100% / 125% / 150% / 80%、重启恢复、登录页快捷键与右侧内置浏览器同开对齐截图），按《桌面原生验收表》逐端登记 macOS 实测与 Windows 状态 |

**关键旅程录屏**：适用。在隔离 macOS 原生 Desktop 窗口录制一段紧凑录屏（常规桌面视口，约 20–35 秒），串联展示：群聊与侧边话题默认排版（100%）→ 账号设置「界面与显示」卡片选档 125% 并切换语言验证顶栏 View 菜单即时变语言 → 回到聊天页用快捷键与顶部菜单缩放/复位 → 打开右侧内置浏览器验证焦点隔离与对齐无错位；同时保留 Web 账号设置页截图对照。

无新增或修改 Agent 工具、模型提示词、Node 运行时或随包内置 Skills，不涉及 `agent-context-review`。

## 契约层增量 (delta-spec)

归并阶段将以下 2 份增量合入对应 current spec，并同步更新 `docs/specs/im/spec.md` 中 `Desktop Client`（27 → 28）与 `Web Chat UX`（66 → 67）的 Requirement 计数：

- `Desktop Client`：[desktop-client.md 增量](specs/im/desktop-client.md) — 新增 Requirement：Desktop 主窗口支持 80%–150% 本机持久化界面缩放、macOS 顶部「显示 / View」菜单多语言同步、快捷键控制以及与右侧内置浏览器缩放的焦点与几何隔离。
- `Web Chat UX`：[web-chat-ux.md 增量](specs/im/web-chat-ux.md) — 新增 Requirement：聊天默认头像（32px）、发送者姓名（13px）与 Windows 中文界面字体保持克制清晰，账号设置页提供「界面与显示」卡片（Web 承载界面语言，Desktop 同步承载界面缩放）。

## 风险与回退

- **风险 1（主窗口缩放导致右侧原生内置浏览器子 WebView 位置偏移或首帧错算）**：**缓解**：`desktopBootPayload.displayZoomPercent` 首帧同步水合；`display_zoom.rs` 先 `set_zoom` 后发 `crewden:display-zoom-changed`；`sidebar-browser-view.tsx` 在 `rAF` 内按 `displayZoomPercent / 100` 换算 `LogicalBounds`，单测与 macOS 125% 原生实测显式验证。
- **风险 2（macOS 菜单项在边界禁用后按键落入 DOM 或与快捷键重复触发）**：**缓解**：macOS 菜单注册 `Cmd+= / - / 0`，正常档位由 AppKit 消费不落入 DOM；边界禁用态落入 DOM 时由 `desktop-display-zoom.ts` 吸收 `preventDefault()` 静默不重复步进；`Cmd+Shift+=` 与小键盘键由前端兜底触发同一宿主接口。
- **风险 3（通知流重连将宿主菜单语言覆写回服务端旧 `user["locale"]`）**：**缓解**：`PersistedHostConfig.display_locale` 记录客户端显式选择，`notifications.rs` 仅在 `display_locale` 为 `None` 时回退使用服务端 locale。
- **风险 4（本机无交互 Windows 环境）**：按 `docs/development/frontend-experience.md` 《桌面原生验收表》诚实记 Windows WebView2 为「缺口」并注明原因，不以 macOS 或 Chromium 替代；Rust/前端单测完整覆盖 Windows 分支逻辑。
- **回退方案**：`display_zoom_percent`、`display_locale`、`displayZoomPercent` 均为可选扩展，零数据库变更，支持整单无损回退。

## 一次性部署迁移

无。`PersistedHostConfig` 通过 `#[serde(default)]` 对已有 `config.json` 无感默认 `display_zoom_percent = 100`、`display_locale = None`，无需迁移脚本。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离 IM + Web 前端（Chromium 验收） | `./scripts/e2e-down.sh` | `./scripts/e2e-up.sh` | `curl -fsS http://127.0.0.1:<im_port>/healthz` |
| 隔离 macOS Desktop 候选构建（原生缩放、菜单与快捷键验收） | 关闭隔离 Desktop 进程并清理 `--isolated-root` 临时目录 | `cargo build --manifest-path apps/desktop/Cargo.toml` 后以 `--isolated-root <tmp> --im-origin http://127.0.0.1:<im_port> --dev-repo-root <worktree>` 启动 | `GET /desktop/v1/context` 返回 `display_zoom_percent` 且原生窗口打开就绪 |

**Review 驱动方式**：
1. 自动化检查：`pnpm --filter @nano/product-contracts build`、`pnpm run check:client-contracts`、`pnpm run inventory:contracts`、`cargo test --manifest-path apps/desktop/Cargo.toml`、`(cd src/IM/frontend && npx tsc -b && npx vitest run ...)`、`python3 scripts/check_source_size.py --base origin/develop`、`python3 scripts/check_platform_parity.py`、`python3 scripts/check_desktop_acceptance.py --base-ref origin/develop`、`.venv/bin/python scripts/docs_check.py`。
2. 真实入口验收：在隔离 Web（Chromium）核对群聊与侧边话题默认排版（32px 头像/spacer、13px 姓名、14px 正文、字体栈、气泡底色与连发间距未变）及 Web 账号设置「界面与显示」卡片仅含语言；在隔离 macOS 原生 Desktop 窗口实测全路由快捷键、已有 View 子菜单原地扩展与语言即时切换、80%–150% 边界态、设置页 7 档选档/步进/重置联动、重启后保留缩放，以及同开右侧内置浏览器时的焦点隔离与 125% 缩放几何贴合。

**验收前置**：无外部账号或付费凭据依赖；macOS 本机已具备 Rust/Cargo 与 Tauri 构建环境。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1-desktop-zoom-and-typography | 桌面端主窗口缩放、账号设置「界面与显示」卡片与聊天默认排版微调 | 无 | G1 | `packages/product-contracts/src/{desktop-http,desktop-local-wire,window-bridge}.ts`、`scripts/generate-desktop-http.ts`（及生成物 `apps/desktop/src/{generated_desktop_http,generated_desktop_local}.rs`）、`apps/desktop/src/{display_zoom.rs,config/workspace.rs,notifications/ui.rs,notifications.rs,host_server.rs,host_server/diagnostics.rs,host_server/boot_context.rs,host_server/host_control.rs,tray.rs,lib.rs,sidebar_browser/windows.rs}`、`src/IM/frontend/src/{styles/global.css,features/chat/components/identity-card-popover.css,features/chat/components/use-message-identities.tsx,features/chat/components/message-frame.tsx,i18n/index.ts,i18n/{zh,en}.json,desktop/desktop-display-zoom.ts,desktop/desktop-api.ts,desktop/use-desktop-unsaved-form.tsx,features/settings/account/display-preferences-card.tsx,features/settings/account/account-page.tsx,features/chat/artifacts/sidebar-browser-view.tsx}` | **[worker]** 契约生成与 `check:client-contracts` / `inventory:contracts` / `check_source_size.py` / `docs_check.py` 全绿；Rust 单测覆盖缩放档位步进与边界夹紧、`PersistedHostConfig` 默认兼容与 `display_locale` 优先级、`DesktopUiBridge` / `NoopUiBridge` 转发、`boot_context` 注入与 `/desktop/v1/display/preferences`；前端 Vitest 覆盖主会话（含群聊可点击人名）与侧边话题头像/spacer `32px`/姓名 `13px`/正文 `14px`/字体栈、Web vs Desktop「界面与显示」卡片（含 7 档选档与边界禁用态）、`DesktopRouteAttentionLayout` 全路由快捷键与 `.sidebar-browser-root` 放行、`setLanguage` 同步宿主及 `sidebar-browser-view` bounds 换算；提供隔离 Web 截图、隔离 macOS 原生 Desktop 实测证据及关键旅程录屏。<br>**[reviewer]** 独立复核代码正确性、delta-spec 一致性及隔离实测现场：确认默认 100% 群聊与侧边话题排版克制清晰且未改动非目标视觉；确认 macOS 原生缩放三入口同步、无重复 View 菜单、语言切换即时刷新菜单、80%–150% 边界、重启/热更新保留及右侧内置浏览器焦点与 125% 缩放几何零错位；确认《桌面原生验收表》两端如实登记且无阻塞发现。 |
