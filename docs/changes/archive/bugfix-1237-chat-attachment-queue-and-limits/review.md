# bugfix-1237 独立代码审查记录

## 范围与版本

- Reviewer: Independent Code Reviewer (Adversarial Review, fresh context)
- Reviewed HEAD: `dfe7bff4646e00519569281afb91d365bbecbb6f`
- Validated At: `dfe7bff4646e00519569281afb91d365bbecbb6f`
- Base: `origin/develop` (`4b4e800b07fefec67fcce6610f487b73691f0cac`)
- 范围：审计项 **R3-06**（取消卡死上传中止与全局 2 并发调度）与 **R3-07**（共享限额契约、前后端上传前置校验与 429 `Retry-After`）。

## 审查结果

| 问题 / 要求 | 能力与范围 | 判断 | 决定性证据 |
|---|---|---|---|
| 共享附件限额单一真相与契约生成 | Independent Code Reviewer，`packages/product-contracts` + `NativeHTTPValidation.js` | pass | `scripts/generate-client-contracts.ts --check` 通过；`MAX_MESSAGE_ATTACHMENTS`、`MAX_IMAGE_BYTES`、`MAX_FILE_BYTES`、`MAX_CONCURRENT_ATTACHMENT_UPLOADS` 与 `resolveAttachmentUploadByteLimit` 在服务端与前端完全一致。 |
| IM 服务端 `Content-Length` 预检、chunked 兼容性与 429 `Retry-After` | Independent Code Reviewer，`apps/im-server/src/media.ts` | pass | 核实缺失 `Content-Length`（chunked 传输）或非数字头时 `parseDeclaredContentLength` 返回 `null` 不误拒，且流式读取仍强制校验空文件（400）与大小上限（413）；429 并发限流通过 `server.ts` 全局错误处理稳定输出 `Retry-After: 2`。已在 `media-upload-limits.test.ts` 补齐缺失 `Content-Length` 的正常/空文件/超限流式用例，`media-upload-limits.test.ts` 与 `media.test.ts`（7/7）通过。 |
| 客户端 2 并发调度防槽位泄漏、账号切换清理与主聊/话题一致性 | Independent Code Reviewer，`src/IM/frontend/src/features/chat/` | pass | 独立审查发现并在 `dfe7bff46` 中修复 `AttachmentUploadScheduler.pump()` 在 `job.onStart()` 或 `run()` 同步抛错时泄漏并发槽位与中断续泵的问题；核实主输入框与话题列共享数量（5）、大小（10MiB/25MiB）与空文件校验，`attachmentError` 在切换会话时自动清理，`forgetComposerUser` 经清理钩子立即中止在途上传。`tsc -b --noEmit` 0 错误，前端 3 组上传测试（19/19）通过。 |
| 源码体积、归档与五端对齐门禁 | Independent Code Reviewer，仓库门禁 | pass | `scripts/check_source_size.py` 0 阻断；`check_change_unit_archived.py` 与 `check_platform_parity.py` 均通过。 |

## Findings 与关闭

1. **已修复（High）**：`src/IM/frontend/src/features/chat/attachments/attachment-upload-queue.ts` 中 `AttachmentUploadScheduler.pump()` 在调用 `task.job.onStart()` 前已占位 `this.active`，但未用 `try/catch` 保护 `onStart()`，且 `runTask()` 在 `job.run()` 同步抛错后若 `job.onError()` 抛错会跳过 `this.pump()`，存在永久泄漏全局上传槽位风险。已在 `dfe7bff46` 中加固异常隔离与槽位回收，并补充 `onStart`/`run` 同步抛错与 `forgetComposerUser` 账号退出中止测试。
2. **已补齐测试（Low）**：`apps/im-server/tests/media-upload-limits.test.ts` 原缺少显式的 chunked（无 `Content-Length`）正常上传、空流 400 与超限流 413 回归覆盖，已在 `dfe7bff46` 中补齐并通过。

## 流程收口

- 总评: Approved
- 开放问题: 无
