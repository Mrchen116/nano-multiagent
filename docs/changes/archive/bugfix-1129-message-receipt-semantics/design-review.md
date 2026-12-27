# bugfix-1129 设计审查记录

## Round 1

- reviewer: Independent Gate 2 Design Reviewer (`69936cd6-74e5-49f8-8c14-bbdfe57804bc`)
- target: `incident.md`、`design.md`（基线 `origin/develop` `48df81c24`）
- review_mode: full
- mode_reason: 首轮独立 Gate 2 全量设计审查，逐项核对 `incident.md`、跨端契约、服务端、Agent 运行时及三端实现代码

### Verdict

Changes Requested（7 CRITICAL / 5 WARNING）

### Coverage 与证据

已逐一对照 worktree 源码核验：`packages/product-contracts/src/im-chat-http.ts`、`desktop-http.ts`、`runtime-rpc.ts`、`runtime-notification.ts`、`apps/im-server/src/schema.sql`、`messaging.ts`、`message-records.ts`、`gateway-delivery-receipts.ts`、`personal-agent.ts`、`packages/personal-assistant/src/global-agent.ts`、`inbox.ts`、`thread-delegations.ts`、`single-thread.ts`、`packages/dsh-integration/src/inbox-delivery.ts`、`chat-scope.ts`、`index.ts`、`global-mode.ts`、`local-workers/manager.ts`、`packages/cli-runtime/src/runtime/cli-main-runtime.ts`、`cli-workers.ts`、`ledger/event-ledger.ts`、`mcp/host-gateway.ts`、`src/IM/frontend/src/`、`apps/desktop/src/notifications.rs`、`src/IM/ios/NanoIM/Features/Chat/` 与 `scripts/check_source_size.py`。

### 历史问题闭环

首轮，无历史问题。

### Issues

- **R1-C1 (CRITICAL)**：`syncCursor` 未返回 `pending_receipt_message_ids`，而 Web 仅调用 `view=cursor`；Desktop `sync_conversations_and_cursor` 也未消费该字段。
- **R1-C2 (CRITICAL)**：DSH 直答子会话不在 root `bindings` 中，且 `subagents.prompt` 写入的是 `source: { kind: "user", rpcId }`，原 `InboxDelivery` 匹配方案无法触发。
- **R1-C3 (CRITICAL)**：`InboxStore.prepareRead` 硬校验文本与图片数量，`host-gateway.ts` 未拉取 `inbox.image` 且脱敏后直接调 `inbox.prepare` 会抛错打断 `inbox(read)`。
- **R1-C4 (CRITICAL)**：`CliMainRuntime` 收到的是 `source.kind === 'system'`（非 `'nano-system'`），且缺合批全量追踪与 Codex 中途 `steer` 的先后顺序隔离。
- **R1-C5 (CRITICAL)**：SingleThread 主人内部群未向 `session.submit` 透传群聊回执门控标识，且 CLI `event-ledger.ts:lookupInput` 终态/进行中两分支 `providerDelivered` 需明确。
- **R1-C6 (CRITICAL)**：Desktop Rust 缺少 `desktopUpstreamHttp.receipts` 注册会被 `inventory:contracts` 阻断，且需非阻塞发送与 401 token 刷新。
- **R1-C7 (CRITICAL)**：`message-records.ts` 过滤 `is_stale=0` 必须在 `WHERE` 而非 `LEFT JOIN`；`replyDelegatedThread` 兜底不得误标回复途中新到达消息；`markDelegatedDeliveredAndRead` 须加 `AND read_pending=0`。
- **R1-W1 (WARNING)**：明确 `chatRelayHttp.receipts` 必填字段与 iOS 结构体编码，及 `markConversationRead` 校验 `c.is_member`。
- **R1-W2 (WARNING)**：`CliWorkers.deliverThread` 同步补传 `messageId`、`mode` 与 `images`。
- **R1-W3 (WARNING)**：`chat-workspace-page.tsx` 不吞 `onReadMessage` 错误；明确 Web 宽屏/移动端遮挡与历史模式边界；`MessageReceipt` 关闭重置并防移出成员残留。
- **R1-W4 (WARNING)**：iOS `confirmMessageDelivery` 401 改为重试；控制 `message-pane.tsx`（740 行）与 `cli-workers.ts`（694 行）不超 800 行门禁。
- **R1-W5 (WARNING)**：`worker.thread.consumed` 应定义在 `runtime-notification.ts`。

### Author Resolutions

- R1-C1..R1-C7 与 R1-W1..R1-W5 全部接受并已逐项修订至 `design.md`（见 `design.md` Changelog 与对应章节），提请 Round 2 独立复审。

## Round 2

- reviewer: Independent Gate 2 Design Reviewer (`69936cd6-74e5-49f8-8c14-bbdfe57804bc`)
- target: 修订后的 `design.md` 与 `design-review.md`
- review_mode: delta
- mode_reason: 逐项复验 Round 1 的 7 项 CRITICAL 与 5 项 WARNING 闭环情况及是否引入新阻塞项

### Verdict

Approved（0 CRITICAL / 0 WARNING）

### Coverage 与证据

已逐项交叉核对 worktree 实际代码与 schema：R1-C1..R1-C7 与 R1-W1..R1-W5 均已闭环，无新引入阻塞项。

### 历史问题闭环

- R1-C1..R1-C7：全部 Closed（`syncCursor` + `sync` 返回 `pending_receipt_message_ids` 且三端消费；DSH 直答改由 `LocalWorkers` `llm/stream` 经 `threadTargets` + `source.rpcId` 匹配；`host-gateway` 补 `inbox.image`、轻量摘要块与 `prepareRead` 脱敏兼容；`CliMainRuntime` 修正 `source.kind === 'system'` 含合批与 `steer` 隔离；SingleThread 透传 `trackReceipt` 与 CLI `lookupInput` 双分支；`desktopUpstreamHttp.receipts` 契约注册与非阻塞 401 刷新队列；`message-records.ts` `WHERE` 过滤与 `replyDelegatedThread` 兜底边界及 `read_pending = 0` 守卫）。
- R1-W1..R1-W5：全部 Closed。

### Issues

无。

### Recommendations

- **R2-R1**：实施 M1/M2 时在 `packages/product-contracts/src/runtime-product-call.ts` 的 `inbox.prepare` input schema 补齐 `redacted: bool.optional()`。
- **R2-R2**：`design.md` 中 Desktop 生成文件路径同步校正为 `apps/desktop/src/generated_desktop_http.rs`。

### Author Resolutions

- R2-R1 与 R2-R2 均已接受并同步更新至 `design.md`，开始执行实施里程碑 M1–M5。
