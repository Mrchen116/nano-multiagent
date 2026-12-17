# Design Review: bugfix-993-ios-chat-core-parity-fixes

## Round 1

- **reviewer**: independent Gate 2 design reviewer (subagent `c6256936-7a17-47ce-9df9-99a624e32ed4`)
- **target**: `docs/changes/bugfix-993-ios-chat-core-parity-fixes/` (`incident.md`, `design.md`, `specs/im/ios-client.md`, `milestones/M1-ios-chat-core-parity/`)
- **review_mode**: `full`
- **mode_reason**: 首次 Gate 2 审查（Round 1），对照 worktree 真实源码与既有单测逐项核验全部 16 项 iOS 修复设计、接口闭合度、delta-spec 与验证计划。
- **started_at**: `2026-12-16T17:06:18+09:00`
- **completed_at**: `2026-12-16T17:15:30+09:00`
- **duration**: `9m12s`

### Verdict

**Changes Requested** — `5 CRITICAL`, `6 WARNING`, `3 Recommendations`

本方案的问题定位大体抓住了真实痛点（`guard pending[id] == nil` 锁死上传、`optimisticRow` 缺几何标记、`ChatText.wire()` 缺 CJK/全角 `＠`、`ThreadView` 附件存 `@State`、`markConversationAllRead` 吞错等），`docs_check.py` 与 `check_platform_parity.py` 在当前文档态也能通过。但对照真实源码和既有单测逐项核对后，发现多处会直接引发功能回归、单测破坏或状态机不闭合的设计缺陷，须先修订 `design.md`（及对应 `specs/im/ios-client.md` / `incident.md` 误差处）并通过复审后方可进入实施。

### Coverage 与证据

| 审查面 | 核验源码 / 测试 / 门禁证据 | 结论 |
|---|---|---|
| P1-1 上传与发送互斥 | `ChatStore.swift:585-596, 2190-2238, 2278-2287`、`ConversationView.swift:637-646, 754-759`、`ChatStateTests.swift:504-527`、`docs/specs/im/ios-client.md:178` | 发现 **R1-C3**（发送按钮禁用条件与 `enqueueSend` / 既有单测冲突且未收口）；另 `design.md` L13 遗漏 `incident.md` L58 要求的 `startQuietPreupload`（`ChatStore.swift:2114`）及 `retryUpload` 异步返回后检查（L2211） |
| P1-2 / P2-10 / P3-12 / P3-13 滚动几何、回底、计数与高亮 | `ConversationView.swift:129, 262-264, 305-323, 420-429, 683-703, 1010-1035, 1097-1106, 1237-1252`、`ChatScrollCoordinator.swift:87-95, 120, 219-229`、`ChatScrollGeometryAdapter.swift:79-92` | 发现 **R1-W3**（`flashRoot`/`highlightedRootID` 已存在且无 `focusedID`；`scrollToLatest()` 不存在；`rowChanged` 签名与 `rowDisappeared` 细节不准；`unseenCount` 状态机与 `unreadThreadJumpPill` 重叠未定义） |
| P1-3 / P2-4 / P3-11 `ChatText` 转码与 Slash 补全 | `ChatText.swift:45-79, 149-256, 294-358`、`ChatTextTests.swift:6-28, 41-64, 82-136, 154-170`、`composer-mentions.ts:28-52`、`slash-candidates.ts:155-298`、`docs/specs/im/ios-client.md:31-35` | 发现 **R1-C1**（`wire()` 右边界误用 `[A-Za-z0-9._%+-]` 破坏 `@Plan.` 等英文标点）、**R1-C2**（`filterCommandChoices` 未处理重名回退 `@actor.id` 且多 `@` 前缀路由/过滤规则未闭环）、**R1-W5**（`.command` 向后扫描 `^[^\s/]*` 吞掉中文正文） |
| P2-5 / P3-14 列表去置顶、搜索与精简筛选 | `ChatListView.swift:41-61, 144-161, 235-244, 303-335, 405-442`、`NanoIMApp.swift:734-735, 803, 942`、`IMAuthModels.swift:32-33`、`conversation-sidebar.tsx:186-192`、`chat-workspace-page.tsx:2258` | 发现 **R1-W4**（应复用 `@Environment(\.teamDiscoveryEnabled)` 而非裸 `soloMode`，并处理搜索态 `conversationRow` 对 PA 的去置顶） |
| P2-6 `markConversationAllRead` | `ChatStore.swift:200-251, 1221-1225, 2014-2083`、`ChatListView.swift:137-143`、`ChatConversationPreferenceTests.swift:21-51, 61-102` | 发现 **R1-C4**（`submitReadBoundary` 吞错、`TaskGroup` 丢 `rootID`、单次 `ReadRequest` 仍会撞 `staleWrite`、`retryListError()` 未接管重试且横幅无法消退） |
| P2-7 `ThreadView` 话题附件、独立上传与只读标已读 | `ThreadView.swift:109-140, 342-346, 658-715, 784-848`、`ChatStore.swift:897-912, 2239-2241, 3301-3336`、`ConversationView.swift:706-708` | 发现 **R1-C5**（遗漏 `draftPhotoThumbnails` -> `localMediaImages` 导致重进永久转圈、遗漏 `threadUploadDrafts` 归属、单/双冒号 key 分隔符不一致）、**R1-W5**（只读标已读未排除 `is_observer` 与 `is_member == false`） |
| P2-8 / P2-9 / P3-16 `persistAttempt`、只读清草稿与 `resetProjection` | `ChatStore.swift:29, 480-492, 646-703, 737-767, 1104-1200, 1246-1289, 2324-2330, 2697-2704, 3148-3190`、`SendAttemptStore.swift:4-7`、`ChatRepository.swift:807-816` | 发现 **R1-W1**（不存在 `reconcileLoaded`，漏掉 `applyConversationList`/`applySeed` 及 SQLite `drafts` 行删除陷阱）、**R1-W2**（字段应为 `attempt.draft.threadRootMessageID`，`draftGenerations` 捕获时机未闭合）；`resetProjection()` 补 `openThreadRoot = nil` 核实合理 |
| P3-15 语音错误横幅 | `VoiceDraft.swift:64, 145-150, 253-268`、`VoiceDraftViews.swift:49-101` | 方向合理，补充 **R1-R1**（`clearNotice()` 现为 `private`、建议挂在 `VoiceDraftLifecycle`） |
| 五端对齐矩阵、delta-spec、审查安排与门禁 | `scripts/docs_check.py`（通过）、`scripts/check_platform_parity.py --base-ref origin/develop --head-ref HEAD`（通过）、`docs/specs/im/ios-client.md`、`docs/development/frontend-experience.md`、`milestones/M1-ios-chat-core-parity/` | 五端矩阵结构合规、单 Milestone 范围清晰无并行冲突；发现 **R1-W6**（缺少真实模拟器 UI/布局验证与录屏依据不足、delta-spec 未用 `MODIFIED` 锚定既有条款） |

**架构与复用判断**：
- 所有修改均严格收敛在 `src/IM/ios/NanoIM/Features/Chat/` 与 `src/IM/ios/Tests/`，不触及 `packages/product-contracts`、`apps/im-server` 或 `src/IM/frontend`，不改 SQLite schema，边界清晰。
- 但方案在 3 处没有充分复用既有权威抽象：（1）`filterCommandChoices` 未复用 `ChatText.mention(_:participants:)` 导致丢弃重名保护；（2）`ThreadView` 照片缩略图与文件上传未对齐复用 `ChatStore.localMediaImages` 与 `AttachmentUpload` 状态模型；（3）`ChatListView` 未复用 `NanoIMApp` 已注入的 `@Environment(\.teamDiscoveryEnabled)` 而另提 `soloMode`。上述均已在 Issues 中指出具体维护与运行代价。

---

### Issues

#### CRITICAL

##### `R1-C1`: `ChatText.wire()` 右边界正则误用 `(?![A-Za-z0-9._%+-])`，会破坏英文标点紧随 `@mention`
- **位置**: `design.md` L19, L70（`关键决策 #3`）
- **证据**:
  - 现行 `ChatText.swift:72` 为 `(?<![A-Za-z0-9._%+-])@(<names>)(?=\s|$|[\p{P}\p{S}])`，`.`、`-`、`+`、`%` 属于标点/符号，因此 `"Please ask @Plan."`、`"@Plan..."`、`"@Plan+1"`、`"@Plan-请看"` 当前都能正确解析为 `<mention>`。
  - `design.md` L70 把右边界定为 `(?![A-Za-z0-9._%+-])`，把只属于邮箱 local-part（左边界防 `a.b@Plan`）的 `._%+-` 放进右边界负向前瞻，会导致紧随 `.` / `-` / `+` / `%` 的 `@mention` 全部失效。
  - 对照 Web 参考实现 `src/IM/frontend/src/features/chat/components/composer-mentions.ts:28-29, 39-47`，Web 明确区分左边界 `EMAIL_LOCAL_CHAR_RE = /^[A-Za-z0-9._%+-]$/` 与右边界 `ASCII_WORD_CHAR_RE = /^[A-Za-z0-9_]$/`。
- **未修后果**: 英文句尾 `@Plan.`、省略号 `@Plan...`、连字符 `@Plan-san` 等常见消息停止路由，引入明显回归。
- **修订要求**: 将 `ChatText.wire()` 右边界改为 `(?![A-Za-z0-9_])`（保持左边界 `(?<![A-Za-z0-9._%+-])` 与前缀 `[@＠]`），并补充 `@Coder帮我看看`、`＠Coder 你好`、`Ask @Plan.`、`mail a@Plan and @PlanTwo` 回归用例。

##### `R1-C2`: `filterCommandChoices` 盲插 `@DisplayName` 会破坏重名 Agent 路由，且多 `@` 前缀过滤/插入语义未收口
- **位置**: `design.md` L22, L51, L71（`关键决策 #3`）；`specs/im/ios-client.md` L21；`incident.md` L33
- **证据**:
  - `ChatText.swift:50-65` 中，`mentionTargets(_:)` 为防路由歧义会故意排除重名的 `display_name`（仅 `ids.count == 1` 才映射），`ChatText.mention(_:participants:)` 在重名时安全回退为 `@\(actor.id)`；既有单测 `ChatTextTests.swift:23-28`（`testAmbiguousDisplayNamesDoNotRouteToAnArbitraryMember`）明确锁死了 `@Helper` 不被 `wire()` 解析、必须用 `@two`。
  - `design.md` L22/L71 要求「绝不插入裸机器 `@agent_id`」「前置 `@\(displayName) /\(command.name)`」，若群内两名 Agent 同名，插入 `@Helper /effort` 后 `ChatText.wire()` 不会转为 `<mention>`，命令完全失效。
  - 既有单测 `ChatTextTests.swift:6-13` 直接测试 `ChatText.command("new", agentID: "planner2") == "@planner2 /new "`，方案未说明保留 `ChatText.command` 语义而由 `filterCommandChoices` 构造提及前缀。
  - 针对多 `@` 前缀（如 `incident.md:33` 举的 `@Plan @Plan Two /eff` 与 `@张小明 @Plan /eff`）：
    1. `ChatText.swift:302-304` 仅在 `leadingAgentID != nil` 时收窄 `activeSets`，方案未说明 `leadingAgentIDs.count == 0`（如 `@张小明 /eff`）与 `leadingAgentIDs.count > 1`（如 `@Plan @Plan Two /eff`）时候选列表如何过滤（展示全部 Agent 还是仅展示已提及 Agent？），也未明确 `@张小明 @Plan /eff`（1 真人 + 1 Agent）时 `leadingAgentID` 是否应解析为唯一 Agent `"planner"`。
    2. 对 `@Plan @Plan Two /eff`，`leadingAgentIDs` 同时含 `planner` 和 `planner2`：若按 L71「`!leadingAgentIDs.contains(group.agent_id)` 才前置」，选 `planner2` 的 `/effort` 会只插 `/effort` 形成 `@Plan @Plan Two /effort `，需明确确认该结果是否就是预期语义（若预期如此，应修正 `incident.md:33` 中将 `@Plan @Plan Two /eff` 描述为「丢目标 Agent」的矛盾措辞；若服务端只认目标 Agent 单独路由，则需给出一致规则）。
- **未修后果**: 重名 Agent 群聊 Slash 命令全部路由失败；多 `@` 前缀场景下候选过滤与插入结果与预期或既有测试冲突。
- **修订要求**: 明确在 `filterCommandChoices` 中通过 `ChatText.mention(actor, participants: participants)` 生成目标前缀（唯一显示名插 `@DisplayName`，重名或缺失参与者时安全回退 `@agent_id`），保留 `ChatText.command(_:agentID:)` 既有契约；完整收口 `leadingAgentIDs` 数量为 0 / 1 / ≥2（含混合真人 `@`）时的过滤与插入规则。

##### `R1-C3`: 解除 `pending[id] == nil` 后的发送按钮禁用规则未收口，且与 `enqueueSend` 及既有单测直接冲突
- **位置**: `design.md` L65（`关键决策 #1`）；`specs/im/ios-client.md` L16
- **证据**:
  - `design.md` L65 写「发送按钮仅在 `voice.busy || uploads.contains(where: \.uploading)`（即存在进行中上传，而非失败待删项时允许点「仅发送文字」）或按现有失败条规则处理」，包含未收口的二选一「或」。
  - 真实源码中，`ConversationView.swift:643` 为 `.disabled(voice.busy || !uploads.isEmpty)`，`ChatStore.swift:2282-2283` 的 `enqueueSend` 同样守卫 `textOnly || (uploadDrafts[id] ?? []).isEmpty`，且 `ConversationView.swift:755-759` 专门提供「仅发送文字，保留附件」按钮走 `enqueueSend(conversationID, textOnly: true)`。
  - 既有单测 `ChatStateTests.swift:504-527`（`testFailedUploadBlocksNormalSendAndTextOnlyKeepsEveryAttachment`）与 canonical spec `docs/specs/im/ios-client.md:178` 明确要求：存在失败文件上传时阻止普通发送、由用户移除/重试失败项或点击「仅发送文字，保留附件」。
  - 此前「发送按钮永久锁死」的真正根因是 `removeUpload` / `retryUpload` 上的 `guard pending[id] == nil` 导致用户无法删除或重传失败文件，并非主发送按钮遵循失败文件保护规则。
- **未修后果**: 若按前半句仅改视图 `.disabled` 而不改 `enqueueSend`，点亮的发送按钮在存在失败文件时会静默无反应；若一并改 `enqueueSend`，将直接破坏既有单测与 canonical spec L178。
- **修订要求**: 在 `design.md` 中删除二选一表述并明确收口：仅移除 `addUpload` / `removeUpload` / `retryUpload` 的 `guard pending[id] == nil`，保留普通发送对失败文件上传的保护与「仅发送文字，保留附件」入口（用户随时可移除/重试失败文件，绝不再被乐观/失败消息锁死）；同步校准 `incident.md` L30 与 `specs/im/ios-client.md` L16 表述。

##### `R1-C4`: `ChatStore.markConversationAllRead` 的错误采集、`retryListError()` 重试闭环与并发 `ReadRequest` 策略未闭合
- **位置**: `design.md` L16
- **证据**:
  - `ChatStore.swift:2014-2022` 的 `submitReadBoundary(_:messageID:request:)` 内部 `catch` 吞掉全部错误且返回 `Void`；`markConversationAllRead`（L2031-2083）多处 `try?`（`latestMessageSummaries`、`unreadThreads`、`threadMessages`）同样吞错；其 `TaskGroup`（L2055-2070）仅返回 `replyIDs: [String]` 而未保留 `(rootID, replyID)` 映射，无法在某话题提交成功后精准清零 `timelines[id]` 中对应根消息的 `thread?.unread_count`。
  - 更关键的是 `ChatListView.swift:137-140` 展示 `store.listError` 时，横幅「重试」按钮调用的是 `store.retryListError()`（`ChatStore.swift:1221-1225`）。`retryListError()` 目前仅在 `failedPreference != nil` 时重跑 preference，否则只调用 `loadConversations()`——且 `loadConversations()` 不会清除 `listError`（`ChatConversationPreferenceTests.swift:21-51` 明确约束无关列表读不得清除业务错误）。
  - 现有 `markConversationAllRead` 全程复用单个 `ReadRequest`（含 `projectionRevision` 与 SQLite `ChatWriteContext`），在并发快照到达后不仅 `isCurrent(request)` 返回 `false`，调用 `persistConversation` 还会触发 `ChatRepositoryError.staleWrite`。
- **未修后果**: 标为已读失败后，用户点「重试」不会重新标已读且错误横幅永久卡住；并发快照到达时循环仍会中止或写库报 `staleWrite`。
- **修订要求**: 在 `design.md` 明确：（1）拆出可抛错或返回结果的 `submitReadBoundary` 路径，去掉 `markConversationAllRead` 中吞错的 `try?`，记录首个非取消错误；（2）`TaskGroup` 保留 `(rootID, replyID)` 并在每步独立获取最新 `readRequest()` + 核验账号 `epoch`/非撤权，成功后同步清零 `timelines[id]` 对应根消息 `thread?.unread_count`；（3）将 `listError` 的失败重试目标（`failedPreference` 与 `failedMarkAllRead`）统一接入 `retryListError()`，确保成功重试只消费自身错误且不破坏 `ChatConversationPreferenceTests`。

##### `R1-C5`: `ThreadView` 话题附件迁移遗漏 `draftPhotoThumbnails`（重进永久转圈）与 `threadUploadDrafts` 归属，且话题 key 分隔符不一致
- **位置**: `design.md` L17, L34-36
- **证据**:
  - `ThreadView.swift:110, 663-676` 中草稿图缩略图取自 View 局部 `@State draftPhotoThumbnails: [UUID: UIImage]`，缺失时渲染 `ProgressView()`。若仅把 `draftPhotos` 迁到 `ChatStore.threadDraftPhotos` 而不像 `ConversationView.swift:707` 那样改读 `store.localMediaImages.image(for: "draft://\(item.id.uuidString)") ?? UIImage(data: item.data)`（并在加入话题草稿图时写入 `localMediaImages`），退出话题再进入后所有保留的图片都会卡在永久转圈占位符且无法预览。
  - `design.md` L17 仅列了 `threadDraftPhotos`、`threadUploadedFiles`、`threadReplies`，遗漏了与 L36（多文件独立失败与单独重试）配套的 `threadUploadDrafts: [String: [AttachmentUpload]]`。若在途/失败上传仍放在 `ThreadView` `@State`，离开话题再进会丢失上传状态，且需要重复实现 `ChatStore.retryUpload` 已有的 413/415/429/507/403 分类与退避逻辑。
  - `ChatStore.swift` 现存两套话题 key 分隔符：`threadDraftKey`（L897）与 `clearConversationState`（L3310）用单冒号 `"\(id):"`，`scopeKey`（L2240）与 `ThreadView.threadScopeKey`（L128）与 `clearPending`（L3328）用双冒号 `"\(id)::"`。`design.md` L17 写按 `threadScopeKey` 索引，未明确清理前缀对齐方式。
- **未修后果**: 话题草稿图重进变永久加载圈不可用；多文件上传状态随离开话题丢失；撤权/只读清理可能因单/双冒号不匹配漏清话题内存附件与缓存图。
- **修订要求**: 明确在 `ChatStore` 中统一托管 `threadDraftPhotos`、`threadUploadedFiles`、`threadUploadDrafts`、`threadReplies`（及话题附件上传/移除/重试辅助方法），复用 `localMediaImages` 缓存缩略图以消除 `ThreadView` 局部 `draftPhotoThumbnails`，并统一 key 构造函数与 `resetProjection()` / `clearConversationState(_:)` / `clearReadOnlyDrafts(for:)` 清理前缀。

---

#### WARNING

##### `R1-W1`: `clearReadOnlyDrafts` 触发点名称与真实源码不符，且遗漏 `applyConversationList`、`applySeed` 与 SQLite 删除路径（含 `startQuietPreupload` 遗漏）
- **位置**: `design.md` L13, L15, L74（`关键决策 #4`）
- **证据**:
  - `ChatStore.swift` 中无 `reconcileLoaded`，实际方法是 `applySnapshot(_:request:deferSelectedDetail:)`（L1104-1163）。
  - 除 `applySnapshot`、`reconcileNetwork`（L1166）、`confirmConversation`（L1268）外，`applyConversationList`（L1246，由 `loadConversations()` 调用）、`applySeed`（L480，冷启动从 SQLite 装载草稿）及 `processOptimisticItem` 的 409/403 只读分支（L2698-2704）均会接触只读/已解散会话，漏接会导致列表刷新或冷启动后旧只读草稿残留。
  - `ChatStore.flushDrafts()`（L681）守卫 `guard self.drafts[id] != nil`，若 `clearReadOnlyDrafts` 直接置 `drafts[id] = nil` 而不通过 `replies[id] = nil; setDraft(id, "")` + 持久化删除（或在 `ChatRepository` 直接 `DELETE FROM drafts`），旧草稿行会留在 SQLite 并在下次冷启动复活。
  - 另：`incident.md` L58 要求 `startQuietPreupload` 也接受 `inspectedConversation?.id == id`，但 `design.md` L13 遗漏了 `startQuietPreupload`（`ChatStore.swift:2114`）与 `retryUpload` 异步返回后的同类检查（L2211）。
- **未修后果**: 只读草稿在冷启动复活或列表刷新后未清；未加入列表但已 `inspectedConversation` 打开的会话里照片静默预上传与文件上传回包被错误丢弃。
- **修订要求**: 修正方法名为 `applySnapshot`，补全 `applyConversationList` / `applySeed` / 只读发送失败路径调用，明确 SQLite `drafts` 行删除与 `cancelDraftPhotoUploads(for:)` + 话题草稿清理路径；补全 `startQuietPreupload` 与 `retryUpload` L2211 的 `inspectedConversation?.id == id` 对齐。

##### `R1-W2`: `persistAttempt` 字段引用错误且 `draftGenerations` 捕获时机未闭合
- **位置**: `design.md` L14, L73（`关键决策 #4`）
- **证据**:
  - `SendAttempt`（`SendAttemptStore.swift:4-7`）无 `threadRootMessageID` 字段，应为 `attempt.draft.threadRootMessageID`。
  - `enqueueSend`（`ChatStore.swift:2325-2326`）在 0ms 已同步调用 `replies[id] = nil; setDraft(id, "")`，随后 `persistAttempt`（L3155）先 `await flushDrafts()`。如果仅在 `persistAttempt` 入口读 `draftGenerations[id]`，拦不住 `enqueueSend` 与 `persistAttempt` 之间用户已新打的草稿；如果在 `setDraft(id, "")` 之前读，代次已变化导致永不匹配。
- **未修后果**: 实现时容易引入新的代次竞态，反而无法防止异步写库误清用户刚新打的同文本草稿。
- **修订要求**: 明确方案二选一之一并给出理由：（a）在 `enqueueSend` 同步清空 `setDraft(id, "")` **之后**捕获代次随 `OptimisticMessage` 传给 `persistAttempt`（或直接移除 `persistAttempt` L3169-3176 过时的主草稿清理，确认全部主聊天发送已由 `enqueueSend` 0ms 清空并经 `flushDrafts()` 落库，且所有 `SendRecoveryTests`/`ChatStateTests` 均兼容 `drafts[id] == ""`）。

##### `R1-W3`: `ConversationView` 多项现状/接口断言失准，且 `unseenCount` 状态机与浮层防重叠未设计
- **位置**: `design.md` L27-29, L50, L67-68（`关键决策 #2`）；`incident.md` L55
- **证据**:
  - `ConversationView.swift:129, 424, 429, 1030-1034, 1097-1106` **已经实现**主聊天定位跳转的 1.8s 脉冲高亮（`highlightedRootID` + `flashRoot(target.messageID, revision: revision)`），不存在 `focusedID`。若当前存在「跳入历史页尚未渲染完成就开始 1.8s 计时」等具体缺陷，应准确写明真实问题；否则不应虚构缺失功能重复造状态。
  - `ChatScrollCoordinator.swift` 无 `scrollToLatest()`，真实方法为 `latest()`（L120），且 `LatestMessagesButton`（L1244）已调用 `scroll.latest()`；`rowChanged` 签名是 `rowChanged(_ id: String, frame: CGRect)`（无 `id:` 标签），且 `optimisticRow` 必须同时挂载 `ChatScrollGeometryMarker(adapter: scrollState.physicalGeometry, role: .row(opt.key))` 与 `.onDisappear { scrollState.rowDisappeared(opt.key) }`（真机下 `physicalGeometry.isBound == true` 时 `atBottom` 只看 marker，不看 `rows`）。
  - `unseenCount` 未定义增量规则与复位条件（如何排除初始加载、`loadEarlier` 向上翻页、`history != nil` 历史上下文、自己发送的乐观/回声消息以及切换 `conversationID`），且 `LatestMessagesButton` 变为 `↓ N 条新消息` 胶囊后与左下角 `unreadThreadJumpPill`（`ConversationView.swift:309` 硬编码 `.padding(.trailing, scrollState.showLatest ? 72 : 12)`）存在横向重叠风险。
- **未修后果**: 上翻加载历史时错误弹出 `↓ 20 条新消息`；胶囊按钮遮挡未读话题跳转条；仅挂 `onGeometryChange` 漏挂 `ChatScrollGeometryMarker` 导致真机上 `atBottom` 依旧永久为 `false`。
- **修订要求**: 核实并修正 Item 13 现状描述；更正 `latest()` / `rowChanged(_:frame:)` / `rowDisappeared(_:)` 与 `ChatScrollGeometryMarker` 挂点；补全 `unseenCount` 计数状态机（仅在 live 模式且 `!scrollState.atBottom` 时对尾部新增非本人消息计数，回底/切换会话清零）及 `LatestMessagesButton` 与 `unreadThreadJumpPill` 的布局防重叠处理。

##### `R1-W4`: `ChatListView`「同事」筛选误绑裸 `soloMode`，且搜索态下 `personalRow` 落入普通行仍可能暴露置顶
- **位置**: `design.md` L31, L33；`incident.md` L56；`specs/im/ios-client.md` L26
- **证据**:
  - `ChatListView` 无 `soloMode` 属性（见 `NanoIMApp.swift:803`）。Web `conversation-sidebar.tsx:187` 传入的是 `soloState.isSoloPersonalOnly`（`chat-workspace-page.tsx:2258`），其在 iOS 对应的权威环境值是 `NanoIMApp.swift:735, 942` 注入的 `@Environment(\.teamDiscoveryEnabled)`（`user.team?.isSimplified(soloMode: soloMode) != true`，符合 `docs/specs/im/ios-client.md:646-648`）。直接绑定裸 `soloMode` 会在单人主机开启邀请或有第 2 位成员后错误隐藏「同事」芯片；另须在 `teamDiscoveryEnabled` 切为 `false` 且 `category == "people"` 时重置为 `"all"`。
  - `ChatListView.swift:155, 334` 在搜索态 `showPersonalRow == false` 时，PA 会话会经由 `conversationRow(chat)` 渲染；若仅在 `personalRow`（L147）传 `allowPin: false`，搜索 PA 时长按/左滑仍会暴露置顶/取消置顶。
- **未修后果**: 本机托管团队开放邀请后仍看不到「同事」筛选芯片；搜索个人助手时出现置顶菜单。
- **修订要求**: 改为读取 `@Environment(\.teamDiscoveryEnabled)` 并在变为 `false` 时重置 `category`；在 `conversationRow(chat)` 中同步传 `allowPin: chat.id != personalID`（或统一判断 `isPersonalConversation`）。

##### `R1-W5`: `ChatText.completion` 对 `.command` 向后扫描 `^[^\s/]*` 会吞掉中文正文；`ThreadView` 只读标已读须排除观察会话与未加入公开群
- **位置**: `design.md` L20, L37；`docs/specs/im/ios-client.md` L33, L186
- **证据**:
  - `docs/specs/im/ios-client.md:33` 要求「选择仅替换触发符号到当前光标区间，完整保留光标后其余正文」。按 `design.md` L20 向后扫描 `^[^\s/]*`，用户在已有中文正文前输入 `/`（如 `/|帮我看看`）再选中命令时，会把紧贴的 `帮我看看` 一起替换吞掉。词中替换 `/eff|ort` 只需向后扫描 ASCII 命令/技能名字符（如 `[A-Za-z0-9_:-]*`）。
  - `ThreadView.swift:342-346` 放开 `can_write == false` 标已读时，若不排除 `liveConversation.is_observer == true` 与 `liveConversation.is_member == false`，会对观察会话和未加入公开群误发 `POST /read`，违反 `docs/specs/im/ios-client.md:186` 的观察会话零未读静默契约并产生无意义 403。
- **未修后果**: 中文正文前补全命令时误删用户文字；只读观察会话与未加入公开群在进话题时发出非法已读请求。
- **修订要求**: 收窄 `.command` 向后扫描字符集为 `[A-Za-z0-9_:-]*`（仅覆盖 ASCII 命令/技能残尾，绝不吞并 CJK/普通正文）；`ThreadView` 标已读守卫明确为 `(confirmed || window.root != nil) && !unavailable && acceptedCleanup == cleanup && liveConversation.is_observer != true && liveConversation.is_member != false`。

##### `R1-W6`: 审查安排对可见原生交互/物理滚动几何改动缺少真实模拟器验证与录屏评估依据，且 delta-spec 未按 `MODIFIED` 锚定既有 canonical 条款
- **位置**: `design.md` L86-93（`本次审查安排`、`关键旅程录屏`）；`specs/im/ios-client.md` L7-26
- **证据**:
  - 本次改动包含多个真机/模拟器可见交互与 UIKit 物理几何面：`optimisticRow` 的 `ChatScrollGeometryMarker` 挂载（`ChatScrollGeometryAdapter.isBound` 仅在真实 UIKit `UIScrollView` 视图树中生效，纯 Swift 单测无法覆盖）、`LatestMessagesButton` 胶囊与未读话题浮层的空间关系、`personalRow` 去置顶交互、`VoiceDraftStatus` 错误关闭按钮、`ThreadView` 缩略图与多文件上传条渲染。按 `docs/development/frontend-experience.md:14` 与 `change-design-reviewer` 规则，审查安排仅写 `change-code-review` + `unit-test` 且直接声明「关键旅程录屏: 不录」，对可见交互影响偏弱。
  - `specs/im/ios-client.md` 将全部条款放进 `## ADDED Requirements`，而其中 `/` 补全区间、列表 `[草稿]` 与搜索态优先级、失败文件发送行为、单人精简筛选直接收紧或修改了 `docs/specs/im/ios-client.md` L31-35、L65-70、L178、L481-497、L646-648 的既有 Scenario。全部用 `ADDED` 会导致归并后 canonical spec 内部同时存在两套互相打架的条款（如 L33 与新词中替换规则）。
- **未修后果**: UIKit 物理滚动几何回归与浮层重叠无法在单测期暴露；归并后 canonical spec 出现语义矛盾。
- **修订要求**: （1）在 `本次审查安排` 中补齐对可见布局与 UIKit 物理滚动几何的真实模拟器验证路径（如模拟器启动/实测或补充 `frontend-experience-review` / 关键状态验证说明），并按 `docs/development/change-workflow.md` 重新给出与可见交互影响相称的录屏安排或具体豁免边界；（2）将 `specs/im/ios-client.md` 中修改既有行为的条款拆入 `## MODIFIED Requirements` 并保留仍适用的原 Scenario，仅将真正新增语义放 `## ADDED Requirements`。

---

### Recommendations

- **`R1-R1`（`VoiceDraft` 清理挂点）**: `VoiceDraft.clearNotice()`（`VoiceDraft.swift:265`）当前为 `private`，建议改为 internal；可在 `VoiceDraft` 增加 `noticeAutoDismiss: Bool` 标记以仅对非自动消失错误展示关闭按钮（或对所有 notice 统一提供关闭按钮），并在 `VoiceDraftLifecycle` 中通过 `.onChange(of: draft)` 自动清除错误提示，同时在主聊天/话题发送入口调用 `voice.clearNotice()`。
- **`R1-R2`（`ChatInfoView` 个人助手置顶开关一致性）**: `ChatInfoView.swift:100-110` 目前对个人助手私聊仍展示「置顶聊天」开关，建议确认是否同步隐藏（`personal?.conversation_id != chat.id`），避免列表去置顶而详情仍可置顶。
- **`R1-R3`（断网内建命令兜底细节）**: `filterCommandChoices` 在 `commandSets.isEmpty` 时提供 `/stop` `/new` `/compact` 兜底，建议明确仅当 `participants.contains { $0.type == "agent" && $0.is_deleted != true }` 时触发，且使用中英文 `L(...)` 描述，避免已删除 Agent 私聊仍弹内建命令。

---

## Round 2

- **reviewer**: independent Gate 2 design reviewer (subagent `c6256936-7a17-47ce-9df9-99a624e32ed4`)
- **target**: `docs/changes/bugfix-993-ios-chat-core-parity-fixes/` (`design.md`, `specs/im/ios-client.md`)
- **review_mode**: `closure`
- **mode_reason**: 作者针对 Round 1 全部 5 CRITICAL 与 6 WARNING 定点修订了 `design.md` 与 `specs/im/ios-client.md`，核心需求与单 Milestone 范围未扩张；本轮逐项复核历史问题闭环并验证仓内文档与五端门禁。未受影响项引用 Round 1 证据（`retained_from: Round 1`）。
- **started_at**: `2026-12-16T17:17:15+09:00`
- **completed_at**: `2026-12-16T17:19:00+09:00`
- **duration**: `1m45s`

### Verdict

**Approved** — `0 CRITICAL`, `0 WARNING`, `4 Recommendations`

Round 1 全部 5 项 CRITICAL 与 6 项 WARNING 均已在 `design.md` 与 `specs/im/ios-client.md` 实质性收口闭环；`python3 scripts/docs_check.py` 与 `python3 scripts/check_platform_parity.py --base-ref origin/develop --head-ref HEAD` 全绿通过。方案已具备进入 `M1-ios-chat-core-parity` 实施的条件。

### 历史问题闭环

| 原 Issue ID | Author Resolution 摘要 | 本轮核验证据 | 状态 |
|---|---|---|---|
| `R1-C1` | `ChatText.wire()` 右边界收紧为 `(?![A-Za-z0-9_])`，对齐 Web `composer-mentions.ts:28-29` | `design.md` L27, L85；与 `composer-mentions.ts:28-29, 39-47` 及 `ChatTextTests.swift:154-170` 完全兼容 | `closed` |
| `R1-C2` | 群聊前置目标复用 `ChatText.mention(actor, participants:)` 规避重名歧义，保留 `ChatText.command(_:agentID:)` 契约，明确 `leadingAgentIDs` 为 `0 / 1 / >=2` 规则 | `design.md` L29-34, L62, L86；`specs/im/ios-client.md` L47, L52；与 `ChatTextTests.swift:6-13, 23-28` 兼容 | `closed` |
| `R1-C3` | 明确保留 `ConversationView` `.disabled(voice.busy \|\| !uploads.isEmpty)` 与 `enqueueSend` 既有契约，仅解除 3 处 `guard pending[id] == nil` | `design.md` L13, L76-78；`specs/im/ios-client.md` L47, L52；与 `ChatStateTests.swift:504-527` 及 canonical spec L178 一致 | `closed` |
| `R1-C4` | `submitReadBoundary` 返回 `Bool`、`failedReadAllID` 接入 `retryListError()`、每轮刷新 `readRequest()`、`TaskGroup` 保留 `(rootID, replyID)` 更新缓存根消息未读 | `design.md` L16-19, L92-93；`specs/im/ios-client.md` L47, L52 | `closed` |
| `R1-C5` | `ThreadView` 缩略图复用 `store.localMediaImages`、新增 `threadUploadDrafts`、统一清理 `"\(id):"` 与 `"\(id)::"` 键 | `design.md` L20-25, L46-48, L63；`specs/im/ios-client.md` L29, L34 | `closed` |
| `R1-W1` | 修正 `applySnapshot`，补齐 `applyConversationList`/`applySeed`/只读失败路径，经 `setDraft(id, "")` 擦除 SQLite；补齐 `startQuietPreupload` 与 `retryUpload` L2211 | `design.md` L13, L15, L77, L88-89 | `closed` |
| `R1-W2` | 修正为 `attempt.draft.threadRootMessageID`，明确移除 `persistAttempt` L3169-3176 过时清理块 | `design.md` L14, L90 | `closed` |
| `R1-W3` | 复用既有 `highlightedRootID`/`flashRoot(_:)`、更正 `scrollState.latest()` / `rowChanged(_:frame:)` / `rowDisappeared(_:)` 与 `ChatScrollGeometryMarker`、补齐 `unseenCount` 状态机与胶囊右侧避让 | `design.md` L38-41, L61, L80-82；`specs/im/ios-client.md` L11, L16 | `closed` |
| `R1-W4` | 复用 `@Environment(\.teamDiscoveryEnabled)` 并在变为 `false` 时重置 `category`；搜索态 PA `conversationRow` 同步传 `allowPin: false` | `design.md` L42-45, L64；`specs/im/ios-client.md` L20-25, L56-61 | `closed` |
| `R1-W5` | `.command` 向后扫描收窄为 `^[A-Za-z0-9_:-]*`；`ThreadView` 只读标已读排除 `is_observer \|\| !is_member` | `design.md` L28, L49, L86；`specs/im/ios-client.md` L29, L34 | `closed` |
| `R1-W6` | `specs/im/ios-client.md` 6 项均以 `MODIFIED Requirements` 精确锚定 canonical `docs/specs/im/ios-client.md` 标题；审查安排与录屏说明对齐 `change-workflow.md` 及真模拟器 UIKit 物理滚动单测（`ChatScrollPolicyTests.swift:380-448`） | `specs/im/ios-client.md` L7-61；`design.md` L109-115；`docs_check.py` 与 `check_platform_parity.py` 均通过 | `closed` |

### Coverage 与证据

- 本轮采用 `closure` 模式核实全部 11 项 Round 1 问题及门禁：`python3 scripts/docs_check.py` 通过（254 maintained Markdown sources, 77 required routes），`python3 scripts/check_platform_parity.py --base-ref origin/develop --head-ref HEAD` 通过。
- 未受影响项（五端对齐矩阵、无后端/Web/SQLite schema 变更约束、`resetProjection()` 清 `openThreadRoot`、`VoiceDraft` 错误横幅关闭与单 Milestone 拆分）沿用 Round 1 核验证据（`retained_from: Round 1`）。

### Issues

无（`0 CRITICAL` / `0 WARNING`）。

### Recommendations

- **`R2-R1`（避免双 `@@`）**: `ChatText.mention(actor, participants:)` 返回值已自带前导 `@`（`ChatText.swift:52`），实现 `design.md` L34 时直接拼接 `"\(mention) /\(command.name)"`，不要再前置额外的 `@`。
- **`R2-R2`（`listError` `didSet` 赋值顺序）**: `ChatStore.swift:200` 若在 `listError.didSet` 同步清零 `failedReadAllID = nil`，须与 `updateConversationPreference`（L1215-1216）保持一致：**先写 `listError = ...`，再写 `failedReadAllID = id`**，防止 `didSet` 立刻清除刚记录的重试目标。
- **`R2-R3`（`atBottom` 可见性与物理滚动测试文件名）**: `ChatScrollCoordinator.swift:87` 的 `atBottom` 当前为 `private`，实现 `unseenCount` 时可放开为 internal（或直接参考 `!scrollState.showLatest`）；`design.md` L109/L111 所提 UIKit 物理滚动测试对应仓内实际文件 `src/IM/ios/Tests/ChatScrollPolicyTests.swift`，新增 `optimisticRow` 物理滚动单测落入该文件即可。
- **`R2-R4`（归并 canonical spec 时保留原 Scenario）**: 归档合并 `specs/im/ios-client.md` 的 6 项 `MODIFIED Requirements` 至 `docs/specs/im/ios-client.md` 时，按 `docs/specs/CONTRIBUTING.md` 保留对应 Requirement 下所有仍适用的既有 Scenario。
