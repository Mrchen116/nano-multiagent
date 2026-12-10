# Feature Spec: 消息链路模型化不变量测试、确定性 E2E 必保活与 Mock 模板清理

> Unit: `feat-920-messaging-model-based-invariant-testing`  
> 状态: Draft  
> 前置 Unit: `refactor-919-messaging-delivery-pipeline-unification`（已归档）

## 1. 背景与目标

`refactor-919` 收口了 IM 消息投递统一入口、修复了 16 类基础消息/路由/附件/观察/权限缺陷，并建立了 2 条静态不变量防线（`scripts/contract-inventory/im-invariants.ts`）。然而仅靠静态检查与按点编写的单元测试，无法阻止未来在多路径组合状态空间（如私聊/群聊/话题、流式回复/显式发布/PA 审核、协作范围切换、联系人屏蔽、跨会话附件转发、多节点回执与队列排空）下引入新的组合回归；同时 `docs/development/e2e-critical-paths.md` 的 backlog 中仍缺少「附件透传」与「双 Agent 私聊双向协作」的真进程 E2E 必保活守护，且 `apps/im-server/tests/` 中存在 26 处 `ctx.gateway.groupReply = vi.fn()` / `() => {}` 样板 mock，导致这些测试长期绕过真实中继分发链路。

本 unit 借鉴“参考模型 + 属性测试 + 确定性端到端必保活 + 消除假 mock”的工程方法论，建立持续运行的动态防回归体系：

1. **Reference Oracle + `fast-check` 状态机模型测试**：以可执行参考模型驱动真实 `im-server`（`Messaging` / `Gateway` / `ChatStreaming` / `PersonalAgents` / `RelayDelivery` + 真实 SQLite）与真实 `InboxStore`，在随机命令序列上持续验证 5 条核心不变量，并完成基线证伪实验证明其能捕获真实缺陷并收缩出最小反例。
2. **真进程确定性 E2E 必保活**：在 `tests/e2e/critical_paths/` 新增确定性关键路径测试（真 IM + 真 Node/DSH + 本地 recording provider，不访问真实 LLM），覆盖用户上传附件 → Agent 真实下载并读取附件字节 → 跨会话转发给对端 Single-Thread Agent → 对端下载/读取附件并流式回传唯一内容 token → Global Agent 经 Inbox 收到对端回复并回传引用附件到原会话，登记到 `docs/development/e2e-critical-paths.md`，清空 backlog 中的「附件透传」缺口并守护「双 Agent 私聊双向投递与跨会话附件回传」。
3. **清理 `groupReply` 样板 mock**：为 `personalFixture()` / `fixture()` 接入真实 `Messaging` 中继分发（与 `Gateway.relayMessage` / `Gateway.groupReply` 语义一致），移除 `apps/im-server/tests/` 中吞掉真实中继逻辑的 `ctx.gateway.groupReply = vi.fn()` / `() => {}` 样板。

## 2. 范围与非目标

### In Scope
- 引入 `fast-check` 作为根 `devDependencies`（同步更新 `pnpm-lock.yaml`）。
- 在 `apps/im-server/tests/` 新增参考模型模块（`messaging-model-oracle.ts`）与状态机属性测试套件（`messaging-model-invariants.test.ts`），单测文件严格遵守 `< 400` 行与行为命名契约。
- 执行并记录基线证伪实验（`evidence/falsification.md`）：构造针对 3 类真实历史/审计缺陷的受控回归变异（流式直聊漏中继、`running` 污染 PA 观察、以及 `messaging.ts:relayEligible` 绕过 `canDeliverRelayToNode` 导致与 `Gateway.send` 口径分叉的队头阻塞），验证模型测试能够稳定失败并输出最小反例，随后恢复干净代码。
- 新增本地 recording fixture（`scripts/fixtures/anthropic_sse_agent_dm_attachments_recording.py` 并同步更新 `scripts/fixtures/README.md`）、在 `tests/e2e/critical_paths/_im_client.py` 补充上传与带附件发消息辅助、新增确定性 E2E 关键路径测试（`tests/e2e/critical_paths/test_agent_dm_and_attachment_roundtrip_critical_path.py`），在 `docs/development/e2e-critical-paths.md` 登记为必保活路径 `#21`、`#22` 并从 backlog 移除「附件透传」。
- 改造 `apps/im-server/tests/personal-fixture.ts` 与 `control-fixture.ts`（按需）并清理 12 个测试文件中共 26 处 `ctx.gateway.groupReply = vi.fn()` / `() => {}` 样板，验证所有既有测试在真实中继分发下通过。

### Out of Scope
- 不引入 TLA+ / Alloy / Lean 等外部形式化验证工具链。
- 不修改任何生产代码行为或对外 HTTP / WS / RPC 契约（本 unit 为纯测试基础设施、E2E 必保活与测试夹具治理；若模型测试或 mock 清理暴露出真实生产缺陷，须显式记录并回溯分析）。
- 不依赖真实 LLM proxy 或外部网络（所有新测试 100% 本地确定性运行）。

## 3. 验收标准

1. **模型测试可重复且快速运行**：`pnpm exec vitest run apps/im-server/tests/messaging-model-invariants.test.ts` 默认配置下稳定通过且单测耗时远低于 `vitest.config.ts` 的 `15s` 超时（目标 `< 8s`），支持通过固定 seed 复现任意失败序列，覆盖 5 条核心不变量（I1–I5）。
2. **基线证伪成立**：`evidence/falsification.md` 记录 3 类真实缺陷（流式直聊漏中继、`running` 污染 PA 观察、`relayEligible` 绕过 `canDeliverRelayToNode` 导致的 `RelayDelivery.drain` 队头阻塞）的变异证伪结果及 `fast-check` 收缩反例，且最终代码树中不包含任何临时变异代码。
3. **E2E 必保活真栈通过并登记**：`scripts/e2e-critical.sh -k test_agent_dm_and_attachment_roundtrip` 在隔离端口/数据目录下通过并完全回收临时进程与资源（真实覆盖上传 → `download_attachment` + `read` 读取字节 → 跨会话转发 → 对端流式回复 → 原会话带附件回传）；`docs/development/e2e-critical-paths.md` 表格、计数与 pytest 节点引用通过 `python3 scripts/docs_check.py`。
4. **Mock 样板彻底清理**：`apps/im-server/tests/` 中不再存在绕过真实中继分发的 `ctx.gateway.groupReply = vi.fn()` / `ctx.gateway.groupReply = () => {}` 样板，全量 `apps/im-server/tests/` 与 `packages/personal-assistant/tests/` 保持绿灯。
5. **契约与体积门禁全绿**：`pnpm build`、`pnpm typecheck`、`pnpm inventory:contracts`、`pytest tests/contract/`（含 `test_test_naming_and_size_contract.py`）、`ruff check` 全部通过。
