# bugfix-1237 设计审查

## Round 1

- reviewer: 自审与架构门禁核对
- target: `spec.md`、`design.md`
- review_mode: full
- Verdict: Approved

### 审查要点

- 单一真相：`MAX_MESSAGE_ATTACHMENTS`、`MAX_IMAGE_BYTES`、`MAX_FILE_BYTES`、`MAX_CONCURRENT_ATTACHMENT_UPLOADS` 与 `resolveAttachmentUploadByteLimit` 收敛至 `@nano/product-contracts/src/attachment-media.ts`，避免服务端与前端规则漂移。
- 服务端防线：`Content-Length` 预检位于限流、槽位预留与临时文件创建之前，同时保留流式字节计数作为最终校验；429 并发限流响应显式返回 `Retry-After: 2`。
- 客户端调度：`AttachmentUploadScheduler` 统一限制全局 2 并发并支持 `AbortController` + `Promise.race` 即时释放槽位，通过 `registerComposerCleanupHooks` 在切换账号/撤权/重置时清理，避免跨会话泄漏。
- 源码体积与边界：新增 `attachment-upload-queue.ts` 承载共享调度与前置校验逻辑，保持 `message-pane.tsx` <= 800 行且不扩大 `thread-column.tsx`。

### Verdict

Approved
