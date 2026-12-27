# Design Review: feat-1031-desktop-sidebar-workspace

## Round 1

### Metadata

- **reviewer_target**: `change-design-reviewer` (independent subagent `bf1bb158-18df-4140-8f7e-8f2c6bab741e`, acting with `frontend-experience-review` design-mode rubric)
- **review_mode**: `full`
- **mode_reason**: Gate 2 首轮审查（Round 1）；按 `change-design-reviewer` 规范执行全量审查，基于 `origin/develop`（`c073e9e5e18a04c20181b93fac5e6fb02e82e5f2`，含 `feat-1022`）及本机缓存 Cargo/Tauri 源码独立核实架构落点、平台 API、契约代码生成、delta-spec、交互原型与 Milestone 规划。
- **started_at**: `2026-12-20T22:50:38+09:00`
- **completed_at**: `2026-12-20T23:01:30+09:00`
- **duration**: `10m 52s`

### Verdict

**Issues Found** — `3 CRITICAL` / `4 WARNING` / `3 Recommendations`

核心方向成立（父 `Window` + `main-ui` 子 `Webview` + 原生子 WebView 池、零私有 Apple SPI、独立可轮换存储分区、快照防穿模、复用 `ArtifactPanel` 与 `portable-pty` 均为合理选型），但对照 `origin/develop` 真实代码、`wry 0.57.4` / `tauri 2.12.7` / `webview2-com 0.39.1` 实际源码、`desktop-http.ts` / `render-desktop-local.ts` 代码生成器以及 `prototype.html` 实机 Playwright 交互检查，发现 **3 项会直接导致实施阻塞、编译/CI 失败或验收断裂的 CRITICAL 问题** 与 **4 项需修订的 WARNING 问题**，需修订后复审再进入实施。

---

### Coverage 与证据

#### 1. 现状与产品组装入口核实（基于 `origin/develop` 与缓存 crate 源码）

- **Desktop 窗口与宿主装配**：已逐行核对 `origin/develop:apps/desktop/{Cargo.toml,Cargo.lock,tauri.conf.json}` 与 `apps/desktop/src/{lib.rs,tray.rs,host_server.rs,system_actions.rs,quit.rs,config.rs,local_im.rs}`：
  - `tray.rs` 确有 10 处 `get_webview_window(MAIN_WINDOW_LABEL)` 调用点，且 `tauri 2.12.7` 的 `Window` 具备 `add_child`（`feature = "unstable"`）、`ns_window`、`set_badge_count`、`prevent_overflow`、`set_min_size` 等全部窗口方法，`WebviewBuilder` 具备 `auto_resize`、`data_store_identifier`、`data_directory`、`with_environment`、`with_webview_configuration`；窗口重构路径可行。
  - **已查实缺口**：`wry 0.57.4` / `tauri 2.12.7` 源码揭示 macOS `WryNavigationDelegate` 缺失失败回调与 HTTP 状态码、`on_download` 缺失进度/取消句柄、`on_permission_request` 在 macOS 不支持 Geolocation/Notifications/DisplayCapture、`apps/desktop/Cargo.toml` 的 `windows = "0.61"` 与 `webview2-com 0.39.1` 的 `windows = "0.62"` 存在版本冲突（详见 `R1-C1`）；`host_server.rs` 实际统一会话清除/切号/移除空间钩子为 `clear_auth_session_for_origin`、`store_authenticated_session`（`principal_changed`）与 `handle_post_workspaces_manage`（详见 `R1-W2`）；`apps/desktop/src/lib.rs:659` 加载了 `Menu::default` 带来 macOS `Cmd+W` 冲突（详见 `R1-W3`）。
- **Desktop 回环契约与代码生成链路**：已核对 `origin/develop:packages/product-contracts/src/desktop-http.ts`、`scripts/generate-desktop-http.ts`、`scripts/render-desktop-local.ts`、`scripts/contract-inventory/{index.ts,desktop-http.ts,http-query.ts,native.ts,transport-owners.ts}`：
  - **已查实不兼容**：`render-desktop-local.ts` `validator()` 不支持 `z.record(...)` 与浮点 `z.number()`；`desktop-http.ts` / `http-query.ts` 不支持 `:tab_id` 路径参数且强校验 `desktopQueries` 与 `Query<desktop_http::*Query>`；接口表漏声明 `context_epoch` 入参（详见 `R1-C2`）。
- **前端组装入口与外链/浮层/多端门禁**：已核对 `origin/develop:src/IM/frontend/src/features/chat/{components/message-pane.tsx,components/conversation-sidebar.tsx,components/message-content-policy.ts,chat-workspace-page.tsx,artifacts/artifact-types.ts,artifacts/artifact-context.tsx,artifacts/artifact-panel.tsx,artifacts/artifact-content-view.tsx,interactive/interactive-card.tsx,attachments/html-preview-frame.tsx}`、`src/IM/frontend/src/desktop/{use-desktop-unsaved-form.tsx,use-desktop-local-agents.ts}`、`src/IM/frontend/src/features/settings/account/account-page.tsx` 及 `scripts/{docs_check.py,check_platform_parity.py,ci_change_scope.py,check_desktop_acceptance.py}`：
  - `message-pane.tsx:1881` 顶栏按钮、`chat-workspace-page.tsx:1277` 与 `desktopTasksOpen` 互斥、`account-page.tsx:470` `<DesktopHistorySettings />` 同级插入点均真实吻合；
  - **已查实缺口**：聊天外链右键在 `message-content-policy.ts:288` 放行原生 WebView 菜单（缺失「在系统浏览器打开」设计，见 `R1-W3`）；仓库存在 20+ 非 Radix `createPortal(..., document.body)` 浮层（见 `R1-W2`）；修改 `account-page.tsx` 会触发 `ci_change_scope.py` `JOURNEYS["account"]` 的 `account/iOS` 门禁（见 `R1-W4`）。

#### 2. 需求（7 Requirements / 22 Scenarios）与用户约束核对

- 总体覆盖：22 条用户场景中的核心链路、用户 Q1–Q10 全部拍板决定（T3 Code 式「打开面板」分层启动页、`⌘F` 一期内建、地址栏关键词搜索、本机终端默认 `cwd` 规则、弹窗与下载方案 B、`localhost` 放行与内部端口守卫、有界保活 + 重启惰性恢复、顶栏标准右侧边栏开关图标、Raft 式发声静音与左侧行发声标、窄栏单行地址栏、完整多标签栏、`⌘K` 保持全局聊天搜索不变、Web/iOS/目录树/SSH/V2 AI 联动非目标）均已进入方案与 delta-spec。
- **已查实需求缺口**：
  - `spec.md` Scenario 3.2（L166）要求的**下载「失败重试能力」**在 `design.md`（L162）与 `specs/im/desktop-client.md`（L67）中同时遗漏（见 `R1-C1`）；
  - `spec.md` Scenario 2.2（L118）要求的**聊天外链右键菜单「在系统浏览器打开」**无设计落点（见 `R1-W3`）；
  - `spec.md` Scenario 1.1/1.2/3.4 要求的新建标签快捷键（`⌘T`/`Ctrl+T`）与 `Ctrl+Shift+Tab` 未列入快捷键白名单，且 `main-ui` 右侧栏 DOM 获焦时的 `Cmd+W` 冲突未闭合（见 `R1-W3`）。
- **模型上下文影响核对**：确认本需求不新增/修改任何模型工具、Prompt、随包内置 Skill、记忆或 KV 缓存前缀，跳过 `agent-context-review` 的判断成立。

#### 3. 架构判断（职责边界、依赖方向与既有能力复用）

- **依赖方向合法性**：不触碰 `packages/dsh-integration`、`apps/node` DSH 执行循环或 `apps/im-server`；`apps/desktop` 仅借本地回环受控通道与主前端协作，符合 `AGENTS.md` 与 `SPEC.md` 架构红线。
- **职责归属与复用判断**：
  - 复用 `ArtifactPanel`、`system_actions.rs` 安全下载/定位模式、`useDesktopLocalAgentMap` 与 `/desktop/ws/work` 一次性票据模式方向正确；
  - 将全部外链收口至 `openDesktopWebLink`、将全部 Tauri `unstable` 子视图调用收口至 `sidebar_browser.rs` 边界清晰；
  - **可进一步复用的既有能力**：`apps/desktop/src/local_im.rs:55-162` 已实现 `WindowsJobObject`（`attach_kill_on_close_job`），终端应复用共享封装而非重复实现（见 `R1-R1`）；账号清场应复用 `host_server.rs` 既有 `clear_auth_session_for_origin` / `store_authenticated_session` / `handle_post_workspaces_manage` 生命周期单点，避免漏钩刷新失效与移除团队路径（见 `R1-W2`）。

#### 4. Delta-Spec 核对

- **锚点与计数核实（对照 `origin/develop`）**：
  - `specs/im/desktop-client.md` MODIFIED 锚点 `Desktop 主窗口内当前已连接 IM 站内链接在应用内打开并保留真实分享地址` 与 `origin/develop:docs/specs/im/desktop-client.md:249` 逐字匹配；原前 2 条 Scenario 完整保留，第 3 条在完整保留受保护资源端内鉴权、跨服/非应用路径无凭据与不静默切服边界的前提下叠加桌面聊天外链默认右侧打开规则；新增 4 条 Requirement，原 `21` → 更新后 `25` 精确无误。
  - `specs/im/web-chat-ux.md` MODIFIED 锚点 `Web IM 聊天支持右侧并行 Artifact 工作台与多格式文件查看` 与 `origin/develop:docs/specs/im/web-chat-ux.md:1250` 逐字匹配；原有 2 条 Scenario 完整保留，新增第 3 条声明共享多标签交互与普通 Web/移动端不暴露 Desktop 专属入口；计数维持 `66` 精确无误。
  - `specs/im/spec.md` `Canonical Areas` 计数与摘要同步准确。
  - `## 五端对齐矩阵` 经 `origin/develop:scripts/docs_check.py` `parse_platform_parity_matrix` 实测校验 `0` 错误。
- **Delta-Spec 缺陷**：`specs/im/desktop-client.md:67` 漏写 `spec.md:166` 要求的下载「失败重试」能力（归入 `R1-C1` 同步补齐）；第 4 条新增 Requirement 的「有界 LRU」可略微收窄为「有界活跃保活」避免锁定内部淘汰算法（见 `R1-R2`）。

#### 5. 前端原型独立走查与操作验证（用户明确委托 Gate 2 审阅）

- **已检查全部 8 张原图**：`/Users/czj/.cache/nano-evidence/feat-1031/prototype/{01-launcher-annotated,01-launcher-clean,02-browser-loaded-460,02b-browser-loaded-360-narrow,03-browser-empty-recent,04-browser-lazy-restore,05-terminal-active,06-conv-switch-auto-collapse-audio}.png`。
- **已用 Playwright Chromium 实机交互操作 `prototype.html`**（`1280×800`，覆盖 `460px` 与 `360px` 宽度，含启动页快捷键、360px 终端头/搜索/退出/防误关弹窗、场景 4 溢出菜单、场景 3 最近使用卡片与标签右键菜单）：
  - **肯定部分**：`460px` 与 `360px` 下浏览器的单行紧凑地址栏（`← → ↻ [v2.tauri.app ⧉ ↗]`）、`⌘F` 搜索条、混合标签最小可读宽度截断、以及切空会话自动收起 + 左侧会话行「发声中」标记整体层次清晰、Crewden 紫白视觉融合度好；
  - **实测发现的原型缺陷**：360px 终端副标题 `● 运行中（活跃子进程）` 折成 3 行向上溢出盖住标签栏、产品区内混入 `[模拟退出]` 与 4 个 `[演示 ...]` 按钮、空白浏览器标题泄露内部隐私过滤规则且缺失单条移除按钮、场景 4 溢出菜单数据错乱（`GitHub PR #816` 重复、`Bilibili` 消失）以及多项宣称可交互项未接通（详见 `R1-W1`）。

#### 6. 审查安排、录屏计划、Runbook 与 Milestone 核对

- **审查安排与录屏**：已正确选择 `change-code-review` + `product-journey-review` + `frontend-experience-review` 两大编组并规划 3 条隔离 macOS 原生客户端 H.264 MP4 关键旅程录屏，不以单测/Chromium 冒充原生实测；但漏记 `account/iOS` 关键场景复核表、桌面原生验收表漏列 `托盘` 与 `通知`，且 Runbook 路径/启动参数有笔误（见 `R1-W4`）。
- **Milestone 骨架与并行安全**：`M1-sidebar-shell/.gitkeep`、`M2-embedded-browser/.gitkeep`、`M3-local-terminal/.gitkeep` 已就位，原型 `must-match` 均已投影到退出标准；但 `M2` 与 `M3` 同属并行组 `G2` 存在直接文件冲突与验收前置依赖倒置（见 `R1-C3`）。

---

### 历史问题闭环

无（Round 1 首轮审查）。

---

### Issues

#### `R1-C1` [CRITICAL] macOS `WKWebView` / `wry 0.57.4` 与 Windows `WebView2` 关键原生能力契约未闭合（5 处源码实查阻断点）

- **具体位置**：
  - `design.md` `## 现状分析`（L12、L14）、`## 关键决策` §2（L116–L120）、`## 接口与数据流` §1（L158–L162）
  - `specs/im/desktop-client.md`（L67）
- **证据**（均核自本机 Cargo 缓存中与 `origin/develop:apps/desktop/Cargo.lock` 锁定的精确版本源码）：
  1. **macOS 不可达页面错误页 & HTTP 4xx/5xx 过滤缺失钩子**：实查 `wry-0.57.4/src/wkwebview/class/wry_navigation_delegate.rs`，`WryNavigationDelegate` 仅实现 `decidePolicyForNavigationAction:`、`decidePolicyForNavigationResponse:`、`didCommitNavigation:`、`didFinishNavigation:`、`didBecomeDownload:`、`webViewWebContentProcessDidTerminate:`，**未实现** `webView:didFailProvisionalNavigation:withError:` 与 `webView:didFailNavigation:withError:`，且不透传 `NSHTTPURLResponse.statusCode`。按当前设计仅挂 Tauri `WebviewBuilder` 回调时，macOS 打开未监听的 `http://localhost:9999` 或断网页面将静默白屏（违背 `spec.md:179`），且无法获知 HTTP 4xx/5xx 以过滤「最近使用」（`design.md:176`）；而若直接 `setNavigationDelegate` 覆盖却未持有并转发 `wry` 原委托，会破坏 `wry` 既有的 `on_navigation`/`on_page_load`/`pending_scripts`/下载链路。另：`tauri 2.12.7` 已提供应用级 `tauri::Builder::on_web_content_process_terminate`（`tauri-2.12.7/src/app.rs:1910`），崩溃自愈可直接复用而非重复造轮子。
  2. **双端下载进度、运行中取消与失败重试无法闭合**：实查 `wry-0.57.4/src/wkwebview/download.rs`（L47–L120）与 `wry-0.57.4/src/webview2/mod.rs`（L914–L975），Tauri `WebviewBuilder::on_download` 仅有 `Requested` / `Finished` 两态，**不暴露 `WKDownload` 或 `ICoreWebView2DownloadOperation` 句柄**（无法实现 `sidebarBrowserDownloadAction` 的 `action: 'cancel'`）、**无字节进度事件**，且 macOS `DownloadEvent::Finished` 固定返回 `path: None`。此外，`spec.md:166` 明确要求的下载**「失败重试能力」**在 `design.md:162`（仅 `reveal | cancel`）与 `specs/im/desktop-client.md:67` 中一并丢失。
  3. **macOS 敏感权限默认拒绝未覆盖地理位置 / 通知 / 屏幕共享**：实查 `wry-0.57.4/src/permissions.rs`（L18、L26）与 `wry-0.57.4/src/wkwebview/class/wry_web_view_ui_delegate.rs`（L155–L160），macOS `on_permission_request` 仅拦截 `Camera` 与 `Microphone`，明确注明 `Geolocation` 和 `Notifications` 在 macOS 不支持，`DisplayCapture` 也未处理。设计未给出 macOS 拦截这三类权限并触发顶部引导条的方案，网页调用 `navigator.geolocation` 将弹出不可控的 macOS 系统定位框或静默无提示，违背 `spec.md:171`。
  4. **macOS 隔离 `WKContentWorld` 与 `AudioContext` 存在模型矛盾，且未定义脚本→宿主通信通道**：`design.md:118` 计划用隔离 `WKContentWorld` 的全帧 `WKUserScript` 监听 `<audio>`/`<video>` 与 `AudioContext`。但在 WebKit 中，隔离 `WKContentWorld` 与页面 `pageWorld` 拥有独立 JS 全局作用域，无法拦截页面创建的 `window.AudioContext`；且设计未说明隔离世界通过 `WKUserContentController::addScriptMessageHandler:contentWorld:name:` 回传事件（发声、Favicon、`pointer_down`、权限拒绝）的机制，以及不依赖私有 `_setPageMuted:` 时 Web Audio 的静音策略与安全边界（严禁向 `pageWorld` 暴露特权消息处理器）。
  5. **`target="_blank"` vs OAuth 弹窗分流规则与 Windows `windows` crate 版本冲突未明**：设计未说明 `on_new_window(url, features)` 区分常规 `target="_blank"` 与 OAuth 登录小窗（含 `about:blank` 初始弹窗、`features.size()` / `opener` 判定、macOS `with_webview_configuration(features.opener().target_configuration)` 与 Windows `with_environment(features.opener().environment)` 共享存储及弹窗安全守卫继承）；同时实查 `origin/develop:apps/desktop/Cargo.toml` 使用 `windows = "0.61"`，而 `Cargo.lock` 中 `wry 0.57.4` 依赖的 `webview2-com 0.39.1` 依赖 `windows = "0.62"` / `windows-core = "0.62"`，直接混用 COM 接口在 Windows 上必然编译失败。
- **未修后果**：M2 实施阶段将在 macOS 不可达错误页、双端下载取消/进度/重试、macOS 定位/通知/录屏权限、Web Audio 发声/静音、OAuth 弹窗回传与 Windows COM 编译等 5 个核心处连环返工，甚至被迫绕回私有 SPI 或降级砍需求。
- **修订要求**：在 `design.md` 逐项写明这 5 处平台契约方案（macOS 转发型 `WKNavigationDelegate` + 自管 `WKDownloadDelegate`、Windows 直接接管 `ICoreWebView2_4::add_DownloadStarting` 且不双绑 `on_download`、补齐 `retry` 并同步回 `specs/im/desktop-client.md:67`、macOS Geolocation/Notifications/DisplayCapture 拒绝与上报、清晰区分隔离 `WKContentWorld` 与 `pageWorld` 安全边界及 `WKScriptMessageHandler`、OAuth 弹窗判定与 `with_webview_configuration`/`with_environment` 接线、以及 `windows` 升级对齐 `0.62`）。

---

#### `R1-C2` [CRITICAL] Desktop 本地回环契约与 `desktop-http.ts` / `render-desktop-local.ts` / `contract-inventory` 代码生成和守卫不兼容

- **具体位置**：
  - `design.md` `## 现状分析`（L17–L20）、`## 接口与数据流` §1（L150–L168）、`## Milestones` `M1-sidebar-shell`（L364）
- **证据**（核自 `origin/develop` 真实脚本源码）：
  1. **`validator()` 不支持 `z.record(...)` 与浮点 `z.number()`**：实查 `origin/develop:scripts/render-desktop-local.ts`（L15、L32–L75），生成的 Rust 响应校验器白名单不含 `propertyNames`（`z.record(z.string(), ...)` 抛出 `Unsupported propertyNames`），且 `switch (s.type)` 仅支持 `'integer'`，无 `'number'` 分支（浮点 `z.number()` 抛出 `Unhandled local wire schema`）。但 `design.md` L154 定义 `persisted_tabs: Record<convId, PersistedBrowserTab[]>`、L159 定义 `zoom?: number`（非整数），按设计写入 `desktop-http.ts` 运行 `scripts/generate-desktop-http.ts` 将立即报错失败。
  2. **`:tab_id` 路径参数与 `desktopQueries` 守卫不兼容**：实查 `origin/develop:packages/product-contracts/src/desktop-http.ts`（L250–L290）与 `scripts/contract-inventory/http-query.ts`（L48–L68），`desktopRequest`/`desktopQueryPath` 不支持 `:tab_id` 动态路径替换，`http-query.ts` 用 `op.path === url.pathname` 字面量匹配，且所有读取 query 的 Desktop 路由必须在 `desktopQueries` 登记并配合 Rust `Query<desktop_http::*Query>` 提取器。`design.md` 定义的 `GET /desktop/v1/sidebar/browser/snapshot/:tab_id?v=<seq>` 无法通过现有工具链，且全部 4 条带 query 的端点（`snapshot`、`sidebar-events`、`terminal`、`terminal/status`）均未登记 `desktopQueries`（`pnpm run inventory:contracts` 必然失败）。
  3. **`context_epoch` 声明与接口表脱节**：`design.md:150` 要求复现 `system_actions.rs` 的 `context_epoch` 校验以防切服/切号竞态，但 L154–L168 表格中所有变更操作均未在请求体声明 `context_epoch`（对比 `system_actions.rs:84-110`，`Save`/`Cancel`/`Action`/`Status` 均显式携带 `context_epoch: u64`）。此外，若 WS 升级 handler 落在 `sidebar_browser.rs`/`sidebar_terminal.rs` 而非 `host_server.rs`，需同步确认 `scripts/contract-inventory/transport-owners.ts` 登记范围。
- **未修后果**：M1 契约生成与 `pnpm run check:client-contracts` / `pnpm run inventory:contracts` 在第一步即无法通过，或迫使实施者临时魔改契约形状导致前后端与 M2/M3 漂移；缺少 `context_epoch` 则在切服/退登瞬间存在并发打开旧账号 WebView/PTY 的竞态漏洞。
- **修订要求**：① 将 `persisted_tabs` 改为数组结构 `conversations: Array<{ conversation_id, tabs }>`（与既有 `readHistoryState` 同构）、`zoom` 改为整数 `zoom_percent`（或显式将扩展 `scripts/render-desktop-local.ts` 纳入 M1 范围）；② 参照 `workspaceHtmlPreview` 将快照端点改为 `rawRoute('GET', '/desktop/v1/sidebar/browser/snapshot', 'none')` 配 `desktopQueries`（`required: ['tab_id', 'v']`），并为全部 4 条 query 路由补充 `desktopQueries` 声明；③ 为所有账号作用域写/控端点补齐 `context_epoch: number` 入参，并明确 Rust WS handler 所在文件与 `transport-owners.ts` 对应关系。

---

#### `R1-C3` [CRITICAL] Milestone 并行组 `G2` 存在直接文件冲突与验收依赖倒置（`M2` 与 `M3` 不可并行）

- **具体位置**：
  - `design.md` `## Milestones`（L360、L365–L366）
- **证据**：
  1. **表格范围直接文件碰撞**：`M2-embedded-browser` 与 `M3-local-terminal` 同处并行组 `G2`，但在表格「范围」列中两者同时修改 `apps/desktop/Cargo.toml`（连带 `apps/desktop/Cargo.lock`）、`apps/desktop/src/host_server.rs`、`apps/desktop/src/quit.rs`；此外 M3 新增 `sidebar_terminal.rs` 必改 `apps/desktop/src/lib.rs`（与 M2 冲突），且两者的前端视图 `SidebarBrowserView` 与 `SidebarTerminalView` 均需接入 `artifact-panel.tsx`（M1 未声明视图插件/插槽边界）。这与 L360 宣称的「互不冲突、落在独立后端模块与前端视图文件上」自相矛盾。
  2. **验收退出标准硬前置依赖 M2**：M3 的核心 reviewer 退出标准 `M3-R2`（「终端内 `⌘/Ctrl+点击` URL……直达当前会话右侧浏览器标签」）与 `M3-W4`（「并与 M2 联合完成退登/切号/切团队/失权端到端清场验收」）在 M2 未合入的并行分支上根本无法执行与通过；且 M2 重构了 `tray.rs` 主窗口结构，并行分支跑 M3 真机录屏所用主窗口壳体与终版不符，导致验收结果作废。
- **未修后果**：若编排器按 `G2` 并行派发 M2 与 M3，必然发生 `Cargo.toml`/`Cargo.lock`/`host_server.rs`/`quit.rs`/`lib.rs` 合并冲突，且 M3 无法闭环 `M3-R2`/`M3-W4`，造成重跑与返工。
- **修订要求**：将 Milestone 调整为清晰的串行依赖链 `M1-sidebar-shell` → `M2-embedded-browser` → `M3-local-terminal`（`G1` → `G2` → `G3`）；或若确要保留局部并行，须在 M1 抽离 `Cargo.toml` 依赖、模块桩、宿主/停机注册点与 `artifact-panel.tsx` 视图槽位，并新增独立的集成收尾 Milestone 承载 `M3-R2` 与联合清场/录屏验收。

---

#### `R1-W1` [WARNING] `prototype.html` 实测存在 `360px` 窄栏终端头折行溢出、产品区混入演示控件与实现文案、以及多处交互缺陷

- **具体位置**：
  - `docs/changes/feat-1031-desktop-sidebar-workspace/prototype.html`（L585–L591、L666、L718–L732、L840–L852、L1003–L1008、L1034–L1039、L1269–L1287）
  - `design.md` `## 前端原型`（L246、L276、L282–L290）
- **证据**（本轮审阅全部 8 张原图 + Playwright `1280×800` 实机操作 `prototype.html` 证实）：
  1. **`360px` 窄栏终端头严重折行并上溢覆盖标签栏**：`design.md` L246/L282 声称已验证 `360px` 下本机终端无拥挤错位，但原证据仅有 `460px` 截图（`05-terminal-active.png`）。本轮在 `360px` 实渲场景 5（运行态与退出态）看到：`.terminal-subheader` 固定 `height: 32px`，其中 `#terminal-running-pill`（`● 运行中（活跃子进程）`）折成 3 行并向上溢出盖住白色标签栏、向下侵入终端首行；退出态 `○ 已退出 (0)` 同样折成 2 行溢出。
  2. **演示控件混入产品区 + 内部规格文案泄露到产品标题**（违背 `prototype-and-runbook.md` 标准 #3/#5 与 "Let the UI speak for itself"）：
     - 终端产品头直接嵌入了演示按钮 `[模拟退出]`（L845，挤占约 65px 导致真实布局失真），网页产品区内嵌入 4 个 `[演示 ⌘F 页内搜索 / 演示网页下载完成 / 演示权限拒绝提示 / 演示崩溃自愈]`（L1035–L1038），关闭「标出本次新增」后仍留在产品区内；
     - 空白浏览器标题写着 `🕒 最近使用（已过滤失败页与含凭据参数链接）`（L1003），将内部过滤实现暴露给终端用户，且每张最近使用卡片缺失 `spec.md:133` 要求的单条移除（`×`）控件（实测 `.recent-card button` 为 `0`）。
  3. **多处交互逻辑错误与上下文缺失**（违背标准 #1/#2/#4）：
     - `toggleOverflowMenu()`（L1281）切片原始数组 `state.tabsByConv[state.conv]` 而非 `render()` 中前置激活标签后的 `orderedTabs`，实测在场景 4 激活 `GitHub PR #816` 后，可见标签栏为 `["Tauri 2 Docs", "GitHub PR #816"]`，溢出菜单却显示 `[">_ 终端 · nano-multiagent", "📄 design-review.md", "⚡ Personal Agent · Work", "🐙 GitHub PR #816"]`——激活标签重复出现、被挤出的 `Bilibili · 架构演示` 凭空消失；
     - `#demo-brief` 默认带 `is-hidden`，打开原型看不到判断决定；启动页无键盘监听（按 `B`/`T`/`F`/`W` 无响应）；右键菜单「关闭其他标签」「关闭右侧标签」仅 `hideMenus()` 无实际操作；终端搜索条 `#term-find-bar`（L848–L852）缺少 `↑`/`↓` 上下跳转按钮（与 `spec.md:188` 不符）；场景 1 未展示真实的「0 标签空白展开启动页」，且聊天顶栏缺少真实产品（`message-pane.tsx:1892`）相邻的 `ListTodo` 任务按钮参照。
- **未修后果**：原型已作为 M1/M2/M3 `must-match` 交付契约，若不修正 360px 终端头排版与产品区去噪，实施者会照抄出 360px 溢出、带内部实现文案的标题、无移除按钮的最近使用卡片或错乱的溢出菜单。
- **修订要求**：将所有模拟按钮迁出至外层深色演示顶栏；精简 `360px` 终端头为单行 `white-space: nowrap`（如紧凑状态点 + 短标签 + 路径省略号）并补全 `360px` 实渲截图；去掉「最近使用」括号内实现说明并补单条移除按钮；补全 `#term-find-bar` 的 `↑`/`↓` 按钮；修复 `toggleOverflowMenu` 数据源、接通启动页单键与右键菜单、默认展开或清晰呈现判断决定、补齐 0 标签启动页态与聊天顶栏任务图标背景参照。

---

#### `R1-W2` [WARNING] 账户/团队清理钩子覆盖不全、切团队与退登语义未区分、终端 `cwd` 校验与非 Radix 浮层检测未闭合

- **具体位置**：
  - `design.md` `## 现状分析`（L16、L42）、`## 关键决策` §3/§4（L122–L132）、`## 接口与数据流` §1/§2（L165、L173）
- **证据**（核自 `origin/develop:apps/desktop/src/host_server.rs` 与 `src/IM/frontend/src/`）：
  1. **清理钩子漏覆盖刷新失效与移除团队，且未区分「切团队」与「退登/换号」**：实查 `host_server.rs`，统一会话清除点是 `clear_auth_session_for_origin`（L4771，同时覆盖主动登出与 refresh 401/吊销），统一身份切换点是 `store_authenticated_session` 的 `principal_changed` 分支（L4695，同时覆盖 `login`/`register`/`setup`/`pair_redeem` 与刷新主体变更），移除已保存团队则是 `handle_post_workspaces_manage`（`action: "remove"`，L1802–L1820）。`design.md:16` 遗漏了 `clear_auth_session_for_origin`、`handle_im_auth_setup` 与 `handle_post_workspaces_manage(remove)`；更关键的是，设计未明确说明**切团队（`handle_put_server`）**应仅关闭当前团队活 WebView 与 PTY 进程并切换活动作用域、**保留**原团队持久化标签/最近使用/`partition_uuid`（切回团队时仍保留登录态与惰性恢复），只有**退登/切号/移除团队**才轮换并销毁分区与持久化状态。
  2. **终端 `cwd` 宿主侧二次校验通路与降级未写清**：`design.md:42` 称由 Rust 侧二次核实本机 Agent `workspace_root`，但未明确复用哪条既有机制（如 `handle_workspace_open` 中的 `WORKSPACE_AUTHORIZE` + `LocalAdminCommand::ResolveWorkspace` 还是读取本机节点连接配置），也未说明本机节点处于 `managed_stopped` 或 `workspace_root` 目录缺失时如何优雅回退到 `dirs::home_dir()`。
  3. **`OverlayOcclusionCoordinator` 浮层侦测未覆盖本仓 20+ 非 Radix `createPortal` 浮层**：`design.md:124` 仅提及「Radix 浮层与下拉菜单」，但实查 `origin/develop:src/IM/frontend/src/` 存在 20 余处直接调用 `createPortal(..., document.body)` 的自定义弹窗/名片/右键菜单（`IdentityCardPopover`、`AttachmentChip` 菜单、`DesktopWorkspaceSwitchDialog`、`LanPanel`、`NewGroupModal`、`Cmd+K` 等）。若不定义统一的 DOM `MutationObserver` + 角色/属性选择器与视口几何相交侦测机制，实施中极易遗漏既有浮层导致原生穿模。
- **未修后果**：切团队可能误删原团队第三方登录态、刷新失效或移除团队时残留旧账号 Cookie/恢复记录、节点停机时终端创建报 500 而非回退主目录、既有 `createPortal` 浮层弹出时被原生子 WebView 穿模遮挡。
- **修订要求**：将清场锚定到 `clear_auth_session_for_origin`、`store_authenticated_session(principal_changed)`、`handle_put_server`（仅关活实例、保持久化分区）与 `handle_post_workspaces_manage(remove)`（清理目标团队分区与状态）；写明 Rust 侧 `cwd` 校验复用路径与不存在/停机回退规则；明确 `OverlayOcclusionCoordinator` 的通用 `MutationObserver` + 几何相交检测策略（兼容 Radix 与所有 `createPortal` 浮层）叠加拖拽引用计数。

---

#### `R1-W3` [WARNING] 聊天外链右键菜单缺失设计落点，macOS `Menu::default` 的 `Cmd+W` 冲突与右侧栏双焦点快捷键边界未收口

- **具体位置**：
  - `design.md` `## 现状分析`（L27）、`## 关键决策` §6（L140–L144）、`## 风险与回退` §2（L329–L330）
- **证据**（核自 `origin/develop:src/IM/frontend/src/features/chat/components/message-content-policy.ts` 与 `apps/desktop/src/lib.rs`）：
  1. **聊天外链右键菜单缺失**：`spec.md:118` 与 `specs/im/desktop-client.md:28` 均要求聊天外部网页链接支持「通过右键菜单选择在系统浏览器打开」。但实查 `message-content-policy.ts:288–305`，`isNativeInteractiveTarget` 对 `<a>` 直接放行给原生 WebView 右键菜单（macOS 呈现英文/系统 `Open Link` / `Open Link in New Window`，Windows 呈现原生 `Open link in new window`），并无「在系统浏览器打开」或「在右侧工作台打开」菜单项；而 `design.md` 仅设计了右侧标签栏右键菜单，完全遗漏聊天/话题/卡片内外部链接的右键菜单设计。
  2. **macOS `Menu::default` `Cmd+W` 冲突与双焦点快捷键白名单不全**：实查 `origin/develop:apps/desktop/src/lib.rs:659`，macOS 应用菜单直接基于 `tauri::menu::Menu::default(&handle)`，内置 `Cmd+W` 关闭主窗口项。`design.md:330` 仅说明当焦点在**活动侧栏子 WebView** 时拦截白名单快捷键，未覆盖当焦点在 **`main-ui` DOM 右侧栏内部**（地址栏、空白浏览器、本机终端、文件/Work 标签或标签栏）按 `⌘W` 时 `Menu::default` 抢先消费导致整个主窗口被隐藏的问题；同时 L330 白名单漏列了 `spec.md:87,93` 与 `prototype.html:769` 使用的新建标签快捷键（`⌘T` / `Ctrl+T`）与 `Ctrl+Shift+Tab`。
- **未修后果**：用户右键聊天链接找不到明确的「在系统浏览器打开」入口；用户在右侧地址栏/空白页/终端按 `⌘W` 时会直接把整个 Crewden 主窗口关掉（隐藏至托盘），且在网页获焦时按 `⌘T`/`Ctrl+Shift+Tab` 失效。
- **修订要求**：补齐 Desktop 聊天/话题/卡片外部 `http(s)` 链接的统一轻量右键菜单设计（保留站内链接、受保护附件与选中文本既有行为）；补齐 macOS `Menu::default` `Cmd+W` 接管策略及 `main-ui` 右侧栏 DOM 焦点与子 WebView 焦点的双焦点快捷键路由表（纳入 `⌘T`/`Ctrl+T`、`Ctrl+Shift+Tab`）。

---

#### `R1-W4` [WARNING] 审查安排、CI 门禁映射与 Runbook 存在 3 处遗漏/笔误

- **具体位置**：
  - `design.md` `## 本次审查安排`（L309–L310）、`## Runbook for Reviewer`（L346）、`## Milestones`（L364、L366）
- **证据**（核自 `origin/develop:scripts/{ci_change_scope.py,check_platform_parity.py,check_desktop_acceptance.py}` 与 `apps/desktop/src/config.rs`）：
  1. **遗漏 `JOURNEYS["account"]` 关键场景复核门禁**：实查 `ci_change_scope.py:302–310` 与 `check_platform_parity.py:93–118`，修改 `src/IM/frontend/src/features/settings/account/account-page.tsx` 会命中 `account` 关键旅程，若不改 iOS 源码，CI 强制要求在 `review.md` 增加结构化 `| 场景/端 | 判断 | 测试 | 理由 |` 表并声明 `account/iOS | retained | src/IM/ios/UITests/LocalFirstLaunchUITests.swift | ...`，单靠五端矩阵的 `iOS: platform-exempt` 会直接报错 `[JOURNEY_MISSING] account/iOS`。
  2. **桌面原生验收范围漏列 `托盘` 与 `通知`**：`tray.rs` 重构父 `Window` + `main-ui` 子 `Webview` 直接影响托盘打开/隐藏/唤起主窗口及原生通知点击路由唤起；同时 macOS 拦截网页通知权限在代码中一旦出现 `Notification.requestPermission`，`check_desktop_acceptance.py:40` 会自动将其判为受影响的 `通知` 操作。`design.md:310` 组 B 遗漏了这两项独立申报。
  3. **Runbook 路径与启动参数有误**：`design.md:346` 健康检查写为 `$ISOLATED_ROOT/desktop/host-runtime-state.json`，而 `origin/develop:apps/desktop/src/config.rs:501` 的实际文件名是 `host-state.json`；启动命令也漏传 `--dev-repo-root "$PWD"`，会导致 debug 桌面程序无法加载本 worktree 最新构建的 `src/IM/frontend/dist` 与测试本机节点 Agent 工作目录。
- **未修后果**：实施阶段运行 `check_platform_parity.py` / `check_desktop_acceptance.py` 意外卡门禁，且独立 reviewer 按 Runbook 无法正常验证健康检查与新前端代码。
- **修订要求**：在审查安排与 M1/M3 退出标准中显式注明 `review.md` 补录 `account/iOS` `retained` 关键场景复核行；在组 B 桌面原生操作独立申报清单补充 `托盘` 与 `通知`；修正 Runbook 文件名为 `$ISOLATED_ROOT/desktop/host-state.json` 并在启动命令补齐 `--dev-repo-root "$PWD"`。

---

### Recommendations

- **`R1-R1`（复用既有 `WindowsJobObject`）**：`apps/desktop/src/local_im.rs:55–162` 已经实现 `WindowsJobObject` 与 `attach_kill_on_close_job`（基于直接 `kernel32` FFI）。建议抽取为 `apps/desktop/src/` 内部共享工具供 `local_im.rs` 与 `sidebar_terminal.rs` 复用，避免重复实现并减少 `Cargo.toml` 额外 `Win32_System_JobObjects` 特性依赖。
- **`R1-R2`（收窄 delta-spec 实现用词）**：`specs/im/desktop-client.md:88` 写道「实行有界 LRU 活跃保活」，建议收窄为面向消费者的「实行有界活跃保活（超限自动休眠较早不活跃标签并保留标题与地址）」，将具体 LRU 算法留在 `design.md` 中，避免若未来优化淘汰权重时被契约误判回归。
- **`R1-R3`（显式验证 Tauri 默认注入边界）**：实查 `tauri-2.12.7/src/manager/webview.rs:165`，Tauri 会向所有通过 `WebviewBuilder` 创建的外部 URL 子 WebView 注入 `window.isTauri` / `window.__TAURI_INTERNALS__`。尽管 `apps/desktop/src/lib.rs` 未注册任何 Tauri `invoke_handler` 且未授予外部源 capability（实际无宿主命令可调），建议在 `design.md` 安全边界段及 M2 验收测试中显式写明并验证第三方页面调用 `__TAURI_INTERNALS__` 零可调用命令面，防止后续有人新增 Tauri command 时意外暴露给侧栏第三方网页。


### Author Resolutions

- **`R1-C1` — `accepted`**：已核实 `wry 0.57.4` / `tauri 2.12.7` / `webview2-com 0.39.1` 源码与 `Cargo.lock`。已在 `design.md` `## 现状分析`、`## 关键决策` §2、`## 接口与数据流` §1 及 `M2-embedded-browser` 退出标准逐项闭合全部 5 点：① macOS 改用强持有原委托的转发型 `SidebarNavigationDelegateProxy` 补齐失败回调与 HTTP 4xx/5xx 状态读取，崩溃自愈复用 `tauri::Builder::on_web_content_process_terminate`；② 侧栏子 WebView 不绑定 `WebviewBuilder::on_download`，macOS 自管 `WKDownloadDelegate`、Windows 直连 `ICoreWebView2_4::add_DownloadStarting`，完整覆盖进度/取消/凭 `download_id` 定位，并补回 `action: 'retry'` 失败重试且同步回 `specs/im/desktop-client.md`；③ macOS 补齐 Geolocation / Notifications / DisplayCapture 拒绝与提示通路；④ 明确隔离 `WKContentWorld`（唯一绑定 `WKScriptMessageHandler`，负责 `⌘F` CSS Custom Highlight API、Favicon、`<audio>`/`<video>` 与受控闭集信号）与零特权 `pageWorld` 垫片（敏感权限拒绝与 `AudioContext` master gain 静音）的安全边界；⑤ 明确 `on_new_window` 分流判定规则、`with_webview_configuration`/`with_environment` 共享存储接线，并将 `apps/desktop/Cargo.toml` 升级对齐 `windows = "0.62"`。
- **`R1-C2` — `accepted`**：已核实 `scripts/render-desktop-local.ts`、`packages/product-contracts/src/desktop-http.ts` 与 `scripts/contract-inventory/http-query.ts`。已在 `design.md` `## 接口与数据流` §1 将 `persisted_tabs` 改为数组结构 `conversations: Array<{ conversation_id, tabs }>`、将 `zoom` 改为整数 `zoom_percent`、将快照字节路由改为固定路径 `rawRoute('GET', '/desktop/v1/sidebar/browser/snapshot', 'none')` 配 `desktopQueries`、补齐全部 4 条 query 路由的 `desktopQueries` 登记、为全部账号作用域端点补齐 `context_epoch: int` 入参，并明确 Rust WS 升级适配留在已登记于 `transport-owners.ts` 的 `apps/desktop/src/host_server.rs`。
- **`R1-C3` — `accepted`**：已调整 `design.md` `## Milestones` 为串行依赖链 `M1-sidebar-shell` (`G1`) → `M2-embedded-browser` (`G2`) → `M3-local-terminal` (`G3`)，彻底消除 `Cargo.toml`/`Cargo.lock`/`host_server.rs`/`quit.rs`/`lib.rs` 并行文件碰撞与 `M3-R2`/`M3-W4` 依赖倒置。
- **`R1-W1` — `accepted`**：已修订 `prototype.html` 并用 Playwright `1280×800`（`460px` & `360px`）实渲复验、刷新全部 10 张截图（新增 `05b-terminal-360-narrow.png`、`05c-terminal-exited-360.png`）：全部模拟触发按钮迁至外层深色演示条（产品区零演示按钮）；`.terminal-subheader` 改为严格单行不折行（`360px` 运行态与退出态实测 `hdrHeight=32, pillHeight=16` 零溢出）；「最近使用」去除内部规格文案并新增可交互单条 `×` 移除按钮；修复 `toggleOverflowMenu` 复用 `render()` 的 `orderedTabs` 切片（场景 4 溢出精确 4 项含 `Bilibili` 零重复）；补齐 `#term-find-bar` 的 `↑`/`↓` 按钮、0 标签启动页首屏、聊天顶栏 `ListTodo` 参照按钮、默认展开的 `#demo-brief`、启动页 `B`/`T`/`F`/`W` 键盘监听、聊天外链右键菜单与标签右键「关闭其他/关闭右侧」实际生效；同步更新 `design.md` `## 前端原型` 走查与截图索引。
- **`R1-W2` — `accepted`**：已核实 `host_server.rs` 会话与空间单点。已在 `design.md` `## 关键决策` §3/§4/§5 锚定 `clear_auth_session_for_origin`、`store_authenticated_session(principal_changed)`、`handle_post_workspaces_manage(remove)` 与 `handle_put_server`，明确区分切团队仅停活实例保留持久化分区 vs 退登/换号/移除团队彻底清场并轮换 UUID；写清终端 `cwd` 复用 `WORKSPACE_AUTHORIZE` + `LocalAdminCommand::ResolveWorkspace`（停机/离线/目录缺失优雅回退 `home_dir()`）；明确 `OverlayOcclusionCoordinator` 以 `document.body` `MutationObserver` + 几何相交统一覆盖 Radix 与全部 20+ 非 Radix `createPortal` 浮层。
- **`R1-W3` — `accepted`**：已在 `design.md` `## 现状分析` 与 `## 关键决策` §6 补齐 `message-content-policy.ts` 等 5 处 Desktop 聊天外部 `http(s)` 链接右键菜单设计（「在侧边栏打开」「在系统浏览器打开」「复制链接地址」）；补齐 macOS `lib.rs` 替换 `Menu::default` `Cmd+W` 菜单项的接管策略与完整双焦点快捷键路由表（纳入 `⌘T`/`Ctrl+T`、`Ctrl+Shift+Tab` 并明确 `⌘K` 全局透传）。
- **`R1-W4` — `accepted`**：已在 `design.md` `## 五端对齐矩阵`、`## 本次审查安排` 与 M1/M3 退出标准显式纳入 `JOURNEYS["account"]` 对应的 `review.md` `account/iOS | retained` 复核行；在组 B 独立申报清单补全 `托盘` 与 `通知`（连同聊天文件 `拖放` 回归）；将 Runbook 健康检查修正为 `$ISOLATED_ROOT/desktop/host-state.json` 并补全 `--dev-repo-root "$PWD/.."`。
- **`R1-R1` — `accepted`**：采纳，在 `design.md` `## 现状分析` 与 `M3-local-terminal` 规划抽取 `apps/desktop/src/win_job.rs` 共享 `local_im.rs` 既有 `WindowsJobObject`。
- **`R1-R2` — `accepted`**：采纳，已将 `specs/im/desktop-client.md` 收窄为面向消费者的「有界活跃保活（超限自动休眠较早不活跃标签并保留标题与地址）」。
- **`R1-R3` — `accepted`**：采纳，已在 `design.md` `## 现状分析`（既有约束）与 `M2-embedded-browser`（`M2-R5` / `M2-W1`）显式加入 `sidebar-web-*` / `sidebar-popup-*` 零暴露 Tauri invoke 命令面验证。


---

## Round 2

### Metadata

- **reviewer_target**: `change-design-reviewer` (independent subagent `bf1bb158-18df-4140-8f7e-8f2c6bab741e`, acting with `frontend-experience-review` design-mode rubric)
- **review_mode**: `full`
- **mode_reason**: Round 2 修订触及共享桌面回环接口形态（`conversations` 数组、`zoom_percent` 整数、固定路径快照与 `desktopQueries`、`context_epoch`、下载 `retry`）、核心平台原生边界（macOS 转发型委托/双世界桥接/权限垫片/菜单 `Cmd+W`、Windows `0.62` 升级与 `win_job.rs`）、Milestone 串行依赖结构（`G1 → G2 → G3`）、`specs/im/desktop-client.md` 与 `prototype.html`，按规范执行 `full` 复审；未变化项（如 `origin/develop` `tray.rs` 10 处调用点、`specs/im/web-chat-ux.md` 与 `specs/im/spec.md` 锚点及 Requirement 计数）引用 Round 1 已核实证据。
- **started_at**: `2026-12-20T23:09:51+09:00`
- **completed_at**: `2026-12-20T23:12:30+09:00`
- **duration**: `2m 39s`

### Verdict

**Approved** — `0 CRITICAL` / `0 WARNING` / `1 Recommendation`

Round 1 全部 3 项 CRITICAL、4 项 WARNING 与 3 项 Recommendations 均已闭环落地并经源码/脚本/Playwright 独立复核无回归；方案、契约增量、交互原型、审查安排与串行 Milestone 规划内部自洽、架构边界清晰，具备进入实施阶段条件。

---

### Coverage 与证据

- **现状与平台能力闭环**：独立复核修订后的 `design.md` `## 现状分析` 与 `## 关键决策` §1–§6，并对照缓存源码实查新增 API 落点：
  - 确认 `WKWebView::startDownloadUsingRequest:completionHandler:` 真实存在于 `objc2-web-kit-0.3.2/src/generated/WKWebView.rs:834`（macOS 下载失败重试可行）；
  - 确认 `tauri-2.12.7/src/menu/menu.rs:153-165` `Menu::default` 的 `PredefinedMenuItem::close_window` 可在 `lib.rs` 替换接管；
  - 确认 `origin/develop:apps/desktop/src/` 既有 `windows::` 用法仅集中在 `local_im.rs`、`notifications.rs`、`system_actions.rs` 三处，升级对齐 `windows = "0.62"` 无隐藏架构障碍；
  - 确认 `design.md` 内无任何 Round 1 遗留旧标识（`persisted_tabs`、`snapshot/:tab_id`、`host-runtime-state`、`sidebarConversationRevoked`、浮点 `zoom` 均已清零）。
- **共享契约与代码生成兼容**：核对 `design.md` `## 接口与数据流` §1 全部 15 条端点，确认响应全面遵循 `scripts/render-desktop-local.ts` 校验器支持集（数组对象 + `z.number().int()`，无 `z.record` 与浮点 `number`），快照字节端点对齐 `workspaceHtmlPreview` 既有的 `rawRoute` + `desktopQueries` 范式，全部 4 条 query 路由登记完整，全部账号作用域端点显式携带 `context_epoch: int`，Rust WS 升级函数保留在已登记的 `apps/desktop/src/host_server.rs`。
- **架构与复用判断**：抽取 `apps/desktop/src/win_job.rs` 复用 `local_im.rs` 既有 `WindowsJobObject`；清场锚定于 `host_server.rs` 四大统一单点并明确区分「切团队保留原分区」与「退登/切号/移除团队轮换销毁分区」；终端 `cwd` 复用 `WORKSPACE_AUTHORIZE` + `LocalAdminCommand::ResolveWorkspace` 并在停机/目录缺失时优雅回退 `home_dir()`；`OverlayOcclusionCoordinator` 以 `document.body` `MutationObserver` + 几何相交统一覆盖 Radix 与全部 20+ 非 Radix `createPortal` 浮层；无跨包红线违背，模型上下文仍为无影响。
- **Delta-Spec 与五端矩阵**：
  - `specs/im/desktop-client.md` 已补回下载「失败重试」（L67）并将「有界 LRU」收窄为「有界活跃保活（超限自动休眠较早不活跃标签并保留标题与地址）」（L88）；
  - `specs/im/web-chat-ux.md` 与 `specs/im/spec.md` 未改动，沿用 Round 1 已核实锚点与计数（`retained_from: Round 1`）；
  - 修订后的 `design.md` `## 五端对齐矩阵` 经 `origin/develop:scripts/docs_check.py` `parse_platform_parity_matrix` 复测 `0` 问题。
- **原型实渲与 Playwright 独立交互复查**：
  - 逐张核验全部 10 张刷新截图（含新增 `05b-terminal-360-narrow.png` 与 `05c-terminal-exited-360.png`），确认产品区彻底零演示按钮、0 标签空会话启动页及相邻 `ListTodo` 顶栏按钮层次清楚、`360px` 窄栏浏览器与终端（运行态/搜索态/退出态）均严格单行零折行零溢出；
  - 独立运行 Playwright 实操 revised `prototype.html` 验证：`initial brief visible: true`、`initial tabs: []`、`topbar has tasks button: 1`、启动页按 `B` 打开浏览器 `true`、「最近使用」标题纯净为 `🕒 最近使用` 且单条 `×` 移除生效（`3 -> 2`）、场景 4 溢出菜单与可见区 `overlap: []`（`Bilibili · 架构演示` 正常呈现无重复）、`360px` 终端运行态/退出态 `hdrH=32, pillH=16` 且 `#term-find-bar` 含 `↑`/`↓`/`×`（3 按钮）、聊天外链右键呈现 `["在侧边栏打开", "在系统浏览器打开", "复制链接地址"]`、标签右键「关闭其他标签」实际生效（`7 -> 1`）、产品区零模拟/演示按钮。
- **审查安排、录屏计划与 Milestone**：串行链 `M1-sidebar-shell` (`G1`) → `M2-embedded-browser` (`G2`) → `M3-local-terminal` (`G3`) 消除并行文件碰撞与验收倒置；`account/iOS | retained`、组 B 10 项桌面原生操作（含 `托盘`、`通知` 及聊天 `拖放` 回归）、3 条 H.264 MP4 录屏与 Runbook `host-state.json` 均已就位。

---

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮独立核验证据 | 状态 |
|---|---|---|---|
| `R1-C1` | `accepted` | 核对 `design.md` L12–L15、L125–L146、L207 及 `specs/im/desktop-client.md` L67，5 处原生闭环全部写实且与 `objc2-web-kit 0.3.2`（`startDownloadUsingRequest:completionHandler:`）、`tauri 2.12.7`、`webview2-com 0.39.1`（`windows = "0.62"`）逐一吻合。 | `closed` |
| `R1-C2` | `accepted` | 核对 `design.md` L18–L21、L193–L214，`conversations` 数组、`zoom_percent` 整数、固定路径 `rawRoute` 快照、4 条 `desktopQueries`、全量 `context_epoch: int` 及 `host_server.rs` WS 归属均完全兼容 `render-desktop-local.ts` 与 `http-query.ts`。 | `closed` |
| `R1-C3` | `accepted` | 核对 `design.md` L406–L414，已改为 `M1` (`G1`) → `M2` (`G2`) → `M3` (`G3`) 串行依赖链，并在 M1 预留 `BrowserViewSlot`/`TerminalViewSlot` 槽位，并行文件碰撞与 `M3-R2`/`M3-W4` 依赖倒置彻底消除。 | `closed` |
| `R1-W1` | `accepted` | 独立查验全部 10 张刷新截图 + 独立 Playwright 交互复测 `prototype.html`，证实 `360px` 终端头 `hdrH=32, pillH=16` 零折行溢出、产品区零演示按钮、最近使用标题干净且支持 `×` 移除、场景 4 溢出菜单 `overlap=[]`、启动页 0 标签/热键/右键菜单/终端 `↑`/`↓` 均生效。 | `closed` |
| `R1-W2` | `accepted` | 核对 `design.md` L17、L46–L50、L148–L168，已锚定 `host_server.rs` 四大单点并清晰区分切团队保留分区 vs 退登/换号/移除轮换清场；终端 `cwd` 校验与回退路径清晰；`OverlayOcclusionCoordinator` 改用 `MutationObserver` + 几何相交覆盖全部非 Radix `createPortal` 浮层。 | `closed` |
| `R1-W3` | `accepted` | 核对 `design.md` L14、L25、L170–L190，已补齐 Desktop 聊天外链右键菜单落点、macOS `lib.rs` 替换 `Menu::default` `Cmd+W` 策略及 13 行完整双焦点快捷键路由表（含 `⌘T`/`Ctrl+T`、`Ctrl+Shift+Tab`、`⌘K` 全局保持）。 | `closed` |
| `R1-W4` | `accepted` | 核对 `design.md` L30、L348、L357–L358、L394、L412–L414，已补全 `account/iOS | retained`、组 B `托盘` 与 `通知` 原生验收声明、`$ISOLATED_ROOT/desktop/host-state.json` 与 `--dev-repo-root`（见下方 `R2-R1` 相对路径笔误修正提示）。 | `closed` |
| `R1-R1` | `accepted` | 核对 `design.md` L13、L46、L414，已规划抽取 `apps/desktop/src/win_job.rs` 复用 `local_im.rs` 既有 `WindowsJobObject`。 | `closed` |
| `R1-R2` | `accepted` | 核对 `specs/im/desktop-client.md` L88，已收窄为面向消费者的「有界活跃保活」。 | `closed` |
| `R1-R3` | `accepted` | 核对 `design.md` L38、L413（`M2-R5`/`M2-W1`），已显式纳入侧栏子 WebView 与弹窗零暴露 Tauri invoke 命令面验证。 | `closed` |

---

### Issues

无（`0 CRITICAL` / `0 WARNING`）。

---

### Recommendations

- **`R2-R1`（Runbook 启动命令中 `--dev-repo-root` 相对路径层数修正）**：`design.md` L394 的启动命令为 `pnpm --filter "@nano/im-frontend" build && cd apps/desktop && cargo build --bin crewden-desktop && ./target/debug/crewden-desktop --isolated-root "$ISOLATED_ROOT" --dev-repo-root "$PWD/.." --im-origin "$IM_URL"`。执行 `cd apps/desktop` 后 `$PWD` 已位于 `<repo>/apps/desktop`，`$PWD/..` 指向 `<repo>/apps` 而非仓库根目录。建议顺手改为 `--dev-repo-root "$PWD/../.."`（或在 `cd` 前先保存 `REPO_ROOT="$PWD"` 并传 `--dev-repo-root "$REPO_ROOT"`）；该处属纯命令笔误，不涉及实质设计变更，作者可顺手修正无需再开复审。


### Author Resolutions

- **`R2-R1` — `accepted`（纯命令笔误修正，retained Round 2 `Approved` 结论不重开复审）**：已将 `design.md` Runbook 表中 `cd apps/desktop` 后的 `--dev-repo-root "$PWD/.."` 修正为 `--dev-repo-root "$PWD/../.."`（diff 仅 `+3` 字符路径纠错，不涉及任何架构、接口、契约、原型或 Milestone 实质变化，沿用 Round 2 `Approved`）。
