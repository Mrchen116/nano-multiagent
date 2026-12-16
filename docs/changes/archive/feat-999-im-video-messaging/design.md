# feat-999 Design: IM 收发视频与端内直接播放

> 首文档：[spec.md](spec.md)

## 1. 整体架构与关键取舍

为 Nano IM 补齐端到端视频收发与受保护流式播放能力：复用既有受保护附件存储、配额、ACL 与 `fork`/转发复制机制，新增与 `feat-980` 同源安全模型的短时视频流端点（支持 HTTP `Range`/`206`/`HEAD`），并在 Web、Desktop（macOS / Windows）、iOS 原生客户端与 Node 侧保持一致的视频识别与播放体验。

```mermaid
sequenceDiagram
    participant User as 用户 (Web / Desktop / iOS)
    participant Client as IM 客户端 (MessageVideo / ProtectedVideoPlayer)
    participant Proxy as Desktop host_server (仅桌面端)
    participant IM as apps/im-server

    User->>Client: 选择/拖拽/粘贴视频并发送
    Client->>IM: POST /im/v1/uploads?conversation_id=...&file_name=... (<=25 MiB)
    IM-->>Client: 201 { url: ".../attachments/:rid", content_type, file_name }
    Client->>IM: POST /im/v1/conversations/:cid/messages (attachments)
    IM-->>Client: 实时推送 message.created 给会话成员

    User->>Client: 浏览/点击播放视频消息
    Client->>IM: GET .../attachments/:rid/video-stream-url (Bearer)
    IM-->>Client: 200 { url: ".../video-stream?media_token=...", expires_at, byte_size, content_type }
    Client->>Proxy: GET/HEAD .../video-stream?media_token=... (Range: bytes=0-...)
    Proxy->>IM: 严格原始路径 + media_token + Range/If-Range，不转发 auth/cookie
    IM-->>Proxy: 206 Partial Content + Content-Range + Accept-Ranges + private,no-store + nosniff
    Proxy-->>Client: 流式透传视频字节段，支持原生播放与拖拽寻址
```

### 关键架构取舍

1. **采用短时 HMAC 签发 + HTTP `Range` (`206`/`HEAD`) 受保护视频流端点，而不是前端整包 `fetch` 转 `Blob`**：
   - 浏览器 `<video src>` 与 iOS `AVPlayer` 均无法原生附带 `Authorization: Bearer` 请求头；若整包拉入内存转 `Blob`，会导致大视频首帧慢、内存飙升、无法按需拉取元数据与拖拽寻址，且违反 iOS 避免大媒体整包驻留与落盘约束。
   - 复用 `apps/im-server/src/static-range.ts` 已有的 `openSafeFile` + `sendStaticRangeFile`，一次提供完整 `GET`/`HEAD`、`Accept-Ranges: bytes`、`ETag`/`If-Range`、`206 Partial Content`、`416 Range Not Satisfiable` 与 `Content-Length`。
   - **Token 作用域与安全隔离**：
     - 签发端点 `GET /im/v1/conversations/:conversation_id/attachments/:resource_id/video-stream-url` 仅接受有效真人 Bearer 会话（`ctx.identity.authenticateRequest` + `ctx.identity.accessSession`，拒绝 Gateway 机器凭据），校验会话读权限、文件存在及 `resolvePlayableVideoMime(file_name, content_type)`（非受支持视频返回 `415`）。
     - `media_token` 使用与 `html-preview-v1:` 严格域分离的 HMAC-SHA256 前缀 `video-stream-v1:`，绑定 `{ c: conversation_id, r: resource_id, sub: user.id, sid, epoch, exp }`；有效期 `900s`（15 分钟，避免用户暂停观看数分钟后拖拽失效），但**每次 `GET`/`HEAD` 请求均实时核验** `ctx.identity.validSession(sid)`（匹配 `user_id` 与 `epoch`）、`accountEnabled(user)` 与 `ctx.messaging.access(user, conversation_id)`。因此退出登录、修改密码、停用账号或被移出私密会话后，未过期令牌在下一次字节段请求立即返回 `401`/`403`/`404`。
     - 响应头固定下发 `Cache-Control: private, no-store`、`X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer`、`Content-Security-Policy: default-src 'none'; sandbox`、`Content-Disposition: inline; ...` 以及经白名单归一化的 `video/*` `Content-Type`（绝不信任任意危险 MIME）；其中 `Cache-Control`、`Referrer-Policy` 与 `Content-Security-Policy` 同时由 `server.ts` `onSend` 兜底施加于 `video-stream` 路由，确保 `401`/`403`/`404`/`415`/`416` 等所有错误与正常响应均无遗漏。
     - 原始附件下载端点 `GET /im/v1/conversations/:cid/attachments/:rid` 完全保持既有 `Content-Disposition: attachment` 与 `default-src 'none'; sandbox` 语义不变。
   - **416 空体与全局错误检查兼容**：`apps/im-server/src/json-response.ts` 的 `checkErrorResponse` 精确放行 `reply.statusCode === 416 && payload == null && route === mediaHttp.videoStream.url`，既使 `sendStaticRangeFile` 返回的 RFC 9110 标准空体 `416` + `Content-Range: bytes */<size>` 正常工作，又保持 `401`/`403`/`404`/`415` JSON 错误体继续受严格 schema 校验。
2. **保持既有 `25 MiB` 单文件上限，不做服务端转码与数据库 schema 迁移**：
   - 现有 `MAX_FILE_BYTES = 25 MiB` 已与账号/服务配额（`1 GiB` / `10 GiB`）、上传超时（`60s`）、Desktop 代理缓冲（`64 MiB`）、Node `file-transfer` 与微信入站镜像上限保持一致，无须新增数据库列或一次性部署迁移。
   - 不在服务端引入 `ffmpeg` 转码或抽帧：浏览器与 iOS 原生使用 `Range` 读取少量元数据字节即可在客户端显示首帧与时长；遇到当前设备不支持的视频编码时，客户端以友好提示 + 下载/分享原文件兜底。
3. **Desktop 本地代理兼容 macOS WKWebView 媒体守护进程与 Range 寻址**：
   - `apps/desktop/src/host_server.rs` 当前未转发 `range`/`if-range` 也未透传 `accept-ranges`/`content-range`/`last-modified`。
   - 此外，macOS `WKWebView` 的 `<video>` 字节段请求由系统 `CoreMedia`/`AVFoundation` 进程发出，经常省略 `SameSite=Strict` 的回环能力 Cookie（`__crewden_desktop_cap`）。
   - 因此在 `host_server.rs` 中：
     - 常规转发头补齐 `range`、`if-range`；响应透传头补齐 `accept-ranges`、`content-range`、`last-modified`；
     - 参照 `is_html_preview_proxy_path`，新增严格 8 段原始路径白名单 `is_video_stream_proxy_path(raw_path)`（精确匹配 `["", "im", "v1", "conversations", cid, "attachments", rid, "video-stream"]`，零 percent-decoding、零点段归一化）与严格单参数匹配 `has_only_nonempty_query_param(query, "media_token")`（解析后参数总数必须恰好为 `1`、键为 `"media_token"`、值去空后非空，拒绝任何额外未声明查询键，与需允许桥接参数的 `has_single_nonempty_preview_token` 独立分开）；
     - 仅当 `method` 为 `GET` 或 `HEAD`、命中上述路径且满足 `has_only_nonempty_query_param`、且 `Origin` 为缺失 / `expected_origin`（不放行 `"null"`）时，允许免能力 Cookie 转发 `["accept", "accept-language", "if-none-match", "range", "if-range"]`，且**显式禁止转发 `authorization`、`idempotency-key` 与请求体**，鉴权完全交由上游 IM 对 `media_token` 实时裁决；
     - 当 `method == Method::HEAD` 时，代理显式返回 `Body::empty()`（同时完整透传 `content-length`、`accept-ranges`、`content-range`、`last-modified`、`etag` 与安全响应头），避免在 `HEAD` 响应上建立无意义的流式读取任务。
4. **Web 主站 CSP 与草稿本地预览**：
   - `apps/im-server/src/server.ts` 主站 SPA CSP 补充 `media-src 'self' blob:`（与已有 `img-src 'self' data: blob: https:` 及 `frame-src 'self' blob:` 对齐），使输入框待发区可用 `URL.createObjectURL(file)` 本地预览视频首帧、时长与播放，同时已发送视频的流式播放严格走同源 `'self'`。
   - 受信任浏览器跨域头补齐 `HEAD`（`Access-Control-Allow-Methods`）、`Range,If-Range`（`Access-Control-Allow-Headers`）及 `Access-Control-Expose-Headers: Accept-Ranges,Content-Range,Content-Length`（保障 Vite `--vite` 开发代理或受信任跨源调试可正常读取范围头与 `HEAD` 探测）。
5. **Web & Desktop 聊天体验设计**：
   - **待发区（`ComposerAttachmentCard`）**：识别视频文件后，通过离屏 `<video preload="metadata">` 读取本地 `blob:` 时长并尝试绘制首帧缩略图（无法解码则回退深色视频预览卡），展示播放角标、时长胶囊、加载/失败/重试/移除操作，点击即可在本地预览弹窗播放核对后再发送。
   - **消息区（`MessageVideo`）**：在 `AttachmentChip` 中对 `isVideoAttachment` 渲染独立 `<MessageVideo />`，主时间线与话题列自动共用；`message-pane.tsx` 将附件合理分组，保证视频卡片在桌面（最大宽 `320px`）与窄屏（`min(100%, 280px)`）均不被压扁。
   - 默认不自动播放；通过 `IntersectionObserver` 进入视口后按需签发 `video-stream-url` 并加载 `preload="metadata"` 展示首帧与时长；点击卡片播放按钮原地切换为带完整原生控件的内联 `<video controls playsInline>`，右上角提供独立「全屏弹窗观看」与「下载原文件」按钮；触发播放时派发 `im:video-play` 自定义事件自动暂停页面中其他播放中的聊天视频；遇到网络或令牌过期失败支持一键重新签发重试，遇到编解码不兼容提示下载原文件；监听账号变化与 `im:conversation-invalidated` 立即停止播放并关闭弹窗。
6. **iOS 原生客户端体验与零落盘媒体约束**：
   - **选片与上传**：`ConversationView` 与 `ThreadView` 的 `PhotosPicker` 均改为 `matching: .any(of: [.images, .videos])`，菜单标题更新为「照片与视频 / Photos & Videos」；视频进入上传队列（`store.addUpload` / `uploadedFiles`）而非 `draftPhotos`，因此不再因 `remainingPhotoSlots == 0` 锁死打开相册选视频（选片回调中照片部分继续受 `maxDraftPhotos = 9` 限制，超出给出既有提示，视频不受照片张数上限阻塞）。`addPickedMedia` 必须先检查 `item.supportedContentTypes` 是否符合 `.movie`/`.video`（**严禁先对视频调用 `loadTransferable(type: Data.self)`**），命中视频时经 `PickedVideoTransferable`（`FileRepresentation(importedContentType: .movie)`）在 `importing:` 回调中先校验 `URLResourceValues.fileSize <= 25 MiB`（超限立即抛出明确超限错误且不读入内存），再读取并立即删除临时导入文件；`ConversationView.uploadFiles` 与 `ThreadView.uploadFiles`（`fileImporter`）同样在 `Data(contentsOf:)` 前以 `fileSizeKey` 校验 `<= 25 MiB`。
   - **消息内视频卡片与全屏播放**：`ChatAttachment.isPlayableVideo` 对齐共享视频类型；消息气泡中渲染圆角深色 `ProtectedVideoCardView`（居中播放按钮、视频角标与文件名、按需内存首帧封面与时长，`.id(attachment.url).id(ObjectIdentifier(client))` 与 `ProtectedImageView` 保持同一身份隔离，无磁盘缓存），点击弹出深色全屏 `ProtectedVideoPlayerSheet`（基于 `AVKit.VideoPlayer` + `IMClient+VideoStream.swift` 的 `videoStreamURL` 获取短时流式 URL + `AVURLAsset` HTTP Range 播放），顶部提供关闭、文件名与按需「分享/保存」按钮；监听 `AVPlayerItem.status == .failed` 提供友好错误提示、重试与分享兜底；通过 `ProtectedMediaCleanup.revokedNotification`（携带可选 `conversationID`）在 `NanoIMApp.swift`（启动清扫）、`Session.swift`（登出）、`ChatStorageController.swift`（切号/切服/停用清除）与 `ChatStore.swift`（单会话撤权 `clearConversationState`）联动触发：立即 `pause()`、`replaceCurrentItem(with: nil)`、删除内存封面与临时分享文件、关闭全屏播放器并清扫 `temporaryDirectory/nano-media-*`。

## 2. 接口与模块设计

### 2.1 `@nano/product-contracts`

- `packages/product-contracts/src/attachment-media.ts`：
  - `commonTypes` 补齐：`.mov -> video/quicktime`、`.m4v -> video/mp4`、`.ogv -> video/ogg`、`.3gp -> video/3gpp`、`.mkv -> video/x-matroska`、`.avi -> video/x-msvideo`（保留 `.mp4 -> video/mp4`、`.webm -> video/webm`）。注：`.mkv` 与 `.avi` 仅补齐 MIME 映射，有意不纳入端内可播白名单，继续保持仅下载行为。
  - 导出 `PLAYABLE_VIDEO_MIME_TYPES`、`PLAYABLE_VIDEO_EXTENSIONS`、`resolvePlayableVideoMime(fileName, contentType)`、`isVideoAttachment(fileName, contentType)`：
    - 先将 `contentType` 剥离分号后的参数（如 `video/mp4; codecs="avc1.42E01E"` -> `video/mp4`）并转小写；
    - 拒绝非视频/危险扩展名（`.html`/`.htm`/`.svg`/`.svgz`/`.xhtml`/`.mhtml`）与对应 MIME；
    - 归一化 MIME 映射：`video/mp4`、`video/x-m4v` -> `video/mp4`；`video/quicktime` -> `video/quicktime`；`video/webm` -> `video/webm`；`video/ogg` -> `video/ogg`；`video/3gpp` -> `video/3gpp`；
    - 当 MIME 为空或 `application/octet-stream` 时按受支持扩展名（`mp4`/`m4v`/`mov`/`webm`/`ogv`/`3gp`）回退解析。
- `packages/product-contracts/src/im-http-routes.ts`：
  - 新增两条只读路由（均支持 `GET` 与 `HEAD`）：
    - `'/im/v1/conversations/:conversation_id/attachments/:resource_id/video-stream-url': read`
    - `'/im/v1/conversations/:conversation_id/attachments/:resource_id/video-stream': read`
- `packages/product-contracts/src/im-http-query.ts`：
  - `GET /im/v1/conversations/:conversation_id/attachments/:resource_id/video-stream-url`: `noQuery`
  - `GET /im/v1/conversations/:conversation_id/attachments/:resource_id/video-stream`: `{ ...fields(['media_token'], []), missingStatus: 401 }`
- `packages/product-contracts/src/im-media-http.ts`：
  - 重导出 `isVideoAttachment`、`resolvePlayableVideoMime`、`PLAYABLE_VIDEO_MIME_TYPES`、`PLAYABLE_VIDEO_EXTENSIONS`。
  - `mediaHttp.videoStreamUrl`: `imJsonOperation('/im/v1/conversations/:conversation_id/attachments/:resource_id/video-stream-url', 'GET', z.object({ url: text, expires_at: text, byte_size: z.number().int().nonnegative(), content_type: text }))`
  - `mediaHttp.videoStream`: `{ method: 'GET', url: '${files}/:resource_id/video-stream' }`
- `packages/product-contracts/src/chat.ts`：
  - 引用预览回退文案识别 `isVideoAttachment`（无文件名时回退 `'Video'`）。
- 运行 `pnpm exec tsx scripts/generate-client-contracts.ts`（并由 `pnpm check:client-contracts` 校验）同步 `GeneratedContracts.swift`、`generated_contracts.rs`、`NativeHTTPValidation.js` 等派生文件。

### 2.2 `apps/im-server`

- `apps/im-server/src/video-stream.ts`（新模块）：
  - `VIDEO_STREAM_TOKEN_TTL_SECONDS = 900`
  - `signVideoStreamToken(secret, claims)` / `verifyVideoStreamToken(secret, token, expectedConversationId, expectedResourceId, nowSec)`（HMAC-SHA256 域前缀 `"video-stream-v1:"`，常量时间比对）。
- `apps/im-server/src/media.ts`：
  - 注册 `mediaHttp.videoStreamUrl`：校验真人 Bearer 会话与 `accessSession`、会话读权限、资源与文件存在、`resolvePlayableVideoMime`（否则 `415`），签发相对 URL `/im/v1/conversations/<cid>/attachments/<rid>/video-stream?media_token=<token>`。
  - 注册 `video-stream`（`method: ['GET', 'HEAD']`, `url: mediaHttp.videoStream.url`, `exposeHeadRoute: false`, `config: { selfManagedAuth: true }`）：
    - 先设 `Cache-Control: private, no-store`；
    - 校验 `media_token`（缺失/无效/过期/错路径均 `401`）；
    - 实时核验 `validSession(claims.sid)`、`accountEnabled(user)`、`ctx.messaging.access(user, r.conversation_id)`；
    - 核验资源与磁盘文件（`openSafeFile(directory, [resource.storage_name])`）与 `resolvePlayableVideoMime`（否则 `415`）；
    - 设置 `X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer`、`Content-Disposition: inline; ...`、`Content-Security-Policy: default-src 'none'; sandbox`；
    - 调用 `sendStaticRangeFile(req, reply, file, { contentType: playableMime, cacheControl: 'private, no-store', missingDetail: 'attachment not found' })`。
- `apps/im-server/src/server.ts` & `apps/im-server/src/json-response.ts`：
  - `server.ts`：在 `onSend` 中对 `const videoStream = req.routeOptions.url === mediaHttp.videoStream.url` 强制施加 `Cache-Control: private, no-store`、`Referrer-Policy: no-referrer` 及（未设置时）`Content-Security-Policy: default-src 'none'; sandbox`（覆盖 `401`/`403`/`404`/`415`/`416` 与正常响应，且绝不加通配 CORS）；主站 SPA CSP 增加 `media-src 'self' blob:`；受信任跨域头补充 `HEAD` 至 `Access-Control-Allow-Methods`、`Range,If-Range` 至 `Access-Control-Allow-Headers` 与 `Access-Control-Expose-Headers: Accept-Ranges,Content-Range,Content-Length`。
  - `json-response.ts`：`checkErrorResponse` 精确对 `reply.statusCode === 416 && payload == null && route === mediaHttp.videoStream.url` 放行，其余状态码保持严格 JSON 错误体校验。

### 2.3 `apps/desktop`

- `apps/desktop/src/host_server.rs`：
  - 新增 `is_video_stream_proxy_path(raw_path: &str) -> bool`（严格 8 段原始路径、零解码、零点段归一化）、`has_only_nonempty_query_param(raw_query: Option<&str>, name: &str) -> bool`（总参数数必须严格等于 1，禁止额外未知参数）及 `verify_video_stream_origin_guard`（仅允许无 `Origin` 或精确 `expected_origin`，不放行 `"null"`）。
  - `handle_im_http_proxy`：
    - `video_stream_cookie_exempt = (method == Method::GET || method == Method::HEAD) && is_video_stream_proxy_path(uri.path()) && has_only_nonempty_query_param(uri.query(), "media_token")`；
    - 命中时仅校验 `verify_video_stream_origin_guard`，仅转发 `["accept", "accept-language", "if-none-match", "range", "if-range"]` 且不转发 `authorization`、`idempotency-key` 或请求体；
    - 常规代理转发头补齐 `"range"`、`"if-range"`；
    - 响应头透传补齐 `"accept-ranges"`、`"content-range"`、`"last-modified"`；
    - 当 `method == Method::HEAD` 时直接返回 `Body::empty()` 而非流式转发响应体。

### 2.4 `src/IM/frontend`

- `src/IM/frontend/src/features/chat/attachments/message-video.tsx`（新模块）：
  - 导出 `MessageVideo`（受保护会话视频卡片 + 内联播放 + 剧场播放弹窗 + 下载 + 错误/编码不兼容降级）与 `formatVideoDuration(seconds)`、`VIDEO_PLAY_EVENT = "im:video-play"`。
  - 通过 `parseProtectedAttachmentParams` + `mediaHttp.videoStreamUrl.request({ params })` + `authFetch` 获取短时流式 URL；当 `parseProtectedAttachmentParams(attachment.url)` 返回 `null`（外链或 `/images/:id`）时，绝不将原始 URL 传给 `<video src>`，直接回退为既有 `AttachmentLink` 下载卡片；通过 `IntersectionObserver` 懒触发元数据加载；`key={`${userId ?? ""}:${privateUrl}`}` 与 `im:conversation-invalidated` 监听器确保账号切换/登出/撤权立即释放。
- `src/IM/frontend/src/features/chat/attachments/attachment-chip.tsx`：
  - 扩展 `EXT_TONE` / `fileAttachmentMeta` 涵盖 `m4v`/`ogv`/`3gp`/`mkv`/`avi`。
  - 在 `AttachmentChip` 中：非光栅图片且 `isVideoAttachment(name, attachment.content_type)`（且非草稿移除态）时渲染 `<MessageVideo attachment={attachment} name={name} />`；保留移除态下的待发视频卡样式。
- `src/IM/frontend/src/features/chat/attachments/composer-attachment-card.tsx`：
  - 识别 `isVideoAttachment(item.file.name, item.attachment?.content_type ?? item.file.type)`：生成本地 `blob:` URL，提取视频时长与首帧海报缩略图（失败优雅回退深色视频图标卡），渲染视频预览缩略卡 + 播放角标 + 时长胶囊 + 点击本地播放弹窗 + 既有上传进度/失败重试/移除交互。
- `src/IM/frontend/src/features/chat/components/message-pane.tsx`、`composer-draft-store.ts`、`chat-workspace-page.tsx`、`message-reference-cards.tsx`、`styles/global.css`、`i18n/{zh,en}.json`：
  - `message-pane.tsx`：将视频附件单独分组（`videoItems`）以保证合理展示宽度与纵横比；`replyPreview` 识别视频附件；
  - `composer-draft-store.ts` & `chat-workspace-page.tsx`：`useComposerDraftPreviews` 的 `labels` 保持 `video?: string` 向后兼容（默认 `"[视频]"`），同时覆盖 `snap.pending` 与在途 `snap.uploads`，使 `[草稿]` 摘要支持 `[视频]` / `[Video]`；
  - `message-reference-cards.tsx`：对视频附件显示视频图标与标识；
  - `global.css`：新增 `.chat-message-video*`、`.chat-video-modal*`、`.chat-composer-attachment--video*` 样式，兼容浅/深色主题与桌面/移动窄屏视口。

### 2.5 `src/IM/ios/NanoIM`

- `src/IM/ios/NanoIM/Features/Chat/ChatModels.swift`：
  - `ChatAttachment` 新增 `isPlayableVideo: Bool`（剥离 MIME 参数后对齐 `PLAYABLE_VIDEO_MIME_TYPES` / `PLAYABLE_VIDEO_EXTENSIONS` 并排除 `.html`/`.svg` 等）。
  - `ChatReply.preview` 识别视频附件返回 `L("[视频]", "[Video]")`。
- `src/IM/ios/NanoIM/Client/IMClient+VideoStream.swift`（新模块，避免无故触碰 `usage` 场景路由文件 `IMClient.swift`；经 Xcode `PBXFileSystemSynchronizedRootGroup` 自动发现，并通过 `self.get(...)` 严格符合 `check-http-transports.py`）：
  - 定义 `IMVideoStreamURL` 解码模型与 `extension IMClient { func videoStreamURL(_ source: String) async throws -> IMVideoStreamURL }`（解析 `/im/v1/conversations/:cid/attachments/:rid` 并调用生成的 `IMNativeOperation.mediaVideoStreamUrl`，将返回的相对 URL 经 `ServerOrigin.resource` 校验还原为同源绝对 `URL`）。
  - 定义 `ProtectedMediaCleanup`：`purgeAllTemporaryFiles()` 清扫 `temporaryDirectory/nano-media-*`；`revokedNotification`（`Notification.Name("nano.protectedMedia.revoked")`，携带可选 `conversationID`）供在播视频播放器与内存封面即时响应撤权与退出。
- `src/IM/ios/NanoIM/App/NanoIMApp.swift`、`Client/Session.swift`、`Features/Chat/ChatStorageController.swift`、`Features/Chat/ChatStore.swift`：
  - `NanoIMApp` 启动时调用 `ProtectedMediaCleanup.purgeAllTemporaryFiles()` 清理残留临时目录；
  - `Session.signOut` 与 `ChatStorageController.purge` 调用 `ProtectedMediaCleanup.notifyRevoked(conversationID: nil)` 并执行临时文件清理；
  - `ChatStore.clearConversationState(_:)` 调用 `ProtectedMediaCleanup.notifyRevoked(conversationID: id)` 并清理该会话内存视频封面。
- `src/IM/ios/NanoIM/UI/MediaViews.swift`：
  - 引入 `AVKit` 与 `AVFoundation`；
  - 新增 `ProtectedVideoCardView`（气泡内圆角深色视频卡片：居中播放按钮、视频角标与文件名、可选内存首帧封面与时长，使用 `.id(attachment.url).id(ObjectIdentifier(client))` 与内存缓存隔离）与 `ProtectedVideoPlayerSheet`（全屏 `AVKit.VideoPlayer` + `IMClient.videoStreamURL` 流式 URL 加载 + `AVPlayerItem.status` 失败降级/重试 + 按需下载分享/保存 + 订阅 `ProtectedMediaCleanup.revokedNotification` 收到匹配会话或全局退出通知时立即 `pause()`、`replaceCurrentItem(with: nil)`、删除临时分享文件并 `dismiss()`）；
  - `AttachmentView` 对 `attachment.isPlayableVideo` 直接路由至 `ProtectedVideoCardView`（兼顾 Markdown 链接等入口）。
- `src/IM/ios/NanoIM/Features/Chat/ChatMessageView.swift`、`ConversationView.swift`、`ThreadView.swift`、`ChatListView.swift`、`ChatMessageSearch.swift`、`MessageReferences.swift`：
  - `ConversationView` 与 `ThreadView` 的 `PhotosPicker` 升级为 `matching: .any(of: [.images, .videos])`，菜单项更新为 `L("照片与视频", "Photos & Videos")`（不因已有 9 张草稿图阻断打开选视频）；`addPickedMedia` 先判定 `supportedContentTypes` 是否含 `.movie`/`.video` 再分发至 `PickedVideoTransferable`（`importing:` 中读前校验 `fileSize <= 25 MiB` 后读取并删临时文件），照片部分沿用 `DraftPhoto` 与 `maxDraftPhotos = 9`；`uploadFiles`（`fileImporter`）同样先校验 `fileSizeKey <= 25 MiB`；`fileUploadRow` 与已上传附件条区分视频图标（`film`）并支持点击待发视频预览；
  - `ChatListView` 草稿摘要与 `ChatMessageSearch` / `MessageReferences` 同步识别视频附件。

### 2.6 `apps/node`

- `apps/node/src/file-transfer.ts`：
  - `MIME_EXTENSION_MAP` 同步补齐 `'video/quicktime': '.mov'`、`'video/x-m4v': '.m4v'`、`'video/ogg': '.ogv'`、`'video/3gpp': '.3gp'`、`'video/x-matroska': '.mkv'`、`'video/x-msvideo': '.avi'`，确保 Agent 下载与中继保留正确视频扩展名。

## 五端对齐矩阵

| 平台 | 处置方式 | 影响范围、理由与验证投影 |
|---|---|---|
| `Web` | `native-sync` | 同步修改 `src/IM/frontend/src/features/chat/*`、`global.css` 与 `i18n`，支持视频草稿预览/发送、气泡内直接流式播放、剧场弹窗、单路互斥、错误降级与下载；由 Vitest 组件测试、构建检查与隔离栈真实 Chromium 交互实测及录屏验证。 |
| `Desktop (macOS)` | `native-sync` | 共享 `src/IM/frontend` 聊天视频界面，并同步修改 `apps/desktop/src/host_server.rs` 支持 `Range`/`If-Range` 转发、`Accept-Ranges`/`Content-Range`/`Last-Modified` 透传与 `video-stream` 免 Cookie 白名单代理（适配 macOS WKWebView 媒体守护进程）；由 Rust `cargo test` 代理单测与共享前端测试验证。 |
| `Desktop (Windows)` | `native-sync` | 与 macOS 共享同一 `apps/desktop/src/host_server.rs` 本地代理与 `src/IM/frontend` 聊天视频组件（无 Windows 特有路径或安装器差异）；由 `apps/desktop` 单元测试与共享前端测试覆盖。 |
| `iOS` | `native-sync` | 同步修改 `src/IM/ios/NanoIM/`（`PhotosPicker` 开放视频选取、25 MiB 读前校验、`IMClient.videoStreamURL`、`ProtectedVideoCardView` + `AVKit.VideoPlayer` 全屏流式播放、按需分享与登出/撤权清理）；由 `check-http-transports.py`、`native-http-projections.ts`、`NanoIMTests` 与 iOS 模拟器编译/实测验证。 |
| `Node (macOS / Windows / Linux)` | `native-sync` | 同步更新 `apps/node/src/file-transfer.ts` 的视频回退扩展名映射，使三系统节点在 Agent 下载/中继 `.mov`/`.m4v`/`.ogv`/`.3gp` 等视频时保留正确后缀；由 `apps/node` 单测验证。 |

## 4. 长期契约变更（Delta-Spec）

- **影响文档**：
  1. `docs/specs/im/conversations-messages.md`（`### Requirement: IM 托管聊天附件按当前会话读取资格授权`）：
     - 补充受保护视频流式播放契约：常见视频（`.mp4`/`.m4v`/`.mov`/`.webm`/`.ogv`/`.3gp`）支持仅限有效真人会话签发短时单附件 HMAC 播放链接（`video-stream-url`）与 `GET`/`HEAD` HTTP `Range` (`206`/`416`) 流式读取（`video-stream`），每次字节段请求实时核验会话有效性与会话读权限，返回 `Cache-Control: private, no-store`、`X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer`、`Content-Security-Policy: default-src 'none'; sandbox`、`Content-Disposition: inline` 及白名单 `video/*` 类型；原始下载端点保持 `Content-Disposition: attachment` 不变。
  2. `docs/specs/im/web-chat-ux.md`（同步更新 5 份受影响规格文件的 `> 对齐: feat-999` 与 `docs/specs/im/spec.md` 中 `Web Chat UX` Requirement 计数 `57 -> 58`）：
     - 新增视频收发与播放 Requirement/Scenario：Web / Desktop 支持视频待发预览与发送，在主时间线与话题中以默认不自动播放的卡片展示并原地/弹窗流式播放、支持拖拽进度与单路互斥、不兼容或失败优雅降级保留下载，登出/撤权即时清理。
  3. `docs/specs/im/desktop-client.md`：
     - 在聊天附件场景补充 Desktop 本地代理支持 `Range`/`If-Range` 转发、`Accept-Ranges`/`Content-Range`/`Last-Modified` 透传以及受严格原始路径与单一非空 `media_token` 校验的免 Cookie `video-stream` 代理分支（不转发认证头与桌面 Cookie）。
  4. `docs/specs/im/ios-client.md`：
     - 在原生媒体场景补充 iPhone 聊天与话题支持通过「照片与视频」与「文件」发送 `<= 25 MiB` 视频（读前校验体积），消息气泡展示原生视频卡片并以全屏 `AVPlayer` 流式播放与按需分享保存，不持久化视频字节并在登出/切号/撤权时停止播放与清扫临时媒体目录。
- **随包内置 Skill 影响**：无（未改变 Agent 工具 schema、配置项、Feature 或工作模式；Agent 既有 `local_files` 上传的视频自动获得端内播放）。
- **Agent Context 影响**：无。
- **离线评测底座影响**：无。
- **一次性部署迁移**：无（无数据库 schema 变更或存量迁移，不生成 `deployment-prompt.md`）。

## 5. Milestones

| ID | 依赖 | 并行组 | 文件范围 | 退出标准（`[reviewer]` / `[worker]`） |
|---|---|---|---|---|
| `M1` | 无 | `G1` | `packages/product-contracts/src/{attachment-media,im-http-routes,im-http-query,im-media-http,chat,index}.ts`<br>`apps/im-server/src/{video-stream,media,server,json-response}.ts`<br>`apps/im-server/tests/media.test.ts`<br>`apps/desktop/src/host_server.rs`<br>`apps/node/src/file-transfer.ts`<br>`src/IM/frontend/src/features/chat/{attachments/message-video,attachments/attachment-chip,attachments/composer-attachment-card,components/message-pane,components/composer-draft-store,components/message-reference-cards,chat-workspace-page}.*`<br>`src/IM/frontend/src/styles/global.css`<br>`src/IM/frontend/src/i18n/{zh,en}.json`<br>`src/IM/ios/NanoIM/{App/NanoIMApp,Client/IMClient+VideoStream,Client/Session,Client/GeneratedContracts,Features/Chat/ChatStorageController,Features/Chat/ChatModels,Features/Chat/ChatMessageView,Features/Chat/ConversationView,Features/Chat/ThreadView,Features/Chat/ChatListView,Features/Chat/ChatMessageSearch,Features/Chat/MessageReferences,Features/Chat/ChatStore,UI/MediaViews}.swift`<br>`docs/specs/im/{spec,conversations-messages,web-chat-ux,desktop-client,ios-client}.md` | `[reviewer]` 在隔离 IM 栈的真实浏览器中完成双人发送/接收/内联播放/拖拽寻址/剧场弹窗播放/下载/撤权拦截验证，核验录制的真实交互 MP4；核对 iOS 编译、单元测试与（条件允许时）模拟器运行。<br>`[worker]` `pnpm build`、`pnpm typecheck`、`pnpm check:client-contracts`、`pnpm inventory:contracts`、后端/前端/Node/Rust/iOS 测试、`./scripts/docs-check` 与 `check_platform_parity.py` 全部通过。 |

## 本次审查安排

| 编组 | 本次需要回答的问题 | 能力 / 阶段 | 证据方法与共享定位 |
|---|---|---|---|
| `R1` | 代码正确性、安全边界（HMAC 域隔离令牌 + 实时会话/ACL 复核、Range/206/416、CSP `media-src`、Desktop 严格原始路径白名单与 Range 透传、iOS 零持久缓存与临时文件清扫）、五端覆盖与最终 delta-spec 是否完全对齐？ | `change-code-review`（含最终 delta 校对） | 独立子代理审查完整 diff、契约与多端单测输出以及归并后的 `docs/specs/im/*` |
| `R2` | 真实浏览器内视频草稿预览、聊天内视频卡片、播放/暂停/拖拽/弹窗交互、双视频互斥、窄屏适配与错误降级体验是否符合通用 IM 直觉且无视觉/交互瑕疵？ | `frontend-experience-review` + `product-journey-review` | 在隔离 worktree IM 栈上用真实 Chromium 操作发送方与接收方完成完整视频收发与播放旅程并录制实际交互 MP4 + 抽帧，交独立审查者核验 |

- **关键旅程录屏判断**：**必须录制**（管理员明确要求录制隔离环境中的实际交互视频，表现真实发送、接收端看到并直接播放，输出 `<= 25 MiB` 可播放 MP4 并直接在本话题交付，同时标明已录客户端与未录平台验证边界）。

## 7. Changelog

- 2026-12-17：初版设计完成，提交 Gate 2 独立设计审查。
- 2026-12-17：按 Gate 2 Round 1 审查意见收口 B1–B3 及 6 项建议：在 `server.ts` `onSend` 为 `video-stream` 全响应兜底严格沙箱 CSP 并补充受信任跨域 `HEAD`；收窄 `json-response.ts` `416` 放行条件；在 Desktop `host_server.rs` 明确 `HEAD` 空体与严格单参数 `media_token` 白名单；细化 iOS 选片先判类型与 25 MiB 读前校验、接入 `IMClient+VideoStream.swift` 及跨启动/登出/切号/撤权的 `ProtectedMediaCleanup` 与播放器关闭联动。
