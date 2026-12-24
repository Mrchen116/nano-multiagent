# bugfix-1130 macOS 桌面端输入框边界按方向键写入控制字符

## Relations

- Related: feat-1031-desktop-sidebar-workspace、docs/specs/im/desktop-client.md

## 原始报告

> J 在私聊反馈：“bug，我输入框按右箭头为啥也会出东西？？”（截图显示聊天输入框 `@Xi Chen 有点复杂，你说` 后出现 6 个缺字形方框，且光标停在最后一个方框右侧），随后确认环境为 `macOS desktop。任何输入法都会有`，并确认采用在 macOS 主窗口创建后、挂载子 WebView 前一次性替换干净 `contentView` 容器的根治方案（不捆绑未经复现的 `Cmd+W` 改动，不动其他端与文本过滤）。

## 现象 / 复现

1. 在 macOS 桌面端主窗口的聊天输入框（或其他挂在同窗子 WebView 下的可编辑输入框）中，光标已位于文本最末尾时继续按 `→`，每次都会向草稿末尾写入 1 个 ASCII 控制字符 `U+001D`（Group Separator），在 WebKit/macOS 字体下渲染为缺字形方框；发送后前端与服务端均不剥离，对端 WebKit 气泡可见同等方框，Chromium 气泡不可见但正文仍包含 `U+001D`。
2. 同理，光标已位于文本最开头时继续按 `←`，会向文本开头写入 1 个 `U+001C`（File Separator）。
3. 隔离对照（同机 macOS 26.5 原生 `WKWebView`）：
   - 子 `WKWebView` 直接挂在 `TaoView` 下（`win.add_child` 当前结构）：行尾按真实 `CGEvent` `→` 必现写入 `U+001D`，行首按 `←` 必现写入 `U+001C`（与 `performKeyEquivalent:` 返回 `NO` 或 `super` 无关）；光标在文本中间可移动时不复现。
   - 将窗口 `contentView` 替换为不实现 `NSTextInputClient` 的容器 `NSView`（与 `wry` 单 WebView 窗口 `WryWebViewParent` 语义一致）：行尾 `→` 与行首 `←` 均不再写入控制字符（`bad: []`），`Cmd+A` 等编辑菜单快捷键与 `Cmd+K`/`Cmd+\`/`Cmd+T` 应用内快捷键均保持正常。
   - 隔离 Chromium / WebKit 网页版不复现。

## 根因

`feat-1031` 为在单主窗口内并排托管 `main-ui` 与右侧嵌入式浏览器 `sb-*`，将 `apps/desktop/src/tray.rs` 从 `WebviewWindowBuilder` 迁为 `WindowBuilder` + `win.add_child(...)`（`is_child = true`）。

在 macOS 上：
1. `wry 0.57.4` 对普通主窗口（`is_child == false`）会创建 `WryWebViewParent`（普通 `NSView`，仅在 `keyDown:` 中调用 `mainMenu.performKeyEquivalent:`）并通过 `ns_window.setContentView(Some(&parent_view))` 替换掉 `TaoView`；但对 `is_child == true` 跳过该步骤，直接执行 `ns_view.addSubview(&webview)`，将子 `WKWebView` 直接挂在 `tao 0.37.3` 的 `TaoView` 下。
2. `TaoView` 实现了 `NSTextInputClient`，其 `keyDown:`（`tao-0.37.3/src/platform_impl/macos/view.rs:241-264`）无条件调用 `self.interpretKeyEvents(&[event])`。
3. 当用户在输入框边界按 `→`/`←` 且光标无法继续移动时，WebKit 将未消费的 `keyDown:` 沿 AppKit 响应链向上冒泡到 `TaoView::keyDown:`；此时活跃的 `NSTextInputContext` 仍绑定在 `WKWebView` 上，`interpretKeyEvents:` 因此把 `CGEvent` 携带的原始控制字符（`→` = `U+001D`，`←` = `U+001C`）经 `insertText` 反灌回 `WKWebView` 的 `<textarea>`。因为直接走 macOS `NSTextInputContext`，所以任何输入法都会触发。
4. Windows（WebView2 独立子 `HWND`）、Web 浏览器与 iOS 原生端均不存在该 AppKit 响应链机制，无需改动。

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力 | 验证方法与已有证据 |
|---|---|---|---|
| M1-fix | macOS 主窗口一次性替换 `contentView` 为 `CrewdenWebViewHostView` 后，是否彻底切断 `WKWebView -> TaoView::interpretKeyEvents:` 冒泡、覆盖 `main-ui` 及后续 `sb-*` 子 WebView，且不误伤菜单/应用内快捷键、缩放和跨端构建？ | change-code-review | Rust 单元测试（修饰键门控 + ObjC 类/协议/方法自检）、隔离 macOS 原生 `WKWebView` 响应链与真实 `ChatComposer` 对照实测、`cargo check/test` 及仓库门禁脚本 |

**关键旅程录屏**: 不录。本次仅修改 macOS 原生窗口宿主 `contentView` 响应链，无 UI 布局或产品流程变化；以隔离原生按键事件与字符码点、快捷键对照结果及桌面验收表记录核验。

## 修复

- 新增 `apps/desktop/src/macos_window_host.rs`（仅 `#[cfg(target_os = "macos")]`）：
  - 定义 `CrewdenWebViewHostView`（继承 `NSView`，不实现 `NSTextInputClient`）：
    - 覆盖 `keyDown:` 截断向 `TaoView` 的冒泡；仅在携带 `Command` 或 `Control` 修饰键时将未消费按键交给 `NSApplication::sharedApplication().mainMenu().performKeyEquivalent(event)`，避免裸方向键等触发二次文字解释或无谓菜单查找。
    - 覆盖 `setFrameSize:` 在窗口缩放时把新尺寸同步镜像给已脱离视图树的原 `TaoView`（同时关闭其 `postsFrameChangedNotifications`，避免离树触发 `frameDidChange:`），确保多 WebView 窗口下 `tao::Window::inner_size()`、`tauri::WindowEvent::Resized` 及 `MainWindowMinimum::update` 持续读取实时尺寸。
  - 提供 `install_webview_host_content_view(win: &tauri::Window)`：在 AppKit 主线程幂等地创建与当前内容区同尺寸、带 `ViewWidthSizable | ViewHeightSizable` 的 `CrewdenWebViewHostView`，调用 `ns_window.setContentView(Some(&host_view))` 并清理指向原 `TaoView` 的 `initialFirstResponder`（若已在主线程则同步执行，非主线程则经 `win.run_on_main_thread` 同步等待，杜绝死锁与竞态）。
  - 因为 `tao-0.37.3` 的 `WindowDelegate::ns_view()` 动态读取 `window.contentView()`，后续所有 `win.add_child(...)`（`main-ui` 与右侧栏 `sb-*`）自动挂载在该容器下，零 reparent、零 fork `wry`/`tao`。
- 更新 `apps/desktop/Cargo.toml`：macOS `objc2-app-kit` 启用 `"NSMenu"` feature（`Cargo.lock` 已锁定 `objc2-app-kit 0.3.2`，不引入新依赖）。
- 更新 `apps/desktop/src/tray.rs`：在 `ensure_main_window` 创建主窗口之后、调用 `win.add_child(main_wv_builder, ...)` 之前调用 `install_webview_host_content_view(&win)`，初始化失败时主动关闭新建窗口避免遗留无 `main-ui` 的空窗。
- 明确范围边界：不捆绑未经复现的 `Cmd+W` 逻辑改动，不改动前端或服务端文本过滤，不触碰 Windows/Web/iOS/Node。

## 验证

- **编译与类型检查**：
  - `cargo check --manifest-path apps/desktop/Cargo.toml --all-targets`：通过（零新增告警，`Cargo.lock` 无变更）。
- **定向与回归单元测试**：
  - `cargo test --manifest-path apps/desktop/Cargo.toml --lib macos_window_host`：3 passed（校验修饰键门控拒绝裸键/方向键/Shift/Option 仅放行 Command/Control，以及 `CrewdenWebViewHostView` 继承 `NSView`、覆盖 `keyDown:` 与 `setFrameSize:` 且不实现 `NSTextInputClient`）。
  - `cargo test --manifest-path apps/desktop/Cargo.toml --lib tray::tests`：4 passed。
  - `cargo test --manifest-path apps/desktop/Cargo.toml --lib sidebar_browser::tests`：4 passed。
  - `cargo test --manifest-path apps/desktop/Cargo.toml --lib sidebar_state::tests`：3 passed。
  - `cargo test --manifest-path apps/desktop/Cargo.toml --test attachment_transfer --test im_auth --test instance_lock`：10 passed（`im_auth` 1 ignored）。
  - `cargo test --manifest-path apps/desktop/Cargo.toml --lib`（全量 lib 测试）：161 passed / 2 ignored / 1 环境前置失败（`network_proxy::tests::real_node_dsh_web_fetch_hot_switches_http_and_socks5_without_leaking_real_password` 因隔离 worktree 未执行 `pnpm install` 缺少 DSH node_modules，与本改动无关）。
- **隔离 macOS 原生 `WKWebView` 响应链与真组件对照（macOS 26.5.2 arm64）**：
  - 复现基线：子 `WKWebView` 直接挂在 `TaoView` 下，真实 `ChatComposer` 行尾按 6 次 `CGEvent` `→` 写入 6 个 `U+001D`（匹配用户截图）；行首按 `←` 写入 `U+001C`。
  - 修复对照：窗口 `contentView` 替换为不实现 `NSTextInputClient`、仅对 Command/Control 转发主菜单的容器 `NSView` 后，行尾 `→` 与行首 `←` 均不再写入控制字符（`bad: []`），`Cmd+A`（编辑菜单）与 `Cmd+K`/`Cmd+\`/`Cmd+T`（JS 快捷键）均正常。
- **未实测缺口**：因当前无带 TCC 辅助功能权限的交互式 `Crewden.app` 真包驱动环境，完整打包后的 `Crewden.app` 真人窗口实操（含真窗拖拽缩放与输入法组合态）留作合并后/本地构建实测项，并在 `review.md` 桌面原生验收表中如实标注为 `缺口`。
