# Delta: IM / spec

> Target: `docs/specs/im/spec.md`
> Change: `feat-1031`

## MODIFIED Requirements

- `Canonical Areas` 索引表更新：
  - `Web Chat UX`（`web-chat-ux.md`）：摘要补充共享右侧多标签栏完整交互（拖拽重排、中键关闭、自适应溢出「更多标签」、键盘切标签、统一右键菜单、`⌘⇧T` 撤销关闭与跨会话自动收起/恢复）及普通 Web/移动端不呈现 Desktop 专属浏览器与终端入口的边界；Requirement 数维持 `66`。
  - `Desktop Client`（`desktop-client.md`）：摘要补充右侧并行工作台标准侧边栏开关与统一「打开面板」启动页、聊天外链默认侧边栏打开与内嵌原生网页浏览（`WKWebView` / `WebView2` 单行紧凑地址栏、「最近使用」、`⌘F` 页内搜索、隔离 OAuth 弹窗、复用登录态 `Downloads` 下载、敏感权限默认拒绝、普通 `localhost` 放行与内部端口守卫、崩溃自愈、有界保活、发声静音与跨会话发声提示、浮层无穿模防闪白、重启惰性恢复与退登清场）及本机交互式终端联动；Requirement 数更新为 `26`（同步 `feat-1030` 后的 `22` + 新增 `4`）。
