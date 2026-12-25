# 延后参考笔记：侧边话题常驻标题方案（非 feat-1144 范围）

> **非规范参考声明**：2026-12-24 J 决定将本单拆分为两个独立 unit——`feat-1144` 仅覆盖「主会话与侧边话题首次未读顶部定位、未读分隔线与话题回到底部」。本文件仅保留前期已完成的需求原型、仓库先例调研与技术设计草稿，供未来正式新建「话题常驻标题」新 unit 时参考。**本文档不构成 `feat-1144` 的范围、契约或实施承诺，亦不代表已立项第二单。**

## 1. J 已表达的产品方向与最新偏好

- **产品形态**：侧边话题顶栏常驻显示稳定事由短标题（前期 [prototype.html](prototype.html) 方案 A），不做顶栏下拉原文浮层；点击话题顶栏标题平滑回到话题开头，改名使用独立入口；桌面与移动端通知同步复用该标题。
- **三层兜底优先级**：
  1. 用户手动改名（永久锁定，不被系统覆盖）；
  2. Agent 参与话题首轮实质性回复后一次性自动提炼稳定短标题（后续“好的/继续”类短回复与同群其他 Agent 不覆写）；
  3. 0ms 清理 Markdown / 提及后的根消息首句兜底（纯媒体展示可读标签）。
- **模型 API / Harness 最新方向（待未来新 unit 正式对齐，暂未定稿）**：
  - J 2026-12-24 初步倾向：**「大概就是优先走审核 LLM 的 API」**（即节点配置了 `tool_approval_model` / 轻量审核 LLM API 时优先直调 API，而非一律强行跟外部 CLI Agent 走慢速 CLI 冷启）。
  - 同时须保留前期共识边界：**仅安装了外部 CLI Harness、没有单独 LLM API Key 的用户**仍需作为正常场景兜底（可复用 `ROLE.md` 签名的 `cliSignature` 隔离无工具一次性调用）。
  - 注意：此前 R1/R2 稿中「默认严格跟随回复 Agent 自身引擎」不再视为已定结论，未来开新 unit 时以「审核 LLM API 优先 + 无 API 自动回退外部 CLI Harness」为起点重新与 J 对齐。

## 2. 前期已核实的仓库事实（`origin/develop @ 2178374a0`）

- **两处现有先例**：
  - **LLM 审核（`packages/dsh-integration/src/policy/classifier.ts`）**：纯 DSH `ctx.llm.stream`，模型来自 `config.approval?.reviewer`（由 `apps/node/src/configuration.ts:394-398` 注入 `tool_approval_model`），先 `ctx.llm.resolveModelInfo` 选支持的最低推理档位并预留足够 `maxTokens`（≥ 2048，防推理模型在思考链截断）；外部 CLI Agent 当前跳过审核。
  - **`ROLE.md` 自动个性签名（`apps/im-server/src/agent-signatures.ts`、`apps/node/src/agent-signatures.ts`、`packages/dsh-integration/src/index.ts:1048`、`packages/cli-runtime/src/runtime/cli-main-runtime.ts:950`、`packages/cli-runtime/src/drivers/signature.ts`）**：已实现 DSH + Claude / Codex / Antigravity / ACP 双轨无工具只读隔离一次性调用（当前仅限制在 `mode === 'global' && !personal`，未来可泛化为 `runtime.oneshot_text` 放开 PA 与 SingleThread，并加入 `apps/node/src/runtime-partitions.ts:582` `readOnly` 白名单及参数化 `timeoutMs`）。
- **未来新 unit 需补齐的关键注册点与触点（均已在前期 Gate 2 审查中核实）**：
  - 服务端数据表 `thread_titles`（`source`, `status`, `claimed_agent_id`, `generation`, `attempts`, `retry_at`）与每节点并发限流（如 2 并发）。
  - 契约登记：`packages/product-contracts/src/im-http-routes.ts`（`PATCH .../threads/:root_id/title`）、`im-user-events.ts`（`thread.title_updated`）、`chat.ts`（`UnreadThreadSummary` / `ChatMessage['thread']`）、`node-rpc.ts`、`apps/im-server/src/node-rpc-policy.ts`（`timed(60_000)`）。
  - Agent 实质性回复 4 条入口：`chat-streaming.ts`、`messaging.ts:publishAgent`、`messaging.ts:send`、`personal-actions.ts`（PA `type='agent'` 复核投递），且对齐 `requireAgentContent` 排除 `NO_REPLY` 及纯 `tool_calls` 空终态。
  - 三端通知渲染与同会话多话题抑制：`apps/im-server/src/notification-projector.ts`（批量预取 `thread_title` 写入 `UserStreamNotificationHint`）、Desktop `apps/desktop/src/notifications/classification.rs`（`?thread=` 精细聚焦抑制）、Web `agent-completion-accumulator.ts` / `agent-completion-notifier.tsx`（独立 `tag: im-thread-${cid}-${rootId}`）/ `use-global-message-toast.ts` / `App.tsx` / `in-app-toast.tsx`、iOS `ChatEventProcessor.swift` / `ChatText.swift` / `NanoIMApp.swift:899-917`。
  - 与 `#925` 四栏布局协同：`360px` 最小宽单行截断、面包屑与标题点击分离、编辑态 `Escape` 防误退聚焦。
