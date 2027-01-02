# feat-1279: Desktop 桌面通知弹窗模式与状态栏提醒 — 技术方案

> 对齐: spec.md v1

## Changelog

## 现状分析

### 涉及范围

- **共享契约与代码生成**：
  - `packages/product-contracts/src/desktop-local-wire.ts`（`desktopBootPayload`、`desktopShellCapabilities`、新增 `desktopNotificationPopupMode`）
  - `packages/product-contracts/src/window-bridge.ts`（`desktopWindowEvents.notifications = 'crewden:desktop-notification-preferences'`，满足 `scripts/contract-inventory/window-bridge.ts` 双向守卫与 `WINDOW_NOTIFICATIONS` 纯字母命名规范）
  - `packages/product-contracts/src/desktop-http.ts`（`context` 响应字段 `notification_popup_mode`、新增 `PUT /desktop/v1/notifications/preferences` 路由 `notificationUpdatePrefs`）
  - `packages/product-contracts/src/desktop-shell-protocol.json` & `packages/product-contracts/src/node-update.ts`（新增可选能力 `notificationPreferences` 并按指纹守卫递增双端 `shell_protocol`：macOS `16 -> 17`、Windows `17 -> 18`）
  - `scripts/generate-desktop-http.ts` → 自动生成 `apps/desktop/src/generated_desktop_http.rs` 与 `apps/desktop/src/generated_desktop_local.rs`
- **Desktop 宿主（Rust / Tauri）**：
  - `apps/desktop/src/config/workspace.rs`（`PersistedHostConfig` 新增 `notification_popup_mode` 与 `last_active_notification_popup_mode`，同步所有 `PersistedHostConfig` 构造点：`host_server/startup.rs`、`config/workspace.rs`、`network_proxy/tests.rs`）
  - `apps/desktop/src/notifications/preferences.rs`（新增：三档模式定义、事件 `kind` 过滤纯函数、读取归一化、带独立序列化锁的持久化与托盘暂停/恢复逻辑）
  - `apps/desktop/src/notifications/delivery.rs`（在 `request_taskbar_attention` 之后、OS 原生弹窗与测试投递记录之前执行弹窗策略过滤）
  - `apps/desktop/src/notifications/ui.rs`（`DesktopUiBridge` 新增 `notification_preferences_changed` 回调与 `NoopUiBridge` 测试观测状态）
  - `apps/desktop/src/taskbar_badge.rs`（跨平台红点合成渲染器，支持 Windows 托盘彩色红点与 macOS 菜单栏彩色红点；保持全平台无条件编译）
  - `apps/desktop/src/tray.rs`（移除 `tray_dot_shown` 与红点同步的 `#[cfg(target_os = "windows")]` 限制，统一覆盖 `install_system_tray` 与全部 6 处同步点，使用 Tauri 2.12.7 原子接口 `TrayIcon::set_icon_with_as_template`；新增「暂停桌面弹窗」`CheckMenuItem`，初始化与切换语言同步文案，持久化失败时回滚勾选态）
  - `apps/desktop/src/host_server.rs`、`host_server/boot_context.rs`、`host_server/diagnostics.rs`、`host_server/host_control.rs`、`host_server/startup.rs`、`lib.rs`、`updater/tests.rs`
- **Web/Desktop 前端**：
  - `src/IM/frontend/src/desktop/desktop-api.ts`、`desktop-context.ts`、`desktop-notification-preferences.ts`（新增本机状态订阅、全局缓存 `__CREWDEN_NOTIFICATION_PREFS__`、`crewden:desktop-notification-preferences` 窗口事件监听、挂载时带变更代次守卫的 `GET /desktop/v1/context` 水合与乐观/回滚保存）
  - `src/IM/frontend/src/features/settings/account/desktop-notification-preferences.tsx`（新增「桌面通知」三档单选卡片与旧壳降级提示）
  - `src/IM/frontend/src/features/settings/general/general-settings-page.tsx`（仅 Desktop 模式渲染，紧随 `DisplayPreferencesCard` 之后、网络代理卡片之前）
  - `src/IM/frontend/src/i18n/zh.json`、`en.json`
- **长青契约与打包回归**：
  - `docs/specs/im/desktop-client.md`、`docs/specs/im/spec.md`、`tests/unit/test_desktop_packaging.py`

### 既有约束

- **依赖边界**：`apps/desktop` 仅通过生成契约与本地 HTTP 与前端通信，不直接耦合 IM 服务端业务数据库。
- **壳协议与窗口桥守卫**：修改 `desktop-http.ts` / `desktop-local-wire.ts` / `window-bridge.ts` 后必须经 `scripts/generate-desktop-http.ts` 同步 `desktop-shell-protocol.json` 及其 `contract_fingerprint`，同步更新 `apps/desktop/src/updater/tests.rs` 与 `tests/unit/test_desktop_packaging.py`，保证 `pnpm run check:client-contracts` 通过；`desktopWindowEvents.notifications` 必须同时存在 Rust 发射端（`desktop_http::WINDOW_NOTIFICATIONS`）与 TS 监听端（`addEventListener(desktopWindowEvents.notifications, ...)`）。
- **跨平台编译安全**：`apps/desktop/src/tray.rs` 与 `taskbar_badge.rs` 在 macOS (`darwin-arm64`) 与 Windows (`win32-x64`) 双目标均无告警/错误，纯状态机与红点渲染全平台无条件编译。
- **文件行数约束**：新增生产源码文件严格 ≤ 800 行，新增测试文件严格 ≤ 400 行。
- **桌面原生验收约束**：改动命中 `check_desktop_acceptance.py` 的「通知」与「托盘」操作，`review.md` 须按双端（`Windows WebView2`、`macOS WKWebView`）如实填写原生验收表。

### 可复用能力

- **`WindowsTaskbarAttentionTracker`（`apps/desktop/src/taskbar_badge.rs`）**：**直接复用**。已在全平台无条件运行，统一追踪 `last_unread` 与 `ZeroUnreadAlertLedger`（静音 `@提及`、待决权限审批、加入申请，在主窗口未聚焦/最小化/隐藏时记录），`show_tray_unread_dot()` 直接驱动 Windows 托盘与 macOS 菜单栏红点。
- **`render_windows_tray_icon_rgba`（`apps/desktop/src/taskbar_badge.rs`）**：**复用并通用化**。4×4 超采样抗锯齿 `#F04438` 红点 + 白色描边合成算法同时服务 Windows 托盘图标与 macOS 菜单栏有未读时的彩色品牌图标。
- **`TrayIcon::set_icon_with_as_template`（Tauri 2.12.7）**：**直接使用**。原子提交图像与 `is_template` 标志，避免 macOS 两步切换造成的黑底闪动。
- **`display_zoom.rs` 持久化与窗口同步模式**：**直接复用同构设计**。独立持久化锁 + 先写盘后提交内存 + 写全局缓存并广播窗口自定义事件 + 挂载时按变更代次水合 `/desktop/v1/context`。
- **现有设置页卡片样式（`settings-card settings-section` / `settings-surfaces.css`）**：**直接复用**，沿用 Crewden 既有 `--im-*` 语义色变量。

### 相关历史

- `feat-1158`（桌面端界面缩放）：确立了 `PersistedHostConfig` + `boot_context` + 窗口全局缓存与事件双向同步的本机偏好范式。
- `bugfix-1175` / `feat-1206` / `feat-1245`：确立了 `desktop-shell-protocol.json` 的 `optional_capabilities` 声明、指纹守卫与旧壳降级机制。
- Windows 任务栏 `FlashWindowEx` 与托盘红点改造：确立了 `deliver_os_notification` 先调 `request_taskbar_attention` 再发 OS 原生弹窗的分层顺序。

## 五端对齐矩阵

| 端 | 处置方式 | 说明与验证依据 |
|---|---|---|
| Web | `platform-exempt` | 普通浏览器无系统托盘/菜单栏与原生 OS 通知宿主，沿用既有应用内提示；`DesktopNotificationPreferencesCard` 仅在 `isDesktopClient()` 下渲染，由前端单测与 Playwright 实渲染验证 Web 端不显示 |
| Desktop (macOS) | `native-sync` | 完整实现三档弹窗模式、顶部菜单栏「暂停桌面弹窗」勾选与双向同步、以及菜单栏未读红点（原子 `set_icon_with_as_template`）与 Dock 角标联动；由 Rust 跨平台单测 + macOS CI 编译/测试覆盖，并如实记录本机无 macOS 硬件的真机验收缺口 |
| Desktop (Windows) | `native-sync` | 完整实现三档弹窗模式、系统托盘「暂停桌面弹窗」勾选与双向同步、保留托盘红点与 `FlashWindowEx` 任务栏高亮；由 Rust 单测 + 本机隔离启动真实 Windows Desktop (`crewden-desktop.exe`) 实测 `通知` 与 `托盘` 覆盖 |
| iOS | `platform-exempt` | iOS 推送展示与横幅/角标策略由系统通知设置与 APNs 管理，无桌面托盘概念 |
| Node (macOS / Windows / Linux) | `platform-exempt` | Node 为后台执行守护进程，不承载桌面窗口、托盘或系统通知弹窗 |

## 架构总览

```mermaid
flowchart LR
  subgraph UI["Settings / General & Desktop"]
    Card["DesktopNotificationPreferencesCard\n(3-option radio: all / important / none)"]
  end

  subgraph Tray["System Tray / macOS Menu Bar"]
    Toggle["CheckMenuItem: 暂停桌面弹窗"]
    Icon["Tray / Menu Bar Icon\n(set_icon_with_as_template)"]
  end

  subgraph Host["Desktop Rust Host"]
    Prefs["notifications/preferences.rs\n(PersistedHostConfig + lock)"]
    Delivery["notifications/delivery.rs\ndeliver_os_notification()"]
    Tracker["taskbar_badge.rs\nAttentionTracker (Win + macOS)"]
    OS["OS Native Notification\n(macOS UNUserNotification / Win Toast)"]
  end

  Card -- "PUT /desktop/v1/notifications/preferences" --> Prefs
  Toggle -- "on_menu_event -> toggle_pause_notification_popups" --> Prefs
  Prefs -- "window.__CREWDEN_NOTIFICATION_PREFS__ + WINDOW_NOTIFICATIONS" --> Card
  Prefs -- "set_checked(mode == none)" --> Toggle
  Delivery -- "1. Always update status bar / badge / highlight" --> Tracker
  Tracker --> Icon
  Delivery -- "2. Check popup_mode.allows_os_popup(kind)" --> Prefs
  Delivery -- "3. Send only when allowed" --> OS
```

## 关键决策

### 1. 采用单一有效状态 `notification_popup_mode` + 归一化记忆字段 `last_active_notification_popup_mode`
- **理由**：设置页仅展示单一三选一（`all` / `important` / `none`），托盘「暂停桌面弹窗」勾选态严格等价于 `mode == none`。勾选暂停时保留暂停前的非静默档位，取消勾选时精准恢复。读取或恢复 `last_active_notification_popup_mode` 时强制归一化：`None` 一律回退为 `All`，确保手工编辑 `host-config.json` 也不会导致“取消暂停仍停在 `none`”。
- **拒绝备选**：独立布尔 `paused` + 独立三档 `mode` 会制造双开关冲突状态。

### 2. 「仅重要提醒弹窗（`important`）」精准放行 `mention` 与 `chat_permission`，过滤其余事件
- **理由**：`classification.rs` 与 `reads.rs` 中全部 5 类通知 `kind` 为 `human_message`、`message_completed`、`mention`、`chat_permission`、`join_request`。其中 `chat_permission` 直接阻塞 Agent 执行、`mention` 为显式点名，必须在 `important` 模式下保留弹窗；其余常规事件与未知 `kind` 默认按非重要处理（fail-quiet），但仍经 `request_taskbar_attention` 更新状态栏红点、未读角标、任务栏高亮与点击直达路由（其中零未读提醒账本沿用既有设计：主窗口未聚焦/最小化/隐藏时记录，窗口已聚焦时由应用内侧边栏提示承接）。
- **测试观测点对齐**：`#[cfg(test)] host.notification_center.record_delivered_notification(item.clone())` 移至 `popup_mode.allows_os_popup(&item.kind)` 判断之后、`os_notification_center_allowed` 之前，使默认 `All` 下既有测试全部兼容，同时新单测可直接断言 `Important`/`None` 抑制了 OS 弹窗但仍触发 `taskbar_attention`。

### 3. Windows 与 macOS 统一红点状态同步，macOS 使用 `TrayIcon::set_icon_with_as_template` 原子切换防闪动
- **理由**：Tauri 2.12.7 提供 `TrayIcon::set_icon_with_as_template(Some(img), is_template)`，可在 macOS 上一次原子更新图标与模板态（Windows 侧等价调用 `set_icon`），彻底消除两步调用在深色菜单栏下的黑图标闪动。
- **全路径闭合**：移除 `tray.rs` 中 `tray_dot_shown` 及图标同步的 `#[cfg(target_os = "windows")]` 门控，覆盖全部 7 处路径：
  1. `install_system_tray` 冷启动初始化（从 `show_tray_unread_dot()` 计算初始 `tray_dot_shown`、图标与 `is_template`，防 `--background` 启动先来未读后装托盘的状态漂移）；
  2. `ensure_main_window` 已有窗口唤醒分支；
  3. `ensure_main_window` 新建窗口分支；
  4. `WindowEvent::Focused(true)` 主窗聚焦清零分支；
  5. `apply_taskbar_attention_on_main_thread`（承载 `update_unread_badge`、`clear_unread_badge`、`request_taskbar_attention`、`dismiss_taskbar_attention`、`update_current_route`、`clear_session_navigation`）；
  6. `dispatch_taskbar_attention_update` 闭包捕获 `tray_icon` 与 `tray_dot_shown`；
  7. 托盘红点渲染纯函数 `render_tray_icon_for_platform(is_macos, show_dot)`：`(!is_macos)` 始终用 `TRAY_COLOR_PNG` + `is_template=false`（`show_dot` 时叠 `#F04438` 红点）；`is_macos && !show_dot` 用 `TRAY_TEMPLATE_PNG` + `is_template=true`；`is_macos && show_dot` 用 `TRAY_COLOR_PNG` 叠 `#F04438` 红点 + `is_template=false`。

### 4. 设置页卡片交互、双向同步与失败回滚契约
- **页面落点与控件形态**：`DesktopNotificationPreferencesCard` 放在 `GeneralSettingsPage` 中 **`DisplayPreferencesCard` 之后、网络代理卡片之前**（仅 `isDesktopClient()` 渲染）。使用无障碍 3 选 1 单选组（`role="radiogroup"`），每项含标题与一行简明说明：
  - **全部新消息弹窗** — 收到新消息、`@提及`、工具权限审批和加入申请时均弹出桌面通知。
  - **仅重要提醒弹窗** — 仅 `@提及` 与待处理工具权限审批弹出桌面通知，普通消息只在状态栏与图标提示。
  - **关闭桌面弹窗（仅状态栏与图标提醒）** — 不弹出系统横幅或弹窗，保留托盘/菜单栏红点、角标与任务栏提醒。
  - 底部附一行柔和说明：「横幅样式与系统专注模式同时受操作系统通知设置控制。」
- **跨挂载双向实时同步**：
  - 宿主每次变更后通过 `ui_bridge.notification_preferences_changed(mode)` 在主线程：(a) 更新托盘 `pause_notifications.set_checked(mode == None)`；(b) 向主 WebView 执行 `window.__CREWDEN_NOTIFICATION_PREFS__={popup_mode,popups_paused}; window.dispatchEvent(new CustomEvent('crewden:desktop-notification-preferences', { detail: ... }));`。
  - 前端 `desktop-notification-preferences.ts` 读取优先级为 `window.__CREWDEN_NOTIFICATION_PREFS__` → `window.__CREWDEN_DESKTOP__.notificationPopupMode` → `'all'`，模块加载即注册全局 `window.addEventListener(desktopWindowEvents.notifications, ...)`，并在卡片挂载时拉取一次 `GET /desktop/v1/context` 做变更代次守卫水合（类似 `desktop-display-zoom.ts`，确保在 `/chat` 页操作托盘暂停后再切进 `/settings/general` 绝不看到陈旧状态）。
- **保存中 / 失败回滚**：
  - 设置页点击选项后进入保存态（禁用并发重复提交），成功更新缓存，失败时恢复上一生效值并在卡片内显示行内错误提示；
  - 托盘点击「暂停桌面弹窗」若落盘失败，显式调 `pause_notifications.set_checked(actual_paused)` 回滚原生勾选态并记录脱敏日志 + 弹出错误提示框（对齐 `execute_tray_login_toggle`）；
  - 托盘菜单项初始文案在 `install_system_tray` 中根据 `coord.locale` 初始化，并在 `set_locale` 时同步更新中英文文案。
- **旧壳优雅降级**：若 `!getDesktopCapability('notificationPreferences')` 或 `PUT /desktop/v1/notifications/preferences` 返回 `404`/`405`，卡片切换为只读升级提示（提示安装新版 Crewden Desktop 安装包以启用应用内桌面通知模式设置），不呈现假保存或未捕获报错。

### 5. `desktop-shell-protocol.json` 能力登记与壳协议同步
- 将 `notificationPreferences` 加入 `optional_capabilities`（`operations: ["notificationUpdatePrefs"]`，`min_shell_protocol: { "desktop-darwin-arm64": 17, "desktop-win32-x64": 18 }`），递增双端 `shell_protocol`（macOS `16 -> 17`、Windows `17 -> 18`），经 `scripts/generate-desktop-http.ts` 重新生成 `contract_fingerprint` 与 Rust 契约文件，同步 `node-update.ts`、`apps/desktop/src/updater/tests.rs` 与 `tests/unit/test_desktop_packaging.py`。

## 接口与数据流

### 1. 本机持久化结构（`PersistedHostConfig`）

```rust
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub enum DesktopNotificationPopupMode {
    #[default]
    All,
    Important,
    None,
}
```

- `notification_popup_mode: DesktopNotificationPopupMode`（`#[serde(default)]` → `All`）
- `last_active_notification_popup_mode: DesktopNotificationPopupMode`（`#[serde(default)]` → `All`；读写均经 `normalize_last_active()` 保证仅为 `All | Important`）

### 2. 本地 HTTP 与 Boot / Window Event 契约

- **`window.__CREWDEN_DESKTOP__`（`desktopBootPayload`）**：
  - `capabilities.notificationPreferences?: boolean`
  - `notificationPopupMode?: 'all' | 'important' | 'none'`
- **`GET /desktop/v1/context`**：新增 `notification_popup_mode?: 'all' | 'important' | 'none'`
- **`PUT /desktop/v1/notifications/preferences`**（鉴权经 `verify_capability_guard`）：
  - Request body：`{ popup_mode: 'all' | 'important' | 'none' }`（严格必填且仅接受枚举三值，非法或缺失返回 `400`；托盘右键菜单直接调用宿主 Rust 函数 `toggle_pause_notification_popups(&state)`，不在 HTTP 层引入语义重叠的 `toggle_pause` 字段）
  - Response：`{ popup_mode: 'all' | 'important' | 'none', popups_paused: boolean }`
- **Window Event（`packages/product-contracts/src/window-bridge.ts`）**：
  - `desktopWindowEvents.notifications = 'crewden:desktop-notification-preferences'`（Rust 常量 `desktop_http::WINDOW_NOTIFICATIONS`），payload `{ popup_mode, popups_paused }`，同步写入 `window.__CREWDEN_NOTIFICATION_PREFS__`。

### 3. 主流程时序

```mermaid
sequenceDiagram
  participant Stream as WS /im/ws/user
  participant Delivery as deliver_os_notification
  participant UI as TauriUiCoordinator
  participant Prefs as HostSharedState.host_config
  participant OS as macOS / Windows OS Notify

  Stream->>Delivery: eligible DesktopNotificationRecord(kind, route)
  Delivery->>UI: request_taskbar_attention(route, zero_unread, meta)
  UI->>UI: AttentionTracker -> Win taskbar/tray dot & macOS menu bar dot (atomic)
  Delivery->>Prefs: read notification_popup_mode
  alt mode.allows_os_popup(item.kind) && os_notification_center_allowed
    Delivery->>OS: send_native_notification / send_native_toast
  else suppressed by mode (important / none)
    Delivery-->>Delivery: skip OS popup (keep badge, dots, tooltip & click target)
  end
```

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 编组 1：全链路代码、契约、前端体验与原生桌面验收 | 三档过滤正确性、托盘/设置页双向与跨挂载同步、macOS/Windows 原子红点与清零恢复、`shell_protocol` 与 `window-bridge` 契约闭合、设置页视觉/交互/旧壳降级/Web 隐藏、Canonical Spec 增量对齐、Windows 原生 `通知`/`托盘` 实测 | `change-code-review`（含 `corrected-delta`）+ `frontend-experience-review` + `product-journey-review`（Gate 4 合并执行） | 完整 diff + `cargo test --manifest-path apps/desktop/Cargo.toml` + 前端 Vitest + `pnpm run check:client-contracts` + `pnpm --filter im-frontend build` + Playwright 实渲染并录制 `/settings/general` 关键旅程 MP4 + 本机隔离启动真实 Windows `crewden-desktop.exe` 验证原生 `通知`/`托盘` 行为（macOS 原生桌面真机缺口如实记入验收表） |

**关键旅程录屏**：需要录制。录制范围：WebView 桌面视口（1280×840）下的 `/settings/general` 完整旅程——展示「桌面通知」卡片三档切换、模拟托盘事件 `crewden:desktop-notification-preferences` 驱动的实时同步与切页再入保鲜、旧版桌面壳降级提示以及普通浏览器 Web 模式隐藏验证；产出的 MP4 录屏自看后随最终交付交 owner。原生 OS 系统托盘与 Windows Toast 行为按 `journey-recording.md` 通过 Windows 原生桌面实测证据与 `review.md` 桌面验收表呈现。

## 契约层增量 (delta-spec)

- **Desktop Client (`docs/specs/im/desktop-client.md` & `docs/specs/im/spec.md`)**：
  - 更新 `Requirement: Desktop 主窗口保持既有 IM 业务权限、原生通知直达与按服务及账号隔离` → `Scenario: 主窗口完整承载既有 IM 业务并支持原生通知直达` 的两条子句：
    1. **投递与状态栏子句（原 line 119）**：补充三档本机桌面通知弹窗模式（默认「全部新消息弹窗」、可选「仅重要提醒弹窗」仅放行 `@提及` 与待处理工具权限审批、「关闭桌面弹窗」彻底不弹横幅仅保留状态栏与图标提醒），按本机持久化、不补弹历史通知；系统托盘与 macOS 菜单栏新增「暂停桌面弹窗」勾选并与「设置 → 通用与桌面」双向实时同步（取消暂停恢复先前的非静默档位）；macOS 顶部菜单栏图标在存在未读消息或未聚焦后台零未读提醒时原子切换为带未读红点的彩色品牌图标；旧版桌面壳未声明通知能力时在设置页优雅提示升级。
    2. **清零与撤回子句（原 line 120）**：同步扩展已读归零、权限结案、会话隐藏与退登/切服时的回收范围，明确包含 **macOS 顶部菜单栏图标恢复为原生单色模板图标**（与 macOS Dock 数字角标、Windows 任务栏高亮与系统托盘小红点同步归零）。
  - 同步更新 `docs/specs/im/spec.md` 中 Desktop Client 摘要行与对齐版本号（`> 对齐: feat-1279`）。
- **Web Chat UX / iOS / Gateway**：`no spec delta`。

## 风险与回退

- **风险 1（macOS 菜单栏图标切换闪动或冷启动状态漂移）**：使用 Tauri 2.12.7 `TrayIcon::set_icon_with_as_template` 原子更新，并在 `install_system_tray` 与全部 6 处状态变化点统一通过 `tray_dot_shown` 去重同步。
- **风险 2（切页期间错过托盘变更事件）**：宿主同时写 `window.__CREWDEN_NOTIFICATION_PREFS__` 与发自定义事件，前端卡片挂载时再从 `GET /desktop/v1/context` 做代次守卫水合。
- **风险 3（旧版桌面壳与新版 UI 混跑）**：`capabilities.notificationPreferences` 门控 + `404`/`405` 降级提示。
- **回退方案**：新增配置字段全部带 `#[serde(default)]`，回退 PR 即可恢复全弹窗行为且不破坏已有 `host-config.json`。

## 一次性部署迁移

无。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| Windows Desktop 隔离宿主（含本地 WebView2 与系统托盘） | `apps\desktop\target\debug\crewden-desktop.exe --isolated-root <tmp_root> --stop` | 先构建前端与 Rust 宿主：`pnpm --filter im-frontend build` 与 `$env:PATH="$env:USERPROFILE\.cargo\bin;$env:PATH"; cargo build --manifest-path apps/desktop/Cargo.toml`，再隔离启动：`apps\desktop\target\debug\crewden-desktop.exe --isolated-root <tmp_root> --dev-repo-root <worktree_root>` | 检查 `<tmp_root>\desktop\host-state.json` 出现 `port` 与 `reload_token`，请求 `GET http://127.0.0.1:<port>/desktop/internal/status`（携带 `x-crewden-reload-token`）返回 HTTP 200 |
| 前端 Vite 开发预览（用于 Playwright `/settings/general` 录屏与视觉走查） | 终止启动进程（`Stop-Process -Id <pid>`） | `pnpm --filter im-frontend dev -- --host 127.0.0.1 --port <free_port>` | `GET http://127.0.0.1:<free_port>/settings/general` 返回 HTTP 200 |

**Review 驱动方式**：
1. 自动化与契约：`pnpm run check:client-contracts`、`pnpm build`、`pnpm typecheck`、`cargo test --manifest-path apps/desktop/Cargo.toml`、`pnpm --filter im-frontend test -- src/features/settings/general/ src/features/settings/account/desktop-notification-preferences.test.tsx`、`python -m pytest tests/unit/test_desktop_packaging.py`。
2. Windows 原生桌面验收（`通知` / `托盘`）：使用上表隔离启动的 `crewden-desktop.exe`，进入主窗口 `/settings/general` 与系统托盘右键菜单实测「暂停桌面弹窗」双向同步、三档模式切换持久化，并通过隔离本地回环状态验证抑制 Toast 同时保留托盘红点/任务栏高亮；结束后执行 `--stop` 并清理 `<tmp_root>`。
3. 前端体验与录屏：基于 Playwright 实渲染 `/settings/general`（1280×840）走查三档单选、托盘事件同步、旧壳降级与 Web 隐藏并产出 MP4。

**验收前置**：无外部 API 凭据前置；本机为 Windows 10/11 环境，macOS 原生菜单栏真机验收在桌面验收表中如实标明 `缺口`（待 macOS 真机/CI 补验）。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | Desktop 三档通知弹窗模式、托盘快捷暂停与 macOS 菜单栏未读红点 | 无 | 1 | `packages/product-contracts`、`scripts/generate-desktop-http.ts`、`apps/desktop`、`src/IM/frontend`、`docs/specs/im`、`tests/unit/test_desktop_packaging.py` | `[reviewer]` 1) 三档模式（全部 / 仅重要 / 关闭弹窗）过滤行为与状态栏/角标/高亮/直达路由完全符合 `spec.md`；2) 托盘/菜单栏「暂停桌面弹窗」无损恢复先前档位、持久化失败回滚且与设置页（含切页重进）双向同步；3) macOS 菜单栏红点经原子 `set_icon_with_as_template` 切换并在 7 处状态路径完整闭合；4) Web 端隐藏且旧壳优雅降级；5) Canonical Spec（含 line 119 投递与 line 120 撤回子句）同步准确；6) 具备 Windows 原生桌面实测证据与 `/settings/general` 关键旅程录屏。<br>`[worker]` 1) `pnpm run check:client-contracts`、`pnpm build`、`pnpm typecheck` 通过；2) `cargo test --manifest-path apps/desktop/Cargo.toml` 全部通过；3) 前端 Vitest 与 `pnpm --filter im-frontend build` 通过；4) `test_desktop_packaging.py` 与全部治理脚本（`change_unit_ids`、`check_platform_parity`、`check_desktop_acceptance`、`check_source_size`、`docs_check`）通过。 |
