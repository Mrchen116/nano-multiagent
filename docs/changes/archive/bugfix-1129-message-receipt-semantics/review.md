# bugfix-1129 全端消息回执语义修复验收

## 范围与版本

- executed_base: `48df81c246a8bdd6b360f9ac5283135fb6746576`
- validated_at: `9349d900e`
- effective_through: `HEAD`
- 整体结论：Approved（独立设计审查 Round 2 通过，独立代码审查 Round 2 通过，全端隔离测试与契约门禁全部通过）。
- 覆盖 [incident](incident.md) 全部四个 Requirement 与 [design](design.md) M1–M5。

## 审查结果

| 业务问题 | 能力与执行者 | 判断 | 可复核结果及限制 |
|---|---|---|---|
| 共享契约、生成物与 IM 服务端回执语义解耦 | change-code-review，独立审查 Round 2 | pass | `im-chat-http.ts`、`desktop-http.ts`、`runtime-rpc.ts`、`runtime-product-call.ts`、`runtime-notification.ts` 及生成物（`generated_desktop_http.rs`、`NativeHTTPValidation.js`）均通过 `generate-client-contracts --check`、`generate-desktop-http --check` 与 `inventory:contracts`（6063 观测、54/54 IM 探测、0 错误）。`apps/im-server` `message-receipt-semantics.test.ts`、`threads.test.ts`、`gateway-delivery-receipts.test.ts` 共 11/11 通过，覆盖逐条 `read_message_ids`、列表传 `[]` 清红点不发已读、旧客户端兼容、`sync`/`syncCursor` `pending_receipt_message_ids`、退群清理 `status=0` 与排除 `is_stale=1`/PA 排除会话。 |
| Agent 全路径严格模型送达与已读回执（话题直答、External CLI、SingleThread） | change-code-review，独立审查 Round 2 | pass | 覆盖 DSH/CLI 话题直答（先持久入队再 `accepted`，真实模型消费 `worker.thread.consumed` 才推进 `sent`+`read`，非 steer CLI 隔离活跃/排队轮次，并发 M2 不被 M1 回复误标且崩溃回退主 Inbox）、External CLI 主引擎（SQLite 持久化 `pending_inbox_delivered` 含合批与 Codex `steer` 隔离、`host-gateway` 拉图+轻量 trace+`inbox.prepare` 脱敏兼容）与 SingleThread 群聊（`trackReceipt` + seq 隔离 `turn_model_output`）。PA/DSH/CLI 专项及回归测试（37/37 跨包核心回归 + 88/88 M2 回归）与隔离内存端到端实测（3/3 场景）全部通过。 |
| Web 与 Desktop 前端可见性已读、送达与刷新 | change-code-review，独立审查 Round 2 | pass | 前端 Vitest 全量相关套（12 文件 361 测试，复验核心 7 文件 97/97）通过，覆盖失焦不标已读、重新获焦触发、`IntersectionObserver` 仅标可见消息、向上浏览与历史上下文模式逐条已读、列表「标为已读」传 `[]`、失败不锁死重试、`syncCursor`/话题/上下文/详情送达确认、`chat-stream-reducer` 保留 `receipts` 与 `MessageReceipt` 移出成员不残留。 |
| Desktop（macOS / Windows）Rust 后台送达确认 | change-code-review，独立审查 Round 2 | pass | `apps/desktop/src/delivery_receipts.rs` 与 `notifications.rs` 使用生成契约 `desktop_http::RECEIPTS` 运行非阻塞后台确认任务（支持 401 刷新、100 条批处理与指数退避，永不调 `/read`），`cargo test` `notifications::tests` 16/16 通过。 |
| iOS 原生回执语义与话题实时刷新 | change-code-review，独立审查 Round 2 | pass | `ChatReadReceipts`（送达/已读独立队列、`:relay:` 过滤、401/408/429 重试、`markConversationAllRead` 传 `[]`）、`ChatVisibleReceiptTracker`（底部输入框扣除）、`ConversationView`/`ThreadView`（`scenePhase == .active`、`.onAppear` 同步可见 ID、媒体预览遮挡计入 `isOccluded`）与 `ChatEventProcessor`（`message.receipts_changed` 刷新 `threadRevision`）全部落地。真机模拟器 `xcodebuild` 复验通过（`ChatReceiptSemanticsTests` 10/10、`ThreadViewCacheRenderingTests` 9/9，M4 全组 153/153），`check-http-transports.py` 与 `native-http-projections.ts` 均通过。 |
| 契约文档同步（delta-spec）与架构/大小门禁 | change-code-review，独立审查 Round 2 | aligned | `docs/specs/im/conversations-messages.md`、`docs/specs/im/gateway-relay.md`、`docs/specs/gateway/global-agent.md` 与实现一致；`AGENTS.md` 包边界无违例；所有新建及存量 <=800 行生产文件均未越线（`delivery_receipts.rs`: 229、`thread-consumption.ts`: 129、`use-visible-read-receipts.ts`: 243、`read-receipts.ts`: 97、`ChatVisibleReceiptTracker.swift`: 113、`cli-workers.ts`: 753、`message-pane.tsx`: 747、`ChatModels.swift`: 774）。 |

## Findings 与关闭

独立代码审查 Round 1 发现的 3 项严重项、3 项提醒项与 2 项细项已于 Round 2 全部修复并复验关闭：

- **R1-CRIT-1（closed）**：`thread-delegations.ts` `collectReplyReadReceiptIds` 移除宽泛的 `delivered_at <= replyStartedAt` 兜底，严格收紧为 `consumed_at IS NOT NULL OR replyTo`；`settlePendingOnReply` 保留未消费并发消息不被提前结算，补齐并发 M2 回归测试。
- **R1-CRIT-2（closed）**：`ThreadConsumptionTracker` 拆分为 `pending`（活跃轮）与 `queued`（下一轮排队），非 steer CLI worker（Claude / Antigravity / ACP）在运行中收到 M2 时入 `queued`，仅在 M1 正常结束后 `promoteQueued`，杜绝 M1 输出/收尾误报 M2 已消费；补齐回归测试。
- **R1-CRIT-3（closed）**：iOS `ConversationView` 与 `ThreadView` 在 `.onAppear` 绑定回调后立即同步 `visibilityTracker.visibleIDs`，`ConversationView` `.onDisappear` 同步复位 tracker，避免首屏几何回调早于 `.onAppear` 导致漏报初始可见消息。
- **R1-WARN-1（closed）**：移除 `chat-api.ts` `searchMessages` 无效送达调用（搜索接口仅返回摘要，点开命中项由 `getMessageContext`/`getMessageDetail` 与 `syncCursor` 覆盖），同步更新单测与 `conversations-messages.md`。
- **R1-WARN-2（closed）**：`HostEventLedger` `turn_model_output` 增加 `last_output_seq` 并在 `lookupInput` 按 `last_output_seq >= input.seq` 判定，隔离同轮 Codex mid-turn `steer` 与先前输出；补齐回归测试。
- **R1-WARN-3（closed）**：`ChatStore.activeMediaCoverCount` 追踪 `ChatMessageView` 两处 `.fullScreenCover` 图片/画廊预览并纳入 `ConversationView.isOccluded` 与 `ThreadView.isOccluded`。
- **R1-NIT-1 & R1-NIT-2（closed）**：iOS `ChatReadReceipts` 过滤 `:relay:` 临时 ID；`global-agent.ts` `/stop` 与停词释放路径统一补刷 `released.consumedMessageIds`。
- **CI 复核与 `origin/develop` 同步修复（closed）**：
  - 合并最新 `origin/develop`（含 `feat-1134` 四栏布局与 `refactor-1137` 通知模块拆分），将 `MessagePane`/`ThreadColumn` 隐藏态（`!solved.visible.main`、`!solved.visible.thread`、`slot3Superseded`）接入可见已读遮挡判定，并将桌面送达确认接入拆分后的 `notifications.rs` 与 `notifications/delivery_receipt_tests.rs`，重新生成 `NativeHTTPValidation.js` 与 `generated_desktop_http.rs`。
  - 修复 `packages/dsh-integration/src/local-workers/manager.ts` 直接从 `@nano/cli-runtime` 导入 `ThreadConsumptionTracker` / `isValidCliModelOutputDetail`，消除单测 mock `./drivers.js` 导致的 3 个后端分片失败。
  - 修复 `packages/cli-runtime/src/mcp/host-gateway.ts` 仅在含光栅图或脱敏改写时调用 `inbox.prepare`（纯文本未脱敏读取直接由 `InboxStore.commitRead` 核验 `reads.digest`），恢复 `cli-pa-identity.test.ts` 且保持图片与脱敏读取摘要严校验。
  - 修复 `use-visible-read-receipts.ts` 仅在存在 `receipts_requested === true` 待追踪消息时创建 `IntersectionObserver` 并安全调用 `observer?.unobserve?.(el)`，修复 `message-image.test.tsx`。
  - 补齐下方《桌面原生验收表》中 `通知` 的 macOS/Windows 缺口声明。

## 流程收口

- 重要目标与关键设计覆盖：Agent 严格模型上下文送达/正文读取回执与真人多端同步送达/前台获焦未遮挡可见区逐条已读回执、列表清红点不发已读、退群清理及 iOS 话题实时刷新均已完整覆盖并复验。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对：已同步更新 `docs/specs/im/conversations-messages.md`、`docs/specs/im/gateway-relay.md`、`docs/specs/gateway/global-agent.md`，与最终实现一致。
- 证据边界：所有验证均在隔离 worktree、内存 IM/节点实栈、Vitest、Rust `cargo test` 及 iOS 模拟器完成；未合入、未部署、未接触生产数据与线上运行服务。

### 关键场景复核

| 场景/端 | 判断 | 测试 | 理由 |
|---|---|---|---|
| people/Web | retained | src/IM/frontend/src/features/people/people-directory-page.test.tsx | 本单仅改动聊天消息送达/已读回执契约与读写逻辑，未触及同事目录、找人搜索与成员资料页，已核对 `people-directory-page.test.tsx` 既有目录/搜索用例仍完全适用 |
| people/iOS | retained | src/IM/ios/UITests/LocalFirstLaunchUITests.swift | 本单仅改动 iOS 聊天主时间线/话题回执与同步确认，未触及原生找人目录与同事页，已核对 `testTeamSearchCreationAndPreferences` 场景边界未受影响 |

## 桌面原生验收表

桌面操作范围：通知

| 桌面操作 | 客户端 | 验收 | 受审提交 | 系统输入 | 最终观察 | 证据或原因 |
| --- | --- | --- | --- | --- | --- | --- |
| 通知 | macOS WKWebView | 缺口 | — | — | — | 隔离 Agent 会话未安装并运行交互式签名桌面客户端，未在 macOS 系统通知中心实测后台收件触发送达确认、通知展示与点击唤起；后台流与送达确认契约仅由 `apps/desktop/src/notifications/delivery_receipt_tests.rs` Rust 单元回归补充验证，待人工或实机桌面客户端复核 |
| 通知 | Windows WebView2 | 缺口 | — | — | — | 当前开发与验证环境为 macOS，无可用 Windows 交互桌面会话，未在 Windows 通知中心/Toast 实测后台收件送达确认与通知点击唤起；由 CI Windows wire contracts 与 Rust 单元回归补充覆盖，待 Windows 实机复核 |
