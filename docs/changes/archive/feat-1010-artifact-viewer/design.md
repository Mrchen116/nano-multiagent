# feat-1010: 对话右侧并行 Artifact 展示工作台 — 技术方案

> 对齐: spec.md v1

## Changelog

## 现状分析

### 涉及范围

- **Web / Desktop 共享前端（`src/IM/frontend/src/`）**：
  - `features/chat/chat-workspace-page.tsx`：顶层聊天工作台布局（`ConversationSidebar` + `MessagePane` + 右侧 `ConversationTasksPanel`）。
  - `features/chat/components/message-pane.tsx`：聊天标题栏、消息列表、`MarkdownCodeBlock`、`MessageContents`、`ThreadColumn` 与 `ChatComposer` 集成。
  - `features/chat/attachments/`：`attachment-preview.ts`、`attachment-chip.tsx`、`attachment-link.tsx`、`html-preview-frame.tsx`、`html-preview-bridge.ts`、`message-video.tsx` 及既有独立预览弹窗 `attachment-preview-modal.tsx`。
  - `features/chat/components/message-image.tsx`：受保护图片缩略图与独立放大弹窗。
  - `features/chat/artifacts/`（新增）：右侧并行 Artifact 工作台（状态管理、分栏拖拽与抽屉外壳、标签栏、本会话文件清单、统一多格式渲染器与工具栏、引用回聊与本地附件注入闭环）。
  - `desktop/workspace-path-actions.tsx`、`desktop/desktop-api.ts`：Desktop 本机工作区链接、工具路径预览入口与受控宿主 HTTP 调用。
  - `styles/global.css`、`i18n/zh.json`、`i18n/en.json`：Crewden 风格分栏/抽屉/渲染器样式与双语词条。
- **共享契约（`packages/product-contracts/src/` 与 `scripts/generate-desktop-http.ts`）**：
  - `desktop-local-wire.ts`：扩展 `resolve-workspace` 命令的 `mode` 枚举支持只读 `'read'` 与可选 `workspace_root` 返回。
  - `desktop-http.ts` 与 `scripts/generate-desktop-http.ts`：在 `desktop-http.ts` 中新增面向 `/desktop/v1/*` 非 JSON 字节流/HTML 响应的 `rawRoute` 声明辅助函数（不包裹 `checked_json_response`），登记 `workspaceFileMeta`（JSON）、`workspaceFileRead`（raw）、`workspaceHtmlPreview`（raw）与 `desktopQueries.workspaceHtmlPreview`，同步运行 `scripts/generate-desktop-http.ts`、`scripts/generate-client-contracts.ts` 与 `pnpm run inventory:contracts`。
- **Node 本机管理（`apps/node/src/local-admin.ts`）**：
  - `resolveLocalWorkspaceTarget` 接受 `mode: 'read'`（保留 `realpath` 工作区边界校验，仅 `'open'` 模式阻断可执行后缀，返回 `workspace_root` 以便展示相对路径）。
- **Desktop Rust 宿主（`apps/desktop/src/host_server.rs`、`apps/desktop/src/lan.rs`、`apps/desktop/src/generated_desktop_*.rs`）**：
  - 复用 `verify_capability_guard`、`authenticate_caller`、`WORKSPACE_AUTHORIZE`（新增读接口强制 fail-closed）与 `ResolveWorkspace`，新增本机工作区只读元数据查询、受限字节流读取与严格沙箱隔离的本机 HTML 预览端点（短生命周期内存 `preview_token` 绑定 `canonical_path` / `owner_id` / `storage_key` / `context_epoch`，并在全部 5 处 `trajectory_tickets` 清理点同步清空）。

### 既有约束

- **架构红线（`AGENTS.md` / `SPEC.md`）**：前端与 IM Server 均不 import DSH；Desktop 宿主仅经由 `@nano/product-contracts` 声明的回环 HTTP 接口与前端通信，所有契约变更必须同步生成文件并通过 `pnpm run check:client-contracts` 与 `pnpm run inventory:contracts`。
- **传输归口约束（`scripts/contract-inventory/http-boundary.ts`）**：新增 `src/IM/frontend/src/features/chat/artifacts/` 下的全部 HTTP 请求必须经 `authFetch` 与 `desktop-api.ts` 发起，不直接调用全局 `fetch()`。
- **安全与权限边界**：
  - IM 受保护附件/图片继续走 `authFetch`（绝不把 access token 放进 URL），登出/切号/切服或会话失权（`im:conversation-invalidated`）立即关闭/清理对应会话（含后台会话）的标签并释放全部 `blob:` URL。
  - HTML 预览（无论 IM 附件、Desktop 本机工作区、消息代码块还是用户挑选的本地 `.html`）统一强制 `sandbox="allow-scripts"` + `referrerPolicy="no-referrer"`（严禁 `allow-same-origin` / `allow-top-navigation` / `allow-forms` / `allow-popups`）与纵深 CSP（含 `default-src 'none'`、`connect-src 'none'`、`object-src 'none'`、`form-action 'none'`、`worker-src 'none'`），合法外链仅通过父页原生热点打开。
  - SVG 严禁内联 DOM 或 `<object>` 渲染，且继续保留在 `DENIED_HTML_PREVIEW_EXTENSIONS` 中拒绝进入 HTML 沙箱；在 Artifact 面板内严格以 `<img src="blob:...">` 安全渲染静态画面并提供 XML 源码切换，`.svgz` / `.xhtml` / `.mhtml` 继续保持仅下载。
  - Desktop 本机工作区读取必须经 IM `WORKSPACE_AUTHORIZE`（fail-closed）+ Node `realpath` 工作区 containment + Rust 读盘前二次 `canonicalize` containment 与 `is_file()` 校验；目录拒绝读取；可执行脚本仅允许文本只读预览与 Finder/Explorer 定位，不提供直接运行。
  - Markdown 数学公式渲染（`katex`）统一设置 `trust: false`、`throwOnError: false`、`strict: "ignore"` 并加载 `katex/dist/katex.min.css`。
- **Crewden 视觉与体验原则（`docs/product/web-im-principles.md`、`docs/development/frontend-experience.md`）**：
  - 沿用 Crewden 中性浅色阅读面（`--im-surface` / `--im-surface-2` / `--im-border` / `--im-accent: #6b43d8`），克制控件数量与文案，让界面自明。
- **兼容性**：不破坏既有消息复制、代码块复制、附件直接下载、线程恢复、草稿隔离和离线缓存行为；不在无 `ArtifactWorkspaceProvider` 的独立测试/页面中报错（保留既有独立 Modal 降级兜底）。

### 可复用能力

- **复用并扩展 `src/IM/frontend/src/features/chat/attachments/attachment-preview.ts`**：已有 `readBoundedTextPreview`（UTF-8 严检、NUL 二进制检测、流式 512 KiB 截断）、`parseDelimitedTable`（RFC 4180 CSV/TSV 解析）、`formatByteSize`、`parseProtectedAttachmentParams`。保持 `attachmentPreviewKind` 与 `DENIED_HTML_PREVIEW_EXTENSIONS` 对 HTML 沙箱的安全约束不变，新增独立的 Artifact 渲染类型分类器 `classifyArtifactKind` 覆盖 `markdown`、`html`、`svg`、`image`、`pdf`、`csv`、`json`、`diff`、`code`、`audio`、`video`、`unsupported`（严格排除 `.svgz`/`.xhtml`/`.mhtml`）。
- **复用并扩展 `HtmlPreviewFrame` 与 `html-preview-bridge.ts`**：IM 附件与 Desktop 本机 HTML 预览共用服务端/宿主 URL 路径；同时为 `HtmlPreviewFrame` 增量提供受控 `srcDoc` 模式，使 `inline_snippet` 与 `local_file` 的 HTML 预览共用同一套父页外链热点校验、冷却与失败兜底。
- **复用 `FileTypeBadge` 与 `fileAttachmentMeta`**：保持聊天卡片与右侧标签栏/文件清单视觉图标完全一致。
- **复用 `katex`（已安装 `0.16.47`）与 `react-markdown` + `remark-gfm`**：零新增重型依赖即可提供带公式、表格与代码高亮的 Markdown 渲染。
- **复用 `apps/desktop` 已有 `WORKSPACE_AUTHORIZE` + `LocalAdminCommand::ResolveWorkspace` + `open_or_reveal_workspace_path` + `verify_html_preview_origin_guard` + `apps/im-server/src/html-preview-bridge.ts` 的 CSP 与桥接协议**。
- **在 `ChatWorkspacePage` 接入并行面板，同时保留独立回退**：`AttachmentChip`、`MessageImage`、`MessageVideo` 存在 `ArtifactWorkspaceProvider` 时在右侧面板打开；无 Provider 时保留既有 `AttachmentPreviewModal` / 图片灯箱 / 剧场弹窗回退以兼容历史独立单测。

### 相关历史

- 近期 `feat-999`（视频流式播放与剧场弹窗）、HTML 附件沙箱预览（`html-preview-frame.tsx`）、本机工作区直达（`workspace-path-actions.tsx`）与 `ConversationTasksPanel`（右侧伴随任务栏）已建立了清晰的附件安全模型与工作台右侧栏位约定。本 unit 将这些分散的预览弹窗和本机路径入口收口为统一的并行 Artifact 工作台。

## 架构总览

改动前：点击附件或图片弹出全屏阻断式 Modal 遮挡聊天；代码块只能复制；Desktop 本机 `file://` 和工具路径只能跳出到 Finder/系统应用。

改动后：`ChatWorkspacePage` 挂载 `ArtifactWorkspaceProvider`，在右侧提供可调宽、多标签、可全宽展开、窄屏自动切抽屉的 `ArtifactPanel`，统一承载 **IM 附件/媒体**、**消息代码块**、**Desktop 本机工作区文件** 与 **用户本地挑选文件**，并通过非破坏性 `quoteToChat` / `attachFileToChat` 回调与左侧 `ChatComposer` 形成边看边聊闭环。

```mermaid
flowchart LR
  subgraph Triggers["聊天与桌面触发入口"]
    T1["AttachmentChip / MessageImage / MessageVideo / AttachmentLink"]
    T2["MarkdownCodeBlock (在右侧打开)"]
    T3["DesktopWorkspaceFileLink / WorkspacePathActions (本机工作区)"]
    T4["Chat 顶栏 文件按钮 & 面板打开本地文件"]
  end

  subgraph Frontend["src/IM/frontend — ArtifactWorkspaceProvider & ArtifactPanel"]
    Store["Per-(Account, Conversation) Tab Store\n(去重、宽度持久化、展开态、按会话清理)"]
    Inv["本会话文件清单\n(扫描消息附件与工作区路径)"]
    Render["ArtifactRenderer\nMD+KaTeX / HTML沙箱(URL+srcDoc) / SVG安全图 / Image缩放\nCSV筛选表 / JSON折叠树 / Diff / 代码高亮+查找 / PDF / Audio / Video"]
    Loop["边看边聊闭环\n非破坏性引用追加 / 本地文件加入上传队列"]
  end

  subgraph Backend["受控数据源"]
    IM["apps/im-server\n受保护附件 & html-preview & video-stream"]
    Desktop["apps/desktop host_server.rs\nPOST /desktop/v1/workspace/file-meta\nPOST /desktop/v1/workspace/file-read\nGET /desktop/v1/workspace/html-preview"]
    LocalPick["浏览器 File API\n(用户主动挑选本地文件)"]
  end

  T1 --> Store
  T2 --> Store
  T3 --> Store
  T4 --> Store
  Store --> Inv
  Store --> Render
  Render --> Loop
  Render -->|IM 源 authFetch| IM
  Render -->|Desktop 本机工作区 desktop-api| Desktop
  Render -->|本地文件 File| LocalPick
```

## 关键决策

1. **按左栏实测宽度校准分栏与抽屉断点，确保 `1024px+` 与开话题态严格零横向溢出**
   - 理由：实测 `global.css` 左主导航为 `64px`、`.chat-sidebar` 为 `300px`（合计 `364px`）。为避免 `1024px` 溢出并保证左侧聊天可读：
     - **常规无话题态（`openThreadId === null`）**：
       - 视口 `< 1024px`（含移动端）：Artifact 面板以右侧覆盖抽屉呈现（`width: min(100vw, 560px)`，手机 `100vw`），支持遮罩与 `Esc` 关闭。
       - 视口 `1024px–1199px` 且 Artifact 面板并列打开时：`.chat-sidebar` 自动收窄至 `236px`（左栏合计 `300px`，留出 `724px–899px` 给主聊天与面板），动态夹紧使聊天主区 `≥ 360px`、Artifact 面板 `≥ 340px`（`700px <= 724px`，零溢出）。
       - 视口 `≥ 1200px`：`.chat-sidebar` 维持 `300px`（留出 `≥ 836px`），默认面板宽 `460px`（可在 `[340px, max(340px, containerWidth - 360px)]` 范围内拖拽调节并持久化至 `localStorage`）。
     - **开话题态（`openThreadId !== null`）**：仅在视口 `≥ 1480px`（左栏 `364px` 后剩 `≥ 1116px`，可同时满足主聊天 `≥ 360px` + 话题 `360px` + Artifact `≥ 360px`）时保持三列并列；视口 `< 1480px` 时自动切换为右侧覆盖抽屉，绝不挤压主聊天与话题。
     - **与 `ConversationTasksPanel` 互斥**：宽屏下打开 Artifact 面板时隐藏任务栏，打开任务栏时收起 Artifact 面板（保留已开标签）。
   - 拒绝备选：在 `1024px` 保持 `300px` 侧栏硬塞 `360px + 340px`（会直接溢出 `40px`）或在 `1320px` 硬塞四栏。
   - 风险：窗口缩放跨断点时需立即同步面板渲染模式并夹紧当前宽度，拖拽过程禁用 CSS width transition。

2. **统一四种 Artifact 来源抽象（`im_attachment` / `desktop_workspace` / `inline_snippet` / `local_file`），闭合全部 HTML 沙箱渲染路径**
   - 理由：把数据源加载与内容渲染解耦，使四个来源共享一致的标签、渲染、源码切换、缩放、查找、复制与引用闭环。
   - 对 **HTML 预览**形成两条完整受控路径，均强制 `sandbox="allow-scripts"` + `referrerPolicy="no-referrer"`（严禁 `allow-same-origin` / `allow-top-navigation` / `allow-forms` / `allow-popups`）：
     1. **URL 模式**（`im_attachment` 与 `desktop_workspace`）：使用服务端/Desktop 宿主专有 tokenized URL（`?preview_token=...`），响应头附带与 `apps/im-server/src/html-preview-bridge.ts` 一致的 CSP（`default-src 'none'; sandbox allow-scripts; ... connect-src 'none'; frame-ancestors 'self'`）与注入桥接脚本；`HtmlPreviewFrame` 附加 `bridge_nonce` 与 `bridge_parent_origin` 查询参数。
     2. **受控 `srcDoc` 模式**（`inline_snippet` 与 `local_file`，`local_file` 同样受 `10 MiB` 上限约束）：在 `HtmlPreviewFrame` 新增 `srcDocHtml` 支持，解码 UTF-8/UTF-16 文本后在 `<head>` 前置注入防越权 CSP `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline' https:; style-src 'unsafe-inline' https:; img-src data: blob: https:; font-src data: https:; media-src data: blob: https:; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; worker-src 'none'">`（`<meta>` 不含浏览器忽略的 `sandbox`/`frame-ancestors`，由 iframe `sandbox="allow-scripts"` 属性保障不透明源隔离），同时注入直接内联 `nonce` 与 `window.location.origin`（不依赖 `about:srcdoc` 上为空的 `location.search`）的同协议外链坐标上报脚本，完全复用父页 `validateHtmlPreviewExternalLink` 与原生热点/Desktop 外部打开/失败兜底 UI。
   - 拒绝备选：对 `local_file` 传 `blob:` URL 给 `buildFramedSrc`（会被 `new URL` 路径化破坏）或裸渲染无 CSP/无外链桥接的 `srcDoc`。

3. **Desktop 本机工作区只读预览采用 `rawRoute` 契约扩展、fail-closed 授权、读前二次路径校验与全量 ticket 清理**
   - 理由：
     - `packages/product-contracts/src/desktop-http.ts` 中既有 `route()` 禁止 `/desktop/v1/*`，`jsonRoute()` 又强制 `checked_json_response`（会 500 拒绝非 JSON 响应）。本方案新增 `rawRoute` 辅助函数用于 `/desktop/v1/*` 原始字节流/HTML 响应（不挂载 `checked_json_response`），并同步更新 `scripts/generate-desktop-http.ts` 与 `desktopQueries.workspaceHtmlPreview = { required: ['preview_token'], optional: ['bridge_nonce', 'bridge_parent_origin'] }`。
     - `handle_workspace_file_meta` 与 `handle_workspace_file_read` 对 `WORKSPACE_AUTHORIZE` 实行 **fail-closed**（网络异常、非 2xx 或 schema 校验失败一律拒绝，不沿用旧 `handle_workspace_open` 的 `if let Ok` 放行）。
     - Rust 读盘前二次执行 `fs::canonicalize` 确认目标仍在 `workspace_root` 内且 `metadata.is_file()`；目录在 `file-meta` 返回 `is_directory: true`（前端展示“在文件管理器中显示”引导），在 `file-read` 与 `html-preview` 返回 `400` 拒绝；可执行后缀在 `ResolveWorkspace(mode: 'read')` 放行只读源码查看，但 `blocked_external_open: true` 使前端隐藏「用默认应用打开」而仅保留「在 Finder/资源管理器中显示」。
     - `HostSharedState.workspace_html_tickets` 设 5 分钟 TTL、最大 64 条驱逐，并在与 `trajectory_tickets` 完全对齐的 **全部 5 处清理点**（`host_server.rs` 登录/登出/切服/工作区切换 4 处 + `apps/desktop/src/lan.rs` `lan::commit` 1 处）同步清空。
   - 拒绝备选：经 Node 子进程 base64 返回文件（大文件内存翻倍）或仅在登录/登出清理 ticket（漏掉 LAN/工作区切换）。

4. **零重型依赖的轻量高性能渲染体系与非打断变更检测**
   - 理由：复用 `react-markdown`、`remark-gfm`、`katex`（`trust: false, throwOnError: false, strict: "ignore"`）与既有 `readBoundedTextPreview`/`parseDelimitedTable`，自研轻量词法高亮、JSON 折叠树、Diff 着色与页内查找，避免 Shiki/Monaco 带来的包体与内存峰值。
   - Desktop 本机文件变更检测仅在 `window focus` / `visibilitychange`（切回可见）且存在激活的 `desktop_workspace` 标签时触发，并加 `≥ 1500ms` 节流冷却，比对 `mtime_ms`/`byte_size` 有变化时在顶部展示非打断「文件已更新 · 刷新」条，不强行重置用户滚动位置。

5. **低干扰边看边聊闭环：非破坏性草稿追加、本地文件上传桥接与前后台失权回收**
   - 理由：现有 `MessagePane` 的 `draftSeed` 会覆盖既有草稿并抹掉 `draftMentions`/`draftTaskLinks`，不能直接复用。本方案由 `MessagePane` 向 `ArtifactWorkspaceProvider` 注册受控会话操作桥（`appendQuoteToDraft` 与 `attachLocalFiles`），前者经 `editComposerDraft` 增量追加引用文本并保留 `draftMentions`/`draftTaskLinks`/`replyTo`/`pending`/`uploads` 后聚焦输入框，后者直接复用 `handleAdd([file])` 进入现有待发附件上传队列；两者均受 `canWrite` 门禁约束，只读/解散会话自动隐藏写入按钮。

## 接口与数据流

### 1. Desktop 契约与宿主接口（`packages/product-contracts` + `apps/node` + `apps/desktop`）

1. **`LocalAdminCommand::ResolveWorkspace` 扩展**（`packages/product-contracts/src/desktop-local-wire.ts`、`apps/node/src/local-admin.ts`）：
   - Input：`{ agent_id: string, target_path: string, mode: 'open' | 'reveal' | 'read' }`
   - Output：`{ ok: true, resolved_path: string, is_directory: boolean, workspace_root?: string }`
   - `mode: 'read'` 允许只读解析脚本/可执行文件，保留 `ownerId` 与 `realpath` 工作区 containment 校验，并返回 `workspace_root`。

2. **Desktop 回环 HTTP 契约**（`packages/product-contracts/src/desktop-http.ts`、`scripts/generate-desktop-http.ts`、`apps/desktop/src/host_server.rs`）：
   - 新增 `rawRoute<M, P, B>(method, path, body)` 用于 `/desktop/v1/*` 原始字节流/HTML 端点（无 `response` Zod 字段，codegen 不挂 `checked_json_response`）。
   - `workspaceFileMeta`：`jsonRoute('POST', '/desktop/v1/workspace/file-meta', 'json', workspaceFileMetaSchema)`
     - Body：`{ agent_id: string, path: string }`
     - 鉴权：`verify_capability_guard` + `authenticate_caller` + `lan::check` + `context_epoch` + `WORKSPACE_AUTHORIZE`（**fail-closed**）+ `ResolveWorkspace(mode: 'read')` + Rust `canonicalize` containment。
     - Response：`{ ok: true, file_name, relative_path, resolved_path, is_directory, byte_size, mtime_ms, mime_type, blocked_external_open, html_preview_url?: string }`
     - 若 `!is_directory` 且为 `.html`/`.htm` 且 `byte_size <= 10 MiB`，在 `HostSharedState.workspace_html_tickets` 签发随机 token（TTL 300s，绑定 `canonical_path`、`workspace_root`、`storage_key`、`owner_id`、`context_epoch`）并返回 `html_preview_url: "/desktop/v1/workspace/html-preview?preview_token=..."`。
   - `workspaceFileRead`：`rawRoute('POST', '/desktop/v1/workspace/file-read', 'json')`
     - Body：`{ agent_id: string, path: string, max_bytes?: number }`
     - 鉴权：同上 **fail-closed**；若 `is_directory` 或 `!meta.is_file()` 返回 `400`；读取字节上限 `min(max_bytes ?? 512 KiB, 25 MiB)`，响应头带 `Content-Type`、`X-Crewden-Total-Bytes`、`X-Crewden-Mtime-Ms`、`X-Crewden-Truncated`、`X-Content-Type-Options: nosniff`、`Cache-Control: no-store`。
   - `workspaceHtmlPreview`：`rawRoute('GET', '/desktop/v1/workspace/html-preview', 'none')`
     - `desktopQueries.workspaceHtmlPreview = { required: ['preview_token'], optional: ['bridge_nonce', 'bridge_parent_origin'] }`，Rust handler 精确提取 `Query<WorkspaceHtmlPreviewQuery>`。
     - 校验：`verify_html_preview_origin_guard` + `workspace_html_tickets` 命中且未过期 + `context_epoch` 与 `storage_key` 匹配 + Rust 读盘前二次 `canonicalize` containment 与 `is_file()` + 大小 `<= 10 MiB`。
     - 响应：沿用 `apps/im-server/src/html-preview-bridge.ts` 同等安全响应头（`Content-Security-Policy: default-src 'none'; sandbox allow-scripts; script-src 'unsafe-inline' https:; style-src 'unsafe-inline' https:; img-src data: blob: https:; font-src data: https:; media-src data: blob: https:; connect-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none'; worker-src 'none'; frame-ancestors 'self'`、`X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer`、`Cache-Control: no-store`）；对非 UTF-16 BOM HTML 注入同协议外链坐标桥接脚本，UTF-16 跳过脚本注入保持字节完整。
   - **Ticket 清理对齐**：`workspace_html_tickets` 在与 `trajectory_tickets` 相同的全部 5 处位置（`host_server.rs` 4 处会话/切服/工作区变更点 + `lan.rs` `lan::commit` 1 处）同步 `.clear()`。

### 2. 前端数据模型、草稿桥接与权限清理

```ts
export type ArtifactSource =
  | {
      kind: "im_attachment";
      href: string;
      fileName: string;
      contentType?: string | null;
      conversationId: string;
      messageId?: string;
    }
  | {
      kind: "desktop_workspace";
      agentId: string;
      path: string;
      fileName?: string;
      conversationId?: string;
    }
  | {
      kind: "inline_snippet";
      id: string;
      title: string;
      language?: string;
      content: string;
      conversationId?: string;
    }
  | {
      kind: "local_file";
      id: string;
      file: File;
      fileName: string;
      contentType?: string | null;
    };
```

- **非破坏性引用回聊与本地文件附加桥接**：
  - `MessagePane` 在活动会话可写（`canWrite = conversation.can_write !== false && !conversation.dissolved_at`）时向 `ArtifactWorkspaceProvider` 注册两个绑定当前 `conversation.id` 的动作：
    - `appendQuote(text: string)`：调用 `editComposerDraft(composerStore, conversation.id, current => ...)` 在保留原有 `draft`、`draftMentions`、`draftTaskLinks`、`replyTo`、`pending`、`uploads` 的前提下于末尾（按需补换行）追加引用片段，并聚焦 `composerRef`。
    - `attachFiles(files: File[])`：直接调用 `MessagePane` 内部 `handleAdd(files)`，沿用既有待发附件校验、进度与上传队列。
  - 当会话不可写或已解散时注销这两个动作，`ArtifactPanel` 自动隐藏「引用到对话」与「添加到聊天」。
- **前后台会话失权与账号隔离回收**：
  - 标签状态以 `Record<string, ConversationArtifactState>` 按 `conversationId` 隔离存储，并绑定 `accountKey = ${selfUserId ?? ""}:${desktopStorageKey ?? ""}`。
  - `accountKey` 变化（退登、切号、切服）时立即关闭面板、清空全部会话标签并撤销全部活跃/缓存 `blob:` URL。
  - 监听全局 `im:conversation-invalidated`（`CustomEvent<string>`）：无论该 `conversationId` 当前处于前台还是后台，均立即删除该会话的标签记录、撤销其关联 `blob:` URL；若为当前活跃会话则同时关闭面板。

```mermaid
sequenceDiagram
  actor User as 用户
  participant Chat as MessagePane / Triggers
  participant Store as ArtifactWorkspaceProvider
  participant Panel as ArtifactPanel / Renderer
  participant Host as IM Server / Desktop Host

  User->>Chat: 点击附件 / 图片 / 代码块 / Desktop file:// 路径
  Chat->>Store: openArtifact(source)
  Store->>Store: 计算 canonical key 去重激活；宽屏隐藏 Tasks 互斥
  Store->>Panel: 渲染活跃 ArtifactTab
  alt IM 附件/图片/HTML
    Panel->>Host: authFetch(url) 或 htmlPreviewUrl -> HtmlPreviewFrame(URL)
  else Desktop 本机工作区文件
    Panel->>Host: POST /desktop/v1/workspace/file-meta (fail-closed)
    Host-->>Panel: metadata + mtime_ms (+ html_preview_url)
    Panel->>Host: POST /desktop/v1/workspace/file-read 或 HtmlPreviewFrame(URL)
  else Inline Snippet / Local File
    Panel->>Panel: 内存/File 读取；HTML 走 HtmlPreviewFrame(srcDoc+CSP+bridge)
  end
  User->>Panel: 选中片段并点击「引用到对话」
  Panel->>Chat: appendQuote(snippet) -> 保留原草稿/提及/任务并聚焦输入框
```

## 五端对齐矩阵

| 平台 | 处置方式 | 说明与验证投影 |
|---|---|---|
| Web | native-sync | `src/IM/frontend/src/` 新增右侧并行 Artifact 工作台（可调宽分栏、多标签、本会话文件清单、多格式安全渲染、本地选文件、非破坏性引用回聊）并接入 `ChatWorkspacePage` / `MessagePane` / `AttachmentChip` / `MessageImage` / `MessageVideo`；通过 Vitest 单测、前端构建及真实 Chromium 浏览器交互验收。 |
| Desktop (macOS) | native-sync | 共享 `src/IM/frontend/src/` WebView 工作台，并在 `apps/desktop/src/host_server.rs`、`lan.rs` 与生成契约中新增本机工作区只读元数据、字节流读取、本机沙箱 HTML 预览及全量 `context_epoch`/会话清理，与 Finder 定位/默认应用打开联动；通过 `cargo test` 及契约生成校验验证。 |
| Desktop (Windows) | native-sync | 复用同一套跨平台 Rust `apps/desktop/src/host_server.rs`（`std::fs` / `ResolveWorkspace` / `open_or_reveal_workspace_path`）与共享前端 WebView（Windows 展示「在资源管理器中显示」），无 macOS 专属路径硬编码；通过 Rust 单测与契约校验验证。 |
| iOS | platform-exempt | iOS 为窄屏原生 SwiftUI 移动客户端，不具备桌面分栏并行工作台及桌面本机文件系统工作区；本次需求明确聚焦 Web 与 Desktop（含 Desktop 本机与 IM 文件），iOS 保持既有原生消息与附件体验不变且不改变 iOS 消费的共享 IM 协议。 |
| Node (macOS / Windows / Linux) | native-sync | `apps/node/src/local-admin.ts` 扩展 `resolve-workspace` 支持只读 `mode: 'read'` 并返回 `workspace_root`（保留跨平台 `realpath` 工作区 containment 与 `'open'` 可执行拦截）；通过 Node Vitest 单测验证。 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 组 1：代码正确性、安全与契约一致性 | 前端/Desktop/Node 实现是否完整兑现 `spec.md` 全部验收场景、满足安全红线（URL + srcDoc HTML 沙箱、SVG `<img>` 隔离、Desktop fail-closed 授权与工作区 containment、5 处 ticket 清理、前后台切号/失权回收、非破坏性引用回聊）、通过 `check:client-contracts` / `inventory:contracts` 及 delta-spec 与实现一致 | `change-code-review`（实施后） | 独立审阅完整 git diff、Rust/Node/Frontend 单测与契约校验产物、核对 delta-spec 与 canonical specs 一致性 |
| 组 2：真实产品端到端旅程与前端视觉交互体验 | Web 聊天工作台在宽屏（`1280×840`、`1024×768`、`1440×900`）与窄屏（`820×800`、`390×844`）下的并行分栏零溢出、拖拽调宽、多标签、全宽展开、多格式渲染（Markdown+KaTeX/HTML/SVG/Image/CSV/JSON/Diff/Code/PDF/Audio/Video）、代码块打开、本会话文件清单、本地选文件、非破坏性引用回聊与异常兜底是否自明、协调、流畅可用 | `frontend-experience-review` + `product-journey-review`（实施后，共享同一隔离实栈现场） | 在 worktree 内启动隔离实时 IM 服务与前端应用，使用真实 Chromium 浏览器打开完整聊天会话实际操作并截图观察宽/窄屏、各格式渲染、拖拽调宽、展开还原与边看边聊发消息全过程，保存原始截图证据供独立复核 |

**关键旅程录屏**: 在真实隔离现场录制 Web 桌面宽屏（`1280×840`）下「点击附件打开右侧并行面板 → 多标签切换多格式产物（Markdown/CSV/JSON/HTML/SVG/图片）→ 拖拽调宽与全宽展开还原 → 代码块一键在右侧打开 → 引用片段回到左侧聊天发送」连续操作，保存至 `~/.cache/nano-evidence/journeys/feat-1010/` 并在交付前自看复核。

## 契约层增量 (delta-spec)

- **IM Specification 索引（`docs/specs/im/spec.md`）**：
  - `MODIFIED` `Canonical Areas` 表：`Web Chat UX` 的 Requirement 计数由 `61` 同步更新为 `62`，匹配 `scripts/docs_check.py` 校验。
- **IM Web Chat UX（`docs/specs/im/web-chat-ux.md`）**：
  - `ADDED` Requirement：`Web IM 聊天支持右侧并行 Artifact 工作台与多格式文件查看`（覆盖宽屏可调宽多标签并行分栏与 `1024px+` 零溢出、全宽展开/还原、窄屏及开话题空间不足时的右侧抽屉、与任务栏互斥协同、多入口触发含 IM 附件/图片/视频/代码块/本会话文件清单/主动打开本地文件、丰富格式安全渲染、非破坏性引用到对话与添加到聊天、前后台账号/会话隔离回收）。
  - `MODIFIED` Requirement：`Web IM 支持 HTML 附件端内安全沙箱预览、源码切换与外链安全打开`（保留全部 HTML 沙箱、外链热点与截断/失败兜底 Scenario；明确默认入口升级为右侧并行 Artifact 工作台、窄屏自动呈抽屉形态；明确 `.svg` 仍禁止进入 HTML 沙箱，但在 Artifact 工作台以安全静态 `<img src="blob:...">` + XML 源码查看，`.svgz`/`.xhtml`/`.mhtml` 仍保持仅下载；补充消息内 HTML 代码块与本地挑选 `.html` 文件同样经严格隔离沙箱与父页外链热点渲染）。
  - `MODIFIED` Requirement：`Web IM Agent 代码块支持独立复制`（保留原有复制 Scenario，新增代码块支持一键在右侧 Artifact 面板打开）。
  - `MODIFIED` Requirement：`Web 与桌面端支持聊天视频待发预览、内联流式播放与剧场弹窗观看`（保留既有待发预览、内联流式播放与无工作台上下文时的剧场弹窗能力，补充在聊天工作台内支持将视频打开至右侧并行 Artifact 面板边看边聊）。
- **IM Desktop Client（`docs/specs/im/desktop-client.md`）**：
  - `MODIFIED` Requirement：`Desktop 对本机节点所属 Agent 提供原生轨迹与工作区文件本地直读，并兼容远端节点与多端同步`（在保留 Finder/Explorer 定位与默认应用打开的场景基础上，新增 Desktop 在右侧 Artifact 工作台安全只读预览本机工作区文件、本机 HTML 沙箱预览、聚焦节流变更检测与一键刷新、目录引导定位，以及可执行后缀只读源码不执行的 Scenario）。
  - `MODIFIED` Requirement：`Desktop 主窗口内当前已连接 IM 站内链接在应用内打开并保留真实分享地址`（将原「附件 Markdown 预览弹窗」场景更新为：在窄屏抽屉形态或独立预览弹窗内点击站内链接导航前自动关闭抽屉/弹窗；在宽屏并列 Artifact 工作台内点击跨会话站内链接按会话隔离规则自然切换工作台上下文，点击同会话定位链接保留右侧并列面板）。

## 风险与回退

- **风险 1：Desktop 本机 HTML 预览或文件读取触发越权、目录误读或缓存残留**
  - 缓解：`WORKSPACE_AUTHORIZE` 实行 fail-closed；读盘前二次 `canonicalize` containment + `is_file()` 校验；目录在 `file-read`/`html-preview` 明确拒绝；`workspace_html_tickets` 设 5 分钟 TTL、上限 64 条驱逐，并在与 `trajectory_tickets` 对齐的全部 5 处位置清空；响应头一律 `Cache-Control: no-store`、`X-Content-Type-Options: nosniff`。
- **风险 2：既有测试依赖旧 `AttachmentPreviewModal` / `MessageImage` / `MessageVideo` 独立行为**
  - 缓解：未包裹在 `ArtifactWorkspaceProvider` 中的独立组件测试继续优雅回退到既有独立预览模态框/剧场弹窗；聊天工作台内统一路由到并行 Artifact 面板，并补齐完整工作台测试。
- **风险 3：多面板（Sidebar + Chat + Thread + Artifact）在边界宽度发生挤压**
  - 缓解：严格按左栏 `364px` 校准宽度预算（`1024px–1199px` 收窄 `.chat-sidebar` 至 `236px`；开话题态 `< 1480px` 自动切右侧覆盖抽屉；`< 1024px` 始终呈右侧抽屉），拖拽过程禁用宽过渡动画。
- **回退方案**：所有改动集中在独立分支 `unit/feat-1010-artifact-viewer`，可整体 revert；前端 `ArtifactWorkspaceProvider` 解耦挂载，移除即可回退至原有独立预览行为。

## 一次性部署迁移

无。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离 E2E 栈（IM Server + Frontend） | `cd /Users/czj/Repos/nano-multiagent/.worktrees/feat-1010-artifact-viewer && ./scripts/e2e-down.sh` | `cd /Users/czj/Repos/nano-multiagent/.worktrees/feat-1010-artifact-viewer && ./scripts/e2e-up.sh` | `cd /Users/czj/Repos/nano-multiagent/.worktrees/feat-1010-artifact-viewer && source .e2e-ports.env && curl -fsS "$IM_URL/health"` |

**Review 驱动方式**:
1. 契约、单测与文档校验：
   - `pnpm run check:client-contracts`
   - `pnpm run inventory:contracts`
   - `pnpm --filter @nano/product-contracts test`
   - `pnpm --filter @nano/node test`
   - `cd src/IM/frontend && npm test && npm run build`
   - `cd apps/desktop && cargo test`
   - `python3 scripts/docs_check.py`
   - `python3 scripts/check_platform_parity.py`
2. 真实产品与体验验证：启动隔离 E2E 服务栈（或隔离 IM + 前端），在真实 Chromium 浏览器（`1280×840`、`1024×768` 宽屏与 `820×800`、`390×844` 窄屏）登录测试账号，实际打开包含 Markdown（含公式/表格）、HTML、SVG、图片、CSV、JSON、Diff、代码、PDF、音频、视频、大文件/二进制附件与消息代码块的会话，验证并行分栏零溢出、拖拽调宽、多标签、全宽展开、本会话文件清单、主动打开本地文件、非破坏性引用回聊（保留既有草稿与提及）并发送消息，保留原始截图与 `~/.cache/nano-evidence/journeys/feat-1010/` 关键旅程录屏供独立复核。

**验收前置**: 无外部账号或收费凭据依赖；全部基于本地隔离 IM 测试服务与测试夹具文件即可完整验证。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | Web 与 Desktop 右侧并行 Artifact 展示工作台完整实现与验收 | 无 | A | `packages/product-contracts/`、`scripts/generate-desktop-http.ts`、`apps/node/`、`apps/desktop/`、`src/IM/frontend/`、`docs/specs/im/` | `[reviewer]` 宽屏（含 `1024px` 边界与 `1280×840`）零溢出并行分栏/拖拽调宽/多标签/全宽展开/窄屏与开话题抽屉、IM 附件/图片/视频/代码块/本会话文件清单/主动打开本地文件/多格式安全渲染（含 URL+srcDoc HTML 沙箱、SVG 静态图+XML 源码、Markdown+KaTeX）/非破坏性引用回聊/前后台账号与会话隔离回收全部通过真实浏览器实测与独立代码及体验审查；Desktop 本机工作区 fail-closed 授权、只读预览、本机 HTML 沙箱预览、5 处 ticket 清理、聚焦节流变更检测刷新与越界/目录/可执行拦截通过契约与宿主实测。<br>`[worker]` 先闭环「契约 + Node + Desktop Rust（含 `check:client-contracts` / `inventory:contracts` / `cargo test`）」再完成前端工作台与实栈验收；前端 Vitest、前端构建、Node 单测、Desktop `cargo test`、`docs_check`、`check_platform_parity` 全绿，真实浏览器截图与 `~/.cache/nano-evidence/journeys/feat-1010/` 录屏完成复核并完成 delta-spec 归并与 unit 归档。 |
