# bugfix-1237 聊天附件上传队列与前置校验修复（R3-06 / R3-07）

## 背景与问题

本变更单元修复审计项 **R3-06** 与 **R3-07** 中暴露的两类聊天附件上传缺陷：

1. **R3-06（取消卡死上传无法释放队列；话题栏并发超出服务端 2 槽位触发 429）**：
   - `uploadOneAttachment` 未支持 `AbortSignal`，进行中的上传无法取消。
   - 主输入框（`use-main-composer.ts`）删除上传中附件时仅移除草稿卡片而不中止底层请求，串行循环被卡死任务阻塞，导致后续排队文件长期停滞、发送按钮持续不可用；同时多次添加批次之间缺乏共享并发上限。
   - 话题栏（`thread-column.tsx`）选择 5 个文件时使用 `forEach` 同时发起 5 个请求，直接撞上 IM 服务端单账号 2 并发槽位限制（`429 too many concurrent uploads`，且未返回 `Retry-After` 响应头），并且删除上传项同样不中止请求。
2. **R3-07（超限附件先完整上传后才在发送或服务端失败）**：
   - 附件数量上限（5 个）与字节上限（栅格图片 10 MiB、普通文件 25 MiB、禁止 0 字节空文件）仅分散在服务端，未由 `@nano/product-contracts` 统一导出。
   - 主输入框缺少 5 个附件数量限制，选择 6 个文件仍全部上传直到点击发送才返回 400。
   - 主输入框与话题栏均未在发起上传前检查单文件字节上限或 0 字节空文件，导致 26 MiB 普通文件或 11 MiB 图片先占用带宽与服务端临时文件后才失败。
   - IM 服务端 `POST /im/v1/uploads` 未在占用并发槽位和落盘前预检 `Content-Length`。

## 目标与验收标准

1. **共享权威契约**：`@nano/product-contracts`（含 `@nano/product-contracts/im-media-http`）统一导出 `MAX_MESSAGE_ATTACHMENTS = 5`、`MAX_IMAGE_BYTES = 10 MiB`、`MAX_FILE_BYTES = 25 MiB`、`MAX_CONCURRENT_ATTACHMENT_UPLOADS = 2` 及 `resolveAttachmentUploadByteLimit(fileName, mimeType)`，服务端与 Web/Desktop 前端共同消费。
2. **IM 服务端前置防线与退避提示**：
   - 在占用上传并发槽位和写入临时文件前预检 `Content-Length`：大于对应上限立即返回 `413 attachment too large`，等于 `0` 立即返回 `400 empty attachment`（仍保留流式字节计数作为权威防线）。
   - 达到并发槽位上限返回 `429 too many concurrent uploads` 时附带 `Retry-After: 2` 响应头与 `retry_after: 2` 响应字段。
3. **客户端共享可中止 2 并发上传调度器**：
   - `uploadOneAttachment` 支持 `options?: { signal?: AbortSignal }` 并透传给 `authFetch`。
   - `AttachmentUploadScheduler` 在主输入框、话题栏与多次添加批次间共享最大 2 并发槽位；删除上传中项立即中止 `AbortController`、立刻释放本地槽位并启动下一排队文件（即使自定义测试桩忽略 `signal` 也不阻塞队列）；账号切换、失权或会话清理安全取消且不跨会话串写。
4. **主输入框与话题栏统一前置校验**：
   - 数量上限：加入新批次前检查 `已有上传卡片 + 独立待发附件 + 新增文件数 > 5`；超限时整批拒绝且不发起任何上传，保留已有草稿正文与有效附件，并在主输入框和话题栏统一展示数量超限提示。
   - 大小与空文件前置校验：超出对应上限的文件直接标记为本地失败卡片（`code: "tooLarge"`），0 字节文件标记为本地失败卡片（`code: "emptyFile"`），零网络请求、零并发槽位占用；精确处于 10 MiB 图片 / 25 MiB 普通文件边界的文件允许正常上传。
