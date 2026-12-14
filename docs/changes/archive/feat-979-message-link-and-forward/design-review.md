# feat-979 设计审查

## Round 1

- reviewer target 为独立只读研究子代理（`2c574012-dba3-43c1-b321-6e3f416f0a7c`），独立审查 `feat-979` 初版 `spec.md`、`design.md` 及 `specs/im/*`
- review_mode 为 full，mode_reason 为首次 Gate 2
- timestamp: 2026-12-14T18:16:31+09:00

### Verdict

**Issues Found**（4 CRITICAL / 3 WARNING）

### Coverage 与证据

- 核对 `packages/product-contracts/src/im-chat-http.ts:18-23,99,163-166`、`apps/im-server/src/chat-http.ts:8-11`、`apps/im-server/src/human-avatar-projection.ts:116-120,194-218`、`apps/im-server/src/message-records.ts:163,324,433-483,564`、`apps/im-server/src/messaging.ts:378,631-637,1674-1688`、`packages/product-contracts/src/im-user-events.ts:13-36`、`src/IM/frontend/src/features/chat/components/message-pane.tsx:624-626,2094,2104-2108,2692`、`src/IM/ios/NanoIM/App/NanoIMApp.swift:1097-1131`、`scripts/generate-client-contracts.ts:88-103,297` 与 `docs/specs/im/web-chat-ux.md:421-459`。
- 确认纯指针架构、零存在性探测降级、受保护附件 URL 透传、Agent `tool-references.ts` 兼容及五端对齐/审查安排治理表均无问题。

### Issues

- **C1（CRITICAL）**：`resolveMessagePreviews` 的 `sender` schema 误写 `avatar_url` 与 `avatar_version: number | null`，且遗漏 `avatar_id` / `avatar_variant` / `role` / `user_id`，会与 `attachHumanAvatars` / `ActorRef` 冲突并在 Fastify `preSerialization` 报 500 或泄露外部阴影头像。
- **C2（CRITICAL）**：服务端过滤漏掉 `sender_type === 'system'`（无 `system_notice_json` 的旧系统消息），且将复数字段 `credential_requests` 误写为单数 `credential_request`。
- **C3（CRITICAL）**：`im-server` 在 `messaging.ts:378` / `message-records.ts:564` 对 `last_message_preview` 做 120 字符服务端截断，长话题链接会被截断在 `?message_id=` 中途，仅靠客户端美化无法成立，须在服务端截断前净化。
- **C4（CRITICAL）**：Web「复制消息」依赖 `serializeMessageBody(bodyRef.current)`，折叠独立链接行若直接卸载 `.chat-message-body` 或未保留隐藏保真链接与 `data-clipboard-exclude` 会导致复制丢链接、`bodyRef` 为空或破坏 `data-history-message`；同时 `hasMessageActions` 需纳入 `shareEligible` 以覆盖纯附件消息。
- **W1（WARNING）**：缓存失效事件名误写 `conversation.updated`，实际事件为 `conversation.membership_changed`、`contacts.changed`、`user.profile_updated`、`message.discarded` / `reconciled`；公开群切私密群时访客不收广播，需增加有界内存 TTL。
- **W2（WARNING）**：需明确 `im-http-routes.ts` 注册、`NativeHTTPValidation.js` 生成、`generate-client-contracts.ts` 对 `IMNativeOperation` 的 tree-shaking（M3 须重跑生成）、附件 `content_type` 可空与 `size` 来源、iOS 跨会话跳转走 `@Environment(\.openURL)` 与 `RootTabs.handleInAppURL`，以及接口路由层 `authenticateRequest` 鉴权边界。
- **W3（WARNING）**：`specs/im/web-chat-ux.md` 的 `## MODIFIED Requirements` 未保留原契约既有的 6 个场景，归并时有丢失风险。

### Recommendations

- 转发弹窗重试时，未修改附言与目标复用 `Idempotency-Key`，修改后重新生成新键；iOS 发送消息显式传 `sender: { type: "user", id: currentUserId }`。
- 在共享解析向量中显式锁定尾随 ASCII `:` 处理一致性。
- 统一 Web 人类消息与 Agent 消息的链接提取区间处理，并保持严格同源匹配。

## Round 2

- reviewer target 为独立只读研究子代理（`af967fee-dd0f-43a0-877b-abe1ace49f88`），复审修订后的 `spec.md`、`design.md` 及 `specs/im/*`
- review_mode 为 full，mode_reason 为 Gate 2 复审（核验 Round 1 C1–C4、W1–W3 闭环）
- timestamp: 2026-12-14T18:21:58+09:00

### Verdict

**Approved**（0 CRITICAL / 0 WARNING）

### 历史问题闭环核验

- **C1（CLOSED）**：`design.md` 与 `specs/im/conversations-messages.md` 已将 `preview.sender` 对齐为 `{ type: 'user' | 'agent', id, user_id?, display_name, avatar_id?, role?, avatar_variant?, avatar_version? }`（`avatar_version?: string | null`），移除 `avatar_url`；核对 `im-chat-http.ts:18-22`、`human-avatar-projection.ts:116-127,196-219`、`chat-http.ts:8-11` 与 `CommonModels.swift:74-85` 完全兼容。
- **C2（CLOSED）**：`design.md` 与三份 delta-spec 均已排除 `sender_type === 'system'`，并统一修正为复数 `credential_requests`（核对 `im-chat-http.ts:99`、`message-records.ts:324,479-484`）。
- **C3（CLOSED）**：`design.md` 与 `specs/im/conversations-messages.md` 已将裸消息链接净化前移至服务端 `messaging.ts:378` / `message-records.ts:564` 120 字符截断前，替换为中性占位标记并由 Web / iOS 本地化渲染。
- **C4（CLOSED）**：`design.md` 与 `specs/im/web-chat-ux.md` 已明确保持 `.chat-message-body`、`bodyRef` 与 `data-history-message` 挂载、预览卡片标 `data-clipboard-exclude`、折叠独立链接行保留 `sr-only` 保真 `<a data-im-bare-url>`，并将 `shareEligible` 纳入 `hasMessageActions`。
- **W1（CLOSED）**：事件列表修正为 `conversation.membership_changed`（兼容 `conversation.deleted`）、`contacts.changed`、`user.profile_updated`、`message.discarded` / `reconciled`（核对 `im-user-events.ts:22-51`），并补齐访客侧 `staleTime ≤ 60s` 与重挂载/回前台复验。
- **W2（CLOSED）**：补齐 `im-http-routes.ts` 注册、`NativeHTTPValidation.js` 生成、M3 补充 Swift 引用后重跑 `generate-client-contracts.ts`、附件 `content_type` 可空与 `message_images.byte_size` 回填、iOS `@Environment(\.openURL)` 走 `RootTabs.handleInAppURL` 跨会话跳转及路由层 `authenticateRequest` 鉴权。
- **W3（CLOSED）**：`specs/im/web-chat-ux.md` `## MODIFIED Requirements` 完整保留既有 6 个场景并衔接 2 个新场景。

### Recommendations（非阻断实施备忘）

- M1 在 `apps/im-server/src/message-records.ts` 实现 `last_message_preview` 截断前净化时，建议 `insert()`（`L564`）与 `discard()` 回滚路径（`L190`）共用同一净化辅助函数。
- 本地 loopback 开发环境（`localhost` / `127.0.0.1`）下服务端净化裸消息链接可参考 `allowedBrowserOrigins(ctx.publicUrl)`（`apps/im-server/src/server.ts:121-139`）。
