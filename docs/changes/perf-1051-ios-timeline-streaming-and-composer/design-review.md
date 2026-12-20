# perf-1051: iOS 会话时间线恢复、流式刷新与输入区重绘优化 — 设计评审

## Round 1

- **Reviewer**: `pr-reviewer-ui` (`change-design-reviewer` + `performance-review`)
- **Target**: `docs/changes/perf-1051-ios-timeline-streaming-and-composer/{motivation.md,design.md}` @ `50fc837ad156de74c77f71a9880c85a1a77efcfb`
- **review_mode**: `full`
- **mode_reason**: R1 首次独立设计评审，完整核对现状断言、关键性能决策与不变量、五端对齐矩阵、审查安排及契约一致性。
- **started_at**: `2026-12-20T17:04:15Z`
- **completed_at**: `2026-12-20T17:08:20Z`
- **duration**: `4m05s`

### Verdict

Issues Found (0 CRITICAL, 1 WARNING)

### Coverage 与证据

1. **现状落点与性能机制核实**：对照 `ChatStore.swift:1927-1960, 2006-2022, 2301-2386, 2517-2532`、`ChatRepository.swift:759-847`、`ConversationView.swift:111-125, 230-256, 304, 414-421, 455, 488-618, 883-900` 与 `ChatStateTests.swift:158-178` 逐处核实 4 项瓶颈与不变量（无锚点单页尾窗替换与 5 页锚点上限、纯流式事件跳过列表刷新与 250ms 游标合批、输入子视图与空会话推荐词草稿订阅隔离、已解散群跳过 3s `loadChat` 并保留 `is_member == false` 的 `inspectConversation` 撤权复核）。
2. **五端矩阵与契约边界**：`## 五端对齐矩阵`（`iOS: native-sync`，其余四端 `platform-exempt`）通过 `check_platform_parity.py`；对照 `docs/specs/im/ios-client.md` 既有条款确认 `no spec delta` 与 `不录` 录屏安排合理。
3. **文档完整性检查**：提交后运行 `docs_check.py` 检出 `design.md:18` 相对链接层级偏移 1 级。

### Issues

- **`R1-W1`（WARNING）— `design.md` 活跃态相对路径层级错误导致 `docs_check.py` 失败**
  - **位置**：`docs/changes/perf-1051-ios-timeline-streaming-and-composer/design.md:18`
  - **证据**：`python3 scripts/docs_check.py` 报错 `[BROKEN_LINK] .../design.md:18: '../../../specs/im/ios-client.md' does not resolve to a tracked file or directory`。活跃 unit 位于 `docs/changes/<unit>/`，相对 `docs/specs/` 应为 `../../specs/im/ios-client.md`。
  - **未修后果**：阻塞仓库文档完整性门禁 `./scripts/docs-check`。

### Recommendations

- **`R1-R1`（可选实现提示，不阻断）**：M1 实现 `replaceWindow == true` 时，除 SQLite `ChatRepository.applyPage` 清理旧窗口外，建议在 `ChatStore.applyPage`（含 `repository != nil` 与单测内存态 `repository == nil` 两个分支）同步以空基线替换 `timelines[id]`，并在 `ChatStore.loadChat` 将 `if older || before[id] == nil` 扩展为 `if older || replaceWindow || before[id] == nil`，避免同一会话在内存中残留缺口前的旧消息与旧 `before[id]` 游标。

### Author Resolutions

- **`R1-W1` accepted**：已将 `design.md:18` 的相对链接修正为 `../../specs/im/ios-client.md`，先 `git add` 后实跑 `./scripts/docs-check` 验证通过。
- **`R1-R1` accepted**：M1 实现时同步在 `ChatStore.applyPage` 的 `repository != nil` 与 `repository == nil` 双分支按 `replaceWindow ? [] : (timelines[id] ?? [])` 重建内存窗口，并在 `loadChat` 按 `if older || replaceWindow || before[id] == nil` 同步更新 `before[id]`。

## Round 2

- **Reviewer**: `pr-reviewer-ui` (`change-design-reviewer` + `performance-review`)
- **Target**: `docs/changes/perf-1051-ios-timeline-streaming-and-composer/{motivation.md,design.md,design-review.md}` @ `202ebb353a36d9e2a91333633ca8105f52dcfdcc`
- **review_mode**: `closure`
- **mode_reason**: 仅针对 `R1-W1`（`design.md:18` 活跃态相对链接层级）核实闭环，其余设计范围未变（`retained_from: Round 1`）。
- **started_at**: `2026-12-20T17:11:30Z`
- **completed_at**: `2026-12-20T17:12:45Z`
- **duration**: `1m15s`

### Verdict

Approved (0 CRITICAL, 0 WARNING)

### 历史问题闭环

- **`R1-W1` — `closed`**：`design.md:18` 已修正为 `../../specs/im/ios-client.md`，255 份跟踪 Markdown `docs_check.py` 与 `check_platform_parity.py` 均通过；`R1-R1` 实现提示已记录采纳。

### Issues

无（0 CRITICAL, 0 WARNING）。

### Recommendations

无。
