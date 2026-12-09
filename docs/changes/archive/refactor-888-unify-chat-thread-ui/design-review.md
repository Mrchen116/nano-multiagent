# Design Review Record — `refactor-888-unify-chat-thread-ui`

## Round 1
- **Mode**: `full`
- **Target**: `afacfdba9` (`unit/refactor-888-unify-chat-thread-ui`)
- **Verdict**: `Issues Found` (`5 CRITICAL / 4 WARNING / 2 Recommendations`)

### Disposition Matrix (R1 → R2)

| ID | Severity | Disposition | Resolution Summary |
|---|---|---|---|
| `R1-C1` | CRITICAL | `accepted` | 将 `slash-picker.tsx`、`mention-picker.tsx` 纳入范围并设计 `ownerInputRef` 按键归属隔离（含 `MentionPicker` `isComposing`/`Escape`/外部点击关闭）；`MessagePane` 顶层 `Escape` 改为仅校验当前事件目标所在输入框的 picker 打开态，消除双框劫持与死锁。 |
| `R1-C2` | CRITICAL | `accepted` | `design.md` 决策 1 明确将 `ThreadColumn` 草稿与上传状态机完全向 `MessagePane` 收敛：统一使用 `editComposerDraft(..., conversation.id)`、上传 ready 投影到 `pending`、5 附件上限计入去重后的 `pending + uploads`、`send(onlyText)` 从 `pending` 取附件并保留失败 `uploads`。 |
| `R1-C3` | CRITICAL | `accepted` | `design.md` 决策 2 明确 `ActiveMessageAction` 按 `source` 分流清理避免误关话题菜单、`source === "thread"` 禁用 Fork 与 `onOpenThread`、抽离 `components/message-actions.tsx`（`MessageActionList` + `useMessageActionTriggers`）并用 `testIdPrefix="thread-"` 隔离双栏 `data.root`。 |
| `R1-C4` | CRITICAL | `accepted` | 将 `ConversationView.swift` 纳入范围与 M1，明确 `TopicEntryButton` 新增 `participants: [ActorRef] = []` 并由 `ConversationView.swift:720` 传入，且补齐清理后空串回退规则。 |
| `R1-C5` | CRITICAL | `accepted` | 修正 `## 五端对齐矩阵` 为精确 5 行与合法枚举值，并通过 `python3 scripts/docs_check.py`。 |
| `R1-W1` | WARNING | `accepted` | 补齐 `ChatComposerProps.visible`、`cancelReplyLabel`/`sendAriaLabel` ARIA 兼容、`timelineTimeDividers(items, locale, timeZone?)` 导出兼容及 `data.root` 分隔/上下文边界。 |
| `R1-W2` | WARNING | `accepted` | `specs/im/web-chat-ux.md` 完整保留 7 条既有 Scenario 并追加新 Scenario；`design.md` 契约层增量写明归并时同步更新 `docs/specs/im/spec.md:26` iOS Client 计数（28→29）。 |
| `R1-W3` | WARNING | `accepted` | `本次审查安排` 增补组 2 Web 真实入口 `frontend-experience-review`，`Runbook for Reviewer` 补充隔离 `./scripts/e2e-up.sh` / `./scripts/e2e-down.sh` 走查与无外部凭据声明。 |
| `R1-W4` | WARNING | `accepted` | 修正 `motivation.md` / `design.md` 中高亮镜像仅高亮 `@mention` 的现状描述，明确 `update_wait` 位置与失败态 `receipts` 条件，并补全 M1 文件范围。 |
| `R1-R1` | Recommendation | `accepted` | 在 `OptimisticMessageRow` 补齐 `onTouchCancel`、10px 容差与卸载 `clearTimeout`。 |
| `R1-R2` | Recommendation | `accepted` | 限定 `ThreadColumn` 的 `readOnlyNotice` 仅在 `!canWrite && Boolean(data) && !denied` 时展示。 |

## Round 2

### Verdict
**Approved** (`0 CRITICAL / 0 WARNING`)

- **Mode**: `delta` (`afacfdba9..a918a8941`)
- **Closure**: All 5 CRITICAL (`R1-C1`–`R1-C5`), 4 WARNING (`R1-W1`–`R1-W4`), and 2 Recommendations (`R1-R1`–`R1-R2`) verified closed; `python3 scripts/docs_check.py` and `python3 scripts/check_platform_parity.py --base-ref origin/develop` both exited 0.
