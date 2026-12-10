# Design: 消息链路模型化不变量测试、确定性 E2E 必保活与 Mock 模板清理

> Unit: `feat-920-messaging-model-based-invariant-testing`  
> 状态: Draft

## 1. 架构与设计方案

### 1.1 Reference Oracle + `fast-check` 状态机模型测试

采用「轻量权威参考模型（Reference Oracle）+ 真实受测系统（Real SUT）」双向对账模式，而非测试替身：

```mermaid
flowchart LR
  FC["fast-check Command Generator<br/>(seedable, shrinkable)"] -->|"step(model, real)"| CMD["Stateful Commands<br/>(Direct/Group/Stream/Attachment/Scope/Block/Drain)"]
  CMD --> M["Reference Model<br/>(participants, scopes, blocks, attachments, expected relays & receipts)"]
  CMD --> R["Real SUT<br/>(SQLite + Messaging + Gateway + ChatStreaming + PersonalAgents + RelayDelivery + InboxStore)"]
  M --> INV["Post-step Invariant Oracle (I1-I5)"]
  R --> INV
```

#### 文件拆分（遵守单测试文件 `< 400` 行契约）
- `apps/im-server/tests/messaging-model-oracle.ts`：定义参考模型状态 `OracleState`、受测系统夹具 `RealMessagingSUT`（含真实 `Gateway` + `Messaging` + `ChatStreaming` + `PersonalAgents` + `RelayDelivery` + 真实 SQLite + 真实 `InboxStore`）、10 类有状态命令（`SendUserMessage`、`PublishAgentMessage`、`StreamSingleThreadReply`、`ForwardCrossConvAttachment`、`SendGroupPureAttachment`、`SwitchCollaborationScope`、`ToggleContactBlock`、`RemoveGroupMember`、`ReportDeliveryReceipt`、`DrainNodeRelays`）以及 5 项不变量断言器。
- `apps/im-server/tests/messaging-model-invariants.test.ts`：驱动 `fc.assert(fc.asyncProperty(fc.commands(...), ...))`（配置轻量 `numRuns` 如 `25` 轮 × 最多 `12` 步以稳健控制在 `vitest.config.ts` 的 `15s` 默认超时以内，并支持环境变量覆写 `FC_SEED` / `FC_NUM_RUNS` 复现），同时包含针对跨会话附件权限、纯主人私有域 `trusted_owner_only_agent_sender` 与真实 `InboxStore` 接收入队的确定性不变量测试。

#### 5 条形式化不变量（每步命令执行后全量核验）
- **I1（中继完备性与无静默丢失）**：
  - 真人消息经 `Messaging.send`（存在候选 Agent 时初始状态为 `pending`、无候选时为 `completed`），Agent 消息经 `publishAgent` / `personal-actions` / `ChatStreaming.message_completed`（终态为 `completed`且排除 `NO_REPLY` 与无正文无附件无卡片无任务卡的空内容）提交后，`relay_tasks` 中非取消目标集合与参考模型按当前成员、`collaboration_scope`、`pa_contact_blocks`、话题关注与发送者排除规则计算出的合法活跃接收 Agent 集合严格一致，且同一 `(message_id, agent_id)` 不存在重复未取消中继。
- **I2（观察与投递分离、无 `running` 污染）**：
  - 处于 `running` 态的流式消息在 `pa_source_events` 中记录数为 0。
  - 进入非 `running` 终态后，与 `schema.sql` 触发器 `personal_observation_event` 同口径核验：仅当存在 `status='active'` 的 PA 绑定、该会话为非排除来源且主人参与（且非 PA 自身所发消息、非未关注群话题、非 `agent_disabled`/`collaboration_scope_restricted` 终止原因）时，恰产生 1 条对应观察事件；无主人参与的 PA 私聊只走 `relay_tasks`，不重复写入 `pa_source_events`。
- **I3（节点投递队列活性 / 无队头阻塞）**：
  - 发生 `collaboration_scope` 收紧（含 `task_context_index` 已存在但失去范围权限的条目）、联系人屏蔽或移出群成员后，经真实 `Gateway.send` 驱动 `RelayDelivery.drain(node)` 必须将同节点上所有不再合法的 `queued` 中继自动标记 `cancelled`，并成功将排在其后的合法中继推进至 `sent`。
- **I4（多 Agent 回执汇总单调性）**：
  - 多接收者消息在任意未取消中继的 `receipt_status IS NULL` 期间保持 `pending`（对初始 `pending` 的用户消息）；一旦全部未取消中继均已上报回执（或因取消/排空至仅余已上报回执，或全部被取消），若存在 `failed` 则终态为 `failed` 且永不被后续其他节点 `sent`/`completed` 覆写，否则收敛为 `completed`。
- **I5（权限与附件 fail-closed 一致性）**：
  - 跨会话转发原生 IM 附件仅在发送者具备源会话读取资格时成功并复制到目标会话（相同 `operationId` 与原始跨会话 URL 重试幂等返回同一消息回执而不误报 `409`）；`trusted_owner_only_agent_sender` 仅在纯主人私有域且发送者为当前非 stale 同主人 `owner_only` 助手（非 PA 自身、非已移出 `team` 助手、非代发消息）时为 `true`，其余情况统一保持未信任。

#### 基线证伪策略（Evidence）
为验证模型测试具备真实检错与反例收缩能力，在实现完成后于本地依次构造 3 个隔离单点变异（每次仅改一处、跑测试记录真实失败与 `fast-check` 收缩反例后立即 `git checkout -- <file>` 恢复，绝不保留在最终提交中）：
1. **Mutation #1（流式直聊漏中继 → I1）**：临时注释 `apps/im-server/src/chat-streaming.ts` 中 `message_completed` 分支的 `ports.groupReply(...)` 调用 → 模型测试捕获 I1 违例并收缩出最小命令序列。
2. **Mutation #2（`running` 占位污染 PA 观察 → I2）**：临时移除 `apps/im-server/src/schema.sql` 中 `personal_observation_event` 触发器的 `AND NEW.delivery_status!='running'` 守卫 → 模型测试捕获 I2 违例并收缩反例。
3. **Mutation #3（`relayEligible` 与 `Gateway.send` 口径分叉造成 `drain` 队头阻塞 → I3）**：临时在 `apps/im-server/src/messaging.ts:relayEligible` 中绕过 `canDeliverRelayToNode(...)` 校验（同时保持 `apps/im-server/src/gateway.ts:send` 的 `canDeliverRelayToNode(...)` 校验不变）→ 在 `task_context_index` + 范围收紧场景下，`RelayDelivery.drain` 放行非法任务但被真实 `Gateway.send` 拒发并 `break`，导致同节点后续合法任务被永久阻塞，模型测试捕获 I3 违例并收缩反例。

3 次证伪的命令、失败断言与 `fast-check` 收缩反例摘要记录于 `docs/changes/feat-920-messaging-model-based-invariant-testing/evidence/falsification.md`。

### 1.2 真进程确定性 E2E 必保活（#21 与 #22）

复用 `tests/e2e/critical_paths/_recording.py` 的 `stub_llm_stack`（真 IM Server + 真 Node/DSH 子进程 + 本地 Anthropic SSE recording stub，零真实 LLM 调用），动态创建带随机后缀的两个独立 Agent（避免与 `config/e2e/gateway.yaml` 预置的 `e2e-peer` 冲突）：
- **`coord-<suffix>`**（`work_mode="global"`, `collaboration_scope="team"`，显式 `tool_allowlist=["inbox", "conversations", "read_messages", "send_message", "download_attachment", "read"]`，`initial_role="FIXTURE_COORD_AGENT peer=<peer_id>"`）
- **`peer-<suffix>`**（`work_mode="single_thread"`, `collaboration_scope="team"`，显式 `tool_allowlist=["download_attachment", "read"]`，`initial_role="FIXTURE_PEER_AGENT"`）

```mermaid
sequenceDiagram
  participant U as Human User (IM HTTP)
  participant IM as Real im-server
  participant GA as Global Agent (coord-suffix)
  participant ST as Single-Thread Agent (peer-suffix)
  U->>IM: POST /im/v1/uploads?conversation_id=...&file_name=brief.txt (raw bytes with SECRET_TOKEN)
  U->>IM: POST /im/v1/conversations/:id/messages (attachments=[{url,file_name,content_type}])
  IM->>GA: relay.message (structured attachment)
  GA->>IM: inbox(action="read") -> send_message(target="agent:peer-suffix", text="FORWARD_TO_PEER", attachments=[{url}])
  IM->>ST: relay.message in coord<->peer DM (copied native attachment URL)
  ST->>IM: download_attachment(url/attachment_id) + read(local_path) -> stream "PEER_ACK:<SECRET_TOKEN>"
  IM->>GA: chat-streaming message_completed -> dispatchAgentMessageRelays -> relay.message to coord Inbox
  GA->>IM: inbox(action="read", target=dm) + read_messages(target=dm) -> send_message(target=user_chat, text="ROUNDTRIP_COMPLETE:<SECRET_TOKEN>", attachments=[{url: dm_copied_url}])
  U->>IM: GET messages + GET returned attachment URL (byte-for-byte match with brief.txt)
```

关键协议对齐点（严格按本仓真实契约实现）：
- **上传接口**：`POST /im/v1/uploads?conversation_id=<cid>&file_name=brief.txt` 发送原始文本字节（`Content-Type: text/plain`），由 `apps/im-server/src/media.ts` 返回 `{ url, file_name, content_type }`；在 `tests/e2e/critical_paths/_im_client.py` 增加 `upload_file(conversation_id, file_name, content, content_type)` 并在 `send_message(...)` 支持可选 `attachments` 参数。
- **`send_message` 附件 schema**：按 `packages/dsh-integration/src/message-arguments.ts` 仅传 `{ "url": "<attachment_url>" }`（不附带额外字段，满足 `additionalProperties: false`）。
- **跨会话附件真实读字节 + 复用 URL**：
  - `peer-<suffix>`（Single-Thread Agent）收到 `coord-<suffix>` 转发的消息后，通过 `download_attachment` 下载附件到本地路径并调用 `read` 读取正文中的唯一随机 token（`SECRET_TOKEN`），再流式回复 `PEER_ACK:<SECRET_TOKEN>`——完整闭合 `e2e-critical-paths.md` backlog 中「用户上传附件 → agent 读到 → 回复引用」的真实字节链路；
  - `coord-<suffix>`（Global Agent）收到 `peer-<suffix>` 的回复后，调用 `inbox(action="read", target=<dm>)` 读到 `PEER_ACK:<SECRET_TOKEN>`，并调用 `read_messages(target=<dm>)` 取得服务端在 `coord ↔ peer` 私聊中复制生成的新附件 URL（`<dm_copied_url>`），再以 `send_message(target=<user_chat>, text="ROUNDTRIP_COMPLETE:<SECRET_TOKEN>", attachments=[{url: <dm_copied_url>}])` 回传用户原会话。
- **新增文件与目录更新**：
  - `scripts/fixtures/anthropic_sse_agent_dm_attachments_recording.py`（并同步登记到 `scripts/fixtures/README.md`）
  - `tests/e2e/critical_paths/test_agent_dm_and_attachment_roundtrip_critical_path.py`
  - `docs/development/e2e-critical-paths.md`：在「v1 必保活路径」新增 `#21`（**附件透传**）与 `#22`（**双 Agent 私聊双向投递与跨会话附件回传**），总数从 `19` 更新为 `21`；从「已知缺口 / backlog」移除「附件透传」。

### 1.3 清理 `ctx.gateway.groupReply = vi.fn()` Mock 模板

- 在 `apps/im-server/tests/personal-fixture.ts` 中，当 `f.ctx.messaging = new Messaging(f.ctx)` 初始化后，为 `f.ctx.gateway` 绑定与 `Gateway` 生产方法完全一致的真实委托：
  - `groupReply: (id, options) => f.ctx.messaging.dispatchAgentMessageRelays(id, options)`
  - `relayMessage: (m, a, key, extra = {}, options = {}) => { const suffix = ':' + a.agent_id; const baseKey = key.endsWith(suffix) ? key.slice(0, -suffix.length) : key; return f.ctx.messaging.dispatchMessageRelays(m, { agents: [a], key: baseKey, extra: () => extra, deferDelivery: options.deferDelivery }); }`
- 在 `apps/im-server/tests/control-fixture.ts` 的 `fixture()` 中同样提供延迟绑定到 `ctx.messaging` 的 `groupReply` / `relayMessage` 真实委托（若 `ctx.messaging` 尚未挂载则安全返回 `[]`）。
- 逐一清理 12 个测试文件中共 26 处 `groupReply = vi.fn()` / `() => {}` 样板（`personal-images.test.ts`、`task-thread-affinity.test.ts`、`personal-agent.test.ts`、`personal-contact-blocks.test.ts`、`task-collaboration.test.ts`、`task-proactivity-focus.test.ts`、`personal-representation.test.ts`、`pa-disclosure-and-unreadable-attachments.test.ts`、`task-conversation-activity.test.ts`、`personal-disclosure.test.ts`、`message-replies.test.ts`、`thread-unread-navigation.test.ts`），并跑通全部测试。

## 2. 关键决策

| 决策项 | 选择 | 理由 |
|---|---|---|
| 属性测试库 | 根 `devDependencies` 引入 `fast-check`（同步更新 `pnpm-lock.yaml`） | TypeScript 原生状态机模型测试标准工具，内置 shrinking 与可复现 seed，零运行时依赖污染 |
| 模型测试驱动层 | 直接驱动真实 SQLite + `im-server` 服务类（含真实 `Gateway`）+ `InboxStore` | 避免 mock 假绿；能真实触发 `RelayDelivery.drain` vs `Gateway.send` 口径交互 |
| E2E 覆盖组合 | 单一连贯测试驱动两个动态新建 Agent（Global + Single-Thread）覆盖附件上传→下载读取→跨会话转发→流式回传→原会话带附件回复 | 与 `e2e-critical-paths.md`“多个旅程可由同一连贯测试保护”一致，真实覆盖 `download_attachment` + `read` 字节读取与双 Agent 私聊双向投递 |
| `groupReply` 夹具改造 | 复用与 `Gateway.groupReply` / `Gateway.relayMessage` 相同的 `:${agent_id}` 去重规则委托给 `Messaging` | 杜绝双后缀 key 漂移，同时让全部既有 PA / Task / Message 单测经过真实中继落库路径 |

## 五端对齐矩阵

| 端 | 适用性 | 说明 |
|---|---|---|
| Web | platform-exempt | 本 unit 仅新增模型测试、确定性 E2E 必保活与后端测试夹具清理，不改变 Web 界面或客户端行为 |
| Desktop (macOS) | platform-exempt | 本 unit 不涉及 Desktop macOS 壳层、IPC 或客户端行为变更 |
| Desktop (Windows) | platform-exempt | 本 unit 不涉及 Desktop Windows 壳层、IPC 或客户端行为变更 |
| iOS | platform-exempt | 本 unit 不涉及 iOS 客户端代码或交互变更 |
| Node (macOS / Windows / Linux) | platform-exempt | 本 unit 不修改 Node 生产运行代码，仅在确定性 E2E 必保活中以黑盒方式验证既有跨平台 Node/DSH 协作与附件链路 |

## 契约层增量 (delta-spec)

no spec delta — 本 unit 为纯测试基础设施、确定性 E2E 必保活目录登记与测试夹具 mock 清理，不新增或修改任何 `docs/specs/` 产品契约。

## 本次审查安排

- **Gate 2 设计审查**：启用独立 `change-design-reviewer` 审查本 unit 的 `spec.md` 与 `design.md`，核对 5 条不变量完备性、基线证伪方法、E2E 必保活协议一致性与 mock 清理边界，输出 `design-review.md`。
- **Gate 4 代码审查**：启用独立 `change-code-review` 审查全部新增测试、基线证伪证据、E2E 必保活实测结果及 mock 清理 diff，输出 `review.md` 并核对归档门禁。
- **专项审查**：不涉及前端 UI、Context 变更或性能目标，跳过 `frontend-experience-review` / `agent-context-review` / `performance-review`。

## Runbook for Reviewer

1. **运行模型化不变量测试**：
   ```bash
   pnpm exec vitest run apps/im-server/tests/messaging-model-invariants.test.ts
   ```
2. **核验基线证伪证据**：检查 `docs/changes/feat-920-messaging-model-based-invariant-testing/evidence/falsification.md`，确认 3 类真实缺陷均由模型测试抓出并给出收缩反例，且工作区已完全干净无残留变异。
3. **运行新增确定性 E2E 必保活**（本地 recording stub，不访问真实 LLM）：
   ```bash
   scripts/e2e-critical.sh -k test_agent_dm_and_attachment_roundtrip
   ```
4. **核验 Mock 清理、代码风格与全量门禁**：
   ```bash
   ! grep -rnE "groupReply[[:space:]]*=[[:space:]]*(vi\.fn|\(\)[[:space:]]*=>)" apps/im-server/tests/
   pnpm exec vitest run apps/im-server/tests/ packages/personal-assistant/tests/ --maxWorkers=4
   ruff check tests/e2e/critical_paths/ scripts/fixtures/
   python3 scripts/docs_check.py
   python3 scripts/check_platform_parity.py --base-ref origin/develop --head-ref unit/refactor-919-messaging-delivery-pipeline-unification
   pytest tests/contract/test_test_naming_and_size_contract.py tests/contract/test_runtime_dependency_contract.py
   ```

## Milestones

- **M1**：引入 `fast-check`、完成 Reference Oracle + 模型化不变量测试与 3 项基线证伪、新增并跑通确定性 E2E 必保活 `#21`/`#22` 及 `e2e-critical-paths.md` 登记、完成 26 处 `groupReply` mock 模板清理并通过全量回归与独立 Code Review。
