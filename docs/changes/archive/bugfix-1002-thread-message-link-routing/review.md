# bugfix-1002-thread-message-link-routing: Review

## 范围与版本

- 问题与修复记录：[fix.md](fix.md)
- executed_base：`origin/develop`（`c25fbf06e92ef60abdd3e839b83924b43169aaf3`）
- validated_at：`c750716aace8dba7cbb40e9a497b1132f985a010`（Round 1 `full` @ `b8d5bc75588a4a8500d72e315ccce91e64514775` → Round 2 `closure` @ `c750716aace8dba7cbb40e9a497b1132f985a010`）
- effective_base / effective_through：`origin/develop`（`c25fbf06e92ef60abdd3e839b83924b43169aaf3`） / `c750716aace8dba7cbb40e9a497b1132f985a010`
- 整体结论：`Approved`

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 后端 Agent 工具 `source.url` 为话题回复补全 `thread=` 与编码/契约一致性 | `evidence-driven-code-review`（独立只读 subagent `dc52203f-e034-4079-9d33-12b0529d807c`，R1 `full` @ `b8d5bc755` → R2 `closure` @ `c750716aa`） | `pass` | `apps/im-server/src/work.ts:594-627` 与 `message-previews.ts` / `message-references.ts` / `MessageReferences.swift` 参数顺序与 `encodeURIComponent` 完全一致；主线与 `thread_root` 保持 `?message_id=`，`packages/product-contracts/src/im-gateway-results.ts:80` 兼容；`im-server` 编译及 4 个后端测试文件 40/40 通过 |
| 前端 `contextEnabled` / `hasContextWindow` / `sourceLookup` 状态机（404 防白屏、503 重试、翻页 404 保留窗口、404 恢复已读水位、主历史失败不卡 loading） | `evidence-driven-code-review`（独立只读 subagent `dc52203f-e034-4079-9d33-12b0529d807c`，R1 `full` @ `b8d5bc755` → R2 `closure` @ `c750716aa`） | `pass` | R1 检出 2 项 `WARNING` 与 1 项 `SUGGESTION` 均于 `c750716aa` 修复并经同一独立审查者 R2 闭环确认（`Approved — 0 CRITICAL / 0 WARNING`）；`tsc -b && vite build`、`chat-source-navigation.test.tsx`（16/16）、`in-app-im-link*` / `thread-column`（41/41）及 `chat-workspace.integration.test.tsx` / `message-references.test.tsx`（129/129）全绿 |
| 多端一致性与 `Platform-Parity-Exempt` 核查（Web/Desktop 共享，iOS 独立核对源码） | `evidence-driven-code-review`（独立只读 subagent `dc52203f-e034-4079-9d33-12b0529d807c`） | `pass` | 核实 `InAppIMLink.swift:113-117, 166-174`、`NanoIMApp.swift:1123-1135`、`ChatStore.swift:1514-1535`、`ConversationView.swift:165, 297-308`：iOS 原生端同时支持 `?thread=&message_id=` 与 `?message_id=` 自动反查且 404 保留主时间线不白屏；Node 无变更 |
| Canonical spec 一致性校对（`docs/specs/im/web-chat-ux.md`、`docs/specs/gateway/global-agent.md`） | `evidence-driven-code-review`（独立只读 subagent `dc52203f-e034-4079-9d33-12b0529d807c`） | `no spec delta` | 既有规范已定义 `?thread=...&message_id=...` 规范话题消息链接与站内话题跳转行为，本次修复使实现回到规范定义，不改变产品契约 |

## Findings 与关闭

- **`WARNING #1`**（`src/IM/frontend/src/features/chat/chat-workspace-page.tsx:1193-1212, 2234`，R1 检出，已关闭）：`isAccessDenied(context.error)` 同时匹配 `403` 与 `404`，当上下文首屏已加载而后续上/下翻页游标返回 `404` 时，误显示「无法读取此聊天」并丢弃已加载窗口与「回到最新消息」按钮。
  - **Resolution**：在 `c750716aa` 显式拆分 `contextForbidden`（仅 `403`）、`contextMissing`（首屏 `404` 无数据或被丢弃）与 `contextPageMissing`（已加载首屏后翻页游标 `404`），`queryFn` 保留 `isAccessDenied` 触发会话详情复核，UI 在翻页 `404` 时保留已加载窗口与「回到最新消息」；补充 `chat-source-navigation.test.tsx:366-370` 回归断言。
  - **独立关闭依据**：独立审查者（`dc52203f-e034-4079-9d33-12b0529d807c`）在 `c750716aa` 复核 diff 与测试，确认 `closed`。
- **`WARNING #2`**（`src/IM/frontend/src/features/chat/chat-workspace-page.tsx:1075-1077, 1201`，R1 检出，已关闭）：`sourceLookup` 返回 `404` 落回主聊天时，`canTrackLiveReading` 未纳入 `sourceMissing`，导致主时间线已读水位与阅读位置无法更新。
  - **Resolution**：在 `c750716aa` 抽出 `sourceMissing` 并并入 `canTrackLiveReading`；补充 `chat-source-navigation.test.tsx:341-354` 验证 `sourceLookup` 404 与 `/context` 404 均恢复 `POST .../read`。
  - **独立关闭依据**：独立审查者（`dc52203f-e034-4079-9d33-12b0529d807c`）在 `c750716aa` 复核 diff 与测试，确认 `closed`。
- **`SUGGESTION #1`**（`src/IM/frontend/src/features/chat/chat-workspace-page.tsx:1212`，R1 检出，已关闭）：`/context` pending 提示未受 `isOnlineAuth` 约束。
  - **Resolution**：在 `c750716aa` 改为 `isOnlineAuth && contextEnabled && context.isPending`，独立审查者 R2 确认 `closed`。
- **当前存活 Findings**：无。

## 流程收口

- 重要目标和关键修复覆盖：Agent `read_messages` / `search_messages` 的 `source.url` 对话题回复统一补齐 `thread=` 参数；Web/Desktop 共享聊天页拆分 `contextEnabled` 与 `hasContextWindow`，彻底消除 `/context` 404/503 白屏、翻页 404 误报权限错误、404 锁死已读水位及主历史失败卡在定位提示等问题；iOS 经核实已原生对齐。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对（适用时）：`no spec delta`
- 测试资源回收结果：本轮仅在独立 worktree `/Users/czj/Repos/nano-multiagent/.worktrees/bugfix-1002-thread-message-link-routing` 内运行单测与构建，未启动持久服务或模拟器，无残留进程或临时端口；未做生产部署或真机安装。
- 交付范围与剩余事项：分支 `unit/bugfix-1002-thread-message-link-routing` 归档至 `docs/changes/archive/bugfix-1002-thread-message-link-routing/`，推送并提交面向 `develop` 的 PR，等待远端 CI 通过后交由人工审查合入；PR 未合入前保留开发 worktree。
