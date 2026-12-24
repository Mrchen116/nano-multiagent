# M1 macOS 原生客户端隔离实测记录

- **受审提交**: `ecc1ae485f6195b4245449f6ac47e0f43894fc64`
- **构建产物**: 独立隔离打包的 `CrewdenCandidate1154.app`（`--isolated-root`，独立 `CFBundleIdentifier`，连接本地隔离 `im-server` 托管生产 `dist/`，未触碰 `/Applications/Crewden.app` 与 `~/.nanoassistant/`）
- **仓外原生日志与截图定位**:
  - `~/.cache/nano-evidence/journeys/feat-1154-chat-image-window/macos-real-app-journey.log`
  - `~/.cache/nano-evidence/journeys/feat-1154-chat-image-window/macos-real-native-main-window.png`
  - `~/.cache/nano-evidence/journeys/feat-1154-chat-image-window/macos-real-native-viewer-window.png`

## 原生系统输入与观察结果

1. **主窗点击图片弹独立原生窗**：在已登录 `门店客流` 会话的 Crewden 主窗口中点击消息里的 `城南店.png` 缩略图，立即弹出独立 `840×580` 原生 `image-viewer` 窗口（`TitleBarStyle::Overlay` 单层融合红黄绿灯顶栏，窗口标题同步为 `城南店.png · 2 / 2`），主窗口右侧工作区未展开且 `/desktop/internal/status` 中 `current_route` 保持 `/chat/<cid>` 未被覆写。
2. **原生 Overlay 顶栏拖动**：在 `image-viewer` 顶部 38px 区域执行真实系统拖曳，AppKit `LeftMouseDown` 监听器触发 `performWindowDragWithEvent:`，窗口坐标由 `(315, 104)` 移动至 `(388, 147)`。
3. **原生键盘切图与窗口标题同步**：向焦点内的 `image-viewer` 窗口发送真实系统左方向键，图片切换至前一张且原生窗口标题同步更新为 `城北店.png · 1 / 2`。
4. **macOS `Cmd+W` 聚焦分流**：在 `image-viewer` 为关键窗口时发送真实系统 `Cmd+W`，仅关闭 `image-viewer` 窗口，主 `Crewden` 窗口保持可见打开。
5. **会话撤权自动关窗**：二次在主窗点击缩略图重新弹出 `image-viewer` 后触发会话撤权，原生 `image-viewer` 窗口自动关闭且主窗口保持打开。

## 诚实未覆盖边界

- 实体外设鼠标平滑滚轮与实体触控板双指物理捏合/平移手势未在自动回归中由物理外设驱动，需真机手工感受确认。
- 未在真实 macOS `image-viewer` 窗口内触发外部链接跳转验证 `on_navigation` / `on_new_window(Deny)`。
- 未从 Finder 向 `image-viewer` 窗口执行真实文件拖入验证 `disable_drag_drop_handler`。
- 当前无交互 Windows 宿主机，Windows 端未实机交互验证。
