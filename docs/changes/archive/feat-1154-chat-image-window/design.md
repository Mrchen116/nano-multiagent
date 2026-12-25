# feat-1154: 聊天图片独立查看、连续切图与手势缩放 — 技术方案

> 对齐: [spec.md](spec.md) v1（用户已于 2026-12-25 确认浅色通透内容优先视觉稿 `desktop-dual-light-v3.png` / `web-lightbox-light-v3.png`）

## Changelog

## 现状分析

### 涉及范围

- **IM 服务端 SPA 路由入口** (`apps/im-server/src/server.ts`):
  - `apps/im-server/src/server.ts:844-846` 的 `setNotFoundHandler` 采用显式正则白名单决定哪些路径回退返回 `dist/index.html`；需将 `image-viewer` 加入该白名单（保持 `Cache-Control: private, no-store`），确保真实 `im-server` 托管生产前端时，电脑浏览器「独立打开」和刷新 `/image-viewer?...` 不返回 404。
- **桌面宿主与窗口生命周期** (`apps/desktop/src/`):
  - `apps/desktop/src/tray.rs`: 当前管理主窗口 `MAIN_WINDOW_LABEL`（`main`）及主 WebView `MAIN_WEBVIEW_LABEL`（`main-ui`）、`quit_after_history` 与 `clear_session_navigation`；需新增独立看图原生窗 `IMAGE_VIEWER_WINDOW_LABEL`（`image-viewer`）的创建、安全约束、就绪态感知复用与强制关闭。
  - `apps/desktop/src/lib.rs`: 处理 macOS `Cmd+W`（`"window-close"` 菜单项）与 `RunEvent::Reopen` / `ExitRequested`。当前 `Cmd+W` 仅识别侧边栏浏览器弹窗、侧边栏标签页与主窗口隐藏，需在最前优先识别聚焦的 `image-viewer` 窗口并仅关闭它。
  - `apps/desktop/src/notifications/ui.rs`: `DesktopUiBridge` trait 需扩展 `open_image_viewer_window` 与 `close_image_viewer_window` 钩子。
  - `apps/desktop/src/host_server.rs`、`apps/desktop/src/host_server/sessions.rs`、`apps/desktop/src/host_server/server_switch.rs`、`apps/desktop/src/lan.rs`、`apps/desktop/src/quit.rs`、`apps/desktop/src/updater/apply.rs` 及新增 `apps/desktop/src/host_server/image_viewer.rs`: 负责纯内存看图会话存储、本地会话鉴权、跨账号/切服/LAN 切址/撤权/热更新/退出的统一清理。
- **契约与代码生成** (`packages/product-contracts/src/desktop-http.ts`, `scripts/generate-desktop-http.ts`, `apps/desktop/src/generated_desktop_http.rs`):
  - 声明 `imageViewerOpen`、`imageViewerState`（含 `desktopQueries` query 白名单）、`imageViewerInvalidate` 操作与 `Bodies`，同步更新 `scripts/generate-desktop-http.ts` 生成常量与路由中间件。
- **前端路由与桌面桥接** (`src/IM/frontend/src/app/router.tsx`, `src/IM/frontend/src/desktop/desktop-api.ts`, `src/IM/frontend/src/desktop/use-desktop-unsaved-form.tsx`):
  - `router.tsx` 将既有路由包裹在 `DesktopRouteAttentionLayout` 下，会上报 `POST /desktop/v1/attention` 覆盖主窗 `current_route`。
  - 新增 `/image-viewer` 路由必须挂载在 `DesktopRouteAttentionLayout` 之外，仅受 `<RequireAuth>` 保护且不渲染主应用 `App` 导航壳。
- **前端聊天图片与消息流** (`src/IM/frontend/src/features/chat/`):
  - `components/message-image.tsx`: `PrivateMessageImage` 在存在 `artifactWorkspace` 时统一调用 `artifactWorkspace.openArtifact(...)`，无工作台时回退简易 Radix `Dialog`。
  - `components/message-pane.tsx`、`components/thread-column.tsx`、`components/message-contents.tsx`、`components/message-markdown.tsx`、`components/conversation-tool-card.tsx`、`attachments/attachment-chip.tsx`、`interactive/interactive-card.tsx`: 聊天与话题内站内图片渲染入口与作用域隔离点。
  - 新增 `src/IM/frontend/src/features/chat/image-viewer/` 模块承载来源流提取、模块级短时跨窗移交注册表、共享缩放/平移数学引擎、Light Native Studio 通用画布、桌面 Web 页内 Lightbox 及独立 `/image-viewer` 页面。
- **无模型 Context 影响**: 本次变更仅涉及前端图片查看 UI、SPA 路由白名单与 Desktop 独立原生窗口生命周期，不改变模型可见信息、系统提示词、工具契约或 Agent 执行循环。

### 既有约束

- **受保护附件安全边界** ([desktop-client.md](../../specs/im/desktop-client.md), [web-chat-ux.md](../../specs/im/web-chat-ux.md)):
  - 缩略图与原图均须经 `authFetch` 读取（URL 严禁携带令牌），仅限 `protectedResourceUrl` 校验通过的同源站内路径（`/im/v1/conversations/<cid>/(images|attachments)/<id>`）。
  - 退出登录、切换账号、切换服务（含 Solo / LAN 切址）或收到 `im:conversation-invalidated` 撤权事件时，必须立即释放 `blob:` URL、清除内存序列并阻止继续访问或左右切图。
  - Desktop 宿主不将图片字节或看图会话持久化到磁盘；回环接口受 `__crewden_desktop_cap` HttpOnly Cookie、`authenticate_local_session_caller`（保持全局锁序 `host_config` → `sessions`）与 `context_epoch` 校验。
- **右侧工作台、批注、工具卡片与草稿边界** (`spec.md`):
  - 点击聊天/话题图片在 Desktop 安装版与桌面 Web 布局下不得打开、展开或替换右侧 Artifact 工作台标签，不得重置正在查看的 Excel/文档工作表、选区或滚动位置。
  - 文件清单、本地文件、Excel/PDF/HTML/视频预览，以及 `feat-1152` 的图片批注与 `re: 文件名 · 锚点` 跳转入口继续走原有 `artifactWorkspace`，保持不变。
  - `ConversationToolCard` 中的跨会话工具图片与 `ChatComposer` 中带 `onRemove` 的待发草稿缩略图不接入当前消息流看图器，维持既有预览行为。
  - 移动窄屏（`< 768px`）、平板视口（`< 1024px` 或纯粗指针触控）和原生 iOS 不改。
- **Desktop 通知与窗口注意态约束**:
  - 打开或关闭独立看图窗不得篡改主窗口的 `current_route`、`window_visible`、`visible_and_focused` 或触发主窗口回跳/滚动重置。
  - macOS `Cmd+W` 聚焦独立看图窗时仅关闭看图窗，不误隐藏主窗口；关闭看图窗不退出应用；退出 Crewden（含 `Cmd+Q` / `RunEvent::Exit` / `system_exit`）一并关闭看图窗。

### 可复用能力

- **`protectedResourceUrl` / `authFetch` / `useImageBlob`** (`message-image.tsx`): **复用并抽取**受保护原图读取与 `blob:` 回收逻辑（细化区分 `503`/网络错误临时失败与 `401/403/404` 权限失效）。
- **`isRasterImageMime`** (`attachment-chip.tsx`): **复用**作为聊天图片附件判定标准，自动跳过 Excel/PDF/视频/SVG 等非栅格图片附件。
- **`getMessageContext` / `listMessages` / `chatRelayHttp.thread`** (`chat-api.ts`): **复用**作为 Web 独立 `/image-viewer` 标签在刷新或 opener 关闭后的鉴权回源重建通道，确保历史消息也能精确定位。
- **`auth-session.ts` 跨标签 `BroadcastChannel`** (`sessionChannelName`): **复用**跨窗口/跨标签登出与切号即时清理信号。
- **`WebviewWindowBuilder` + `/desktop/bootstrap`** (`tray.rs`, `host_control.rs`, `sidebar_browser/mod.rs`): **复用** Desktop 同源回环引导、`__crewden_desktop_cap` Cookie、`disable_drag_drop_handler`、`on_navigation`、`on_new_window(Deny)` 与 Windows 共享 `paths.webview_data_dir`。
- **`hasBlockingOverlayOpen()`** (`use-workspace-layout.tsx`): **复用**；Web Lightbox 使用 `role="dialog"`，自动受其保护，按 `Escape` 关闭 Lightbox 时不穿透误关底层话题栏。
- **`ImageArtifactView` / `bindImagePan`** (`artifacts/image-artifact-view.tsx`, `artifacts/image-pan.ts`): **不改造、仅保留给右侧工作台与批注使用**。原因：右侧工作台使用容器滚动条适配批注坐标层，独立看图器采用独立的归一化中心坐标引擎（`zoom-math.ts`），互不干扰。

### 相关历史

- `feat-1010` / `feat-1011`: 建立右侧并行 Artifact 工作台与多标签布局（`>= 1024px` 桌面四栏、`768–1023px` 平板抽屉、`< 768px` 移动全屏 Sheet）。
- `feat-1152`: 为右侧 Artifact 面板增加图片批注打点/框选、话题 `re: 文件名 · 锚点` 双向跳转与 `Ctrl/Cmd` 滚轮缩放。本 unit 不触碰右侧批注跳转路径。
- `feat-1156`: 基于 `current_route` 与 `window_visible` 实现已读消通知；因此 `/image-viewer` 必须严格隔离在 `DesktopRouteAttentionLayout` 之外。

## 架构总览

```mermaid
flowchart LR
  subgraph MainWin["主窗口 (Chat / Thread)"]
    MP["MessagePane 消息列表\nChatImageStreamProvider(chat)"]
    TC["ThreadColumn 话题列表\nChatImageStreamProvider(thread)"]
    ISOL["ToolCallsPanel & ChatComposer\n(显式置空流上下文, 保持原行为)"]
    MI["PrivateMessageImage"]
    AW["ArtifactWorkspace\n(Excel / Docs / 批注, 不变)"]
  end

  subgraph WebBranch["桌面 Web 浏览器 (>=1024px 精细指针)"]
    LB["ChatImageLightbox\n(清透暗幕无重模糊 + 满幅大图 + 悬浮玻璃 Dock)"]
    REG["模块级短时 Handoff 注册表\n+ BroadcastChannel"]
    WT["新窗口/标签 /image-viewer\n(SPA 白名单 + getMessageContext/thread 回源)"]
  end

  subgraph DesktopBranch["Crewden Desktop (macOS / Windows)"]
    DH["Rust Loopback Host\nImageViewerStore (内存态)\n/desktop/v1/image-viewer/*"]
    NW["Tauri 独立原生窗 (Light Native Studio)\nlabel: image-viewer, macOS Overlay 38px 顶栏\n/image-viewer?viewer=<id>"]
  end

  subgraph SharedEngine["共享看图内核 (features/chat/image-viewer/)"]
    SEQ["stream-images.ts\n来源流图片顺序提取"]
    MATH["zoom-math.ts + use-image-zoom-pan.ts\n指针锚定缩放 / 捏合 / 平移 / 拖动"]
    CANVAS["ChatImageViewerCanvas\n内容优先满幅画布 / 悬浮玻璃 Dock / 轻悬浮箭头"]
  end

  MP --> MI
  TC --> MI
  ISOL -. "原路径" .-> MI
  MI -- "桌面 Web 单击" --> LB
  LB -- "独立打开 (允许)" --> REG
  REG --> WT
  MI -- "Desktop 单击" --> DH
  DH --> NW
  LB --> SharedEngine
  WT --> SharedEngine
  NW --> SharedEngine
  MP -. "Excel / PDF / 批注跳转" .-> AW
  TC -. "Excel / PDF / 批注跳转" .-> AW
```

- **改造前**：Desktop 与 Web 桌面端点击聊天/话题图片均进入右侧 `ArtifactWorkspace`，挤占或覆盖右侧文档工作区，且无来源流连续切图与免辅助键指针锚定缩放。
- **改造后**：文档、文件清单、批注与工具/草稿图片保持既有路径；站内聊天/话题图片在 Desktop 直接打开浅色通透、内容优先的 Tauri 独立原生窗（`image-viewer`），在桌面 Web 先打开无重模糊暗幕的满幅页内 Lightbox 并可按需分出到同源 `/image-viewer`；两端共用同一来源流序列与指针锚定缩放/平移引擎。

## 五端对齐矩阵

| 平台 | 对齐策略 | 范围与理由 |
|---|---|---|
| Web | native-sync | 电脑浏览器桌面布局（`>= 1024px` 且具备精细指针）单击聊天/话题图片进入清透暗幕满幅页内 Lightbox，支持按需「独立打开」到同源 `/image-viewer`（含 `im-server` SPA 白名单放行与 `getMessageContext`/话题 API 鉴权回源）、拦截兜底、来源流连续切图与滚轮/捏合/平移/拖动缩放；移动与平板视口维持原有预览不变。 |
| Desktop (macOS) | native-sync | 单击聊天/话题图片经回环宿主直接打开独立 Tauri 原生窗口（`image-viewer`，Light Native Studio 浅色通透风格，macOS `TitleBarStyle::Overlay` 38px 一体化单顶栏配合 AppKit `NSEvent` `LeftMouseDown` 监听器调用 `NSWindow::performWindowDragWithEvent:` 支持原生拖动且不开放 Tauri IPC），可拖出主窗并行工作；支持 `Cmd+W` 仅关看图窗、WKWebView 原生 `gesture*` 与 `wheel` 缩放、主窗位置与草稿零扰动及登出/切号/切服/LAN 切址/撤权/热更新/退出自动关窗清理。 |
| Desktop (Windows) | native-sync | 与 macOS 共用 Tauri `WebviewWindowBuilder`（共享 `paths.webview_data_dir` 与回环 Cookie，使用原生标题栏且前端在 `platform === "win32"` 时隐藏 38px HTML 顶栏防双顶栏，并通过 `on_document_title_changed` 同步 `document.title` 至原生窗口标题 `文件名 · N / M`）、内存态宿主路由与 `/image-viewer` 内容优先浅色画布及 WebView2 `wheel` 缩放；关窗不退出应用，退出/登出/切号/切服/撤权自动关窗清理。 |
| iOS | platform-exempt | `spec.md` 明确排除原生 iOS（「手机、平板的原有预览和原生 iOS 不改」），iOS 为移动单窗触控应用并保持既有原生看图体验。 |
| Node (macOS / Windows / Linux) | platform-exempt | 纯客户端、SPA 入口白名单与 Desktop 宿主窗口交互变更，不涉及 Node 运行时、Gateway、工具执行或节点通信协议。 |

## 关键决策

### 1. Desktop 独立原生单例窗口（`image-viewer`）+ 内存态存储 + 全路径安全与清理闭环

- **结论**：
  - 在 `apps/desktop/src/host_server/image_viewer.rs` 维护纯内存 `ImageViewerStore`（零磁盘落盘；最多保留最近 4 条同 `(storage_key, user_id, context_epoch)` 槽位并在任何失效/清理时整体清空），复用 `authenticate_local_session_caller`（保持全局锁序 `host_config` → `sessions`）。
  - 通过 `WebviewWindowBuilder` 打开独立原生窗口 `image-viewer`（默认逻辑尺寸 `840×580`，最小 `480×360`，`resizable(true)`，`prevent_overflow()`）：
    - **macOS 原生一体化顶栏与拖动**：启用 `TitleBarStyle::Overlay` + `hidden_title(true)` 与前端 38px 一体化顶栏融合，避免双顶栏；因 `tauri.conf.json` 保持 `"withGlobalTauri": false` 且不开放 Tauri IPC capabilities，复用 `sidebar_browser/macos.rs` 同款 AppKit `NSEvent::addLocalMonitorForEventsMatchingMask_handler(NSEventMask::LeftMouseDown, ...)`（仅作用于 `image-viewer` `NSWindow`），当左键按下落在顶部 `38pt` 且位于左侧红黄绿灯保留区（`76pt`）右侧时，单击调用 `NSWindow::performWindowDragWithEvent:` 触发原生窗口拖动（双击调用 `performZoom`），既保留零 IPC 暴露边界又确保丝滑拖动出主窗。
    - **Windows 原生标题栏去重与动态同步**：Windows 使用标准原生标题栏（共享 `paths.webview_data_dir`），前端 `/image-viewer` 在检测到 `getDesktopBootContext()?.platform === "win32"` 时隐藏 38px HTML 顶栏（仅保留满幅画布、边缘箭头与底部悬浮 Dock，彻底避免双顶栏）；两端 `WebviewWindowBuilder` 统一注册 `.on_document_title_changed(|window, title| { let _ = window.set_title(&title); })`，前端切图时实时更新 `document.title = "<文件名> · <N> / <M>"`，确保 Windows 原生标题栏与 macOS 窗口列表实时同步当前图片名与序号。
  - **沙箱边界**：与主窗口对齐，强制启用 `.disable_drag_drop_handler()`、`.on_navigation`（仅放行同端口 loopback / `about:` / `blob:`，外链不逃逸也不加载）及 `.on_new_window(|_, _| NewWindowResponse::Deny)`。
  - **无竞态复用**：看图页挂载后设置 `window.__CREWDEN_IMAGE_VIEWER_READY__ = true` 并监听 `crewden:image-viewer-updated`。当 `image-viewer` 窗口已存在时，宿主 `eval` 仅在就绪标志为真时派发自定义事件原地切换；若窗口尚在 `/desktop/bootstrap` 引导或 React 尚未挂载，则直接 `window.location.assign('/image-viewer?viewer=' + encodeURIComponent(id))`，且由于同上下文保留短时多槽位，旧在途请求不会误报 404「访问已失效」。
  - **全量清理闭环**：在 `HostSharedState` 暴露统一方法 `close_and_clear_image_viewer()`（清空 `ImageViewerStore` + 调用 `ui_bridge.close_image_viewer_window()`），覆盖全部生命周期转换点：`apply_server_switch`、Solo 热/冷切换、`lan.rs` 切址提交、`clear_auth_session_for_origin`、`persist_auth_session_from_im`（换号）、`set_notification_session`、`quit::finish`（覆盖 `quit_after_history` / `RunEvent::Exit` / `system_exit`）、热更新 `reload_webview`、`POST /desktop/v1/image-viewer/invalidate` 以及 `image-viewer` 窗口 `WindowEvent::Destroyed`（窗口关闭时释放内存槽位，不触碰主窗口）。
  - **macOS `Cmd+W` 聚焦分流**：在 `apps/desktop/src/lib.rs` `"window-close"` 菜单处理器最前检查 `image-viewer` 窗口 `is_focused().unwrap_or(false)`，为真时仅关闭 `image-viewer`，不隐藏主窗口。
- **拒绝备选**：使用 `window.open`（会被主窗口 `on_new_window` 劫持且缺乏安全与清理闭环）；仅依赖 `set_notification_session` 清理（`same_principal` 不比较 `im_origin`/`context_epoch`，会漏掉 `lan::relocate`）。

### 2. `/image-viewer` 独立路由隔离注意态，且 `im-server` SPA 白名单显式放行

- **结论**：
  - 在 `src/IM/frontend/src/app/router.tsx` 将 `/image-viewer` 挂载在 `DesktopRouteAttentionLayout` 之外、仅包裹 `<RequireAuth>`，渲染 `StandaloneImageViewerPage`，确保看图窗绝不上报 `/desktop/v1/attention`、不污染主窗 `current_route`（保护 `feat-1156` 前景通知抑制与热更新路由恢复）。
  - 在 `apps/im-server/src/server.ts:844-846` 的 SPA fallback 路径正则白名单新增 `image-viewer`（沿用 `Cache-Control: private, no-store`），确保生产与隔离 `im-server` 托管的前端构建正常服务 `/image-viewer?...`。

### 3. 来源消息流图片序列严格按消息列表作用域隔离，补齐 `messageId` 透传并排除工具卡片/草稿

- **结论**：
  - 新增 `ChatImageStreamContext` 与纯函数 `extractStreamImages(messages, conversationId)`：按消息阅读顺序提取 `message.attachments` 中通过 `isRasterImageMime` + `protectedResourceUrl` 的站内栅格图片，再补充同条消息 Markdown 正文中出现但不在 `attachments` 内的站内受保护图片（跳过 Excel/PDF/视频/SVG，避免与交互卡片重复计数）。
  - `MessagePane` 仅在主时间线消息列表区域包裹 `ChatImageStreamProvider(sourceKind="chat")`（不包裹 `ChatComposer`）；`ThreadColumn` 仅在话题消息列表区域包裹 `ChatImageStreamProvider(sourceKind="thread", messages=[rootMessage, ...replies])`。
  - `MessageContents` 向 `MarkdownContent`、`InteractiveCard` 向 `CardMessageImage` 透传 `message.id` 至 `MessageImage`，点击时按 `(messageId, normalizedUrl)` 精确命中 `initialIndex`。
  - 在 `ToolCallsPanel` / `ConversationToolCard` 与携带 `onRemove` 的待发 `AttachmentChip` 边界显式置空流上下文（`ChatImageStreamContext.Provider value={null}` / `disableStreamViewer`），确保跨会话工具图片与未发送草稿图片维持原有行为，绝不串入当前聊天看图序列。

### 4. 桌面 Web 页内 Lightbox（清透暗幕无重模糊 + 满幅主角图）与按需「独立打开」双保障

- **结论**：
  - 桌面 Web（`!isDesktopClient() && viewportWidth >= 1024 && hasFinePointer`）单击消息流图片打开页内 `ChatImageLightbox`（`role="dialog"`、`aria-modal="true"`，受既有 `hasBlockingOverlayOpen()` 保护，支持点击空白暗幕或按 `Escape` 关闭且不穿透误关话题栏，关闭后焦点无滚动回到原缩略图）。
  - **视觉形态（经用户确认的 v3 方案）**：使用清透半透明暗幕（`rgba(15, 23, 42, 0.50)`，**不使用高强度 backdrop blur**，保持背后聊天与 Excel 清晰可辨）；不套厚重灰白外框，图片直接占据视口主体区域；顶部居中轻量白胶囊展示文件名 + `N / M`，右上角圆形关闭钮，左右外侧轻悬浮翻页圆钮，底部单枚紧凑悬浮玻璃 Dock（`缩小 / 百分比 / 放大 | 适应窗口 | 独立打开`）。
  - **模块级短时移交 + 鉴权历史回源**：
    1. 点击「独立打开」时，生成 `viewerId` 存入模块级注册表 `image-viewer-handoff.ts`（绑定 `userId`、`conversationId`，TTL 5 分钟，并在登出/切号/`im:conversation-invalidated` 时立即清理），同步调用 `window.open("/image-viewer?viewer=<id>&cid=<cid>&source=<chat|thread>[&root=<rootId>]&mid=<mid>&img=<encodedPath>", ...)`。
    2. 若 `window.open` 返回 `null`（被浏览器拦截）：保留 `ChatImageLightbox` 在当前图片与缩放状态，在顶部悬浮胶囊下方呈现轻量内联提醒条（「未能打开新窗口，仍可在这里看图。」+「重试」按钮），不丢草稿、不占右栏。
    3. 若 `window.open` 成功：立即关闭页内 Lightbox 解除原页遮挡；模块级注册表仍存活，继续经同源 `BroadcastChannel("crewden:chat-image-viewer:v1")` 响应新窗口握手并移交完整 `items`、当前 `index` 与 `{ scale, cx, cy }` 视图状态。
    4. 若 opener 已关闭或用户刷新新标签：`/image-viewer` 凭当前登录态回源重建——`source=chat` 优先调用 `getMessageContext(cid, mid, "around", signal)`（覆盖向上翻看的历史消息，失败或缺失 `mid` 时回退 `listMessages(cid)`）；`source=thread` 调用 `chatRelayHttp.thread` 读取根消息与回复；永不退化为未鉴权裸链接。

### 5. 指针锚定归一化坐标变换（小图不强拉糊）与滚轮/捏合/双指平移输入引擎

- **结论**：在 `zoom-math.ts` 与 `use-image-zoom-pan.ts` 实现归一化视口中心模型 `(scale, cx, cy)`：
  - **基准尺寸与小图保护**：设可用画布尺寸 `(availW, availH)`、图片原始像素尺寸 `(naturalW, naturalH)`，默认适应基准 `fitScale = Math.min(availW / naturalW, availH / naturalH, 1)`，即 `fitW = naturalW * fitScale`、`fitH = naturalH * fitScale`。常规高分辨率截图紧贴内容优先边距铺满可用区域（Desktop 仅保留 `10px` 顶距、`12px` 侧距、`54px` 底部 Dock 净空；Web 满幅留出顶部/底部/左右悬浮控件安全区），而本身极小的图片在默认 `100%`（`scale = 1`）下保持清晰原尺寸不被强制拉糊；窗口 resize 自动重算 `fitW`/`fitH` 并重新裁剪 `(cx, cy)`。
  - **指针锚定公式**：倍率（相对适应基准 `scale ∈ [0.5, 6]`）从 `s0` 变为 `s1` 时，指针相对画布坐标 `(px, py)` 锚定：
    - `cx' = cx + (px - W / 2) * (1 / s0 - 1 / s1) / fitW`
    - `cy' = cy + (py - H / 2) * (1 / s0 - 1 / s1) / fitH`
    - 边界裁剪：`halfX = Math.min(0.5, W / (2 * fitW * s1))`，`cx' = clamp(cx', halfX, 1 - halfX)`（`cy'` 同理），确保指针细节偏移 `< 1 CSS px` 且平移不越出图片边缘。
  - **输入分流**（均以 `{ passive: false }` 绑定并 `preventDefault()` 阻断整页缩放、聊天/Excel 滚动与浏览器前进后退）：
    1. **WebKit 原生捏合**（macOS WKWebView / Safari）：监听 `gesturestart` / `gesturechange` / `gestureend` 连续缩放，手势期间屏蔽并发 `wheel` 防止双倍缩放。
    2. **标准捏合 / 辅助键缩放**（Chromium / WebView2 / Firefox）：`wheel` 且 `ctrlKey || metaKey` → 连续指数缩放 `scale * exp(-sign(deltaY) * clamp(|deltaY| * 0.012, 0.002, 0.32))`。
    3. **未按辅助键 `wheel` 分流**：
       - 有水平分量（`|deltaX| > 0`）或处于 220ms 连续触控板平移序列 → 双指平移（仅在放大溢出时平移，倍率不变，抵边不误缩放、不翻图）。
       - 离散滚轮判定：`deltaMode !== 0`，或 `deltaX === 0` 且（`wheelDeltaY` 为非零 120 倍数，或 `|deltaY| >= 40`）→ 围绕指针缩放。
       - 备注边界：macOS 上少数平滑滚轮鼠标在轻拨且 `scale <= 1` 时可能发出 `deltaMode === 0 && |deltaY| < 40` 的纯竖向事件；此边界在风险段与真实外设手测边界中显式记录，不在自动化验收中冒充实体鼠标已覆盖。
    4. **鼠标左键拖动**：放大溢出时支持 `pointerdown` + `setPointerCapture` 拖动平移，阻止原生图片拖拽。
    5. **键盘切图与工具栏**：左右箭头与键盘 `ArrowLeft` / `ArrowRight` 仅在看图器激活时生效（不用于平移，不干扰主窗草稿）；工具栏固定尺寸不随图片缩放；切图自动重置为适应窗口。

### 6. 临时失败、离线 `503` 与权限失效严格区分

- **结论**：
  - **临时加载失败**（网络错误、5xx、或 `offline_cached` 期间 `authFetch` 合成 `503`、图片解码错误）：仅在当前图片槽位隐藏上一张图片并展示清晰「原图暂时无法加载」+「重新加载」按钮，保留左右切图与关闭。
  - **权限失效**（`authFetch` 返回 `401 / 403 / 404`、收到 `im:conversation-invalidated`、`BroadcastChannel` 撤权或 Desktop `imageViewerState` 返回 `404`）：立即 `URL.revokeObjectURL` 清空当前与缓存图、清空图片序列禁用左右切图并展示「无法继续查看此图片」提示（Desktop 同步关闭原生看图窗）。
  - **退出登录 / 切换账号**：监听 `useAuthStore`（`!accessToken` 或 `user.id` 变更）与 `auth-session.ts` 跨标签通道——立即释放全部 `blob:` URL 与模块级移交快照，Web `/image-viewer` 由 `<RequireAuth>` 收敛至 `/login`，Desktop 宿主直接关闭 `image-viewer` 原生窗。

## 接口与数据流

### 新增 Desktop 回环 HTTP 契约 (`packages/product-contracts/src/desktop-http.ts` & `scripts/generate-desktop-http.ts`)

| 操作名 | 方法与路径 | `desktopQueries` / `Bodies` | 响应 | 鉴权与校验 |
|---|---|---|---|---|
| `imageViewerOpen` | `POST /desktop/v1/image-viewer/open` | Body: `{ context_epoch: number; conversation_id: string; source_kind: 'chat' \| 'thread'; thread_root_message_id?: string; items: ChatImageViewerItem[]; initial_index: number }` | `{ ok: true, viewer_id: string }` | `verify_capability_guard` + `authenticate_local_session_caller` + `context_epoch` 校验；`items` 非空且 `<= 500`；`initial_index < items.length`；逐项校验 `url` 严格匹配 `^/im/v1/conversations/<cid>/(images\|attachments)/[a-zA-Z0-9_-]+$` 且 `<cid> === conversation_id` |
| `imageViewerState` | `GET /desktop/v1/image-viewer/state` | `desktopQueries.imageViewerState = { required: ['viewer'], optional: [] }` | `{ ok: true, viewer_id, context_epoch, conversation_id, source_kind, thread_root_message_id: string \| null, items: ChatImageViewerItem[], initial_index: number }` | `verify_capability_guard` + `authenticate_local_session_caller` + 匹配 `(storage_key, user_id, context_epoch)`；否则 `404` |
| `imageViewerInvalidate` | `POST /desktop/v1/image-viewer/invalidate` | Body: `{ context_epoch: number; conversation_id: string }` | `{ ok: true }` | `verify_capability_guard` + `authenticate_local_session_caller` + `context_epoch` 校验；清除匹配 `conversation_id` 的内存槽位并在命中活跃窗时关闭 `image-viewer` |

`scripts/generate-desktop-http.ts` 同步导出 `IMAGE_VIEWER_OPEN`、`IMAGE_VIEWER_STATE`、`IMAGE_VIEWER_INVALIDATE` 及 `ImageViewerStateQuery`，确保生成的 query 校验中间件放行 `?viewer=<id>`。

### 核心数据流时序图

```mermaid
sequenceDiagram
  autonumber
  participant U as 用户
  participant Chat as 主窗口 (MessagePane / ThreadColumn)
  participant Host as Desktop Loopback Host
  participant Win as 原生看图窗 (/image-viewer)
  participant IM as IM Server (SPA + 受保护附件)

  U->>Chat: 单击聊天/话题缩略图
  alt Crewden Desktop
    Chat->>Host: POST /desktop/v1/image-viewer/open (items + initial_index)
    Host->>Host: cap cookie + local session + <cid> 校验 -> 写入内存 ImageViewerStore
    Host->>Win: 创建或无竞态复用原生窗 image-viewer (macOS Overlay 38px)
    Win->>Host: GET /desktop/v1/image-viewer/state?viewer=<id>
    Host-->>Win: 返回序列与初始索引
    Win->>IM: authFetch(current.url) [经回环代理]
    IM-->>Win: 原图字节 -> ephemeral blob: URL
  else 桌面 Web 浏览器 (>=1024px 精细指针)
    Chat->>Chat: 打开满幅页内 ChatImageLightbox (清透暗幕无重模糊)
    Chat->>IM: authFetch(current.url)
    U->>Chat: 翻页后点击「独立打开」
    Chat->>Chat: 写入模块级短时 Handoff 注册表
    Chat->>Win: window.open(/image-viewer?viewer=...&cid=...&source=...&mid=...&img=...)
    alt 浏览器允许弹窗
      Win->>IM: GET /image-viewer?... (SPA 白名单放行 -> index.html)
      Win-->>Chat: BroadcastChannel 握手获取快照 (失败/刷新时走 getMessageContext/thread 回源)
      Chat->>Chat: 立即关闭页内 Lightbox 解除原页遮挡
    else 浏览器拦截 (window.open === null)
      Chat->>Chat: 保持页内 Lightbox 当前图，展示内联提醒条 + 重试
    end
  end
  opt 退出 / 切号 / 切服 / LAN 切址 / 撤权 / 热更新
    Chat->>Host: POST /desktop/v1/image-viewer/invalidate (或宿主转换点触发)
    Host->>Host: close_and_clear_image_viewer() 清空内存并关窗
    Win->>Win: (Web) 清空 blob 与序列并禁用切图
  end
```

## 前端原型

- **要通过原型判断的设计决定**:
  1. 商业级视觉基调（经用户明确选定方案 A 并确认 v3 效果图）：**Light Native Studio 浅色通透画廊风**，与 Crewden 浅色主窗视觉统一，取代早期深黑板砖与零散方块底栏。
  2. **内容优先、极简边距**：Desktop 独立窗仅保留 `38px` 一体化顶栏（macOS `TitleBarStyle::Overlay` 融合红黄绿灯，无双顶栏）、`10px` 顶距、`12px` 侧距、`54px` 底部 Dock 净空，图片默认铺满窗口主体；桌面 Web 页内 Lightbox 采用清透暗幕（`rgba(15, 23, 42, 0.50)`，无重毛玻璃）且不套多余大灰框，图片直接做主角。
  3. **一体化悬浮毛玻璃底栏（Floating Glass Dock）与轻悬浮边缘切图圆钮**：统一紧凑胶囊承载 `缩小 / 百分比 / 放大 | 适应窗口`（Web 页内版衔接 `| 独立打开`），配合精细线性矢量图标与 `1px` 竖线分隔。
- **原型入口**: [prototype.html](prototype.html)（v3 内容优先浅色通透稿），渲染效果图见：
  - `~/.cache/nano-evidence/journeys/feat-1154-chat-image-window/prototype-v2/desktop-dual-light-v3.png`（Desktop 双窗并行）
  - `~/.cache/nano-evidence/journeys/feat-1154-chat-image-window/prototype-v2/web-lightbox-light-v3.png`（Web 清透暗幕满幅 Lightbox）
  - 早期交互逻辑参考基线保留于 `~/.cache/nano-evidence/journeys/feat-1154/output/playwright/`。
- **用户目标与体验方案**: Desktop 单点即开独立浅色通透小窗并行对照右侧 Excel；桌面 Web 单点清透暗幕页内满幅看大图，按需一键「独立打开」分出窗口/标签；两端共享来源流切图与指针锚定缩放/平移。
- **用户需要判断的问题**: 用户已于 2026-12-25 明确否定旧版深黑原型、选定浅色通透画廊风并提出去重毛玻璃与去废白意见，审核 v3 双端效果图后回复「继续」确认定稿。
- **呈现方式与覆盖范围**: 1680×960 Desktop 双窗（Crewden 主窗含 Excel + 独立看图窗）与 1440×900 桌面 Web 页内 Lightbox 2× 高清实渲画面。
- **交互边界**: 原型聚焦商业级视觉比例、边距、清透暗幕与一体化 Dock；真实产品接入完整交互状态机（连续切图、滚轮/捏合/双指平移/拖动、弹窗被拦内联条、单张原图加载失败原位重试及权限失效清理）。

### 现有 UX grounding

| 当前产品入口 | 画面与操作基线 | 沿用或改善的体验及原因 | 本次设计 |
|---|---|---|---|
| 主聊天消息流 (`MessagePane` + `AttachmentChip` / `MarkdownContent` / `InteractiveCard`) | `message-image.tsx` 当前单击打开右侧 `ArtifactWorkspace`，挤占 Excel 等工作文档 | 沿用缩略图与点击即放大直觉；改善：不占右栏、满幅直视图片、支持来源流连续切图与滚轮/捏合缩放 | Desktop 开独立 Light Native Studio 原生窗；桌面 Web 开清透暗幕满幅 Lightbox + 独立打开 |
| 话题栏 (`ThreadColumn`) | 当前与主聊天共用右栏打开，无话题内切图 | 沿用话题独立上下文心智；改善：话题内只按根消息+回复顺序切图 | 话题消息区包裹独立 `ChatImageStreamProvider(thread)`，首尾禁用不循环 |
| 右侧并行工作台 (`ArtifactPanel`) | Excel/PDF/Markdown/HTML/代码/文件清单与 `feat-1152` 批注定位 | 完整保留文档与批注工作流 | 聊天点图不触碰 `artifactWorkspace`，批注与文件清单入口不变 |
| 工具调用卡片 / 输入框草稿 / 移动与平板 | 既有 `ConversationToolCard`、待发缩略图及 `< 1024px` 预览 | 保持异会话工具图、草稿与小屏触控体验稳定 | 显式隔离流上下文与视口阈值，原路径零改动 |

### 原型对齐契约

| 原型区域 / 状态 | 对齐级别 | 产品入口 | 必验 viewport / 状态 | 下游验收投影 |
|---|---|---|---|---|
| Desktop 独立窗 Light Native Studio 视觉（`#F2F3F6` 浅灰底、macOS 38px 一体化单顶栏含文件名与计数胶囊、内容优先紧凑边距满幅图片、轻悬浮边缘 `<`/`>`、底部单枚 36px 悬浮毛玻璃 Dock） | must-match | Desktop 原生窗 `image-viewer` & Web `/image-viewer` | Desktop `840×580`、`560×440`；Web `/image-viewer` `840×580` | M1 `[reviewer]` R1 / R4、`[worker]` W3 / W4 |
| 桌面 Web 页内 Lightbox（`rgba(15,23,42,0.50)` 清透暗幕无重模糊、无多余外框满幅大图、顶部悬浮文件名胶囊 + 右上关闭钮、底部单枚 40px 悬浮 Dock 含「独立打开」、弹窗被拦内联提示条 + 重试） | must-match | Web `ChatImageLightbox` | Web `1440×900`、`1100×750`（正常打开、独立打开成功、拦截态） | M1 `[reviewer]` R2、`[worker]` W3 |
| 来源流连续切图与首尾禁用态（主聊天跳过 Excel 不含话题回复；话题只含根消息与回复；同条多图与重图精准定位；首尾禁用不循环） | must-match | `MessagePane` / `ThreadColumn` → 看图器 | 主聊天多图+Excel + 话题含图；单图边界态 | M1 `[reviewer]` R3、`[worker]` W1 / W3 |
| 指针锚定滚轮/捏合缩放 + 小图 100% 保护 + 双指平移/鼠标拖动 + 工具栏不缩放 + 适应窗口复位 | must-match | `ChatImageViewerCanvas`（Desktop & Web） | 偏心目标点缩放偏移 `< 1 CSS px`、小图不糊、缩放后拖动/平移、切图复位 | M1 `[reviewer]` R4、`[worker]` W1 / W3 / W4 |
| 原图加载失败原位恢复态（区分临时失败/503 与 401/403/404 撤权；不残留上一张；保留切图与关闭） | must-match | `ChatImageViewerCanvas` 错误/撤权态 | 模拟单张 500/503 重试恢复 + 403/撤权/登出清理 | M1 `[reviewer]` R5、`[worker]` W3 |
| 演示门店虚拟图表与静态模拟主窗 | out-of-scope | N/A | N/A | N/A |

### 原型走查

- **实际渲染与走查范围**: 使用 Playwright Chromium 2× DPR 实渲 v3 原型 `1680×960`（Desktop 双窗）与 `1440×900`（Web Lightbox），并经人工逐像素检视确认。
- **当前产品对照及代表性截图**: `~/.cache/nano-evidence/journeys/feat-1154-chat-image-window/prototype-v2/desktop-dual-light-v3.png`、`web-lightbox-light-v3.png`。
- **体验判断与修正**: 相对初版深黑原型及 v2 重毛玻璃宽边距稿，v3 彻底去除浏览器暗幕重模糊与多余外框，大幅收紧 Desktop 独立窗边距使图片成为绝对主角，视觉语言与 Crewden 主窗一致且达到商业 IM 水准，获用户明确确认。
- **未验证项**: 原型为静态视觉定稿，真实 `im-server` 托管、真实原生窗口交互、真实认证撤权及实体鼠标/触控板手势均纳入下方审查安排与 M1 验收。

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 编组 1（Gate 4 全链路独立验收） | 1. `im-server` SPA 白名单、Desktop 契约生成、Rust 窗口/沙箱/全路径清理、前端流隔离/缩放数学/撤权逻辑是否正确且无回归（含 `corrected-delta` 校对）？<br>2. 真实产品画面是否兑现 v3 Light Native Studio 视觉契约（清透无重模糊暗幕、内容优先满幅、一体化悬浮 Dock、无双顶栏）？<br>3. 真实隔离 `im-server` 托管前端的 Web 端到端旅程与真实 macOS candidate `.app` 独立原生窗旅程是否全部闭环？ | `change-code-review` + `frontend-experience-review` + `product-journey-review`（M1 完成后统一执行，共享同一受审工作区、构建产物与运行现场，不重复拆组起栈） | 1. 静态与单测：`pnpm run check:client-contracts`、`pnpm --dir src/IM/frontend exec tsc -b`、`im-server` SPA 路由单测、Vitest 单元/组件测试、`cargo test --manifest-path apps/desktop/Cargo.toml`、`cargo build --bin crewden-desktop`、`docs_check.py`、`check_source_size.py`、`check_platform_parity.py`、`check_desktop_acceptance.py`。<br>2. 真实 `im-server` 托管生产前端构建（非 Vite dev server 替代）+ Playwright Chromium（`1440×900` & `1100×750`）与 WebKit：验证主聊天/话题流切图、Excel 零扰动、Web Lightbox 满幅与清透暗幕、`/image-viewer` 独立打开（含真实 HTTP 200 与刷新历史回源）、拦截兜底、偏心滚轮/捏合/双指平移/拖动、临时失败重试、登出与会话撤权清理，保存截图与关键旅程录屏至 `~/.cache/nano-evidence/journeys/feat-1154-chat-image-window/`。<br>3. 编译真实 macOS candidate `.app`（`--isolated-root` 连接隔离 `im-server`），实测点击聊天图片弹出独立原生 `image-viewer` 窗（单层 Overlay 顶栏、独立聚焦/关闭、`Cmd+W` 不藏主窗、登出/撤权自动关窗），按 `check_desktop_acceptance.py` 填写覆盖 `快捷键`、`外链与协议`、`拖放` 的桌面原生验收表（macOS WKWebView 自动化窗体实测；实体外设鼠标/触控板手势与 Windows WebView2 在无交互宿主机/外设驱动时如实标注缺口与原因，不以合成事件冒充实体硬件实测）。 |

**关键旅程录屏**: 需要录屏。录制桌面 Web（Chromium `1440×900`，直连真实 `im-server` 托管构建）完整核心旅程视频（右侧打开 Excel → 主聊天点图打开清透暗幕满幅 Lightbox 不改占右栏 → 偏心滚轮/捏合缩放与拖动/平移 → 左右切图跳过 Excel → 适应窗口 → 独立打开新窗/被拦兜底 → 关闭不回跳）以及 macOS candidate `.app` 原生独立看图窗证据；无需前后对照（本次为新增独立看图器）。

## 契约层增量 (delta-spec)

- `im/web-chat-ux`: 更新 [docs/specs/im/web-chat-ux.md](../../specs/im/web-chat-ux.md)，详细 delta（含完整 `MODIFIED Requirements` 正文与保留既有 Scenarios）见 [specs/im/web-chat-ux.md](specs/im/web-chat-ux.md)。
- `im/desktop-client`: 更新 [docs/specs/im/desktop-client.md](../../specs/im/desktop-client.md)，详细 delta 见 [specs/im/desktop-client.md](specs/im/desktop-client.md)。

## 风险与回退

- **风险 1（实体鼠标平滑滚轮与触控板信号重叠）**: 部分 macOS 外接平滑滚轮鼠标在轻拨时可能发出 `deltaMode === 0 && |deltaY| < 40` 的竖向 `wheel` 事件。缓解：清晰分离 `ctrlKey/metaKey`、`gesture*`、水平分量 `deltaX`、`deltaMode`、`wheelDeltaY` 120 倍数与 220ms 连续平移状态机，并在验收表中诚实标明实体外设真机手测边界，不以合成事件冒充实体硬件结论。
- **风险 2（独立看图窗冷启动竞态或污染主窗注意态）**: 缓解：`/image-viewer` 独立挂载于 `DesktopRouteAttentionLayout` 之外；`image-viewer` 窗使用就绪标志回退导航 + 同上下文有界多槽位；macOS `Cmd+W` 显式优先判定 `image-viewer` 聚焦态。
- **风险 3（跨窗撤权/切服/热更新残留）**: 缓解：宿主统一 `close_and_clear_image_viewer()` 覆盖全部会话/切服/LAN/热更新/退出路径；Web 端结合模块级注册表清理、`BroadcastChannel`、`<RequireAuth>` 与 `401/403/404` 立即回收 `blob:`。
- **回退方案**: 恢复 `PrivateMessageImage` 直接调用 `artifactWorkspace.openArtifact` 并回滚本 PR，不影响数据库、持久化配置或既有文档/批注功能。

## 一次性部署迁移

无。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离 `im-server`（托管真实前端 `dist/`） | `kill $(cat /tmp/nano-1154-e2e/im.pid)` 并清理 `/tmp/nano-1154-e2e` | `mkdir -p /tmp/nano-1154-e2e && pnpm --dir src/IM/frontend build && IM_FRONTEND_DIST_DIR=$PWD/src/IM/frontend/dist pnpm --dir apps/im-server exec tsx src/main.ts serve --host 127.0.0.1 --port 19154 --db /tmp/nano-1154-e2e/im.db`（后台运行并写入 `/tmp/nano-1154-e2e/im.pid`） | `curl -fsS http://127.0.0.1:19154/health` 且 `curl -fsSI http://127.0.0.1:19154/image-viewer` 返回 `200`（`text/html`） |
| 隔离 macOS Candidate `Crewden` 桌面端 | 读取 `--isolated-root` 内 `host-state.json` 调 `POST http://127.0.0.1:<host_port>/desktop/internal/shutdown`（带 `x-crewden-reload-token`） | `cargo build --manifest-path apps/desktop/Cargo.toml --bin crewden-desktop` 打包临时 candidate `.app`（独立 `CFBundleIdentifier`，不碰 `/Applications/Crewden.app`），以 `--isolated-root /tmp/nano-1154-e2e/desktop --im-origin http://127.0.0.1:19154` 启动 | `curl -fsS -H "x-crewden-reload-token: <token>" http://127.0.0.1:<host_port>/desktop/internal/status` 返回 `200` 且 `im_origin` 为 `http://127.0.0.1:19154` |

**预计命中的 `check_desktop_acceptance.py` 桌面操作**：`快捷键`（macOS `Cmd+W` 聚焦分流 + 缩放/方向键处理）、`外链与协议`（独立窗 `on_navigation` / `on_new_window` + Web `window.open`）、`拖放`（`disable_drag_drop_handler` 阻止原生拖入劫持特权回环窗）。

**测试数据准备与 Review 驱动方式**:
1. 隔离 `im-server` 启动后，通过 `/im/v1/auth/setup` 注册管理员测试账号并创建第二位成员账号，在测试群聊上传 3 张 PNG 原图（含单条 2 图）+ 1 份 `.xlsx` 文件，并对第 1 条消息回复含第 4 张图的话题消息，供验证主聊天/话题隔离、Excel 保态、历史回源及移出群成员撤权。
2. 静态与单测：`pnpm run check:client-contracts && pnpm --dir src/IM/frontend exec tsc -b && pnpm --dir src/IM/frontend exec vitest run src/features/chat/image-viewer && pnpm --dir apps/im-server exec vitest run && cargo test --manifest-path apps/desktop/Cargo.toml && python3 scripts/docs_check.py && python3 scripts/check_source_size.py`。
3. Playwright Web E2E 直连 `http://127.0.0.1:19154` 托管构建，录屏与截图存 `~/.cache/nano-evidence/journeys/feat-1154-chat-image-window/`。
4. macOS candidate `.app` 实测原生 `image-viewer` 窗口行为，严禁触碰 `/Applications/Crewden.app` 与 `~/.nanoassistant/`；实体外设鼠标/触控板手势与 Windows WebView2 如实记录验证边界/缺口。

**验收前置**: 本机已安装 Node/pnpm、Rust toolchain、Playwright Chromium/WebKit 及 macOS GUI 会话；无交互 Windows 宿主机与实体自动化外设驱动时在验收表如实登记缺口原因。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | 聊天图片独立查看、连续切图与手势缩放端到端交付 | - | - | `apps/im-server/src/server.ts`（及路由测试）、`packages/product-contracts/src/desktop-http.ts`、`scripts/generate-desktop-http.ts`、`apps/desktop/src/`（`generated_desktop_http.rs`, `host_server/image_viewer.rs`, `host_server.rs`, `host_server/sessions.rs`, `host_server/server_switch.rs`, `lan.rs`, `quit.rs`, `updater/apply.rs`, `notifications/ui.rs`, `tray.rs`, `lib.rs`）、`src/IM/frontend/src/`（`app/router.tsx`, `desktop/desktop-api.ts`, `features/chat/image-viewer/*`, `features/chat/components/message-image.tsx`, `message-pane.tsx`, `thread-column.tsx`, `message-contents.tsx`, `message-markdown.tsx`, `conversation-tool-card.tsx`, `attachments/attachment-chip.tsx`, `interactive/interactive-card.tsx`, `i18n/*`, `styles/*`）及测试与 `docs/specs/im/{web-chat-ux,desktop-client}.md` | **[reviewer]**<br>- **R1（Desktop 独立原生窗）**：macOS 安装版单击主聊天/话题图片直接弹出独立可拖动、浅色通透内容优先的原生看图窗（对齐 v3 原型：macOS 38px 单顶栏、紧凑边距满幅大图、一体化悬浮玻璃 Dock），主窗滚动/草稿/切会话/右侧 Excel 零扰动，关图不回跳，`Cmd+W` 聚焦看图窗不藏主窗，主窗注意态不被污染。<br>- **R2（桌面 Web 页内与分出）**：桌面 Web（`>= 1024px` 精细指针）单击打开清透暗幕无重模糊、无多余外框的满幅 Lightbox 不占右栏（`Escape` 关闭不误关话题）；点「独立打开」允许时在真实 `im-server` 托管的同源 `/image-viewer` 打开并解除原页遮挡、支持刷新历史回源与同组切图；被拦时保留当前图并展示内联提醒与重试；移动/平板/工具卡片/草稿维持原预览。<br>- **R3（来源流连续切图）**：主聊天与话题各自按阅读顺序连续切图、支持同条多图与重图精确定位（含 Markdown 与交互卡片图）、跳过 Excel/视频等非图附件、互不混入、首尾禁用不循环；方向键仅在看图器生效不干扰主窗草稿。<br>- **R4（滚轮/捏合/平移/拖动）**：未按辅助键鼠标滚轮与触控板捏合围绕指针连续缩放（偏心偏移 `< 1 CSS px`，小图默认不超过 100% 原尺寸不糊屏），放大后双指同向滑动与鼠标拖动仅平移不变倍率不翻图，适应窗口居中还原，Dock 与箭头不缩放，不带动页面缩放或聊天/Excel 滚动。<br>- **R5（文档并存、失败恢复与权限边界）**：右侧 Excel/文档与批注入口零回归；单张原图临时失败（含 `503`）原位提示并可重试/切图/退出且不残留上一张；退出登录、切号、切服、LAN 切址、热更新或会话撤权（`401/403/404` / `im:conversation-invalidated`）立即清空看图窗并阻止继续查看或切图。<br>**[worker]**<br>- **W1**：`check:client-contracts`、`tsc -b`、`im-server` SPA 白名单测试、覆盖流提取/作用域隔离/缩放数学/组件交互/撤权的 Vitest 测试、覆盖 `ImageViewerStore` 鉴权/多槽位无竞态/切服/LAN/退出清理的 Rust `cargo test` 全绿。<br>- **W2**：`cargo build --bin crewden-desktop` 零告警及 `docs_check.py`、`check_source_size.py`（0 blocking）、`check_platform_parity.py` 通过。<br>- **W3**：直连隔离 `im-server` 托管生产前端构建跑通 Playwright Chromium 端到端旅程，保存对应原型对齐契约各状态截图与关键旅程录屏至 `~/.cache/nano-evidence/journeys/feat-1154-chat-image-window/`，并记录原型对照结论。<br>- **W4**：在隔离 macOS candidate `.app` + 真实隔离 `im-server` 上完成独立原生看图窗实测并保留证据，按 `check_desktop_acceptance.py` 填写覆盖 `快捷键`、`外链与协议`、`拖放` 的桌面原生验收表（如实标注实体外设手势与 Windows WebView2 缺口边界）。 |
