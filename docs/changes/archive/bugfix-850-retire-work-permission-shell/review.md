# bugfix-847: Review

## 范围与版本

- 本次清理随 [bugfix-843](../bugfix-843-desktop-message-toast/fix.md) 同 PR（`codex/bugfix-843-desktop-message-toast`）交付，问题说明见 [fix.md](fix.md)。
- 长期契约增量见 [desktop-client.md](specs/im/desktop-client.md)、[web-chat-ux.md](specs/im/web-chat-ux.md)、[ios-client.md](specs/im/ios-client.md)、[agent-work.md](specs/im/agent-work.md)。

## 审查要点

| 关注面 | 判断 | 依据 |
|---|---|---|
| 五端通知契约同步 | pass | `USER_NOTIFICATION_KINDS` 移除 `work_permission` 后由 `scripts/generate-client-contracts.ts` 同步更新 Rust / Swift 生成物，且 `WireEnum` 对旧服务端遗留值安全降级为 unknown 忽略。 |
| 历史数据与滚动升级兼容 | pass | 保留历史 `permission` item 的持久化读取与 Web/iOS 只读展示，保留后端 `POST /im/v1/agents/:agent_id/work/permissions/:request_id` 与 `agent.work.permission` 的 `409` 兼容拒绝契约（`refactor-783`）。 |
| 无多余后台轮询与死代码 | pass | 删除 IM Server `notification-projector.ts` 的 `agent.work.updated` 批查 SQL，删除 Desktop `notifications.rs` 的 `enrich_work_updated_payload` / `ensure_agent_owned_by_session` 与对应缓存，删除 Web / iOS 的 `work_permission` 通知与活跃提交代码。 |
| 长期 Spec 一致性 | pass | 四份 IM spec 均已移除虚构的 Work 待审批提醒承诺，明确所有真实运行时人工审批均在聊天内交互处理。 |

## 遗留事项

- 无。本地验证覆盖 `@nano/product-contracts`、IM Server、Desktop Rust、Web Frontend 与 iOS Swift 测试套件；远端 CI 随 PR 核验。
