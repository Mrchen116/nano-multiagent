# Design Review: feat-920-messaging-model-based-invariant-testing

## Round 1

### Metadata

- **reviewer**: Independent Gate 2 Design Reviewer (`change-design-reviewer`)
- **target**: `docs/changes/feat-920-messaging-model-based-invariant-testing/` (`spec.md`, `design.md`, `milestones/M1/.gitkeep`) in worktree `/Users/czj/Repos/nano-multiagent/.worktrees/refactor-919-messaging-delivery-pipeline-unification`
- **review_mode**: `full`
- **mode_reason**: Round 1 首轮全量审查，核对现状断言、不变量与证伪设计、确定性 E2E 协议闭环、测试夹具改造、delta-spec、五端对齐及 CI/契约门禁。
- **started_at**: `2026-12-10T14:18:56+09:00`
- **completed_at**: `2026-12-10T14:24:00+09:00`
- **duration**: `5m 4s`

### Verdict

**Issues Found** (`2 CRITICAL / 3 WARNING`)

整体技术方向（Reference Oracle + `fast-check` 状态机模型测试、基线变异证伪、基于 `stub_llm_stack` 的确定性 E2E 必保活、清理遗留 `groupReply` 空 mock）契合本仓架构且职责边界清晰，但存在 2 处会直接阻断 CI 或导致 E2E 脚本无法在真实运行时跑通的 CRITICAL 设计缺陷，以及 3 处会导致覆盖缺口、证伪失效或测试夹具行为漂移的 WARNING 问题，需修订后复审。

### Coverage 与证据

- **现状断言核对**：
  - `apps/im-server/tests/` 实际存在 26 处 `ctx.gateway.groupReply = vi.fn()` / `() => {}`（分布在设计所列 12 个测试文件中），核对与 `design.md:81-93` 数量一致；但需注意 `refactor-919` 已将 `publishAgent`（`apps/im-server/src/messaging.ts:804`）和 `personal-actions.ts:443` 迁移至直调 `messaging.dispatchAgentMessageRelays`，因此这些旧赋值在两条路径上已成死样板（仅 `ChatStreaming` 仍经 `ports.groupReply -> gateway.groupReply` 转发）。
  - `apps/im-server/tests/e2e/` 已有 4 处测试（`chat-production-chain.test.ts`、`memory-conversation-production-chain.test.ts`、`timezone.test.ts`、`work-production-chain.test.ts`）通过相对路径导入 `packages/personal-assistant/src/inbox.js`；`tests/contract/test_runtime_dependency_contract.py:184` 与 `apps/im-server/tsconfig.contracts.json` 均仅约束 `src/`，故在 `apps/im-server/tests/` 引入真实 `InboxStore` 与根 `devDependencies` 的 `fast-check` 不触碰架构依赖红线。
  - `apps/im-server/src/media.ts:198-346` 确认公开 `POST /im/v1/uploads` 路由存在，但采用原始二进制流 body（非 `multipart/form-data`）并要求 `conversation_id` 与 `file_name` query 参数。
  - `apps/im-server/src/messaging.ts:1101-1114`、`collaboration.ts:192-237`、`gateway.ts:156-163, 864-891, 1017-1030`、`relay-delivery.ts:21-72`、`chat-streaming.ts:89-104`、`schema.sql:592-617` 与 `personal-agent.ts:28-30, 118-121, 193-212` 均已逐项核对，发现 Mutation #3 落点、I1/I2 前置条件及 `relayMessage` 代理签名与现状不一致（见 `R1-W2`、`R1-W3`）。
- **设计决定与 E2E 接口闭环**：
  - 核对 `packages/dsh-integration/src/message-arguments.ts:9, 86-88`、`packages/dsh-integration/src/global-mode.ts:317-327`、`packages/personal-assistant/src/global-agent.ts:1717-1897, 1947-1965`、`packages/personal-assistant/src/inbox.ts:880-946`、`packages/personal-assistant/src/single-thread.ts:569-597`、`packages/personal-assistant/src/tool-references.ts:489-529`、`config/e2e/gateway.yaml:18-75` 及 `tests/e2e/critical_paths/_im_client.py:324-355`；发现 E2E `#21/#22` 存在 `send_message` 附件 schema 冲突、`<dm_copied_url>` 无法从 `inbox(read)` 获得、预注册 `e2e-peer` 命名冲突（`R1-C2`）及未实际调用 `download_attachment` 读文件内容（`R1-W1`）。
- **用户约束与 CI 门禁核对**：
  - 核对 `docs/development/change-workflow.md:46-59`、`scripts/docs_check.py:100-107, 793-890, 950-1059`、`scripts/check_platform_parity.py`、`scripts/check_change_unit_archived.py:361-393`、`tests/contract/test_test_naming_and_size_contract.py`、`scripts/contract-inventory/im-invariants.ts` 与 `.github/workflows/ci.yml`。
  - 直接运行 `docs_check.parse_platform_parity_matrix` 验证 `design.md` 的 `## 五端对齐矩阵`，确认报 6 条门禁失败（`R1-C1`）。
  - `tests/contract/test_test_naming_and_size_contract.py` 确认新建 `*.test.ts` 与 `tests/**/*.py` 均受 `<= 400` 行软上限约束（`messaging-model-oracle.ts` 非 `.test.ts` 不受此限，`test_agent_dm_and_attachment_roundtrip_critical_path.py` 与 `messaging-model-invariants.test.ts` 均受限），文件拆分策略符合契约。
- **Delta-Spec 与审查安排**：
  - `no spec delta` 声明成立：本 unit 不改变生产代码、HTTP/WS/RPC 契约或随包内置 Skills。
  - `## 本次审查安排` 跳过 `frontend-experience-review`、`agent-context-review`、`performance-review` 且无未兑现原型需求，与实际影响面匹配。
  - 无一次性部署迁移需求，不适用 `deployment-prompt.md`。
- **架构与复用判断**：
  - 状态机模型直接驱动真实 SQLite + `im-server` 服务类 + `InboxStore`，复用现有 `tests/e2e/critical_paths/_recording.py` 与 `personal-fixture.ts` / `control-fixture.ts`，未新增平行运行壳或测试替身框架，架构边界合理。
- **Milestone 核对**：
  - 单一 `M1` 范围完整覆盖四项交付，但需先解决下方 CRITICAL/WARNING 问题以保证 M1 可一次闭合。

### 历史问题闭环

无（Round 1 首轮审查）。

### Issues

#### `R1-C1` [CRITICAL] `## 五端对齐矩阵` 平台行名违反 `docs_check.py` / `check_platform_parity.py` 精确匹配契约，将直接触发 CI 失败

- **位置**：`design.md:104-112`
- **证据**：
  - `design.md:108-112` 填写的平台行为 `Web`、`Desktop`、`iOS`、`Android`、`Node`。
  - `docs/development/change-workflow.md:48-56` 与 `scripts/docs_check.py:100-106, 950-1027` 强制要求精确匹配以下 5 行：`Web`、`Desktop (macOS)`、`Desktop (Windows)`、`iOS`、`Node (macOS / Windows / Linux)`。
  - 在当前 worktree 直接调用 `docs_check.parse_platform_parity_matrix` 检查 `design.md`，直接产生 6 条阻断错误：
    - `PLATFORM_MATRIX_PLATFORM` ×3（不支持 `'Desktop'`、`'Android'`、`'Node'`）
    - `PLATFORM_MATRIX_INCOMPLETE` ×3（缺失 `'Desktop (macOS)'`、`'Desktop (Windows)'`、`'Node (macOS / Windows / Linux)'`）
- **未修后果**：一旦 `feat-920` 进入 git tracking 或归档提交，CI 的 `./scripts/docs-check` 与 `python3 scripts/check_platform_parity.py` 均必然失败。
- **修订方向**：将 `## 五端对齐矩阵` 改为规范 5 行（`Web`、`Desktop (macOS)`、`Desktop (Windows)`、`iOS`、`Node (macOS / Windows / Linux)`），处置方式保持 `platform-exempt` 并写清各自理由与验证投影。

#### `R1-C2` [CRITICAL] E2E `#21/#22` 录制桩协议与真实 DSH/PA/IM 契约存在三处不闭合（`send_message` 附件 schema 冲突、`<dm_copied_url>` 无法获取、预注册 `e2e-peer` 冲突）

- **位置**：`design.md:44-70`（尤其 lines 48-50, 52, 56, 61-65）
- **证据**：
  1. **`send_message` 的 `attachments` 不允许 `file_name`/`content_type`**：`design.md:62` 要求 `FIXTURE_COORD_AGENT` 调用 `send_message(target="agent:<peer>", text="FORWARD_TO_PEER", attachments=[{url, file_name, content_type}])` 与 `attachments=[{url: <dm_copied_url>, ...}]`。但真实工具 schema（`packages/dsh-integration/src/message-arguments.ts:9, 87-88`）定义为 `items: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'], additionalProperties: false }`。携带 `file_name` 或 `content_type` 会在 `normalizeMessageArguments` 处直接因 JSON Schema 校验失败被拒绝。
  2. **`<dm_copied_url>` 数据流断链**：`design.md:56, 62` 计划在 `e2e-peer` 流式回复纯文本 `PEER_ACK_REPORT` 后，由 `e2e-coord` 调用 `inbox(action="read", target=<dm>)` 并随即将 `<dm_copied_url>` 传回 `user_chat`。但真实代码中：
     - `GlobalAgent.confirmPublication`（`packages/personal-assistant/src/global-agent.ts:1950`）仅返回 `{ status: 'sent', target, message_id, conversation_id }`，不包含服务端复制生成的新附件 URL；
     - `e2e-peer` 回复的 `PEER_ACK_REPORT` 不携带附件，`inbox(action="read", target=<dm>)` 仅返回对端入站未读消息，不会包含 `e2e-coord` 自己先前发出的消息附件。
     因此 `FIXTURE_COORD_AGENT` 根本拿不到 `<dm_copied_url>`。要走真实产品工具拿到复制后的 DM 附件 URL，必须在转发后调用 `read_messages(message_id=<forward_message_id>)`（或 `read_messages(target=<dm>)`），且必须将 `read_messages` 显式纳入该 Agent 的 `tool_allowlist`（注意 `config/e2e/gateway.yaml:25-44` 的 `*e2e_tools` 不包含 `read_messages` 和 `download_attachment`）。
  3. **Agent 命名碰撞与上传/发消息辅助缺口**：`config/e2e/gateway.yaml:45-58` 已预注册名为 `e2e-peer` 的 Single-Thread Agent（其 `initial_role` 不含 `FIXTURE_PEER_AGENT`）；若直接创建 `e2e-peer` 会与既有配置冲突，应参照 `test_global_agent_inbox_critical_path.py:137` 在测试内创建带随机后缀的独立 Global/Single-Thread Agent，通过 `initial_role` 注入 `FIXTURE_COORD_AGENT` / `FIXTURE_PEER_AGENT` 并声明完整 `tool_allowlist`。同时需明确：`POST /im/v1/uploads`（`apps/im-server/src/media.ts:199-220, 343`）接收原始二进制请求体 + query `conversation_id` / `file_name`（非 multipart），且 `IMClient.send_message`（`tests/e2e/critical_paths/_im_client.py:324-355`）目前不支持传 `attachments` 字段，需同步扩展。
- **未修后果**：实施阶段按 `design.md` 编写的 recording fixture 会在第一次 `send_message` 即报参数 schema 错，在回传阶段无处取得 `<dm_copied_url>`，并在建 Agent 时与既有 `e2e-peer` 冲突。
- **修订方向**：
  - 将 `send_message` 附件入参修正为 `attachments=[{"url": ...}]`；
  - 在序列图和 fixture 步骤中显式加入 `read_messages(message_id=...)`（或 `read_messages(target=<dm>)`）读取 DM 中真实复制生成的 `<dm_copied_url>`；
  - 明确新建带随机后缀的协调者/对端 Agent（写入 role 标记与完整 `tool_allowlist`）以及 `_im_client.py` 对 raw-body `POST /im/v1/uploads` 与 `send_message(..., attachments=...)` 的最小扩展。

#### `R1-W1` [WARNING] 移除 backlog「附件透传」前未验证 Agent 实际下载并读取附件内容

- **位置**：`spec.md:14, 23`；`design.md:62-73`
- **证据**：
  - `docs/development/e2e-critical-paths.md:59` 对 backlog 条目「附件透传」的明确定义是：**「用户上传附件 → agent 读到 → 回复引用，端到端链路」**。
  - 在 `design.md:62-63` 的流程中，`e2e-coord` 仅通过 `inbox(action="read")` 拿到附件元数据（`packages/personal-assistant/src/inbox.ts:933-944` 仅输出 `url`/`file_name`/`content_type`/`attachment_id`，不含文件内容），`e2e-peer` 收到 `[Attachment: brief.txt (text/plain), attachment_id=a_xxxxxx — call download_attachment to save locally]`（`packages/personal-assistant/src/single-thread.ts:585`）后直接回复 `PEER_ACK_REPORT`。全程没有任何 Agent 调用 `download_attachment` 下载或读取 `brief.txt` 字节内容。
- **未修后果**：将「附件透传」移出 backlog 后，若 `download_attachment` 工具、Gateway 媒体鉴权下载或本地落盘链路回归，`#21` 仍会假绿。
- **修订方向**：在 `e2e-peer`（`packages/dsh-integration/src/global-mode.ts:327` 已对 `single_thread` 根 Agent 注册 `download_attachment`，将其与 `read` 加入 `tool_allowlist` 即可）收到 `FORWARD_TO_PEER` 后，驱动一次 `download_attachment(attachment_id=...)` + `read(file_path=local_path)`，把 `brief.txt` 中的唯一令牌回显进 `PEER_ACK_REPORT` 并透传至最终 `ROUNDTRIP_COMPLETE` 回复，闭环「上传 → 转发 → Agent 下载读取内容 → 回复引用与原样回传」。

#### `R1-W2` [WARNING] 基线证伪变异 #3 指向了不存在的调用点，且无法复现真正的 `RelayDelivery.drain` 队头阻塞

- **位置**：`design.md:36`（关联 `spec.md:34`）
- **证据**：
  - `design.md:36` 规定变异 #3 为：`在 messaging.ts 临时移除 relayEligible 中的 canAgentAccessConversation 校验 → 观察捕获 I3 违例并收缩反例`。
  - 核对源码：
    1. `apps/im-server/src/messaging.ts:1101-1114`（`relayEligible`）并不直接调用 `canAgentAccessConversation`，而是调用共享函数 `canDeliverRelayToNode`（`apps/im-server/src/collaboration.ts:192-207`），且 `gateway.ts:162`（`Gateway.send`）也调用同一个 `canDeliverRelayToNode`。
    2. `refactor-919` 修复的真实 `RelayDelivery.drain` 队头阻塞（`apps/im-server/src/relay-delivery.ts:45-65`）成因是：`relayEligible()` 返回 `true`（未取消该行）而 `gateway.send()` 返回 `false`（经 `canDeliverRelayToNode` 拒发），触发 `if (!this.ctx.gateway.send(...)) break;` 提前中断循环、饿死同节点排在其后的合法中继。
    3. 若误改 `collaboration.ts:canDeliverRelayToNode` 移除 `canAgentAccessConversation`，则 `relayEligible` 与 `gateway.send` 会同时放行，不会产生队头阻塞；且对普通聊天中继，`messaging.ts:1113` 还有 `chatAllowed(...) && conversationAccess(...)?.can_write` 兜底，可能掩盖变异。
- **未修后果**：实施时无法按设计文字定位变异点，且若改错位置则无法真实证伪 `RelayDelivery.drain` 队头阻塞。
- **修订方向**：将变异 #3 精确锚定为「在 `apps/im-server/src/messaging.ts:1102` 临时屏蔽 `relayEligible` 中的 `canDeliverRelayToNode` 校验（保留 `gateway.ts:162` 的 `canDeliverRelayToNode` 校验不变）」，并在状态机模型中纳入一个带 `task_context_index`（使 `messaging.ts:1109` 早返回 `true`）或 `scope` 收紧后同节点排队的命令场景，使用真实 `Gateway.send` 驱动 `RelayDelivery.drain`，从而精准复现队头阻塞并由 I3 捕获。

#### `R1-W3` [WARNING] `personal-fixture.ts` `relayMessage` 代理遗漏 `:${agent_id}` 键归一化，且 I1/I2 不变量表述需对齐实际 `send()` 与 `pa_source_events` 语义

- **位置**：`design.md:26-27, 77-80`
- **证据**：
  1. `design.md:79` 拟将 `personalFixture()` 的 `relayMessage` 写成 `f.ctx.messaging.dispatchMessageRelays(m, { agents: [a], key, extra: () => extra ?? {}, deferDelivery: options?.deferDelivery })`，遗漏了真实 `Gateway.relayMessage`（`apps/im-server/src/gateway.ts:1017-1025`）中的 `const suffix = ':' + a.agent_id; const baseKey = key.endsWith(suffix) ? key.slice(0, -suffix.length) : key;` 归一化步骤。由于 `dispatchMessageRelays`（`messaging.ts:1023`）固定拼接 `${options.key ?? m.id}:${a.agent_id}`，遗漏该步骤会导致带 `:${agent_id}` 后缀的调用产生双后缀幂等键，与生产 `Gateway.relayMessage` 行为分叉。
  2. `design.md:26` 的 I1 将 `send` 归入「任意终态（`completed`）聊天消息」，但 `Messaging.send`（`apps/im-server/src/messaging.ts:879-880`）在存在活跃接收 Agent 时落库状态为 `'pending'`（仅无接收 Agent 时才直接 `'completed'`）；此外 `ChatStreaming.message_completed` 若正文为空（且无附件/交互/任务卡）或等于 `'NO_REPLY'` 会按设计跳过中继（`messaging.ts:991-1000`）。
  3. `design.md:27` 的 I2 应明确主人旁观会话生成 `message.completed` 观察事件的前置条件（非 PA 自身发言、会话未在 `pa_policies.excluded_json` 排除、群话题已被主人或 PA 关注、且非 `agent_disabled`/`collaboration_scope_restricted` 中断收尾，见 `apps/im-server/src/schema.sql:599-616`），避免参考模型与真实触发器在边界命令上误报。
- **未修后果**：夹具代理与真实 `Gateway.relayMessage` 语义不一致；I1/I2 参考模型若按字面实现会漏检 `send()` 的 `pending` 消息或在合法跳过场景下产生假红。
- **修订方向**：`personal-fixture.ts` 中 `relayMessage` 严格复用与 `gateway.ts:1017-1025` 一致的 `baseKey` 归一化逻辑（并说明 26 处 `groupReply` 清理主要消除遗留死 mock 并统一夹具委托）；补精确 I1（覆盖 `send` 的 `pending`/`completed` 与 `NO_REPLY`/空正文跳过规则）与 I2（覆盖触发器排除条件）的参考模型语义。

### Recommendations

- **`R1-R1`**：新增 `scripts/fixtures/anthropic_sse_agent_dm_attachments_recording.py` 时，同步在 `scripts/fixtures/README.md` 的「Deterministic critical-path responses」列表中补充一行说明，保持测试桩目录文档一致。
- **`R1-R2`**：`design.md:137` 的 Runbook 命令 `! grep -rn "groupReply\s*=\s*\(vi\.fn\|()\s*=>\)" apps/im-server/tests/` 在 macOS BSD `grep` 下不识别 `\s`；建议改用 `rg -n 'groupReply\s*=\s*(vi\.fn|\(\)\s*=>)' apps/im-server/tests/`，并补充 `.github/workflows/ci.yml` 实际运行的 `ruff check .`、`ruff format --check .` 和 `python3 scripts/check_platform_parity.py`。
- **`R1-R3`**：向根 `package.json` 添加 `fast-check` 时需同步更新 `pnpm-lock.yaml`（CI 使用 `pnpm install --frozen-lockfile`）；另外 `vitest.config.ts` 全局单测超时为 `15_000ms`，建议将状态机属性测试的 `numRuns` 与最大命令序列长度控制在单测稳定 `< 5s` 的余量内，并在失败时输出复现 `seed`。


## Round 2

### Metadata

- **reviewer**: Independent Gate 2 Design Reviewer (`change-design-reviewer`, same reviewer as Round 1)
- **target**: `docs/changes/feat-920-messaging-model-based-invariant-testing/` (`spec.md`, `design.md`, `milestones/M1/.gitkeep`) in worktree `/Users/czj/Repos/nano-multiagent/.worktrees/refactor-919-messaging-delivery-pipeline-unification`
- **review_mode**: `closure`
- **mode_reason**: 针对 Round 1 提出的 `R1-C1`、`R1-C2`、`R1-W1`、`R1-W2`、`R1-W3`（及采纳的 `R1-R1`–`R1-R3`）逐项核实修订闭环，并复查修订处未引入新问题；未改动部分沿用 Round 1 核验。
- **started_at**: `2026-12-10T14:26:15+09:00`
- **completed_at**: `2026-12-10T14:27:10+09:00`
- **duration**: `55s`

### Verdict

**Approved** (`0 CRITICAL / 0 WARNING`)

Round 1 全部 2 项 CRITICAL 与 3 项 WARNING 均已完整收口并与代码库实际契约对齐，3 项非阻塞建议亦已落入文档。`parse_platform_parity_matrix` 校验零报错，设计具备进入 Gate 3（M1 实施）的条件。

### Coverage 与证据

- `retained_from: Round 1`：架构边界（`tests/contract/test_runtime_dependency_contract.py` 仅限 `src/`，允许 `apps/im-server/tests/` 导入 `InboxStore` 与根 `devDependencies` 的 `fast-check`）、测试文件 `<= 400` 行与行为命名契约（`tests/contract/test_test_naming_and_size_contract.py`）、`no spec delta` 判定、审查安排与无一次性部署迁移均未受本次修订影响，沿用 Round 1 证据。
- 本轮新增核验：
  - 对修订后的 `design.md:97-105` 运行 `scripts/docs_check.py:parse_platform_parity_matrix`，返回 `ROWS: 5`（`Web`、`Desktop (macOS)`、`Desktop (Windows)`、`iOS`、`Node (macOS / Windows / Linux)`）、`PROBLEMS: []`。
  - 逐条核对修订后的 `spec.md` 与 `design.md` 的 E2E 协议闭环、证伪变异 #3、`relayMessage` 代理及 I1/I2 语义，均与真实源码契约一致。

### 历史问题闭环

| Issue ID | Author Resolution | 本轮核验依据 | 状态 |
|---|---|---|---|
| `R1-C1` | 修正 `## 五端对齐矩阵` 为 5 个规范平台行名 | `design.md:97-105` 已精确采用 `Web`、`Desktop (macOS)`、`Desktop (Windows)`、`iOS`、`Node (macOS / Windows / Linux)`，`parse_platform_parity_matrix` 实测 `PROBLEMS: []` | `closed` |
| `R1-C2` | 对齐 `send_message` 附件 schema、`read_messages` 取 `<dm_copied_url>`、动态随机后缀 Agent 与 `_im_client.py` 上传/附件扩展 | `design.md:48-75` 明确 `attachments=[{url}]`、动态创建 `coord-<suffix>`（含 `read_messages`/`download_attachment`/`read` allowlist）与 `peer-<suffix>`、经 `read_messages(target=<dm>)` 获取 `<dm_copied_url>`、raw-body `POST /im/v1/uploads` 及 `_im_client.py` 扩展，协议数据流完整闭合 | `closed` |
| `R1-W1` | 在 `peer-<suffix>` 增加真实 `download_attachment` + `read` 读取 `brief.txt` 内唯一 `SECRET_TOKEN` 并回显 | `spec.md:14, 35`、`design.md:50, 58, 63, 73-74` 已闭环「上传 → 转发 → `download_attachment` + `read` 真实读字节 → `PEER_ACK:<SECRET_TOKEN>` → `ROUNDTRIP_COMPLETE:<SECRET_TOKEN>`」，足以诚实关闭 backlog「附件透传」 | `closed` |
| `R1-W2` | 变异 #3 改为绕过 `messaging.ts:relayEligible` 中的 `canDeliverRelayToNode(...)` 且保持 `gateway.ts:send` 不变，配合 `task_context_index` + 范围收紧场景 | `spec.md:22, 34`、`design.md:31-32, 42` 精确命中 `messaging.ts:1102` vs `gateway.ts:162` 口径分叉，可在真实 `Gateway.send` 驱动的 `RelayDelivery.drain` 下复现队头阻塞并由 I3 捕获 | `closed` |
| `R1-W3` | 补齐 `relayMessage` 的 `:${a.agent_id}` 后缀归一化并收紧 I1/I2 前置口径 | `design.md:82-85` 与 `gateway.ts:1017-1025` 归一化逻辑一致；`design.md:26-30` 准确覆盖 `Messaging.send` 的 `pending`/`completed`、`NO_REPLY`/空正文跳过及 `schema.sql:599-616` 观察触发器排除条件 | `closed` |

### Issues

无（`0 CRITICAL / 0 WARNING`）。

### Recommendations

- **`R2-R1`**：`design.md:63` 时序图简写为 `download_attachment(url/attachment_id)`，实施录制桩时请严格按 `packages/dsh-integration/src/global-mode.ts:242` 的 schema 仅传 `{"attachment_id": "<a_...>"}`（`additionalProperties: false`）。
- **`R2-R2`**：`design.md:134` Runbook 中的 `--head-ref unit/refactor-919-messaging-delivery-pipeline-unification` 在切换到 `feat-920` 独立实施分支（如 `unit/feat-920-messaging-model-based-invariant-testing`）验证时，请替换为当前实际分支名，并同步检查 `ruff format --check`（对应 `.github/workflows/ci.yml:98`）。
