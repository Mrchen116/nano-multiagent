# bugfix-1071-frontend-clipboard-node-selection-and-streaming-perf

## 1. 问题描述与范围

本次 Bugfix lite 集中修复以下前端与双端（Web + iOS）体验及性能问题：

1. **[P1, Intranet A8] 明文 HTTP 局域网部署下剪贴板复制静默失败**：
   - 在局域网明文 HTTP（`window.isSecureContext === false`）场景中，`navigator.clipboard?.writeText` 不可用或被浏览器拒绝，全前端 20+ 处复制入口静默失败或直接报错。
   - 收敛为单一共享工具 `src/IM/frontend/src/clipboard.ts`（`copyText`），优先尝试 `navigator.clipboard.writeText`，缺失或失败时降级到离屏只读 `<textarea>` + `document.execCommand("copy")`，保留焦点/选区并返回真实布尔结果；两路均失败时保持原有错误提示或手动复制降级（如 `<ManualCopy />`）。
2. **[P1, Grok N1 + N2] 离线旧节点偏好卡死、同名节点无法区分、请求超时误报配置冲突（Web + iOS 双端同步）**：
   - **Web**：`first-use-welcome.tsx`、`onboarding-page.tsx`、`models-page.tsx` 在存在在线节点时仍可能卡在本地缓存的旧离线节点或首个离线节点；多节点/同名节点下拉选项未标明在线/离线状态（使用 i18n key）与短节点 ID 后缀。
   - **Web**：`model-services-panel.tsx` 在请求超时/网络异常（`onError`）或断线重连触发 `needsReview` 时，若实际未发生版本冲突（`draft.revision === data.revision`），仍误报「另一页面可能已更新配置」；需区分真实版本冲突、请求超时未确认、断线重连核对三类文案（同步 `zh.json` / `en.json`）。
   - **iOS**：`PersonalAssistantSetup.swift` 的 `selectAvailableComputer` 在无绑定草稿恢复时同样会卡在缓存的离线旧节点，节点选择器与 `ModelServicesNodesView` 在多节点/同名节点下缺少短 ID 区分且未优先在线节点；`ModelServiceModels.swift` / `ModelServicesView.swift` 在提交超时/网络失败时同样误用「另一页面或刚才的操作可能已更新配置」冲突文案。本单在 Web 与 iOS 同步修复。
3. **[P1/P2, Intranet A9 + B17 + B18 + B16] 流式输出渲染与长会话滚动性能**：
   - **A9**：`chat-workspace-page.tsx` 将高频 `message.delta` 按 `rAF` / ~50ms 合批派发（在 `message.completed` / `message.discarded` / `message.created` / 其他非 delta 事件与卸载前立即 flush，零丢包、零乱序）；流式文本增量期间不重复触发 `extractConversationArtifacts` 与 `ArtifactWorkspaceProvider` 级联重绘；`message-pane.tsx` 的 `MarkdownContent` 在 `delivery_status === 'running'` 时按安全顶级块（围栏代码块外空行）切分并 memo 已完成块，仅重解析末尾活跃块，将流式 Markdown 解析从 O(L²) 降至 O(L)，完成后回退全量渲染保证跨块引用链接等边界完全保真。
   - **B17**：`message-pane.tsx` 将 `reportReadBoundary` 的 `[...messages].reverse().find(...)` 改为零分配倒序 `for` 循环，并对滚动触发的已读边界上报做 `rAF` 节流。
   - **B18**：`chat-workspace-page.tsx` 用 `useMemo` 缓存 `directAgentStatus`、`agentNodeNames`、`globalAgentIds`、`manageableWorkAgentIds`，避免每次渲染重新构造数组/对象。
   - **B16**：为非流式、非聚焦的历史 `.chat-bubble` 增加 `content-visibility: auto; contain-intrinsic-size: auto 96px;`，并优化 `captureHistoryAnchor` / `restoreHistoryAnchor` 避免 O(N) DOM 扫描与读写交错触发布局抖动。

## 2. 根因分析

- **A8**：各页面分散直接调用 `navigator.clipboard?.writeText`，未统一处理非安全上下文的 `execCommand("copy")` 降级，且部分实现静默吞掉 `undefined` 或异常。
- **N1/N2**：Web 与 iOS 均把本地持久化的旧 `nodeId` 当作无条件首选，忽视节点已离线而存在其他在线节点的常见重绑/换机场景；同时把「保存请求网络超时/未确认」与「服务端 revision 冲突」混入同一个布尔态 `needsReview`，复用同一段冲突文案误导用户。
- **A9/B16/B17/B18**：每个 WS token delta 立即触发 React reducer 更新 -> 全量 `extractConversationArtifacts` -> 全量 `ReactMarkdown` 重解析；滚动回调每帧复制反转整个 `messages` 数组；`ChatWorkspacePage` 在 JSX 内联构造多个过滤数组/对象。

## 3. 多端对齐说明

Platform-Parity-Exempt: 本单 Web 与 iOS 同步修复 Grok N1（离线节点偏好与同名节点区分）和 Grok N2（超时/未确认与真实版本冲突文案区分）；其余改动（明文 HTTP 浏览器剪贴板 `execCommand` 降级、React 流式渲染合批与浏览器 DOM 滚动优化）仅属于 Web/Desktop 共享前端包，Desktop（macOS/Windows）自动共享前端产物，Node 端无改动。

## 4. 验证计划

- Web：`cd src/IM/frontend && npx tsc -b`、`npm run check:interactive-assets`、`npm run build`、新增及回归 Vitest 单测（`clipboard.test.ts`、`message-pane.test.tsx`、`models-page.test.tsx`、`onboarding-page.test.tsx`、`first-use-entry.test.tsx`、`streaming-render-and-polling.test.tsx` 等）。
- iOS：更新 `AssistantCreationRecoveryTests.swift` 与 `ModelServiceContractsTests.swift` 并运行 iOS 测试（如本机工具链支持）。
- 门禁：`check_change_unit_archived.py`、`check_platform_parity.py`、`check_desktop_acceptance.py`、`docs_check.py`、`test_test_naming_and_size_contract.py`。
