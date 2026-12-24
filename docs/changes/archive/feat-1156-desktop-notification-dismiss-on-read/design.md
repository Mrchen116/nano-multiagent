# feat-1156: 桌面端已读后自动清除系统通知中心残留横幅 — 技术方案

> 对齐: spec.md v1

## Changelog

- 2026-12-24 (M1): 修复 Gate 4 `F1`/`F3` — 普通未读归零与重连对账在用户仍为活跃成员时不误清待处理工具权限审批横幅（Windows 为权限审批拆出独立 `p-` 分组，支持 O(1) `RemoveGroupedTagWithId` 且与消息 `c-` 分组解耦；退群 `is_member: false` / 解散仍全清），并改用 RFC 3986 路径百分号解码保留 `+`/`&`。

## 现状分析

### 涉及范围

- `apps/desktop/src/notifications.rs`：常驻 `/im/ws/user` 通知与角标守护进程主循环（当前 724 行），负责处理 `conversation.read`、`conversation.updated`、`conversation.preference_updated`、`message.receipts_changed`、`conversation.deleted`、`conversation.membership_changed`、`message.created`、`message.completed`、`message.discarded`、`permission.request`、`team.join_requests_changed` 及 `sync_conversations_and_cursor`。本次新增处理 `permission.submitted`、`permission.resolved`、`relay.failed`，并在 `message.completed` / `message.discarded` / `conversation.read` / `conversation.updated` / `sync_conversations_and_cursor` / `sync_join_requests` 中派发精准撤回。
- `apps/desktop/src/notifications/delivery.rs`：构造 `crewden-desktop://open?notification_scope=<sha256>&route=<target_route>` 链接、调度平台原生投递与 `clear_stale_notifications`。本次新增统一 OS 通知中心访问守卫 `os_notification_center_allowed` 与 `dismiss_notifications(host, active, filter)`，并将 `kind` 与 `request_id` 透传至双端投递入口。
- `apps/desktop/src/notifications/classification.rs`：`DesktopNotificationRecord` 与事件分类（生成 `/chat/<cid>`、`/chat/<cid>?thread=<root>` 与 `/chat?join_requests=1` 路由）。本次在 `DesktopNotificationRecord` 新增 `pub request_id: Option<String>`，并在 `notification_hint` 与 legacy 两条分类路径补齐 `request_id` 提取。
- `apps/desktop/src/notifications/unread.rs`：`NotificationCenterState`，维护各会话未读数、静音与只读观察态，并在 `replace_conversations` / `upsert_conversation` 中汇总系统角标。
- `apps/desktop/src/notifications/reads.rs`：`JoinRequestTracker` 与 `sync_join_requests`，轮询/同步管理员待审加入申请；当待审数为 0 时触发 `DismissFilter::JoinRequests`。
- `apps/desktop/src/notifications/macos_notify.rs`：macOS `NSUserNotificationCenter` 投递、点击唤醒、按 `notification_scope` 清理陈旧通知，以及按 `DismissFilter` 选择性移除已投递通知。
- `apps/desktop/src/notifications/windows_notify.rs` 与 `apps/desktop/src/notifications/toast.rs`：Windows WinRT `ToastNotification` / `ToastNotificationManager::History` 投递（写入 `Group` + 含进程启动随机前缀的 `Tag`）、XML 转义与按 `DismissFilter` 选择性移除。
- 新增内聚子模块 `apps/desktop/src/notifications/dismiss.rs`：承载跨平台纯逻辑撤回谓词（`DismissFilter`、`ConversationUnreadSnapshot`）、基于 `url::Url` 的路由解析与百分号解码、Windows `Group`/`Tag` 编解码与跨平台单元测试，避免 `notifications.rs` 超过 800 行源码红线。

### 既有约束

- **隔离宿主与正式应用通知中心保护**：`delivery.rs` 统一执行 `os_notification_center_allowed(&host.paths)` 守卫，覆盖投递、选择性撤回与陈旧清理三条路径：
  - **Windows**（所有实例共享固定 AUMID `work.crewden.desktop`）：`paths.is_isolated_autostart()` 为 `true` 时一律禁止投递与撤回；
  - **macOS**（`NSUserNotificationCenter` 由操作系统按 `CFBundleIdentifier` 原生隔离）：`bundleIdentifier()` 缺失时跳过；`paths.is_isolated_autostart()` 为 `true` 且 `bundleIdentifier == "work.crewden.desktop"` 时一律禁止投递与撤回（保护正式 `/Applications/Crewden.app`）；仅当 `paths.is_isolated_autostart()` 为 `true` 且 `bundleIdentifier` 为独立非正式测试 ID（如 `work.crewden.desktop.e2e-*`）时放行，使隔离候选 `.app` 可在零污染正式应用的前提下端到端验证真实系统通知中心。
- **测试环境变量抑制**：`CREWDEN_SUPPRESS_OS_NOTIFICATIONS == "1"` 对投递与选择性撤回同样生效，避免非通知类自动测试触碰系统通知中心。
- **无敏感正文落盘**：宿主不持久化通知正文历史，所有撤回匹配仅依赖系统通知中心内既有条目携带的路由、作用域与非敏感短标识（`kind` / `request_id` 及其摘要）。
- **深链兼容红线**：`crewden-desktop://open?notification_scope=<scope>&route=<target_route>` 链接格式及 `parse_notification_link` 校验契约保持不变，不破坏冷/热点击跳转与账号隔离。
- **源码体积限制**：`scripts/check_source_size.py` 对新增/修改的生产文件执行 800 行上限；`notifications.rs` 当前 724 行，新逻辑拆入 `notifications/dismiss.rs` 与各平台子模块。
- **桌面原生验收表**：改动 `notifications.rs` 触发 `scripts/check_desktop_acceptance.py` 的「通知」检查项，须在 `review.md` 逐端记录 `macOS WKWebView` 与 `Windows WebView2` 的实测或明确缺口。

### 可复用能力

- **IM `/im/ws/user` 已有完整事件（零服务端/共享契约改动）**：
  - `conversation.read`（`apps/im-server/src/messaging.ts:2185-2201, 2368-2382`）向 `p.id` 全部在线会话实时广播 `conversation_id`、`unread_count`、`main_unread_count`、`unread_thread_count`，以及话题已读/取消关注时的 `thread_root_message_id` 与 `thread_unread_count`。
  - `permission.request` 帧在生产路径附带 `notification_hint`（`dedupe_key: "perm:<reqId>"`），且帧体 `payload["request_id"]` / `payload["permission_request"]["request_id"]` 始终保留原始 `request_id`；`permission.submitted`（`conversation-actions.ts:490`）与 `permission.resolved`（`chat-streaming.ts:143`、`worker-permission-cards.ts:104`）实时广播 `conversation_id` 与 `request_id`。
  - 单线程助手禁用（`agent-lifecycle.ts:134-137`）与协作范围受限（`collaboration.ts:296-308, 494`）通过 `message.completed`（携带 `data.permission_requests`，状态标为 `invalidated`）通知前端；Relay 看门狗超时（`server.ts:923-961`）通过 `relay.failed`（携带 `conversation_id` 与 `message_id`）通知前端。
  - `GET /im/v1/sync` 与 `GET /im/v1/conversations`（`messaging.ts:435-439, 1946-1951`）已返回每条可见会话的 `unread_count`、`main_unread_count`、`unread_thread_count` 与 `local_unseen`。
  - `sync_join_requests` 返回完整待审加入申请列表 `members`（含空列表）。
- **macOS `NSUserNotificationCenter`**：现有 `macos_notify.rs` 已使用 `deliveredNotifications()` 与 `removeDeliveredNotification(&notification)` 并写入 `userInfo["notification_link"]`；复用同一机制扩展可选 `userInfo` 键即可精准筛选移除。
- **Windows `ToastNotificationManager::History`**：`apps/desktop/Cargo.toml` 已启用 `windows` 0.62 `UI_Notifications`，已核实具备 `ToastNotification::{SetTag, Tag, SetGroup, Group}` 与 `ToastNotificationHistory::{RemoveGroupWithId, RemoveGroupedTagWithId, GetHistoryWithId, ClearWithId}`。
- **既有 `HostSharedState::with_notification_session`**：投递、选择性撤回与陈旧清理统一在 `with_notification_session` 读锁内执行，防止账号/服务切换期间迟到回调交错误操作。

### 相关历史

- `refactor-1140-desktop-notifications`：将单体 `notifications.rs` 拆分为 `classification.rs`、`unread.rs`、`delivery.rs`、`reads.rs`、`ui.rs`、`macos_notify.rs`、`windows_notify.rs`、`toast.rs`，为本次在 `notifications/` 内新增 `dismiss.rs` 奠定边界。
- `bugfix-809-desktop-notification-privacy`：引入 `notification_scope`（`sha256(storage_key\0user_id)`）与 `clear_stale_notifications`，确立账号/服务切换撤回旧通知与隔离宿主边界。
- `bugfix-1129-message-receipt-semantics`（PR `#920`）：确立前端基于真实视野的已读上报与未读归零契约，本单直接消费其触发的 `conversation.read` 与同步结果，不改动回执语义。

## 架构总览

```mermaid
flowchart LR
    WS["/im/ws/user & HTTP sync\n(notifications.rs / reads.rs)"] -->|"已读 / 审批结案或失效 / 加入申请清零 / 权威快照"| PLAN["DismissFilter 纯规则层\n(notifications/dismiss.rs)"]
    PLAN -->|"with_notification_session + 统一隔离守卫"| DEL["notifications/delivery.rs"]
    DEL -->|"macOS: 遍历 deliveredNotifications\n按 userInfo + URL 路由匹配"| MAC["macos_notify.rs\nremoveDeliveredNotification"]
    DEL -->|"Windows: Group + boot随机前缀Tag\n按 Group / launch+Tag 匹配"| WIN["windows_notify.rs\nRemoveGroupWithId / RemoveGroupedTagWithId"]
```

- **Before**：通知投递仅写入 `notification_link`（Windows 不设 `Group`/`Tag`，`deliver_os_notification` 缺少统一隔离守卫）；系统通知中心仅在用户点击通知或切换账号/服务时被撤回，会话已读、话题已读、跨端已读、审批结案/失效、加入申请清空或退群后均残留旧横幅。
- **After**：`delivery.rs` 统一管控 OS 通知中心访问守卫与会话并发门控；投递时保持 `notification_link` 不变并附带轻量化分类元信息（macOS 存于 `userInfo`，Windows 编码于 `Group` + 带进程启动随机前缀的 `Tag`）；守护进程在每个权威状态变化点构造声明式 `DismissFilter`，交由共享纯匹配函数筛选目标条目并调用平台原生撤回 API。

## 关键决策

1. **采用纯 Rust `DismissFilter` 匹配器作为双端单一真相源，平台层只做条目枚举与原生删除调用**
   - **理由**：macOS 与 Windows 各自只有原生系统 API 无法在对方 CI 上实调；将全部匹配逻辑（作用域校验、基于 `url::Url` 的主聊天 vs 指定话题路由解析与百分号解码、权限 `request_id` 匹配、加入申请路由匹配、权威主聊/话题未读快照对账）收口到跨平台可测的 `notifications/dismiss.rs`，确保双端语义 100% 一致并用 `cargo test` 全量覆盖。
   - **拒绝备选**：在 `macos_notify.rs` 与 `windows_notify.rs` 各自维护字符串前缀匹配（容易在编码/额外查询参数/平台行为上漂移）。
   - **风险**：依赖平台层准确读写 `link`、`kind` 与 `request_id`；通过 `dismiss.rs` 与 `toast.rs` 双向编解码单测锁定不变量。

2. **保持 `crewden-desktop://open` 深链 URL 零改动，元信息走平台随通知携带字段，并补齐双分类路径的 `request_id` 提取**
   - **理由**：`parse_notification_link` 与 `deep_links.rs` 严格约束深链查询参数；扩展 `DesktopNotificationRecord` 增加 `pub request_id: Option<String>`，在生产 `notification_hint` 路径（`kind == ChatPermission`）优先从原始帧 `payload["request_id"]` / `payload["permission_request"]["request_id"]` 提取、兜底从 `hint.dedupe_key.strip_prefix("perm:")` 提取，在 legacy 路径从 `req_obj["request_id"]` / `payload["request_id"]` 提取；经 `delivery.rs` 透传至 macOS `userInfo["notification_kind"]` / `userInfo["permission_request_id"]` 与 Windows `Group` + `Tag`，零服务端和共享契约改动。
   - **拒绝备选**：修改 `UserStreamNotificationHint` 共享契约或往深链 URL 追加额外查询参数（跨包面大且影响现有深链测试）。
   - **风险**：Windows 升级过渡期内若残留旧版无 `Group`/`Tag` 历史 Toast，`clear_stale` 检测到跨账号无 tag 旧条目时仍回退 `ClearWithId`，普通单会话撤回跳过无 tag 旧条目以避免误删其他未读会话。

3. **统一 `delivery.rs` 的 OS 通知中心访问守卫，兼顾正式应用绝对隔离与 macOS 真实候选 `.app` 端到端实测**
   - **理由**：Windows 上所有实例共享固定 AUMID `work.crewden.desktop`，因此 `paths.is_isolated_autostart()` 为 `true` 时一律禁止投递与撤回；macOS 上 `NSUserNotificationCenter` 按 `CFBundleIdentifier` 由系统原生隔离，因此 `paths.is_isolated_autostart()` 为 `true` 时阻断正式 bundle id（`work.crewden.desktop`）以零污染保护 `/Applications/Crewden.app`，同时放行独立非正式测试 bundle id（如 `work.crewden.desktop.e2e-*`），使候选 `.app` 在 `--isolated-root` 下可完整实测真实 `NSUserNotificationCenter` 投递与已读撤回。
   - **拒绝备选**：在所有 `is_isolated_autostart()` 场景一律禁用通知撤回（导致无法在隔离环境下端到端验证真实 macOS `.app`），或去掉 `--isolated-root` 测试（会破坏本机自启/配置隔离）。
   - **风险**：必须确保 `deliver_os_notification`、`dismiss_notifications`、`clear_stale_notifications` 三条路径共用同一个守卫函数，不存在“能投不能清”或“污染正式 bundle”的旁路。

4. **撤回触发严格以原始未读/状态结案为真相源，与静音解耦，并覆盖全部权限失效路径与重连主聊/话题拆分对账**
   - **理由**：
     - `conversation.preference_updated` 仅改静音/置顶，绝不触发撤回；全量快照对账使用原始 `unread_count` / `main_unread_count` / `unread_thread_count` / `local_unseen`（不因 `is_muted` 折零），确保静音群里的未读 `@提及` 在真正读完前保留、读完后清除；
     - 除 `permission.submitted` / `permission.resolved` 外，同时消费 `message.completed` 中非 `pending` 的 `permission_requests`（覆盖助手禁用与协作受限失效），以及借 `SessionCursorTracker` 有界内存映射（`message_id -> Vec<request_id>`）消费 `relay.failed` 与 `message.discarded`（覆盖看门狗超时与消息丢弃失效）；
     - 全量快照对账 `ReconcileUnreadConversations` 消费 `/im/v1/sync` 已返回的 `main_unread_count` 与 `unread_thread_count`，离线期间仅读完主聊或仅读完所有话题时重连即可精准撤回对应部分（离线期间同一群多话题仅读其中之一因 `/im/v1/sync` 不含逐话题 ID，留待下次在线 `conversation.read` 或该群全部话题归零时清掉，不做每会话 N+1 轮询）；
     - 管理员降级后（重连 `can_review_join_requests == false`）与待审加入申请归零时均派发 `DismissFilter::JoinRequests`。
   - **拒绝备选**：仅监听 `permission.resolved` 或仅按会话总未读对账（会遗漏助手禁用/看门狗超时失效审批以及重连后的主聊/话题分项清零）。
   - **风险**：兼容旧版/合成测试中未携带 `main_unread_count` / `unread_thread_count` 的快照——字段缺失时回退为 `has_main_unread = row_unread > 0`、`has_thread_unread = row_unread > 0`，绝不误清。

## 五端对齐矩阵

| 平台 | 处置方式 | 验证投影 |
|---|---|---|
| Web | platform-exempt | 浏览器端不运行桌面原生系统通知中心守护进程，且未改共享前端/后端协议 |
| Desktop (macOS) | native-sync | `cargo test --manifest-path apps/desktop/Cargo.toml --lib notifications::` + 带独立非正式测试 bundle id 与 `--isolated-root` 的真实候选 `.app` macOS `NSUserNotificationCenter` 投递/已读选择性撤回端到端实测（记入 `review.md` 桌面原生验收表） |
| Desktop (Windows) | native-sync | 共享 `dismiss.rs` / `toast.rs` 单元测试 + GitHub Actions `windows-2025` 编译与 Desktop wire contracts；交互式 Windows 通知中心视觉核对因无本机 Windows 环境在 `review.md` 诚实标注缺口 |
| iOS | platform-exempt | iOS 客户端当前未接入 `UNUserNotificationCenter` / APNs 系统推送，不涉及通知中心横幅撤回 |
| Node (macOS / Windows / Linux) | platform-exempt | 无桌面系统通知中心，仅承担本地节点运行时 |

## 接口与数据流

### 核心数据结构（`apps/desktop/src/notifications/dismiss.rs`）

```rust
/// 投递记录扩展（`apps/desktop/src/notifications/classification.rs`）
pub struct DesktopNotificationRecord {
    pub kind: String,
    pub title: String,
    pub body: String,
    pub target_route: String,
    pub request_id: Option<String>, // 仅 chat_permission 填充
}

/// 投递时随通知写入、撤回时从平台条目还原的轻量化元数据（无敏感正文）。
pub(crate) struct DeliveredNotificationMeta {
    pub scope: String,
    pub route: String,              // 经 url::Url 解析路径段与百分号解码后的 thread 查询参数
    pub kind: Option<String>,       // "human_message" | "mention" | "message_completed" | "chat_permission" | "join_request"
    pub request_id: Option<String>, // macOS 存原始 request_id；Windows 可用 permission_tag_matches 比对摘要
    pub permission_tag: Option<String>, // Windows Toast Tag（用于无明文 request_id 时的摘要匹配）
}

/// 权威全量同步中单个可见会话的未读分项快照（不因 is_muted 折零）。
pub(crate) struct ConversationUnreadSnapshot {
    pub has_main_unread: bool,
    pub has_thread_unread: bool,
}

/// 声明式系统通知撤回过滤器（始终绑定当前账号/服务 scope）。
pub(crate) enum DismissFilter {
    /// 撤回指定会话的全部通知（主聊天 + 全部话题 + 该会话内权限审批）
    ConversationAll { scope: String, conversation_id: String },
    /// 仅撤回指定会话的主聊天通知（保留该会话内未读话题通知）
    ConversationMain { scope: String, conversation_id: String },
    /// 仅撤回指定会话下某个群话题的通知（保留主聊天与其他话题通知）
    ConversationThread { scope: String, conversation_id: String, thread_root_id: String },
    /// 仅撤回指定工具权限审批通知（保留同会话普通消息通知）
    PermissionRequest { scope: String, conversation_id: String, request_id: String },
    /// 撤回全部团队加入申请通知
    JoinRequests { scope: String },
    /// 按权威全量会话快照对账：
    /// - 不在 map 中（被移出/解散）的会话通知全部撤回；
    /// - map 中 `!has_main_unread && !has_thread_unread` 撤回该会话全部通知；
    /// - `!has_main_unread` 仅撤回该会话主聊天通知；`!has_thread_unread` 仅撤回该会话话题通知；
    /// - 加入申请通知不由此过滤器触碰。
    ReconcileUnreadConversations {
        scope: String,
        conversations: HashMap<String, ConversationUnreadSnapshot>,
    },
}
```

### 统一访问守卫与会话串行化（`apps/desktop/src/notifications/delivery.rs`）

- 生产 bundle 常量：`pub(crate) const MACOS_PRODUCTION_BUNDLE_ID: &str = "work.crewden.desktop";`
- `os_notification_center_allowed(paths: &DesktopPaths) -> bool`：
  - 若 `std::env::var("CREWDEN_SUPPRESS_OS_NOTIFICATIONS").as_deref() == Ok("1")` → `false`（注：`clear_stale_notifications` 沿用既有启动/切换语义不受 `CREWDEN_SUPPRESS_OS_NOTIFICATIONS` 抑制，但严格遵守隔离守卫）；
  - Windows：`!paths.is_isolated_autostart()`；
  - macOS：要求 `NSBundle::mainBundle().bundleIdentifier()` 存在；若 `paths.is_isolated_autostart()` 为 `true`，则要求 `bundle_id != MACOS_PRODUCTION_BUNDLE_ID`。
- `pub(super) fn dismiss_notifications(host: &crate::host_server::HostSharedState, active: &ActiveDaemonSession, filter: DismissFilter)`：
  - 先检查 `os_notification_center_allowed(&host.paths)`；
  - 在 `host.with_notification_session(active, || ...)` 读锁内调用平台撤回实现，确保切换账号/服务时迟到回调不会与 `clear_stale_notifications` 并发交错。

### Windows Toast 分组与防重启碰撞标签编码（`notifications/dismiss.rs` + `windows_notify.rs`）

- `group`（≤ 32 ASCII 字符）：
  - 会话类通知：`c-<sha256(scope + "\0" + cid)[..24]>`
  - 加入申请通知：`j-<sha256(scope + "\0join_requests")[..24]>`
  - 兜底其他路由：`o-<sha256(scope + "\0other")[..24]>`
- `tag`（≤ 64 ASCII 字符）：
  - 权限审批（含 `request_id`）：`p-<sha256(request_id)[..24]>`（同一审批重投天然去重；结案时通过 `permission_tag == Some(permission_toast_tag(request_id))` 精准撤回，不影响同会话普通消息）
  - 普通消息/提及/回复/加入申请：`n-<boot8>-<seq_hex>`（`boot8` 为进程启动时经 `OnceLock` 生成的 8 位随机十六进制前缀，总长 ≤ 28 字符，彻底避免客户端重启后与操作中心内残留旧 Toast 发生 `(Group, Tag)` 碰撞覆盖）
- 撤回执行：
  - `ConversationAll` 与 `JoinRequests` 直接调用 `history.RemoveGroupWithId(&group, &aumid)`（单次 WinRT 调用清空整组，O(1)）；
  - `ConversationMain`、`ConversationThread`、`PermissionRequest`、`ReconcileUnreadConversations` 遍历 `history.GetHistoryWithId(&aumid)`，提取 `launch` + `Tag` + `Group`，交由共享 `DismissFilter::matches` 判断，命中且 `tag`/`group` 非空时调用 `history.RemoveGroupedTagWithId(&tag, &group, &aumid)`（单条读取异常记 `WARN` 日志并跳过，不中断其余条目；跳过旧版无 tag/group 条目，绝不误清其他未读会话）；
  - `clear_stale` 优先对带 `group`/`tag` 的过期跨账号条目逐条 `RemoveGroupedTagWithId`，仅当存在旧版无 `group`/`tag` 的过期条目时回退 `ClearWithId`。

### 主流程时序

```mermaid
sequenceDiagram
    participant Other as Desktop / Web / iOS
    participant IM as IM Server (/im/ws/user)
    participant Daemon as Desktop notifications.rs
    participant Dismiss as dismiss.rs + delivery.rs
    participant OS as macOS NSUserNotificationCenter / Windows ToastHistory

    Other->>IM: 读完消息 / 标为已读 / 审批结案或失效 / 处理加入申请
    IM-->>Daemon: conversation.read / permission.* / message.completed / relay.failed / sync
    Daemon->>Daemon: 更新角标与内存索引 (with_notification_session)
    Daemon->>Dismiss: dismiss_notifications(host, active, filter)
    alt 抑制开关或隔离守卫拒绝（Windows 隔离 / macOS 生产 bundle 隔离）
        Dismiss-->>Daemon: 直接跳过，不触碰正式应用通知中心
    else 允许访问（正式安装版 或 macOS 独立测试 bundle）
        Dismiss->>OS: with_notification_session 内枚举并按 DismissFilter 精准移除
        OS-->>OS: 仅移除命中条目的系统横幅，保留其余未读通知
    end
```

### 各事件到 `DismissFilter` 的映射

| 触发事件 / 路径 | 条件 | 派发的 `DismissFilter` |
|---|---|---|
| `conversation.read` | `unread_count == Some(0)` | `ConversationAll { cid }` |
| `conversation.read` | `thread_root_message_id` 存在且 `thread_unread_count == Some(0)` | `ConversationThread { cid, thread_root_id }` |
| `conversation.read` | `thread_root_message_id` 不存在且 `main_unread_count == Some(0)` | `ConversationMain { cid }` |
| `conversation.updated` | `unread_count == Some(0)` | `ConversationAll { cid }` |
| `conversation.preference_updated` | 任意（仅静音/置顶变更） | **不派发**（绝不因静音误清） |
| `message.receipts_changed`（含 `hint`） | `hint.conversation_unread == Some(0)` | `ConversationAll { cid }` |
| `sync_conversations_and_cursor`（首连、重连、`resync_required`、`conversation.deleted`、`conversation.membership_changed`、无 hint 回退） | HTTP sync 成功拿到权威列表 `items` | `ReconcileUnreadConversations { conversations }`（使用原始 `main_unread_count` / `unread_thread_count` / `row_unread`，不因静音折零） |
| `permission.submitted` / `permission.resolved` | 提取到非空 `conversation_id` 与 `request_id` | `PermissionRequest { cid, request_id }` |
| `message.completed` | `payload["permission_requests"]` 中存在 `status != "pending"` 且有 `request_id` 的条目（覆盖助手停用 / 协作范围受限失效） | 逐条 `PermissionRequest { cid, request_id }` |
| `relay.failed` / `message.discarded` | `message_id` 命中 `SessionCursorTracker` 登记的待决权限映射（覆盖看门狗超时与消息丢弃失效） | 逐条 `PermissionRequest { cid, request_id }` |
| `sync_join_requests` | 权威待审列表 `members` 中 `membership_status == "pending"` 数量为 `0` | `JoinRequests` |
| 管理员降级（重连鉴权） | `can_review_join_requests == false` | `JoinRequests` |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 代码、双端通知契约与原生验收 | 1) `spec.md` 全部 Scenario 在 macOS / Windows 匹配规则、事件触发（含 `notification_hint` 权限 `request_id`、助手停用/看门狗超时失效、重连主聊/话题拆分对账、静音 `@提及`、失权/解散）、防重启碰撞与隔离保护上是否闭合；2) 源码体积与五端对齐是否合规；3) macOS 真实候选 `.app` 在 `--isolated-root` + 独立非正式测试 bundle id 下端到端完成原生投递→已读选择性撤回，Windows 缺口是否诚实申报 | 实施后 `change-code-review` + `product-journey-review`（合并单组，同一独立审查者复核 diff、Rust 测试日志、macOS 原生实测记录与 `check_desktop_acceptance.py`） | 1) `cargo test --manifest-path apps/desktop/Cargo.toml --lib notifications::` 全套单元与流集成测试原始输出；2) macOS 真实候选 `.app`（独立非正式 `CFBundleIdentifier` + `--isolated-root` + 隔离回环 IM）执行投递会话 A/B、已读会话 A 后 `deliveredNotifications()` 核验 A 消失且 B 保留的完整日志与证据，记入 `review.md` 桌面原生验收表；3) `scripts/check_source_size.py`、`scripts/check_platform_parity.py`、`scripts/check_desktop_acceptance.py`、`scripts/docs_check.py` 与 PR CI（含 Windows `windows-2025` 编译与单测） |

**关键旅程录屏**: 不录。依据：系统通知中心横幅消失属于操作系统壳层可见行为，本次不改动 Web 或 Desktop 主窗口页面布局、交互控件与视觉动效，Playwright 无法捕获 macOS / Windows 系统通知中心；原生可见结果按 `docs/development/frontend-experience.md#桌面原生验收表` 通过 macOS 真实候选 `.app` 原生实测证据（含 `deliveredNotifications()` 核验与桌面原生验收表）交付，具备权限时可附前后截图作为补充。

## 契约层增量 (delta-spec)

- `docs/specs/im/desktop-client.md`：见正式 delta-spec 文件 [`specs/im/desktop-client.md`](specs/im/desktop-client.md)（`MODIFIED Requirements` 锚定 `Requirement: Desktop 主窗口保持既有 IM 业务权限、原生通知直达与按服务及账号隔离` → `Scenario: 主窗口完整承载既有 IM 业务并支持原生通知直达`）。

## 风险与回退

- **风险 1（macOS `NSUserNotificationCenter` 既有 API 行为）**：沿用 `macos_notify.rs` 既有的 `deliveredNotifications()` 与 `removeDeliveredNotification(&notification)`，无新增权限申请；`userInfo` 读取缺失键时安全回退为 `None`，兼容旧通知条目。
- **风险 2（隔离实例与正式 `/Applications/Crewden.app` 干扰）**：通过 `delivery.rs` 统一守卫保证 Windows 隔离全阻断、macOS 隔离阻断 `work.crewden.desktop` 仅放行独立测试 bundle id，彻底消除投递与撤回的不对称泄漏。
- **风险 3（Windows WinRT COM 异常或旧版无 tag 历史条目）**：遍历 `GetHistoryWithId` 时单条读取异常记 `WARN` 并跳过；升级前的无 tag/group 条目不会在普通单会话清除时触发 `ClearWithId` 误删其他会话。
- **回退方案**：改动完全内聚于 `apps/desktop/src/notifications/` 与 `docs/specs/im/desktop-client.md`，无数据库/协议迁移，可直接 `git revert` 回退。

## 一次性部署迁移

无。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| Desktop 通知守护测试套件与 macOS 候选 `.app` 原生验证（无常驻服务改动） | 无常驻服务（测试脚本退出时自动清理临时隔离目录与临时 IM） | `cargo test --manifest-path apps/desktop/Cargo.toml --lib notifications::` | Rust 测试全部通过且 0 失败；macOS 候选 `.app` 实测确认会话 A 横幅被撤回且会话 B 横幅保留 |

**Review 驱动方式**:
1. 复核 `apps/desktop/src/notifications/` diff 与 `cargo test --manifest-path apps/desktop/Cargo.toml --lib notifications::` 全套测试（覆盖 `notification_hint` 与 legacy 权限 `request_id` 提取、本机/跨端已读、未读 > 0 保留、主聊与单话题独立清除、静音 `@提及` 不误清与已读清除、`permission.submitted` / `permission.resolved` / `message.completed` 失效 / `relay.failed` 超时精准清除、待审加入申请清零与管理员降级清除、重连主聊/话题拆分对账与失权/解散清除、Windows 防重启碰撞 Tag、多账号/多服务与隔离守卫）。
2. 核对 macOS 真实候选 `.app` 原生实测记录（使用 `--isolated-root` + 独立非正式测试 `CFBundleIdentifier` + 隔离本地 IM，完整走通投递与已读选择性撤回并核验正式 `/Applications/Crewden.app` 零干扰）及 `review.md` 桌面原生验收表（Windows WebView2 诚实标注交互缺口 + PR `windows-2025` CI 覆盖编译与单测）。
3. 运行 `python3 scripts/check_source_size.py --base origin/develop`、`python3 scripts/check_platform_parity.py`、`python3 scripts/check_desktop_acceptance.py --base-ref origin/develop`、`python3 scripts/docs_check.py`。

**验收前置**: macOS 本地具备 Xcode/Rust 工具链可编译 `apps/desktop` 并打包临时测试 `.app`；Windows 交互式桌面环境本机不可用（诚实记为桌面原生验收表缺口，由 GitHub Actions `windows-2025` CI 覆盖 Windows 编译与 wire contracts）。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1-dismiss-on-read | 实现 macOS/Windows 已读与结案自动清除系统通知 | 无 | A | `apps/desktop/src/notifications.rs`、`apps/desktop/src/notifications/{dismiss.rs,delivery.rs,classification.rs,unread.rs,reads.rs,macos_notify.rs,windows_notify.rs,toast.rs}` 及对应测试、`docs/specs/im/desktop-client.md` | `[reviewer]` 核实 `spec.md` 全部 Scenario 均已闭合：本机与跨端已读、未读>0保留、主聊与单话题独立清除、静音`@提及`、权限审批提交/结案/停用失效/看门狗超时、加入申请清零与降级、重连分项对账与失权/解散、多账号/多服务与统一隔离守卫；macOS 真实候选 `.app` 原生通知中心选择性撤回有可复核实测证据，Windows 缺口诚实记录且 CI 编译/测试通过；`desktop-client.md` delta 对齐。 `[worker]` 新增 `dismiss.rs` 纯规则层、扩展 `DesktopNotificationRecord.request_id` 与双端平台实现；`cargo test --manifest-path apps/desktop/Cargo.toml --lib notifications::` 全通过；`check_source_size.py` 0 阻断（各文件 ≤ 800 行）；`check_platform_parity.py`、`check_desktop_acceptance.py`、`docs_check.py` 与 `check_change_unit_archived.py` 全通过。 |
