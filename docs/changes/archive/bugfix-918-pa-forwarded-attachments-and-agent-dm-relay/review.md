# bugfix-918: Review

- **总评**：`Approved`

## 范围与版本

- 本次问题与修复文档：[fix.md](fix.md)（Bugfix lite；`no spec delta`，无独立 `design.md`）
- 实际 `executed_base` / `validated_at`：`8e67a1901bfe2f49f8ab02f1e70753680c69b96a`（`origin/develop`） / `6dad9b0a37d6996cdb2427d7c1db570d25168816`
- 最终 `effective_base` / `effective_through` 与保留依据：`8e67a1901bfe2f49f8ab02f1e70753680c69b96a`..本分支最新提交（仅在 `6dad9b0a37d6996cdb2427d7c1db570d25168816` 后追加本 `review.md` 与目录归档移动，未修改任何产品代码或测试代码；既有构建、契约门禁、后端与 PA 测试及独立代码审查结论全部有效）。

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| PA 正文转发原生附件落入结构化 `attachments_json`、纯主人私有域转发、交互卡片内嵌图不污染附件、6–9 图上限兼容及消费者读取兼容 | `change-code-review` · 独立审查子代理（`8bd9bd7c`）· 完整 diff 审查 | pass | 核对 `apps/im-server/src/personal-actions.ts:403-429`、`work.ts`、`inbox.ts`、`tool-references.ts`、`product-contracts` 及 Web/iOS 读取路径；`pa-forwarded-attachments-and-agent-dm-relay.test.ts` 与 `personal-images.test.ts` / `personal-disclosure.test.ts` 均通过。 |
| 双 Agent / Agent-to-PA 私聊按 `conversation_id` 回复触发 `relayMessage`、直聊话题元数据保留、权控/排除/防自环及无双路重复投递 | `change-code-review` · 独立审查子代理（`8bd9bd7c`）· 完整 diff 审查 + patch/closure 复审 | pass | 首轮审查检出 `publishAgent()` 直聊 `relayMessage()` 遗漏 `threadRelayMetadata`（`F1`）；提交 `6dad9b0a3` 补齐透传并补充直聊 `in_thread_of` 回归断言后，独立复审确认 `F1` 关闭、无存活 findings、总评 `Approved`。 |
| 最终规范增量校对 | `change-code-review` · 独立审查子代理（`8bd9bd7c`）· corrected-delta 核对 | no spec delta | 对照 `docs/specs/gateway/personal-agent.md` 与 `docs/specs/gateway/routing-delivery.md` 确认未新增或改变跨端协议字段或产品契约边界。 |

## Findings 与关闭

1. **`F1`（medium · 独立代码审查 · `CONFIRMED` → `closed`）**：`apps/im-server/src/messaging.ts:781` 在 `publishAgent()` 对 `direct` 会话转发对端 Agent 时未传入第 4 参数 `threadRelayMetadata(db, m.id, peerAgentId)`，导致双 Agent 私聊中的话题回复（`in_thread_of`）丢失 `thread_root_message_id` 与线程上下文元数据。
   - **修复与关闭依据**：提交 `6dad9b0a3` 将调用更新为 `this.ctx.gateway.relayMessage(m, target, \`agent-dm:${m.id}:${peerAgentId}\`, threadRelayMetadata(db, m.id, peerAgentId))`，并在 `apps/im-server/tests/pa-forwarded-attachments-and-agent-dm-relay.test.ts` 补充 `in_thread_of` 直聊话题回复的 `relay_tasks.payload_json.metadata` 断言；独立审查代理复审 `1efcfaf72..6dad9b0a3` 并独立重跑回归测试（2/2 passed），确认 `F1` 关闭，无存活问题。

## 自动化验证证据

| 检查项 | 命令 | 结果 |
|---|---|---|
| 针对性回归（修后 + F1 补丁后） | `pnpm exec vitest run apps/im-server/tests/pa-forwarded-attachments-and-agent-dm-relay.test.ts apps/im-server/tests/personal-disclosure.test.ts apps/im-server/tests/personal-images.test.ts apps/im-server/tests/personal-agent.test.ts apps/im-server/tests/agent-privacy-groups-and-pa.test.ts apps/im-server/tests/pa-disclosure-and-unreadable-attachments.test.ts` | 6 files / 57 tests 通过 |
| 整仓构建、类型检查与契约门禁 | `pnpm build && pnpm typecheck && pnpm check:client-contracts && pnpm inventory:contracts && pnpm check:ios-runtime` | 全部通过 |
| IM 后端全量测试与 PA 关联测试 | `pnpm exec vitest run apps/im-server/tests`；`pnpm exec vitest run packages/personal-assistant/tests/{inbox,tool-references,global-agent}.test.ts` | IM 130 后端套件 665/665 通过（3 个前端合同套件因本 worktree 未安装前端 `node_modules` 未运行）；PA 3 套件 99/99 通过 |
| 文档、归档与多端一致性门禁 | `./scripts/docs-check`、`python3 scripts/check_change_unit_archived.py`、`python3 scripts/check_platform_parity.py`、`git diff --check` | 全部通过 |

## 流程收口

- 重要目标和关键设计覆盖：已覆盖 PA 正文转发原生附件（含 6 图、ZIP 与纯主人私有域）落入结构化 `attachments_json`、交互卡片内嵌图不污染附件，以及双 Agent / Agent-to-PA 私聊按 `conversation_id` 回复触发 `relayMessage`（含直聊话题元数据、PA 排除会话边界与防自环）。
- 开放问题：无
- 最终 delta 校对：`no spec delta`（见 [fix.md](fix.md)）。
- 测试资源回收结果：本轮未启动任何隔离长驻服务或临时端口，测试临时目录均在 `finally` 中自动清理，无残留进程或运行时目录。
- 交付范围与剩余事项：归档后推送分支 `unit/bugfix-918-pa-forwarded-attachments-and-agent-dm-relay` 并创建面向 `develop` 的 PR；开发 worktree `.worktrees/bugfix-918-pa-forwarded-attachments-and-agent-dm-relay` 按仓库规范保留至 PR 合入后清理，未执行自动合并或生产部署。
