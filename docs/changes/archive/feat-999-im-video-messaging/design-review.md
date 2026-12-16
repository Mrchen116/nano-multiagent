# Gate 2 Design Review: feat-999-im-video-messaging

## Round 1

### Verdict

Changes Requested

### Blocking Findings

1. **B1 (`video-stream` 错误响应缺少严格沙箱 CSP 且受信任跨域缺少 `HEAD`)**：`server.ts` `onSend` 仅对 `videoStream` 设置 `Cache-Control` 与 `Referrer-Policy`，未兜底 `Content-Security-Policy: default-src 'none'; sandbox`（会导致 `preHandler` 或 `fail(...)` 早退的 `401`/`403`/`404`/`415` 缺少 CSP）；同时 `Access-Control-Allow-Methods` 缺少 `HEAD`；`json-response.ts` 应精确限定空体 `416` 放行至 `video-stream`。
2. **B2 (Desktop `host_server.rs` `HEAD` 响应体与单参数查询白名单需收紧)**：`handle_im_http_proxy` 对 `Method::HEAD` 应显式返回 `Body::empty()` 而非流式转发；`video_stream_cookie_exempt` 应要求查询串严格仅有 1 个非空 `media_token` 参数，不放行任意附加查询键。
3. **B3 (iOS 选片 25 MiB 读前校验顺序、全链路退出/撤权清理接线与 `IMClient.swift` 路由触发)**：`addPickedMedia` 须在 `loadTransferable(type: Data.self)` 之前检查 `.movie`/`.video` 类型并经 `FileRepresentation` 读前校验 `<= 25 MiB`（`fileImporter` 同步校验），且视频选片不受 `remainingPhotoSlots` 阻断；`NanoIMApp.swift`、`Session.swift`、`ChatStorageController.swift`、`ChatStore.swift` 须接入集中清理与 `ProtectedMediaCleanup.revokedNotification` 以立即停止并关闭在播全屏播放器；新增方法放入 `IMClient+VideoStream.swift` 避免无故触发 `usage/Web` 场景检查。

### Non-blocking Suggestions

1. 修正契约生成命令为 `pnpm exec tsx scripts/generate-client-contracts.ts`。
2. 明确 `MessageVideo` 在 `parseProtectedAttachmentParams` 为 `null` 时回退下载卡片，不向 `<video src>` 传裸外链。
3. 明确 `resolvePlayableVideoMime` 先剥离 `;...` MIME 参数，并将 `.mkv`/`.avi` 保持仅下载。
4. 保持 `useComposerDraftPreviews` 的 `labels.video` 可选向后兼容并覆盖 `snap.pending` 与 `snap.uploads`。
5. 明确 5 份 `docs/specs/im/*.md` 同步更新 `对齐: feat-999` 及 `Web Chat UX` Requirement 计数 `57 -> 58`。
6. `ProtectedVideoCardView` 沿用 `.id(attachment.url).id(ObjectIdentifier(client))` 与内存封面清理。

### Author Resolutions

已全部逐条修订并合入 `design.md`，提交 Round 2 复审。

## Round 2

### Verdict

Approved

### Verification Notes

- **B1 Resolved**：`server.ts` `onSend` 为 `video-stream` 全响应兜底 `Cache-Control: private, no-store`、`Referrer-Policy: no-referrer` 与 `Content-Security-Policy: default-src 'none'; sandbox`；受信任跨域补充 `HEAD`；`json-response.ts` 精确收窄空体 `416` 放行。
- **B2 Resolved**：`host_server.rs` 明确 `Method::HEAD` 返回 `Body::empty()`，`video_stream_cookie_exempt` 要求严格单参数 `has_only_nonempty_query_param(uri.query(), "media_token")` 与不含 `"null"` 的严格 `Origin` 校验。
- **B3 Resolved**：iOS 选片先判定 `.movie`/`.video` 类型并读前校验 `<= 25 MiB`（相册与文件均覆盖，视频不受 9 张图上限阻断）；全链路接入 `ProtectedMediaCleanup` 临时文件清扫与 `revokedNotification` 实时停播关闭；`IMClient.videoStreamURL` 独立落于 `Client/IMClient+VideoStream.swift`。
- **S1–S6 Resolved**：契约生成命令、外链/非附件 URL 降级、MIME 参数剥离与 `.mkv`/`.avi` 边界、向后兼容草稿预览标签、5 份 `docs/specs/im/*.md` 对齐与计数及 `ProtectedVideoCardView` 身份隔离均已补齐。
