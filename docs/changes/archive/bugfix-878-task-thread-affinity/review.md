# bugfix-878-task-thread-affinity: Review

## 范围与版本

- 本次问题与需求/设计位置：[`incident.md`](incident.md)、[`design.md`](design.md)、[`design-review.md`](design-review.md)、[`specs/im/task-graphs.md`](specs/im/task-graphs.md)、[`specs/gateway/task-graphs.md`](specs/gateway/task-graphs.md)
- 实际 `executed_base` / `validated_at`：`64bb06a24a5f92dace65411ce013f9ffaf8b817c` / 初审 `8b3ff4e7b109e469220503482891c7cbe7b179d9`、闭环复验 `d12c012fe87062e54cd291c3efe8f3e76e75a793`
- 最终 `effective_base` / `effective_through` 与保留依据：合并最新 `origin/develop` (`05967e3f5`, PR #651 `bugfix-875-invalidated-permission`) 至 `e328f32ea3927cbc99dd331ff0bbaf5cc74f13a9` 后执行 canonical spec 归并与 unit 归档。上游增量仅涉及 `bugfix-875` 失效权限卡，唯一交集为自动重新生成的 `NativeHTTPValidation.js` 与 `ChatStateTests.swift` 末尾独立用例追加，零重叠改动 `task-graphs`、PA、DSH、Context 或 Web/iOS 任务逻辑；`change-code-review`（`d12c012fe`）与 `agent-context-review`（`8b3ff4e7b`）结论全部有效保留（`retained`），并在同步后复跑契约、文档、跨平台一致性与受影响测试确认无回退。

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 代码正确性、架构边界、五端一致与最终 delta 校对（初审） | `change-code-review` + `corrected-delta` · 独立子代理 `e0fee84c` · `full`（`8b3ff4e7b`） | `fail` | 发现 2 项 `WARNING`（`F1`、`F2`）及 1 项非阻断建议（`F3`）；`delta-spec` 整体与实现对齐；`pytest tests/contract/test_runtime_dependency_contract.py` 15/15、新单测 11/11、`docs_check` 与 `check_platform_parity` 均通过。 |
| `F1`、`F2`、`F3` 闭环复验与最终 delta 校对 | `change-code-review` + `corrected-delta` · 独立子代理 `e0fee84c` · `closure` / `delta`（`d12c012fe`） | `pass` | 逐项核验 `8b3ff4e7b..d12c012fe` 4 个文件改动，`F1`/`F2`/`F3` 全部关闭且无新回退；独立复跑 `apps/im-server/tests/task-thread-affinity.test.ts`（5/5）、`docs_check`、`check_platform_parity` 全部通过；作者重跑 iOS 模拟器 `ChatStateTests`（19/19）与 `TaskContractsTests`（10/10）`TEST SUCCEEDED`。 |
| Agent 模型可见信息（Global system prompt、schema、tool 输出、`task-context`、`task-execution`/`task-reminder`、`task-feedback`、builtin skills） | `agent-context-review` · 独立子代理 `e0fee84c` · `full`（`8b3ff4e7b`，`d12c012fe` 起 `retained`） | `pass` | 独立运行真实 `TaskGraphService` + `Messaging` + `ToolReferences` + `InboxStore` + `TaskExecution` + DSH 组装路径并逐项审阅实际输出：所有原子 ID `<= 8` 字符且 `conversation_id` / `delivery_target` 前缀一致（如 `c_ee19e4` / `4f937aab` / `c_ee19e4:4f937aab`），Global 与 SingleThread 模式语义清晰、无将同会话 Thread 强拉回主时间线的冲突指令、静态前缀稳定。`8b3ff4e7b..d12c012fe` 及后续同步未修改任何 Context/Prompt/Skill/投影文件，结论有效保留。 |

## Findings 与关闭

### `F1`（`WARNING` · `CONFIRMED` · `closed`）
- **位置**：`src/IM/ios/NanoIM/Features/Chat/ChatStore.swift:696-718`（调用方 `ConversationView.swift:352-356`）
- **问题与影响**：`resolvePendingThreadRoot` 使用 `try?` 吞掉了 SwiftUI `.task(id:)` 因时间线更新触发的 `CancellationError`，且 `fallbackDraft` 回退分支未守卫 `pendingThreadTarget == target`，可能造成冷启动跳转取消时误清目标并将有效引用落入主对话草稿，或在 `resetProjection()` / 撤销会话并发竞态中泄漏草稿。
- **修复与关闭**：主 Agent 于 `d12c012fe` 显式区分 `CancellationError` 与 `URLError(.cancelled)`（直接返回 `nil` 不修改状态），并在清理与回退前增加 `guard !Task.isCancelled, pendingThreadTarget == target else { return nil }`；在 `src/IM/ios/Tests/ChatStateTests.swift` 补充场景 5（并发取消）与场景 6（并发 `resetProjection`）单测，Xcode 模拟器 `ChatStateTests` 19/19 通过；独立审查者 `e0fee84c` 在 `d12c012fe` 复验确认 `closed`。

### `F2`（`WARNING` · `CONFIRMED` · `closed`）
- **位置**：`apps/im-server/tests/task-thread-affinity.test.ts`（对照 `design.md` M1 退出标准 ② / Gate 2 `R1-W3`）
- **问题与影响**：虽实现代码已通过 `personal-actions.ts` 透传 `thread_root_id`，但缺少覆盖 PA 共享群审批链路（`prepareChecked -> review -> commitChecked -> executeDelegated`）的自动化回归测试。
- **修复与关闭**：主 Agent 于 `d12c012fe` 在 `apps/im-server/tests/task-thread-affinity.test.ts` 补齐共享群 PA 审批链路合法与跨会话非法 `thread_root_id` 双路径测试；独立审查者 `e0fee84c` 实跑 5/5 通过并确认 `closed`。

### `F3`（`RECOMMENDATION` · `CONFIRMED` · `closed`）
- **位置**：`docs/changes/bugfix-878-task-thread-affinity/specs/im/task-graphs.md:82`
- **问题与影响**：原表述将在线服务端降级与本地缓存回退混写为单句，Web/Desktop 实时查询降级与 iOS 本地缓存回退语义可更精确。
- **修复与关闭**：主 Agent 于 `d12c012fe` 细化措辞区分在线降级为 `null` 与原生 iOS 本地缓存回退保留主对话草稿；独立审查者 `e0fee84c` 复验确认 `closed`。

当前无存活阻塞或未关闭 findings。

## 流程收口

- **重要目标和关键设计覆盖**：已完成 `document_json.thread_root_id` 正交存储、创建校验与读/写/通知/反馈全路径退化、群内任务通知 `attention_actor_ids` 旁路与 `!isTaskNotice`、PA `<chat>:<root>` / `current:<root>` 仅 `create` 透传与短 ID `delivery_target` 投影、Global/SingleThread/Skill 上下文重写，以及 Web/Desktop/iOS 全入口回聊与草稿对齐。
- **开放问题 / pending / inconclusive**：无。
- **最终 delta 校对**：独立审查者已核对 `specs/im/task-graphs.md` 与 `specs/gateway/task-graphs.md` 与最终实现完全一致，已归并至 canonical `docs/specs/im/task-graphs.md` 与 `docs/specs/gateway/task-graphs.md`。
- **版本变化后保留 / 补验的判断与依据**：`8b3ff4e7b -> d12c012fe` 由 `e0fee84c` 增量关闭 `F1`/`F2`/`F3`，`agent-context-review` 无 Context 文件改动故 `retained`；`d12c012fe -> e328f32ea` 同步 `origin/develop`（PR #651）无功能交集，重新生成契约并通过全套本地校验与受影响单测。
- **测试资源回收结果**：临时 Xcode DerivedData `/tmp/nano-ios-build-878` 已删除清理；未启动常驻后台 E2E 进程。
- **交付范围与剩余事项**：推送分支 `unit/bugfix-878-task-thread-affinity` 并创建指向 `develop` 的 PR（不自动合并）；按仓库规则保留开发 worktree `/Users/czj/Repos/nano-multiagent/.worktrees/bugfix-878-task-thread-affinity` 至 PR 合入后清理。
