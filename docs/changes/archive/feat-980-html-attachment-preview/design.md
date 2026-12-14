# feat-980 Design: HTML 附件端内安全预览

> 首文档：[spec.md](spec.md)

## 1. 整体架构与关键取舍

为 `.html` / `.htm` / `text/html` 附件提供与主应用严格隔离的端内渲染预览、源码切换与外部链接安全打开能力，核心参考 `raft-source` 的 HTML 预览与外链桥接模型，并适配 Nano 的认证、CSP、合约与 Desktop 本地代理边界。

```mermaid
sequenceDiagram
    participant User as 用户 (Web / Desktop)
    participant Modal as AttachmentPreviewModal
    participant Proxy as Desktop host_server (仅桌面端)
    participant IM as apps/im-server
    participant Frame as iframe (sandbox="allow-scripts")

    User->>Modal: 点击 .html/.htm 附件卡片
    Modal->>IM: authFetch(mediaHttp.htmlPreviewUrl.request(...)) (Bearer)
    IM-->>Modal: { url: ".../html-preview?preview_token=...", expires_at, byte_size }
    Modal->>Frame: 加载 src = url + &bridge_nonce=...&bridge_parent_origin=...
    Frame->>Proxy: GET .../html-preview?preview_token=...
    Proxy->>IM: 严格原始路径白名单 + preview_token，不转发 auth/cookie，透传安全头
    IM-->>Frame: 200 inline HTML + 独立沙箱 CSP + 流式外链桥接脚本
    Frame->>Modal: onLoad -> 父页下发 documentEpoch
    Frame->>Modal: postMessage(可见外链 viewport rects)
    Modal->>Modal: 父页校验 source/nonce/epoch/上限与 URL 后渲染透明热点按钮
    User->>Modal: 点击外链热点（真实父页手势）
    Modal->>User: Web window.open(_blank, noopener,noreferrer) / Desktop openDesktopExternal
```

### 关键架构取舍

1. **采用服务端独立预览端点，而不是前端 `srcDoc` / `blob:`**：
   - Nano 主站 SPA 响应头强制 `script-src 'self'`（`apps/im-server/src/server.ts`）。按浏览器 CSP 规范，`srcdoc` 与 `blob:` 文档会继承父页面 CSP，导致 HTML 附件内的内联 `<script>` 与常见 HTTPS CDN 脚本被拦截。
   - 独立 HTTP 预览端点可下发独立 `Content-Security-Policy`（自带 `sandbox allow-scripts` + `script-src 'unsafe-inline' https:` + `connect-src 'none'`），既能让交互式图表/报告正常工作，又在直接打开 URL 时也强制运行在不透明沙箱源中（双重隔离）。
   - 原始附件下载端点 `GET /im/v1/conversations/:conversation_id/attachments/:resource_id` 完全保持 `Content-Disposition: attachment` 与 `Content-Security-Policy: default-src 'none'; sandbox` 不变，下载字节绝对不混入桥接脚本。
2. **仅限真人用户会话的短时、单附件作用域 HMAC `preview_token`（绝不暴露登录 access token）**：
   - HTML 端内预览是纯 Web/Desktop 真人界面能力，不向 Gateway 机器凭据开放。`GET .../html-preview-url` 使用 `ctx.identity.authenticateRequest(req)` 与 `ctx.identity.accessSession(...)` 校验真人 Bearer 会话与有效成员身份（拒绝 Gateway 凭据与未激活成员），并校验 `ctx.messaging.access(user, conversation_id)`。
   - 签发的 `preview_token` 采用与登录 JWT 域隔离的 HMAC-SHA256（前缀 `html-preview-v1:`），载荷严格绑定 `(c: conversation_id, r: resource_id, sub: user.id, sid, epoch, exp)`（默认 120s 有效）。
   - `GET .../html-preview` 对缺失、格式错误、签名失败、过期或路径 `(conversation_id, resource_id)` 不匹配的 `preview_token` 统一返回 `401`（避免产生部分匹配 oracle）；验签通过后，仍实时执行 `ctx.identity.validSession(sid)`（核对 `session.user_id === sub && session.epoch === epoch`）、`accountEnabled(user)` 与 `ctx.messaging.access(user, conversation_id)`：一旦用户退出登录、修改密码、撤销设备会话、停用账号或被移出私密会话，未过期令牌也立即失效。该令牌仅可用于此单条预览端点，不能认证任何其他 IM 接口。
3. **Desktop 本地代理适配（macOS / Windows 共用 `apps/desktop/src/host_server.rs`）**：
   - `apps/desktop/src/host_server.rs` 当前 `handle_im_http_proxy` 未透传 `content-security-policy` / `x-content-type-options` / `referrer-policy` / `x-frame-options`，且 `verify_capability_guard` 强制校验 `SameSite=Strict` Cookie（WKWebView / WebView2 在无 `allow-same-origin` 的沙箱 iframe 导航中可能省略 `SameSite=Strict` Cookie 或发送 `Origin: null`）。
   - 因此在 `host_server.rs` 中：
     - (a) 在 `pass_hdr` 补齐 `content-security-policy`、`x-content-type-options`、`referrer-policy`、`x-frame-options`；
     - (b) 新增严格的原始路径白名单匹配器 `is_html_preview_proxy_path(raw_path: &str)`——**绝不复用黑名单双解码或 `.` 过滤逻辑**，直接切分原始路径并精确要求段序列为 `["", "im", "v1", "conversations", cid, "attachments", rid, "html-preview"]`，其中 `cid` 与 `rid` 非空、长度 `<= 100`（对齐 `imHttpMaxParamLength`）且仅含 `[A-Za-z0-9_-]`；
     - (c) 通过 `url::form_urlencoded::parse` 严格校验查询串中存在且仅存在 1 个非空 `preview_token` 参数；
     - (d) 仅当满足 `GET` + `is_html_preview_proxy_path` + 单一非空 `preview_token` 且 `Origin` 为缺失 / `"null"` / `expected_origin` 时允许省略桌面能力 Cookie；并且在此免 Cookie 分支**显式禁止向上游转发 `authorization` 与 `idempotency-key` 请求头**（同时继续不转发任何桌面 Cookie），确保鉴权完全由上游 IM 对 `preview_token` 独立裁决。
4. **外链点击采用 Raft 风格的“不可信报告 + 父页热点按钮”模型**：
   - 绝不由 iframe 的 `postMessage` 直接触发 `window.open`（防止恶意 HTML 无用户手势自弹窗或劫持其他控件激活）。
   - 服务端仅在 `html-preview` 响应流中注入极轻量的静态桥接脚本（若原流以 UTF-16 BOM `0xFF 0xFE` / `0xFE 0xFF` 开头则跳过注入避免乱码；若原文档含 `<meta http-equiv="Content-Security-Policy">`，插在其前面以保留文档自有策略对其余字节的约束）。
   - 桥接脚本在非 iframe 场景、无 `bridge_nonce` 或 `bridge_parent_origin` 不是精确的 `http:`/`https:` origin（绝不允许 `'*'`）时保持完全 no-op；激活后仅上报可见外部 `<a href>`（排除空链接与 `#` 页内锚点）的视口矩形坐标。
   - 因为恶意文档与桥接脚本共享同一 JS 执行域，父页 `html-preview-bridge.ts` 将所有入站消息视为不可信输入，独立强制执行全部门禁：
     1. `event.source === iframe.contentWindow`；
     2. 协议标记 `nanoHtmlPreviewBridge === 1` + 当前 `nonce` + 当前加载的 `documentEpoch`；
     3. 父页硬上限裁剪：最多 64 条外链、每条最多 8 个矩形，坐标必须为有限数值、宽高为正并严格钳制到当前预览容器视口 `[0, viewportWidth/Height]` 内；
     4. URL 白名单校验（`new URL(rawHref)` 不传 base 拒绝相对路径，仅允许 `https:` / `http:`、禁止内嵌 `username`/`password`、长度 `<= 4097`、禁止指向当前 IM 站点同源 `isCurrentImOrigin`）。
   - 父页在 `overflow: hidden` 覆盖层中为通过校验的外链渲染自有透明 `<button>`；若桥接在超时窗口（1200ms）内未上报（如 UTF-16 文档或文档自身脚本异常），自动解除“准备预览…”遮罩，确保预览内容绝不永久卡死。
   - 点击外部链接：Web 端执行 `window.open(href, "_blank", "noopener,noreferrer")`，若返回 `null` 则在底部展示可操作兜底条（真实主机名 + 完整 URL + 打开链接按钮 + 关闭按钮）；Desktop 端调用 `openDesktopExternal(href)` 经系统默认浏览器打开，失败时同样展示兜底条。
5. **与既有弹窗体验一致的「预览 / 源码」双模式、独立状态隔离与体积上限**：
   - HTML 渲染预览单文件上限 `10 MiB`（`HTML_PREVIEW_MAX_BYTES`，超出由 `html-preview-url` 返回 `413` 并在弹窗降级展示“超过在线预览上限 + 下载完整文件”）。
   - 默认进入「预览」模式；首次切换至「源码」模式时按需通过 `authFetch` 从原始附件 URL 以 `readBoundedTextPreview(..., 512 KiB)` 读取原文。
   - **预览态与源码态完全独立管理**：源码标签页维护独立的 `sourceState`（`idle | loading | text | binary | error`），即使原 HTML 为非 UTF-8 编码（返回 `binary`）或源码拉取失败，也仅在「源码」页签内展示友好降级与下载入口，不会清空或重置「预览」页签的 iframe。
   - **切换页签时的 iframe 与热点生命周期**：切至「源码」页签时隐藏 iframe 容器并同时卸载/禁用外链热点覆盖层（防止不可见透明按钮拦截代码区点击），切回「预览」页签时恢复可见并主动触发一次外链矩形重同步（重发 `activate` 与尺寸变更同步，避免隐藏期间容器尺寸为 `0×0` 导致热点错位）。

## 2. 接口与模块设计

### 2.1 `@nano/product-contracts`

- `packages/product-contracts/src/attachment-media.ts`：
  - 新增共享判定 `isHtmlAttachment(fileName: string, contentType?: string | null): boolean`：
    - 先检查完整拒绝名单：扩展名命中 `.svg` / `.svgz` / `.xhtml` / `.mhtml` 或归一化 MIME 命中 `image/svg+xml` / `application/xhtml+xml` 时一律返回 `false`；
    - 随后仅当归一化 MIME 为 `text/html` 或扩展名为 `.html` / `.htm` 时返回 `true`。
    - 服务端与前端共用此函数，杜绝分类漂移。
- `packages/product-contracts/src/im-http-routes.ts`：
  - 新增两条只读路由：
    - `'/im/v1/conversations/:conversation_id/attachments/:resource_id/html-preview-url': read`
    - `'/im/v1/conversations/:conversation_id/attachments/:resource_id/html-preview': read`
- `packages/product-contracts/src/im-http-query.ts`：
  - `GET /im/v1/conversations/:conversation_id/attachments/:resource_id/html-preview-url`：`noQuery`（空查询，仅限真人用户认证，不接受 `agent_id`）
  - `GET /im/v1/conversations/:conversation_id/attachments/:resource_id/html-preview`：required `['preview_token']`，optional `['bridge_nonce', 'bridge_parent_origin']`
- `packages/product-contracts/src/im-media-http.ts`：
  - `mediaHttp.htmlPreviewUrl`：`imJsonOperation('/im/v1/conversations/:conversation_id/attachments/:resource_id/html-preview-url', 'GET', z.object({ url: text, expires_at: text, byte_size: z.number().int().nonnegative() }))`
  - `mediaHttp.htmlPreview`：`{ method: 'GET', url: '${files}/:resource_id/html-preview' }`
- `packages/product-contracts/src/window-bridge.ts`：
  - 声明 HTML 预览外链桥接协议常量（`htmlPreviewBridgeMarker = 'nanoHtmlPreviewBridge'`）及消息 schema（`activate`、`links`），供服务端与前端对齐。

### 2.2 `apps/im-server`

- `apps/im-server/src/html-preview-bridge.ts`（新模块）：
  - 导出 `HTML_PREVIEW_MAX_BYTES = 10 * 1024 * 1024`、`HTML_PREVIEW_TOKEN_TTL_SECONDS = 120`、`buildHtmlPreviewCsp()`、`signHtmlPreviewToken(secret, claims)`、`verifyHtmlPreviewToken(secret, token, expectedConversationId, expectedResourceId, nowSec)`、`createHtmlPreviewBridgeTransform()`。
  - `claims` 结构：`{ c: string; r: string; sub: string; sid: string; epoch: number; exp: number }`。
  - `buildHtmlPreviewCsp()` 返回：
    `default-src 'none'; sandbox allow-scripts; script-src 'unsafe-inline' https:; style-src 'unsafe-inline' https:; img-src data: blob: https:; font-src data: https:; media-src data: blob: https:; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; worker-src 'none'; frame-ancestors 'self'`
  - `createHtmlPreviewBridgeTransform()`：检测 UTF-16 BOM（`0xFF 0xFE` / `0xFE 0xFF`）时直通不注入；否则流式缓冲头部窗口扫描第一个非注释/非脚本/非样式内的 `<meta http-equiv="Content-Security-Policy" ...>`，命中则插在其前，否则追加到流尾。桥接脚本校验 `bridge_parent_origin` 为合法 `http:`/`https:` 精确 origin（非 `'*'`），无参或非法时完全 no-op。
- `apps/im-server/src/media.ts`：
  - 注册 `mediaHttp.htmlPreviewUrl`（使用 `ctx.identity.authenticateRequest(req)` 拒绝 Gateway 凭据，并从 `ctx.identity.accessSession(...)` 提取 `{ sub, sid, epoch }`；调用 `ctx.messaging.access(user, conversation_id)`；校验资源与磁盘文件存在；校验 `isHtmlAttachment(resource.file_name, resource.content_type)` 否则 `415`；校验 `resource.byte_size <= HTML_PREVIEW_MAX_BYTES` 否则 `413`；返回相对路径 `url`、`expires_at`、`byte_size`）。
  - 注册 `mediaHttp.htmlPreview`（`config: { selfManagedAuth: true }`）：
    - 始终先设置 `Cache-Control: private, no-store`（覆盖错误响应）；
    - 解析并验签 `preview_token`（缺失、格式非法、签名不匹配、过期或 `(c, r)` 与路径不符均统一返回 `401`）；
    - 实时校验 `ctx.identity.validSession(claims.sid)`（确认 `session.user_id === claims.sub && session.epoch === claims.epoch`）、查用户并校验 `accountEnabled(user)`（否则 `401` / `403`）、调用 `ctx.messaging.access(user, conversation_id)`（无权限返回 `404`）；
    - 校验资源存在、通过 `isHtmlAttachment`（否则 `415`）、未超 `HTML_PREVIEW_MAX_BYTES`（否则 `413`）；
    - 设置响应头：`Content-Type: text/html; charset=utf-8`、`Content-Disposition: inline; ...`、`Cache-Control: private, no-store`、`X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer`、`X-Frame-Options: SAMEORIGIN`、`Content-Security-Policy: buildHtmlPreviewCsp()`；
    - 通过 `createReadStream(...).pipe(createHtmlPreviewBridgeTransform())` 流式输出。
- `apps/im-server/src/server.ts`：
  - 在 `onSend` 中精确匹配 `const htmlPreview = req.routeOptions.url === mediaHttp.htmlPreview.url;`：
    - `X-Frame-Options` 对 `viewerAsset || htmlPreview` 设为 `SAMEORIGIN`，其余仍为 `DENY`；
    - `Referrer-Policy` 对 `htmlPreview` 设为 `no-referrer`，其余仍为 `strict-origin-when-cross-origin`；
    - `Access-Control-Allow-Origin: *` 仅保留给 `viewerAsset`，绝不应用于 `htmlPreview`；
    - 响应已设置 `Content-Security-Policy` 时不被 SPA 默认头覆盖。

### 2.3 `apps/desktop`

- `apps/desktop/src/host_server.rs`：
  - 新增严格原始路径匹配函数 `is_html_preview_proxy_path(raw_path: &str) -> bool`（零 percent-decoding、零 `.` 过滤，精确校验 8 段 `["", "im", "v1", "conversations", cid, "attachments", rid, "html-preview"]` 且 `cid`/`rid` 为 1..=100 位 `[A-Za-z0-9_-]`）与 `has_single_nonempty_preview_token(raw_query: Option<&str>) -> bool`（使用 `url::form_urlencoded::parse` 校验恰好 1 个非空 `preview_token`）。
  - `handle_im_http_proxy` 对 `GET` + `is_html_preview_proxy_path(uri.path())` + `has_single_nonempty_preview_token(uri.query())`：
    - 允许省略 `CAP_COOKIE_NAME`（但若携带 `Origin` 头则仍仅允许 `"null"` 或 `expected_origin`，拒绝任何其他跨源 `Origin`）；
    - 在该免 Cookie 分支明确**不转发** `authorization` 与 `idempotency-key` 请求头；
  - 在 `pass_hdr` 中统一透传 `content-security-policy`、`x-content-type-options`、`referrer-policy`、`x-frame-options`。

### 2.4 `src/IM/frontend`

- `src/IM/frontend/src/features/chat/attachments/attachment-preview.ts`：
  - `AttachmentPreviewKind` 扩展为 `"markdown" | "csv" | "text" | "pdf" | "html"`。
  - 从 `DENIED_PREVIEW_EXTENSIONS` 移除 `"html"`, `"htm"`，从 `DENIED_PREVIEW_MIMES` 移除 `"text/html"`；保留 `"svg"`, `"svgz"`, `"xhtml"`, `"mhtml"` 与 `"image/svg+xml"`, `"application/xhtml+xml"`。
  - `attachmentPreviewKind` 复用 `@nano/product-contracts` 的 `isHtmlAttachment(fileName, contentType)`，在拒绝名单检查之后优先返回 `"html"`。
  - 新增 `parseProtectedAttachmentParams(href: string)`：先经 `protectedResourceUrl(href)` 校验同源与路径，再严格匹配 `/^\/im\/v1\/conversations\/([a-zA-Z0-9_-]+)\/attachments\/([a-zA-Z0-9_-]+)$/` 返回 `{ conversation_id, resource_id }`（`/images/:id` 或非站内附件返回 `null`，避免错误调用预览接口）。
- `src/IM/frontend/src/features/chat/attachments/html-preview-bridge.ts`（新模块）：
  - 实现 `validateHtmlPreviewExternalLink(rawHref, currentHref, desktopImOrigin)`（无 base 解析、`https:`/`http:` 白名单、禁凭据、长度 `<= 4097`、禁 `isCurrentImOrigin`）、`openHtmlPreviewExternalLink(link)`（Desktop 走 `openDesktopExternal`，Web 走 `window.open(..., "_blank", "noopener,noreferrer")`）、`useHtmlPreviewBridge({ active, viewportRef })`（独立执行 `64 × 8` 上限、正有限视口坐标钳制、1200ms 兜底计时器、切回可见时自动重发 `activate` 重同步热点）。
- `src/IM/frontend/src/features/chat/attachments/html-preview-frame.tsx`（新模块）：
  - 渲染 `<iframe sandbox="allow-scripts" referrerPolicy="no-referrer" src={framedUrl} ... />`、加载准备态、仅在 `active` 时显示的 clipped 外链透明热点按钮覆盖层，以及弹窗被拦底部兜底提示条（中英文文案）。
- `src/IM/frontend/src/features/chat/attachments/attachment-preview-modal.tsx` & `src/IM/frontend/src/styles/global.css`：
  - `kind === "html"` 时：
    - 仅接受 `parseProtectedAttachmentParams(href)` 解析出的合法附件路由，通过 `const op = mediaHttp.htmlPreviewUrl.request({ params });` + `authFetch(op.path, { signal, cache: "no-store", redirect: "error" })` + `op.decode(await res.json())` 获取短时预览 URL（满足 CI `unbound-im-request` 合约检查）；HTTP `413` 映射为 `status: "too_large"`；未登录（`!self`）或非附件路由或异常映射为 `status: "error"` 并保留下载回退；收到 `im:conversation-invalidated` 或 `!self` 自动关闭弹窗。
    - 独立维护 `htmlSourceState: { status: "idle" | "loading" | "text" | "binary" | "error"; ... }`：首次切到「源码」时按需从 `privateUrl` 以 `readBoundedTextPreview(..., TEXT_PREVIEW_MAX_BYTES)` 加载，失败或 `binary` 仅在「源码」视图内提示并给下载按钮，不破坏「预览」iframe。
    - 顶部展示「预览 / 源码」切换标签（渲染预览就绪或源码就绪时均可切换），源码态下提供复制按钮，任意态下提供下载完整原文件按钮（始终下载原始 `privateUrl` 字节）。
  - 补充 `.chat-file-preview-dialog--html`、`.chat-file-preview-html-*` 样式（兼容浅色/深色主题，iframe 给明确纸面背景与无边框满幅体验，兜底条层次清晰不遮挡标题栏）。

## 五端对齐矩阵

| 平台 | 处置方式 | 影响范围、理由与验证投影 |
|---|---|---|
| `Web` | `native-sync` | 同步修改 `src/IM/frontend/src/features/chat/attachments/*` 与 `global.css`，接入 HTML 沙箱渲染预览、预览/源码切换、外链安全打开与兜底提示；由 Vitest 组件测试与真实 Chromium E2E 验证。 |
| `Desktop (macOS)` | `native-sync` | 共享 `src/IM/frontend` 预览弹窗并经 `openDesktopExternal` 打开外链；同步修改 `apps/desktop/src/host_server.rs` 透传安全响应头并支持沙箱 iframe 只读预览请求；由 Rust `cargo test` 代理单测与 Web/Desktop 共享前端测试验证。 |
| `Desktop (Windows)` | `native-sync` | 与 macOS 共享同一 `apps/desktop/src/host_server.rs` 代理与 `src/IM/frontend` 预览弹窗（无平台差异化路径/IPC）；由 `apps/desktop` 单元测试与前端测试覆盖。 |
| `iOS` | `platform-exempt` | iOS 原生客户端 `src/IM/ios/NanoIM/UI/MediaViews.swift` 的 `AttachmentView` 已通过系统 QuickLook 原生预览非图片附件且未拦截 `.html`，符合 `spec.md` 非目标边界，无需修改 Swift 原生源码。 |
| `Node (macOS / Windows / Linux)` | `platform-exempt` | Node 节点仅负责 Agent 附件上传/下载中继，`packages/product-contracts/src/attachment-media.ts` 已将 `.html`/`.htm` 映射为 `text/html`，不承载前端预览或新节点 RPC，无需修改 `apps/node`。 |

## 4. 长期契约变更（Delta-Spec）

- **影响文档**：
  1. `docs/specs/im/conversations-messages.md`（`### Requirement: IM 托管聊天附件按当前会话读取资格授权`）：
     - 补充：原始下载端点继续对 `.html`/`.htm` 等非光栅附件返回 `Content-Disposition: attachment` 与 `default-src 'none'; sandbox`；新增仅限有效真人成员会话的专用 HTML 预览链接签发与预览流端点，预览令牌绑定 `(conversation_id, resource_id, sub, sid, epoch)` 且短时有效、每次预览请求复核当前登录会话有效性与会话读权限（登出/改密/撤权后立即失效），预览响应返回 `Content-Disposition: inline` 与独立沙箱 CSP（`sandbox allow-scripts`、允许内联与 HTTPS 静态资源、禁止 `connect-src`/`object-src`/`base-uri`/`form-action`/`worker-src`、`frame-ancestors 'self'`），超过 10 MiB 返回 `413` 并引导下载。
  2. `docs/specs/im/web-chat-ux.md`（并同步更新 `docs/specs/im/spec.md` 索引计数与 `对齐: feat-980`）：
     - 新增/补充 HTML 附件端内预览 Requirement/Scenario：`.html`/`.htm`/`text/html` 附件在 Web/Desktop 聊天卡片支持点击打开宽幅沙箱预览弹窗（默认渲染预览，支持「预览 / 源码」切换、复制源码与下载原始文件），支持合法外部 `http(s)` 链接经父层热点安全新开与弹窗被拦兜底提示；`.svg`/`.svgz`/`.xhtml`/`.mhtml` 仍保持仅下载。
  3. `docs/specs/im/desktop-client.md`：
     - 在聊天附件预览场景中补充：Desktop 主窗口本地代理透传附件与 HTML 预览的安全响应头，支持 HTML 附件沙箱预览（且免 Cookie 的只读预览代理分支严格校验原始路径与 `preview_token` 并不转发凭据头），HTML 预览内的外部链接经系统默认浏览器打开且不携带 IM 凭据。
- **随包内置 Skill 影响**：无（未变更 Agent 工具 schema、Feature 开关、配置项或工作模式）。
- **Agent Context 影响**：无（模型侧附件上传/下载工具与提示词未变化）。
- **离线评测底座影响**：无（未触及 PA 运行时装配或评测宿主）。
- **一次性部署迁移**：无（无数据库 schema 变更或存量数据迁移，不生成 `deployment-prompt.md`）。

## 5. Milestones

| ID | 依赖 | 并行组 | 文件范围 | 退出标准（`[reviewer]` / `[worker]`） |
|---|---|---|---|---|
| `M1` | 无 | `G1` | `packages/product-contracts/src/{attachment-media,im-http-routes,im-http-query,im-media-http,window-bridge}.ts`<br>`apps/im-server/src/{html-preview-bridge,media,server}.ts`<br>`apps/im-server/tests/media.test.ts`<br>`apps/desktop/src/host_server.rs`<br>`src/IM/frontend/src/features/chat/attachments/{attachment-preview,attachment-preview-modal,html-preview-bridge,html-preview-frame,attachment-preview.test}.*`<br>`src/IM/frontend/src/styles/global.css`<br>`docs/specs/im/{spec,conversations-messages,web-chat-ux,desktop-client}.md` | `[reviewer]` 在真实 Web 浏览器与隔离 IM 栈中，点击聊天内 `.html` 附件打开沙箱预览弹窗，页面样式与内联 JS 交互正常，切换「源码」可看行号与复制且切回「预览」保持正常，点击合法外链可安全新开（被拦时见兜底条），危险协议与跨源/越权/登出后旧令牌被拒，原下载地址保持强制下载与严格 CSP，`.svg`/`.svgz`/`.xhtml` 仍仅下载。<br>`[worker]` `pnpm build`、`pnpm typecheck`、契约/后端/前端单测、`cargo test`（Desktop `host_server` HTML 预览代理测试）、真实 Chromium 隔离端到端验证与 `./scripts/docs-check` 全部通过。 |

## 本次审查安排

| 编组 | 本次需要回答的问题 | 能力 / 阶段 | 证据方法与共享定位 |
|---|---|---|---|
| `R1` | 代码正确性、安全边界（HMAC 令牌 + 实时会话/ACL 复核、CSP、无 `allow-same-origin`、Desktop 严格原始路径白名单与头透传、桥接防伪造与上限）、需求/设计覆盖与最终 delta-spec 是否完全对齐？ | `change-code-review`（含最终 delta 校对） | 独立子代理审查完整 diff、单测与契约测试输出、以及归并后的 `docs/specs/im/*` |
| `R2` | 真实浏览器内 HTML 附件预览弹窗的视觉层级、预览/源码切换、内联 JS 交互、外链点击与兜底条、大文件/失败降级体验是否清晰无瑕疵？ | `frontend-experience-review` + `product-journey-review` | 在隔离 worktree IM 栈上用真实 Chromium 操作发送/预览 HTML 附件并截取桌面与窄视口画面，交独立审查者结合真实截图与活栈/运行结果复核 |

- **关键旅程录屏判断**：不强制录屏（本次为既有附件预览弹窗新增 HTML 格式分支，未改动注册/主导航/核心聊天发送主链路，且已通过真实 Chromium 端到端交互与多状态截图验证关键路径）。

## 7. Changelog

- 2026-12-15：将父层外链热点由 `<button onClick={window.open}>` 升级为父页自有原生 `<a href target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">`（修复 `window.open(..., "noopener,noreferrer")` 恒返回 `null` 导致 Web 端每次成功打开新标签页仍误弹兜底框的问题，并天生支持原生悬停地址预览、右键复制与 `⌘+点击`）；Desktop 端点击继续拦截走 `openDesktopExternal`，仅在系统唤起失败时展示中性底栏与「复制链接」兜底操作。
