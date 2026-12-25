# Design Review: feat-1158-desktop-display-zoom-and-chat-typography

## Round 1

### Metadata

- **reviewer**: `change-design-reviewer` (independent subagent `dd2e7ae7-f018-402b-a958-2f1cd3166db9`)
- **review_mode**: `full`
- **mode_reason**: Gate 2 首次独立设计审查，完整核对现状断言、关键决策、用户约束、架构边界、契约与数据流、delta-spec、审查安排与 milestone。
- **started_at**: `2026-12-25T02:10:30+0900`
- **completed_at**: `2026-12-25T02:16:42+0900`
- **duration**: `6m 12s`

### Verdict

**Issues Found** (`Changes Requested`) — **4 CRITICAL / 3 WARNING**（另附 2 条可选 Recommendations）

### Coverage 与证据

- **现状断言与真实代码核实**：
  - 核实 `packages/product-contracts/src/{desktop-http,window-bridge,desktop-local-wire}.ts` 与 `scripts/{generate-desktop-http,render-window-bridge}.ts`、`scripts/contract-inventory/desktop-http.ts`：确认 `generate-desktop-http.ts` 生成 `generated_desktop_http.rs`（内含 `WINDOW_*` 事件常量）、`generated_desktop_local.rs` 与 `GeneratedWKBridge.swift`，无 `generated_window_bridge.rs`；新增路由需同步维护 `handlers` 映射（见 `R1-W2`）。
  - 核实 `apps/desktop/src/{config/workspace.rs,lib.rs,tray.rs,host_server.rs,host_server/diagnostics.rs,host_server/host_control.rs,host_server/boot_context.rs,notifications.rs,notifications/ui.rs,sidebar_browser/{mod,macos,windows}.rs}`：
    - `PersistedHostConfig`（`config/workspace.rs:51-71`）确为机级配置，适合承载 `display_zoom_percent` 且零迁移。
    - `wry-0.57.4` 源码确认：`wv.set_zoom(scale)` 在 macOS 调 `WKWebView.setPageZoom(scale)`、在 Windows 调 `ICoreWebView2Controller::SetZoomFactor(scale)`；`set_bounds` 在两端均按窗口逻辑坐标（不乘页面缩放）计算，因此 `sidebar-browser-view.tsx` 将 CSS `getBoundingClientRect()` 乘以 `displayZoomPercent / 100` 换算回 `LogicalBounds` 的几何公式在 macOS 与 Windows 上均成立，且 `useOverlayOcclusion` 全部在主 WebView CSS 像素空间内求交，不受缩放破坏。
    - `wry-0.57.4` 确认 `.zoom_hotkeys_enabled(false)` 在 WebView2 上同时关闭 `SetIsZoomControlEnabled(false)` 与 `SetIsPinchZoomEnabled(false)`，可有效防止 WebView2 内置缩放绕过宿主状态。
    - 发现 4 处实质阻断问题与 2 处重要接线偏差：前端 `setLanguage` 从未通知宿主 `set_locale`（`R1-C1`）、`identity-card-popover.css` 级联覆盖群聊人名与侧边话题 spacer/byline 遗漏（`R1-C2`）、macOS 菜单加速器与 DOM 监听顺序破坏侧边浏览器工具栏焦点隔离（`R1-C3`）、监听挂点仅在 `AppShell` 漏掉非登录/引导路由且缺 `desktopBootPayload` 同步首帧水合（`R1-C4`）、`Menu::default` 已有 `"View"` 子菜单（`R1-W1`）、`HostSharedState → Tauri` 须经 `DesktopUiBridge` 及 `diagnostics.rs` 路径校正（`R1-W2`）。
  - 核实 `scripts/check_source_size.py --report-all`：`lib.rs`（1284 行）、`tray.rs`（1257 行）、`sidebar-browser-view.tsx`（1062 行）确为存量超限文件不阻断；`desktop-sidebar-host-panel.tsx` 当前 781 行（余量 19 行），拆出独立新模块 `display_zoom.rs` / `desktop-display-zoom.ts` / `display-preferences-card.tsx` 符合 800 行源码门禁。
  - 核实 `.venv/bin/python scripts/docs_check.py` 通过（264 份文档、77 路由无报错）；核实 `scripts/check_platform_parity.py` 与 `scripts/check_desktop_acceptance.py` 规则，五端对齐矩阵和 `桌面操作范围：快捷键` 与源码影响面一致。
- **架构与职责边界判断**：
  - 主窗口缩放以 Rust 宿主 `display_zoom.rs` + `PersistedHostConfig` 为单一真源并复用原生 `wv.set_zoom`，优于前端 `localStorage` + CSS `zoom`（后者破坏 `position: fixed`/浮层测量且跨服丢态）。
  - 需严守 `host_server` 通过 `DesktopUiBridge`（`notifications/ui.rs`）而非直接持有 `AppHandle` 操作 Tauri UI 的既有分层，保持 `NoopUiBridge` 无头单测能力（`R1-W2`）。
  - `DisplayPreferencesCard` 复用既有单列 `settings-card settings-section` / `settings-row` 体系，不新建空二级「外观」路由，Web 端隐藏桌面缩放控件，符合用户拍板的方案 B 与产品简洁原则；但缩放控件形态尚有「下拉或只读」二选一未收口（`R1-W3`）。
- **原型边界、审查安排与录屏核对**：
  - 跳过 `prototype.html` 合理：本单不涉及新布局体系或多步交互路径，直接复用 `DesktopSidebarPreferencesCard` 既有卡片规范与局部像素/字体微调；未收口控件决策已通过 `R1-W3` 收口，无需为流程硬造原型。
  - 审查安排（G1 `change-code-review` + G2 `frontend-experience-review` + `product-journey-review`）覆盖完整且未降级为静态/单测替代；无 Agent 工具/Prompt/Skill 变更，不涉及 `agent-context-review`；`桌面操作范围：快捷键` 符合 `check_desktop_acceptance.py`；关键旅程录屏安排（macOS 原生窗口 20–35s 录屏 + Web 设置截图对照）符合 `docs/development/journey-recording.md`。
- **Delta-spec 与 Canonical 核对**：
  - `specs/im/desktop-client.md` 与 `specs/im/web-chat-ux.md` 锚定正确（`docs/specs/im/spec.md` 现有计数确为 `Desktop Client = 27`、`Web Chat UX = 66`），ADDED Requirements 聚焦用户可观察契约、未过度绑定内部实现，与既有 `desktop-client.md:499-505`（侧边浏览器独立缩放）互补无冲突；但 `design.md` 的 CSS 与控件实现方案需对齐 delta-spec 中「侧边话题姓名 13px」与「选档」条款（`R1-C2`、`R1-W3`）。
- **一次性部署迁移**：无，符合 `#[serde(default)]` 零迁移事实。

### 历史问题闭环

Round 1 首次审查，无历史遗留问题。

### Issues

#### `R1-C1` [CRITICAL] 前端切换语言（`setLanguage`）并不通知 Desktop 宿主，macOS「显示 / View」菜单无法随语言切换同步

- **位置**：`design.md`（`现状分析 -> 涉及范围`、`可复用能力`、`关键决策 3`、`接口与数据流`）
- **证据**：
  - `design.md` 声称 `TauriUiCoordinator::set_locale`（`apps/desktop/src/tray.rs:634`）「已承接前端语言切换通知并在主线程刷新原生菜单文本」，并在决策 3 中直接依赖既有 `setLanguage()` 触发宿主刷新菜单文案。
  - 实查 `src/IM/frontend/src/i18n/index.ts:59-66`：`setLanguage(next)` 仅调用 `i18n.changeLanguage(next)`、`syncDocumentLanguage(next)` 和 `localStorage.setItem(I18N_STORAGE_KEY, next)`，没有任何调用 Desktop 宿主或更新服务端 `user.locale` 的代码。
  - 实查 `apps/desktop/src/` 全仓：`set_locale` 唯一调用点在 `apps/desktop/src/notifications.rs:251-252`（通知守护进程建连后读取 IM 服务端 `user["locale"]` 时调用）。
- **未修后果**：用户在「界面与显示」卡片或个人菜单中切换中/英文后，macOS 顶部「显示 / View」菜单（及托盘菜单）保持旧语言不刷新，直接违反 `spec.md` 与 `specs/im/desktop-client.md` 的多语言菜单验收标准；未登录态或本地 `im_lang` 与服务端 `user.locale` 不同时也会错位。
- **修订要求**：补齐前端 → Desktop 宿主语言同步契约（例如在 `PUT /desktop/v1/display/preferences` 支持可选 `locale: "zh" | "en"`，或在 `setLanguage` 及 Desktop 初始化水合时调用宿主同步接口触发 `ui_bridge.set_locale`），并明确客户端显式语言偏好与 `notifications.rs` 重连同步 `user["locale"]` 之间的优先级，防止通知流重连将用户刚切换的菜单语言覆写回服务端旧值。

#### `R1-C2` [CRITICAL] `identity-card-popover.css` 会在群聊中覆盖发言人姓名字号为 `0.72rem`，且侧边话题遗漏 `.chat-thread-avatar-spacer` 与 `.chat-thread-byline` 姓名样式

- **位置**：`design.md`（`现状分析 -> 涉及范围`、`关键决策 4`、`Milestones`）
- **证据**：
  - 群聊可点击发言人姓名渲染为 `<button className="chat-bubble-sender chat-sender-mention-btn">`（`src/IM/frontend/src/features/chat/components/message-bubble.tsx:333-336`）。
  - `src/IM/frontend/src/main.tsx:8` 先引入 `global.css`，`src/IM/frontend/src/features/chat/components/identity-card-popover.tsx:24` 后引入 `identity-card-popover.css`。而 `identity-card-popover.css:93-105` 显式声明 `.chat-sender-mention-btn { font-size: 0.72rem; }`，在同等权重下覆盖 `global.css` 的 `.chat-bubble-sender: 13px`。
  - 侧边话题中，连续同人消息使用 `.chat-thread-avatar-spacer { width: 30px; }`（`global.css:1730-1739`），头像增大到 `32px` 后未同步改为 `32px` 会导致连发消息正文缩进错位 `2px`；同时侧边话题人名分别受 `.chat-thread-byline strong`（`global.css:1775`，`0.875rem = 14px`）与 `.chat-thread-byline .chat-sender-mention-btn`（`identity-card-popover.css:132`，`0.8rem = 12.8px`）控制，与 `spec.md` 和 `specs/im/web-chat-ux.md` 要求的「主消息流与侧边话题……发送者姓名呈现为清晰易读的 `13px`」不符。
- **未修后果**：直接触发本单的群聊场景下，所有可快捷 `@` 的发言人姓名仍停留在 `11.52px`；侧边话题连发消息错位 `2px` 且姓名保持非整数 `12.8px` / `14px`。
- **修订要求**：将 `identity-card-popover.css` 与 `global.css` 的 `.chat-thread-avatar-spacer`（`30px → 32px`）、`.chat-thread-byline strong` / `.chat-thread-byline .chat-sender-mention-btn` 纳入 `design.md` 方案与 M1 范围，消除 `.chat-sender-mention-btn` 对 `0.72rem`/`0.8rem` 的覆写，使主消息流与侧边话题头像、姓名和连发缩进与 `spec.md` 及 delta-spec 完全一致。

#### `R1-C3` [CRITICAL] macOS 菜单加速器、主窗口 DOM `keydown` 顺序与侧边浏览器焦点隔离存在冲突，且对 `desktop-sidebar-host-panel.tsx` 现状断言不符

- **位置**：`design.md`（`现状分析 -> 涉及范围`、`架构总览`、`关键决策 2`、`风险与回退`）
- **证据**：
  1. **现状断言与类名不符**：`design.md` 称 `desktop-sidebar-host-panel.tsx`「全局拦截 `⌘/Ctrl + / - / 0`」并引用不存在的 `.sidebar-browser-panel`。实查 `src/IM/frontend/src/features/chat/artifacts/desktop-sidebar-host-panel.tsx:504`，其已通过 `if (!stateRef.current.isOpen || !sidebarHasDomFocusRef.current) return;` 门控，外层焦点域为 `.desktop-sidebar-focus-scope`（第 709 行），浏览器视图根类为 `.sidebar-browser-root`（`sidebar-browser-view.tsx:425`）。
  2. **Windows / DOM 监听顺序抢占**：`AppShell` / 根路由布局早于 `DesktopSidebarHostPanel` 挂载，二者同在 `window` 注册冒泡 `keydown` 时，`desktop-display-zoom.ts` 会先于 `desktop-sidebar-host-panel.tsx` 执行并调用 `event.preventDefault()`；而 `desktop-sidebar-host-panel.tsx:479` 在 `event.defaultPrevented` 时直接返回。焦点在侧边浏览器地址栏/工具栏时，Windows `Ctrl + / - / 0`（及 macOS `⌘+Shift+=`）会被主窗口缩放抢占。
  3. **macOS 原生菜单加速器早于主 WebView DOM 触发**：当焦点在主 WebView 内的侧边浏览器地址栏/工具栏时，`firstResponder` 仍是 `main-ui`（`is_descendant_of_main_ui == true`），`sidebar_browser/macos.rs:1330` 本地键监听放行事件后，AppKit `performKeyEquivalent:` 先于 WKWebView DOM `keydown` 触发菜单项 `Cmd+=` / `Cmd+-` / `Cmd+0`，从而缩放主窗口而非右侧浏览器，与关键决策 2 的承诺矛盾。此外，当缩放达到 `150%`/`80%`/`100%` 对应菜单项禁用时，AppKit 不消费已禁用菜单项的按键，事件会穿透到 DOM `keydown`，需明确前端忽略或吞掉已达边界的同键以免误触发其他逻辑。
- **未修后果**：两端在焦点位于侧边浏览器地址栏/工具栏时都会误缩放主窗口（破坏关键决策 2 承诺的焦点分流），且实现者按不存在的类名 `.sidebar-browser-panel` 与错误现状假设改造 `desktop-sidebar-host-panel.tsx` 会走偏。
- **修订要求**：
  - 修正对 `desktop-sidebar-host-panel.tsx` 现有逻辑与真实选择器（`.desktop-sidebar-focus-scope` / `.sidebar-browser-root`）的描述；
  - 明确 DOM 侧分流契约：`desktop-display-zoom.ts` 在 `event.target` 位于 `.sidebar-browser-root` 内时直接放行，让 `desktop-sidebar-host-panel.tsx` 缩放右侧浏览器；
  - 明确 macOS 顶部菜单加速器的统一处理策略并消除矛盾：若保持「焦点在侧边浏览器工具栏/地址栏时 `⌘ + / - / 0` 也缩放右侧浏览器」，需在 macOS 菜单事件/按键拦截路径区分「键盘快捷键（且侧边浏览器标签激活并聚焦）」与「鼠标点击顶部显示菜单」（且注意勿将焦点在 File/Work/Terminal 标签的 `sidebar_has_focus` 误判为浏览器标签）；或者明确收口为「仅右侧网页内容聚焦时缩放网页、点击菜单或焦点在主界面 DOM 时缩放主窗口」并同步对齐决策 2 与测试预期。

#### `R1-C4` [CRITICAL] 主窗口缩放监听仅挂在 `AppShell` 会漏掉登录/引导等外部路由，且未注入 `desktopBootPayload` 导致首帧 `sidebar-browser` bounds 存在错算窗口

- **位置**：`design.md`（`现状分析 -> 涉及范围`、`关键决策 2`、`接口与数据流`、`Milestones`）
- **证据**：
  - `src/IM/frontend/src/app/router.tsx:73-97` 中，`/login`、`/register`、`/onboarding`、`/setup`、`/pair`、`/bind/confirm`、`/join` 等路由均在 `<App />`（`AppShell`）之外，统一由 `<DesktopRouteAttentionLayout />`（`src/IM/frontend/src/desktop/use-desktop-unsaved-form.tsx:182`）包裹。若缩放监听仅挂在 `AppShell`，Windows 端因关闭了 `.zoom_hotkeys_enabled(false)`，用户在登录页和首次引导页按 `Ctrl + / - / 0` 将完全无响应。
  - `apps/desktop/src/tray.rs:455` 创建 `main-ui` 时页面尚在加载 `/desktop/bootstrap` 重定向，此时若靠 `wv.eval("window.__CREWDEN_DISPLAY_ZOOM__ = ...")` 写入全局变量，会在 SPA 页面加载或 `reload_webview` 热更新跳转时被清零；真正同步随每次 `index.html` 注入 `<head>` 的机制是 `apps/desktop/src/host_server/boot_context.rs:3-51` 的 `inject_desktop_boot_script`（受 `packages/product-contracts/src/desktop-local-wire.ts` 中 `desktopBootPayload` 约束）。当前方案未将可选 `displayZoomPercent` 加入 `desktopBootPayload` / `boot_context.rs`，导致非 `100%` 缩放下冷启动或热更新首帧、`/desktop/v1/context` 返回前 `getDesktopDisplayZoomFactor()` 会读到默认值 `1.0` 并下发错误 `bounds`。
- **未修后果**：Windows 登录/引导页缩放快捷键完全失效；非 `100%` 缩放下冷启动或热更新后首屏打开/恢复右侧内置浏览器出现初始位置偏移。
- **修订要求**：
  - 将桌面主窗口缩放水合与全局快捷键监听挂载到 `DesktopRouteAttentionLayout`（覆盖全部路由），而非 `AppShell`；
  - 在 `desktopBootPayload`（`packages/product-contracts/src/desktop-local-wire.ts`）与 `apps/desktop/src/host_server/boot_context.rs` 增加可选字段 `displayZoomPercent`（同步重新生成 `generated_desktop_local.rs`），确保冷启动、热更新与切服后首帧即同步获得准确缩放因子，并在 `reload_webview` 后确认/重设 `wv.set_zoom` 以防平台导航重置。

#### `R1-W1` [WARNING] macOS `tauri::menu::Menu::default(&handle)` 已自带 `"View"` 子菜单，方案写「新建/挂载 `display_zoom` 子菜单」会造成重复菜单或丢失全屏项

- **位置**：`design.md`（`现状分析 -> 涉及范围`）
- **证据**：实查 `tauri-2.12.7/src/menu/menu.rs:226-231`，`Menu::default` 在 macOS 上已构建顶层 `"View"` 子菜单（含 `PredefinedMenuItem::fullscreen`）；`apps/desktop/src/lib.rs:829` 正是在 `Menu::default(&handle)` 基础上就地修改菜单项。
- **未修后果**：若额外追加新的「显示 / View」子菜单，macOS 顶部菜单栏会出现两个 View 菜单；若替换整栏可能丢失原生全屏项。
- **修订要求**：明确 `display_zoom.rs` 在 `Menu::default(&handle)` 中定位已有 `"View"` 子菜单，就地插入「实际大小 / 放大 / 缩小」与分隔线（保留全屏项），并保存该 `Submenu` 与三个 `MenuItem` 句柄以便 `set_locale` 刷新标题（`"显示"` / `"View"`）与项文案、以及缩放变化时同步启用态。

#### `R1-W2` [WARNING] `HostSharedState → Tauri` 缺 `DesktopUiBridge` 接线说明，且多处宿主与生成物落点路径不准确

- **位置**：`design.md`（`现状分析 -> 涉及范围`、`Milestones`）
- **证据**：
  - `apps/desktop/src/host_server.rs:196-245` 中 `HostSharedState` 不持有 `AppHandle`，统一经 `ui_bridge: Arc<dyn DesktopUiBridge>`（`apps/desktop/src/notifications/ui.rs`）调用 Tauri UI，确保无头模式与 `cargo test`（`NoopUiBridge`）可测。
  - `GET /desktop/v1/context`（`build_context_payload` / `handle_get_context`）实际位于 `apps/desktop/src/host_server/diagnostics.rs:76-143`，不在 `host_control.rs`。
  - `scripts/generate-desktop-http.ts:289` 仅生成 `generated_desktop_http.rs`（含 `desktopEventConstants()` 产出的 `WINDOW_DISPLAYZOOM`）、`generated_desktop_local.rs` 与 `GeneratedWKBridge.swift`，不存在 `generated_window_bridge.rs`；新增路由须同步编辑 `scripts/generate-desktop-http.ts` 的 `handlers` 映射。
- **未修后果**：实施者可能误将 `AppHandle` 直接挂入 `HostSharedState` 破坏测试隔离，或在错误文件中查找/修改路由与生成产物。
- **修订要求**：在 `design.md` 与 Milestone 范围中明确通过 `DesktopUiBridge::apply_display_zoom`（`notifications/ui.rs` + `tray.rs` `TauriUiCoordinator` 委托 `display_zoom.rs`）闭合 HTTP 处理器到 WebView/菜单的调用链，并修正 `diagnostics.rs`、`scripts/generate-desktop-http.ts` 与 `generated_desktop_local.rs` 的准确落点。

#### `R1-W3` [WARNING] 「界面与显示」卡片的缩放控件形态留有「下拉选择或直接可读展示」未收口表述，与 delta-spec 的「选档」要求存在分歧风险

- **位置**：`design.md`（`关键决策 3`）对照 `specs/im/desktop-client.md`（Scenario 1）
- **证据**：`design.md` 关键决策 3 写「当前百分比（支持下拉选择 7 档 `80%–150%` 或直接可读展示）」，保留二选一；而 `specs/im/desktop-client.md` 已明确写入「在账号设置页『界面与显示』卡片……执行放大、缩小、选档或还原实际大小」。
- **未修后果**：实现若选择纯文本只读百分比（无下拉选档），将与 delta-spec 要求冲突。
- **修订要求**：在 `design.md` 关键决策 3 中去掉「或」，明确收口为统一控件形态（例如：`-` 缩小按钮 + 7 档 `80%–150%` `<select>` 下拉选档 + `+` 放大按钮 + `重置 / Reset` 按钮；达 `80%`/`150%` 禁用对应步进按钮、`100%` 时禁用重置按钮），与 `specs/im/desktop-client.md` 一致。

### Recommendations

- **`R1-R1`（小键盘快捷键覆盖）**：Windows 桌面外接大屏用户高频使用全尺寸键盘小键盘（`Ctrl + NumpadAdd / NumpadSubtract / Numpad0`）。建议 `desktop-display-zoom.ts` 兼容小键盘键码，并顺手在 `apps/desktop/src/sidebar_browser/windows.rs:434-436` 补充 `VK_ADD` / `VK_SUBTRACT` / `VK_NUMPAD0`，使主窗口与右侧内置浏览器行为一致。
- **`R1-R2`（`set_zoom` 与前端事件的派发顺序）**：`design.md` 时序图与决策 2 写先 `wv.eval` 写 `__CREWDEN_DISPLAY_ZOOM__` 并派发 `crewden:display-zoom-changed`，再调用 `main_wv.set_zoom`。建议调整为**先调用 `main_wv.set_zoom(pct / 100.0)`，再 `wv.eval` 更新全局变量并派发事件**（前端回调在 `requestAnimationFrame` 中重测 `getBoundingClientRect()`），避免极端帧序下用旧 CSS 尺寸乘以新缩放因子产生短暂错位闪烁。

### Author Resolutions

- **`R1-C1`**: `accepted` — 经核实 `src/IM/frontend/src/i18n/index.ts:59-66` 确实未调用 Desktop 宿主，且 `notifications.rs:251-252` 会在重连时同步服务端 `user["locale"]`。已修订 `design.md`（涉及范围、可复用能力、关键决策 3、接口与数据流、Milestones）：在 `PUT /desktop/v1/display/preferences` 增补可选 `locale` 字段与 `PersistedHostConfig.display_locale`，在 `setLanguage` 与 Desktop 初始化水合时同步宿主 `DesktopUiBridge::set_locale`，并规定 `notifications.rs` 仅在 `display_locale` 为 `None` 时回退使用服务端 locale。
- **`R1-C2`**: `accepted` — 经核实 `identity-card-popover.css:93-105,132` 与 `global.css:1730,1775` 会覆写群聊可点击人名（`0.72rem`）并遗漏侧边话题 `.chat-thread-avatar-spacer`（`30px`）与 `.chat-thread-byline`（`0.8rem`/`0.875rem`）。已修订 `design.md`（涉及范围、关键决策 5、Milestones），将上述样式全部统一为头像/spacer `32px`、发言人姓名 `13px`。
- **`R1-C3`**: `accepted` — 经核实 `desktop-sidebar-host-panel.tsx:504` 已用 `sidebarHasDomFocusRef.current` 门控且真实类名为 `.desktop-sidebar-focus-scope` / `.sidebar-browser-root`。已修订 `design.md`（涉及范围、可复用能力、关键决策 2、风险与回退）：修正现状描述且无需改动 781 行的 `desktop-sidebar-host-panel.tsx`；明确 `desktop-display-zoom.ts` 遇 `.sidebar-browser-root` 放行；消除 macOS 顶栏菜单加速器与侧边栏焦点分流表述矛盾，并明确边界禁用态按键由前端静默吸收 `preventDefault()`。
- **`R1-C4`**: `accepted` — 经核实 `/login`、`/onboarding` 等外部路由均在 `AppShell` 之外，由 `DesktopRouteAttentionLayout` 统一包裹，且首帧同步注入机制为 `desktopBootPayload` / `boot_context.rs`。已修订 `design.md`（涉及范围、架构总览、关键决策 1/2、接口与数据流、Milestones）：监听改挂 `DesktopRouteAttentionLayout`，在 `desktopBootPayload` 增加可选 `displayZoomPercent`，并在 `reload_webview` 后重申 `set_zoom`。
- **`R1-W1`**: `accepted` — 经核实 `Menu::default(&handle)` 在 macOS 已自带 `"View"` 子菜单。已修订 `design.md`（涉及范围、架构总览、关键决策 2、Milestones），明确就地查找并扩展已有 `"View"` 子菜单、保留全屏项并同步标题与项文案。
- **`R1-W2`**: `accepted` — 经核实 `HostSharedState` 通过 `DesktopUiBridge`（`notifications/ui.rs`）调用 UI、`GET /desktop/v1/context` 在 `diagnostics.rs`、生成产物为 `generated_desktop_http.rs` 与 `generated_desktop_local.rs`（无 `generated_window_bridge.rs`）。已全量修正 `design.md`（涉及范围、既有约束、架构总览、关键决策 1、Milestones）。
- **`R1-W3`**: `accepted` — 已在 `design.md` 关键决策 4 收口缩放控件形态为固定组合：`-` 缩小按钮 + 7 档 `<select>` 下拉选档（`80%`–`150%`）+ `+` 放大按钮 + `重置 / Reset` 按钮，与 `specs/im/desktop-client.md` 完全一致。
- **`R1-R1`**: `accepted` — 已采纳并在 `design.md`（涉及范围、关键决策 2、Milestones）补充前端小键盘（`NumpadAdd`/`NumpadSubtract`/`Numpad0`）及 `sidebar_browser/windows.rs`（`VK_ADD`/`VK_SUBTRACT`/`VK_NUMPAD0`）支持。
- **`R1-R2`**: `accepted` — 已采纳并在 `design.md`（架构总览、关键决策 1、接口与数据流时序图、风险与回退）将执行顺序调整为先 `main_wv.set_zoom`、再 `wv.eval` 派发事件，由 `sidebar-browser-view.tsx` 在 `requestAnimationFrame` 中重测 bounds。

## Round 2

### Metadata

- **reviewer**: `change-design-reviewer` (independent subagent `dd2e7ae7-f018-402b-a958-2f1cd3166db9`)
- **review_mode**: `delta`
- **mode_reason**: 复审 `design.md` 针对 Round 1 全部 4 CRITICAL / 3 WARNING 及 2 条 Recommendations 的有界修订；`spec.md` 与 2 份 delta-spec 未变化，本轮聚焦历史问题闭环与新增机制（`display_locale`、`desktopBootPayload.displayZoomPercent`、`DesktopUiBridge::apply_display_zoom`、`DesktopRouteAttentionLayout` 挂点、既有 `"View"` 子菜单扩展与小键盘适配）的波及面核验。
- **started_at**: `2026-12-25T02:20:46+0900`
- **completed_at**: `2026-12-25T02:21:25+0900`
- **duration**: `39s`

### Verdict

**Approved** — **0 CRITICAL / 0 WARNING**（另附 1 条可选 Recommendation）

### Coverage 与证据

- **本轮变更与波及面核实**：
  - 核实 `scripts/render-desktop-local.ts`：`validator()` 完整支持 `integer` 的 `minimum`/`maximum`（`80..=150`）、`enum`（`['zh', 'en']`）及 `.optional()` 字段，因此 `desktopBootPayload.displayZoomPercent` 与 `PUT /desktop/v1/display/preferences` 的请求/响应契约可直接经 `scripts/generate-desktop-http.ts` 生成 `generated_desktop_http.rs` 与 `generated_desktop_local.rs`，无代码生成阻断。
  - 核实 `apps/desktop/src/lib.rs:795-829` 与 `apps/desktop/src/tray.rs:634`：`setup` 钩子内已持有已加载 `PersistedHostConfig` 的 `state_setup`，可在构建 macOS 菜单及托盘时按 `display_locale` 初始化语言，并在运行期经 `DesktopUiBridge::set_locale` 与 `DesktopUiBridge::apply_display_zoom` 同步；`notifications.rs:251-252` 改为仅在 `display_locale` 为 `None` 时回退服务端 `user["locale"]`，彻底消除重连覆写风险。
  - 核实 `src/IM/frontend/src/desktop/desktop-context.ts:122-150`：`normalizeBootContext` 逐字段转发 `DesktopBootPayload`，实施 `displayZoomPercent` 时顺带在该函数透传即可（记为 `R2-R1`，不阻断设计）。
  - 核实 `design.md` 全部 5 条关键决策、时序图、五端对齐矩阵、审查安排与 M1 退出标准：语言同步、群聊与侧边话题 CSS 级联、全路由挂点、macOS 既有 `"View"` 子菜单就地扩展、边界禁用态按键静默吸收、侧边浏览器 `.sidebar-browser-root` 放行与 `set_zoom` → `eval` → `rAF` 坐标重测顺序均自洽闭合。
- **未受影响项保留证据（`retained_from: Round 1`）**：
  - `spec.md`、`specs/im/desktop-client.md`、`specs/im/web-chat-ux.md` 的 canonical 锚定与 Requirement 计数（`27 → 28`、`66 → 67`）未变，沿用 Round 1 核验结论。
  - `wry-0.57.4` 跨平台 `setPageZoom` / `SetZoomFactor` 与 `set_bounds` 逻辑坐标换算公式、`.zoom_hotkeys_enabled(false)` 行为、`useOverlayOcclusion` 缩放不变性、`scripts/check_source_size.py` 存量文件状态、跳过 `prototype.html` 理由、审查编组（G1/G2）及录屏计划均未变更，沿用 Round 1 证据。

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮核实证据 | 状态 |
|---|---|---|---|
| `R1-C1` | `accepted` — 新增 `PersistedHostConfig.display_locale`、`PUT /desktop/v1/display/preferences` 可选 `locale`、`i18n/index.ts` `setLanguage` 通知宿主 `set_locale`，并约定 `notifications.rs` 仅在 `display_locale` 为 `None` 时回退服务端 locale | `design.md`（涉及范围、可复用能力、关键决策 3、接口与数据流、风险 3、Milestones）全链路闭合，且 `render-desktop-local.ts` 支持 `z.enum(['zh', 'en']).optional()` | `closed` |
| `R1-C2` | `accepted` — 纳入 `identity-card-popover.css`（`.chat-sender-mention-btn` 与 `.chat-thread-byline .chat-sender-mention-btn` 均改 `13px`）与 `global.css` 的 `.chat-thread-avatar-spacer`（`32px`）、`.chat-thread-byline strong`（`13px`） | `design.md`（涉及范围、关键决策 5、Milestones）已覆盖全部主消息流与侧边话题头像/spacer/姓名规则，与 `spec.md` 及 `specs/im/web-chat-ux.md` 一致 | `closed` |
| `R1-C3` | `accepted` — 修正 `desktop-sidebar-host-panel.tsx` 现状与真实类名，无需改该 781 行文件；`desktop-display-zoom.ts` 遇 `.sidebar-browser-root` 放行；收口 macOS 顶栏菜单与焦点边界并由前端静默吸收边界禁用态穿透按键 | `design.md`（涉及范围、既有约束、可复用能力、关键决策 2、风险 2）消除自相矛盾且与 `spec.md`、`specs/im/desktop-client.md`「右侧网页内容聚焦时独立缩放网页」一致 | `closed` |
| `R1-C4` | `accepted` — 监听改挂 `DesktopRouteAttentionLayout`（全路由生效）；`desktopBootPayload` 与 `boot_context.rs` 增加可选 `displayZoomPercent`；`reload_webview` 后重申 `set_zoom` | `design.md`（涉及范围、架构总览、关键决策 1/2、接口与数据流、Milestones）已闭合非 `AppShell` 路由快捷键与首帧 bounds 同步水合 | `closed` |
| `R1-W1` | `accepted` — 改为在 `Menu::default(&handle)` 中定位并就地扩展已有 `"View"` 子菜单，保留原生全屏项并同步标题/项文案与启用态 | `design.md`（涉及范围、架构总览、关键决策 2、Milestones）已明确，不再造成重复 View 菜单 | `closed` |
| `R1-W2` | `accepted` — 通过 `DesktopUiBridge::apply_display_zoom`（`notifications/ui.rs` + `tray.rs`）解耦 `host_server` 与 Tauri，并校正 `diagnostics.rs`、`scripts/generate-desktop-http.ts`、`generated_desktop_local.rs` 落点 | `design.md`（涉及范围、既有约束、架构总览、关键决策 1、Milestones）全部路径与分层准确 | `closed` |
| `R1-W3` | `accepted` — 关键决策 4 收口缩放控件为固定组合：`-` 按钮 + 7 档 `<select>` + `+` 按钮 + `重置 / Reset` 按钮 | `design.md` 关键决策 4 消除「或」表述，与 `specs/im/desktop-client.md`「选档」条款一致 | `closed` |

（另：`R1-R1` 小键盘支持与 `R1-R2` 先 `set_zoom` 后 `wv.eval` + `rAF` 重测亦已在 `design.md` 落地采纳。）

### Issues

无。

### Recommendations

- **`R2-R1`（`desktop-context.ts` 透传 `displayZoomPercent`）**：`src/IM/frontend/src/desktop/desktop-context.ts:122-150` 的 `normalizeBootContext` 按字段显式构造返回对象；实施 `desktopBootPayload.displayZoomPercent` 时，记得在 `normalizeBootContext` 中同步透传 `displayZoomPercent`，避免经 `getDesktopBootContext()` 读取时被剥离（单测与 TypeScript 亦会即刻验证）。
