# Review Record — `bugfix-1071-frontend-clipboard-node-selection-and-streaming-perf`

- **Reviewed HEAD**: `b3015fe0078752483686cc62e04ae02d6b6e2ae6`
- **Base Ref**: `origin/develop`
- **整体结论**: `Approved`

## 审查结果

| 维度 | 判断 | 说明与证据 |
|---|---|---|
| A8 明文 HTTP 剪贴板降级 | `pass` | 全前端统一收敛至 `src/IM/frontend/src/clipboard.ts`（`copyText`），非测试源码中已无残留裸调 `navigator.clipboard` / `execCommand("copy")`；`clipboard.test.ts` 与 `message-pane.test.tsx` 覆盖安全上下文、明文 HTTP `execCommand` 降级、弹窗焦点陷阱与双路失败保留错误提示 / `<ManualCopy />`。 |
| N1/N2 节点偏好、同名节点区分与超时提示（Web + iOS） | `aligned` | Web（`first-use-welcome.tsx`、`onboarding-page.tsx`、`models-page.tsx`、`model-services-panel.tsx`、`zh.json`、`en.json`）与 iOS（`PersonalAssistantSetup.swift`、`ModelServiceModels.swift`、`ModelServicesView.swift`）同步修复离线旧节点偏好、多节点/同名节点在线状态 + 短 ID 后缀区分，以及请求超时未确认 vs 版本冲突文案分离；`models-page.test.tsx`、`first-use-entry.test.tsx`、`onboarding-page.test.tsx`、`AssistantCreationRecoveryTests.swift`、`ModelServiceContractsTests.swift` 均已覆盖（iOS 源码已完成 `swiftc -parse` 语法校验，CI 负责真机模拟器运行）。 |
| A9/B16/B17/B18 流式渲染与滚动性能 | `pass` | `delta-batcher.ts` 按 rAF / 50ms 合批并在非 delta 事件及卸载前同步 flush；流式文本增量跳过冗余 `extractConversationArtifacts`；`streaming-markdown-blocks.ts` + `MarkdownBlock` 实现 O(L) 流式块级 memo 并在终态回退全量渲染；`findLastReadableMessageId` 零分配倒序扫描 + rAF 滚动节流；`directCollaborationStatus` 等派生集合 `useMemo` 化；`.chat-bubble` `content-visibility: auto` 排除流式、聚焦与悬浮状态避免裁切悬浮工具栏。 |
| 规格一致性 | `no spec delta` | 本单为既有 UX 与性能缺陷修复，未改动对外协议或持久化契约。 |
| 独立代码审查（Round 2） | `pass` | 独立 `research` 审查员在 Round 1 发现 3 项阻断与 2 项非阻断问题，全部修复并补齐回归测试后于 `b3015fe00` 复审通过。 |

## 桌面原生验收

| 桌面操作 | 客户端 | 验收 | 受审提交 | 系统输入 | 最终观察 | 证据或原因 |
|---|---|---|---|---|---|---|
| 剪贴板 | macOS WKWebView | 缺口 | `b3015fe00` | N/A | N/A | 本机仅执行 Web Vitest/jsdom（241/241 文件、2262 测试通过）、`tsc -b` 与 `vite build` 验证，尚未在原生 macOS WKWebView 桌面客户端手工实测剪贴板降级，需发包前真机复核。 |
| 剪贴板 | Windows WebView2 | 缺口 | `b3015fe00` | N/A | N/A | 本机为 macOS 环境，仅执行 Web Vitest/jsdom 与构建验证，尚未在原生 Windows WebView2 桌面客户端手工实测剪贴板降级，需发包前真机复核。 |

## Findings

1. **Round 1 阻断 #1（已关闭）**：`models-page.tsx` 直接把显式 `nodeId` 传入 `selectPreferredNode`，导致用户手动切换离线节点回弹及编辑中短暂断线卸载表单。已在 `b3015fe00` 修复为显式 `nodeId` 优先并补充 2 条回归单测。
2. **Round 1 阻断 #2（已关闭）**：iOS `ModelServiceModels.swift` `submit(_:)` `catch` 分支遗漏设置 `reviewReason = .unconfirmed`，导致刷新同 revision `r1` 后文案回退为冲突提示。已在 `b3015fe00` 补齐并扩展 `ModelServiceContractsTests`。
3. **Round 1 阻断 #3（已关闭）**：`global.css` `.chat-bubble` 的 `content-visibility: auto` 未排除 `:hover`，会因 paint containment 裁切上方浮动的 `.chat-message-toolbar`。已在 `b3015fe00` 增加 `:not(:hover)`。
4. **Round 1 非阻断 #4（已关闭）**：`onboarding-page.tsx` 在 `editingModel` 期间未锁定自动选中的 `nodeId`。已在 `b3015fe00` 锁定 `nodeId` 并跳过编辑期 `localStorage` 覆写。
5. **Round 1 非阻断 #5（已关闭）**：`streaming-markdown-blocks.ts` 未归一化 CRLF 且未检查前一个非空行的列表/引用延续。已在 `b3015fe00` 修复并补充单测。
6. **Round 1 备注（已关闭）**：`clipboard.ts` 增加 Safari/WebKit 弹窗场景下 `activeElement === document.body` 时的顶层打开 dialog 容器回退挂载。

## 流程收口

- 独立审查轮次：2 轮（Round 1 `c2e2bec44` → 修复 → Round 2 `b3015fe00` `Approved`）
- 自动化验证：`npx tsc -b`、`npm run check:interactive-assets`、`npm test`（全量 241 文件 2262 测试全绿 + 复审补测 31/31 全绿）、`npm run build`、`swiftc -parse`（5 个变更 Swift 文件全通过）
- 开放问题：无
