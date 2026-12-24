# M1-four-pane-layout: 桌面端四栏工作台布局、聚焦状态机与体验验收

对应 [design.md](../design.md) 中的 `M1-four-pane-layout`。

## 范围
- 新增纯函数四栏求解器与持久化 (`workspace-layout.ts`)、上下文状态机 (`use-workspace-layout.tsx`)、统一分隔线与镜像高斯曲线拉手 (`workspace-splitter.tsx`)、跨重排阅读行无感锚定 (`use-reflow-reading-anchor.ts`)。
- 接入 `use-chat-panels.tsx`、`chat-workspace-page.tsx`、`message-pane.tsx`、`thread-column.tsx`、`artifact-panel.tsx`、`desktop-sidebar-host-panel.tsx`、`app-shell.tsx`、宽表溢出微入口、样式与中英文 i18n。
- 补齐单元测试、集成测试与真实隔离浏览器端体验验证。
