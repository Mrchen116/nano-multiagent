# Review — feat-907-thread-delegated-workers

## Verdict

- **Status**: **Approved** (`0 CRITICAL` / `0 WARNING` / `0 surviving findings`)
- **Branch**: `unit/feat-907-thread-delegated-workers`
- **executed_base**: `683df70d6d638ec2068d89093848a3d226f3890b`
- **validated_at**: `43ab5e70e5e6c0f7c735c9195d4ce4094cb5ab4c`
- **Date**: `2026-12-09`
- **开放问题**: 无

## 独立审查结果汇总

| 审查组 | 能力 | 独立审查者 | R1 结论 | R2 结论 | 最终判断 |
|---|---|---|---|---|---|
| Group 1 | `change-code-review` | `86124c39-405a-4f34-8c92-31c6549150a6` | Changes Requested (2 CRITICAL / 1 WARNING / 3 INFO) | **Approved** (0 findings) | **Approved** |
| Group 1 | `agent-context-review` | `37185cfd-1dec-433f-ae76-b5896b088ce8` | Changes Requested (2 CRITICAL / 4 WARNING / 1 INFO) | **Approved** (0 findings) | **Approved** |
| Group 2 | `product-journey-review` | `fe067052-fdba-4cac-969a-6bbc02fd85c6` | **Approved** (0 findings, R1 live E2E) | Retained + R2 live E2E verified (`0` tool errors) | **Approved** |

## 契约层增量校对

- `docs/specs/gateway/global-agent.md`: **aligned**（新增 1 条 Requirement，更新 3 条 Requirement，已归并）
- `docs/specs/gateway/personal-agent.md`: **aligned**（更新 1 条 Requirement，已归并）
- `docs/specs/gateway/spec.md`: **aligned**（Global Agent 索引条目更新 `26 -> 27`，已归并）

## 历史问题闭环（R1 → R2）

### Code Review（`86124c39`）
1. **R1 CRITICAL #1**（PA 回放丢失 `personal_delivery`/`personal_is_owner` 且 `admitTrusted` 调用顺序错误）→ **closed**（`43ab5e70e`：`global-agent.ts` 新增统一 `replayDelegatedMessage` 并接入全部 7 处回放点，补齐 `thread-delegations-routing.test.ts` 回归测试）。
2. **R1 CRITICAL #2**（`LocalWorkers.start` 硬编码 `interactive: true`）→ **closed**（`43ab5e70e`：抽取共享 `classifyDispatchTurn` 复用于 `NanoApproval.createWorkerDispatchContext` 与 `LocalWorkers.start`，补齐 `thread-reply-approval.test.ts` 回归测试）。
3. **R1 WARNING #3**（`recoverPersonalObservations` 缺少 `/stop`、根命令与 `task_graph` 护栏）→ **closed**（`43ab5e70e`：对齐 `receiveAdmitted` 分发逻辑）。
4. **R1 INFO #4–#6**（附件校验分页、重试回执 `finalizeSendResult`、`thread_handback` 唤醒附带 `replayed_count`）→ **closed**（`43ab5e70e`）。

### Agent Context Review（`37185cfd`）
1. **R1 CRITICAL #1**（`evidenceDelegatedThread` 误解析 IM `conversation.query(action="read")` 导致人类消息标成 `system`）→ **closed**（`43ab5e70e` + R2 真实 `nano-codex-1f0ab015` 轨迹确认 `sender_type: "user"`、`is_owner: true`、时间序与明文正文）。
2. **R1 CRITICAL #2**（`CodexApproval.review` 将父 Agent 派工摘要写入 `<original_instructions>`）→ **closed**（`43ab5e70e` + R2 真实 `nano-codex-1f0ab015` 轨迹确认 `<original_instructions>` 仅含宿主认证 `delegated_thread_human:*`，派工摘要仅留在 `<conversation_transcript>` 的 `parent_assignment_context`）。
3. **R1 WARNING #3**（缺少回合收尾指引导致 DSH Worker 调用 `wait_agent(300000)` 挂起）→ **closed**（`43ab5e70e` + R2 真实 `worker-80147d41` 轨迹确认零 `wait_agent`）。
4. **R1 WARNING #4**（`thread_handback` 上报 `turns=0` 且漏报 tokens）→ **closed**（`43ab5e70e` + R2 真实 PA 唤醒确认 `[Worker usage: model=codexOAuth:gpt-6.2-sol, turns=1, tokens=89305]`）。
5. **R1 WARNING #5**（`thread_handback` 中途切换提示词/工具导致 100% KV cache 失效）→ **closed**（`43ab5e70e`：`global-mode.ts` 调用 `exec.concludeTurn()`，R2 真实 `worker-80147d41` 轨迹确认仅 1 条 `system/message`、零额外 step）。
6. **R1 WARNING #6 & INFO #7**（DSH/CLI 权限表述差异、`parent_report` 引导、`intelligent_ui` 特性门控、PA Thread Worker 去除 observer 术语、文档补齐 2 分钟兜底与 `undelegate`）→ **closed**（`43ab5e70e`）。

## 验证证据

- **构建、类型与契约检查（`43ab5e70e`）**：
  - `pnpm build && pnpm typecheck && pnpm inventory:contracts` — **Passed**
  - `pytest tests/contract/test_runtime_dependency_contract.py tests/contract/test_evaluation_worker_wire.py` — **21 passed**
  - `python3 scripts/docs_check.py` — **Passed**
  - `python3 scripts/check_platform_parity.py --base-ref origin/develop` — **Passed**
- **单测与集成测试（`43ab5e70e`）**：
  - `packages/product-contracts/tests/{thread-delegation-contracts,runtime-rpc}.test.ts`、`packages/personal-assistant/tests/{thread-delegations-store,thread-delegations-routing}.test.ts`、`packages/dsh-integration/tests/{thread-delegated-workers,thread-reply-approval,personal-security,global-child-tools}.test.ts` — **8 files / 46 tests passed**
- **隔离真实栈 E2E（`./scripts/e2e-up.sh --profile daily`）**：
  - R1（`3cfd9fa84`）+ 独立 Product Journey Review：PA 主人私聊直交 + 主时间线 `/stop` 隔离 + 追问 + `thread_handback`；Global 群聊直交 + 真实 Codex 审核 + 话题内 `/stop`；显式停词硬打断与按序回放；Worker 直发 OpenUI 交互卡片与真实点击 `interaction_reply` 直投 Worker + `thread_handback`；`e2e-inspect-trace.py --fail-on-tool-error` 报 `Sessions: 12 | Tool calls: 55 | Tool errors: 0 | Parse warnings: 0`。
  - R2（`43ab5e70e`）：PA 私聊直交 + `thread_handback`（`turns=1, tokens=89305`，零 `wait_agent`，零 KV cache 失效）与 Global 群聊直交 + 真实 Codex `thread-reply` 审核（`<original_instructions>` 仅含宿主认证人类消息）+ 话题内 `/stop`；`e2e-inspect-trace.py --fail-on-tool-error` 报 `Sessions: 8 | Tool calls: 23 | Tool errors: 0 | Parse warnings: 0`。
  - 隔离栈已通过 `scripts/e2e-down.sh` 停止并清理，核实零残留进程。

## Findings

无（`[]`）。
