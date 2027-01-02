# bugfix-1235 Desktop 显示缩放快捷键排队列与宿主主线程收敛顺序修复

## 原始报告

- 审计项 **R3-22**：在 Crewden Desktop 客户端中连续快速按下显示缩放快捷键（例如从 `125%` 快速连按 `Ctrl+0` → `Ctrl+=` → `Ctrl+0`，或从 `100%` 连按 `Ctrl+=` → `Ctrl+0`）时，可能出现：
  1. 后续 `Ctrl+0`（或边界反转键）被静默吞掉，界面停留在错误缩放比例；
  2. 较早发出的 HTTP 响应或晚到的 `getDesktopContext()` 回填覆盖了较新的本地缩放缓存与 `window.__CREWDEN_DISPLAY_ZOOM__`，导致前端缩放状态与原生 WebView 脱节，并使侧边栏内嵌浏览器（`sidebar-browser-view.tsx`）按错误的 `getDesktopDisplayZoomFactor()` 计算原生子 WebView 几何边界；
  3. 宿主 Rust 端并发处理缩放更新时，`host_config` 与 `ui_bridge.apply_display_zoom` 提交顺序错位，且主线程闭包捕获过期缩放值，导致原生 WebView 缩放与持久化 `host-config.json` 永久脱节。

## 根因

1. **前端过早吞掉边界/复位快捷键（`src/IM/frontend/src/desktop/desktop-display-zoom.ts`）**：`onKeyDown` 在调用 `event.preventDefault()` 后直接读取同步缓存 `getDesktopDisplayZoomPercent()`，若命中 `action === "zoom_reset" && current === 100`（或最大/最小边界）即直接返回。当上一笔缩放请求（如 `100% -> 110%`）尚在途时，缓存仍为旧值 `100%`，紧随其后的 `Ctrl+0` 被吞掉，随后 `110%` 返回导致界面停在 `110%`。
2. **前端缺少 FIFO 串行化与单调版本护栏（`src/IM/frontend/src/desktop/desktop-display-zoom.ts`）**：`setDesktopDisplayZoomPercent` 与 `triggerDesktopDisplayZoomAction` 并发发起 `fetch` 且每次响应无条件覆写 `cachedZoomPercent` 与 `window.__CREWDEN_DISPLAY_ZOOM__`；晚到的旧 HTTP 响应或异步 `hydrateFromContext()`（`getDesktopContext()`）会把已前进的缩放缓存回滚为旧值。
3. **宿主 Rust 锁提前释放与主线程闭包捕获过期值（`apps/desktop/src/display_zoom.rs`、`apps/desktop/src/tray.rs`）**：`update_display_preferences` 在释放 `state.host_config.write()` 后才调用 `state.ui_bridge.apply_display_zoom(next_zoom)`，并发请求可按 `A -> B` 写配置却按 `B -> A` 应用到 `ui_bridge`；且 `TauriUiCoordinator::apply_display_zoom` 在 `app.run_on_main_thread(move || ...)` 中按值捕获 `clamped`，而非在主线程重读权威 `display_zoom_percent`。

## 多端说明

Platform-Parity-Exempt: 仅修复 Desktop 客户端（macOS / Windows）的显示缩放快捷键排队列与宿主主线程收敛顺序，Web 浏览器与 iOS 无原生桌面缩放偏好接口

## 修复

1. **宿主 Rust 串行提交与主线程重读最新缩放值**：
   - 在 `HostSharedState`（`apps/desktop/src/host_server.rs`）新增轻量级 `display_prefs_lock: Mutex<()>`，在 `update_display_preferences`（`apps/desktop/src/display_zoom.rs`）中贯穿持久化、`host_config` 更新与 `state.ui_bridge.apply_display_zoom` / `set_locale` 持锁（且保持在释放 `host_config` 写锁后再调用 `ui_bridge`，无锁序反转风险），确保并发 HTTP 与原生菜单请求按同一提交顺序应用。
   - 在 `TauriUiCoordinator::apply_display_zoom`（`apps/desktop/src/tray.rs`）的 `app.run_on_main_thread` 闭包中通过 `app_clone.try_state::<Arc<TauriUiCoordinator>>()` 重读最新权威 `display_zoom_percent`，同时驱动 `apply_zoom_to_webview`、`window.__CREWDEN_DISPLAY_ZOOM__`、`WINDOW_ZOOM` 事件及 macOS `update_menu_enabled`，确保主线程队列不会回滚到过期值。
2. **前端 FIFO 变更队列与版本护栏（`src/IM/frontend/src/desktop/desktop-display-zoom.ts`）**：
   - 新增单通道 FIFO 队列（`zoomMutationQueue`、`pendingZoomMutations`、`zoomStateVersion`、`zoomQueueEpoch`）串行执行所有 `setDesktopDisplayZoomPercent` 与 `triggerDesktopDisplayZoomAction`，并在异常时保持队列可继续消费。
   - 统一通过 `syncWindowZoomListener()` 管理 `desktopWindowEvents.zoom` 监听（订阅者或在途变更期间均生效），HTTP 响应仅在无更新原生缩放事件插队时写入缓存。
   - `hydrateFromContext()` 与 boot context 回调在发请求前后快照 `zoomStateVersion` 与 `pendingZoomMutations`，任何在途或更新的缩放变更/原生事件发生后一律丢弃晚到的旧上下文回填。
   - `onKeyDown` 仅在 `pendingZoomMutations === 0` 时做边界/复位短路；只要存在在途缩放变更，一律入队按 FIFO 顺序执行，不再吞掉 `Ctrl+0` 或边界反转键。
3. **回归测试**：
   - Rust：`apps/desktop/src/display_zoom.rs` 新增 `concurrent_display_zoom_updates_serialize_config_and_ui_bridge_apply`，验证并发更新下 `apply_display_zoom` 严格按提交顺序执行、读 `host_config` 无死锁且值严格一致，最终内存、磁盘与 UI 桥接全部收敛一致。
   - 前端：新增 `src/IM/frontend/src/desktop/desktop-display-zoom-ordering.test.tsx`，覆盖 R3-22 精确复现（`125% -> Ctrl+0 -> Ctrl+= -> Ctrl+0`）、`100%` 快速 `Ctrl+= -> Ctrl+0`、`150%` 边界 `Ctrl+- -> Ctrl+=`、原生事件先于旧 HTTP 响应到达、晚到 `getDesktopContext()` 丢弃以及单次失败不阻塞后续队列。

## 验证

- Rust 单元测试：
  - `cargo test --manifest-path apps/desktop/Cargo.toml --lib display_zoom`：5/5 通过
  - `cargo test --manifest-path apps/desktop/Cargo.toml --lib tray`：10/10 通过
- 前端单元测试与类型检查：
  - `vitest run src/desktop/desktop-display-zoom.test.tsx src/desktop/desktop-display-zoom-ordering.test.tsx src/features/settings/account/display-preferences-card.test.tsx src/features/chat/artifacts/sidebar-browser.test.tsx src/features/chat/artifacts/sidebar-browser-nav-generation.test.tsx`：5 个文件 24/24 通过
  - `npx tsc -b --noEmit`：通过
- CI 门禁校验：
  - `scripts/check_source_size.py`、`scripts/check_change_unit_archived.py`、`scripts/check_platform_parity.py` 全部通过
