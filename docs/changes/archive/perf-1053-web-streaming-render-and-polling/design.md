# perf-1053: Web 聊天流式渲染记忆化、产物提取缓存与后台轮询收敛 — 技术方案

> 对齐: [motivation.md](motivation.md) v1

## Changelog

## 现状分析

### 涉及范围

- `src/IM/frontend/src/features/chat/components/message-pane.tsx`：主会话消息列表与底部输入区宿主，负责时间线渲染、消息操作菜单、头像名片与草稿桥接。
- `src/IM/frontend/src/features/chat/artifacts/artifact-inventory.ts`：从会话 `TimelineItem[]` 逆序提取 IM 附件与桌面本地工作区文件清单。
- `src/IM/frontend/src/features/chat/chat-workspace-page.tsx`：聊天工作区顶层状态编排，驱动 `personalAgent` 查询、`conversationArtifacts` 计算并向 `MessagePane` 传入时间线与回调。
- `src/IM/frontend/src/features/chat/components/thread-column.tsx`：话题侧栏分页聚合、草稿输入与乐观发送对账。
- `src/IM/frontend/src/features/settings/agents/personal-agent-entry.tsx`：助手目录与远程访问页复用的 `usePersonalAgentEntry` 查询入口。
- `src/IM/frontend/src/features/settings/models/models-page.tsx`：电脑与模型服务设置页，轮询 `['onboarding', userId]` 获取节点在线状态。

### 既有约束

- 遵循 `AGENTS.md` 与 `ci_change_scope.py` 边界：不修改 `FRONTEND_CORE_SHARED_FILES`（如 `composer-draft-store.ts` 本体对外契约、`chat-list-cache.ts` 等），仅在受控的 6 个前端业务模块及 `src/IM/frontend/src/features/chat/` 测试文件内收敛。
- 不提交 `src/IM/frontend/dist/` 本地构建产物；保持所有既有无障碍属性（`aria-*`、`data-testid`）与桌面桥接行为不变。

### 可复用能力

- 复用 `composer-draft-store.ts` 已导出的 `subscribeComposerStore`、`useComposerDraft` 与 `EMPTY_COMPOSER_SNAPSHOT`，无需改动草稿存储实现即可将草稿重渲染隔离至底部输入区子组件。
- 复用前端已有的实时缓存同步链路：`contact-updates.ts` 在 `contacts.changed` 时已自动 `invalidateQueries({ queryKey: ["personal-agent"] })`，`agent-status-cache.ts` 在 `agent.status_changed` 时已实时更新 `["personal-agent", owner]`，各设置/重命名/创建 mutation 亦均显式失效 `['personal-agent']`。

### 相关历史

- `perf-957-chat-sync-load` 与 `perf-959-directory-work-refresh` 先后收敛了会话同步与联系人目录轮询；本单元继续收敛流式消息渲染、产物提取及剩余静态 `personal-agent` / `onboarding` 轮询热点。

## 架构总览

1. **草稿输入与历史气泡隔离（`WEB-6`）**：
   - **Before**：`MessagePane` 顶层 `useComposerDraft` -> 每次按键重跑 `MessagePane` -> 重算 `timeDividers`/`anchoredMessageIds` 并创建新 JSX `avatar`/`threadEntry` 与内联闭包 -> 全部 `N` 个 `MessageBubble` 重渲染；流式 token 增量同样击穿全部 `N` 个气泡。
   - **After**：`MessagePane` 仅通过 `useSyncExternalStore` 订阅布尔值 `composerBlocksCooperationStart`（供空会话引导判断），完整草稿订阅下沉至 `MessagePaneComposerHost`；`timeDividers`、`rowFormattedHM`、`topics`、`missingRoots`、`submittedMessages`、`replacedIds` 与 ID 集合未变时保持引用稳定的 `anchoredMessageIds` 全部 `useMemo` 化；`MessageBubble` 包裹 `React.memo`，内部按需渲染头像与话题入口，外部传入 ref 稳定的回调与 `stableHistoryProcess`。
2. **按消息增量缓存产物清单（`WEB-7`）**：
   - **Before**：每次 `displayedTimeline` 更新遍历全部 `N` 条消息重跑正则与工具路径解析（`O(N * S)`）。
   - **After**：`artifact-inventory.ts` 使用 `WeakMap<Message, MessageArtifactCacheEntry>` 按 `(msg, content, tool_calls, attachments, conversationId, includeDesktopWorkspace, ownerAgentId)` 缓存单条消息的候选产物项（含预计算的 `canonicalArtifactKey`）；流式增量期间 `N - 1` 条未变消息 `O(1)` 命中缓存，仅解析正在变化的 1 条流式消息。
3. **话题数据记忆化与自适应/可见性门控轮询（`WEB-8`）**：
   - **Before**：`ThreadColumn` 每次渲染新建 `pages` 与 `data.items` 数组，草稿按键反复触发 `reconcileConfirmedMessages`；`personal-agent` 与 `onboarding` 静态每 3s/5s 永久轮询。
   - **After**：`ThreadColumn` 对 `older` 已加载页做引用稳定化并用 `useMemo` 包裹 `data`、`confirmedThreadKeys`、`tailOptimistic`；导出 `personalAgentRefetchInterval`，仅在页面可见且存在 `creation`、`binding.status` 为 `pending`/`unavailable` 或查询出错时启用 3s/5s 轮询，正常静置态返回 `false`；`ModelsPage` 监听 `visibilitychange`，隐藏标签页返回 `false` 并在切回可见时自动恢复 3s 轮询。

## 关键决策

1. **同时采用「`MessagePaneComposerHost` 草稿订阅隔离」与「`React.memo(MessageBubble)` + 稳定属性」双重防护**
   - 理由：单独下沉 `useComposerDraft` 只能消除打字按键触发的重渲染，无法消除 Agent 20–60 Hz 流式 token 增量触发的历史气泡重渲染；而单独 `React.memo(MessageBubble)` 若保留父层每次创建的 JSX `avatar`/`threadEntry`、每次新建的 `anchoredMessageIds` `Set` 或 `ChatWorkspacePage` 传入的内联 `historyProcess`/`onFork`，仍会被逐帧击穿。两者结合并在 `MessagePane` 内部以 ref 稳定透传回调与 `anchoredMessageIds` 后，打字触发 **0** 个气泡渲染，流式增量仅渲染 **1** 个活跃气泡。
   - 拒绝备选：在 `MessageBubble` 上手写复杂的深比较 `arePropsEqual`——容易遗漏 `message` 字段或权限/在线态变化导致陈旧 UI；将所有跨边界属性收敛为原语与稳定引用并使用默认浅比较更安全可维护。

2. **`artifact-inventory.ts` 采用 `WeakMap<Message, ...>` 叠加核心字段引用校验**
   - 理由：`WeakMap` 随历史消息淘汰自动 GC，无内存泄漏风险；同时校验 `cached.content === msg.content && cached.toolCalls === msg.tool_calls && cached.attachments === msg.attachments` 及 `conversationId`/`includeDesktopWorkspace`/`ownerAgentId`，即便测试或调用方原地修改消息字段也不会产生脏缓存，且单消息内部先去重、跨消息再逆序去重在集合代数上与原实现 100% 等价。

3. **`personalAgentRefetchInterval` 统一收敛 `usePersonalAgentEntry`（3s）与 `ChatWorkspacePage`（5s），并联动 `visibilitychange` 状态**
   - 理由：TanStack Query 在 `refetchInterval` 返回 `false` 时会停止定时器；若仅在回调内读取 `document.visibilityState` 而不订阅 `visibilitychange` 触发重渲染，标签页从后台切回可见（未触发 window focus 的分屏恢复场景）时定时器不会自动重启。通过轻量 `visibilitychange` 状态驱动 `refetchInterval`，既保证隐藏标签页零轮询，又保证切回前台立即恢复。

## 接口与数据流

- `personalAgentRefetchInterval(state, hasError, isVisible, fastIntervalMs): number | false`（导出自 `src/IM/frontend/src/features/settings/agents/personal-agent-entry.tsx`）：供 `usePersonalAgentEntry`（`3000`）与 `ChatWorkspacePage`（`5000`）共用，并便于单测直接覆盖所有状态矩阵。
- `extractConversationArtifacts(timeline, options)`：对外签名与返回结构完全不变，内部通过 `getMessageArtifacts` 读写 `WeakMap` 缓存。
- `MessagePaneComposerHost`（`message-pane.tsx` 文件内私有组件）：持有 `useComposerDraft(composerSnapshots, conversationId)` 与 `useUploadRetryClock`，隔离高频输入状态。

## 五端对齐矩阵

| 平台 | 处置方式 | 受影响范围与理由 | 下游验证投影 |
|---|---|---|---|
| `Web` | `native-sync` | 优化 `src/IM/frontend` 浏览器端消息面板渲染记忆化、产物提取缓存、话题对账记忆化及自适应/可见性轮询 | `src/IM/frontend/src/features/chat/streaming-render-and-polling.test.tsx` 及前端全量单测 + `tsc -b` |
| `Desktop (macOS)` | `shared` | 桌面主窗口 WebView 直接复用同一 `@nano/im-frontend` 前端视图与产物清单逻辑 | 同 `Web` |
| `Desktop (Windows)` | `shared` | 桌面主窗口 WebView2 直接复用同一 `@nano/im-frontend` 前端视图与产物清单逻辑 | 同 `Web` |
| `iOS` | `platform-exempt` | 原生 SwiftUI 客户端非 WebView 复用，且本次无 HTTP/WS 协议变更；iOS 原生端对应的流式与输入区重绘优化已由并行单元 `perf-1051` 独立承接 | 无 |
| `Node (macOS / Windows / Linux)` | `platform-exempt` | 纯 Web/Desktop 前端渲染与查询轮询收敛，不涉及节点运行时或控制面协议 | 无 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| Web 流式渲染与轮询性能及代码审查 | 按键与流式增量是否消除历史气泡重绘与历史产物重扫，话题输入与后台轮询是否按预期收敛且既有交互/恢复不退化 | `change-code-review` + `performance-review`（实施后独立审查） | 核对 6 个受控前端文件 diff，运行 `streaming-render-and-polling.test.tsx`（含渲染次数、缓存命中次数、对账次数与假时钟可见性轮询断言）及既有 `message-pane` / `thread-column` / `artifact` / `models-page` / `chat-workspace` 回归套件与 `tsc -b` |

**关键旅程录屏**: 不录：纯前端内部渲染记忆化、产物提取缓存与后台轮询频率收敛，无新增界面、视觉布局或用户交互路径变更。

## 契约层增量 (delta-spec)

- IM Web 聊天交互（[`docs/specs/im/web-chat-ux.md`](../../../specs/im/web-chat-ux.md)）与个人助手前端呈现（[`docs/specs/im/personal-agent.md`](../../../specs/im/personal-agent.md)）：`no spec delta`。所有用户可观察的聊天消息展示、产物清单排序去重、话题分页与个人助手/模型连接状态恢复保证均保持不变。

## 风险与回退

- **风险 1**：`React.memo(MessageBubble)` 若遗漏某个依赖状态（如头像名片 `aria-expanded` 或交互卡片已被提交/取代），会导致局部按钮状态不刷新。已将 `avatarIdentityExpanded`、`threadSelected`、`interactiveReadOnly`、`interactiveSubmissionId`、`workHref`、`grouped`、`repeatedTime` 等全部作为显式原语属性传入 `MessageBubble`。
- **风险 2**：个人助手轮询关闭后若某条路径未接入实时事件。已核实 `contact-updates.ts`、`agent-status-cache.ts` 及所有 PA 相关 mutation 均实时更新/失效 `['personal-agent']`，且 `pending`/`unavailable`/`creation`/错误态仍保留 3s/5s 轮询。
- **回退**：直接回退本单元提交即可恢复原渲染与轮询配置。

## 一次性部署迁移

无。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 无常驻服务 | 不适用（纯前端组件渲染记忆化与查询轮询条件调整） | 不适用 | `cd src/IM/frontend && npx tsc -b` |

**Review 驱动方式**: 在本单元 worktree 内执行 `npm --prefix src/IM/frontend run check:interactive-assets`、`cd src/IM/frontend && npx tsc -b` 及 `npx vitest run src/features/chat/streaming-render-and-polling.test.tsx src/features/chat/components/message-pane.test.tsx src/features/chat/components/thread-column.test.tsx src/features/settings/models/models-page.test.tsx`（或全量 `npm --prefix src/IM/frontend test`），独立复核渲染次数、缓存命中率、轮询抑制与既有交互回归。

**验收前置**: Node v24.22.1、`src/IM/frontend/node_modules` 已安装、Python `.venv`（无需外部账号或常驻后端）。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | Web 流式渲染记忆化、产物缓存与轮询收敛 | 无 | 单组 | `message-pane.tsx`、`artifact-inventory.ts`、`chat-workspace-page.tsx`、`thread-column.tsx`、`personal-agent-entry.tsx`、`models-page.tsx` 及 `src/IM/frontend/src/features/chat/` 测试 | [reviewer] 主会话输入与流式展示、会话产物清单、话题侧栏输入及个人助手/模型页状态更新与变更前一致。[worker] 40 条消息会话打字触发 0 次气泡重绘、流式增量仅重绘当前流式消息；60 条历史消息流式增量期间历史产物零重扫；话题打字触发 0 次 `reconcileConfirmedMessages`；个人助手正常态与模型页隐藏标签页零空闲轮询；`tsc -b`、前端测试与所有 CI 门禁全绿。 |
