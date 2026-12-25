# Design Review: feat-1156-desktop-notification-dismiss-on-read

## Round 1

### Metadata

- **reviewer**: `change-design-reviewer` (independent Gate 2 subagent `043a6b78-fb51-48a9-b5f1-f2c2834ceba2`)
- **target**: `docs/changes/feat-1156-desktop-notification-dismiss-on-read/{spec.md,design.md}`
- **review_mode**: `full`
- **mode_reason**: Gate 2 首次全量独立设计审查（R1）
- **started_at**: `2026-12-24T14:56:15Z`
- **completed_at**: `2026-12-24T15:02:03Z`
- **duration**: `5m48s`

### Verdict

**Issues Found** — `3 CRITICAL` / `4 WARNING` / `3 Recommendations`

### Coverage 与证据

1. **现状断言与产品组装入口核实**：
   - `apps/desktop/src/notifications.rs`（实测 724 行，接近 `scripts/check_source_size.py` 800 行上限）：核实主循环处理 `team.join_requests_changed`、`conversation.updated`、`conversation.preference_updated`、`conversation.read`、`conversation.membership_changed`、`conversation.deleted`、`message.receipts_changed`、`message.discarded`、`message.created`、`message.completed`、`permission.request` 及 `sync_conversations_and_cursor`（`/im/v1/sync` + `/im/v1/conversations` 回退）。
   - `apps/desktop/src/notifications/{delivery.rs,classification.rs,unread.rs,reads.rs,macos_notify.rs,windows_notify.rs,toast.rs}` 与 `apps/desktop/src/config/{origin.rs,paths.rs}`：核实 `notification_scope`、`parse_notification_link`、`clear_stale_notifications`、`deliver_os_notification`、`JoinRequestTracker`、`NSUserNotificationCenter`、`ToastNotificationManager::History` 与 `is_isolated_autostart()`。
   - `apps/desktop/Cargo.toml` 与本地 Cargo 缓存 `windows-0.62.2/src/Windows/UI/Notifications/mod.rs`：确认 `UI_Notifications` feature 已启用，且 `ToastNotification::{SetTag, Tag, SetGroup, Group}`（L2952-2967）与 `ToastNotificationHistory::{RemoveGroupWithId, RemoveGroupedTagWithId, GetHistoryWithId, ClearWithId}`（L3110-3140）均真实可用。
   - `apps/im-server/src/{messaging.ts,threads.ts,conversation-actions.ts,chat-streaming.ts,worker-permission-cards.ts,notification-projector.ts,gateway-user-events.ts,agent-lifecycle.ts,collaboration.ts,server.ts}`：
     - 已确认 `conversation.read`（`messaging.ts:2185-2201, 2368-2382`）广播 `unread_count`、`main_unread_count`、`unread_thread_count` 及话题 `thread_root_message_id` / `thread_unread_count`；`conversation.preference_updated`（`messaging.ts:2016`）仅改静音/置顶。
     - 已确认桌面右键「标为已读」经 `src/IM/frontend/src/features/chat/chat-api.ts:58-107`（`markConversationAllRead`）逐一调用 `markConversationRead`，最终触发 `conversation.read` 并使 `unread_count == 0`。
     - **发现缺口**：生产 `/im/ws/user` 的 `permission.request` 帧走 `notification_hint` 路径（`gateway-user-events.ts:236` → `notifications.rs:608-633`），而 `UserStreamNotificationHint`（`generated_contracts.rs:411-444`）与 `DesktopNotificationRecord`（`classification.rs:9-14`）均无 `request_id`（见 `R1-C1`）；单线程助手禁用（`agent-lifecycle.ts:134-137`）、协作范围受限（`collaboration.ts:296-308, 494`）与看门狗超时（`server.ts:923-961`）均不发 `permission.resolved`（见 `R1-C2`）；`/im/v1/sync` 已提供 `main_unread_count` / `unread_thread_count` 但 `ReconcileUnreadConversations` 未消费（见 `R1-W1`）。
2. **架构、职责与已有能力复用**：
   - 将跨平台纯撤回判定下沉至 `apps/desktop/src/notifications/dismiss.rs`、保持 `macos_notify.rs` / `windows_notify.rs` 为薄平台适配层、保持 `crewden-desktop://open` 深链零改动且零服务端/共享契约变更，符合 `AGENTS.md` / `SPEC.md` 边界并自然承接 `refactor-1140` 的子模块拆分与 800 行源码红线。
   - **需收口处**：`delivery.rs` 应统一承担 OS 通知中心访问守卫（隔离实例策略 + `CREWDEN_SUPPRESS_OS_NOTIFICATIONS`）与 `HostSharedState::with_notification_session` 并发串行化，覆盖投递、选择性撤回与陈旧清理三条路径（见 `R1-C3`、`R1-W3`）。
3. **用户约束、审查安排、录屏与原生验收**：
   - 五端对齐矩阵与 `scripts/check_desktop_acceptance.py` 规则已核对：Web / iOS / Node 标 `platform-exempt` 合理；Desktop (macOS) / Desktop (Windows) 标 `native-sync` 合理。
   - 审查安排已纳入 `change-code-review` + `product-journey-review`，不涉及模型可见 Context/Skill 或 Web 页面布局，无需 `agent-context-review` / `frontend-experience-review`。但隔离守卫与 macOS 真实候选 `.app` 实测路径存在直接冲突（见 `R1-C3`），必须在 Gate 2 解决，避免实施后被迫降级或破坏隔离。
   - 关键旅程录屏标“不录”整体可接受（无 Web/主窗口 UI 变更，Playwright 无法捕获系统通知中心），建议微调理由措辞以准确反映通知中心属于系统可见面（见 `R1-R3`）。
4. **Delta-spec 与 Milestone**：
   - `docs/specs/im/desktop-client.md` 锚定目标（`Requirement: Desktop 主窗口保持既有 IM 业务权限、原生通知直达与按服务及账号隔离` → `Scenario: 主窗口完整承载既有 IM 业务并支持原生通知直达`）准确无误，但缺失正式文件 `docs/changes/feat-1156-desktop-notification-dismiss-on-read/specs/im/desktop-client.md`（见 `R1-W4`）。
   - `M1-dismiss-on-read/.gitkeep` 存在；单 Milestone 范围清晰无并行冲突，无一次性部署迁移需求。

### 历史问题闭环

无（R1 首轮审查）。

### Issues

#### `R1-C1`（CRITICAL）：生产 `notification_hint` 路径缺失 `request_id` 提取与透传定义，导致权限审批定向撤回失效

- **位置**：`design.md` §现状分析、§关键决策 #2、§接口与数据流
- **证据**：
  - 真实 IM 服务端通过 `apps/im-server/src/gateway-user-events.ts:236` 为所有在线 `permission.request` 帧附加 `notification_hint`；客户端 `apps/desktop/src/notifications.rs:608-633` 命中 `frame_hint` 后直接调用 `classify_from_notification_hint(hint, ...)` 并 `continue`，不会执行 legacy 的 `classify_user_stream_event_localized`。
  - 核查 `apps/desktop/src/generated_contracts.rs:411-444`（`UserStreamNotificationHint`）与 `apps/im-server/src/notification-projector.ts:382-411`：`notification_hint` **不包含 `request_id` 字段**，仅在 `dedupe_key` 中编码为 `"perm:${reqId}"`（L406），原始 `request_id` 在帧体 `payload["request_id"]` 与 `payload["permission_request"]["request_id"]`。
  - 核查 `apps/desktop/src/notifications/classification.rs:9-14` 与 `delivery.rs:61-65`：`DesktopNotificationRecord` 目前只有 `kind`、`title`、`body`、`target_route` 四个字段，`deliver_os_notification` 也仅传递 `(title, body, link)` 给平台层。
  - `design.md` 定义了 `DeliveredNotificationMeta.request_id`、`DismissFilter::PermissionRequest` 与 Windows `p-<sha256(request_id)[..24]>` tag，却未说明 `DesktopNotificationRecord` 字段扩展以及 `notification_hint` 路径如何拿到 `request_id`。
- **未修后果**：实现若误假设 `hint.request_id` 存在或仅在 legacy 分类分支提取，生产环境中所有权限审批通知均无 `request_id`，macOS `userInfo["permission_request_id"]` 为空、Windows 退化为 `n-*` tag，导致 `DismissFilter::PermissionRequest` 双端全部失效。
- **修订要求**：明确在 `DesktopNotificationRecord` 新增 `pub request_id: Option<String>` 并经 `delivery.rs` 透传 `kind` 与 `request_id` 至 macOS `userInfo` / Windows `Tag`；同时明确双分类路径的 `request_id` 提取优先级——`notification_hint` 路径在 `kind == ChatPermission` 时优先读 `payload["request_id"]` / `payload["permission_request"]["request_id"]`，兜底取 `hint.dedupe_key.strip_prefix("perm:")`；legacy 路径从 `req_obj["request_id"]` / `payload["request_id"]` 提取（零服务端与契约改动）。

#### `R1-C2`（CRITICAL）：权限审批“结案失效”服务端事件覆盖不全，遗漏助手停用、协作受限与看门狗超时

- **位置**：`design.md` §可复用能力、§接口与数据流（各事件到 `DismissFilter` 的映射）
- **证据**：
  - `spec.md` Scenario「工具权限审批被处理或结案后自动撤回该审批横幅」明确要求权限审批在“被同意、拒绝或结案失效”时撤回对应横幅且不影响同会话未读普通消息。
  - 核查 `apps/im-server/src/` 全部权限结案/失效路径：
    1. 正常审批提交（`conversation-actions.ts:490`）发 `permission.submitted`；正常结案与 worker 审批超时/取消（`chat-streaming.ts:143`、`worker-permission-cards.ts:104`）发 `permission.resolved`——设计已覆盖；
    2. 单线程助手被禁用（`apps/im-server/src/agent-lifecycle.ts:134-137`）与协作范围受限（`apps/im-server/src/collaboration.ts:296-308, 494`）会将待审批项置为 `status: "invalidated"` 并仅广播 `message.completed`（`delivery_status: "failed"`，携带 `data.permission_requests`），**不广播 `permission.resolved`**；
    3. Relay 看门狗超时（`apps/im-server/src/server.ts:923-961`）会将挂起审批置为 `status: "invalidated"` 并仅广播 `relay.failed`（含 `conversation_id` 与 `message_id`，无 `request_id`），**不广播 `permission.resolved`**。
- **未修后果**：单线程助手停用、协作权限变更或看门狗超时导致审批卡片失效后，桌面通知中心继续残留已失效的“工具权限待确认”横幅，违反 `spec.md`。
- **修订要求**：补齐映射表与撤回机制：
  1. 收到 `message.completed` 时检查 `payload["permission_requests"]`，对所有 `status != "pending"` 且有 `request_id` 的审批派发 `DismissFilter::PermissionRequest`；
  2. 收到 `relay.failed`（及 `message.discarded`）时，通过 `SessionCursorTracker` 轻量内存映射（`message_id -> Vec<request_id>`，在 `permission.request` 时登记）或按 `message_id` 撤回关联的待决审批横幅，确保不误删同会话未读普通消息。

#### `R1-C3`（CRITICAL）：`is_isolated_autostart()` 守卫与 macOS 真实候选 `.app` 实测方案直接冲突，且 `deliver_os_notification` 缺少隔离保护

- **位置**：`design.md` §既有约束、§接口与数据流（主流程时序）、§本次审查安排、§Runbook for Reviewer、§Milestones
- **证据**：
  - 核查 `apps/desktop/src/config/paths.rs:29-50, 172-174`：通过 `--isolated-root` 启动的隔离桌面实例必将 `test_autostart_dir` 设为 `Some(...)`，使 `paths.is_isolated_autostart()` 恒为 `true`。
  - `design.md` 一方面规定 `paths.is_isolated_autostart() == true` 时 `dismiss_notifications` 直接跳过（L24、L154），另一方面要求使用带独立临时 `CFBundleIdentifier` 的真实候选 `.app` 验证 macOS `NSUserNotificationCenter` 投递→已读选择性撤回并按 `docs/development/frontend-experience.md` 记入桌面原生验收表（L173、L198、L212）。两者直接矛盾：
    - 带 `--isolated-root` 运行候选 `.app` 时，`dismiss_notifications` 会直接 no-op，无法走通真实产品已读撤回链路；
    - 去掉 `--isolated-root` 运行则会失去 `autostart.rs` / `local_node.rs` / `system_actions.rs` 的自启与本地目录隔离；
    - 若退化为独立 Rust harness 直接调用 `macos_notify`，既违反 `product-journey-review` 不得降级为受控桩/独立内核实验的要求，也无法通过 `scripts/check_desktop_acceptance.py` 的 `实测` 语义校验。
  - 同时核查 `apps/desktop/src/notifications/delivery.rs:53-67` 与 `windows_notify.rs:82-104`：现有 `deliver_os_notification` 缺少隔离守卫——Windows 隔离实例虽跳过注册表写入，仍以硬编码 `WINDOWS_AUMID = "work.crewden.desktop"` 调用 `notifier.Show(&toast)` 污染正式通知中心；macOS 使用生产 bundle id（`work.crewden.desktop`）加 `--isolated-root` 运行时同样会向正式通知中心投递却被 `dismiss_notifications` 跳过撤回。
- **未修后果**：实施阶段无法在不破坏本机隔离的前提下完成真实 macOS `.app` 端到端实测，且隔离实例在未设置 `CREWDEN_SUPPRESS_OS_NOTIFICATIONS=1` 时仍会向正式应用通知中心泄漏投递。
- **修订要求**：在 `delivery.rs` 抽出统一的 OS 通知中心访问守卫，供 `deliver_os_notification`、`dismiss_notifications` 与 `clear_stale_notifications` 共用：
  - **Windows**（固定 AUMID `work.crewden.desktop`）：`paths.is_isolated_autostart()` 为 `true` 时一律禁止投递与撤回；
  - **macOS**（`NSUserNotificationCenter` 按 `CFBundleIdentifier` 由 OS 原生隔离）：`bundleIdentifier().is_none()` 时跳过；`paths.is_isolated_autostart()` 为 `true` 且 `bundleIdentifier == "work.crewden.desktop"` 时一律禁止投递与撤回（彻底保护正式 `/Applications/Crewden.app`）；当 `paths.is_isolated_autostart()` 为 `true` 且 `bundleIdentifier` 为独立非正式测试 ID（如 `work.crewden.desktop.e2e-*`）时放行，从而支持使用 `--isolated-root` + 临时 test bundle id 的真实候选 `.app` 端到端实测完整产品链路。并移除 `design.md` 中对 macOS 实测留退路的模糊措辞（“或明确边界记录”）。

#### `R1-W1`（WARNING）：断网重连全量对账未利用 `/im/v1/sync` 已返回的主聊/话题拆分未读数

- **位置**：`design.md` §关键决策 #4、§接口与数据流（`DismissFilter::ReconcileUnreadConversations`）
- **证据**：
  - 核查 `apps/im-server/src/messaging.ts:435-439, 1946-1951`：`GET /im/v1/sync` 与 `GET /im/v1/conversations` 的每条会话已返回 `unread_count`、`main_unread_count`、`unread_thread_count`。
  - `design.md` 中 `ReconcileUnreadConversations` 仅保存 `unread_conversation_ids: HashSet<String>`（基于 `row_unread > 0`）。当群聊同时有主聊横幅与话题横幅，而用户在桌面端断网期间在其他设备仅读完主聊（`unread_count > 0`, `main_unread_count == 0`, `unread_thread_count > 0`）或仅读完所有话题（`unread_count > 0`, `main_unread_count > 0`, `unread_thread_count == 0`）时，重连同步后该 `cid` 仍在集合中，已读的那部分横幅无法撤回。
- **未修后果**：断网恢复后跨端已读的群主聊或群话题横幅残留。
- **修订要求**：将 `ReconcileUnreadConversations` 扩展为按会话记录 `{ has_main_unread, has_thread_unread }`（优先消费 `main_unread_count` / `unread_thread_count`，字段缺失时按 `row_unread > 0` 兼容回退），无需增加网络请求即可闭合重连主聊清零与重连话题全清零；对“离线期间同一群多话题仅读其一、因 `/im/v1/sync` 不含逐话题 ID 无法按单话题拆分”的边界在设计中显式声明（或注明按需补查策略）。

#### `R1-W2`（WARNING）：Windows 普通通知 `Tag` 使用进程内单调序号，客户端重启后会与残留旧 Toast 发生 Tag 碰撞覆盖

- **位置**：`design.md` §接口与数据流（Windows Toast 分组与标签编码）
- **证据**：
  - `design.md` 定义普通通知 `tag` 为 `n-<monotone_seq_hex>`，同会话所有通知共用 `group = c-<sha256(scope + "\0" + cid)[..24]>`。
  - WinRT `ToastNotification` 规定相同 `(Group, Tag)` 的新通知会静默替换操作中心内的旧通知。若序号在进程重启后重新从 1 开始，残留的 `n-1` 会被重启后同会话的新消息 `n-1` 静默覆盖（甚至覆盖该会话内未读的话题通知）。
- **未修后果**：重启或热升级客户端后，Windows 操作中心里同一会话的新通知可能静默顶掉未读旧提醒。
- **修订要求**：为每次进程启动混入短实例前缀（如 8 位随机十六进制或启动时间戳毫秒十六进制），例如 `n-<boot8>-<seq_hex>`（总长 ≤ 28 字符，满足 Windows 64 字符上限且无需本地落盘）。

#### `R1-W3`（WARNING）：`dismiss_notifications` 签名与正文自相矛盾，未复用 `with_notification_session` 门控与抑制开关

- **位置**：`design.md` §可复用能力（L32） vs §接口与数据流（L153 主流程时序）
- **证据**：
  - 正文 L32 明确声明复用 `HostSharedState::with_notification_session` 防止切号/切服时迟到回调误作用；但 L153 时序图调用签名为 `dismiss_notifications(&host.paths, active, filter)`，既未传入 `host` 持有 `session_tx.borrow()` 读锁，也未说明 `CREWDEN_SUPPRESS_OS_NOTIFICATIONS` 一致性（对比 `delivery.rs:53-67` 与 `host_server/sessions.rs:410-431`）。
- **未修后果**：异步 `sync_conversations_and_cursor` / `sync_join_requests` 迟到的撤回调用可能与 `set_notification_session` 中的 `clear_stale_notifications` 并发交错操作 OS 通知中心。
- **修订要求**：统一签名为 `dismiss_notifications(host: &HostSharedState, active: &ActiveDaemonSession, filter: DismissFilter)`，在函数内统一检查 `CREWDEN_SUPPRESS_OS_NOTIFICATIONS`、统一隔离守卫，并在 `host.with_notification_session(active, || ...)` 内执行平台撤回。

#### `R1-W4`（WARNING）：缺失正式的 `specs/im/desktop-client.md` delta-spec 文件

- **位置**：`docs/changes/feat-1156-desktop-notification-dismiss-on-read/` 与 `design.md` §契约层增量 (delta-spec)
- **证据**：
  - 核查 `docs/specs/CONTRIBUTING.md:21-25` 及近期 Full unit（`feat-1118`、`feat-1134`、`feat-1146`）：契约增量须以 `docs/changes/<unit>/specs/<包>/<target>.md` 镜像 `docs/specs/<包>/<target>.md`，写明 `## MODIFIED Requirements` 及完整保留既有保证的 Scenario 条款。
  - 当前目录仅含 `spec.md`、`design.md` 与 `M1-dismiss-on-read/.gitkeep`，无 `specs/im/desktop-client.md`。
- **未修后果**：归并至 `docs/specs/im/desktop-client.md` 时缺少逐句权威增量对照稿，易发生既有条款遗漏或措辞漂移。
- **修订要求**：补建 `docs/changes/feat-1156-desktop-notification-dismiss-on-read/specs/im/desktop-client.md`，以 `## MODIFIED Requirements` 锚定 `Requirement: Desktop 主窗口保持既有 IM 业务权限、原生通知直达与按服务及账号隔离` → `Scenario: 主窗口完整承载既有 IM 业务并支持原生通知直达`，保留全部既有条款并追加自动撤回契约。

### Recommendations

- **`R1-R1`**：`dismiss.rs` 解析通知 `route` 时，建议使用 `url::Url` 解析路径段与 `thread` 查询参数并做百分号解码（兼容 `notification-projector.ts:154` 的 `encodeURIComponent` 与 `classification.rs:265` 的 `form_urlencoded`），避免手工字符串前缀切分在特殊字符或额外查询参数下误判。
- **`R1-R2`**：当管理员账号被降级为普通成员并在重连后 `can_review_join_requests == false`（`notifications.rs:249`）时，可顺手派发一次 `DismissFilter::JoinRequests`，清除降级前残留的加入申请横幅。
- **`R1-R3`**：建议调整 `design.md`“关键旅程录屏: 不录”的依据表述——明确系统通知中心横幅消失属于 OS 级可见行为、因无 Web/主窗口 UI 变更无法由 Playwright 录屏，可见结果通过 macOS 真实候选 `.app` 原生实测证据（含 `deliveredNotifications()` 核验与桌面原生验收表）验证，具备录屏权限时可附前后截图或短片作为补充。


### Author Resolutions

- `R1-C1`: `accepted` — 在 `design.md` §现状分析、§关键决策 #2 与 §接口与数据流补齐 `DesktopNotificationRecord.request_id: Option<String>` 定义、`notification_hint`（优先读帧体 `payload["request_id"]` / `payload["permission_request"]["request_id"]`，兜底 `hint.dedupe_key.strip_prefix("perm:")`）与 legacy 双路径提取规则，以及经 `delivery.rs` 向 macOS `userInfo` 与 Windows `Tag` 透传。
- `R1-C2`: `accepted` — 在 `design.md` §可复用能力、§关键决策 #4 与事件映射表补齐全部权限失效路径：`message.completed` 检查非 `pending` 的 `permission_requests` 逐条撤回；`relay.failed` 与 `message.discarded` 借助 `SessionCursorTracker` 有界 `message_id -> Vec<request_id>` 映射撤回关联审批横幅而不影响普通消息。
- `R1-C3`: `accepted` — 在 `design.md` §既有约束、§关键决策 #3 与 §接口与数据流在 `delivery.rs` 抽出统一 `os_notification_center_allowed` 守卫覆盖投递、选择性撤回与陈旧清理三条路径（Windows 隔离一律阻断；macOS 隔离阻断正式 `work.crewden.desktop`、放行独立非正式测试 bundle id），同步收紧审查安排与五端对齐矩阵中的 macOS 候选 `.app` 实测表述。
- `R1-W1`: `accepted` — 扩展 `DismissFilter::ReconcileUnreadConversations` 消费 `/im/v1/sync` 已返回的 `main_unread_count` / `unread_thread_count`（缺失字段回退 `row_unread > 0`），并在 §关键决策 #4 显式说明离线多话题单读边界。
- `R1-W2`: `accepted` — Windows 普通通知 `Tag` 改为 `n-<boot8>-<seq_hex>`（含进程启动 8 位随机十六进制前缀），避免客户端重启后与操作中心残留旧 Toast 碰撞覆盖。
- `R1-W3`: `accepted` — 统一 `dismiss_notifications(host, active, filter)` 签名，在 `delivery.rs` 内统一校验 `CREWDEN_SUPPRESS_OS_NOTIFICATIONS`、隔离守卫与 `host.with_notification_session(active, || ...)`。
- `R1-W4`: `accepted` — 已新增正式 delta-spec 文件 `docs/changes/feat-1156-desktop-notification-dismiss-on-read/specs/im/desktop-client.md` 并在 `design.md` §契约层增量中链接。
- `R1-R1`: `accepted` — 在 `design.md` 明确 `dismiss.rs` 使用 `url::Url` 解析路径段与百分号解码 `thread` 参数。
- `R1-R2`: `accepted` — 在 `design.md` 映射表纳入管理员重连降级（`can_review_join_requests == false`）派发 `DismissFilter::JoinRequests`。
- `R1-R3`: `accepted` — 已更新 `design.md` §本次审查安排中“关键旅程录屏”的依据表述。


## Round 2

### Metadata

- **reviewer**: `change-design-reviewer` (independent Gate 2 subagent `043a6b78-fb51-48a9-b5f1-f2c2834ceba2`)
- **target**: `docs/changes/feat-1156-desktop-notification-dismiss-on-read/{spec.md,design.md,specs/im/desktop-client.md}`
- **review_mode**: `delta`
- **mode_reason**: 针对 R1 全部问题修订及新增数据结构、统一隔离守卫、权限失效事件路径与正式 delta-spec 文件执行有界增量复审；未受影响的现状断言、WinRT API 可用性、Milestone 范围与零部署迁移边界引用 Round 1 证据。
- **started_at**: `2026-12-24T15:05:08Z`
- **completed_at**: `2026-12-24T15:05:50Z`
- **duration**: `42s`

### Verdict

**Approved** — `0 CRITICAL` / `0 WARNING` / `0 Recommendations`

### Coverage 与证据

- **本轮变化与波及面核验**：
  1. **权限审批 `request_id` 端到端数据流**：核对 `design.md` §现状分析、§关键决策 #2 与 §接口与数据流——`DesktopNotificationRecord` 已新增 `pub request_id: Option<String>`，`DeliveredNotificationMeta` 同时承载 `request_id`（macOS）与 `permission_tag`（Windows 摘要比对），双分类路径（生产 `notification_hint` 路径：`payload["request_id"]` → `payload["permission_request"]["request_id"]` → `hint.dedupe_key.strip_prefix("perm:")`；legacy 路径：`req_obj["request_id"]` / `payload["request_id"]`）与 `delivery.rs` 透传契约闭合，且与现有测试/调用方（`classification_tests.rs`、`hint_tests.rs`、`reads.rs`）兼容。
  2. **权限审批全失效事件路径**：核对 `design.md` §可复用能力、§关键决策 #4 与事件映射表——`permission.submitted`、`permission.resolved`、`message.completed`（扫描非 `pending` 的 `permission_requests`，对应 `agent-lifecycle.ts:134-137` 与 `collaboration.ts:296-308, 494`）、`relay.failed`（对应 `server.ts:923-961`，`message_id` 已确认由 `MessageRecords.event` 写入帧体）与 `message.discarded`（对应 `chat-streaming.ts:116`）全部覆盖，且通过 `SessionCursorTracker` 有界 `message_id -> Vec<request_id>` 索引保证不误删同会话未读普通消息。
  3. **统一 OS 通知中心访问守卫与 macOS 候选 `.app` 实测闭环**：核对 `design.md` §既有约束、§关键决策 #3、§接口与数据流与 §本次审查安排——`delivery.rs` 抽出统一 `os_notification_center_allowed` 守卫覆盖投递、选择性撤回与陈旧清理三条路径（Windows 隔离全阻断，同时修补既有 `deliver_os_notification` 隔离泄漏；macOS 隔离阻断 `MACOS_PRODUCTION_BUNDLE_ID = "work.crewden.desktop"`，放行独立非正式测试 bundle id）；`dismiss_notifications(host, active, filter)` 与 `deliver_os_notification` 一致地在 `host.with_notification_session(active, || ...)` 读锁内执行并校验 `CREWDEN_SUPPRESS_OS_NOTIFICATIONS`（`clear_stale_notifications` 保持不受该环境变量抑制而严格遵守隔离守卫）；五端对齐矩阵、审查安排、Runbook 与 Milestone 退出标准已移除 macOS 降级口子，可完整执行真实 `.app` 端到端实测。
  4. **重连拆分对账与 Windows 防重启碰撞 Tag**：核对 `ConversationUnreadSnapshot { has_main_unread, has_thread_unread }` 在 `ReconcileUnreadConversations` 中的匹配语义及缺失字段兼容兜底（回退 `row_unread > 0`），并显式声明离线多话题单读的协议边界；Windows 普通通知 Tag 升级为 `n-<boot8>-<seq_hex>`（≤ 28 字符，含进程启动 8 位随机十六进制前缀），彻底消除重启碰撞；`ConversationAll` 与 `JoinRequests` 直调 `RemoveGroupWithId`，其余走 `GetHistoryWithId` + `RemoveGroupedTagWithId` 且跳过无 tag 旧条目。
  5. **正式 delta-spec 校验**：核对新增 [`specs/im/desktop-client.md`](specs/im/desktop-client.md)——目标路径 `../../../../specs/im/desktop-client.md` 正确，锚定 `Requirement: Desktop 主窗口保持既有 IM 业务权限、原生通知直达与按服务及账号隔离` → `Scenario: 主窗口完整承载既有 IM 业务并支持原生通知直达`，逐字保留既有全部 `WHEN`/`THEN`/`AND` 保证，新增 `AND` 条款仅表达消费者可观察行为、不误伤等价实现；`python3 scripts/docs_check.py` 通过（257 maintained Markdown sources, 77 required routes）。
- **未受影响项引用（`retained_from: Round 1`）**：
  - `apps/desktop/src/notifications.rs`（724 行）、`apps/desktop/Cargo.toml` 与 `windows-0.62.2` `UI_Notifications` WinRT API 可用性、`apps/im-server/src/messaging.ts` 与 `chat-api.ts` 已读/标为已读链路、`M1-dismiss-on-read/.gitkeep`、五端对齐范围与无一次性部署迁移均无实质变化，沿用 Round 1 核实证据。

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮核实证据 | 状态 |
|---|---|---|---|
| `R1-C1` | `accepted` | `design.md` §现状分析、§关键决策 #2、§接口与数据流已补齐 `DesktopNotificationRecord.request_id`、`DeliveredNotificationMeta.permission_tag`、双分类路径提取优先级与 `delivery.rs` 透传 | `closed` |
| `R1-C2` | `accepted` | `design.md` §可复用能力、§关键决策 #4、事件映射表已补齐 `message.completed` 非 `pending` 审批扫描及 `relay.failed` / `message.discarded` 的 `message_id -> Vec<request_id>` 撤回路径 | `closed` |
| `R1-C3` | `accepted` | `design.md` §既有约束、§关键决策 #3、§接口与数据流已统一 `os_notification_center_allowed` 三路径守卫，消除 `--isolated-root` 与 macOS 候选 `.app` 实测冲突并修补投递隔离缺口；审查安排与五端矩阵已收紧 | `closed` |
| `R1-W1` | `accepted` | `design.md` §关键决策 #4、§接口与数据流已将 `ReconcileUnreadConversations` 升级为 `ConversationUnreadSnapshot` 消费 `main_unread_count` / `unread_thread_count` 并声明离线多话题单读边界 | `closed` |
| `R1-W2` | `accepted` | `design.md` §接口与数据流已将 Windows 普通通知 Tag 更新为 `n-<boot8>-<seq_hex>`（`OnceLock` 8 位随机前缀，≤ 28 字符） | `closed` |
| `R1-W3` | `accepted` | `design.md` §接口与数据流（L168-171、L202）已统一 `dismiss_notifications(host, active, filter)`，复用 `with_notification_session` 读锁与 `CREWDEN_SUPPRESS_OS_NOTIFICATIONS` | `closed` |
| `R1-W4` | `accepted` | 已新增 `docs/changes/feat-1156-desktop-notification-dismiss-on-read/specs/im/desktop-client.md` 并在 `design.md` 链接，逐字保留既有条款且通过 `scripts/docs_check.py` | `closed` |
| `R1-R1` | `accepted` | `design.md` 已明确 `dismiss.rs` 使用 `url::Url` 解析路径段并百分号解码 `thread` 查询参数 | `closed` |
| `R1-R2` | `accepted` | `design.md` 事件映射表已纳入管理员重连降级（`can_review_join_requests == false`）派发 `DismissFilter::JoinRequests` | `closed` |
| `R1-R3` | `accepted` | `design.md` §本次审查安排已更新“关键旅程录屏: 不录”的依据表述 | `closed` |

### Issues

无。

### Recommendations

无。
