# Design Review — feat-1154-chat-image-window

## Round 1

### Metadata

- **Reviewer**: independent Gate 2 design reviewer (`change-design-reviewer`)
- **Target**: `docs/changes/feat-1154-chat-image-window/` (`spec.md`, `design.md`, `specs/im/web-chat-ux.md`, `specs/im/desktop-client.md`, `prototype.html`, `M1-chat-image-window/.gitkeep`) on branch `unit/feat-1154-chat-image-window`
- **review_mode**: `full`
- **mode_reason**: Round 1 initial Gate 2 design review for a Full change unit.
- **started_at**: `2026-12-25T01:18:00+09:00`
- **completed_at**: `2026-12-25T01:23:00+09:00`
- **duration**: `~5m`

### Verdict

**Issues Found** — `4 CRITICAL` / `3 WARNING`（Request Changes）

### Coverage 与证据

本轮按 `full` 模式对照真实代码装配入口与 canonical specs 核验全部受审产物：

1. **现状断言与真实产品装配入口**：
   - 核验了 `apps/im-server/src/server.ts`、`apps/desktop/src/`（`tray.rs`、`lib.rs`、`quit.rs`、`host_server.rs`、`host_server/host_control.rs`、`host_server/sessions.rs`、`host_server/server_switch.rs`、`host_server/identity.rs`、`host_server/static_files.rs`、`host_server/workspaces.rs`、`lan.rs`、`notifications.rs`、`notifications/ui.rs`、`notifications/delivery.rs`、`sidebar_browser/mod.rs`、`sidebar_browser/macos.rs`、`updater/apply.rs`）、`packages/product-contracts/src/desktop-http.ts`、`scripts/generate-desktop-http.ts`。
   - 核验了 `src/IM/frontend/src/`（`app/router.tsx`、`desktop/use-desktop-unsaved-form.tsx`、`desktop/desktop-context.ts`、`desktop/desktop-api.ts`、`features/auth/require-auth.tsx`、`features/auth/auth-session.ts`、`features/auth/auth-fetch.ts`、`features/navigation/in-app-im-link.ts`、`features/chat/chat-api.ts`、`features/chat/use-workspace-layout.tsx`、`features/chat/components/message-image.tsx`、`message-pane.tsx`、`thread-column.tsx`、`message-contents.tsx`、`message-markdown.tsx`、`conversation-tool-card.tsx`、`chat-composer.tsx`、`attachments/attachment-chip.tsx`、`interactive/interactive-card.tsx`、`artifacts/artifact-context.tsx`、`artifacts/artifact-panel.tsx`、`artifacts/artifact-inventory.ts`）。
   - 发现 3 类真实装配与生命周期缺口（见 `R1-C1`、`R1-C2`、`R1-C3`）及 1 类 Web 回源/状态衔接缺口（`R1-W1`）。
2. **需求覆盖与用户约束**：
   - `spec.md` 的五项 Requirement（Desktop 独立原生窗并行工作与关图不回跳、电脑浏览器先页内再按需独立打开及拦截兜底、来源流顺序连续切图与首尾不循环、滚轮/捏合/双指平移/拖动与适应窗口、文档并存/失败恢复/访问失效清理）已在 `design.md` 中形成对应方案，且明确保持移动/平板/iOS/文件清单/批注定位零回归。
   - 缩放数学引擎的指针锚定公式及边界裁剪 `cx' ∈ [min(0.5, W/(2w)), max(0.5, 1 - W/(2w))]` 推导闭合（未溢出轴自动锁定 `0.5` 居中），但在小图基准与实体滚轮判定边界上仍有需补齐处（见 `R1-W2`）。
3. **架构、职责、依赖方向与复用判断**：
   - 架构红线合法：纯客户端前端 + Desktop 宿主窗口/回环能力变更，不触碰 `apps/node`、DSH 运行时、PA 或模型 Context。
   - 职责划分与复用合理：独立新增 `features/chat/image-viewer/` 而不改造供右侧批注坐标层使用的 `ImageArtifactView`，避免了与 `feat-1152` 批注定位耦合；复用 `protectedResourceUrl`/`authFetch`/`isRasterImageMime`、`/desktop/bootstrap` 同源能力 Cookie 与 `hasBlockingOverlayOpen()`（`role="dialog"` 自动避免 `Escape` 穿透误关底层话题栏）。
   - `/image-viewer` 挂载在 `DesktopRouteAttentionLayout` 之外的架构决定准确有效，可避免污染 `current_route` 和 `feat-1156` 通知注意态。
4. **前端原型与对齐契约**：
   - 核验 `docs/changes/feat-1154-chat-image-window/prototype.html`（SHA-256 `92d319596938c593b9e775594ff0a78a29eda33a9d5f99ed9c878ad642ab2697` 与 `spec.md`/`design.md` 一致）及对照截图 `~/.cache/nano-evidence/journeys/feat-1154/output/playwright/feat-1154-desktop.png`。
   - 原型符合决策明确、环境真实、变化可辨（含 `#marks` 开关与无标注洁净画面）、交互完整、场景可控五项评审标准；深色看图窗与浅色主窗/右侧 Excel 边界清楚，外侧切图按钮不遮挡画面，底栏紧凑；原型对齐契约已完整投影至 M1 `[reviewer]` / `[worker]` 退出标准。
5. **五端对齐矩阵、delta-spec、审查安排与 Runbook**：
   - 运行 `python3 scripts/docs_check.py` 与 `docs_check.parse_platform_parity_matrix` 通过（`Web`、`Desktop (macOS)`、`Desktop (Windows)` 为 `native-sync`，`iOS`、`Node (macOS / Windows / Linux)` 为 `platform-exempt`）。
   - `specs/im/desktop-client.md` 锚定正确且与既有契约无冲突；但 `specs/im/web-chat-ux.md` 的 `MODIFIED Requirements` 缺少完整正文与既有 Scenarios（见 `R1-C4`）。
   - `本次审查安排` 正确选择 `change-code-review` + `frontend-experience-review` + `product-journey-review`（无模型 Context 变化，不需 `agent-context-review`），并安排了与可见旅程相称的录屏；但桌面原生验收操作申报、构建/起栈命令与实体输入验证边界需补齐（见 `R1-W3`）。
   - 无一次性部署迁移。骨架目录 `M1-chat-image-window/.gitkeep` 就位。

### 历史问题闭环

首轮审查，无历史问题。

### Issues

#### `R1-C1` [CRITICAL] `apps/im-server/src/server.ts` SPA 路由白名单未放行 `/image-viewer`，生产/真实 Web「独立打开 ↗」将返回 404

- **位置**: `design.md`（「现状分析 → 涉及范围」、「关键决策 #2 / #4」、「Milestones → M1 范围」）；真实代码 `apps/im-server/src/server.ts:844-846`。
- **证据**:
  - `apps/im-server/src/server.ts:844-846` 的 `setNotFoundHandler` 使用显式路径正则白名单决定是否回退返回 `dist/index.html`：
    `/^\/(blog|chat|tasks|people|settings|bind\/confirm|setup|login|register|join|forgot-password|reset-password|auth\/oauth\/complete|membership|onboarding|me|pair)(\/|$)/`。
  - 未列入该白名单的 `GET /image-viewer?...` 会直接命中 404 返回 `{ detail: "not found" }`。
  - `design.md` 与 M1 范围完全未提及 `apps/im-server/src/server.ts`。
- **未修后果**: 仅在 Vite dev server 下看似正常，但在真实 `im-server` 托管构建产物（隔离验收及生产 Web）下，电脑浏览器点击「独立打开 ↗」或刷新独立看图页会直接 404，核心需求不可用。
- **修订要求**: 将 `apps/im-server/src/server.ts`（在 SPA fallback 白名单加入 `image-viewer`，保持 `Cache-Control: private, no-store`）及对应服务端路由单测纳入 `design.md` 方案与 M1 范围，并要求 Gate 4 Web 验收直接命中真实 `im-server` 托管的前端构建路由。

#### `R1-C2` [CRITICAL] `MessageImage` 在 Markdown/交互卡片缺少 `messageId` 透传，且未隔离 `ConversationToolCard` 与 `ChatComposer` 作用域导致跨会话/草稿串扰

- **位置**: `design.md`（「现状分析 → 涉及范围」、「关键决策 #3」、「Milestones → M1 范围」）；真实代码 `src/IM/frontend/src/features/chat/components/message-markdown.tsx:284`、`message-contents.tsx:214`、`interactive/interactive-card.tsx:53-56, 270`、`components/conversation-tool-card.tsx:67`、`components/chat-composer.tsx:1216`、`attachments/attachment-chip.tsx:122-137`。
- **证据**:
  1. `design.md` 决策 #3 依赖 `(messageId, normalizedUrl)` 精确定位所点图片在来源流中的 `initialIndex`。但当前 `MarkdownContent`（`message-markdown.tsx:284`）未接收或向 `<MessageImage>` 传入 `messageId`，`InteractiveCard` 中的 `CardMessageImage`（`interactive-card.tsx:55`）也未传入 `message.id`（且 `interactive/interactive-card.tsx` 未列入 M1 范围）。
  2. `ConversationToolCard`（`conversation-tool-card.tsx:67`，位于 `ToolCallsPanel` → `MessageContents` 内）同样渲染 `<MessageImage>`，其图片往往来自 Agent 读取的**其他会话**；`ChatComposer`（`chat-composer.tsx:1216`）渲染待发送草稿图片时同样经由 `<AttachmentChip>` → `<MessageImage>`。若 `ChatImageStreamProvider` 简单包裹 `MessagePane` / `ThreadColumn` 整体，点击工具卡片里的异会话图片或未发送草稿图片都会落入当前消息流看图器，导致索引失配（错跳第一张）或触发宿主路径校验报错。
- **未修后果**: 同一图片 URL 在主聊天多次出现时点击 Markdown 内联图或交互卡片图定位错误；点击工具调用面板中的异会话图片或输入框草稿缩略图时产生错图、报错或破坏既有行为。
- **修订要求**:
  1. 明确 `MessageContents` 向 `MarkdownContent`、`InteractiveCard` 向 `CardMessageImage` 透传 `message.id` 至 `MessageImage`（将 `interactive/interactive-card.tsx` 加入 M1 范围）。
  2. 明确 `ChatImageStreamProvider` 仅包裹消息列表区（不包裹 `ChatComposer`），并在 `ToolCallsPanel` / `ConversationToolCard` 及带 `onRemove` 的待发 `AttachmentChip` 边界显式置空/退出流上下文（如嵌套 `ChatImageStreamContext.Provider value={null}` 或显式 `disableStreamViewer` prop），保持非消息流图片既有行为不变。

#### `R1-C3` [CRITICAL] Desktop 独立看图窗宿主设计存在冷启动复用竞态、导航/拖放沙箱缺失、LAN 切址/退出清理遗漏与代码生成契约缺口

- **位置**: `design.md`（「关键决策 #1、#6」、「接口与数据流」、「Milestones → M1 范围」）；真实代码 `apps/desktop/src/tray.rs:367-461`、`host_server/sessions.rs:416-431`、`notifications/delivery.rs:14-18`、`lan.rs:585-605`、`quit.rs:166-177`、`updater/apply.rs:32-60`、`scripts/generate-desktop-http.ts:167-172`。
- **证据**:
  1. **复用 `eval` 竞态**：决策 #1 在 `image-viewer` 窗口已存在时通过 `eval` 派发 `crewden:image-viewer-updated`。若用户先点图 1 创建窗口（仍在 `/desktop/bootstrap` 跳转或前端尚未挂载监听器）后紧接着点图 2，`ImageViewerStore` 已覆写为 `viewer_id_2`，`eval` 丢失，新窗口随后以 `?viewer=id1` 请求 `/desktop/v1/image-viewer/state` 返回 `404` 并误报「访问已失效」。
  2. **特权回环窗口缺少导航与拖放限制**：`tray.rs:424-461` 为主窗口配置了 `.disable_drag_drop_handler()`、`.on_navigation`（仅放行同端口 loopback / `about:` / `blob:`）和 `.on_new_window`（拒绝逃逸）。`design.md` 未对拥有 `__crewden_desktop_cap` Cookie 的 `image-viewer` 窗口声明这些安全钩子，拖入文件或链接可能导致特权 WebView 脱离 `/image-viewer`。
  3. **清理钩子覆盖不全**：
     - 决策 #6 依赖 `set_notification_session` 覆盖 LAN 切换，但 `sessions.rs:416-425` 仅在 `!old.same_principal(new)` 时触发清理，而 `notifications/delivery.rs:15-17` 的 `same_principal` **只比较 `storage_key` 与 `user_id`，不比较 `im_origin` 或 `context_epoch`**，导致 `lan.rs:585-605`（LAN 切址）不会进入 `changed` 分支。
     - 退出清理仅列了 `quit_after_history`，漏掉 `quit::finish`（`quit.rs:166-177`，同时承担 `RunEvent::Exit` / `system_exit` 收口，与 `sidebar_browser.teardown_live_all()` 同位）。
     - 未明确用户关闭看图窗（`WindowEvent::Destroyed`）时释放内存 `ImageViewerStore`，以及 `maybe_auto_apply_when_hidden` / `reload_webview` 热更新换包时对已开 `image-viewer` 窗口的处置（如关闭或同步重载，避免旧 bundle 资产失配）。
  4. **回环 HTTP 契约与权限校验缺口**：`scripts/generate-desktop-http.ts:167-172` 对未在 `desktopQueries` 登记的 `/desktop/v1/*` 路由一律拒绝任何 query 参数（`400`），设计未将 `imageViewerState` 纳入 `desktopQueries`、`Bodies` 及 `scripts/generate-desktop-http.ts`；未明确 3 个新接口复用 `identity.rs:146` 的 `authenticate_local_session_caller`（保持 `host_config` → `sessions` 全局锁序）及 `imageViewerOpen` 对每项 `url` 中 `<cid>` 必须严格等于请求体 `conversation_id` 的校验。
- **未修后果**: 快速连点不同图片会触发假性「访问已失效」；拖放外部内容可能污染特权回环窗口；LAN 切址或系统退出可能遗留看图窗；`GET /desktop/v1/image-viewer/state?viewer=...` 被生成中间件直接拒绝返回 400。
- **修订要求**: 在 `design.md` 明确补齐上述 4 点：① 参照 `tray.rs` `SHELL_READY` 机制为 `image-viewer` 增加就绪标志（未就绪时回退导航至新 URL，或允许无竞态拉取最新有效槽位）；② `WebviewWindowBuilder` 显式配置 `disable_drag_drop_handler`、`on_navigation`（仅限同端口 loopback/`about:`/`blob:`）与 `on_new_window(Deny)`；③ 在所有 `context_epoch` 推进/会话清理点（`apply_server_switch`、Solo 切换、`lan::relocate`、`clear_auth_session_for_origin`、`persist_auth_session_from_im` 换号、`quit::finish`、热更新 `reload_webview` 及 `image-viewer` 销毁事件）统一调用 `close_and_clear_image_viewer`；④ 明确 `desktopQueries`、`scripts/generate-desktop-http.ts`、本地会话鉴权与 `<cid> === conversation_id` 白名单约束。

#### `R1-C4` [CRITICAL] `specs/im/web-chat-ux.md` 的 `MODIFIED Requirements` 缺失完整 Requirement 正文与既有 Scenarios

- **位置**: `docs/changes/feat-1154-chat-image-window/specs/im/web-chat-ux.md:29-35`；对照 `docs/specs/im/web-chat-ux.md:1250-1275`。
- **证据**:
  - `specs/im/web-chat-ux.md` 的 `## MODIFIED Requirements` 下仅有 `### Requirement: Web IM 聊天支持右侧并行 Artifact 工作台与多格式文件查看` 和一段 `> 修改既有 Scenario: ...` 摘要备注，未包含完整的 Requirement 陈述，也未保留原 canonical spec 中的 3 个 Scenarios（修订后的第 1 条 Scenario 与仍适用的第 2、3 条 Scenarios）。
- **未修后果**: 归并至 canonical `docs/specs/im/web-chat-ux.md` 时无法作为完整替换块落地，容易丢失右侧 Artifact 工作台既有契约或造成 Gate 4 `corrected-delta` 返工。
- **修订要求**: 按本仓 delta-spec 归并规范，在 `specs/im/web-chat-ux.md` 的 `MODIFIED Requirements` 下给出修订后的完整 Requirement 正文，完整修订第 1 条 Scenario 的图片点击去向条款，并原样保留第 2、3 条仍适用的 Scenarios。

#### `R1-W1` [WARNING] Web 独立打开 `/image-viewer` 的历史消息 API 回源、opener 快照生命周期与 `offline_cached`/503 边界未闭合

- **位置**: `design.md`（「关键决策 #4、#6」）；真实代码 `src/IM/frontend/src/features/chat/chat-api.ts:95-128`、`features/auth/auth-fetch.ts:88-107`、`features/auth/require-auth.tsx:55-63`。
- **证据**:
  1. **历史消息刷新找不到 `mid`**：`listMessages` 默认仅返回最近一页消息。若用户翻看较早历史消息中的图片并「独立打开 ↗」，之后关闭主标签或刷新新标签，直接调用默认 `listMessages` 将不包含该较早 `mid`。代码库 `chat-api.ts:121` 已有 `getMessageContext(conversationId, messageId, "around", signal)`，但方案未规划如何用其重建目标消息所在的来源序列（或说明翻页/定位失败时的明确降级）。
  2. **opener 关闭 Lightbox 时快照托管位置未明确**：若快照保存在 `ChatImageLightbox` 组件本地 state，则新窗打开后 opener 立即关闭 Lightbox 会卸载监听导致 `BroadcastChannel` 握手失败；快照必须由模块级短时注册表托管（并绑定 `userId`/登出/撤权清理）。
  3. **`offline_cached` 瞬态 503 与撤权 401/403/404 区分**：独立标签挂载 `<RequireAuth>` 在 `offline_cached` 恢复期间，`authFetch` 可能返回合成 `503`（`auth-fetch.ts:98`），需明确将其归类为临时加载失败（可原位重试），不误判为权限失效；并明确登出时 `<RequireAuth>` 跳转 `/login` 与单会话撤权时原地呈现「访问已失效」的分工。
- **未修后果**: 较早历史图片的独立标签刷新后定位失败或报错；Web 「独立打开 ↗」在慢机/重负载下易出现快照移交丢失。
- **修订要求**: 在决策 #4 与 #6 中补充模块级快照表（带账号/撤权清理）、主聊天回源优先使用 `getMessageContext(cid, mid, "around")`（失败或缺失 `mid` 时回退 `listMessages` / 单图兜底），以及 `503` 临时失败与 `401/403/404` 撤权/登出收敛规则。

#### `R1-W2` [WARNING] 缩放引擎缺少小图 100% 基准约定，且 macOS 平滑滚轮鼠标启发式边界需显式收敛

- **位置**: `design.md`（「关键决策 #5」）；对照 `prototype.html:107` 与 `spec.md`（「范围与非目标」）。
- **证据**:
  1. `prototype.html:107` 对基准宽度采用 `Math.min(width-12, (height-12)*aspect, naturalW)`（即小图默认不超过 100% 原尺寸），而 `design.md` 决策 #5 仅写按原图宽高比计算 `fitW`/`fitH`，未明确小图是否禁止在 `scale = 1` 时默认拉大模糊（`spec.md` 要求不改 100% 缩放基准、不把模糊缩略图拉大）。
  2. 决策 #5 规定 `|deltaY| < 40` 且非 120 倍数的 `wheel` 视为触控板平移。但在 macOS WKWebView/Safari/Chrome 上，实体滚轮鼠标轻拨一格经系统加速曲线后，部分鼠标驱动可能发出 `deltaMode === 0` 且 `|deltaY| < 40` 的事件；未放大态（`scale <= 1`）若误判为平移会导致鼠标轻滚毫无反应。
- **未修后果**: 小截图默认被放大糊屏；macOS 外接平滑滚轮鼠标在轻拨时可能无法缩放。
- **修订要求**: 决策 #5 明确 `fitScale = min(availW / naturalW, availH / naturalH, 1)`（窗口 resize 重算并重新裁剪 `(cx, cy)`），并在风险缓解/M1 验收中明确校验 macOS 实体滚轮轻滚与快滚两种输入信号。

#### `R1-W3` [WARNING] `Runbook for Reviewer` 与 `审查安排` 缺少 `check_desktop_acceptance.py` 精确操作申报、可复制构建启动命令及隔离测试数据/物理外设验证边界

- **位置**: `design.md`（「本次审查安排」、「Runbook for Reviewer」、「Milestones → M1 退出标准 W4」）；对照 `scripts/check_desktop_acceptance.py:21-43`、`docs/development/frontend-experience.md:36-75` 与 `spec.md`（「验证边界」）。
- **证据**:
  1. `scripts/check_desktop_acceptance.py` 要求 `review.md` 桌面原生验收表覆盖 diff 命中的每一项标准操作名（本次涉及 `快捷键`、`外链与协议`，补齐 `disable_drag_drop_handler` 后还会命中 `拖放`），但 `design.md` 未提前申报受影响的标准桌面操作列表。
  2. `Runbook for Reviewer` 中 macOS Candidate `.app` 的构建/打包/启动仅给抽象描述，未写明具体可执行命令（如前端构建、Rust 构建/打包命令、`--isolated-root` 参数）及隔离 `im-server` 测试账号、多图+Excel+话题种子数据与撤权测试账号的准备方式。
  3. `spec.md` 验证边界明确要求在真实客户端以实体鼠标和触控板验证缩放/捏合/滚动区分，不能以模拟信号替代；`design.md` 仅标注 Windows WebView2 缺口，未说明 macOS 侧自动化实测与实体外设手势实测的边界（如无自动化可驱动的实体外设输入须在验收表如实标为需真机手测/缺口，不冒充实测通过）。
- **未修后果**: Gate 4 实施/审查时难以直接复现隔离 macOS Candidate 环境，容易触发 `check_desktop_acceptance.py` 漏项失败或把模拟事件误记为实体外设实测通过。
- **修订要求**: 在 `Runbook for Reviewer` 与 `本次审查安排` 中补全：① 本次预计命中的 `check_desktop_acceptance.py` 桌面操作清单（`快捷键`、`外链与协议`、`拖放`）；② 可直接执行的隔离 `im-server`（含静态前端构建）、macOS candidate 构建/启动与健康检查命令，以及测试账号/图片/Excel/话题/撤权数据准备方式；③ 明确 macOS 自动化窗口实测与实体鼠标/触控板手势验证边界。

### Recommendations

- **`R1-R1`**: `specs/im/desktop-client.md` 中写入了具体的默认与最小逻辑像素尺寸（`860×640` / `480×360`）；建议核对是否确需作为长期行为契约固定，或将具体像素留存 `design.md`，在 canonical spec 中收窄为“默认适中独立窗口并保留足够最小尺寸使图片与全部操作栏完整可读”。
- **`R1-R2`**: 桌面 Web `ChatImageLightbox` 建议在 `design.md` 中顺带明确 `Escape` 关闭行为（`prototype.html` 已实现且 `role="dialog"` 天然受 `hasBlockingOverlayOpen()` 保护，不会误关底层话题栏或退出四栏聚焦态）。

### Author Resolutions

- **`R1-C1`** (`accepted`): 已将 `apps/im-server/src/server.ts:844-846` SPA fallback 路径正则白名单放行 `image-viewer` 及服务端路由单测纳入 `design.md`（「现状分析 → 涉及范围」、「关键决策 #2」、「Runbook for Reviewer」、「Milestones → M1 范围 & W1/W3」），并要求 Gate 4 Web 验收直连真实 `im-server` 托管生产前端构建。
- **`R1-C2`** (`accepted`): 已在 `design.md`（「现状分析」、「关键决策 #3」、「Milestones → M1 范围」）明确 `MessageContents → MarkdownContent`、`InteractiveCard → CardMessageImage` 透传 `messageId`（纳入 `interactive/interactive-card.tsx`），并将 `ChatImageStreamProvider` 严格限定在消息列表区（不包裹 `ChatComposer`），同时在 `ToolCallsPanel`/`ConversationToolCard` 与待发 `AttachmentChip(onRemove)` 边界显式置空流上下文。
- **`R1-C3`** (`accepted`): 已在 `design.md`（「关键决策 #1」、「接口与数据流」、「Milestones → M1 范围」）补齐全部 4 项宿主闭环：① `__CREWDEN_IMAGE_VIEWER_READY__` 就绪态感知复用（未就绪回退导航）+ 同上下文有界多槽位避免冷启动假 404；② `WebviewWindowBuilder` 显式声明 `disable_drag_drop_handler`、`on_navigation`（同端口 loopback/`about:`/`blob:`）与 `on_new_window(Deny)`；③ 统一 `HostSharedState::close_and_clear_image_viewer()` 覆盖 `apply_server_switch`、Solo 切换、`lan.rs` 切址、`clear_auth_session_for_origin`、`persist_auth_session_from_im` 换号、`set_notification_session`、`quit::finish`、`reload_webview` 及 `image-viewer` 窗口销毁事件；④ 明确 `desktopQueries.imageViewerState`、`Bodies`、`scripts/generate-desktop-http.ts`、`authenticate_local_session_caller` 与 `<cid> === conversation_id` 路径校验。
- **`R1-C4`** (`accepted`): 已将 `docs/changes/feat-1154-chat-image-window/specs/im/web-chat-ux.md` 的 `## MODIFIED Requirements` 替换为完整的 Requirement 正文、修订后的 Scenario 1 及原样保留的 Scenarios 2–3。
- **`R1-W1`** (`accepted`): 已在 `design.md`（「关键决策 #4、#6」）补齐模块级短时 `image-viewer-handoff.ts` 注册表（带账号/撤权清理）、Web `/image-viewer` 主聊天回源优先调用 `getMessageContext(cid, mid, "around", signal)`（支持历史消息定位，失败回退 `listMessages`），并明确区分 `503` 临时加载失败、`401/403/404` 权限失效与登出跳转 `/login`。
- **`R1-W2`** (`accepted`): 已在 `design.md`（「关键决策 #5」、「风险与回退」）明确 `fitScale = Math.min(availW / naturalW, availH / naturalH, 1)` 小图 100% 保护与窗口 resize 重算裁剪，并显式记录 macOS 平滑滚轮鼠标边界与实体外设手测约束。
- **`R1-W3`** (`accepted`): 已在 `design.md`（「本次审查安排」、「Runbook for Reviewer」、「Milestones → M1 退出标准 W4」）补充 `check_desktop_acceptance.py` 精确桌面操作申报（`快捷键`、`外链与协议`、`拖放`）、可执行隔离构建/启动/健康检查/测试数据准备命令，以及 macOS 自动化窗体实测与实体外设/Windows WebView2 缺口边界。
- **`R1-R1`** (`accepted`): 已将具体像素默认值保留在 `design.md`，并在 `specs/im/desktop-client.md` 收窄为用户可观察尺寸约束。
- **`R1-R2`** (`accepted`): 已在 `design.md`（「可复用能力」、「关键决策 #4」、「Milestones → R2」）明确 `ChatImageLightbox` 支持 `Escape` 安全关闭且受 `hasBlockingOverlayOpen()` 保护不误关底层话题栏。
- **用户视觉方向更新（2026-12-25）**: 按用户最新反馈（原深黑原型观感不佳、浏览器重毛玻璃糊背景、默认边距过大），已将 `prototype.html`、`design.md` 与 `specs/im/{web-chat-ux,desktop-client}.md` 同步升级为用户确认的 **Light Native Studio v3**（浅色通透画廊风 + macOS 38px 一体化 Overlay 顶栏 + 内容优先紧凑边距 + 清透无重模糊 Web 暗幕 + 底部一体化悬浮玻璃 Dock），并附 2× 渲染效果图 `desktop-dual-light-v3.png` / `web-lightbox-light-v3.png`。

## Round 2

### Metadata

- **Reviewer**: independent Gate 2 design reviewer (`change-design-reviewer`)
- **Target**: `docs/changes/feat-1154-chat-image-window/` (`design.md`, `specs/im/web-chat-ux.md`, `specs/im/desktop-client.md`, `prototype.html` v3 及 2× 渲染图 `desktop-dual-light-v3.png` / `web-lightbox-light-v3.png`) on branch `unit/feat-1154-chat-image-window`
- **review_mode**: `delta`
- **mode_reason**: 本轮除闭环全部 Round 1 问题外，引入了新的有界视觉与宿主窗口变更（Light Native Studio v3 浅色画廊风、macOS `TitleBarStyle::Overlay` 38px 单顶栏、Web 清透暗幕与悬浮玻璃 Dock）；按规范以 `delta` 模式核实全部 R1 闭环并独立审查新增变更及波及范围。
- **started_at**: `2026-12-25T01:38:00+09:00`
- **completed_at**: `2026-12-25T01:42:00+09:00`
- **duration**: `~4m`

### Verdict

**Issues Found** — `1 CRITICAL` / `1 WARNING`（Request Changes）

### Coverage 与证据

- **未受影响基线**：`retained_from: Round 1`（`spec.md` 原始需求与验收标准、架构红线无模型 Context/Node/DSH 影响、五端对齐矩阵处置分工、`zoom-math.ts` 指针锚定与裁剪数学推导、`M1-chat-image-window/.gitkeep`）。
- **本轮增量核验范围**：
  1. 逐项核实 Round 1 全部 `4 CRITICAL`、`3 WARNING`、`2 Recommendations` 的修改落地情况（见下方「历史问题闭环」）。
  2. 独立检视 v3 视觉稿 `desktop-dual-light-v3.png` 与 `web-lightbox-light-v3.png` 及更新后的 `prototype.html`：浅色通透画廊风与 Crewden 主窗协调统一，Web 清透暗幕无重模糊且背后聊天与 Excel 轮廓清晰、无多余灰白外框，Desktop 紧凑边距使图片成为绝对主角，一体化悬浮毛玻璃 Dock 与边缘切图圆钮层级清楚，与 `design.md` 原型对齐契约一致。
  3. 对照真实代码 `apps/desktop/tauri.conf.json`、`apps/desktop/Cargo.toml`、`apps/desktop/src/sidebar_browser/macos_bounds.rs`、`apps/desktop/src/macos_window_host.rs`、`apps/im-server/src/main.ts`、`apps/im-server/src/server.ts` 核验新增 macOS `TitleBarStyle::Overlay` 窗口方案与 Runbook 启动命令，发现 `R2-C1` 与 `R2-W1` 两项真实阻断缺陷。

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮证据 | 状态 |
|---|---|---|---|
| `R1-C1` | `accepted` | `design.md`（「现状分析」、「关键决策 #2」、「Runbook」、「M1 范围 & W1/W3」）已纳入 `apps/im-server/src/server.ts` SPA 白名单放行 `image-viewer`（保持 `Cache-Control: private, no-store`）与服务端路由单测，并要求 Gate 4 直连真实 `im-server` 托管构建。 | `closed` |
| `R1-C2` | `accepted` | `design.md`（「现状分析」、「关键决策 #3」、「M1 范围」）已明确 `MessageContents → MarkdownContent`、`InteractiveCard → CardMessageImage` 透传 `messageId`（补入 `interactive/interactive-card.tsx`），并将 `ChatImageStreamProvider` 严格限定在消息列表区、在 `ToolCallsPanel`/`ConversationToolCard` 与 `AttachmentChip(onRemove)` 显式置空流上下文。 | `closed` |
| `R1-C3` | `accepted` | `design.md`（「关键决策 #1」、「接口与数据流」、「M1 范围」）已补齐 `__CREWDEN_IMAGE_VIEWER_READY__` + 回退导航 + 4 槽位无竞态复用、`WebviewWindowBuilder` 沙箱约束、`HostSharedState::close_and_clear_image_viewer()` 覆盖全部转换点（含 LAN 切址、`quit::finish`、热更新 `reload_webview`、`WindowEvent::Destroyed`），以及 `desktopQueries.imageViewerState`、`scripts/generate-desktop-http.ts`、`authenticate_local_session_caller` 与 `<cid> === conversation_id` 校验。 | `closed` |
| `R1-C4` | `accepted` | `specs/im/web-chat-ux.md` 的 `## MODIFIED Requirements` 已补齐完整 Requirement 正文、修订后的 Scenario 1 及与 canonical `docs/specs/im/web-chat-ux.md` 一致的 Scenarios 2–3。 | `closed` |
| `R1-W1` | `accepted` | `design.md`（「关键决策 #4、#6」）已补齐模块级短时 `image-viewer-handoff.ts`（含登出/撤权清理）、`getMessageContext(cid, mid, "around", signal)` 历史回源及 `503` 临时失败 vs `401/403/404` 撤权/登出跳转 `/login` 的区分。 | `closed` |
| `R1-W2` | `accepted` | `design.md`（「关键决策 #5」、「风险与回退」）与 `specs/im/web-chat-ux.md` 已明确 `fitScale = Math.min(availW / naturalW, availH / naturalH, 1)` 小图 100% 保护、resize 重算裁剪及 macOS 平滑滚轮边界。 | `closed` |
| `R1-W3` | `accepted` | `design.md`（「本次审查安排」、「Runbook for Reviewer」、「M1 W4」）已补齐 `check_desktop_acceptance.py` 精确桌面操作申报（`快捷键`、`外链与协议`、`拖放`）、测试数据准备步骤及实体外设/Windows 缺口边界；新写入的隔离 `im-server` 启动命令存在入口与参数名错误，单列为 `R2-W1` 追踪。 | `closed` |
| `R1-R1` | `accepted` | `specs/im/desktop-client.md` 已收窄为用户可观察尺寸约束，具体默认像素留存 `design.md`。 | `closed` |
| `R1-R2` | `accepted` | `design.md`（「可复用能力」、「关键决策 #4」、「M1 R2」）已明确 `ChatImageLightbox` 支持 `Escape` 关闭且受 `hasBlockingOverlayOpen()` 保护。 | `closed` |

### Issues

#### `R2-C1` [CRITICAL] macOS `TitleBarStyle::Overlay` + `hidden_title(true)` 在本仓无 Tauri IPC 能力配置下将导致独立看图窗无法拖动，且 Windows 端原生标题栏去重与动态标题同步未闭合

- **位置**: `design.md`（「五端对齐矩阵」、「关键决策 #1」、「Milestones → M1 范围 & R1」）；真实代码 `apps/desktop/tauri.conf.json:10`（`"withGlobalTauri": false`，且仓库不存在 `apps/desktop/capabilities/`）、`apps/desktop/src/tray.rs:424`（主/子窗均以 `WebviewUrl::External("http://127.0.0.1:...")` 加载）。
- **证据**:
  1. Crewden Desktop 全量采用本地回环 HTTP 通信而非 Tauri IPC（`tauri.conf.json` 无 `capabilities` 目录且 `withGlobalTauri: false`）。在 Tauri v2 中，前端 `data-tauri-drag-region` 依赖 Tauri IPC 的 `core:window:allow-start-dragging` 权限，对无 IPC 权限的 `WebviewUrl::External("http://127.0.0.1:...")` 页面完全无效。
  2. 在 macOS 上对 `WebviewWindowBuilder` 启用 `TitleBarStyle::Overlay` + `hidden_title(true)` 后，`WKWebView` 会覆盖顶部 38px 标题栏并接管该区域鼠标事件。`design.md` 决策 #1 仅写了启用 `TitleBarStyle::Overlay` + `hidden_title(true)` 与前端 38px 顶栏融合，完全未定义如何触发原生窗口拖动。
  3. 同时，Windows 端声明使用原生标题栏（不画假红黄绿灯）并「设置原生窗口标题为当前文件名」，但用户切图发生在前端 `/image-viewer` 页面内；Tauri v2 WebView2 不会仅因前端改 `document.title` 而自动更新原生窗口标题（需显式绑定 `on_document_title_changed` 或回环标题同步接口），且设计未明确 Windows 端前端不渲染重复的 38px HTML 顶栏（仅保留原生标题栏展示 `文件名 · N / M`）。
- **未修后果**: macOS 独立看图窗在顶部 38px 顶栏按住拖拽毫无反应，用户无法将看图窗拖出主窗范围（直接违反 `spec.md` 第一条核心需求）；Windows 端切图时原生窗口标题滞留在旧文件名或出现双顶栏。
- **修订要求**: 在 `design.md` 决策 #1 明确收口两项宿主实现契约：
  1. **macOS 拖动机制**（二选一明确收口）：
     - 若保留 `TitleBarStyle::Overlay` + 前端 38px 一体化顶栏：明确原生窗口拖动路径——例如在 Rust 侧复用 `sidebar_browser/macos.rs` 已有的 `objc2_app_kit::NSEvent::addLocalMonitorForEventsMatchingMask_handler` 模式，当 `LeftMouseDown` 命中 `image-viewer` 窗口顶部 38pt 顶栏非交通灯/非交互控件区域时调用 `NSWindow::performWindowDragWithEvent:`（并在 `clickCount == 2` 时按系统偏好执行 `performZoom:`）；或显式新增最小范围 Tauri capability 仅对 `image-viewer` 窗口回环源开放 `core:window:allow-start-dragging`；
     - 若改用原生 `TitleBarStyle::Visible`（与 Crewden 主窗一致）：前端在 Desktop 端隐藏 38px 顶栏，直接由原生标题栏显示 `文件名 · N / M`，零自定义拖动代码。
  2. **Windows 标题与防双顶栏**：明确 Windows 端前端隐藏 38px 顶栏，并通过 `WebviewWindowBuilder::on_document_title_changed`（或专用同步路径）在切图时实时更新原生窗口标题（含 `文件名 · N / M`），同时确保该逻辑在 macOS 原生窗口标题（如 Mission Control / 窗口菜单）同样保持最新。

#### `R2-W1` [WARNING] `Runbook for Reviewer` 中隔离 `im-server` 启动命令存在 3 处与真实入口及参数不符的错误

- **位置**: `design.md`（「Runbook for Reviewer」表第 1 行）；真实代码 `apps/im-server/src/main.ts:104-130`、`apps/im-server/src/server.ts:793`。
- **证据**:
  - `design.md` 给出的启动命令为：`IM_PORT=19154 IM_DATA_DIR=/tmp/nano-1154-e2e/data IM_FRONTEND_DIST=$PWD/src/IM/frontend/dist pnpm --dir apps/im-server exec tsx src/index.ts`。
  - 对照真实代码核实：① `apps/im-server/src/index.ts` 不存在，真实入口为 `apps/im-server/src/main.ts` 且必须传入子命令 `serve`；② 静态前端构建目录环境变量为 `IM_FRONTEND_DIST_DIR`（`server.ts:793`），而非 `IM_FRONTEND_DIST`；③ 数据库隔离参数为 `--db <path>`（`main.ts:127`），`im-server` 不读取 `IM_DATA_DIR`（漏传 `--db` 会写入默认数据库路径）。
- **未修后果**: 实施者或审查者照抄 Runbook 命令直接报错，或漏设 `--db` 污染默认本地数据库。
- **修订要求**: 将 Runbook 隔离 `im-server` 启动命令修正为真实可执行命令，例如：`pnpm --dir src/IM/frontend build && IM_FRONTEND_DIST_DIR=$PWD/src/IM/frontend/dist pnpm --dir apps/im-server exec tsx src/main.ts serve --port 19154 --db /tmp/nano-1154-e2e/im.db`（并匹配对应的停止/清理命令）。

### Recommendations

无新增建议。

### Author Resolutions

- **`R2-C1`** (`accepted`): 已在 `design.md`（「五端对齐矩阵」、「关键决策 #1」）收口两项宿主实现契约：① macOS 保留 `TitleBarStyle::Overlay` + `hidden_title(true)` 与前端 38px 一体化顶栏，在 Rust 侧复用 `sidebar_browser/macos.rs` 同款 AppKit `NSEvent::addLocalMonitorForEventsMatchingMask_handler(NSEventMask::LeftMouseDown, ...)`（仅作用于 `image-viewer` `NSWindow`），在顶部 38pt 非红黄绿灯区单击调用 `NSWindow::performWindowDragWithEvent:`（双击调用 `performZoom:`），不开放任何 Tauri IPC capabilities；② Windows 使用标准原生标题栏且前端在 `getDesktopBootContext()?.platform === "win32"` 时隐藏 38px HTML 顶栏防双顶栏，两端 `WebviewWindowBuilder` 统一注册 `.on_document_title_changed(|window, title| { let _ = window.set_title(&title); })`，前端切图实时同步 `document.title = "<文件名> · <N> / <M>"`。
- **`R2-W1`** (`accepted`): 已核对 `apps/im-server/src/main.ts` 与 `apps/im-server/src/server.ts:793`，将 `design.md`（「Runbook for Reviewer」表第 1 行）修正为真实可执行命令 `mkdir -p /tmp/nano-1154-e2e && pnpm --dir src/IM/frontend build && IM_FRONTEND_DIST_DIR=$PWD/src/IM/frontend/dist pnpm --dir apps/im-server exec tsx src/main.ts serve --host 127.0.0.1 --port 19154 --db /tmp/nano-1154-e2e/im.db`。

## Round 3

### Metadata

- **Reviewer**: independent Gate 2 design reviewer (`change-design-reviewer`)
- **Target**: `docs/changes/feat-1154-chat-image-window/design.md`（「五端对齐矩阵」、「关键决策 #1」、「Runbook for Reviewer」）on branch `unit/feat-1154-chat-image-window`
- **review_mode**: `closure`
- **mode_reason**: 本轮仅针对 Round 2 遗留的 `R2-C1` 与 `R2-W1` 做局部收口，无新增需求、架构边界、共享契约或 delta-spec 变动；按规范采用 `closure` 模式核实历史问题闭环。
- **started_at**: `2026-12-25T01:41:00+09:00`
- **completed_at**: `2026-12-25T01:43:00+09:00`
- **duration**: `~2m`

### Verdict

**Approved** — `0 CRITICAL` / `0 WARNING`

### Coverage 与证据

- **未受影响基线**：`retained_from: Round 1 & Round 2`（全部 R1 问题闭环、Light Native Studio v3 视觉定稿与原型、delta-spec `specs/im/{web-chat-ux,desktop-client}.md`、五端对齐矩阵与 M1 退出标准）。
- **本轮核验**：
  - 对照 `apps/desktop/Cargo.lock`（`tauri 2.12.7`）、`apps/desktop/Cargo.toml`（已启用 `objc2-app-kit` `NSEvent`/`NSWindow` features）、`packages/product-contracts/src/desktop-local-wire.ts:205`（`platform: z.enum(['darwin-arm64','win32-x64'])`）、`apps/im-server/src/main.ts:104-130` 与 `apps/im-server/src/server.ts:793` 核实两处修订全部闭环。
  - 实施阶段无会让下游实质走偏的未决设计问题，允许进入实施。

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮证据 | 状态 |
|---|---|---|---|
| `R2-C1` | `accepted` | `design.md`（「五端对齐矩阵」、「关键决策 #1」）已明确 macOS 在不开放 Tauri IPC 的前提下复用 AppKit `NSEvent::addLocalMonitorForEventsMatchingMask_handler(NSEventMask::LeftMouseDown, ...)`（限定 `image-viewer` `NSWindow`、顶部 `38pt` 且位于左侧 `76pt` 交通灯右侧，单击 `performWindowDragWithEvent:`、双击 `performZoom:`）；Windows 端隐藏前端 38px 顶栏防双顶栏，且两端 `WebviewWindowBuilder` 统一通过 `.on_document_title_changed(|window, title| { let _ = window.set_title(&title); })` 同步 `document.title`（`文件名 · N / M`）。 | `closed` |
| `R2-W1` | `accepted` | `design.md`（「Runbook for Reviewer」表第 1 行）已修正为 `mkdir -p /tmp/nano-1154-e2e && pnpm --dir src/IM/frontend build && IM_FRONTEND_DIST_DIR=$PWD/src/IM/frontend/dist pnpm --dir apps/im-server exec tsx src/main.ts serve --host 127.0.0.1 --port 19154 --db /tmp/nano-1154-e2e/im.db`，与 `apps/im-server/src/main.ts` 及 `server.ts:793` 完全一致。 | `closed` |

### Issues

无。

### Recommendations

- **`R3-R1`**: `design.md` 提及的平台判断字面量 `platform === "win32"` 在本仓实际契约 `packages/product-contracts/src/desktop-local-wire.ts:205` 中枚举值为 `'darwin-arm64' | 'win32-x64'`（参见 `src/IM/frontend/src/desktop/desktop-context.ts:215` `getDesktopPlatform() === "win32-x64"`）；实施时直接复用 `getDesktopPlatform() === "win32-x64"`（`tsc -b` 亦会强制类型校验），不阻断 Gate 2。
