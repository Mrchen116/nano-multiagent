# Gate 2 Design Review: feat-980-html-attachment-preview

## Round 1

### Findings

#### CRITICAL

1. **`preview_token` principal reconstruction is broken for Gateway callers and unnecessary (`design.md` §1.2, §2.1, §2.2)**
   - Gateway principals have no `id` field and require `agentId`, `node_id`, `owner_id`, and `node_epoch` for `ctx.messaging.access`. HTML preview is strictly a human browser/Desktop feature; `html-preview-url` should authenticate via `ctx.identity.authenticateRequest(req)` / `accessSession`, omit `agent_id` from query contract, and omit `principal_kind` from `preview_token`.

2. **Desktop `is_html_preview_proxy_path` allowlist reuses denylist double-decoding / dot-stripping (`design.md` §2.3)**
   - Reusing denylist double-decoding/dot-stripping for a cookie-bypass allowlist introduces a parser differential against raw path forwarding (`im_proxy_request`). Must use a strict raw-path allowlist matcher (`["", "im", "v1", "conversations", cid, "attachments", rid, "html-preview"]`, `[A-Za-z0-9_-]{1,100}`, zero percent-decoding/dot-filtering), exact single non-empty `preview_token` parsing via `url::form_urlencoded::parse`, and never forward `authorization` / `idempotency-key` on the cookie-exempt branch.

#### WARNING

1. **`preview_token` omits user session revocation (`sid` / `epoch`), leaving a 120s post-logout / post-revocation bypass (`design.md` §1.2, §2.2)**
   - Must bind `(conversation_id, resource_id, sub, sid, epoch, exp)` and re-verify `ctx.identity.validSession(sid)` (`session.user_id === sub && session.epoch === epoch`), `accountEnabled(user)`, and `ctx.messaging.access(user, conversation_id)`.
2. **Server `isHtmlAttachment` and frontend `attachmentPreviewKind` deny-list drift on `.svgz` and active MIMEs (`design.md` §2.1, §2.4)**
   - Must enforce the full denied extension set (`.svg`, `.svgz`, `.xhtml`, `.mhtml`) and denied MIME set (`image/svg+xml`, `application/xhtml+xml`) first inside shared `isHtmlAttachment` and reuse it in frontend `attachmentPreviewKind`.
3. **Untrusted iframe `postMessage` bounds, `bridge_parent_origin` validation, and `Preview <-> Source` state/hotspot lifecycle are underspecified (`design.md` §1.4, §1.5, §2.4)**
   - Parent-side must independently cap `64 links × 8 rects` and clamp finite positive viewport coordinates; bridge script must validate `bridge_parent_origin` is an exact `http:`/`https:` origin (never `'*'`); Source tab needs isolated lazy state (`idle | loading | text | binary | error`), hotspot overlay hidden/disabled in Source mode, and link-rect resync when switching back to Preview.
4. **Frontend `html-preview-url` invocation must enforce `/attachments/` path matching and typed contract request to avoid CI `unbound-im-request` failure (`design.md` §2.4)**
   - Strictly parse `{ conversation_id, resource_id }` from `/im/v1/conversations/:cid/attachments/:rid`, invoke `mediaHttp.htmlPreviewUrl.request({ params: { conversation_id, resource_id } })` via `authFetch(op.path, ...)` + `op.decode(...)`, map HTTP `413` to `too_large`, and auto-close on `im:conversation-invalidated` or `!self`.

#### NOTE

1. Match `req.routeOptions.url === mediaHttp.htmlPreview.url` in `server.ts` `onSend`, keep `html-preview` strictly separate from `viewerAsset`'s `Access-Control-Allow-Origin: *`, and preserve `Cache-Control: private, no-store` on error responses too.
2. Return uniform `401` on `preview_token` validation failures (no partial-match oracle).
3. Correct canonical Requirement title in `docs/specs/im/conversations-messages.md` (`Requirement: IM 托管聊天附件按当前会话读取资格授权`) and include `docs/specs/im/spec.md` in M1's file scope.
4. Add UTF-16 BOM (`0xFF 0xFE` / `0xFE 0xFF`) guard in `createHtmlPreviewBridgeTransform` to skip UTF-8 script injection on UTF-16 HTML streams.

### Verdict

Changes Requested

## Round 2

### Findings

- **CRITICAL**: None
- **WARNING**: None
- **NOTE**: None

### Verdict

Approved

All 2 CRITICAL, 4 WARNING, and 4 NOTE findings from Round 1 have been resolved in `design.md` with zero remaining contradictions or contract gaps.
