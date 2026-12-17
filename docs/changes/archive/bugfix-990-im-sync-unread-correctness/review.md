# Gate 4 Review: bugfix-990-im-sync-unread-correctness

- **受审版本（`validated_at`）**: `3a9665e2a40d2f7fe7aec2244b8bba892ae6049b`
- **基线（`executed_base`）**: `f7aae9bb1763dd90e9225e03baca3d15f90be08e`
- **总评**: `Approved`（Group 1 `change-code-review` `Approved` + Group 2 `product-journey-review` `Approved`，`0 CRITICAL / 0 WARNING / 0 fail / 0 inconclusive`）

## 审查结果

| 审查编组 / 专项 | 独立审查者 | 判断 | Delta-Spec | 关键证据与覆盖范围 |
|---|---|---|---|---|
| Group 1 · 代码正确性与契约审查（`change-code-review`） | `subagent:615a0236-01c2-4d1b-8270-2abd89b06630` | `pass` | `aligned` | 逐项核实全部 9 项 P1/P2 缺陷与边界：`cursor_ahead_of_event_store`、`message.delta` UTF-16 `offset` 幂等合并与终态跳过、`discardMessageProjectionInTx`/`discardThreadUnread` 共享回滚与 `last_read_message_id` 修复、`local-unread-feedback` 代次 Map 与 `onRecovery`/侧栏标已读、`main_unread_count` 保留话题未读总条数推导、`conversation.updated` 广播 `'conversation-readers'` 与 Web 4 元组详情 + iOS `inspectedConversation` 同步、`notification-projector` 非外部 1v1 话题路由。实测 `check:client-contracts`、3 包 TS 编译、im-server 定向（5 文件 36 用例）、Web 定向（7 文件 116 用例）、iOS Simulator `ChatLocalFirstTests.testConversationUpdatedPatchesListInspectedConversationAndRepositoryInPlace`、`docs_check.py`、`check_platform_parity.py`、118 项契约单测全绿 |
| Group 2 · 跨组件真实产品旅程审查（`product-journey-review`） | `subagent:4827c1eb-e846-4f25-998f-b035e1f57008` | `pass` | `aligned` | 基于 worktree 隔离活栈 `http://127.0.0.1:50935`（PID `15396` / GW `15437`）与真实 Playwright Chromium + WS 抓包 + `MutationObserver` 独立验证：① 在线改群名仅收到 `conversation.updated`（0 条 `membership_changed`），顶栏/侧栏/placeholder 就地刷新且 `stillSameNode: true`、`everDisconnected: false`、`overlayTextsSeen: []`；② 侧栏右键双向切换 Pin/Mute 后立即同步已预热 `GroupSettings` 抽屉，右键未读私聊「标为已读」红点清零且整页刷新无幽灵未读；③ 非外部 1v1 话题回复 WS `notification_hint` 携带 `thread_root_message_id` 与 `/chat/<id>?thread=<root>`，点击通知直达话题栏；④ 真实 WS 探针发送超前游标 `999999999` 收到 `resync_required(cursor_ahead_of_event_store)`；复核录屏 `01-sync-unread-journey.mp4` 及 6 张关键帧截图，`.im.log` 与 `gateway.log` 无新增 5xx |
| 全量测试与构建验证 | 主执行者（已由 Group 1 独立复核核心套件） | `pass` | `aligned` | `pnpm exec vitest run --maxWorkers=4` im-server 14 文件 68 用例全绿；Web 201 文件全量 Vitest + 生产构建全绿；iOS 模拟器全量 `build.sh unit-test`（`** TEST SUCCEEDED **` + 程序注册登录监听器测试）全绿；隔离 E2E 栈在两位独立审查者收口后已通过 `./scripts/e2e-down.sh` 回收 |

## 流程收口

- **最终裁决**: `Approved`
- **开放问题**: 无
- **关键旅程录屏**: `~/.cache/nano-evidence/journeys/bugfix-990-im-sync-unread-correctness/01-sync-unread-journey.mp4`（`1440×900`，已由 Group 2 独立审查者核验）
- **隔离资源回收**: `./scripts/e2e-down.sh` 已在双组审查完成后执行并确认 `STOPPED`
