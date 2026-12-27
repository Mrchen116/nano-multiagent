# bugfix-1083-chat-message-list-render-perf: Review

## 范围与版本

- 本次问题与修复记录：[fix.md](fix.md)
- Reviewed HEAD：`0cbc5c83588867fd291242b95a2bdaafb07be4fe`
- 基线范围：`origin/develop`（`612716f1c`，含已合入的 PR #868 `bugfix-1079` 滚动状态机）.. `0cbc5c83588867fd291242b95a2bdaafb07be4fe`
- 整体结论：`Approved`

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| `availableMessageIds` 解耦（`AvailableMessageIdsContext` + `ReplyProcessRow` 原始掩码订阅）与存量 `MessageBubble` `React.memo` 稳定性 | `change-code-review`（独立只读 subagent `3bb45890-4dd7-4a7f-a95c-d953a91d5af3`；合并 `origin/develop` 后由实施者复跑全量相关测试与构建） | `pass` | 已从 `<MessageBubble>` 移除 `availableMessageIds` prop；`ThreadColumn` 位于 Provider 之外且显式传参双重隔离；`HistoryProcessRows` 经 `{...navigation}` 继承上下文订阅；覆盖 `draft` / `revalidation` / `segment_handoff` 全部种类；`message-list-render-perf.test.tsx` 验证 prepend 10 / append 1 时 50 个存量气泡 0 重渲染且展开态 `ReplyProcessRow` 动态更新。 |
| `AvatarIdentities` 原地更新与按 ID 订阅、`actorsEqual` 与 `chatActors` 稳定化 | `change-code-review`（独立只读 subagent `3bb45890-4dd7-4a7f-a95c-d953a91d5af3`） | `pass` | 拆分更新与卸载 `useLayoutEffect`，采纳评审 nit 将 `sourceToken` 改为 `useState(() => ({}))`；`actorsEqual` 覆盖全部原始 `Actor` 字段；完整保留优先级、`avatar_version`（`undefined` / `null` / `string`）合并、同优先级插入序 tie-breaking 与外部影子发送者隔离；`person-avatar-consistency.test.tsx`（10/10）、`pair-avatar.test.tsx`（4/4）与新增单测均通过。 |
| `MarkdownCodeBlock` 共享 `ResizeObserver` 分批测量（先读后写、消除挂载同步回流） | `change-code-review`（独立只读 subagent `3bb45890-4dd7-4a7f-a95c-d953a91d5af3`） | `pass` | `useLayoutEffect` 内零同步 `getBoundingClientRect` 读取；按构造函数复用共享 `ResizeObserver` + `WeakMap`，回调严格执行 Phase 1 只读采集（优先 `borderBoxSize`，缺失时回退 `getBoundingClientRect`）后再 Phase 2 只写变更 `minBlockSize`，保留 WebKit 滚动条外高预留并用 `unobserve?.(pre)` 兼容精简替身。 |
| 边界约束与与 PR #868（`bugfix-1079`）合并一致性 | 实施者自检 + 独立只读审查 | `aligned` | 独立审查确认未改动 `scrollToLatestBottom` / `maybeLoadOlderFromScroll` / `restoreHistoryAnchor`；与 `origin/develop`（`612716f1c`）无冲突自动合并；合并后 `tsc -b`、`vite build` 及 8 个聊天测试文件（185/185，含 `message-pane.test.tsx` 140/140、`draft-sidebar-scroll-fixes.test.tsx` 8/8、`sidebar-nav-and-scroll.test.tsx` 6/6）全绿。 |
| Current Spec 核对（`docs/specs/im/conversations-messages.md`） | `change-code-review`（独立只读 subagent `3bb45890-4dd7-4a7f-a95c-d953a91d5af3`） | `no spec delta` | 3 项改动均为渲染与 DOM 测量调度内部性能优化，不改变既有 IM 协议或用户可见功能契约，无需修改长期 spec。 |

## Findings 与关闭

- 无阻塞 findings（0 项）。
- 已采纳非阻塞 nit：`avatar.tsx` 中 `sourceToken` 由 `useMemo(() => ({}), [])` 改为 `useState(() => ({}))[0]`，与 `local` 目录实例生命周期语义保持一致；补齐 `message-list-render-perf.test.tsx` 中 `revalidation` 条目的必填字段 `source_messages: []`。
- 其余非阻塞备注（不阻断交付）：
  - 若非参与者 Agent 在历史中出现两个不同 `actorAvatarId` 交错，按原 `key` 位置原地覆盖可能改变 `agent:<id>` alias tie-breaking；实际产品中罕见，保留当前实现以保住数组引用稳定性。
  - 若未来存在“挂载即默认展开”的 `ReplyProcessRow` 且同一 commit 新增引用消息，passive subscribe 会晚于 `useLayoutEffect` 在 paint 后校正；当前 UI 默认 `expanded = false`，已展开行在 layout 阶段同步更新。
  - 测试暂未覆盖 `revalidation.source_messages`、`segment_handoff.successor_message_id` 与异步 `HistoryProcessRows` 子分支。

## 流程收口

- 重要目标和关键修复覆盖：3 项已核实渲染性能根因均已修复并通过确定性回归测试、类型检查、生产构建与合并 `bugfix-1079` 后的全套聊天测试。
- 开放问题：无
- 临时测试资源回收：无长驻进程或临时端口；worktree 内离线依赖与构建产物（`packages/product-contracts/lib/`、`src/IM/frontend/node_modules/`、`src/IM/frontend/dist/`、`tsconfig.app.tsbuildinfo`）均已 gitignore 且未提交。
- 交付范围与剩余事项：归档本 unit 并推送分支 `unit/bugfix-1083-chat-message-list-render-perf` 创建目标为 `develop` 的 PR，等待评审与合入；worktree 按合入后清理规则保留至 PR 合入。
