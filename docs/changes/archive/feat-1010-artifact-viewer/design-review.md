# feat-1010 Design Review

## Round 1

- **Reviewer**: independent `change-design-reviewer` subagent
- **Target**: `docs/changes/feat-1010-artifact-viewer/design.md`（对齐 `spec.md` v1，worktree `/Users/czj/Repos/nano-multiagent/.worktrees/feat-1010-artifact-viewer`）
- **review_mode**: `full`
- **mode_reason**: Gate 2 首次独立审查，全量核对现状断言、需求覆盖、接口/数据流闭合、安全边界、五端对齐矩阵、审查安排、delta-spec、Runbook、Milestones 与架构复用判断。
- **started_at**: `2026-12-18T02:45:15+09:00`
- **completed_at**: `2026-12-18T02:51:30+09:00`
- **duration**: `6m 15s`

### Verdict

**Changes Requested** — `2 CRITICAL / 4 WARNING`

整体方向、架构边界（不碰 DSH 运行时、统一四类 `ArtifactSource`、复用 `HtmlPreviewFrame` / `attachment-preview.ts` / `katex` / `ResolveWorkspace`）、五端对齐矩阵与审查安排（含关键旅程录屏）设计扎实；但在 Desktop HTTP 契约代码生成与 query 校验、非服务端 HTML（代码块与本地挑选文件）沙箱渲染、既有 canonical spec 冲突条款、宽屏/开话题宽度预算、`WORKSPACE_AUTHORIZE` 失败语义与 `MessagePane` 草稿/上传桥接以及 Runbook 启动命令上存在会导致下游编译/运行受阻或回归误判的未闭环问题，修订后即可复审放行。

### Coverage 与证据

1. **生产组装落点与现状断言**：
   - 已核实 `src/IM/frontend/src/features/chat/chat-workspace-page.tsx`（L2373-2558：`MessagePane` 与 `ConversationTasksPanel` 并列在 `.chat-workspace`）、`message-pane.tsx`（L495-509 `draftSeed` 覆盖写、L1577-1699 顶栏与 `Escape` 处理、L1919-2010 `ChatComposer` 与 `ThreadColumn`、L2849-2970 `MarkdownCodeBlock` 与链接路由）、`attachment-chip.tsx`、`attachment-preview.ts`、`attachment-preview-modal.tsx`、`html-preview-frame.tsx`、`html-preview-bridge.ts`、`message-image.tsx`、`message-video.tsx`、`desktop/workspace-path-actions.tsx`、`desktop/desktop-api.ts`、`styles/global.css`（L928-949 `.chat-sidebar: 300px`、L1377-1392 `.chat-thread-column: min(440px, 46%)`、L5014 主导航 `64px`）及 `package.json`（确认已装 `katex` `0.16.47`、`react-markdown`、`remark-gfm`）。
   - 已核实 `packages/product-contracts/src/desktop-http.ts`、`desktop-local-wire.ts`、`im-media-http.ts`、`attachment-media.ts`、`scripts/generate-desktop-http.ts`、`scripts/render-desktop-local.ts`、`scripts/contract-inventory/{desktop-http,http-query,http-boundary,window-bridge}.ts`、`apps/node/src/local-admin.ts`（L1256-1311 `resolveLocalWorkspaceTarget`）、`apps/desktop/src/host_server.rs`（L118-153 `HostSharedState`、L773-794 `checked_json_response`、L3229-3322 `handle_workspace_open`、L4259-4373 `verify_html_preview_origin_guard` 及 `trajectory_tickets` 全部 5 处清理点含 `apps/desktop/src/lan.rs:570`）。
   - **发现缺口**：见 `R1-C1`、`R1-C2`、`R1-W2`、`R1-W3`。
2. **需求覆盖与接口/数据流闭合**：
   - `spec.md` 的 5 大 Requirement（并行分栏/多标签/全宽/抽屉、多入口与多格式安全渲染、Desktop 本机预览与变更检测、主动打开本地文件与引用回聊、账号/会话隔离与失权回收）主干均在 `design.md` 中有对应设计。
   - **发现缺口**：`inline_snippet` 与 `local_file` 的 HTML 沙箱渲染与外链桥接路径未闭合（`R1-C2`）；`workspaceFileRead`/`workspaceHtmlPreview` 的非 JSON 路由与桥接 query 契约未闭合（`R1-C1`）；`MessagePane` 非破坏性追加草稿与本地文件加入上传队列的桥接未闭合（`R1-W3`）。
3. **五端对齐矩阵**：
   - 使用 `scripts/docs_check.py:parse_platform_parity_matrix` 实测解析 `design.md` `## 五端对齐矩阵`：`rows = ['Web', 'Desktop (macOS)', 'Desktop (Windows)', 'iOS', 'Node (macOS / Windows / Linux)']`，`problems = []`。
   - 对照 `scripts/check_platform_parity.py` 与 `scripts/ci_change_scope.py:JOURNEYS`：Web/Desktop(macOS)/Desktop(Windows)/Node 声明 `native-sync` 且均对应真实源码改动目录，iOS 声明 `platform-exempt` 理由充分且未触及 `JOURNEYS` 或 iOS 消费的共享 IM 协议，**通过**。
4. **本次审查安排、原型边界与录屏计划**：
   - 审查安排覆盖 `change-code-review`（组 1）及 `frontend-experience-review` + `product-journey-review`（组 2，共享隔离实栈现场与真实浏览器截图），符合本仓高可见 UI 变更门禁；本次不改模型 Prompt / 工具协议 / 随包内置 Skill，无需 `agent-context-review`。
   - 关键旅程录屏计划完整且与可见旅程相称；用户已授权夜间自主端到端实现，未生成 `prototype.html` 不构成阻断，但视觉布局的宽度预算需按实际 CSS 修正（`R1-W2`）。
5. **契约层增量 (delta-spec)**：
   - 已核对 `docs/specs/im/web-chat-ux.md`（L507, L646-660, L1231-1242）、`docs/specs/im/desktop-client.md`（L153-170, L247-267）与 `docs/specs/im/spec.md`（L25）。
   - **发现缺口**：3 处与既有 canonical spec 条款未消解冲突 + 1 处索引计数同步遗漏（`R1-W1`）。
6. **Runbook for Reviewer 与 Milestones**：
   - 已核对 `scripts/e2e-up.sh:122-156`，发现 Runbook 中 `./scripts/e2e-up.sh --im-only` 为不存在的参数（`R1-W4`）；M1 范围与退出标准清晰但需吸收上述修订。
7. **架构与复用判断**：
   - 职责划分合理：`packages/product-contracts` 持回环/本地管理契约、`apps/node` 持工作区 `realpath` 归属校验、`apps/desktop` 持受限字节流直读与本机 HTML 沙箱代理、`src/IM/frontend` 持统一四源 Artifact 状态与渲染管线。
   - 复用 `HtmlPreviewFrame`、`attachment-preview.ts`、`FileTypeBadge`、`katex`、`react-markdown`、零重型 WASM/Monaco 依赖的取舍清晰且维护代价低；未引入越界依赖或第二套 Agent Loop。

### 历史问题闭环

无（Round 1 首审）。

### Issues

#### `R1-C1` [CRITICAL] Desktop HTTP 非 JSON 路由契约与代码生成冲突，且缺失 `HtmlPreviewFrame` 必需的桥接查询参数

- **位置**：`design.md` `## 现状分析`（L21）、`## 接口与数据流 §1`（L126-135）
- **证据**：
  1. `packages/product-contracts/src/desktop-http.ts:26-34` 规定：`route()` 在 TypeScript 类型层显式禁止 `/desktop/v1/*` 路径（`P extends '/desktop/v1/${string}' ? never : P`），而 `jsonRoute()` 强制绑定 Zod 响应 schema；`scripts/generate-desktop-http.ts:45-49` 会为所有 `jsonRoute` 自动包裹 `.layer(axum::middleware::map_response(|response| checked_json_response(response, ...)))`，`apps/desktop/src/host_server.rs:773-794` 会对成功响应执行 `serde_json::from_slice`，将任何非 JSON 响应改写为 `500 Invalid Desktop operation response`。设计把返回原始字节流的 `POST /desktop/v1/workspace/file-read`（`workspaceFileRead`）和返回 HTML 字节流的 `GET /desktop/v1/workspace/html-preview`（`workspaceHtmlPreview`）声明为 `/desktop/v1/*`，却未说明如何扩展 `desktop-http.ts` / `generate-desktop-http.ts` 以支持非 JSON 响应（例如新增不带 `response` 校验的 `rawRoute` 或将非 JSON 路由置于 `/desktop/workspace/...`）。
  2. `src/IM/frontend/src/features/chat/attachments/html-preview-bridge.ts:244-253` 的 `buildFramedSrc()` 会向每个 `HtmlPreviewFrame` 的 `previewUrl` 自动附加 `bridge_nonce` 与 `bridge_parent_origin` 查询参数；`scripts/generate-desktop-http.ts:138-166` 会为 `desktopQueries` 中的条目生成带 `#[serde(deny_unknown_fields)]` 的 Rust Query struct（未登记路由则直接 400 拒绝任何 query），且 `scripts/contract-inventory/http-query.ts:56-68` 校验 Rust handler 精确提取对应生成的 Query 类型。`design.md:134` 仅声明 `?preview_token=...`，未将 `bridge_nonce`、`bridge_parent_origin` 纳入 `desktopQueries.workspaceHtmlPreview`。
- **未修后果**：实施阶段无法通过 `pnpm run check:client-contracts` / `pnpm run inventory:contracts`；按现有 `jsonRoute` 挂接将导致 `workspaceFileRead` 与 `workspaceHtmlPreview` 恒返 500，缺少 `bridge_nonce`/`bridge_parent_origin` 声明将导致所有本机 HTML 预览 iframe 请求被 Axum 400 拒绝。
- **修订要求**：
  - 在 `## 接口与数据流 §1` 明确非 JSON Desktop 路由在 `packages/product-contracts/src/desktop-http.ts` 与 `scripts/generate-desktop-http.ts` 中的声明与挂载机制（如新增 `rawRoute` 用于 `/desktop/v1/*` 原始字节流/HTML 端点且不挂载 `checked_json_response`，并确认 `desktopRequest` 类型支持）。
  - 明确 `desktopQueries.workspaceHtmlPreview = { required: ['preview_token'], optional: ['bridge_nonce', 'bridge_parent_origin'] }` 及 Rust handler 提取 `Query<WorkspaceHtmlPreviewQuery>`；并写明与 `apps/im-server/src/html-preview-bridge.ts` 一致的 CSP 头（含 `default-src 'none'; sandbox allow-scripts; ... connect-src 'none'; frame-ancestors 'self'`）、UTF-16 BOM 跳过与 `<meta http-equiv="Content-Security-Policy">` 前置注入策略。

#### `R1-C2` [CRITICAL] `inline_snippet` 与 `local_file` 的 HTML 沙箱渲染与外链桥接路径未闭合

- **位置**：`design.md` `## 关键决策 #2/#3`（L99-107）、`## 接口与数据流 §2`（L137-196）；对应 `spec.md`（L17, L70, L82, L115-116）
- **证据**：
  - `spec.md` 明确要求消息内 HTML 代码块（`inline_snippet`）和用户主动挑选的本地 `.html` 文件（`local_file`）在右侧工作台严格隔离沙箱内渲染预览、支持源码切换并按现有安全方式打开合法外链。
  - `design.md:185-193` 仅闭合了 IM 服务端 `htmlPreviewUrl` 与 Desktop 宿主 `workspace/html-preview` 两条 URL 渲染链路，对 `inline_snippet` / `local_file` 仅简写“直接解析内存文本或本地 File ObjectURL”。
  - 核实 `src/IM/frontend/src/features/chat/attachments/html-preview-frame.tsx` 与 `html-preview-bridge.ts:244-253`：`HtmlPreviewFrame` 仅支持 `previewUrl`，其 `buildFramedSrc` 对传入 URL 执行 `new URL(previewUrl, window.location.origin)` 并返回 `${url.pathname}${url.search}`，传入 `blob:` URL 会直接破坏 `blob:` scheme；若改用裸 `<iframe srcDoc>` 而不注入严格 CSP `<meta>` 及适配 `about:srcdoc`（无 `location.search`）的外链桥接脚本，则既缺失 `connect-src 'none'` 等纵深网络隔离，也会使沙箱内所有外链点击失效。
- **未修后果**：下游实现可能误用不安全的 `sandbox` 标志（如 `allow-popups`/`allow-same-origin`）、传入失效 `blob:` URL，或让 HTML 代码块与本地 HTML 文件预览/外链无法兑现 `spec.md` 安全与体验要求。
- **修订要求**：在 `## 关键决策` 与 `## 接口与数据流 §2` 明确 `inline_snippet` 与 `local_file` HTML 的安全渲染机制：扩展 `HtmlPreviewFrame` 支持受控 `srcDoc` 模式（仍强制 `sandbox="allow-scripts"` + `referrerPolicy="no-referrer"`，严禁 `allow-same-origin`/`allow-top-navigation`/`allow-forms`/`allow-popups`），在文档注入纵深 CSP `<meta http-equiv="Content-Security-Policy" ...>`（含 `default-src 'none'`、`connect-src 'none'`、`object-src 'none'`、`form-action 'none'`、`worker-src 'none'`）与直接内联 `nonce`/`parentOrigin` 的同协议外链坐标上报桥接（共用父页热点校验与失败兜底），并明确 `local_file` HTML 同样受 10 MiB 预览上限保护。

#### `R1-W1` [WARNING] `## 契约层增量 (delta-spec)` 与既有 canonical specs 存在未消解冲突及计数更新遗漏

- **位置**：`design.md` `## 契约层增量 (delta-spec)`（L217-225）
- **证据**：
  1. `docs/specs/im/web-chat-ux.md:648` 既有 Requirement `Web IM 支持 HTML 附件端内安全沙箱预览、源码切换与外链安全打开` 明确写有「`.svg`/`.svgz`/`.xhtml`/`.mhtml` 仍保持仅下载」。`feat-1010` 将 `.svg` 升级为右侧工作台安全静态 `<img src="blob:...">` + XML 源码预览，但 `design.md:221` 的 `MODIFIED` 说明未更新该条款（也未明确 `attachment-preview.ts` 如何保持 `DENIED_HTML_PREVIEW_EXTENSIONS` 拦截 `.svg` 进入 HTML 沙箱，同时在 Artifact 类型分类层支持 `.svg` 静态图+XML 源码、保持 `.svgz`/`.xhtml`/`.mhtml` 仅下载）。
  2. `docs/specs/im/web-chat-ux.md:1231-1242` 既有 Requirement `Web 与桌面端支持聊天视频待发预览、内联流式播放与剧场弹窗观看` 写有「点击放大可在深色剧场弹窗观看」，而 `design.md:61, 202` 将 `MessageVideo` 纳入 Artifact 面板，却未在 delta-spec 中明确是否 `MODIFIED` 该条款（如宽屏放大动作升级为右侧并行面板播放、无 Provider 回退剧场弹窗，或两者并存）。
  3. `docs/specs/im/desktop-client.md:255` 既有 Requirement `Desktop 主窗口内当前已连接 IM 站内链接在应用内打开并保留真实分享地址` 写有「若触发点位于附件 Markdown 预览弹窗内，导航前先关闭该预览弹窗」，升级为宽屏并列工作台后未在 delta-spec 明确宽屏面板 vs 窄屏抽屉下点击站内链接的行为边界。
  4. `docs/specs/im/spec.md:25` `Canonical Areas` 表记录了 `Web Chat UX` 的 Requirement 精确计数（当前 `61`），新增 `ADDED` Requirement 后须同步更新为 `62`，否则 `scripts/docs_check.py` 的 `SPEC_REQUIREMENT_COUNT` 检查会失败。
- **未修后果**：归并后 canonical specs 自相矛盾；实施后审查可能把 `.svg` 预览、`MessageVideo` 放大或 Markdown 站内导航行为误判为回归；`docs_check.py` 计数校验报错。
- **修订要求**：在 `## 契约层增量 (delta-spec)` 补齐上述 4 处精确说明，确保新规则与既有条款无冲突且包含 `docs/specs/im/spec.md` 索引计数同步。

#### `R1-W2` [WARNING] 宽屏断点（`1024px`）与 `ThreadColumn` 共存（`1320px`）宽度预算与现有 CSS 固定列宽冲突，会产生横向溢出

- **位置**：`design.md` `## 关键决策 #1`（L94-97）、`## 风险与回退 #3`（L232-233）
- **证据**：
  - 实查 `src/IM/frontend/src/styles/global.css`：左侧全局导航栏宽 `64px`（L5014），`.chat-sidebar` 宽 `300px`（L940），左侧固定合计 `364px`。
  - 在 `1024px` 宽屏边界，主内容可用宽度仅 `1024 - 364 = 660px`，无法满足 `design.md:95` 声称的「聊天主区 `≥ 360px` + Artifact 面板 `≥ 340px`」（合计 `700px`，直接溢出 `40px`）。
  - 在开话题态（`.chat-thread-column` 占 `min(440px, 46%)`，`global.css:1383`）下，`1320px` 视口扣除 `364px` 左栏与 `340px` 面板后 `MessagePane` 仅余 `616px`，`ThreadColumn` 占 `283px`，主聊天列仅剩 `333px`（低于 `360px`）。
- **未修后果**：在 `1024px–1063px` 及开话题态 `1320px–1380px` 视口下发生横向溢出或聊天主区挤压变形，违背 `spec.md:49, 60`。
- **修订要求**：基于左栏实测 `364px` 重新校准并明确响应预算（例如：`1024px–1180px` 打开右侧面板时适度收窄 `.chat-sidebar` 至 `240px–260px` 或采用动态容器宽度夹紧如聊天 `≥ 320px` + 面板 `≥ 320px` 满足 `640px <= 660px`；开话题态按 `MessagePane` 实际可用宽度或将抽屉切换阈值提高至 `1400px` 以上），保证全宽屏区间严格零横向溢出。

#### `R1-W3` [WARNING] Desktop 本机直读授权失败语义、ticket 清理清单与 `MessagePane` 草稿/上传桥接缺口

- **位置**：`design.md` `## 现状分析`（L25, L34）、`## 关键决策 #3/#5`（L104-107, L114）、`## 接口与数据流`（L126-135, L173-196）
- **证据**：
  1. `apps/desktop/src/host_server.rs:3251-3274` 既有 `handle_workspace_open` 用 `if let Ok(auth_res) = ...` 处理 `WORKSPACE_AUTHORIZE`，网络错误或 5xx 时会静默继续执行（fail-open）。新增的 `workspaceFileMeta` / `workspaceFileRead` 会直接把本机磁盘字节返回 WebView，若沿用 fail-open 逻辑，在 IM 异常/瞬断期间可能绕过 Agent 删除/撤权校验；同时现有 `trajectory_tickets` 在 `host_server.rs:1383, 1884, 1958, 3843` 与 `apps/desktop/src/lan.rs:570` 共 5 处清理，`design.md` 仅笼统提及“切服或退登”，漏掉了 `lan::commit` 与工作区管理切换点，且未明确 Rust 读盘前二次 `canonicalize` + `is_file()` 防目录误读与 symlink TOCTOU。
  2. `src/IM/frontend/src/features/chat/components/message-pane.tsx:495-509` 的 `draftSeed` 会**覆盖**已有 `draft` 并清空 `draftMentions` 与 `draftTaskLinks`，不能直接用于 `spec.md:121` 要求的「保留已有草稿并追加引用」；且将本地 `File` 加入待发附件队列的 `handleAdd` 封装在 `MessagePane` 内部，未暴露给同级组件 `ArtifactPanel`；同时 `im:conversation-invalidated` 需按事件 `detail` 清理对应会话（含当前处于后台的已保存标签集）并释放其全部 `blob:` URL。
- **未修后果**：(1) Desktop 本机文件读取存在授权 fail-open、目录读取异常或 LAN/工作区切换后 HTML 预览 ticket 残留风险；(2) 前端若误接 `draftSeed` 会破坏用户已有草稿与 `@提及`/任务标签，或缺少向 `ChatComposer` 注入本地 `File` 的受控通道。
- **修订要求**：
  - 在 `## 接口与数据流 §1` 明确 `workspaceFileMeta`/`workspaceFileRead` 对 `WORKSPACE_AUTHORIZE` 实行 **fail-closed**，对目录在 `file-meta` 返回 `is_directory: true` 而在 `file-read`/`html-preview` 明确拒绝（400/422），Rust 读盘前二次校验 `canonicalize` containment 与 `is_file()`，并列出 `workspace_html_tickets` 与 `trajectory_tickets` 对齐的全部 5 处清理点（含 `lan::commit`）。
  - 在 `## 接口与数据流 §2` 明确 `MessagePane` 向 `ArtifactWorkspaceProvider` 提供的非破坏性引用追加与本地文件附加桥接契约（保留 `draftMentions`/`draftTaskLinks`/`replyTo`/`pending`/`uploads`，只读/解散会话隐藏写入动作）及 `im:conversation-invalidated` 对前后台会话标签与 `blob:` URL 的清理策略。

#### `R1-W4` [WARNING] `## Runbook for Reviewer` 使用不存在的 `--im-only` 参数，且遗漏 `inventory:contracts` 校验

- **位置**：`design.md` `## Runbook for Reviewer`（L240-248）、`## 本次审查安排`（L215）
- **证据**：
  - 实查 `scripts/e2e-up.sh:122-156`：支持的参数仅为 `--wt`、`--main-config`、`--profile {default|daily|feishu}`、`--feishu`、`--preview-url`、`--resume`、`--vite`、`--feishu-env`，**不存在 `--im-only`**；执行 `./scripts/e2e-up.sh --im-only` 会立即报错 `unknown arg: --im-only`（exit 2）。
  - 本 unit 修改了 `packages/product-contracts/src/desktop-http.ts`、`desktop-local-wire.ts`、`apps/desktop/src/host_server.rs` 与 `src/IM/frontend/src/`，CI 必跑的 `pnpm run inventory:contracts`（含 `compareDesktopHttpRoutes`、`compareHttpQuerySources`、`findFetchBypasses`）未列入 `Review 驱动方式`。
  - 健康检查与录屏路径建议分别对齐 `.e2e-ports.env`（`source .e2e-ports.env && curl -fsS "$IM_URL/health"`）及 `docs/development/journey-recording.md:76` 的 `~/.cache/nano-evidence/journeys/feat-1010/`。
- **未修后果**：独立 reviewer 按 Runbook 启动隔离环境第一步即失败；本地验证若漏跑 `inventory:contracts` 将在远端 CI 返工。
- **修订要求**：将 Runbook 启动命令修正为 `./scripts/e2e-up.sh`（或 `./scripts/e2e-up.sh --profile daily`，配合 `source .e2e-ports.env && curl -fsS "$IM_URL/health"`），在 `Review 驱动方式` 增补 `pnpm run inventory:contracts`，并将录屏保存目录明确为 `~/.cache/nano-evidence/journeys/feat-1010/`。

### Recommendations

- **`R1-R1`（Desktop 聚焦变更检测节流）**：`window focus` / `visibilitychange` 触发 `workspaceFileMeta` 变更检测时，建议仅针对当前可见且激活的 `desktop_workspace` 标签并增加节流冷却（如 `>= 1500ms`），避免频繁切窗反复派生 Node `local-admin` 子进程。
- **`R1-R2`（KaTeX 渲染安全参数）**：复用 `katex` 渲染 Markdown 数学公式时，统一设置 `trust: false`、`throwOnError: false`、`strict: "ignore"`（对齐 `src/IM/frontend/src/features/chat/interactive/open-intelligent-ui/components/extra.tsx:171`），避免恶意 `\href{javascript:...}` 注入并确保 `katex/dist/katex.min.css` 生效。
- **`R1-R3`（遵循 `http-boundary.ts` 传输归口）**：`scripts/contract-inventory/http-boundary.ts` 禁止未登记的 shipped TS 文件直接调用全局 `fetch()`；新增 `src/IM/frontend/src/features/chat/artifacts/` 下的全部 HTTP 读取统一经 `authFetch` 与 `desktop-api.ts` 发起。
- **`R1-R4`（分阶段提交与自检）**：M1 跨契约、Node、Desktop Rust、前端与文档 5 处，建议实施时先闭环「契约 + Node + Desktop Rust（含 `check:client-contracts` / `inventory:contracts` / `cargo test`）」，再推进前端工作台与真实浏览器实栈验收。


### Author Resolutions (Round 1)

- `R1-C1`: Fixed in `design.md` `## 现状分析` / `## 关键决策 #3` / `## 接口与数据流 §1` — introduced `rawRoute` in `desktop-http.ts` + `scripts/generate-desktop-http.ts` for `/desktop/v1/*` non-JSON byte/HTML endpoints without `checked_json_response`, added `desktopQueries.workspaceHtmlPreview = { required: ['preview_token'], optional: ['bridge_nonce', 'bridge_parent_origin'] }` with exact `WorkspaceHtmlPreviewQuery` extraction, and aligned CSP/UTF-16 BOM/script injection with `apps/im-server/src/html-preview-bridge.ts`.
- `R1-C2`: Fixed in `design.md` `## 关键决策 #2` / `## 接口与数据流 §2` — specified `HtmlPreviewFrame` controlled `srcDoc` mode for `inline_snippet` and `local_file` HTML (strict `sandbox="allow-scripts"` + `referrerPolicy="no-referrer"`, injected CSP `<meta>` with `connect-src 'none'`, inline `nonce`/`parentOrigin` bridge reusing parent hotspot validator, and `10 MiB` cap for local HTML).
- `R1-W1`: Fixed in `design.md` `## 契约层增量 (delta-spec)` — reconciled `.svg` safe `<img>` + XML source vs `.svgz`/`.xhtml`/`.mhtml` download-only, aligned `MessageVideo` theater modal + side panel coexistence, aligned `desktop-client.md` Markdown preview in-app link click for wide split vs narrow drawer, and added `docs/specs/im/spec.md` `Web Chat UX` requirement count `61 -> 62`.
- `R1-W2`: Fixed in `design.md` `## 关键决策 #1` / `## 风险与回退 #3` — recalibrated responsive width budget against measured `364px` left chrome (`1024px–1199px` compacts `.chat-sidebar` to `236px` leaving `724px >= 360px + 340px`; open-thread inline docking requires `>= 1480px`, otherwise overlay drawer) guaranteeing zero horizontal overflow.
- `R1-W3`: Fixed in `design.md` `## 关键决策 #3/#5` / `## 接口与数据流 §1/#2` — enforced `WORKSPACE_AUTHORIZE` fail-closed, directory rejection in `file-read`/`html-preview`, pre-read `canonicalize` + `is_file()`, explicit 5-site `workspace_html_tickets` cleanup matching `trajectory_tickets` (including `lan::commit`), non-destructive `MessagePane` `appendQuote`/`attachFiles` bridge gated by `canWrite`, and active+background `im:conversation-invalidated` cleanup.
- `R1-W4`: Fixed in `design.md` `## Runbook for Reviewer` / `## 本次审查安排` / `## Milestones` — replaced nonexistent `--im-only` with `./scripts/e2e-up.sh` + `source .e2e-ports.env && curl -fsS "$IM_URL/health"`, added `pnpm run inventory:contracts`, and aligned recording path to `~/.cache/nano-evidence/journeys/feat-1010/`.
- Incorporated `R1-R1`..`R1-R4` (1500ms throttled focus freshness check, KaTeX `trust: false`, `http-boundary.ts` compliance via `authFetch`/`desktop-api.ts`, phased M1 execution).


## Round 2

- **Reviewer**: independent `change-design-reviewer` subagent（同 Round 1）
- **Target**: `docs/changes/feat-1010-artifact-viewer/design.md`（Round 1 修订版，对齐 `spec.md` v1）
- **review_mode**: `closure`
- **mode_reason**: 仅核实 Round 1 全部 6 项阻断问题（`R1-C1`、`R1-C2`、`R1-W1`–`R1-W4`）及 4 项建议的闭环修改，并复核修订引入的契约/布局/安全边界无回归；未变动部分沿用 Round 1 证据（`retained_from: Round 1`）。
- **started_at**: `2026-12-18T02:53:58+09:00`
- **completed_at**: `2026-12-18T02:55:10+09:00`
- **duration**: `1m 12s`

### Verdict

**Approved** — `0 CRITICAL / 0 WARNING`

Round 1 全部 2 项 CRITICAL 与 4 项 WARNING 均已在 `design.md` 中完整闭环并通过代码库与契约基线复核，无新引入问题，准予通过 Gate 2 进入实施阶段。

### Coverage 与证据

- **本轮重点复核**：`design.md` 全文修订点（`## 现状分析`、`## 关键决策 #1–#5`、`## 接口与数据流 §1–§2`、`## 本次审查安排`、`## 契约层增量 (delta-spec)`、`## 风险与回退`、`## Runbook for Reviewer`、`## Milestones`）。
- **契约与矩阵复验**：再次通过 `scripts/docs_check.py:parse_platform_parity_matrix` 验证更新后的 `design.md` `## 五端对齐矩阵`（5 平台精确匹配，`problems = []`）；核实 `rawRoute` 不带 `response` 字段可自然绕过 `scripts/generate-desktop-http.ts:45-49` 的 `checked_json_response` 包装且兼容 `desktopRequest` 类型重载与 `scripts/contract-inventory/desktop-http.ts`；核实宽屏宽度预算在 `1024px`（`64 + 236 = 300px`，余 `724px >= 360 + 340`）及开话题 `1480px`（`1480 - 364 - 360 = 756px`，`ThreadColumn` 占 `46% = 348px`，主聊天列剩 `408px >= 360px`）严格零溢出。
- **未变动部分**：`retained_from: Round 1`（整体四源抽象、零重型依赖架构、五端对齐矩阵处置与 `check_platform_parity.py` 映射、审查安排能力编组与不涉及 Agent Context/Skill 变更判断）。

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮复核证据 | 状态 |
|---|---|---|---|
| `R1-C1` | 新增 `rawRoute` 支持 `/desktop/v1/*` 非 JSON 端点，声明 `desktopQueries.workspaceHtmlPreview` 含 `bridge_nonce`/`bridge_parent_origin`，对齐 CSP 与桥接注入 | `design.md` L21, L116, L139-151 准确覆盖 `rawRoute`、`Query<WorkspaceHtmlPreviewQuery>` 与 `apps/im-server/src/html-preview-bridge.ts` 同款 CSP/UTF-16 跳过策略；对照 `scripts/generate-desktop-http.ts` 与 `scripts/contract-inventory/http-query.ts` 完全闭合 | **closed** |
| `R1-C2` | 为 `HtmlPreviewFrame` 新增受控 `srcDocHtml` 模式承载 `inline_snippet` 与 `local_file` HTML | `design.md` L33, L44, L109-112, L219 明确 `sandbox="allow-scripts"` + `referrerPolicy="no-referrer"` + 纵深 CSP `<meta>`（含 `connect-src 'none'`）+ 内联 `nonce`/`window.location.origin` 同协议外链桥接与 `10 MiB` 上限 | **closed** |
| `R1-W1` | 补齐 `.svg` vs `.svgz`/`.xhtml`/`.mhtml`、`MessageVideo`、`desktop-client.md` 站内链接与 `spec.md` 计数 `61 -> 62` 的 delta-spec | `design.md` L34, L43, L246-255 逐项精确对齐 `docs/specs/im/spec.md:25`、`web-chat-ux.md:648,1231` 与 `desktop-client.md:255`，消除规范冲突 | **closed** |
| `R1-W2` | 按左栏实测 `364px` 重算 `1024px–1199px`（侧栏收窄至 `236px`）与开话题（`< 1480px` 切抽屉）断点 | `design.md` L96-105, L263-264 算术与实际 `global.css`（`64px` + `300px`、`ThreadColumn 46%`）完全自洽，`1024px+` 严格零横向溢出 | **closed** |
| `R1-W3` | 明确 `WORKSPACE_AUTHORIZE` fail-closed、目录拒绝、读前二次 `canonicalize`、5 处 ticket 清理、`MessagePane` `appendQuote`/`attachFiles` 桥接与前后台失权清理 | `design.md` L25, L32, L35, L117-120, L126-128, L142-152, L190-198 逐项闭合，包含 `lan::commit` 与非破坏性保留 `draftMentions`/`draftTaskLinks` | **closed** |
| `R1-W4` | 修正 Runbook 为 `./scripts/e2e-up.sh` + `.e2e-ports.env` 健康检查，增补 `pnpm run inventory:contracts`，对齐录屏目录 | `design.md` L242, L273-287 已修正，与 `scripts/e2e-up.sh` 及 `docs/development/journey-recording.md:76` 一致 | **closed** |

（注：`R1-R1`–`R1-R4` 亦已全部吸收落实于 `design.md` L30, L36, L123-124, L295。）

### Issues

无（`0 CRITICAL / 0 WARNING`）。

### Recommendations

无。
