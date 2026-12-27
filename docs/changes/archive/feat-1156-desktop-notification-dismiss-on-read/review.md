# feat-1156: Review

## 范围与版本

- 本次问题与需求/设计位置：`docs/changes/archive/feat-1156-desktop-notification-dismiss-on-read/{spec.md,design.md,design-review.md,specs/im/desktop-client.md}`
- 实际 `executed_base` / `validated_at`：`1397d0caeb2815e6e1360da0975970a8ddb70560` / `7e047e17a8dd57ccaa02cb899adb15c820118d4f`
- 最终 `effective_base` / `effective_through` 与保留依据：`1397d0caeb2815e6e1360da0975970a8ddb70560` / `7e047e17a8dd57ccaa02cb899adb15c820118d4f`（仅归档目录移动与 `review.md` 收口，产品与契约源码零变化，独立审查结论完整保留）
- 整体结论：`Approved`

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| S1：桌面端读完或右键标为已读后仅清除该会话横幅（保留其他未读会话） | `change-code-review` + `product-journey-review`（独立审查者 `b2dc09b7`，R2 `closure + delta`） | pass | `macos-real-app-journey.log` Stage 4（`7e047e17a`）：候选 `crewden-desktop` `.app` + 真实隔离 `im-server` 读完 `convA` 后仅清 `convA` 横幅并保留 `convB` 与 `convMuted`；`dismiss_tests.rs` 与 `dismiss_stream_tests.rs` 通过 |
| S2：其他设备读完后桌面系统通知中心同步清除（含断网重连同步） | `change-code-review` + `product-journey-review`（独立审查者 `b2dc09b7`，R2 `closure + delta`） | pass | `macos-real-app-journey.log` Stages 3–6 验证跨端已读经真实 `/im/ws/user` 同步撤回常驻后台桌面横幅；断网重连 `ReconcileUnreadConversations` 由 `dismiss_tests.rs` 与 `dismiss_stream_tests.rs` 覆盖 |
| S3：点进会话停在历史位置、未读未清零时不提前清除横幅 | `change-code-review` + `product-journey-review`（独立审查者 `b2dc09b7`，R2 `closure + delta`） | pass | `macos-real-app-journey.log` Stage 2（局部已读后 `unread:2,main:1,thread:1` 保留全部 5 条横幅）+ `dismiss_tests.rs` / `dismiss_stream_tests.rs` Step 4 |
| S4：群主聊天与单个群话题独立清除、互不误伤 | `change-code-review` + `product-journey-review`（独立审查者 `b2dc09b7`，R2 `closure + delta`） | pass | `macos-real-app-journey.log` Stages 3–4（读完话题仅清 `/chat/c_wdfcsq?thread=...`，主聊 x2 与其他会话保留；再读主聊后 `convA` 全清）；`dismiss_tests.rs` 覆盖主聊、单话题与全会话匹配 |
| S5：静音会话中的 `@提及` 在已读后清除、仅静音不误清 | `change-code-review` + `product-journey-review`（独立审查者 `b2dc09b7`，R2 `closure + delta`） | pass | `macos-real-app-journey.log` Stage 5A（对 `convB` 切换静音保持 2 条横幅）与 Stage 5B（读完静音群后清除 `@mention` 剩 `convB`）；`dismiss_tests.rs` 核验同步对账保留静音原始未读 |
| S6：工具权限审批被处理或结案失效后自动撤回（且未结案审批不被未读清零误清） | `change-code-review` + `product-journey-review`（独立审查者 `b2dc09b7`，R2 `closure + delta`） | pass | `c3f9c6706` 关闭 `F1`：活跃成员未读归零/重连对账保留待处理审批横幅；`permission.submitted` / `permission.resolved` / `message.completed` 失效 / `relay.failed` / `message.discarded` 定向撤回目标审批（`dismiss_tests.rs`、`dismiss_stream_tests.rs`、`toast.rs`、`macos-native-notification-center.log` Stage 1） |
| S7：团队加入申请全部处理完后自动撤回（含管理员降级） | `change-code-review`（独立审查者 `b2dc09b7`，R1/R2） | pass | `reads.rs` 待审清零与 `notifications.rs` 管理员降级均派发 `DismissFilter::JoinRequests`，`dismiss_stream_tests.rs` 覆盖（含 `session_tx`） |
| S8：被移出会话或会话解散后同步清除残留横幅 | `change-code-review`（独立审查者 `b2dc09b7`，R2） | pass | `dismiss_filter_for_sync_items` 剔除 `is_member == false` / `is_observer == true` 与已解散会话，同步清除消息与审批横幅（`dismiss_tests.rs`） |
| S9：账号、服务与隔离实例边界保护 | `change-code-review` + `product-journey-review`（独立审查者 `b2dc09b7`，R2） | pass | `DismissFilter::matches` 严格按 `notification_scope` 隔离；`delivery.rs` 统一 `os_notification_center_allowed` 守卫覆盖投递、撤回、陈旧清理与内部诊断摘要，隔离测试实例不触碰正式 `work.crewden.desktop` |
| Q1：Windows `Group`/`Tag`、防重启碰撞、WinRT 签名与旧版无 tag 兜底 | `change-code-review`（独立审查者 `b2dc09b7`，R2） | pass | `c-`/`p-`/`j-` 分组与含随机启动前缀 `n-<boot8>-<seq>` / `p-<24hex>` 标签均 ≤ 28 字符，WinRT `windows-0.62.2` API 签名核验一致；Windows 交互通知中心画面作为本机主机缺口如实记入下方桌面原生验收表，并由 PR `windows-2025` CI 覆盖编译与测试 |
| 最终 delta 校对（`docs/specs/im/desktop-client.md`） | `change-code-review`（独立审查者 `b2dc09b7`，R2 `corrected-delta`） | aligned | `docs/specs/im/desktop-client.md`（L3、L123）与 `specs/im/desktop-client.md` 逐句对齐，保留全部既有条款并与最终实现一致 |

## 桌面原生验收表

桌面操作范围：通知

| 桌面操作 | 客户端 | 验收 | 受审提交 | 系统输入 | 最终观察 | 证据或原因 |
| --- | --- | --- | --- | --- | --- | --- |
| 通知 | macOS WKWebView | 实测 | `7e047e17a` | 隔离候选 `CrewdenCandidate1156.app`（`CFBundleIdentifier=work.crewden.desktop.e2e-1156`、`--isolated-root`、`--background`）连接本地独立 IM 服务，触发 5 条系统横幅并依次执行局部已读、单话题已读、会话全已读、静音切换与静音 `@提及` 已读 | macOS `NSUserNotificationCenter` 实测按 5→5→4→2→2→1→0 精准撤回并保留未读会话 B，退出清零且正式 `/Applications/Crewden.app` 零干扰 | `~/.cache/nano-evidence/journeys/feat-1156-desktop-notification-dismiss-on-read/macos-real-app-journey.log` |
| 通知 | Windows WebView2 | 缺口 | — | — | — | 本机仅具备 macOS 环境，无可用 Windows 交互桌面；共享撤回逻辑、Toast 分组标签与 WinRT 调用已通过跨平台测试及签名核验，编译与 wire contracts 由 PR `windows-2025` CI 覆盖 |

## Findings 与关闭

- `F1`（`HIGH`，`CONFIRMED`）：IM 服务端写待审权限时不递增 `unread_count`，导致活跃成员会话在 `unread_count == 0` 时的重连同步或 `message.receipts_changed` 误清待处理工具审批横幅。**Resolution (`c3f9c6706`)**：在 `dismiss.rs` 新增 `DeliveredNotificationMeta::is_permission()`，使普通消息已读与活跃成员对账不误清待处理审批（退群 `is_member == false` / `is_observer == true` / 解散仍全清）；Windows 拆出独立 `p-` 权限分组并支持 O(1) `RemoveGroupedTagWithId`。**关闭依据**：独立审查者 R2 复审 diff 与 `cargo test --lib notifications::`（23/23 通过），状态 `closed`。
- `F2`（`HIGH`，`CONFIRMED`）：首轮 macOS 原生验证仅基于内存桩与测试运行器，缺少真实候选 `crewden-desktop` `.app` + 真实隔离 `im-server` 端到端链路。**Resolution (`7e047e17a`)**：在 `reload_token` 门控的 `/desktop/internal/status` 暴露无正文/无作用域的 `delivered_notifications` 摘要，并使用构建自 `7e047e17a` 的 `CrewdenCandidate1156.app` 直连本地独立 `im-server` 完成 6 阶段真实系统通知中心实测（`macos-real-app-journey.log`）。**关闭依据**：独立审查者 R2 核验原始脚本、隐私/隔离边界与实测日志，状态 `closed`。
- `F3`（`LOW`，`CONFIRMED`）：路径段解码误用 `form_urlencoded` 会将字面 `+` 转为空格、`windows_direct_remove_group` 存在冗余路径往返、`demoted_member` 测试未填充 `session_tx`。**Resolution (`c3f9c6706`)**：改用 RFC 3986 `percent_decode_segment`、直接哈希分组、补齐测试 `session_tx` 与 `+`/`&` 回归断言。**关闭依据**：独立审查者 R2 复审通过，状态 `closed`。
- 当前存活 findings：无。

## 流程收口

- 重要目标和关键设计覆盖：`spec.md` S1–S9 与 `design.md` M1 退出标准全部闭合；`cargo test --manifest-path apps/desktop/Cargo.toml --lib notifications::` 23/23 通过（0 警告），`check_source_size.py` 阻断 0 份，`docs_check.py` 与 `check_platform_parity.py`、`check_desktop_acceptance.py` 全通过。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对（适用时）：`aligned`（已归并至 `docs/specs/im/desktop-client.md` 并更新 `> 对齐: feat-1156`）
- 版本变化后保留 / 补验的判断与依据：`7e047e17a` 为最终产品代码版本；其后仅执行 `docs/changes/` 归档移动与写入本 `review.md`，未改动任何产品代码或契约正文，全部审查结论与 macOS 实测证据有效保留。
- 关键旅程录屏（适用时）：不适用 — 系统通知中心横幅消失属于操作系统壳层可见行为，不涉及 Web 或主窗口页面布局/控件/动效变更，已按《桌面原生验收表》以真实候选 `.app` 原生 `NSUserNotificationCenter` 实测日志交付。
- 测试资源回收结果 / 例外保留项、owner 与回收触发（适用时）：已回收 — 临时测试 bundle `/tmp/crewden-e2e-1156-real`、临时隔离目录与临时 `im-server` 进程均已在测试脚本 `finally` 中停止并删除，正式 `/Applications/Crewden.app` 未受影响。
- 交付范围与剩余事项：推送 `unit/feat-1156-desktop-notification-dismiss-on-read` 并向 `develop` 创建 PR，等待远端 CI（含 `windows-2025` 与 `macos-15`）全部通过后交用户确认合入。
