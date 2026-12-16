# Gate 2 Design Review: feat-996-composer-task-links

## Round 1

### Metadata

- **Reviewer**: independent Gate 2 design reviewer (`change-design-reviewer`, subagent `5c20261b-39c8-489d-893e-25982777fbe4`)
- **Target**: `docs/changes/feat-996-composer-task-links/`（`spec.md`、`design.md` v1、`specs/im/web-chat-ux.md`、`specs/im/ios-client.md`、`specs/im/task-graphs.md`）
- **review_mode**: `full`

### Verdict

**Changes Requested** — `6 CRITICAL`, `5 WARNING`

### Issues

- **C1 [CRITICAL]**：iOS `IMClient.prepareMessage` 无条件执行 `ChatText.wire(draft.content, ...)`，会破坏任务标题内 `@` 并在 Phase 1 照片延迟上传时丢失已清空的 `draftTaskLinks`；`design.md` 漏列 `ChatAPI.swift` 与 `ChatModels.swift`。
- **C2 [CRITICAL]**：iOS `ChatStore.flushDrafts` 将 `self.drafts[id]` 与写入串 `body` 对比，写入序列化 Markdown 后会导致 `dirtyDraftIDs` 永不清且失败不重试；同时需明确 `setDraft` 在 `taskLinks == nil` 时对既有调用点（`setReply`/`adoptCompose`/`enqueueSend`/`selectCompletion`/`VoiceDraft`）的语义。
- **C3 [CRITICAL]**：iOS `NanoIMApp.handleInAppURL` 重建 `PendingThreadTarget` 仅复制 `fallbackDraft: String?`、`resolvePendingThreadRoot` 未同步清理/迁移 `threadDraftTaskLinks`；`TaskReferenceDraft` 与 `TaskReferencePayload` 命名不一致；M2 漏列 5 个中间 `onReference` 透传文件；且三参 `prepareTaskReference` 自动转换会破坏 `ChatStateTests.swift:586-637`。
- **C4 [CRITICAL]**：iOS `ComposerTextView` 中文 IME 组合态常绕过 `shouldChangeTextIn`，需要 `(lastSettledText, lastSettledLinks)` 在 `markedTextRange == nil` 协调、`updateUIView` 比较 `(lastRenderedText, lastRenderedLinks)` 并保存恢复 `selectedRange`，且明确禁用 `NSAttributedString.Key.link`。
- **C5 [CRITICAL]**：Web `matchMentionTrigger`/`matchSlashTrigger` 与 iOS `ChatText.completion` 未传入 `taskLinks` 且未拦 `cursor === span.end` 与区间重叠，任务标题含 `@`/`/` 时会误弹候选面板。
- **C6 [CRITICAL]**：Web `optimistic-send-store.ts` 路径写错且漏列 `prepareSendAttempt`/`hydrateOptimisticSends`；`tryAtomicMentionBackspace` 未反向平移 `draftTaskLinks`；React 19 JSX `onBeforeInput` 不触发 `deleteContentBackward` 需原生监听器；无 `MemoryRouter` 的 `MessagePane` 单测不能无条件调用 `useNavigate()`。
- **W1~W5 [WARNING]**：`ThreadView` 双 `.onChange` 竞态及明确主聊天持久化边界、`decodeStoredDraft` 字符扫描器与 `.task` 过滤、失权清理符号修正为 `clearConversationState(_:)`、Web `discussInChat` `setSelectionRange` / `buildMirrorNodes` 不受 `isGroup` 限制 / 镜像显式 `line-height: 1.5` / `onScroll` 清悬停 / `event.detail <= 1`、以及 `draftTaskLinks` 全量 reset/dirty 检查。

### Author Resolution (design.md v2 & specs/im/ios-client.md)

- **`C1`~`C6`、`W1`~`W5` 及 `R1`~`R3` 全部采纳并闭环**：已在 `design.md` v2 与 `specs/im/ios-client.md` 逐项修订完成（详见 `design.md` Changelog），提交 Round 2 `delta` 复审。

---

## Round 2

### Metadata

- **Reviewer**: independent Gate 2 design reviewer (`change-design-reviewer`, subagent `5c20261b-39c8-489d-893e-25982777fbe4`)
- **Target**: `docs/changes/feat-996-composer-task-links/`（`spec.md`、`design.md` v2、`specs/im/web-chat-ux.md`、`specs/im/ios-client.md`、`specs/im/task-graphs.md`）
- **review_mode**: `delta`

### Verdict

**Approved** — `0 CRITICAL`, `0 WARNING`

### 历史问题闭环

| 原 Issue ID | 状态 | 核实要点 |
|---|---|---|
| `C1` | **closed** | `ChatModels.swift`（`PendingSend.wireContent`）与 `ChatAPI.swift`（`prepareMessage` 优先使用 `wireContent`）已纳入设计及 M2，单遍计算并兼容 Phase 1 照片上传 |
| `C2` | **closed** | `ChatStore.serializedDraftForStorage(_:)` 统一驱动 `queuedDrafts`/`flushDrafts` 脏检查与重试，并闭合全部 `setDraft` 调用点 |
| `C3` | **closed** | 统一 `TaskReferencePayload(title:url:)`、补齐全部 6 个 iOS 透传文件、`PendingThreadTarget.fallbackTaskReference` 与 `resolvePendingThreadRoot` 迁移，保留三参 raw-text 兼容 `ChatStateTests` |
| `C4` | **closed** | `ComposerTextView.Coordinator` 以 `(lastSettledText, lastSettledLinks)` / `(lastRenderedText, lastRenderedLinks)` 保护中文 IME 与光标，显式禁止 `NSAttributedString.Key.link` |
| `C5` | **closed** | Web `matchMentionTrigger`/`matchSlashTrigger` 与 iOS `ChatText.completion` 均拦截 `cursor > span.start && cursor <= span.end` 与区间重叠 |
| `C6` | **closed** | 修正 `optimistic-send-store.ts` 路径并覆盖 `prepareSendAttempt`/`hydrateOptimisticSends`；补齐反向偏移平移、React 19 原生 `beforeinput` 与无 `MemoryRouter` 单测兼容 |
| `W1`–`W5` / `R1`–`R3` | **closed** | `ThreadView` 消除双 `.onChange` 竞态并明确主聊天持久边界、`decodeStoredDraft` 字符扫描器、符号修正、Web 焦点光标/`isGroup`/镜像 `line-height`/悬停与双击门控及全量 reset 清单均已闭环 |
