# bugfix-1237 设计说明：聊天附件上传队列与前置限额统一

> 对齐 [spec.md](spec.md)

## 现状与根因

- 附件数量上限（5）和字节上限（图片 10 MiB / 普通文件 25 MiB）分别硬编码在 `apps/im-server/src/message-input.ts` 和 `apps/im-server/src/media.ts`，前端缺失一致的前置校验。
- `apps/im-server/src/media.ts` 直接进入槽位占用和流式写盘，未在入槽前预检 `Content-Length`，且并发上限 429 响应未设置 `Retry-After`。
- 前端 `use-attachment-upload.ts` 不接受 `AbortSignal`；`use-main-composer.ts` 按批次串行 `for ... await` 且删除不中止；`thread-column.tsx` 对整批文件 `forEach` 并发上传，5 个文件同时请求必然撞上服务端 2 槽位上限产生 429。

## 架构与关键决策

1. **单一真相契约（`packages/product-contracts/src/attachment-media.ts`）**：
   - 集中定义 `MAX_MESSAGE_ATTACHMENTS = 5`、`MAX_IMAGE_BYTES = 10 * 1024 * 1024`、`MAX_FILE_BYTES = 25 * 1024 * 1024`、`MAX_CONCURRENT_ATTACHMENT_UPLOADS = 2`、`RASTER_IMAGE_MIME_TYPES`、`isRasterImageMime`、`normalizeUploadedAttachmentMime` 与 `resolveAttachmentUploadByteLimit`。
   - 从 `packages/product-contracts/src/im-media-http.ts` 与 `src/index.ts` 一并导出，并通过 `scripts/generate-client-contracts.ts` 保持 `NativeHTTPValidation.js` 同步。
   - `apps/im-server/src/message-input.ts` 与 `apps/im-server/src/media.ts` 改为直接复用共享常量与解析函数。
2. **IM 服务端前置拒绝与退避头（`apps/im-server/src/media.ts`）**：
   - 在 `rateLimit`、并发槽位计数与 `attachment_storage` 预留之前解析非负整数 `Content-Length`：`> maxBytes` 直接返回 413，`=== 0` 直接返回 400；流式写入循环仍保留真实字节计数作为最终防线。
   - 超过 `MAX_CONCURRENT_ATTACHMENT_UPLOADS` 时设置 `Retry-After: 2` 并抛出携带 `retry_after: 2` 的 429 错误，配合 Fastify 统一错误处理返回一致的响应头与正文。
3. **客户端共享 2 并发可中止调度器（`src/IM/frontend/src/features/chat/attachments/attachment-upload-queue.ts`）**：
   - `AttachmentUploadScheduler` 维护全局 FIFO 队列与最多 2 个在途任务，每个 `uploadId` 绑定独立 `AbortController` 与内部取消哨兵 `Promise.race`。
   - `cancel(uploadId)` 立即从队列或活跃映射移除任务、触发 `controller.abort()` 并触发取消 Promise，随后立即 `pump()` 下一排队任务，确保即使自定义测试桩忽略 `AbortSignal` 也不会堵塞槽位。
   - 通过 `registerComposerCleanupHooks` 订阅 `onReset`、`onForgetConversation`、`onForgetUser`，在账号切换、失权与测试重置时自动取消关联上传。
   - 同文件提供 `prepareAttachmentUploadBatch`、`validateAttachmentFileBeforeUpload`、`patchComposerUpload` 与 `resolveAttachmentUploadError`，由主输入框（`use-main-composer.ts`）与话题栏（`thread-column.tsx`）共同调用，保持行为一致且不增加现有大文件负担。
4. **主输入框错误呈现（`message-pane-composer.tsx` + `composer-attachment-card.tsx`）**：
   - `useMainComposer` 维护 `attachmentError`（会话切换、移除附件、重新添加有效批次或发送时清空），在 `MessagePaneComposerHost` 复用与 `ThreadColumn` 相同的 `role="alert"` 提示样式展示数量超限文案（`chat.messagePane.threadFileLimit`）。
   - `ComposerAttachmentCard` 补充 `emptyFile` 非可重试失败文案，与 `tooLarge` 保持一致体验。

## 五端对齐矩阵

| 平台 | 处置方式 | 受影响范围与理由 | 下游验证投影 |
|---|---|---|---|
| `Web` | `native-sync` | 接入共享 2 并发可中止上传调度器，主输入框与话题栏统一附件数量/大小/空文件前置校验与取消中止行为 | `src/IM/frontend` vitest 回归 + `tsc -b --noEmit` |
| `Desktop (macOS)` | `shared` | 桌面主窗口直接复用 `src/IM/frontend` 聊天与附件上传实现，无独立 Rust 上传路径 | 同 Web 前端回归与构建检查 |
| `Desktop (Windows)` | `shared` | 桌面主窗口直接复用 `src/IM/frontend` 聊天与附件上传实现，无独立 Rust 上传路径 | 同 Web 前端回归与构建检查 |
| `iOS` | `platform-exempt` | iOS 原生使用独立的 URLSession 附件选择与上传管线，服务端前置限额与 429 `Retry-After` 保持权威兼容；仅同步更新生成的 `NativeHTTPValidation.js` | `scripts/generate-client-contracts.ts --check` |
| `Node (macOS / Windows / Linux)` | `platform-exempt` | 本次不修改 `apps/node` 节点运行时或 Gateway 上传逻辑 | 无需节点改动 |

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 契约、服务端与前端上传队列一致性 | 共享常量、服务端 `Content-Length` 预检与 `Retry-After`、前端 2 并发可中止调度与前置校验是否彻底消除 R3-06 / R3-07 | `change-code-review`，实施后 | `packages/product-contracts` 构建与类型检查、`apps/im-server` 媒体与限额 vitest、`src/IM/frontend` 新增队列与既有附件/话题 vitest、源码体积与五端门禁脚本 |
