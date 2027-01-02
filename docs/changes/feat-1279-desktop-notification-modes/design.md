# feat-1279: Desktop 桌面通知弹窗模式与状态栏提醒 — 技术方案

> 对齐: spec.md v1

## Changelog

## 现状分析

### 涉及范围

- **共享契约与代码生成**：
  - `packages/product-contracts/src/desktop-local-wire.ts`（`desktopBootPayload`、`desktopShellCapabilities`、新增 `desktopNotificationPopupMode`）
  - `packages/product-contracts/src/desktop-http.ts`（`context` 响应字段、新增 `PUT /desktop/v1/notifications/preferences` 路由与窗口同步事件）
  - `packages/product-contracts/src/desktop-shell-protocol.json` & `packages/product-contracts/src/node-update.ts`（新增可选能力 `notificationPreferences` 并按指纹守卫递增双端 `shell_protocol`）
  - `scripts/generate-desktop-http.ts` → 自动生成 `apps/desktop/src/generated_desktop_http.rs` 与 `apps/desktop/src/generated_desktop_local.rs`
- **Desktop 宿主（Rust / Tauri）**：
  - `apps/desktop/src/config/workspace.rs`（`PersistedHostConfig` 新增本机通知弹窗模式与最近非静默档位）
  - `apps/desktop/src/notifications/preferences.rs`（新增：三档模式定义、事件类型过滤纯函数、持久化/热更新逻辑）
  - `apps/desktop/src/notifications/delivery.rs`（在 `request_taskbar_attention` 之后、OS 原生弹窗调用之前执行弹窗策略过滤）
  - `apps/desktop/src/notifications/ui.rs`（`DesktopUiBridge` 新增 `notification_preferences_changed` 回调与 `NoopUiBridge` 测试观测状态）
  - `apps/desktop/src/taskbar_badge.rs`（将托盘未读红点渲染函数扩展为跨平台 `render_tray_icon_rgba` / 保持 Windows 兼容入口并支持 macOS 菜单栏红点）
  - `apps/desktop/src/tray.rs`（Windows + macOS 统一同步托盘/菜单栏红点状态、macOS 切换 `set_icon_as_template(false/true)`、托盘菜单新增「暂停桌面弹窗」`CheckMenuItem` 及双向同步）
  - `apps/desktop/src/host_server.rs`、`host_server/boot_context.rs`、`host_server/diagnostics.rs`、`host_server/host_control.rs`、`host_server/startup.rs`、`lib.rs`（挂载路由、注入 boot/context 初始态、启动时同步托盘勾选状态）
- **Web/Desktop 前端**：
  - `src/IM/frontend/src/desktop/desktop-api.ts`、`desktop-context.ts`、`desktop-notification-preferences.ts`（新增本机状态订阅、窗口事件监听与乐观/回滚保存）
  - `src/IM/frontend/src/features/settings/account/desktop-notification-preferences.tsx`（新增「桌面通知」三档设置卡片与旧壳降级提示）
  - `src/IM/frontend/src/features/settings/general/general-settings-page.tsx`（在 Desktop 模式下挂载通知卡片）
  - `src/IM/frontend/src/i18n/zh.json`、`en.json`
- **长青契约**：
  - `docs/specs/im/desktop-client.md`、`docs/specs/im/spec.md`

### 既有约束

- **依赖边界**：`apps/desktop` 仅通过生成的契约与本地 HTTP 与前端通信，不直接耦合 IM 服务端业务数据库。
- **壳协议指纹守卫**：修改 `desktop-http.ts` / `desktop-local-wire.ts` 后必须通过 `scripts/generate-desktop-http.ts` 同步 `desktop-shell-protocol.json` 及其 `contract_fingerprint`，同步更新 `apps/desktop/src/updater/tests.rs` 与 `tests/unit/test_desktop_packaging.py` 的预期协议版本，保证 `pnpm run check:client-contracts` 通过。
- **跨平台编译安全**：`apps/desktop/src/tray.rs` 与 `taskbar_badge.rs` 必须在 macOS (`darwin-arm64`) 与 Windows (`win32-x64`) 双目标均无编译警告/错误，纯逻辑状态机与渲染函数保持全平台无条件编译以支持跨平台单测。
- **文件行数约束**：新增生产源码文件严格 ≤ 800 行，新增测试文件严格 ≤ 400 行。
- **桌面原生验收约束**：改动触及 `notifications/delivery.rs` 与 `tray.rs`（命中 `check_desktop_acceptance.py` 的「通知」与「托盘」操作），`review.md` 必须如实提供 `macOS WKWebView` 与 `Windows WebView2` 的原生验收表。

### 可复用能力

- **`WindowsTaskbarAttentionTracker`（`apps/desktop/src/taskbar_badge.rs`）**：**直接复用**。它已在全平台（含 macOS）无条件运行，统一追踪 `last_unread` 与 `ZeroUnreadAlertLedger`（静音 `@提及`、待决权限审批、加入申请），其 `show_tray_unread_dot()` 精确反映“存在未读或未清零的零未读提醒”，可直接驱动 macOS 菜单栏红点与 Windows 托盘红点。
- **`render_windows_tray_icon_rgba`（`apps/desktop/src/taskbar_badge.rs`）**：**复用并通用化**。其 4×4 超采样抗锯齿 `#F04438` 红点 + 白色描边合成算法可直接用于 macOS 菜单栏有未读时的彩色品牌图标（`TRAY_COLOR_PNG`）合成。
- **`display_zoom.rs` 持久化与窗口同步模式**：**直接复用同构设计**。`HostSharedState` 持独立序列化锁 + `write_private_json` 先落盘后提交内存 + `ui_bridge` 广播 `window.dispatchEvent(new CustomEvent(...))` + 启动时注入 `window.__CREWDEN_DESKTOP__`。
- **现有设置页卡片样式（`settings-card settings-section` / `settings-surfaces.css`）**：**直接复用**，保持与「显示与缩放」「网络代理」「右侧工作台与浏览器」视觉一致。

### 相关历史

- `feat-1158`（桌面端界面缩放）：确立了 `PersistedHostConfig` + `boot_context` + `PUT /desktop/v1/display/preferences` + `window` 事件双向同步的本机偏好范式。
- `bugfix-1175` / `feat-1206` / `feat-1245`：确立了 `desktop-shell-protocol.json` 的 `optional_capabilities` 声明与旧壳降级守卫机制。
- Windows 任务栏 `FlashWindowEx` 与托盘红点改造：确立了 `deliver_os_notification` 中先调用 `request_taskbar_attention` 再发 OS 原生弹窗的分层顺序，使本 unit 可以干净地在两步之间插入弹窗过滤策略。

## 五端对齐矩阵

| 端 | 处置方式 | 说明与验证依据 |
|---|---|---|
| Web | `platform-exempt` | 普通浏览器无系统托盘/菜单栏与原生 OS 通知宿主，沿用既有应用内提示；`DesktopNotificationPreferencesCard` 仅在 `isDesktopClient()` 下渲染，由前端单测验证 Web 端不显示 |
| Desktop (macOS) | `native-sync` | 完整实现三档弹窗模式、顶部菜单栏「暂停桌面弹窗」勾选与双向同步、以及菜单栏未读红点与 Dock 角标联动；由 Rust 跨平台单测 + macOS CI 编译/测试覆盖 |
| Desktop (Windows) | `native-sync` | 完整实现三档弹窗模式、系统托盘「暂停桌面弹窗」勾选与双向同步、保留托盘红点与 `FlashWindowEx` 任务栏高亮；由 Rust 单测 + Windows 本地构建/测试与 Windows CI 覆盖 |
| iOS | `platform-exempt` | iOS 推送展示与横幅/角标策略由系统通知设置与 APNs 管理，无桌面托盘概念，不引入冗余端内弹窗开关 |
| Node (macOS / Windows / Linux) | `platform-exempt` | Node 为后台执行守护进程，不承载桌面窗口、托盘或系统通知弹窗 |

## 架构总览

```mermaid
flowchart LR
  subgraph UI["Settings / General & Desktop"]
    Card["DesktopNotificationPreferencesCard\n(all / important / none)"]
  end

  subgraph Tray["System Tray / macOS Menu Bar"]
    Toggle["CheckMenuItem: 暂停桌面弹窗"]
    Icon["Tray / Menu Bar Icon\n(Win red dot / macOS template <-> color+red dot)"]
  end

  subgraph Host["Desktop Rust Host"]
    Prefs["notifications/preferences.rs\n(PersistedHostConfig + mutex)"]
    Delivery["notifications/delivery.rs\ndeliver_os_notification()"]
    Tracker["taskbar_badge.rs\nAttentionTracker (Win + macOS)"]
    OS["OS Native Notification\n(macOS UNUserNotification / Win Toast)"]
  end

  Card -- "PUT /desktop/v1/notifications/preferences" --> Prefs
  Toggle -- "on_menu_event(toggle_pause_notifications)" --> Prefs
  Prefs -- "WINDOW_NOTIFICATIONS event" --> Card
  Prefs -- "set_checked(mode == none)" --> Toggle
  Delivery -- "1. Always update status bar / badge / highlight" --> Tracker
  Tracker --> Icon
  Delivery -- "2. Check popup_mode.allows_os_popup(kind)" --> Prefs
  Delivery -- "3. Send only when allowed" --> OS
```

改动前后核心变化：
- **改动前**：`deliver_os_notification` 总是无条件向 OS 提交横幅/Toast；macOS 顶部菜单栏图标始终为静态单色模板图标；设置页与托盘无通知弹窗控制项。
- **改动后**：`deliver_os_notification` 始终先更新 `request_taskbar_attention`（托盘/菜单栏红点、任务栏高亮、点击直达路由），再按本机 `notification_popup_mode` 决定是否投递 OS 弹窗；Windows 与 macOS 均统一同步状态栏红点图标，且设置页与托盘菜单双向实时联动。

## 关键决策

### 1. 采用单一有效状态 `notification_popup_mode` + 记忆字段 `last_active_notification_popup_mode`，不设互相冲突的双开关
- **理由**：设置页只有一份三选一（`all` / `important` / `none`），心智最清晰；托盘菜单的「暂停桌面弹窗」勾选态严格等价于 `mode == none`。勾选暂停时记住暂停前的非静默档位（`all` 或 `important`），取消勾选时精准恢复原档位，避免“开完会取消暂停却把用户的 `important` 重置为 `all`”。
- **拒绝备选**：独立布尔 `paused` + 独立三档 `mode` 会导致设置页出现“既选了 `none` 又没勾 `paused`”或“选了 `all` 却因 `paused=true` 静默”的困惑状态。

### 2. 「仅重要提醒弹窗（`important`）」精准放行 `mention` 与 `chat_permission`，过滤 `human_message`、`message_completed` 与 `join_request`
- **理由**：在 `classification.rs` 中，全部 5 类通知 `kind` 为 `human_message`、`message_completed`、`mention`、`chat_permission`、`join_request`（见 `UserNotificationKindContract` 与 `JoinRequestTracker`）。其中 `chat_permission` 会直接阻塞 Agent 执行等待主人放行，`mention` 代表有人在会话中显式点名自己；二者属于必须及时知晓的高优中断，其余常规对话、助手回复和入队申请在 `important` 模式下静默转为状态栏红点与未读角标即可。未知 `kind` 默认按非重要处理（fail-quiet，不制造意外弹窗）。

### 3. macOS 菜单栏有未读时切换为「彩色品牌图标 + `#F04438` 红点（`icon_as_template(false)`）」，清零后恢复原生单色模板图标（`icon_as_template(true)`）
- **理由**：macOS 对 `icon_as_template(true)` 的图像会忽略 RGB 色彩、一律渲染成系统单色，无法呈现醒目红点；而若仅将黑色单色图标取消 template 并在深色菜单栏显示，图标本体会融入黑底看不清。Crewden 的彩色品牌图标（`TRAY_COLOR_PNG`，淡奶油圆角底 + 紫色气泡）在浅色与深色 macOS 菜单栏上均具备极高对比度，叠加 `#F04438` 抗锯齿红点与白色描边后既与 Windows 托盘红点视觉统一，又能产生清晰的“静默单色 ↔ 有未读亮色红点”状态跃迁。清零后立即切回 `TRAY_TEMPLATE_PNG` + `set_icon_as_template(true)`。
- **风险与验证**：Tauri 2 的 `TrayIcon::set_icon` + `set_icon_as_template` 在主线程执行，切换仅在 `show_dot` 布尔状态实际翻转时触发（由 `tray_dot_shown` 去重），零性能抖动。

### 4. 通过 `optional_capabilities.notificationPreferences` 声明能力并按守卫同步 `desktop-shell-protocol.json`
- **理由**：严格遵循 `bugfix-1175` 的壳协议指纹守卫——新增 `/desktop/v1/notifications/preferences` 路由与 boot/context 字段时，将 `notificationPreferences` 登记入 `desktop-shell-protocol.json` 的 `optional_capabilities` 并递增双端 `shell_protocol`（macOS `16 -> 17`，Windows `17 -> 18`），同时前端读取 `getDesktopCapability('notificationPreferences')` 在旧壳下展示升级提示而不发 404 请求。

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

`PersistedHostConfig` 新增两个向后兼容字段（均有 `#[serde(default)]`，老配置文件反序列化零报错）：
- `notification_popup_mode: DesktopNotificationPopupMode`（默认 `All`）
- `last_active_notification_popup_mode: DesktopNotificationPopupMode`（默认 `All`；持久化时始终归一化为 `All` 或 `Important`，绝不存 `None`）

纯过滤函数：
```rust
impl DesktopNotificationPopupMode {
    pub fn allows_os_popup(self, kind: &str) -> bool {
        match self {
            Self::All => true,
            Self::Important => matches!(kind, "mention" | "chat_permission"),
            Self::None => false,
        }
    }
}
```

### 2. 本地 HTTP 与 Boot / Window Event 契约

- **`window.__CREWDEN_DESKTOP__`（`desktopBootPayload`）**：
  - `capabilities.notificationPreferences?: boolean`（新壳返回 `true`）
  - `notificationPopupMode?: 'all' | 'important' | 'none'`
- **`GET /desktop/v1/context`**：新增 `notification_popup_mode?: 'all' | 'important' | 'none'`
- **`PUT /desktop/v1/notifications/preferences`**（鉴权同 `displayUpdatePrefs`，经 `verify_capability_guard`）：
  - Request body: `{ popup_mode?: 'all' | 'important' | 'none', toggle_pause?: boolean }`（至少提供一项；无效值返回 `400`）
  - Response: `{ popup_mode: 'all' | 'important' | 'none', popups_paused: boolean }`
- **Window Event**：`desktopWindowEvents.notifications = 'crewden:desktop-notification-preferences'`，detail 为 `{ popup_mode, popups_paused }`；宿主持久化成功后通过 `DesktopUiBridge::notification_preferences_changed` 同时更新托盘 `CheckMenuItem` 与主 WebView 事件。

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
  UI->>UI: Update AttentionTracker -> Win taskbar/tray dot & macOS menu bar dot
  Delivery->>Prefs: read notification_popup_mode
  alt mode.allows_os_popup(item.kind) && os_notification_center_allowed
    Delivery->>OS: send_native_notification / send_native_toast
  else suppressed by mode (important / none)
    Delivery-->>Delivery: skip OS popup (keep badge, dots & click target)
  end
```

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 编组 1：全链路代码、契约与跨端体验审查 | 三档过滤正确性、托盘/设置页双向状态一致性、macOS/Windows 托盘图标与红点切换无竞态、`shell_protocol` 契约同步、设置页信息组织与旧壳降级体验、Canonical Spec 增量对齐 | `change-code-review`（含 `corrected-delta`）+ `frontend-experience-review` + `product-journey-review`（Gate 4 合并执行） | 完整 diff + `cargo test`（Rust 全量通知/托盘/宿主单测）+ 前端 Vitest（含设置卡片、Web 排除、旧壳降级、双向事件同步）+ `pnpm run check:client-contracts` + `pnpm --filter im-frontend build` + 浏览器实渲染检查设置页视觉与交互；Windows 侧如实记录原生桌面验证结果与 macOS 硬件限制 |

**关键旅程录屏**：不录。依据：本次在现有「设置 → 通用与桌面」内新增单张配置卡片及系统托盘原生菜单/图标状态，无新建复杂多步页面流；将在 Gate 4 结合前端实渲染检查与 Rust/Vitest 自动化验证覆盖全部状态。

## 契约层增量 (delta-spec)

- **Desktop Client (`docs/specs/im/desktop-client.md` & `docs/specs/im/spec.md`)**：
  - 在 `Requirement: Desktop 主窗口保持既有 IM 业务权限、原生通知直达与按服务及账号隔离` 中补充：
    - Desktop 支持三档本机桌面通知弹窗模式（默认「全部新消息弹窗」、可选「仅重要提醒弹窗」仅放行 `@提及` 与待处理工具权限审批、以及「关闭桌面弹窗」仅保留状态栏与图标提醒），按本机持久化且切回时不补弹历史通知；
    - 系统托盘与 macOS 菜单栏提供「暂停桌面弹窗」快捷勾选并与「设置 → 通用与桌面」双向实时同步（取消暂停恢复先前的非静默档位）；
    - macOS 顶部菜单栏图标在存在未读消息或后台零未读提醒时切换为带未读红点的彩色品牌图标，在未读与待处理提醒清零或退登/切服后恢复为原生单色模板图标；
    - 未声明 `capabilities.notificationPreferences` 的旧版桌面壳上设置卡片优雅提示升级安装包。
- **Web Chat UX / iOS / Gateway**：`no spec delta`（普通浏览器端、iOS 端与 Node Gateway 行为保持不变）。

## 风险与回退

- **风险 1（macOS 菜单栏图标在未读/静默切换时闪烁或模板态错位）**：仅在 `tray_dot_shown` 状态变化时调用 `set_icon` 与 `set_icon_as_template`，且恢复单色时先切图标再设 `set_icon_as_template(true)`，点亮红点时先设 `set_icon_as_template(false)` 再设彩色红点图，确保状态原子一致。
- **风险 2（旧版桌面壳与新版 UI 混跑）**：通过 `capabilities.notificationPreferences` 门控 + 404/405 兜底，旧壳不会报错或卡死。
- **回退方案**：本改动字段全部向后兼容（`#[serde(default)]`），回退 PR 即可恢复旧版全弹窗行为，不影响存量 `host-config.json`。

## 一次性部署迁移

无。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 无常驻服务 | — | — | — |

**Review 驱动方式**：
- 桌面宿主与协议：`cargo test --manifest-path apps/desktop/Cargo.toml`、`pnpm run check:client-contracts`、`python -m pytest tests/unit/test_desktop_packaging.py`
- 前端设置页与交互：`pnpm --filter im-frontend test -- src/features/settings/general/ src/features/settings/account/desktop-notification-preferences.test.tsx`、`pnpm --filter im-frontend build`
- 治理与桌面验收：`python scripts/change_unit_ids.py check`、`python scripts/check_platform_parity.py`、`python scripts/check_desktop_acceptance.py`、`python scripts/check_source_size.py`、`python scripts/docs_check.py`

**验收前置**：无外部凭据前置；本机为 Windows 10/11 环境，macOS 原生菜单栏真机视觉走查依赖 macOS 硬件/CI，如实记入桌面原生验收表。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | Desktop 三档通知弹窗模式、托盘快捷暂停与 macOS 菜单栏未读红点 | 无 | 1 | `packages/product-contracts`、`scripts/generate-desktop-http.ts`、`apps/desktop`、`src/IM/frontend`、`docs/specs/im`、`tests/unit/test_desktop_packaging.py` | `[reviewer]` 1) 三档模式（全部 / 仅重要 / 关闭弹窗）过滤行为与状态栏/角标/高亮/直达路由完全符合 `spec.md`；2) 托盘/菜单栏「暂停桌面弹窗」无损恢复先前档位并与设置页双向同步；3) macOS 菜单栏红点与清零恢复模板图标逻辑闭合；4) Web 端隐藏且旧壳优雅降级；5) Canonical Spec 同步准确。<br>`[worker]` 1) `pnpm run check:client-contracts`、`pnpm build`、`pnpm typecheck` 通过；2) `cargo test --manifest-path apps/desktop/Cargo.toml` 全部通过（覆盖三档过滤、持久化、托盘暂停恢复、macOS/Windows 红点渲染与状态迁移）；3) 前端 Vitest 与 `pnpm --filter im-frontend build` 通过；4) `test_desktop_packaging.py` 与全部治理脚本通过。 |
