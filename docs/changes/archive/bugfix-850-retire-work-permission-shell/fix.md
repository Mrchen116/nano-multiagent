# bugfix-847: 清理遗留的 Work 审批通知与活跃交互消费壳子

## Relations

- Related: [bugfix-843 移除桌面客户端应用内消息与审批浮层](../bugfix-843-desktop-message-toast/fix.md)、[refactor-783 共享 RPC 契约](../refactor-783-shared-rpc-contracts/design.md)、[refactor-800 五端契约与通知收敛](../refactor-800-multi-platform-parity/motivation.md)。

## 原始报告

在 [bugfix-843](../bugfix-843-desktop-message-toast/fix.md) 评审桌面端审批提醒设计时，核实真实运行时链路发现 `work_permission` 并无实际生产者；用户要求在同一 PR 内新开快修 unit，将历史遗留的半截消费端壳子一并清理干净。

## 现象 / 根因

1. **真实运行时没有 Work 侧活跃审批生产者**：
   - `packages/dsh-integration/src/policy/approval.ts` 的 `route()` 对 `config.mode === 'global'`（含 PA）一律返回 `'return_to_agent'`（定时任务/心跳返回 `'unattended'`），永不挂起等待人工审批；
   - `packages/personal-assistant/src/global-agent.ts` 与 `work-projection.ts` 不订阅 `approval.request`，也不产出 `permission_request` Work 事件；
   - 外部编程 Worker（Codex / Claude Code / Antigravity）的审批通过 `worker-approvals.ts` + `WorkerPermissionCards` 直接发送到主人私聊（`chat_permission`），单会话助手审批直接落在对应聊天（`chat_permission`）；
   - `apps/node/src/main.ts` 的 `agent.work.permission` 早已硬编码返回 `{ ok: false, error: 'request_ended' }`（见 [refactor-783](../refactor-783-shared-rpc-contracts/design.md)）。
2. **遗留消费端壳子却仍跨五端运行**：
   - `packages/product-contracts`、`apps/desktop/src/generated_contracts.rs`、`src/IM/ios/NanoIM/Client/GeneratedContracts.swift` 仍声明 `work_permission`；
   - `apps/im-server/src/notification-projector.ts` 在每次 `agent.work.updated` 广播时仍查库尝试投影 `work_permission`；
   - `apps/desktop/src/notifications.rs` 仍保留 `WorkPermission` 分类分支以及 `enrich_work_updated_payload` / `ensure_agent_owned_by_session` 等额外 HTTP 轮询与缓存；
   - Web 前端 `use-global-message-toast.ts` 与 iOS `ChatStore.swift` / `ChatText.swift` / `NanoIMApp.swift` 仍保留 `work_permission` 浮窗/横幅路由分支，且 Web `agent-work-panel.tsx` 与 iOS `AgentWorkView.swift` 仍对历史 `permission` 记录渲染可点击的提交按钮（点击只会命中 `409 request_ended`）。

## 修复范围与兼容边界

- **五端通知契约与生成物**：从 `packages/product-contracts/src/client-parity.ts` 的 `USER_NOTIFICATION_KINDS` 移除 `'work_permission'`，通过 `scripts/generate-client-contracts.ts` 重新生成 Desktop Rust 与 iOS Swift 枚举（`WireEnum::Unknown` 仍可安全忽略旧服务端可能发出的遗留字符串）。
- **IM 服务端**：从 `apps/im-server/src/notification-projector.ts` 移除 `agent.work.updated` 通知候选、Work 批查 SQL 与 `work_permission` 投影；保留 `POST /im/v1/agents/:agent_id/work/permissions/:request_id` 与 `agent.work.permission` 兼容拒绝端点（对外部 Worker 返回 `409 worker_owner_chat_required`，对历史记录返回 `409 request_ended`）以及历史记录只读查询，确保滚动升级与旧客户端兼容。
- **Desktop Rust**：从 `apps/desktop/src/notifications.rs` 移除 `WorkPermission`、`agent.work.updated` 通知分类、`enrich_work_updated_payload`、`ensure_agent_owned_by_session`、`notified_work_status` 与 `owned_agents` / `foreign_agents` 缓存。
- **Web 前端**：从 `use-global-message-toast.ts` 移除 `agent.work.updated` 的 `work_permission` 通知分支；`agent-work-panel.tsx` 对历史 `permission` 条目保持只读禁用态。
- **iOS Swift**：从 `ChatStore.swift`、`ChatText.swift`、`NanoIMApp.swift` 移除 `.workPermission` 横幅及 `.agentWork` 横幅目标分支；`AgentWorkView.swift` 的 `AgentWorkPermissionView` 收口为历史权限记录只读展示，移除死掉的 `/work/permissions/` 提交交互。
- **契约增量**：同步更新 [desktop-client.md](specs/im/desktop-client.md)、[web-chat-ux.md](specs/im/web-chat-ux.md)、[ios-client.md](specs/im/ios-client.md) 与 [agent-work.md](specs/im/agent-work.md)。

## 验证

- `tsx scripts/generate-client-contracts.ts --check` 通过，Rust/Swift 生成物与 `@nano/product-contracts` 一致。
- IM 服务端：`notification-parity.test.ts` 与相关 Work/生命周期测试通过，确认 `agent.work.updated` 不再投影 `notification_hint`（0 次额外 SQL 查询），且旧 `409` 兼容路径不变。
- Desktop Rust：`cargo test --lib`（`apps/desktop`）30/30 通过（零编译告警），覆盖遗留 `work_permission` wire hint 安全忽略与 `agent.work.updated` 不发原生通知。
- Web 前端：`vitest` 定向套件（15 文件、139 用例，含 toast、notifications、agent-work-panel、desktop）、`pnpm build && pnpm typecheck` 与 `vite build` 通过。
- iOS Swift：`xcodebuild` 编译 `NanoIM` 与 `NanoIMTests` 通过，`ConventionsParityTests`（5/5）及全部 Swift Testing 套件（48/48，含 `AgentWorkParityTests`、`AgentContractsTests`）通过（本机跳过 `build:ios-ui`，完整 iOS 套件由远端 CI 验收）。
- `./scripts/docs-check`、`check_change_unit_archived.py`、`check_platform_parity.py`（21 文件）与 `git diff --check` 通过。
