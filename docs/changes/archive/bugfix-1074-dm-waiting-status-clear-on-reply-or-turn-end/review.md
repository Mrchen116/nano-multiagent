# bugfix-1074-dm-waiting-status-clear-on-reply-or-turn-end: Review

## 范围与版本

- 本次问题与修复记录：[fix.md](fix.md)
- Reviewed HEAD：`f9f2febcef04316bc2b43027411041f3f0089b4f`
- 基线范围：`origin/develop`（`af4beb5c3bbe5bf53e86dc0d13c3928a2eccc0b3`）.. `f9f2febcef04316bc2b43027411041f3f0089b4f`
- 整体结论：`Approved`

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| IM Server / Web（含共享前端 Desktop）/ iOS 三端私聊等待状态清除逻辑（不依赖 `reply_to`、后续回复与轮次终态/失败提示即清除、保留新发消息与话题隔离）、SQL 参数与索引、流式草稿与下游指标一致性及回归单测 | `change-code-review`（独立只读 subagent `d4b92a60-8efe-425a-9d36-a9c6a2e90dcb`，Reviewed HEAD `f9f2febcef04316bc2b43027411041f3f0089b4f`） | `pass` | 完整核查 `apps/im-server/src/message-records.ts`、`apps/im-server/src/work-records.ts`、`src/IM/frontend/src/features/personal-agent/personal-agent-collaboration.tsx`、`src/IM/ios/NanoIM/Features/Chat/ChatModels.swift`、`src/IM/ios/NanoIM/Features/Chat/ConversationView.swift` 及三端回归单测；确认 SQL 绑定参数、索引利用、乱序同步防复活、`usage-facts` / `pruneAgentRingBuffer` / `LiveWork` 语义均一致且零阻塞问题。测试全绿：IM Server `relay-recovery.test.ts` 9/9 与相关 5 个测试文件 33/33、Web/Desktop `tsc -b` + `personal-agent.test.tsx` & `chat-workspace.integration.test.tsx` 111/111、iOS 模拟器 `NanoIMTests/TimelineTests` 4/4。 |
| Current Spec 核对（`docs/specs/im/conversations-messages.md`） | `change-code-review`（独立只读 subagent `d4b92a60-8efe-425a-9d36-a9c6a2e90dcb`） | `no spec delta` | `docs/specs/im/conversations-messages.md` 既有条款「收到对应回复或处理结束后移除，明确失败沿用原有错误提示」从未要求 `reply_to` 引用；本次修复使三端实现与既有规格重新对齐，无需修改规格文档。 |

## Findings 与关闭

- 无阻塞 findings（0 项）。
- 非阻塞备注：未对流式草稿丢弃回退及非失败类 `system_notice` 额外编写专项自动化单测，代码路径简洁且已由独立审查逐行确认正确；`WorkerPermissionCards.create()` 插入的 completed Agent 权限卡片会清除此前的等待提示，符合已转入等待人工授权的产品语义。

## 流程收口

- 重要目标和关键修复覆盖：已完整落齐用户确认规则，IM Server + Web（Desktop 共享）+ iOS 三端同步解除私聊等待态对 `reply_to` 的依赖，并补齐外部 CLI `turn_started` 人类触发轮次关联与终态清除。
- 开放问题：无
- 临时测试资源回收：已清理 `/tmp/nano-ios-build-bugfix-1074` 临时构建目录，工作区无未提交构建产物（不含 `src/IM/frontend/dist/`）。
- 交付范围与剩余事项：推送分支 `unit/bugfix-1074-dm-waiting-status-clear-on-reply-or-turn-end` 并创建目标为 `develop` 的 PR，等待用户评审与合入；worktree 按合入后清理规则保留至 PR 合入。
