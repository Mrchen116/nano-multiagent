# Design Review: feat-1009-default-emoji-system

## Round 1

### Metadata

- **Reviewer**: Independent Gate 2 `change-design-reviewer` subagent (`76cfa2f6-1e5a-4004-9fe3-422bd5968307`)
- **Target**: `docs/changes/feat-1009-default-emoji-system/` (`spec.md`, `design.md`, and 4 delta-specs under `specs/`)
- **review_mode**: `full`
- **mode_reason**: Initial Gate 2 review (Round 1) covering requirement coverage, codebase factual assertions, architecture boundaries, 5-platform parity, delta-specs, Agent Context design, frontend experience boundaries, review plan, and milestones.
- **started_at**: `2026-12-18T02:38:54+09:00`
- **completed_at**: `2026-12-18T02:49:10+09:00`
- **duration**: `10m 16s`

### Verdict

**Changes Requested** — **4 CRITICAL / 3 WARNING**

方案整体产品定位清晰、双层表情体系（文本短码小表情 + 结构化贴纸）与「真人专属发送 / Agent 只读理解」的架构方向合理，但经对照 `.worktrees/feat-1009-default-emoji-system` 实际代码独立核验，发现 4 项会直接导致构建/运行失败、核心消息链路丢数据或违反审查证据底线的 CRITICAL 问题，以及 3 项需在实施前收口的 WARNING 问题。请修订 `design.md` 及相关 delta-spec 后提交复审。

### Coverage 与证据

- **现状与核心代码落点核查**（已直接读取 `.worktrees/feat-1009-default-emoji-system` 源码）：
  - 共享契约与代码生成：`packages/product-contracts/package.json`、`src/im-chat-http.ts`、`src/chat.ts`、`src/read-history.ts`、`src/desktop-http.ts`、`src/index.ts`、`src/im-gateway-results.ts`、`src/im-chat-frames.ts`、`scripts/generate-client-contracts.ts`、`scripts/generate-desktop-http.ts`、`package.json`。
  - Desktop Rust 宿主：`apps/desktop/src/read_history.rs`、`apps/desktop/src/generated_desktop_http.rs`。
  - IM 中心服务：`apps/im-server/src/schema.sql`、`db.ts`、`message-input.ts`、`message-records.ts`、`messaging.ts`、`message-attempts.ts`、`message-search.ts`、`lexical-search.ts`、`threads.ts`、`message-previews.ts`、`read-history.ts`、`work.ts`、`personal-agent.ts`、`collaboration.ts`、`conversation-actions.ts`、`pa-principal.ts`。
  - Agent 读取与 PA 审核链路：`packages/personal-assistant/src/single-thread.ts`、`inbox.ts`、`inbox-review.ts`、`global-agent.ts`、`tool-references.ts`、`personal-assistant.ts`、`attention.ts`。
  - Web 前端：`src/IM/frontend/src/features/chat/components/chat-composer.tsx`、`components/conversation-preview.ts`、`components/message-content-policy.ts`、`components/send-attempt-store.ts`、`components/optimistic-send-bubble.tsx`、`optimistic-send-store.ts`。
  - iOS 客户端：`src/IM/ios/NanoIM/Features/Chat/ChatModels.swift`、`ChatMessageView.swift`、`ConversationView.swift`、`ThreadView.swift`、`SendAttemptStore.swift`、`Storage/ChatRepository.swift`、`UI/MarkdownView.swift`。
  - 门禁脚本验证：运行 `./scripts/docs-check` 通过（260 sources / 77 routes）；核查 `scripts/check_change_unit_archived.py` 与 `scripts/check_platform_parity.py` 规则。
- **架构与职责判断**：
  - 将单一权威表情目录与纯解析/投影函数放在 `@nano/product-contracts/default-emojis`、由 Web / IM / PA 共享消费并以同源 JSON + 光栅化 PNG 供给 iOS，符合 `AGENTS.md` 架构红线（PA/Channels/IM 不 import DSH、不新增内核 HTTP 服务、复用既有结构化投影与乐观发送体系）。
  - 真人专属贴纸发送门禁在 `apps/im-server/src/messaging.ts` 与 `interactive`（仅 Agent 可发）对称实现、且不在 Agent 工具中暴露贴纸参数，职责边界清晰。
  - 问题集中在「多处真实组装落点漏改或错位」（Desktop `read_history.rs`、`work.ts`、`message-attempts.ts`、`message-records.ts`、`personal-agent.ts`、`send-attempt-store.ts`）以及「审查证据深度降级」。
- **Delta-spec 与 Milestone 核查**：
  - 4 个 delta-spec 均正确锚定已存在的 canonical target（`docs/specs/im/conversations-messages.md`、`web-chat-ux.md`、`ios-client.md`、`docs/specs/gateway/routing-delivery.md`），无 `MODIFIED` 误删既有 Scenario；但 `specs/im/conversations-messages.md` 中的桌面已读历史条款与 `R1-C1` 联动，需按收口方案同步调整，`specs/im/web-chat-ux.md` 漏掉了整条复制保真要求。
  - Milestone `M1-default-emoji-system` 单一交付组无并行文件冲突，但退出标准与 Runbook 需随 `R1-C4` / `R1-W3` 同步收紧。

### 历史问题闭环

无（首轮审查）。

### Issues

#### CRITICAL

- **`R1-C1` — 修改 `readHistoryText` 新增 `sticker` 字段会破坏 Desktop Rust 宿主的 `#[serde(deny_unknown_fields)]` 且与《五端对齐矩阵》`shared` 声明冲突**
  - **位置**：`design.md` §现状分析 (L11)、§接口与数据流 §1 (L102, L104)、§五端对齐矩阵 (L172-L173)；`specs/im/conversations-messages.md` (L9, L14)
  - **证据**：
    1. `packages/product-contracts/src/desktop-http.ts:1,133-136,157-158` 直接复用 `readHistoryText` 作为 Desktop 本地已读历史读写契约。
    2. `apps/desktop/src/read_history.rs:30-43` 的 `pub(crate) struct Entry` 带有 **`#[serde(deny_unknown_fields)]`**，仅接受 `id, root_id, author, sender_user_id, sender_type, text, created_at, position`，没有 `sticker` 字段。
    3. `package.json:10` 的 `pnpm check:client-contracts` 同时运行 `scripts/generate-desktop-http.ts --check`，改动 `readHistoryText` 会修改 `apps/desktop/src/generated_desktop_http.rs:417-433`（`valid_read_history_read_reply`），触及 `apps/desktop/`；而 `design.md` L104 漏提 `generate-desktop-http.ts` 且在五端矩阵声明 Desktop 为 `shared`（无宿主改动）。
    4. `apps/im-server/src/read-history.ts:116-117` 当前对 `text === ""` 的记录直接 `continue` 跳过（注释明示仅投影稳定可读文本，非文本字段留在服务端）。
  - **未修后果**：按现方案实施会导致 `pnpm check:client-contracts` 失败；若强行只改 TS 契约，Desktop 运行时 `POST /desktop/v1/read-history/write` 写入含 `sticker` 的条目时会被 Rust `deny_unknown_fields` 整批拒绝。
  - **修正要求**（明确二选一并同步更新 `design.md` 与 `specs/im/conversations-messages.md`）：
    - **选项 A（推荐，保持 Desktop `shared`）**：不改动 `packages/product-contracts/src/read-history.ts` schema；在 `apps/im-server/src/read-history.ts` 中对纯贴纸消息投影可读文本（如 `[贴纸: <label_zh>]`）填充 `text` 使其不被跳过，并同步调整 `design.md` 和 `specs/im/conversations-messages.md` 表述。
    - **选项 B（若需 Desktop 本地已读缓存原生渲染贴纸图）**：将 `Desktop (macOS)` 与 `Desktop (Windows)` 改为 `native-sync`，补齐 `apps/desktop/src/read_history.rs`（`Entry`/`Row` 结构与持久化）、`scripts/generate-desktop-http.ts` 重生成 `generated_desktop_http.rs` 及 `cargo test` 验证投影。

- **`R1-C2` — Agent `read_messages` / `search_messages`、用户搜索、话题摘要与 PA 审核的实际 IM 服务端落点遗漏，纯贴纸消息会被直接丢弃或投影为空白**
  - **位置**：`design.md` §现状分析 (L12-L13)、§接口与数据流 §2 (L116) & §4 (L148-L150)
  - **证据**：
    1. **Agent `read_messages` / `search_messages` 丢弃纯贴纸**：PA 侧 `read_messages` / `search_messages` 实际走 IM `conversation.query` → **`apps/im-server/src/work.ts:593-735`**（`design.md` 未列入该文件）。`work.ts:677` 硬过滤 `if (!m.content && !m.attachments.length && !m.interactive && !m.task_cards?.length) { offset++; part=0; continue; }`，纯贴纸消息会在到达 `tool-references.ts` 之前被静默跳过；`work.ts:619-662`（`projectItem`）与 `714-721`（`threadRootProjection`）均未投影 `m.sticker`；且 `packages/product-contracts/src/im-gateway-results.ts:86-91`（`queryPart`）被 `im-chat-frames.ts:191` 校验。
    2. **用户搜索返回空 `snippet` 且单字/符号查询漏搜**：`apps/im-server/src/messaging.ts:1614-1626` 生成搜索 `snippet` 仅读取 `message.content` 与 `row.interactive_search_text`，命中纯贴纸消息时返回空字符串 `""`；`apps/im-server/src/message-search.ts:159-174` 的 `fallbackLiteral`（单汉字或特殊符号触发）仅查 `m.content` 与 `i.search_text`，无法命中贴纸。
    3. **话题摘要落点错位与 Agent 话题上下文空白**：`latest_preview` / `recent_replies` 实际在 **`apps/im-server/src/message-records.ts:383-411`**（`threadSummary`）生成，而非 `threads.ts`；而 `apps/im-server/src/threads.ts:200-259`（`threadRelayMetadata` 与 `listAgentFollowedThreads`）中 SQL 仅选 `m.content`，若话题根或早期回复是纯贴纸，送给 Agent 的 `thread_root_excerpt`、`thread_earlier[i].excerpt` 与 `root_excerpt` 均为空。
    4. **PA 独立入站审核证据缺贴纸 & `collaboration.ts` 误引**：非 owner 同事消息的 `pa.input.context` 证据由 **`apps/im-server/src/personal-agent.ts:259-291`**（`messageEvidence` / `compactMessageEvidence`）投影并经 `im-gateway-results.ts:27-31` 校验，当前仅传 `content: message.content`（纯贴纸为 `""`）；`packages/personal-assistant/src/personal-assistant.ts:53-60` 的 `isAttachmentOnlyInput` 也未明确静态官方贴纸的免审/送审策略。同时 `design.md` L116 提及的 `apps/im-server/src/collaboration.ts:291` 仅作用于 `sender_user_id = agentUserId` 的 Agent 在途消息，不涉及真人贴纸。
  - **未修后果**：Agent 通过 `read_messages` / `search_messages` 完全看不到真人发的贴纸；搜索贴纸出现空白片段或单字搜不到；话题贴纸根/历史对 Agent 为空；外部成员向 PA 发贴纸时审核上下文为空。
  - **修正要求**：在 `design.md` 补齐 `apps/im-server/src/work.ts`、`apps/im-server/src/message-search.ts`、`apps/im-server/src/messaging.ts`（`searchMessages` snippet）、`apps/im-server/src/message-records.ts`（`threadSummary`）、`apps/im-server/src/threads.ts`（`threadRelayMetadata` / `listAgentFollowedThreads`）、`apps/im-server/src/personal-agent.ts`、`packages/product-contracts/src/im-gateway-results.ts` 的具体改造落点；明确封闭白名单 12 枚静态贴纸在 PA `personal-assistant.ts` 中的免审/送审规则；移除对 `collaboration.ts:291` 的不准确引用。

- **`R1-C3` — 核心持久化、幂等指纹与跨刷新恢复链路存在多处硬编码漏列，会导致历史丢贴纸、幂等失效与刷新后无法重试**
  - **位置**：`design.md` §现状分析 (L12, L14)、§接口与数据流 §1-§2 (L96-L116)
  - **证据**：
    1. `apps/im-server/src/message-records.ts:328-331`：`loadHistory(..., summary: true)` 显式列举了 `SELECT id, ..., awaiting_permission_at FROM scoped`（未使用 `SELECT m.*`）。Web/iOS 默认 `view=summary` 分页和 `messageContext`（`messaging.ts:2121` 固定 `summary=true`）均走该查询，漏列 `sticker_json` 将导致所有历史与定位消息丢失 `sticker`。
    2. `apps/im-server/src/message-records.ts:690-709`：`discardMessageProjectionInTx()` 回滚撤回的 Agent provisional 气泡（如 `NO_REPLY`）时，仅查 `content, attachments_json, created_at` 重算 `conversations.last_message_preview`，若前一条主消息为贴纸，会话列表预览将被覆盖为空。
    3. `apps/im-server/src/message-attempts.ts:21-52`：`messageAttemptPayload`、`contentFields` 与 `assertMessageAttempt` 未纳入 `sticker`。纯贴纸消息的 `content=""`、`attachments=[]`，相同 `Idempotency-Key` 提交不同贴纸不会触发 409 `message_attempt_conflict`。
    4. `packages/product-contracts/src/chat.ts:124-130, 148-166, 186-217`（`ChatReplyReference`、`projectChatReplyContext`、`ChatMessage`）与 `packages/product-contracts/src/index.ts:67-83`（`RelayInput['message']`）未在设计中明确 `sticker` 类型与 `projectChatReplyContext` 投影契约；且 `single-thread.ts:591` 在 `!quote.text && !quote.interactive` 时会引导模型多余调用 `read_messages`。
    5. `src/IM/frontend/src/features/chat/components/send-attempt-store.ts:9-14`：`SendAttemptPayload` 仅包含 `text` 与 `attachments`，未列入设计；浏览器刷新后 `hydrateOptimisticSends` 恢复未确认贴纸发送将丢失 `sticker`。
  - **未修后果**：历史页/定位页贴纸消失；Agent `NO_REPLY` 回滚清空贴纸预览；幂等冲突检测失效；前端刷新后失败贴纸无法重试。
  - **修正要求**：将上述 5 处明确纳入 `design.md` 涉及范围与接口/数据流设计，明确 `projectChatReplyContext` 投影格式及 `single-thread.ts:586-593` / `global-agent.ts:3211-3218` 对贴纸引用的消费规则。

- **`R1-C4` — 审查安排与 Runbook 降级了 `agent-context-review` 与 `product-journey-review` 的真实模型交互证据，违反 Gate 2 阻断底线**
  - **位置**：`design.md` §接口与数据流 §4 Validation (L165)、§本次审查安排 (L182-L183)、§Runbook for Reviewer (L205-L217)
  - **证据**：
    1. 按 `change-design-reviewer` 与 `agent-context-review` 强制规范：凡新增/修改模型可读状态与消息语义并影响模型理解与回应（`spec.md` 场景 4 及验收标准 4），实施审查默认必须取得**代表性真实模型的端到端交互证据**，不得以单测、受控桩或静态投影豁免。
    2. `design.md` L165 将真实模型交互降级为括号可选（「进入 Agent 上下文（或真实模型回复）」）；L182 编组 2 只要求「IM + 前端实服」；L207-L217 的 `Runbook for Reviewer` 只启动隔离 `apps/im-server` + Web 前端，完全没有启动 Node/Gateway（如 `./scripts/e2e-up.sh --profile daily`）的命令、健康检查与模型可用性前置（L217 反而写「无外部付费账号或第三方凭据依赖」）。
  - **未修后果**：实施阶段无法按 Runbook 验证 `spec.md` 场景 4 的真实模型理解与自然文字回应，导致 `agent-context-review` / `product-journey-review` 被迫以单测/静态投影替代或在实施审查阶段 `Blocked (Inconclusive)`。
  - **修正要求**：
    1. 在 `## 本次审查安排` 编组 2 & 编组 3 中将**真实 Node/Gateway + 代表性真实模型端到端交互**写为必需证据（去掉「或真实模型回复」的降级措辞），明确需亲自读取实际 LLM 请求日志 / `.dsh-runtime` 轨迹原件并观察真人发送官方贴纸（如「摸鱼中」/「收到！」）及含 `[狗头]` 小表情消息后的真实模型自然文字回应，同时核实 Agent 工具集无贴纸发送能力；
    2. 更新 `Runbook for Reviewer`，按 `docs/development/worktree-runtime.md` 复用 `./scripts/e2e-up.sh --profile daily` 列出 IM + Node/Gateway 启停命令、健康检查与模型可用性前置，并注明所有独立审查收口前禁止提前 `e2e-down.sh`。

#### WARNING

- **`R1-W1` — Agent Context 装配细节：Inbox `parts()` 空文本分片陷阱、贴纸字段重复冗余及实际函数名/路径偏差**
  - **位置**：`design.md` §接口与数据流 §4 (L146-L164)
  - **证据**：
    1. `packages/personal-assistant/src/inbox.ts:1199` 中 `for (let start = 0; start < text.length || start === 0; start += 6000)` 在 `text === ""` 时会强制产出空的 `{ type: "text", text: "" }` 分片。若直接附加 sticker part 而不抑制空文本分片，纯贴纸消息会被拆成 2 个 part（`partial: true`），并触发 `inbox.ts:1368`（`if (parts.length !== 1) continue;`），导致 `read_messages` 永远无法推进该贴纸的已读消费。
    2. `design.md` L158 同时在 `content: [{ type: "sticker", pack_id, sticker_id, label, meaning }]` 与消息顶层保留「可读 `sticker` 语义对象」，每条贴纸重复输出两份语义文本，增加无意义上下文噪音。
    3. `design.md` L149 写的函数名 `formatThreadMessageForWorker` 在 `packages/personal-assistant/src/global-agent.ts:3188` 实际名为 `formatDelegatedThreadMessage`；另 `packages/personal-assistant/src/inbox.ts:1315-1324` 的 `architectureHandoff` 仅读取 `$.message.content`，纯贴纸消息换根交接时会丢失语义。
  - **未修后果**：Inbox 纯贴纸出现空文本分片并破坏 `read_messages` 已读消费；上下文重复冗余；下游实现易遗漏 `architectureHandoff` 与正确方法入口。
  - **修正要求**：明确纯贴纸在 `inbox.ts:parts()` 仅产出单分片 `[[{ type: "sticker", ... }]]`（不附空文本 part）；去除顶层与 `content[0]` 的双份语义重复；修正方法名并补入 `architectureHandoff`。

- **`R1-W2` — Web 端整条复制、失败贴纸操作、英文预览优先级与界面取舍未收口，且关键旅程录屏保存路径偏离项目规范**
  - **位置**：`design.md` §现状分析 (L14)、§关键决策 (L80-L81)、§接口与数据流 §2 (L116)、§本次审查安排 — 关键旅程录屏 (L185)；`specs/im/web-chat-ux.md` (L9-L21)
  - **证据**：
    1. **整条复制丢失小表情/贴纸**：`src/IM/frontend/src/features/chat/components/message-content-policy.ts:382-538` 的 `serializeMessageBody` 遍历 DOM 文本，无 `textContent` 的 `<svg>` 将被序列化为空串；`design.md` 未约定内联小表情的复制属性（如 `data-emoji-token`）与大贴纸复制输出（`spec.md` 场景 3 明确要求复制保真），`specs/im/web-chat-ux.md` 也漏写了整条复制保真条款。
    2. **失败贴纸气泡误触发「重新编辑」**：`src/IM/frontend/src/features/chat/components/optimistic-send-bubble.tsx:68-74` 对 `failed_non_retryable` 点击 `!` 会触发 `onReedit` 回填输入框覆盖草稿；贴纸不可回填到输入框编辑，须明确贴纸失败气泡仅提供「重试」（可重试失败）与「删除」。
    3. **英文界面预览优先级**：`design.md` L116 让服务端 `last_message_preview` 写入中文兜底 `[贴纸: <label_zh>]`，须明确 Web `src/IM/frontend/src/features/chat/components/conversation-preview.ts`（`design.md` L14 路径漏了 `components/`）与 iOS `ChatListView` 优先按 `last_message_sticker` 本地化渲染，避免英文界面出现中文兜底。
    4. **前端体验设计与原型判断边界**：本次新增高频表情面板与无框贴纸呈现，按 `prototype-and-runbook.md` 须说明跳过 `prototype.html` 的理由或补充受影响入口的最小布局/交互契约（Web 表情按钮相对附件/发送按钮的顺序、390px 窄屏面板弹出形态与安全区、带引用条的无框贴纸排版归属）。
    5. **录屏保存路径违背 `docs/development/journey-recording.md:76`**：`design.md` L185 写「录屏保存于对话 artifact 目录」，规范要求保存到 `~/.cache/nano-evidence/journeys/feat-1009-default-emoji-system/`（含 `<NN>-<旅程>.mp4` 与 `README.md`），并在最终回复中给出本机绝对路径与章节；另建议将场景 4（向 Agent 发贴纸/小表情并观察自然回复）纳入录屏。
  - **未修后果**：复制含小表情/贴纸消息丢内容、英文列表露出中文标签、失败贴纸误污染输入框草稿、录屏保存位置不合规导致验收交接返工。
  - **修正要求**：在 `design.md` 补齐上述 5 项设计收口与正确路径，并在 `specs/im/web-chat-ux.md` 补入整条复制保真条款。

- **`R1-W3` — iOS 原生界面验证深度与实现落点（路径与渲染方式）未对齐规范与源码**
  - **位置**：`design.md` §现状分析 (L15, L35)、§五端对齐矩阵 (L174)、§Runbook for Reviewer (L214)
  - **证据**：
    1. 按 `docs/development/frontend-experience.md:14` 与 `prototype-and-runbook.md:39`，「iOS 布局、导航、手势、键盘、无障碍」变更应在真实 iOS 客户端（模拟器）实测；本次 iOS 新增完整原生 `EmojiPickerSheet`、输入框原子退格、气泡内联表情放大与无框贴纸布局，但 `design.md` 仅安排了 `build.sh build` + `NanoIMTests`，未安排模拟器实测/截图，也未按 `frontend-experience.md:17` 显式声明「未实测 iOS 界面、不在 `review.md` 宣称 iOS 体验 pass」的边界。
    2. `design.md` L15 将 `ChatRepository.swift` 和 `MarkdownView.swift` 路径写为 `Features/Chat/`，实际位于 `src/IM/ios/NanoIM/Storage/ChatRepository.swift` 与 `src/IM/ios/NanoIM/UI/MarkdownView.swift`。
    3. `MarkdownView.swift:20` 的 `TaskTagMarkdownTextView` 仅用于含任务标签的段落；对普通真人消息内联小表情若全部套 `UIViewRepresentable` `UITextView` 代价较高，设计应明确普通气泡优先用 SwiftUI `Text` + `Image` 拼接（仅含任务标签的段落走 `TaskTagUITextView` `NSTextAttachment`），并明确 `ChatRepository.swift` 新增 migration（如 `v14_default_emoji_stickers` 扩展 `conversations.last_message_sticker_json` 与 `pending_sends` 贴纸字段）和 `SendAttemptStore.swift` 兼容方案。
  - **未修后果**：iOS 原生交互/排版缺少真机或模拟器观察，或验收阶段误签体验 pass；按错误路径/重型方案实施增加 iOS 维护与排版风险。
  - **修正要求**：明确 iOS 模拟器实测（或按规则显式声明仅编译+单测的证据边界），修正 Swift 文件路径并收口 iOS 渲染策略与 `v14` 本地存储迁移方案。

### Recommendations

- **`R1-R1` — 补充随包内置 Skill 核对结论**：按 `docs/development/change-workflow.md`「随包内置 Skill 同步」要求，在 `design.md` 中显式记录对 `packages/personal-assistant/assets/skills/`（尤其 `nanoassistant-docs`）的核对结论（确认无需同步或说明同步范围），减少收尾阶段重复确认。
- **`R1-R2` — 明确 SVG → iOS 3x PNG 光栅化脚本路径与防漂移机制**：在 `design.md` 中指明确定性资产生成脚本的路径（如 `scripts/generate-default-emoji-assets.mjs`）及核验方式，便于后续增改默认表情包时复用。


### Author Resolutions (for Round 1)

- **`R1-C1`**：采用选项 A，保持 `packages/product-contracts/src/read-history.ts` 与 `apps/desktop` 零改动以维持 Desktop `shared` 边界；由 `apps/im-server/src/read-history.ts` 对纯贴纸消息投影可读兜底文本（`[贴纸: <label_zh>]`），已同步更新 `design.md` 与 `specs/im/conversations-messages.md`。
- **`R1-C2`**：已在 `design.md` 补齐 `apps/im-server/src/work.ts`（L677 空消息过滤放行 + `projectItem`/`threadRootProjection`）、`packages/product-contracts/src/im-gateway-results.ts`（`queryPart` sticker 联合分支）、`messaging.ts`（`searchMessages` 贴纸 snippet）、`message-search.ts`（`fallbackLiteral` 单字/符号匹配）、`message-records.ts`（`threadSummary`）、`threads.ts`（`threadRelayMetadata`/`listAgentFollowedThreads`）与 `personal-agent.ts`（`messageEvidence`/`compactMessageEvidence`）全链路落点，明确 12 枚静态官方贴纸的 PA 策略并移除对 `collaboration.ts:291` 的不准确引用。
- **`R1-C3`**：已在 `design.md` 补齐 `message-records.ts:328-331`（`loadHistory` summary 显式列）、`message-records.ts:690-709`（`discardMessageProjectionInTx`）、`message-attempts.ts`（幂等指纹含 `sticker` 触发 409）、`packages/product-contracts/src/chat.ts`（`ChatReplyReference` & `projectChatReplyContext` + 避免 `single-thread.ts:591` 多余 `read_messages` 提示）及 `src/IM/frontend/src/features/chat/components/send-attempt-store.ts`（刷新恢复 `sticker`）。
- **`R1-C4`**：已在 `design.md` `## 本次审查安排`、`## 接口与数据流 §4`、`## Runbook for Reviewer` 与 `## Milestones` 中移除真实模型可选降级措辞，明确使用 `./scripts/e2e-up.sh --profile daily` 隔离实栈（含真实模型、`config/e2e/gateway.yaml`、`.e2e-daily.json`、`.dsh-runtime` 与 `/Users/czj/Repos/LLM_PROXY/logs`）取得真实模型端到端交互原件，且审查收口前禁止提前 `e2e-down.sh`。
- **`R1-W1`**：已明确 `inbox.ts:parts()` 对纯贴纸抑制空文本分片仅产出单分片 `[[{ type: 'sticker', ... }]]`（保证 `recordQueryRead` 正常推进已读）、消除顶层与 `content[0]` 双份重复、修正方法名为 `formatDelegatedThreadMessage` 并纳入 `inbox.ts:architectureHandoff`。
- **`R1-W2`**：已在 `design.md` 与 `specs/im/web-chat-ux.md` 补齐整条复制保真（`data-emoji-token` / `data-sticker-label`）、贴纸失败气泡禁用 `onReedit`、中英文预览优先读 `last_message_sticker`、修正 `components/conversation-preview.ts` 路径、写清按钮布局/390px 窄屏/引用贴纸与跳过原型理由，并将录屏路径修正为 `~/.cache/nano-evidence/journeys/feat-1009-default-emoji-system/`（含场景 4 真实 Agent 互动）。
- **`R1-W3`**：已修正 `Storage/ChatRepository.swift` 与 `UI/MarkdownView.swift` 路径，收口轻量 SwiftUI `Text`+`Image` 渲染策略与 `v14_default_emoji_stickers` 迁移、`SendAttemptStore.swift` 兼容性，并明确本机 iPhone 17 Pro 模拟器 `unit-test` 及如实标注界面体验边界的约定。
- **`R1-R1` / `R1-R2`**：已补充随包内置 Skill 核对结论（无需修改）及确定性资产生成脚本路径 `scripts/generate-default-emoji-assets.mjs`（含 `--check`）。

---

## Round 2

### Metadata

- **Reviewer**: Independent Gate 2 `change-design-reviewer` subagent (`76cfa2f6-1e5a-4004-9fe3-422bd5968307`)
- **Target**: `docs/changes/feat-1009-default-emoji-system/` (`design.md`, `specs/im/conversations-messages.md`, `specs/im/web-chat-ux.md`)
- **review_mode**: `delta`
- **mode_reason**: Focused Round 2 verification of all 7 Round 1 findings (`R1-C1`..`R1-C4`, `R1-W1`..`R1-W3`) and the bounded design delta (Option A Desktop read-history freeze, added IM/PA/frontend/iOS touchpoints, upgraded `--profile daily` Runbook & real-model review plan); core product requirements, architecture boundaries, and milestone decomposition remain unchanged (`retained_from: Round 1`).
- **started_at**: `2026-12-18T02:53:43+09:00`
- **completed_at**: `2026-12-18T02:55:20+09:00`
- **duration**: `1m 37s`

### Verdict

**Approved** — **0 CRITICAL / 0 WARNING**

Round 1 提出的全部 4 项 CRITICAL 与 3 项 WARNING（及 2 项可选建议）均已在 `design.md`、`specs/im/conversations-messages.md` 与 `specs/im/web-chat-ux.md` 中完整闭环，无新引入的架构冲突、契约断层或证据降级；Gate 2 设计审查通过，可进入实施阶段。

### Coverage 与证据

- **未受影响范围（`retained_from: Round 1`）**：核心需求覆盖（`spec.md`）、`@nano/product-contracts/default-emojis` 单一目录架构、真人专属发送 / Agent 只读边界、`specs/im/ios-client.md` 与 `specs/gateway/routing-delivery.md` 锚点及 Milestone `M1-default-emoji-system` 无并行冲突，沿用 Round 1 核验结论。
- **本轮增量核验**：
  - 逐行复核修订后的 `design.md`（L1-L273）、`specs/im/conversations-messages.md`（L1-L19）与 `specs/im/web-chat-ux.md`（L1-L21）。
  - 核实 `Option A` 冻结 `packages/product-contracts/src/read-history.ts` 与 `apps/desktop/src/read_history.rs`（`#[serde(deny_unknown_fields)]`）完全兼容，且与《五端对齐矩阵》Desktop `shared` 一致。
  - 独立执行 `python3 scripts/dev_host.py check`、`ls -d /Users/czj/Repos/nano-multiagent/config/e2e/gateway.yaml /Users/czj/Repos/LLM_PROXY/logs /opt/homebrew/bin/ffmpeg` 与 `./scripts/docs-check`（260 maintained Markdown sources, 77 required routes），确认 Runbook 所列验收前置与文档完整性全部就绪。

### 历史问题闭环

| 原 Issue ID | Author Resolution 摘要 | 本轮核验依据 | 状态 |
|---|---|---|---|
| `R1-C1` | 采纳选项 A：不改 `read-history.ts` 与 `apps/desktop`，由 `apps/im-server/src/read-history.ts` 为纯贴纸投影可读文本 `[贴纸: <label_zh>]` | `design.md` L14, L26, L45, L99-100, L124, L219-220 与 `specs/im/conversations-messages.md` L9, L14 均已同步收口，保持 `apps/desktop/src/read_history.rs` 与 `generated_desktop_http.rs` 零侵入 | `closed` |
| `R1-C2` | 补齐 `work.ts`、`im-gateway-results.ts`、`messaging.ts`（`searchMessages`）、`message-search.ts`、`message-records.ts`（`threadSummary`）、`threads.ts`、`personal-agent.ts` 落点并移除 `collaboration.ts:291` 误引 | `design.md` L21-27, L123, L137, L142, L144-149, L184 精确对应源码实际行号与数据流，`work.ts:677` 过滤、单字回退、搜索 snippet、话题摘要与 PA 审核证据全部闭合 | `closed` |
| `R1-C3` | 补齐 `loadHistory(..., summary: true)`、`discardMessageProjectionInTx`、`message-attempts.ts`（409 冲突）、`chat.ts`（`projectChatReplyContext` + `single-thread.ts:591`）与 `components/send-attempt-store.ts` | `design.md` L13, L20-21, L37, L122, L138-143, L189 与 `specs/im/conversations-messages.md` L9, L18-19、`specs/im/web-chat-ux.md` L9, L19-21 全部完整落地 | `closed` |
| `R1-C4` | 取消真实模型可选降级，改为基于 `./scripts/e2e-up.sh --profile daily` 隔离实栈取得 `.e2e-daily.json`、`.dsh-runtime` 与 LLM 日志原件，补全 Runbook 与验收前置 | `design.md` L201-203, L228-230, L252-267, L273 要求明确；已实测 `dev_host.py check`、`config/e2e/gateway.yaml`、`/Users/czj/Repos/LLM_PROXY/logs` 与 `ffmpeg` 均就绪，且注明审查收口前禁止 `e2e-down.sh` | `closed` |
| `R1-W1` | 明确 `inbox.ts:parts()` 纯贴纸抑制空文本仅产单分片、消除顶层重复语义、修正 `formatDelegatedThreadMessage` 并纳入 `architectureHandoff` | `design.md` L30-32, L181-190, L194-195, L199 已全部收口 | `closed` |
| `R1-W2` | 补齐 `data-emoji-token` / `data-sticker-label` 整条复制保真、失败贴纸禁用 `onReedit`、优先读 `last_message_sticker`、修正 `components/conversation-preview.ts` 路径、写清按钮/窄屏/引用排版与跳过原型理由，录屏改为 `~/.cache/nano-evidence/journeys/feat-1009-default-emoji-system/` | `design.md` L37, L102-107, L232, L262 与 `specs/im/web-chat-ux.md` L9, L15, L20-21 完整对齐 `docs/development/journey-recording.md` | `closed` |
| `R1-W3` | 修正 `Storage/ChatRepository.swift` 与 `UI/MarkdownView.swift` 路径，收口轻量 SwiftUI `Text`+`Image` 渲染、`v14_default_emoji_stickers` 迁移与 `SendAttemptStore.swift` 兼容，明确模拟器 `unit-test` 与界面体验边界 | `design.md` L40, L56, L205-212, L221, L261 已完整收口，符合 `docs/development/frontend-experience.md` | `closed` |

### Issues

无。

### Recommendations

无新增建议（`R1-R1` 与 `R1-R2` 已在 `design.md` L15, L48, L97, L259 采纳落实）。

