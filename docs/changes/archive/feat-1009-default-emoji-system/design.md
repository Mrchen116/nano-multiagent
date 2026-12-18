# feat-1009: 默认表情包体系（内联小表情 + Crewden 官方贴纸包）— 技术方案

> 对齐: spec.md v1

## Changelog

## 现状分析

### 涉及范围

- **共享契约与单一权威目录**：
  - `packages/product-contracts/src/default-emojis.ts`（新增并导出 `./default-emojis`）：36 枚内联小表情 + 12 枚「Crewden 团子」大贴纸的单一权威目录及纯解析/语义投影函数；
  - `packages/product-contracts/src/chat.ts`、`im-chat-http.ts`、`im-gateway-results.ts`、`index.ts`：新增 `MessageSticker`、`sticker`、`last_message_sticker`、`ChatReplyReference.sticker`、`projectChatReplyContext` 贴纸引用投影及 `queryPart` / `messageEvidence` 贴纸支持；
  - **不改动** `packages/product-contracts/src/read-history.ts`（保持 `apps/desktop/src/read_history.rs` 的 `#[serde(deny_unknown_fields)]` 与 `generated_desktop_http.rs` 完全零侵入）；
  - `src/IM/shared/default-emoji-catalog.json` + 确定性资产生成脚本 `scripts/generate-default-emoji-assets.mjs`（同步生成 iOS `Assets.xcassets/DefaultEmojis/` 3x PNG 与共享目录 JSON，提供 `--check` 防漂移）；
  - 运行 `pnpm exec tsx scripts/generate-client-contracts.ts` 更新 `src/IM/ios/NanoIM/Client/GeneratedContracts.swift`、`src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js` 与 `apps/desktop/src/generated_contracts.rs`（验证 `pnpm check:client-contracts` 与 `pnpm inventory:contracts`）。
- **IM 中心服务（`apps/im-server/src/`）**：
  - `schema.sql`、`db.ts`：`messages` 表新增可空 `sticker_json TEXT` 列（启动幂等 `addColumn`）；
  - `message-input.ts`、`messaging.ts`：`sticker` 解析、真人专属 403 门禁、目录 422 校验、互斥负载校验、`last_message_sticker` 与兜底预览投影、`searchMessages` 贴纸 `snippet` 生成；
  - `message-attempts.ts`：将 `sticker` 纳入 `messageAttemptPayload`、`contentFields` 与 `assertMessageAttempt`，确保同幂等键不同贴纸返回 409；
  - `message-records.ts`：持久化与投影 `sticker`、`loadHistory(..., summary: true)` 显式 `SELECT` 补入 `sticker_json`、`threadSummary`（`latest_preview`/`recent_replies`）支持贴纸预览、`discardMessageProjectionInTx` 回滚重算 `last_message_preview` 时保留前一条贴纸兜底预览；
  - `threads.ts`：`threadRelayMetadata` 与 `listAgentFollowedThreads` 补查 `m.sticker_json` 并在贴纸根/早期回复时投影 `formatStickerForAgent`；
  - `work.ts`：`conversation.query`（`read_messages` / `search_messages` 后端）放行纯贴纸消息（L677 空消息过滤条件加入 `&& !m.sticker`），在 `projectItem` 与 `threadRootProjection` 投影贴纸结构化分片；
  - `message-search.ts`、`lexical-search.ts`：FTS 索引并入贴纸中英文名与关键词，`fallbackLiteral` 单字/符号回退查询同步匹配贴纸；
  - `message-previews.ts`：站内消息引用预览卡片（`available` 分支）携带 `sticker` 并生成可读 `content_excerpt`；
  - `read-history.ts`：对纯贴纸消息在 `text` 中投影可读兜底文本（`[贴纸: <label_zh>]`），保持桌面已读历史契约兼容且不跳过贴纸条目；
  - `personal-agent.ts`：`messageEvidence` / `compactMessageEvidence` 在纯贴纸消息时投影规范贴纸语义文本供 PA 审核/观察上下文使用。
- **Agent 读取链路（`packages/personal-assistant/src/`）**：
  - `single-thread.ts`：`messageContent` 与 `reply_to` 引用投影（纯贴纸输出清晰语义行且不触发多余 `read_messages` 提示；含内置小表情保留原话并附一行去重语义注释）；
  - `inbox.ts`：`parts()` 对纯贴纸仅产出单分片 `[[{ type: 'sticker', pack_id, sticker_id, label, meaning }]]`（**不产出空文本分片**，保证 `parts.length === 1` 不破坏 L1368 `recordQueryRead` 已读推进）；`architectureHandoff`（L1315）保留贴纸可读摘要；
  - `global-agent.ts`：`formatDelegatedThreadMessage`（L3188）与引用投影支持贴纸与内联小表情说明；
  - `tool-references.ts`：`projectMessageRecord` 保留 `content` 中的 sticker 结构化分片与消息内小表情语义列表，不在顶层重复第二份贴纸语义；
  - `personal-assistant.ts`：明确封闭白名单 24 枚官方贴纸不视为无效空消息，在观察/审核中携带其规范名称与语义。
  - **严格禁发**：不修改 `send_message`、`thread_reply`、`send_user_message` schema，不新增任何 Agent 贴纸/表情发送能力。
- **Web 前端（兼 macOS / Windows Desktop 共享主界面，`src/IM/frontend/src/`）**：
  - 新增 `features/chat/emoji/`：`emoji-art.tsx`（64 枚 Crewden 风格矢量小表情 + 24 枚 Crewden 团子大贴纸 SVG 渲染与元数据绑定）、`emoji-picker.tsx`（含搜索、最近使用、双页签与窄屏自适应）、`emoji-recent-store.ts`（按账号持久化最近使用）、`inline-emoji-text.tsx`（真人消息内联渲染与 1–3 枚纯小表情放大）、`composer-emoji.ts`（光标插入与原子退格）；
  - 更新 `features/chat/components/chat-composer.tsx`、`composer-controls.tsx`、`composer-draft-store.ts`、`message-pane.tsx`、`thread-column.tsx`、`optimistic-send-bubble.tsx`、`send-attempt-store.ts`、`conversation-preview.ts`、`message-content-policy.ts`，以及 `features/chat/optimistic-send-store.ts`、`chat-api.ts`、`chat-types.ts`、`styles/global.css`、`i18n/` 中英文资源。
- **iOS 原生客户端（`src/IM/ios/NanoIM/`）**：
  - 新增 `Features/Chat/DefaultEmojiCatalog.swift`、`Features/Chat/EmojiPickerSheet.swift` 及 `Assets.xcassets/DefaultEmojis/`（同源 3x 高清 PNG + `default-emoji-catalog.dataset`）；
  - 更新 `Features/Chat/ChatModels.swift`、`Features/Chat/ChatText.swift`、`Features/Chat/ChatAPI.swift`、`Features/Chat/ChatStore.swift`、`Features/Chat/SendAttemptStore.swift`、`Features/Chat/ChatMessageView.swift`、`Features/Chat/ChatListView.swift`、`Features/Chat/ConversationView.swift`、`Features/Chat/ThreadView.swift`、`Storage/ChatRepository.swift`、`UI/MarkdownView.swift`。

### 既有约束

- **架构红线（`AGENTS.md` / `SPEC.md`）**：PA/Channels/IM 不 import DSH；`packages/product-contracts` 是唯一跨包共享契约层；不新增内核 HTTP 服务。
- **Desktop 已读历史契约冻结边界**：`apps/desktop/src/read_history.rs` 的 `Entry` 使用 `#[serde(deny_unknown_fields)]`，且由 `scripts/generate-desktop-http.ts --check`（属于 `pnpm check:client-contracts`）强制校验，因此保持 `readHistoryText` schema 不变，由 `apps/im-server/src/read-history.ts` 投影可读贴纸文本以维持 Desktop `shared` 边界。
- **消息角色权限对称性**：`apps/im-server/src/messaging.ts:945` 对 `interactive` 实施「仅 Agent 可发」403 拦截；本 unit 对 `sticker` 实施对称的「仅真人可发」403 拦截。
- **内置静态资源隔离**：默认表情与大贴纸随客户端内置，不进入受保护会话附件体系，零网络依赖且不产生跨账号受保护媒体泄漏。
- **随包内置 Skill 核对结论**：已核对 `packages/personal-assistant/assets/skills/`（含 `nanoassistant-docs` 及各专项 Skill），本次未新增、重命名或修改任何 Agent 可调用工具参数、Feature 依赖、配置项或工作模式（Agent 不获得发送贴纸/表情能力），因此无需修改随包内置 Skills。

### 可复用能力

- **Crewden 视觉风格资产（用）**：复用 `assistant-portrait.tsx`、`src/IM/shared/portrait-palette.json`、`showcase-illustrations.tsx` 的糖果色板、圆润深墨描边与有机团子形态语言绘制全套 48 枚表情与贴纸。
- **Composer 实体偏移与原生原子退格（用）**：复用 `chat-composer.tsx` 的 `shiftTaskLinksForEdit`、`resolveMentionSpans` 及 `beforeinput` + `keydown` 监听，实现内联小表情光标插入与单键整枚退格而不破坏 `@提及` 和任务标签。
- **结构化列表预览模式（用）**：复用 `last_message_card` 链路（`messaging.ts` → `components/conversation-preview.ts` → `ChatModels.swift` / `ChatListView.swift` / `Storage/ChatRepository.swift`）实现 `last_message_sticker` 优先本地化展示。
- **0ms 乐观发送与幂等持久化（用）**：复用 Web `optimistic-send-store.ts` + `components/send-attempt-store.ts` 与 iOS `ChatStore.enqueueSend` + `SendAttemptStore.swift` 承载贴纸乐观发送与刷新/重启后恢复。
- **iOS 自动源码同步与轻量渲染（用）**：`NanoIM.xcodeproj` 采用 `PBXFileSystemSynchronizedRootGroup`，新增 Swift 与 `Assets.xcassets` 资源自动编入；普通真人消息内联小表情优先采用轻量 SwiftUI `Text` + `Image` 拼接（仅含行内任务标签的段落走 `UI/MarkdownView.swift` 的 `TaskTagUITextView` `NSTextAttachment`）。

### 相关历史

- `feat-996-composer-task-links`：确立 Web 与 iOS 输入框实体偏移维护、原生原子退格与列表纯文本预览模式。
- `feat-999-im-video-messaging`：确立多端富媒体消息协议、iOS 本地 SQLite 迁移（当前最新至 `v13`）与双端渲染范式。
- `feat-1006-agent-wait-visibility`：最新 `origin/develop` 基线。

## 架构总览

```mermaid
flowchart LR
  Catalog["@nano/product-contracts/default-emojis\n(64 内联小表情 + 24 Crewden 团子贴纸\n单一权威目录 & 解析/语义投影)"]
  Gen["scripts/generate-default-emoji-assets.mjs\n(SVG -> iOS 3x PNG + shared JSON + --check)"]
  Web["Web / Desktop 共享前端\n(EmojiPicker + 内联 SVG + 无框大贴纸\n+ 整条复制保真 + 最近使用)"]
  iOS["iOS 原生客户端\n(EmojiPickerSheet + Assets PNG\n+ SwiftUI Text/Image + v14 SQLite)"]
  IM["apps/im-server\n(sticker_json + 真人 403 门禁 + 幂等指纹\n+ work.ts 查询 + 线程/搜索/预览/PA 证据)"]
  PA["packages/personal-assistant\n(SingleThread / Inbox 单分片 / read_messages\n/ Delegated Worker / PA Review 只读投影)"]

  Catalog --> Web
  Catalog --> IM
  Catalog --> PA
  Gen -. "同源 PNG & JSON" .-> iOS
  Web -- "POST /messages (content / sticker)" --> IM
  iOS -- "POST /messages (content / sticker)" --> IM
  IM -- "WS Relay / conversation.query" --> PA
```

- **Before**：IM 缺少默认商业表情包体系；真人只能用各操作系统不一致的系统 Unicode Emoji；没有官方大贴纸与统一表情面板。
- **After**：单一权威目录驱动 Web/Desktop、iOS、IM Server 与 PA 全栈；真人享受 64 枚内联小表情 + 24 枚 Crewden 团子大贴纸；服务端硬拦截非真人发贴纸；Agent 在全读取链路准确理解贴纸与小表情语义。

## 关键决策

1. **双层默认表情包 + 文本短码（小表情）与结构化字段（大贴纸）分离**
   - **理由**：小表情需自然混排在正文与草稿中，使用文本 token 存入 `content`（中文点选插入 `[微笑]`，英文点选插入 `:smile:`，两端互通解析为同一 `emoji.id`）；大贴纸需无框独立展示、严格限制仅真人可发且不污染正文，使用独立结构化字段 `sticker: { pack_id, sticker_id }` 持久化于 `messages.sticker_json`。
   - **拒绝备选**：把大贴纸伪装成普通图片上传（增加会话受保护媒体开销与离线失效）；或用魔术文本编码大贴纸（无法干净隔离 Agent 发送权限并污染引用/复制）。

2. **中文 `[收到]` + 英文 `:roger:` 双通道解析并严格避开代码、链接与技术日志**
   - **理由**：契合微信/飞书中文用户习惯与 Slack/Discord 英文用户习惯，同时彻底避开工程协作中常见的 `[OK]`、`[TODO]`、`[DONE]`、`[+1]` 等方括号日志标签。解析器跳过代码块、行内代码、Markdown 链接 `[label](url)`，且 `:shortcode:` 仅匹配封闭 64 枚白名单并校验边界避免误伤 URL 与时间格式。

3. **Web 纯矢量 SVG + 确定性脚本光栅化同源 3x PNG 至 iOS `Assets.xcassets`**
   - **理由**：由 `scripts/generate-default-emoji-assets.mjs` 从同一套 Crewden SVG 源渲染 72×72（小表情）与 384×384（大贴纸）高清 PNG 进 `src/IM/ios/NanoIM/Assets.xcassets/DefaultEmojis/`，并输出 `src/IM/shared/default-emoji-catalog.json` 及 `--check` 防漂移，实现像素级跨端一致、零第三方 SVG 运行时依赖与 100% 离线可用。

4. **保持 Desktop `shared`（选项 A）：不改 `readHistoryText` schema，由服务端为贴纸投影可读 `text`**
   - **理由**：`apps/desktop/src/read_history.rs` 带有 `#[serde(deny_unknown_fields)]`；保持 `read-history.ts` 契约不动并在 `apps/im-server/src/read-history.ts` 将纯贴纸投影为 `[贴纸: <label_zh>]`，既确保桌面本地已读缓存不丢贴纸条目，又不引入高成本的 Rust 本地库改造与跨平台安装包回归风险；在线打开会话时仍即时渲染完整无框大贴纸。

5. **大贴纸单击即发且不清空草稿；前端交互与原型边界清晰收口**
   - **理由**：单击「Crewden 团子」大贴纸直接乐观发送并自动收起面板，保留输入框未发送文字、`@提及`、任务链接与待发附件（仅消费当前 `replyTo` 引用条）；发送失败时贴纸气泡仅提供「重试」（可重试错误）与「删除」，**禁用 `onReedit`** 防止回填污染输入框草稿。
   - **UI 布局取舍与跳过 `prototype.html` 依据**：用户明确授权自主决策并离线等待次日看真实效果，且本次改动依托既有聊天输入栏与消息流增量扩展，无须单独构建一次性静态 HTML 原型；实际交互边界明确如下：① Web/Desktop 输入栏左侧顺序为 `[附件 Paperclip] [表情 Smile] [输入框] [发送 ArrowUp]`，桌面端表情面板以 360px 宽锚定浮层向上展开并做视口边界防裁切，390px 移动端窄屏采用贴合输入区上方的全宽抽屉面板并尊重底部安全区；② 带引用条的无框大贴纸将既有紧凑 `.chat-message-quote` 置于 128×128px 无框贴纸正上方，不套矩形外气泡，元信息/回执紧贴贴纸底缘；③ 实装完成后直接在真实隔离栈 Chromium（1440×900 与 390×844）完成截图与录屏走查并由独立审查者检验。

6. **整条复制保真与英文预览优先使用结构化 `last_message_sticker`**
   - **理由**：Web 内联小表情 SVG 节点携带 `data-emoji-token`（保留原 token），大贴纸容器携带 `data-sticker-label`（本地化 `[贴纸: 收到！]` / `[Sticker: Got it!]`），`message-content-policy.ts` 的 `serializeMessageBody` 读取这两个属性保证整条复制不为空。Web `components/conversation-preview.ts` 与 iOS `ChatListView` 始终优先检查 `last_message_sticker` 生成当前语言预览，不落回服务端中文兜底 `last_message_preview`。

## 接口与数据流

### 1. 共享契约（`@nano/product-contracts`）

- 新增 `@nano/product-contracts/default-emojis`：
  - `DEFAULT_STICKER_PACK_ID = "crewden-buddies"`
  - `messageStickerSchema = z.object({ pack_id: z.string().min(1), sticker_id: z.string().min(1) })`
  - 64 枚 `DefaultInlineEmoji`（`emotion` 36 枚 + `work` 28 枚）与 24 枚 `DefaultSticker`，均含 `id`、`label_zh`、`label_en`、`keywords`、`meaning_for_agent`（小表情另含 `token_zh`、`shortcode`、`category`）。
  - 纯函数：`findInlineEmojiById`、`findInlineEmojiByToken`、`findSticker`、`parseInlineEmojiSegments`、`isStandaloneInlineEmojiMessage`、`extractInlineEmojis`、`localizeInlineEmojiPreview`、`formatStickerPreview`、`formatStickerForAgent`、`formatInlineEmojiNoteForAgent`。
- 更新 `packages/product-contracts/src/im-chat-http.ts`、`chat.ts`、`im-gateway-results.ts`、`index.ts`：
  - `message`、`reply_to`、`relayMessage`（`RelayInput['message']`）、`messagePreviewItem`（`available` 分支）新增 `sticker: messageStickerSchema.nullish()`；
  - `conversation` 新增 `last_message_sticker: messageStickerSchema.nullish()`；
  - `createMessage.body` 新增 `sticker: messageStickerSchema.optional()`；
  - `ChatReplyReference` 新增 `sticker?: MessageSticker | null`，`projectChatReplyContext` 新增 `sticker?: { pack_id: string; sticker_id: string; label: string; meaning: string }`（或可读贴纸文本投影）；
  - `im-gateway-results.ts` 的 `queryPart` 联合类型扩展 `{ type: 'sticker', pack_id: string, sticker_id: string, label: string, meaning: string }`，使 `conversation.query` 返回的贴纸分片通过网关帧契约校验。
- 保持 `packages/product-contracts/src/read-history.ts` 与 `desktop-http.ts` 不变；运行 `pnpm exec tsx scripts/generate-client-contracts.ts` 同步生成 Swift/Rust/Validation 契约。

### 2. IM 服务端持久化、校验与全读取路径（`apps/im-server`）

- `schema.sql` & `db.ts`：`messages` 表新增 `sticker_json TEXT` 列（启动幂等 `addColumn("messages", "sticker_json", "TEXT")`）。
- `messaging.ts` `send()`：
  - 若 `b.sticker !== undefined`：
    1. `if (p.kind === 'gateway' || type !== 'user') fail(403, 'Only human messages may send stickers');`
    2. `!findSticker(b.sticker.pack_id, b.sticker.sticker_id)` → `fail(422, 'invalid sticker')`；
    3. 若同时包含非空 `content`、`attachments`、`interactive` 或 `task_cards` → `fail(422, 'sticker messages must not include text, attachments, or cards')`；
    4. 允许携带 `reply_to_message_id` 与 `thread_root_message_id`。
  - 非空消息校验放行 `Boolean(b.sticker)`。
  - `conversationRow` 投影 `last_message_sticker`（优先于兜底 `last_message_preview`）；`last_message_preview` 兜底写 `[贴纸: <label_zh>]` 兼容旧字段消费者。
  - `searchMessages`（L1614-1626）：当命中纯贴纸消息且 `content` 为空时，生成可读贴纸 `snippet`（如 `[贴纸: 搞定撒花]`）。
- `message-attempts.ts`（L21-52）：将 `sticker` 写入 `messageAttemptPayload` 与 `contentFields` 比较集合，确保相同 `Idempotency-Key` 发不同贴纸触发 409 `message_attempt_conflict`。
- `message-records.ts`：
  - `MessageRecord` / `MessageMetadata` / `insertMessage` / `projectMessage` 读写 `sticker_json`；
  - `loadHistory(..., summary: true)`（L328-331）显式 `SELECT` 列表补入 `sticker_json`；
  - `threadSummary`（L383-411）对贴纸回复投影可读 `latest_preview` 与 `recent_replies[i].preview`；
  - `discardMessageProjectionInTx`（L690-709）查询上一条主消息时同步读取 `sticker_json`，回滚 Agent `NO_REPLY` 后保留贴纸 `last_message_preview`。
- `threads.ts`（L200-259）：`threadRelayMetadata` 与 `listAgentFollowedThreads` 补查 `m.sticker_json`，当话题根或早期回复为贴纸时用 `formatStickerForAgent` 填充 `thread_root_excerpt`、`thread_earlier[i].excerpt`、`root_excerpt`。
- `work.ts`（L593-735）：
  - L677 空消息过滤改为 `if (!m.content && !m.attachments.length && !m.interactive && !m.task_cards?.length && !m.sticker)`；
  - `projectItem` 与 `threadRootProjection` 对贴纸消息输出 `{ type: 'sticker', pack_id, sticker_id, label, meaning }` 分片（纯贴纸仅输出该单分片，不附空文本分片）。
- `lexical-search.ts` & `message-search.ts`：FTS 索引写入贴纸中英文名称与关键词；`fallbackLiteral`（L159-174）针对单字/符号查询同步检查 `m.sticker_json` 对应贴纸名称与关键词。
- `message-previews.ts`、`read-history.ts`、`personal-agent.ts`：分别投影预览卡片 `sticker` + 可读摘录、桌面已读历史可读文本 `[贴纸: <label_zh>]`、以及 PA 审核证据 `messageEvidence`/`compactMessageEvidence` 中的规范贴纸语义文本。

### 3. 主流程时序

```mermaid
sequenceDiagram
  actor Human as 真人 (Web / Desktop / iOS)
  participant IM as apps/im-server
  participant PA as packages/personal-assistant
  participant Agent as Agent (SingleThread / Global / PA)

  Human->>Human: 打开表情面板 → 搜索/最近使用
  alt 插入小表情
    Human->>Human: 光标处插入 [收到] / :roger:，支持整枚退格
    Human->>IM: POST /messages { content: "好的 [收到]" }
  else 单击大贴纸
    Human->>Human: 保留未发文字草稿，0ms 乐观展示无框大贴纸
    Human->>IM: POST /messages { content: "", sticker: { pack_id, sticker_id } }
  end
  IM->>IM: 校验真人身份(403) & 目录(422) & 幂等指纹 → 持久化 sticker_json
  IM-->>Human: 201 + WS message.created (含 sticker / last_message_sticker)
  IM-->>PA: WS relay.message / conversation.query (含 content + sticker)
  PA->>Agent: 单分片贴纸语义 / 内联表情语气说明（只读）
  Agent-->>PA: 普通文字回复（无贴纸发送工具）
  PA-->>IM: 发送普通文字回复
  IM-->>Human: 实时展示 Agent 自然回应
```

### 4. Agent Context 设计（模型可见信息与生命周期）

- **Consumer**：
  1. `single_thread` Agent（`packages/personal-assistant/src/single-thread.ts`：`messageContent` 与 `reply_to` 引用投影）；
  2. `global` Agent 与 PA Inbox（`packages/personal-assistant/src/inbox.ts`：`parts()`、`recordQueryRead`、`architectureHandoff`）；
  3. 历史查询与检索（`apps/im-server/src/work.ts` + `packages/personal-assistant/src/tool-references.ts` `projectMessageRecord`）；
  4. 话题直交 Worker（`packages/personal-assistant/src/global-agent.ts`：`formatDelegatedThreadMessage` L3188 及引用投影）；
  5. PA 入站快速判断与审核（`apps/im-server/src/personal-agent.ts` + `packages/personal-assistant/src/personal-assistant.ts`：封闭白名单 24 枚静态官方贴纸不含任意用户输入或注入载荷，不被误判为空消息，审核/观察上下文携带贴纸规范语义）。
- **Context Lifecycle**：
  - 不含贴纸与内置小表情的普通消息**零字节变更**，完全保持既有缓存前缀；
  - `inbox.ts:parts()` 对纯贴纸消息**抑制空文本分片**，只返回单分片 `[[{ type: 'sticker', pack_id, sticker_id, label, meaning }]]`，保证 `parts.length === 1`，使 `inbox.ts:1368` `recordQueryRead` 正常推进已读回执；
  - `projectMessageRecord` 与 `inbox.ts` 只在 `content` 分片中表达贴纸语义，**不在消息顶层重复拷贝第二份语义字段**，避免上下文冗余；
  - `projectChatReplyContext` 对被引用贴纸填充可读贴纸文本，且 `single-thread.ts:591` 在存在贴纸引用时**不输出多余的 `read_messages` 提示**；
  - `inbox.ts:1315` `architectureHandoff` 读取 `$.message.sticker` 并投影可读贴纸摘要，避免换根交接丢失上下文。
- **Before / After（模型可见对比）**：
  - **Before（纯贴纸）**：`content: ""` → 模型收到空字符串或被 `work.ts:677` 过滤丢失。
  - **After（纯贴纸）**：
    - `single_thread` / `formatDelegatedThreadMessage`：`[Sticker: 「摸鱼中」 (Taking five) — User is playfully joking about taking a short break / slacking off]`
    - `inbox` / `read_messages` JSON：`content: [{ type: "sticker", pack_id: "crewden-buddies", sticker_id: "slacking", label: "摸鱼中 / Taking five", meaning: "User is playfully joking about taking a short break / slacking off" }]`
  - **Before（含内置小表情）**：`行吧你真厉害 [狗头]` → 模型可能字面误解或无法识别英文短码 `:roger:`。
  - **After（含内置小表情）**：
    - 保留用户原话 `行吧你真厉害 [狗头]`；
    - `single_thread` / `formatDelegatedThreadMessage` 末尾附一行去重说明：`[IM Emoji meaning: [狗头] (Doge / Joking) = Playful joking or light sarcasm, not serious]`；
    - `inbox` / `read_messages` JSON 附 `emojis: [{ id: "doge", token: "[狗头]", label: "狗头 / Doge", meaning: "Playful joking or light sarcasm, not serious" }]`。
- **Validation**：
  1. 单元测试覆盖 `single-thread`、`inbox`（含单分片与 `recordQueryRead` 已读推进、`architectureHandoff`）、`work.ts` + `tool-references`（`read_messages`/`search_messages`）、`formatDelegatedThreadMessage`、引用投影与 PA 审核；
  2. **必需真实模型端到端实测**：在 `./scripts/e2e-up.sh --profile daily` 隔离实栈中，真人向真实运行的 PA / 数字员工发送「摸鱼中」或「收到！」大贴纸以及含 `[狗头]` 的消息，查验真实 `.dsh-runtime` 轨迹与 LLM 请求日志原件中的模型输入，并确认模型给出贴合语境的自然文字回应且工具集中不含任何发贴纸参数。

### 5. iOS 原生实现与本地存储（`src/IM/ios/NanoIM/`）

- **渲染策略**：
  - 普通真人消息内联小表情优先采用轻量 SwiftUI `Text` + `Image` 拼接（1–3 枚纯小表情放大至 36pt），零额外 `UIViewRepresentable` 开销；仅当段落同时包含行内任务标签时，在 `UI/MarkdownView.swift` 的 `TaskTagUITextView` 中以 `NSTextAttachment` 渲染小表情图标。
  - 大贴纸消息在 `Features/Chat/ChatMessageView.swift` 中以无矩形气泡底框的 128×128pt `Image` 呈现，保留引用条、已读回执、长按菜单（回复/话题回复/转发/复制可读标签）与 VoiceOver 标签。
- **本地存储与恢复**：
  - `Storage/ChatRepository.swift` 新增 `v14_default_emoji_stickers` 迁移：`conversations` 新增 `last_message_sticker_json TEXT`，`messages` 新增 `sticker_json TEXT`，`pending_sends` 新增 `sticker_json TEXT`（均幂等可空，完全兼容 `v13` 存量本地库）；
  - `Features/Chat/SendAttemptStore.swift` 的请求体载荷新增可选 `sticker: MessageSticker?`，向后兼容旧版无该字段的未确认发送记录。

## 五端对齐矩阵

| 平台 | 处置方式 | 受影响范围与理由 | 下游验证投影 |
|---|---|---|---|
| `Web` | `native-sync` | `src/IM/frontend/src/**` 新增表情面板、64 枚内联小表情 SVG 与 24 枚 Crewden 团子大贴纸、整枚退格、无框贴纸气泡、乐观发送与刷新恢复、整条复制保真与本地化预览 | Vitest 组件/集成测试 + Vite 构建 + 隔离实栈 Chromium 端到端旅程、截图与录屏走查 |
| `Desktop (macOS)` | `shared` | 主窗口 WebView 复用 `src/IM/frontend` 构建产物；`readHistoryText` 契约不变（服务端在 `read-history.ts` 投影贴纸可读文本），`apps/desktop` 无宿主原生代码改动 | 同 Web + `pnpm check:client-contracts` |
| `Desktop (Windows)` | `shared` | 同上，主窗口 WebView 复用前端产物，`apps/desktop` 无宿主原生代码改动 | 同 Web + `pnpm check:client-contracts` |
| `iOS` | `native-sync` | `src/IM/ios/NanoIM/**` 同步原生表情面板 `EmojiPickerSheet`、同源 3x PNG 资产集、轻量 SwiftUI 内联表情渲染/整枚退格、无框大贴纸、乐观发送、`v14` SQLite 本地持久与离线回看 | `./src/IM/ios/scripts/build.sh build` + iPhone 17 Pro 模拟器 `unit-test`（`NanoIMTests`）；若未做真机/模拟器交互操作走查则在 `review.md` 明确标注未验边界而不宣称 iOS 界面体验 pass |
| `Node (macOS / Windows / Linux)` | `platform-exempt` | 无 `apps/node/` 宿主进程生命周期或 CLI 变更；Agent 只读消费贴纸与小表情语义位于三平台共享的 `packages/personal-assistant/src/` | `packages/personal-assistant` Vitest 回归 + `./scripts/e2e-up.sh --profile daily` 隔离实栈真实模型端到端实测 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 编组 1：全栈代码、契约与跨端正确性 | 共享契约、数据库持久化/幂等、IM 真人专属 403 门禁、`work.ts`/搜索/话题/PA 证据全链路、Web 与 iOS 同步实现、整条复制与失败重试边界及 delta-spec 是否正确无回归 | `change-code-review`（交付前） | 审查最终 diff、全量构建/测试输出、`pnpm check:client-contracts`、`pnpm inventory:contracts`、`scripts/generate-default-emoji-assets.mjs --check`、`./scripts/docs-check`、`check_platform_parity.py` 及 iOS 编译/模拟器 `NanoIMTests` 日志 |
| 编组 2：Web 界面体验与端到端真人/Agent 关键旅程 | 表情面板布局与 Crewden 活泼亲和视觉质量、搜索/最近使用/双页签、小表情混排/整枚退格/放大、大贴纸单击即发/草稿保留/无框展示/引用与预览、桌面 1440px 与移动 390px 无溢出，以及真人向真实 Agent 发贴纸与 `[狗头]` 后完整可见互动是否达商业 IM 水准 | `frontend-experience-review` + `product-journey-review`（交付前，共享同一活着的 `daily` 隔离栈） | 在活着的 `./scripts/e2e-up.sh --profile daily` 隔离实栈中通过真实 Chromium 操作完整旅程（私聊/群聊/话题、桌面 1440×900 与移动 390×844、含真人向真实运行 Agent 发送贴纸与小表情并观察自然回复），留存原始截图与录屏供独立审查者查验 |
| 编组 3：Agent Context 只读语义、真实模型消费与禁发边界 | Agent 在 SingleThread、Global Inbox、`read_messages`、Delegated Worker、引用上下文与 PA 审核实际收到的贴纸与小表情上下文是否准确且无冗余膨胀，真实模型是否读懂并自然文字回应，且 Agent 无任何发送贴纸通道 | `agent-context-review`（交付前，共享编组 2 隔离栈与原始运行产物） | 核对投影实现与单测，并亲自查验编组 2 隔离实栈的 `.e2e-daily.json`、`.dsh-runtime` 原始轨迹与 `/Users/czj/Repos/LLM_PROXY/logs` 真实 LLM 请求/响应日志原件，验证模型实际输入与自然文字回复及工具目录无发贴纸参数 |

**关键旅程录屏**: 录制 Web 端完整关键旅程并保存至本机 `~/.cache/nano-evidence/journeys/feat-1009-default-emoji-system/`（含 `01-default-emoji-and-agent-read.mp4` 与 `README.md`，最终回复交付本机绝对路径与章节，不提交到 Git）：桌面视口（1440×900）依次演示 ① 打开表情面板搜索与最近使用 → ② 插入内置小表情、整枚退格并发送混排与纯小表情放大消息 → ③ 切换「Crewden 团子」单击即发大贴纸且保留输入框未发文字草稿、展示无框大图与侧栏本地化预览 → ④ 在真实 PA/助手私聊发送「摸鱼中」大贴纸与含 `[狗头]` 的消息并等待真实模型给出贴合语境的自然文字回应；同步补充移动端视口（390×844）关键状态截图。无需前后对照（纯新增能力）。

## 契约层增量 (delta-spec)

- `IM / Conversations and Messages`: [`specs/im/conversations-messages.md`](specs/im/conversations-messages.md) — 新增官方默认贴纸协议、真人专属 403 / 非法负载 422 校验、引用/话题/fork/搜索/桌面已读历史可读兜底与预览契约。
- `IM / Web Chat UX`: [`specs/im/web-chat-ux.md`](specs/im/web-chat-ux.md) — 新增 Web（含共享前端 Desktop）表情面板、默认小表情混排/整枚退格/放大渲染、整条复制保真与官方大贴纸单击即发无框展示契约。
- `IM / iOS Client`: [`specs/im/ios-client.md`](specs/im/ios-client.md) — 新增 iOS 原生表情面板、同源默认小表情与官方大贴纸展示、乐观发送、本地持久化与离线回看契约。
- `Gateway / Routing and Delivery`: [`specs/gateway/routing-delivery.md`](specs/gateway/routing-delivery.md) — 新增 Agent 在各读取链路完整读取真人贴纸与内置小表情语义、且不开放贴纸发送能力的契约。

## 风险与回退

- **风险 1：内联小表情分词误伤代码或技术括号标签**。缓解：封闭 64 枚白名单、英文仅认 `:shortcode:` 并验边界、跳过代码块/行内代码/Markdown 链接，单测覆盖日志、JSON、URL 与混合中英文边界。
- **风险 2：贴纸发送污染草稿或刷新恢复丢字段**。缓解：贴纸走独立发送入口不清空草稿、`optimistic-send-bubble.tsx` 对失败贴纸禁用 `onReedit`、`send-attempt-store.ts` 与 iOS `SendAttemptStore.swift` / `v14` 持久化 `sticker`。
- **风险 3：跨端资产或契约漂移**。缓解：`scripts/generate-default-emoji-assets.mjs --check` + `pnpm check:client-contracts` + `pnpm inventory:contracts` + 前后端/iOS 目录一致性单测。
- **回退**：`messages.sticker_json` 与 iOS `v14` 均为可空增量列，回滚本 PR 不破坏存量数据。

## 一次性部署迁移

无。服务端 `db.ts` 与 iOS `ChatRepository.swift` 均在启动时幂等新增可空列，无需手工数据迁移。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离 IM Server + Node/Gateway（`--profile daily`，含 Personal Agent、家庭健康助手、禅、Nano Growth 及真实模型） | `cd /Users/czj/Repos/nano-multiagent/.worktrees/feat-1009-default-emoji-system && ./scripts/e2e-down.sh`（**所有独立审查者完成观察并收口前禁止执行**） | `cd /Users/czj/Repos/nano-multiagent/.worktrees/feat-1009-default-emoji-system && pnpm build && npm --prefix src/IM/frontend run build && ./scripts/e2e-up.sh --profile daily` | `source .e2e-ports.env && curl -fsS "$IM_URL/healthz"` 及核对 `.e2e-daily.json`、`.im.pid`、`.gateway.pid` |

**Review 驱动方式**:
1. 自动化构建与契约校验：`pnpm build && pnpm typecheck && pnpm check:client-contracts && pnpm inventory:contracts && node scripts/generate-default-emoji-assets.mjs --check && ./scripts/docs-check && python3 scripts/check_platform_parity.py --base-ref develop --head-ref unit/feat-1009-default-emoji-system`；
2. 后端与前端回归测试：`pnpm exec vitest run`（覆盖 `product-contracts`、`im-server`、`personal-assistant`）+ `npm --prefix src/IM/frontend run test`；
3. iOS 编译与模拟器单测：`DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer NANO_IOS_SIMULATOR_ID=1CE31893-672F-495A-B2B5-3ACF39A7A257 NANO_IOS_BUILD_ROOT=/tmp/nano-ios-build-feat-1009 ./src/IM/ios/scripts/build.sh unit-test`（按 `frontend-experience.md` 如未在模拟器实操交互 UI 则在 `review.md` 如实注明不宣称 iOS 界面体验 pass）；
4. 真实产品与真实模型端到端验收：在活着的 `./scripts/e2e-up.sh --profile daily` 隔离栈上以 `nano` / `nano1234` 登录 `$IM_URL`，通过 Chromium 走完 Web 桌面（1440×900）与移动（390×844）完整旅程，并向真实运行 Agent 发送官方贴纸与 `[狗头]` 消息，查验 `.e2e-daily.json`、`.dsh-runtime` 原始产物与 `/Users/czj/Repos/LLM_PROXY/logs` 真实模型请求/响应日志，录制关键旅程视频至 `~/.cache/nano-evidence/journeys/feat-1009-default-emoji-system/`。

**验收前置**:
- 本地模型与 `daily` 模板配置：`/Users/czj/Repos/nano-multiagent/config/e2e/gateway.yaml`（已由 `python3 scripts/dev_host.py check` 核实存在）与 `/Users/czj/Repos/LLM_PROXY/logs`（已核实存在），启动 `--profile daily` 后核实模型上游可达并返回真实回复；
- 本地 iOS 工具链：`/Applications/Xcode.app` 与可用模拟器 `iPhone 17 Pro (1CE31893-672F-495A-B2B5-3ACF39A7A257)`（已核实就绪）；
- 录屏依赖：Playwright Chromium（`src/IM/frontend/node_modules` 已装）与 `/opt/homebrew/bin/ffmpeg`（已核实存在）。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| `M1-default-emoji-system` | 全栈默认表情包体系（目录/资产/IM/PA/Web/iOS） | 无 | A | `packages/product-contracts`、`scripts/generate-default-emoji-assets.mjs`、`src/IM/shared`、`apps/im-server`、`packages/personal-assistant`、`src/IM/frontend`、`src/IM/ios` | `[reviewer]` 真人在活着的 `daily` 隔离栈 Web（1440×900 与 390×844）完成表情面板搜索、最近使用、小表情混排/整枚退格/放大/整条复制与「Crewden 团子」大贴纸单击即发（保留草稿、无框展示、失败禁用重编辑、中英文预览正确、只读会话不显示入口）；服务端拒绝非真人发贴纸（403）且同幂等键不同贴纸返回 409；真人向真实运行 Agent 发送官方贴纸与 `[狗头]` 小表情后，从 `.dsh-runtime` 与 LLM 日志确认模型准确收到贴纸/表情语义、无冗余上下文膨胀、给出贴合语境的自然文字回复且无贴纸发送工具。<br>`[worker]` 单一权威目录与 48 枚同源 SVG/3x PNG 资产齐全并通过 `--check`；前后端/契约/PA/iOS 构建与单测（含模拟器 `NanoIMTests`）、`check:client-contracts`、`inventory:contracts`、`docs-check`、`check_platform_parity.py` 全绿；保存关键旅程录屏至 `~/.cache/nano-evidence/journeys/feat-1009-default-emoji-system/` 并完成全部独立审查闭环。 |
