# feat-1144-unread-anchor-and-thread-title: Review

## 范围与版本

- 本次问题与需求/设计位置：[spec.md](spec.md)、[design.md](design.md)、[prototype.html](prototype.html)
- 实际 `executed_base` / `validated_at`：`c959b6264fb2547d434b7f9d48789932518075ec`（PR `#920` head） / `c68c71129563e2e69f7e2ee8feef524b647e4c1c`
- 最终 `effective_base` / `effective_through` 与保留依据：`c959b6264fb2547d434b7f9d48789932518075ec` / `c68c71129563e2e69f7e2ee8feef524b647e4c1c`（所有 Round 1–3 缺陷均在独立复验中关闭；后续仅作 canonical specs 归并、review 归集与目录归档，不改变实现行为）
- 整体结论：**`Approved`**

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| IM 首次未读接口、`/read` 回执解耦与 Web/Desktop/iOS 三端单次锚定状态机 | `change-code-review`（独立审查者 `1cb7d6c5`，full + patch + closure） | `pass` | R1–R3 全量核对 `c959b6264..c68c71129`；`check_source_size.py`（1240 文件 0 阻断）、`check:client-contracts`、`inventory:contracts`（241/241）、`pnpm typecheck`、`test_runtime_dependency_contract.py`（16/16）、`apps/im-server` 单测（`unread-anchor` + `threads`/`thread-unread-navigation`/`message-receipt-semantics` 全部通过）、Web Vitest（5 文件 176/176 通过）、iOS `NanoIMTests` 全量与 R3 增量 20/20 通过；F1–F6、F8 全部关闭且 F7 验证无回归。 |
| 最终 delta-spec 校对（`conversations-messages` / `web-chat-ux` / `ios-client`） | `change-code-review`（独立审查者 `1cb7d6c5`，`corrected-delta`） | `pass` (`aligned`) | R3 核对 `specs/im/{conversations-messages,web-chat-ux,ios-client}.md` 与长青契约标题/Scenario 完全一致，`## MODIFIED Requirements` 消除旧默认落底冲突且保留全部既有 Scenario。 |
| 主会话与侧边话题真实视觉与交互体验（Web/Desktop 与 iOS） | `frontend-experience-review`（独立审查者 `258e05cd`，full + closure） | `pass` | 隔离活栈（`127.0.0.1:57583` / `57585`）在真实 Chromium（1440×900、960×800、390×844，中英文）与已启动 iPhone 17 Pro 模拟器（`NanoIM.app` `feat1144r2`）实测：克制灰字细线分隔线（无紫色胶囊、无分界数字、首条未读气泡无高亮）、顶部「↑ 1 条未读话题 ×」胶囊与分隔线清晰避让（Web `48.98px`、iOS `~16pt` 间距 `ios-r2-01`）、短未读主会话与话题同屏无多余留白且无残留回底胶囊（`ios-r2-02`/`ios-r2-03`/`r09`）、侧边话题右下角胶囊不遮挡输入框与消息操作。 |
| 主会话与侧边话题端到端阅读、滚动与回执隔离旅程 | `product-journey-review`（独立审查者 `258e05cd`，full + closure） | `pass` | 真实 Chromium 与 iPhone 17 Pro 模拟器实测：超屏单条长回复进门停顶部且不误清未读、阅读中途来新消息零回跳不拉底、Web SPA 热缓存重入正确锁定新 `first_unread_message_id`、话题回底点击与中途上滑打断不卡死、落底请求携带 `receipt_message_ids: []` 仅清个人未读、无未读与 `?message_id=` 显式定位回归正常、零页面错误与零本单控制台错误。 |

## Findings 与关闭

所有 Round 1–2 审查发现（共 8 项：`F1`–`F8`）均已修复并经独立审查者确认关闭，最终存活 findings 为空（`[]`）：

- **F1**（`use-chat-visit.ts:63`、`use-chat-history.ts:54-65,286-309`，High / CONFIRMED）：Web 暖缓存重入 5 分钟内可能锁住旧 `first_unread_message_id`。Resolution：新增 `refetchOnMount: "always"` 与进入时 `visitUnreadBaselineRef`（`dataUpdatedAt` 基线），仅在新 fetch 完成后锁定。独立关闭：组 1 R2 (`cb3042268`) + 组 2 R2 实测 SPA 暖缓存重入 (`hot-cache SPA re-entry`) 确认 `closed`。
- **F2**（`use-thread-scroll.ts:192,629-645`，High / CONFIRMED）：侧边话题自动回拉旧页后 `prependAnchorRef` 覆写首次未读锚定位置。Resolution：`onAnchored` 清空 `prependAnchorRef` 且 `paging` 期间跳过记录，补充多页回拉回归单测。独立关闭：组 1 R2 (`cb3042268`) 确认 `closed`。
- **F3**（`ThreadView.swift:113,665,745-748`，High / CONFIRMED）：iOS 短未读话题锚定后 `followsTail` 未回正，导致 1 屏话题残留右下角「回到底部」胶囊。Resolution：无条件追踪 `isCurrentlyNearTail`，落定后回正 `followsTail = true`。独立关闭：组 1 R2 + 组 2 R2 iPhone 17 Pro 实测 (`ios-r2-02`) 确认 `closed`。
- **F4**（`ThreadView.swift:200-208,684,772,804`，High / CONFIRMED）：iOS 话题首帧依赖可能陈旧的 `root.thread?.unread_count` 导致与实时未读竞态。Resolution：`ThreadView.init` 无条件等待 `window.hasCapturedInitialUnread` 再释放首帧护盾与尾滚，补单测。独立关闭：组 1 R2 (`cb3042268`) 确认 `closed`。
- **F5**（`ConversationView.swift:12-28,573`，Medium / CONFIRMED）：`ConversationView` 默认初始化 `unreadAnchor` 晚于 Frame 0 `.defaultScrollAnchor`。Resolution：显式 `init` 在 Frame 0 前初始化 `_unreadAnchor` 与 `_scrollState.deferAutoLatest`。独立关闭：组 1 R2 (`cb3042268`) 确认 `closed`。
- **F6**（`specs/im/{web-chat-ux,ios-client}.md`，Medium / CONFIRMED）：delta-spec 缺 `## MODIFIED Requirements`（R2 另发现标题与第 3 条 Scenario 对齐偏差）。Resolution：补全与长青文档逐字对齐的 `## MODIFIED Requirements`。独立关闭：组 1 R3 (`c68c71129`) 确认 `closed`（`corrected-delta: aligned`）。
- **F7**（组 2 F1，`ConversationView.swift` / `ChatScrollCoordinator.swift` / `ChatScrollPolicy.swift`，Blocking / CONFIRMED）：iOS 主会话顶部「↑ 1 条未读话题 ×」悬浮胶囊遮挡「以下为新消息」分隔线。Resolution：`ChatScrollPolicy.locate(_:viewportY:)` 与 `anchorToUnreadTop` 在上方存在未读话题时预留 `56pt` 顶部避让并由 `restore` 自然钳制不留白。独立关闭：组 2 R2 iPhone 17 Pro 实测 (`ios-r2-01`) + 组 1 R2 确认 `closed`。
- **F8**（`ThreadView.swift:116,777-785,856-860`，High / CONFIRMED）：R2 修复 F4 后，无未读多回复 iOS 话题确认零未读翻回 `followsTail = true` 时缺少显式滚底触发。Resolution：新增 `initialTailScrollToken` 在零未读确认且 `!isCurrentlyNearTail` 时无动画滚至尾部。独立关闭：组 1 R3 (`c68c71129`) 确认 `closed`。

## 流程收口

### 跨场景保留说明（Platform Parity）

| 场景/端 | 判断 | 测试 | 理由 |
|---|---|---|---|
| people/Web | retained | src/IM/frontend/src/features/people/people-directory-page.test.tsx | 本单仅在聊天主时间线与话题首屏查询新增可选 `first_unread_message_id` / `viewer_last_read_message_id` 及阅读锚定与话题回底交互，未改动同事通讯录契约与界面。 |
| people/iOS | retained | src/IM/ios/UITests/LocalFirstLaunchUITests.swift | 本单仅在原生聊天 `ConversationView` 与 `ThreadView` 同步首次未读锚定、未读分隔线与话题回底胶囊，未改动原生通讯录界面与契约。 |

- 重要目标和关键设计覆盖：M1（共享契约与 IM 服务端）、M2（Web/Desktop 共享前端）、M3（iOS 原生同步）、M4（隔离实测、双组独立审查、契约归并与归档）全部完成；拆出的「话题常驻标题」严格保持在范围外（保留于 `deferred-thread-title-notes.md`）。
- 开放问题 / pending / inconclusive：无。
- 最终 delta 校对（适用时）：`aligned`（组 1 R3 独立确认），已归并至 `docs/specs/im/{conversations-messages,web-chat-ux,ios-client}.md` 并同步更新 `docs/specs/im/spec.md` Requirement 计数（`55→56`、`67→68`、`49→50`）。
- 版本变化后保留 / 补验的判断与依据：R3 (`cb3042268..c68c71129`) 仅修改 iOS `ThreadView.swift` 零未读初始滚底与两份 delta-spec 标题/Scenario，R2 的 Web/Desktop 与 iOS 未读/短未读/顶栏避让体验与旅程证据全部保持有效。
- 关键旅程录屏（适用时）：已录制最终 Web 端连续关键旅程视频（33.3s，1440×900，H.264 MP4 `yuv420p` + `faststart`，含桌面端主会话长未读锚定/中途来新消息零回跳/回底清未读、侧边话题长未读锚定/回底胶囊、短未读同屏不留白、无未读与 `?message_id=` 显式定位），保存于 `/Users/czj/.cache/nano-evidence/journeys/feat-1144-unread-anchor-and-thread-title/journey-web-unread-anchor.mp4`，并附 6 张作者截图及 15 张独立审查者 Web + iPhone 17 Pro 模拟器实测截图（`gate4-review/`）。
- 测试资源回收结果 / 例外保留项、owner 与回收触发：隔离 E2E 栈已通过 `./scripts/e2e-down.sh` 停止（IM `57583`、Vite `57585` 与 Gateway 均已退出），临时运行文件已清理；PR 提交后按规则保留开发 worktree，待 PR 合入后再清理。
- 交付范围与剩余事项：分支 `unit/feat-1144-unread-anchor-and-thread-title` 堆叠于仍处于 OPEN 的 PR `#920`（`unit/bugfix-1129-message-receipt-semantics` @ `c959b6264`），PR 目标先指向 `unit/bugfix-1129-message-receipt-semantics`，待 `#920` 合入后切换 base 至 `develop`；不自动 merge。
