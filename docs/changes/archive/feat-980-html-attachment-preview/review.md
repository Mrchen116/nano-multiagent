# Review & Verification: feat-980-html-attachment-preview

- **Reviewed HEAD**: `3526984e03fa9c0562015ee38099654aa384cc4e`
- **validated_at**: `3526984e03fa9c0562015ee38099654aa384cc4e`
- **Base**: `origin/develop` (`620d2f5fb`)
- **总评**: `Approved`

## 审查结果汇总

| 编组 / 专项 | 审查范围 | 判断 | 证据与说明 |
|---|---|---|---|
| `R1 / change-code-review` | 共享 HTML 分类与拒绝名单（`attachment-media.ts`、`attachment-preview.ts`） | `pass` | `isHtmlAttachment` 先检查 `.svg`/`.svgz`/`.xhtml`/`.mhtml` 与 `image/svg+xml`/`application/xhtml+xml` 拒绝名单，服务端与前端共享无漂移。 |
| `R1 / change-code-review` | 合约与边界清单（`product-contracts`、`contract-inventory`、`GeneratedContracts.swift`、`NativeHTTPValidation.js`） | `pass` | 新增两条只读媒体路由、`missingStatus: 401`、`mediaHttp.htmlPreviewUrl` 与 `window-bridge` 协议，已通过 `pnpm check:client-contracts`、`pnpm inventory:contracts`（5244 观测零告警）与 `pytest tests/contract/`（26/26）。 |
| `R1 / change-code-review` | IM 服务端预览鉴权、实时会话/ACL、CSP 与流生命周期（`media.ts`、`server.ts`、`html-preview-bridge.ts`） | `pass` | 仅接受真人会话签发 120s 单附件 HMAC 令牌；`html-preview` 缺失/无效/过期/错路径统一返回 `401` + `Cache-Control: private, no-store`，实时核验 `validSession`/`accountEnabled`/`messaging.access`，下发独立沙箱 CSP（`sandbox allow-scripts`、`connect-src 'none'`、`frame-ancestors 'self'`，无通配 CORS），跳过 UTF-16 BOM，在 `<meta CSP>` 前注入桥接，关闭时销毁上游 `ReadStream`；原下载路由保持 `attachment` + `default-src 'none'; sandbox` 与未修改字节（`apps/im-server/tests/media.test.ts` 3/3）。 |
| `R1 / change-code-review` | Desktop 本地代理（`apps/desktop/src/host_server.rs`） | `pass` | 严格 8 段原始路径白名单（零解码/零点段归一化）、单一非空 `preview_token` 校验、fail-closed 多 `Origin` 校验、免 Cookie 分支禁止转发 `authorization`/`idempotency-key`/请求体，透传四项安全响应头，由 `cargo test html_preview_proxy`（2/2）验证。 |
| `R1 / change-code-review` | 前端沙箱弹窗、预览/源码隔离与外链桥接（`attachments/*`、`global.css`） | `pass` | `<iframe sandbox="allow-scripts" referrerPolicy="no-referrer">`、严格 `/attachments/` 解析 + 强类型 `mediaHttp.htmlPreviewUrl`、`413 -> too_large`、登出/`im:conversation-invalidated` 自动关闭、独立源码懒加载与错误重试、父层外链热点上限与视口钳制、拒绝超长/控制字符/伪协议/同源 URL、重切预览保活兜底计时器（`attachment-preview.test.tsx` 16/16 + `npm run build` 通过）。 |
| `R1 / delta-spec` | 长期行为契约归并（`docs/specs/im/{spec,conversations-messages,web-chat-ux,desktop-client}.md`） | `aligned` | 已基于最新 `origin/develop`（`620d2f5fb`）保留 `Conversations and Messages = 46` 并更新 `Web Chat UX = 50`、`对齐: feat-980`，`docs_check.py` 通过（254 篇文档、77 条路由）。 |
| `R2 / frontend-experience-review` | 桌面（`1280×860`）与窄屏（`390×844`）视觉层级、按钮可发现性与弹窗被拦兜底条 | `pass` | 真实 Chromium 截图 `01-desktop-html-preview.png`、`02-desktop-popup-fallback.png`、`03-desktop-html-source.png`、`04-narrow-html-preview.png`、`05-narrow-popup-fallback.png` 经独立复审确认：标题与模式切换清晰、窄屏页眉左 tab 右下载/关闭对齐、底部兜底条与错误态在窄屏保留完整文字标签且无遮挡。 |
| `R2 / product-journey-review` | `spec.md` 全部 9 条用户场景（渲染交互、源码切换/复制、原文件下载、沙箱隔离探针、外链安全打开、弹窗被拦兜底、越权/会话失效、413/非 UTF-8 降级、SVG/其他格式不回归） | `pass` | 隔离 IM 栈 + 真实 Chromium 实测验证内联 JS 计数（`Clicks: 1`）、实时隔离探针（`origin: "null"` / `parentDomBlocked` / `storageBlocked` / `fetchBlocked`）、外链热点与窄屏兜底条（`openBtnLabelVisible: true`）、预览↔源码切换状态保留及 `diagram.svg` 仅下载，配合前后端与 Desktop 自动化测试完整闭环。 |

## 自动化验证记录

- `pnpm build` & `pnpm typecheck`：通过
- `pnpm exec vitest run packages/product-contracts/tests/im-http-routes.test.ts apps/im-server/tests/media.test.ts`：6/6 通过
- `src/IM/frontend`: `./node_modules/.bin/vitest run src/features/chat/attachments/attachment-preview.test.tsx`：16/16 通过；`npm run build`：通过
- `cargo test --manifest-path apps/desktop/Cargo.toml html_preview_proxy`：2/2 通过
- `pnpm check:client-contracts` & `pnpm inventory:contracts`：通过（5244 观测，0 告警）
- `pytest tests/contract/test_runtime_dependency_contract.py tests/contract/test_client_contract_parity.py -q`：26/26 通过
- `python3 scripts/docs_check.py`：通过（254 maintained Markdown sources, 77 required routes）
- 隔离 IM 栈 + 真实 Playwright Chromium 端到端实测：通过（桌面 `1280×860` + 窄屏 `390×844`）

## 流程收口

- **最终裁决**：Approved
- **开放问题**：无
- **关键旅程录屏**：不适用（未改动注册/主导航/聊天主发送链路，已由真实 Chromium 端到端交互与 5 张多状态桌面/窄屏截图完整取证）
