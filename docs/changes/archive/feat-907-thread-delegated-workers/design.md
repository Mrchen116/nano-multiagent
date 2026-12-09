# feat-907: Global / PA Thread 直交 Worker 协作 — 技术方案

> 对齐: [spec.md](spec.md)（调研与六边分析见 [research.md](research.md)）

## Changelog

## 现状分析

### 涉及范围

本 unit 涉及 5 个核心代码落点及随包内置技能文档，**不修改 Web / Desktop / iOS 前端代码，不修改 `apps/im-server`（复用既有 IM relay 与 `thread_follow` 协议），不修改或 fork DSH 依赖**：

| 目录 / 文件 | 当前职责 | 本次改动 |
|---|---|---|
| `packages/product-contracts/src/runtime-rpc.ts` / `runtime-product-call.ts` / `runtime-notification.ts` | Node 与 DSH 子进程间的 Zod 校验 stdio JSON-RPC 契约（`node -> runtime` 方法、`product.call` 反向调用、`runtime -> node` 通知） | 新增 3 个 `node -> runtime` 方法（`worker.thread.deliver` / `worker.thread.stop` / `worker.thread.release`）、1 个通知（`worker.thread.terminated`）、7 个 `product.call` 方法（`thread_delegation.bind` / `thread_delegation.undelegate` / `worker.thread.read` / `worker.thread.reply` / `worker.thread.reply.evidence` / `worker.thread.report` / `worker.thread.handback`），并在 `inboxReplies.check` 显式声明可选 `delegated_threads` schema |
| `packages/personal-assistant/src/store.ts`、`thread-delegations.ts`（新建）、`global-agent.ts`、`inbox.ts`、`tool-references.ts`、`personal-assistant.ts` | Node 侧 SQLite 持久状态、入站消息准入与路由（`receiveAdmitted` / `ingestAdmitted`）、Inbox 投影、8 字符短引用映射、回执结算与出站 `send_message` / PA 权限边界 | 新增持久化 `thread_delegations` 与 `thread_delegation_pending_messages` 表并接入 `NodeStore.purgeAgent`；实现入站直投截流、回执（`relay_receipts`）结算、PA `pa_observation` 双路幂等去重、停词与话题内 `/stop` 硬打断、2 分钟未回复回弹主 Agent（含 `armBackground`/`tickBackground`/`GlobalAgent.busy`）、覆盖普通 Global 与 PA 的统一前置写互斥与 `status==='sent'` 单次补答扣减、OpenUI `interaction_reply`/`interaction_contexts` 与 `reply_to` 投影、附件自动下载、`ToolReferences` 全面接通、`cancelAgent`/`restrictToOwner`/`revokeConversations`/异常/重启/投递失败全生命周期闭环 |
| `packages/dsh-integration/src/global-mode.ts`、`agent-config.ts`、`capabilities.ts`、`personal-security.ts`、`features/intelligent-ui.ts`、`message-arguments.ts`、`policy/{approval,codex,classifier,types}.ts`、`index.ts`、`product-bridge.ts`、`local-workers/{manager,report-bridge,worker-permissions,drivers,cli-skills,inspector}.ts` | DSH 执行子进程：根与子 Agent 工具/系统提示词装配、PA 提示词、一级 DSH 与外部 CLI Worker 生命周期、私有 Unix Socket MCP 桥、OpenUI 提示、技能目录与 `NanoApproval` 审批策略 | 扩展 `delegate_worker`（`start` 可选 `thread_target` + `undelegate` 动作）与 `read_worker`（展示 `delegated_thread`）；在 `StoredWorker` 持久化直交标记与冻结初始人类派发审批上下文；在 `capabilities.ts` 保护活跃直交一级 DSH Worker 的 4 工具免受 `toolAllowlist` 裁剪并隔离 depth-2/fork；在 `personal-security.ts` 消除 PA 直交 Worker 提示词冲突；在 `message-arguments.ts` 复用/抽出 OpenUI 归一化；在 `policy/*` 将非发信直交工具纳入 `safeTools` 并以带真实发送者身份的有界 Thread 证据闭合群聊 `thread_reply` 审校；在 `drivers.ts` 将 `options.thread` 纳入 `0o600` 临时文件保护密钥；优先保障 `nano-interactive-ui` 技能进入外部 CLI 8 KiB 目录；隔离主时间线 `session.cancel` 不误杀活跃直交 Worker |
| `apps/node/src/main.ts` | 生产与隔离节点入口、逻辑时钟接线（`LogicalClockController` → `paRuntime.tickLogicalClock`） | 在 `logicalClock.tickNode` 调用 `paRuntime.tickLogicalClock` 时传入 `runBackground: true`，使隔离节点逻辑时钟可直接驱动 `GlobalAgent.tickBackground()` 加速验收 2 分钟回弹兜底 |
| `packages/personal-assistant/assets/skills/{nano-ongoing-work,nanoassistant-docs}/` | 随包内置产品指引与手册 | 同步说明何时使用 Thread 直交 Worker、主/子职责边界、开场白顺序与停词/收回控制 |

### 既有约束

1. **架构红线（`AGENTS.md` + `tests/contract/test_runtime_dependency_contract.py`）**：
   - 仅 `packages/dsh-integration` 通过已声明的公开 DSH exports 接入；不得 fork/patch DSH 或 private import。
   - `packages/personal-assistant` 不得 import DSH；`apps/node` 仅通过 `@nano/dsh-integration/client` 通信；不得新增内核 HTTP 服务或第二套 Agent Loop。
2. **多分区路由约束（`apps/node/src/runtime-partitions.ts`）**：
   - 节点按普通 Agent 与 PA 隔离 runtime partition，`RuntimePartitions.resolve` / `validateOrigin` 通过 `agentId` + `sessionId`（或 `rootSessionId`）校验归属。新增 `RuntimeMethod` 与 `RuntimeNotification` 必须携带根 `agentId` 与根 `sessionId`，天然兼容多分区。
3. **主会话 Prompt Cache Prefix 稳定性（`global-agent.md` + `global-mode.ts`）**：
   - `delegate_worker` 工具 schema 与根系统提示词静态段保持跨轮稳定；动态移交状态仅通过 `inbox(check)` / `read_worker` / 唤醒消息进入，不改写系统提示词静态前缀。
4. **出站安全与 PA 隐私底线（`global-agent.md` + `personal-agent.md`）**：
   - 绑定本人 1:1 私聊（Global 本人私聊 / PA 主人 1:1 私聊）免 LLM 审核；Global 群聊与非本人私聊继续走宿主出站审核（自动审核开启时走分类器，关闭时 fail-closed 返回 `manual_required`，绝不因直交打开免审旁路）；PA 含外部成员群 Thread 首版在 `bind` 阶段硬拒绝；PA 专属高危工具（`send_user_message`、`personal_sources`、`agent_creation`、`incident_ref`）绝不下放给 Worker。
5. **离线评测底座同步（`docs/development/change-workflow.md`）**：
   - 全部核心逻辑落在 `GlobalAgent` / `NodeStore` 与 `dsh-integration` 内部，经 `assemblePersonalAssistantRuntime` 共享，不破坏 `tests/contract/test_evaluation_worker_wire.py` 及 `evals/` 离线宿主（`GlobalAgent.tickBackground` 复用已有逻辑时钟 `clockNow`）。

### 可复用能力

- **`packages/dsh-integration/src/local-workers/report-bridge.ts` + `worker-permissions.ts`**：**改（复用扩展）**。已通过每 Worker 私有 Unix Socket + 随机 `key` 承载 `nano-parent`、`nano-computer`、`nano-tools` 三类 stdio MCP 并在 Codex / Claude / Antigravity 三大驱动中统一自动放行（`hostedWorkerMcp` + `identifyHostedAcpTool`）。本次新增 `--thread-mcp` 模式（服务名 `nano-thread` + `NANO_WORKER_THREAD_KEY`），零新进程、零 HTTP 代理。
- **`packages/dsh-integration/src/local-workers/drivers.ts`**：**轻改**。Codex（`turn/steer` / `turn/start` + `thread/resume`）、Claude（`stream-json` `type:'user'` + `--resume`）、Antigravity（`session/prompt` + `session/load`）三驱动均已原生支持运行中插话与空闲续会话；扩展 `hostedWorkerMcp` 支持可选 `thread` MCP 服务器（直交模式下用 `nano-thread` 替换 `nano-parent`），并将 `options.thread` 加入 Claude 驱动 `0o600` 临时文件条件（`drivers.ts:484`）防止密钥进入 `argv`。
- **DSH 公开 `ctx.subagents` API（`@deepseek-ai/dsh-subagent@0.2.2-rc.5`）**：**用**。`startActivation(..., { delivery: 'caller' })` 原生建立进父级 catalog 的 continuable DSH 子会话且首轮不投递 `subagent-settled`；后续消息经公开 `ctx.subagents.prompt(...)` 唤醒/插话，配合既有 `agent/inbox/inserted` 钩子过滤活跃直交 DSH Worker 正常回合结束的 `subagent-settled`，零侵入 DSH；同时 `KnowledgeRuntime.isWorkWorker(agent)` 天然跳过 DSH Worker 的 `MEMORY.md`/`ROLE.md` 注入。
- **`apps/im-server` 既有 `conversation.query(action="thread_follow")`**：**用**。已在服务端统一校验 `threadRootOrFail`、成员与写权限（私聊验证根消息有效、群聊同时建立关注），可直接作为 `thread_delegation.bind` 的权威校验与群聊自动跟进入口。
- **`packages/personal-assistant/src/tool-references.ts`、`presentation.ts`（`withInteractionContext`）与 `GlobalAgent.send` / `downloadAttachment`**：**用 / 扩**。复用 `splitResolvedTarget` / `joinThreadTarget` / `resolveMentions` / `projectMentions`、`withInteractionContext` 投影 OpenUI 卡片交互载荷、`prepareLocalAttachments` / `publishMessage` / `downloadAttachment` 完成收发闭环。
- **`packages/dsh-integration/src/message-arguments.ts`**：**扩**。复用/抽出 `normalizeThreadReplyArguments`（同源补齐 `interactive.format='openui'`、`catalog_version='nano-iui-1'` 及附件绝对路径/上限/非空校验）。
- **`packages/personal-assistant/src/builtin-skills.ts` 与 `dsh-integration/src/local-workers/cli-skills.ts`**：**轻改**。`nano-interactive-ui` 已位于 `shared` 分区对所有 Worker 可见，在 `cli-skills.ts` 中将其与 `nano-computer-use` 同置最高优先级 `0`，确保不被 `lark-*` 技能挤出 8 KiB 目录预算。
- **`packages/personal-assistant/src/worker-approvals.ts`**：**用（不改）**。外部 CLI / DSH Worker 触发需人工审批的本地工具操作时，既有独立审批卡链路本就不依赖主 Agent 空闲，直接沿用。

### 相关历史

- [feat-617](../archive/feat-617-agent-interactive-responses/spec.md) & [bugfix-699](../archive/bugfix-699-openui-native-visuals/incident.md)：确立 OpenUI 交互式回复降低理解负担、无损呈现复杂信息的初心；本 unit 让掌握一手事实的直交 Worker 直接收发 OpenUI 卡片与交互回调，消除中转压缩退化。
- [feat-882](../archive/feat-882-delegation-discipline-and-worker-computer-use/spec.md)：确立 Global/PA 一级 Worker 端到端负责与 `delegate_worker` / `read_worker` 边界；本 unit 在此基础上增加可选的 Thread 直交协作模式，保持普通后台 Worker 完全向后兼容。
- [feat-902](../archive/feat-902-pa-owner-principal-boundary/spec.md)：确立 PA 唯一主人委托边界与纯主人私有域免审 / 外部群严格出站披露审查；本 unit 首版将 PA 直交收敛在主人 1:1 私聊 Thread，确保安全边界零退化。

---

## 架构总览

改动沿 Nano 既有的双进程边界分层：权威路由表、入站拦截与去重、回执结算、停词/超时护栏与出站落库归 `packages/personal-assistant`（Node 侧）；Worker 生命周期、冻结审批上下文、直交工具注册（DSH 本地工具 + 外部 CLI `nano-thread` MCP）与出站分类审批归 `packages/dsh-integration`（Runtime 子进程侧）；跨进程全部通过 `packages/product-contracts` 的强类型 stdio JSON-RPC 闭环；`apps/node/src/main.ts` 仅补齐逻辑时钟的 `runBackground: true` 接线。

```mermaid
flowchart LR
  subgraph IM["IM / Channels (Web / Desktop / iOS 既有 UI)"]
    User["人类 / 群成员"]
    Relay["IM Relay"]
  end

  subgraph Node["apps/node + packages/personal-assistant"]
    GA["GlobalAgent (入站直投 / 前置写锁 / 2m 兜底 / 停词 / 回执 / 去重)"]
    TDS["ThreadDelegationStore (SQLite: thread_delegations + pending_messages)"]
    Inbox["InboxStore (主 Agent 未读 / delegated_threads)"]
    PA["PersonalAssistant (PA 边界校验)"]
  end

  subgraph DSH["packages/dsh-integration (Runtime 子进程)"]
    Root["Global / PA 主 Agent (delegate_worker / read_worker / send_message)"]
    LW["LocalWorkers (DSH + Codex / Claude / Antigravity; 冻结 threadDispatch)"]
    Bridge["report-bridge.ts (私有 Unix Socket MCP: nano-thread, 0o600)"]
    App["NanoApproval (群聊有界 Thread 证据审校 / 主人私聊免审)"]
    Worker["直交 Worker (无 ROLE/MEMORY; 4 个锁定 Thread 工具)"]
  end

  User <--> Relay
  Relay <--> GA
  GA <--> TDS
  GA <--> Inbox
  GA <--> PA
  GA -- "stdio RPC: worker.thread.deliver / stop / release" --> LW
  LW -- "notification: worker.thread.terminated" --> GA
  Root -- "delegate_worker(start+thread_target / undelegate / stop)" --> LW
  LW <--> Worker
  LW <--> Bridge
  Bridge <--> Worker
  Worker -- "product.call: worker.thread.read / reply / report / handback" --> App
  App -- "取有界 Thread 证据并通过后转发 product.call" --> GA
```

**Before vs After**：
- **Before**：所有 Thread 消息全部进主 Agent `InboxStore` → 主 Agent 二次总结下发后台 Worker → Worker 完成后汇报主 Agent → 主 Agent 二次压缩改写/重画卡片再发回 Thread；主 Agent 单窗膨胀，两跳有损。
- **After**：主 Agent 对长周期专项 Thread 调用 `delegate_worker(action="start", ..., thread_target="<chat>:<root>")` 后，`GlobalAgent` 将该 Thread 后续消息（含 OpenUI `interaction_reply`/`interaction_contexts`、`reply_to` 与附件）直投给该 Worker（不进主 Agent 未读），在前置入口对普通 Global 与 PA 统一锁定该 Thread 的普通写入；Worker 通过宿主锁死 `thread_target` 的 4 个工具直接读/回该 Thread（含完整文字、规范化 OpenUI 卡片、图片/文件），通过 `parent_report` 静默同步 1 行进展或按需求助/上抛越界需求，收尾时通过 `thread_handback` 交还并反哺 `worth_remembering`；用户随时可用显式停词或话题内 `/stop` 立刻叫停归还，2 分钟未回复自动回弹主 Agent 补答一次。

---

## 关键决策

### 1. 权威路由状态持久化在 `NodeStore`（`packages/personal-assistant`），采用「1 Worker ↔ 至多 1 条活跃 Thread」映射

- **理由**：`GlobalAgent` 持有所有入站 Relay 入口（`receiveAdmitted` / `ingestAdmitted`）、`InboxStore`、`ToolReferences` 短引用表以及出站 `send_message` 入口，将 `thread_delegations` 与 `thread_delegation_pending_messages` 放在同一 SQLite 数据库中可在单个写事务内保证路由状态、未答消息队列与主 Agent Inbox 原子一致；「1 Worker ↔ 至多 1 条活跃 Thread」契合 Nano 既有「一完整事项交单一 Worker」契约，使 Worker 侧 `thread_read` / `thread_reply` **完全无需传入 `target` 参数**，从接口层消灭串话题/越权发往其他聊天的可能。
- **拒绝备选**：
  - 将移交表放在 `dsh-integration` 的 `LocalWorkers` 域存储：会导致每次入站消息都要跨进程 RPC 查询才能决定是否进 Inbox，重启恢复时易与 `InboxStore` 状态分裂。
  - 允许多对一（1 Worker 同时持有多个 Thread）：需在 Worker 工具里暴露 `target` 参数并做多会话防串扰提示，显著增加复杂度却不匹配 Nano「一个专项开一个 Worker」的定位。
- **风险**：节点重启后若 `dsh-integration` 子进程已重开，旧绑定若不主动释放会导致消息黑洞；缓解见决策 5（节点冷恢复统一释放活跃移交并按序回流未答消息）。

### 2. 复用既有 `delegate_worker` + `report-bridge.ts` 私有 Socket MCP 桥，并完整闭合 DSH 工具裁剪、depth-2 隔离与 CLI 凭据安全

- **理由**：
  - 主 Agent 侧仅给 `delegate_worker` 增加可选 `thread_target`（用于 `start`）与 `action="undelegate"`（收回 Thread 但不强杀 Worker，可继续后台运行或按需 `stop`），保持工具数量不膨胀、不破坏 Prompt Cache Prefix。
  - **DSH 直交 Worker 工具与生命周期闭合**：
    - `LocalWorkers.start` 在 `startActivation` 前即将 `delegatedThreadTarget` 持久化写入 `StoredWorker`；`agent-config.ts` 与 `capabilities.ts`（`ToolSelection.refresh`）统一按 `isActiveThreadWorker = (globalWorkRole(agent, config) === 'worker' && ctx.nanoWorkers.isThreadDelegated(agent.id))` 判定。
    - `ToolSelection.refresh` 在 `isActiveThreadWorker` 为真时，将 `['thread_read', 'thread_reply', 'parent_report', 'thread_handback']` 作为直交工作模式固定工具纳入 allow 集（**不被显式 `toolAllowlist` 误裁**）；直交 DSH Worker 派生的 depth-2 `subagent` 与 `worker-fork` 因 `globalWorkRole !== 'worker'` 且不在活跃移交映射中，**天然隔离、绝不继承这 4 个工具**。
    - 解除移交（`undelegate` / `thread_handback` / `stop`）时同步清除 `StoredWorker.delegatedThreadTarget` 并调用 `tools.update(agentId)` 刷新 DSH 工具掩码；若该 DSH 会话后续作为普通后台 Worker 恢复，`attachAgent` 按 `isActiveThreadWorker === false` 自动降级回普通 `registerChildGuidance` 与普通后台工具面，且 `ProductBridge` 与 `GlobalAgent.callAdmitted` 双端强校验活跃移交与 `call.sessionId === call.args.worker_id`。
  - **外部 CLI 直交 Worker 桥接与密钥保护**：
    - 复用 `report-bridge.ts` 私有 Unix Socket，新增 `--thread-mcp` 模式（服务名 `nano-thread` + 随机 `NANO_WORKER_THREAD_KEY`）并接入 `hostedWorkerMcp` + `identifyHostedAcpTool`，在 Codex / Claude / Antigravity 上自动放行；直交模式下用 `nano-thread` **替代** `nano-parent`（避免 `send_message` 与 `parent_report` 混淆）。
    - 在 `drivers.ts:484` 将 `options.thread` 纳入 `0o600` 临时文件条件（`const directory = (options.computer || options.plugins || options.thread || usePromptFile) && ...`），确保 `NANO_WORKER_THREAD_KEY` 绝不泄露到 `claude` 进程命令行 `argv`。
    - 解除移交后，空闲外部 CLI 立即关闭以便下次 `delegate_worker(action="send")` 时以普通 `nano-parent` 模式无缝 `--resume` 原 `sessionId`；若正在运行则宿主侧对 `thread_read` / `thread_reply` 立即返回 `thread_not_delegated` 错误，仅允许 `parent_report` 转发收尾汇报，回合结束后关闭进程。
- **拒绝备选**：
  - 新增独立的 `thread_delegate` / `thread_reclaim` 顶级主 Agent 工具（割裂 `delegate_worker` 生命周期并膨胀根工具定义）。
  - 另造本地 HTTP Proxy + 外部 `nano-thread` CLI（违反 `AGENTS.md` 不增内核 HTTP 服务红线）。
- **风险**：DSH 续聊恢复（`restoreTarget`）仍会向父级投递 `subagent-settled`；缓解：在 `dsh-integration/src/index.ts` 的 `agent/inbox/inserted` 钩子中检查 `workers.isThreadDelegated(senderSessionId)`，对活跃直交 DSH Worker 正常回合结算消息立即 `agent.inbox.remove(message.id)`（DSH 空 inbox 零模型步）。

### 3. 轻量化 Worker 边界：不注入 `ROLE.md` / `MEMORY.md`，消歧 PA 提示词冲突，用 4 类结构化信号补齐三节点六条边

- **理由**：用户明确拍板不向 Worker 注入 `ROLE.md` 与 `MEMORY.md`（DSH 层 `KnowledgeRuntime.isWorkWorker` 已天然跳过；外部 CLI 本就不注入）。三节点（U / M / W）中变弱的 3 条边用最小正交信号精准补齐：
  - 补 `M → W`：启动 Brief 注入任务相关背景 + 运行中缺全局记忆/历史约定时调 `parent_report(kind="needs_parent")` 唤醒主 Agent，主 Agent 查清后经 `delegate_worker(action="send")` 喂回。
  - 补 `W → M`：关键拐点（改方向/拍板/阻塞）调 `parent_report(kind="progress")` 覆盖写入 1 行静默进展（**不唤醒主 Agent**，体现在 `inbox(check)` 的 `delegated_threads` 与 `read_worker(summary)`）+ 结束调 `thread_handback(summary, worth_remembering)` 强校验附带 `worth_remembering`（无新记忆可沉淀时填 `"none"`）反哺长期记忆 + 主 Agent 保留随时 `read_messages(target)` 只读权限。
  - 补 `U → M`：范围外需求调 `parent_report(kind="out_of_scope")` 原话上抛主 Agent + 宿主确定性停词/话题内 `/stop` 硬打断 + 2 分钟未回复兜底 + 异常/重启/投递失败/收回按序回流未答消息 + 主时间线永不移交。
  - **消除 PA 提示词冲突**：`packages/dsh-integration/src/personal-security.ts:449-450` 对 PA `isInternalExecution(agent)` 按 `isActiveThreadWorker` 分流——PA 主人 1:1 私聊直交 Worker 获得简短无冲突的私聊直交边界说明（仅在当前主人 1:1 话题内直接回复主人，不得访问其他会话/观察流/记忆/PA 专属控制），不再注入与直交矛盾的 *"Only the bound root PA delivers public replies"*。
- **拒绝备选**：只读挂载 `MEMORY.md` 摘要并附带多条防越权提示词（增加角色膨胀风险与隐私面）。
- **风险**：Worker 可能在拐点忘记调 `progress`；缓解：主 Agent 在主时间线被问起进度时仍可 `read_worker(summary)` 或 `read_messages(target)` 只读自查。

### 4. 安全与审批边界：宿主强制校验移交范围、冻结 CLI 人类派发上下文、以真实来源有界 Thread 证据闭合群聊 `thread_reply` 审校

- **理由**：
  - **移交范围硬门禁（`thread_delegation.bind`）**：
    1. 仅允许 Nano IM Web 话题（`<chat_id>:<root_message_id>`），硬拒绝主时间线（无 `:root_id`）、外部渠道（`feishu` / `wechat` / `external:*`）、已被其他 Worker 持有的话题，以及 **PA 模式下任何非主人 1:1 私聊会话**（`conversation_id !== config.personal.conversationId`）。
    2. 对私聊与群聊统一调用 `conversation.query(action="thread_follow", target=canonicalThreadTarget)`，复用服务端 `threadRootOrFail` + 成员/可写校验，并同步建立群聊关注使后续未 `@mention` 回复稳定直达。
    3. 若 `bind` 时刻该 `thread_target` 在主 `InboxStore` 中恰好仍有未读消息，直接返回结构化拒绝 `{ ok: false, code: 'thread_has_unread', message: 'Read the unread messages in this thread first before delegating it.' }`，防止主 Inbox 残留幽灵未读或丢消息。
  - **统一前置双向写互斥（覆盖普通 Global 与 PA）**：
    - 将写锁检查 `checkDelegatedThreadWriteLock` 置于 `GlobalAgent.send()` **最顶部**（在 `if (config?.personal) return this.personal.send(...)` 之前），对目标做规范化解析（兼容短引用、规范 ID、`user:<ownerId>:<root>`）：若该话题处于活跃移交且 `fallback_reply_budget <= 0`，直接返回 `{ status: 'thread_delegated', ... }`；若 `fallback_reply_budget > 0`，放行发送且**仅当最终送达结果为 `status === 'sent'` 时原子扣减 1 次补答名额**（`held_for_revalidation` / `not_sent` / 异常不扣减）。
    - `worker.thread.reply` 走独立直交投递路径，不受主 Inbox 的 `held_for_revalidation` 误阻断。
  - **`NanoApproval` 完整闭环**：
    - `thread_read`、`parent_report`、`thread_handback` 列入 `approval.ts` 的 `safeTools`（免审批直接执行）。
    - `thread_reply`（DSH 与外部 CLI 共用宿主审核入口 `NanoApproval.reviewThreadReply`）：
      1. 经 `nanoProduct.call('send_message.context', { target: binding.threadTarget })` 获取宿主权威受众；
      2. 若 `policy.dangerouslySkipPermissions` 或 `messageContext.recipient.kind === 'owner'`（Global 本人 1:1 私聊与 PA 主人 1:1 私聊）：直接放行（`allow('owner_message')`，零 LLM 延迟）；
      3. 若为 Global 群聊或非本人 DM 且 `!policy.enabled`（手动审批档）：按既有 Global `send_message` 契约 fail-closed 返回 `manual_required` 拒绝理由给 Worker，不弹出交互卡；
      4. 若为 Global 群聊或非本人 DM 且 `policy.enabled`：通过 `product.call('worker.thread.reply.evidence', { worker_id })` 从 Node 侧拉取当前被移交 Thread 最近有界（最多 15 条）**保留真实服务端 `sender_type`（`user`/`agent`/`system`）与 `is_owner` 身份的原始消息窗口**，与冻结的初始派发授权摘要、`messageContext`（真实群受众）及规范化 `thread_reply` 完整载荷一同作为 `ApprovalReviewRequest.threadReplyEvidence` 传入 `CodexApproval`（独立 `purpose: 'thread-reply'`，**不调用 `liveInstructions` 扫无关主时间线，杜绝主时间线新消息触发 `worker_evidence_changed` 误拒**）或 `classify`（CC / DSH 规则）。绝不把 `ctx.subagents.prompt` 写入的 `source.kind='user'` 当作人类授权，也不把群内其他 Agent/系统消息升格为人类授权。拒绝时将理由交回 Worker，不弹出阻塞式人工审批卡。
  - **冻结外部 CLI 人类直交审批上下文（防跨轮漂移）**：
    - 在 `StoredWorker` 中持久化初始人类派发审批上下文 `threadDispatch`（`{ dispatchCallId, dispatchTurn, dispatchSeq, assignment, interactive: true, externalEvent: false, unattended: false }`）。外部 CLI Worker 在第 2+ 轮经 `worker.thread.deliver` 重新 `activate()` 时，直接复用冻结的 `threadDispatch`（并附带当前直投人类消息作为最新人类证据）构建 `WorkerPermissions` 与 `PluginApproval`，**绝不再读主会话最近一次 `turn/start`**，防止主会话跑过 `heartbeat` / `proactive` / `external_event` 后污染直交 CLI 审批导致主人审批卡全部 fail-closed。
- **拒绝备选**：让 Global 群聊 `thread_reply` 绕过 `NanoApproval` 分类器（会破坏 `global-agent.md` 的群聊审核底线）；或在外部 CLI 第 2+ 轮重新调用 `createWorkerDispatchContext(root)`（会被后台心跳/主动唤醒污染）。
- **风险**：高并发群聊下最近 15 条有界窗口可能较长；缓解：沿用既有字符预算截断并按时间保留最新原消息与初始派发授权。

### 5. 确定性护栏、全生命周期闭环与逻辑时钟可验证性

- **理由**：
  - **显式停词与话题内 `/stop` 分清语义，其他控制命令归主 Agent**：
    - **话题内 `/stop`**：人类在被移交话题内发送 `/stop` 时，立即解除该话题移交、向 runtime 发 `worker.thread.stop(reason='stop_command')` 中止该 Worker（**绝不取消主 Agent 正在处理的其他无关工作**），向该话题发送简短宿主停止确认（如「已停止该话题的专项执行并交还主助手处理。」），并将此前尚未回复的人类业务消息（不含 `/stop` 命令本身）按原顺序回流主 Agent Inbox 并附带中止交接通知唤醒主 Agent。
    - **自然语言显式停词**：人类在被移交话题内发送显式停词（英文 `stop` / `cancel` / `never mind` / `nevermind` / `abort`；中文 `停` / `停下` / `先停` / `先停一下` / `别做了` / `不用了` / `算了` / `取消`；剥离前导 `<mention .../>`/`@handle` 后须独立成句或紧跟断句标点 `[，。！!,.；;：:\n]`，排除否定前缀与普通问句如 `stop the build?`、`不要停`、`别停`、`为什么停了？`），立即解除移交、向 runtime 发 `worker.thread.stop(reason='stop_word')` 中止该 Worker，并将此前未答消息 **+ 本条停词消息本身**按原顺序回流主 Agent Inbox 唤醒主 Agent 自然接话（不发机械模板确认，因为停词后常紧跟用户新意图如「算了，直接改方案 B」）。
    - **其他根控制命令**：`/new`、`/compact`、`/effort`、`/workflows`、`/config` 即使发在被移交话题内，也继续走既有根控制命令路径处理，不直投 Worker。
    - **主时间线 `/stop`（`session.cancel`）隔离**：`LocalWorkers.stopRoot(rootId, { keepThreadDelegated: true })` 在由主时间线 `session.cancel` 触发时**保留活跃直交 Worker 不误杀、不制造僵尸移交**；仅在节点关闭、停用（`agent.disable`）或卸载时传入 `keepThreadDelegated: false` 全部中止。
  - **2 分钟未回复兜底（`120_000 ms`）与逻辑时钟加速验收**：
    - 每条直投人类非停词消息持久化写入 `thread_delegation_pending_messages`。当 Worker 在该话题成功调用 `worker.thread.reply`（或 `worker.thread.handback`）时，在单事务中原子核销 `received_at <= replyAt` 的待答消息并将对应 `relay_receipts` 推进至 `completed`。
    - 若 `clockNow() - received_at >= 120_000` 且 `answered_at IS NULL AND fallback_sent_at IS NULL`，由 `GlobalAgent.armBackground()` / `tickBackground()` 触发**每条消息至多一次**回弹：事务内置位 `fallback_sent_at`、`fallback_reply_budget += 1`，将该消息与超时说明投入主 Agent Inbox 并唤醒，同时下发 `worker.thread.deliver(mode="fallback_notice")` 告知 Worker 勿重复回复该条 `message_id`。
    - 将到期未结算的 2 分钟回弹义务纳入 `GlobalAgent.busy`，并在 `apps/node/src/main.ts:1227` 的 `paRuntime.tickLogicalClock` 传入 `runBackground: true`，使隔离节点可通过 `NANO_E2E_LOGICAL_CLOCK_SOCKET` 确定性加速验收 2 分钟兜底。
  - **入站回执、PA 双路去重、投递失败与全生命周期清理**：
    - **回执结算**：直投消息入队时即写入 `relay_receipts` 为 `accepted`；在 `worker.thread.reply` 核销、或回流主 Inbox 结算、或停用/失权清退时推进为 `completed` 并调度 `scheduleReceipts()`。
    - **PA `pa_observation` 双路去重**：`thread_delegation_pending_messages` 以 `(agent_id, message_id)` 为主键执行幂等 `INSERT OR IGNORE`，并在 `ingestAdmitted` 与 `recoverPersonalObservations` 协同查重（已直投或已进 `inbox` 的 `message_id` 绝不重复直投或重复回流）。
    - **投递失败即时回流**：`worker.thread.deliver` 在 `dsh-integration` 侧先 `await this.agent(sessionId)` 保证冷根驻留；若目标 Worker 已终止/不可达或返回 `delivered: false`，`GlobalAgent` **立即执行 `releaseAndReplay`** 解除移交并按序回流该条及全部未答消息，绝不让用户干等 2 分钟。
    - **双端幂等异常退出 + 冷重启 + 停用/缩权/退群/删除闭环**：
      - `worker.thread.terminated` 双端幂等：Runtime 主动 `stop`/`release`/`handback` 前置静音标记不重复发送；Node 侧仅对当前 `status='active' && worker_id === payload.workerId` 行执行 `releaseAndReplay`。
      - 节点冷重启 `GlobalAgent.recover` 自动释放所有残留 `active` 移交并按序回流未答消息，同时通知主 Agent 原 `worker_id` 仍可按需续派。
      - `GlobalAgent.cancelAgent`（停用）、`restrictToOwner`（缩权至 `owner_only` 时的外部/群聊移交）、`revokeConversations`（退群/解散/撤权）均立即中止对应直交 Worker、标记 `ended` 并清退待答消息（**不把失权/停用消息回流主 Inbox**）；`NodeStore.purgeAgent` 同步清理 `thread_delegations` 与 `thread_delegation_pending_messages`。
- **拒绝备选**：重启后静默维持旧移交或把停用/失权消息回流主 Inbox（分别会导致消息掉入冷队列或越权泄露）。
- **风险**：2 分钟兜底与 Worker 并发 `worker.thread.reply` 在 120s 临界点竞态；缓解：在 `NodeStore` SQLite 单写事务内串行化 `settlePendingOnReply` 与 `claimDueFallbacks`，先提交者生效，杜绝双回弹。

### 6. OpenUI 收发双侧完整闭环 + 媒体附件直通 + `ToolReferences` 全面接通

- **理由**：
  - **OpenUI 出站归一化**：`worker.thread.reply` 经与 `send_message` 同源的 `normalizeThreadReplyArguments` 校验并自动注入 `interactive.format = 'openui'`、`interactive.catalog_version = 'nano-iui-1'`，确保通过 `interactiveResponse()` 校验并在 Web / Desktop / iOS 无损渲染。
  - **OpenUI 入站交互回传 + 引用保留**：`GlobalAgent` 构造直投给 Worker 的入站消息时，复用既有 `withInteractionContext()` 投影 `input.message.interaction_reply`（卡片按钮/表单提交载荷）与私聊 `input.metadata.interaction_contexts`，并附带 `reply_to` 短引用与摘要，让用户在 OpenUI 卡片上的每次点击与表单提交完整直达 Worker。
  - **入站附件直通 + 历史附件按话题限域下载**：`GlobalAgent` 转发直投消息前自动下载图片与文件附件至本机托管目录并在消息中附带 `local_path` / `file_name` / `content_type`（DSH Worker 同步附带光栅 `image` content block）；历史消息附件经 `thread_read(download_attachment_id=...)` 严格核验属于当前 `thread_target` 后下载。
  - **`ToolReferences` 8 字符短引用双向接通**：将 `thread_delegation.bind`、`thread_delegation.undelegate`、`worker.thread.read`、`worker.thread.reply` 纳入 `PROJECTED_RESULT_METHODS` 与 `arguments()`/`result()` 映射，覆盖 `thread_target`、`download_attachment_id`（`a_xxxxxx`）、`reply_to_message_id`、`interactive.supersedes_message_id`、群聊 `<mention>` 双向投影（`resolveMentions` / `projectMentions`）以及 `inbox(check)` 中 `delegated_threads[].target` 短引用投影。
  - **OpenUI 技能优先**：`cli-skills.ts` 在 `config.features?.intelligent_ui !== false` 时将 `nano-interactive-ui` 设为最高优先级 `0`（与 `nano-computer-use` 并列），并在直交指令与 `features/intelligent-ui.ts` 中显式映射 `nano-interactive-ui` 示例里的 `send_message` → 无 `target` 的 `thread_reply`。
- **拒绝备选**：让直交 Worker 调用全局 `download_attachment`（暴露跨会话访问面）或不投影短引用（违反 `<= 8` 字符引用契约且破坏群聊 `@mention`）。

---

## 接口与数据流

### 1. 持久化数据模型（`packages/personal-assistant/src/thread-delegations.ts`，共享 `NodeStore` SQLite）

```sql
CREATE TABLE IF NOT EXISTS thread_delegations (
  agent_id TEXT NOT NULL,
  thread_target TEXT NOT NULL,          -- canonical '<conversation_id>:<root_message_id>'
  conversation_id TEXT NOT NULL,
  thread_root_message_id TEXT NOT NULL,
  worker_id TEXT NOT NULL,
  label TEXT NOT NULL,
  runtime TEXT NOT NULL,
  status TEXT NOT NULL,                 -- 'active' | 'ended'
  progress_summary TEXT,
  progress_updated_at INTEGER,
  fallback_reply_budget INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  ended_at INTEGER,
  end_reason TEXT,                      -- 'handback' | 'undelegate' | 'stop_command' | 'stop_word' | 'worker_failed' | 'worker_interrupted' | 'delivery_failed' | 'node_restart' | 'agent_disabled' | 'scope_revoked'
  PRIMARY KEY (agent_id, thread_target, created_at)
);
CREATE UNIQUE INDEX IF NOT EXISTS thread_delegations_active_target
  ON thread_delegations(agent_id, thread_target) WHERE status = 'active';
CREATE UNIQUE INDEX IF NOT EXISTS thread_delegations_active_worker
  ON thread_delegations(agent_id, worker_id) WHERE status = 'active';

CREATE TABLE IF NOT EXISTS thread_delegation_pending_messages (
  agent_id TEXT NOT NULL,
  thread_target TEXT NOT NULL,
  worker_id TEXT NOT NULL,
  message_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  sender_type TEXT NOT NULL,            -- 'user' | 'agent' | 'system'
  payload TEXT NOT NULL,                -- serialized RelayInput
  received_at INTEGER NOT NULL,
  delivered_at INTEGER,
  fallback_sent_at INTEGER,
  answered_at INTEGER,
  PRIMARY KEY (agent_id, message_id)
);
CREATE INDEX IF NOT EXISTS thread_delegation_pending_due
  ON thread_delegation_pending_messages(agent_id, worker_id, received_at)
  WHERE answered_at IS NULL AND fallback_sent_at IS NULL AND sender_type = 'user';
```

### 2. 模型可见的 4 个直交 Worker 工具契约（DSH 本地工具与外部 CLI `nano-thread` MCP 完全同构）

> 注：模型侧**不传 `worker_id` 也不传 `target`**，两者均由宿主从当前 Worker 会话与 `thread_delegations` 强制绑定。

| 工具名 | 参数 Schema | 返回与关键语义 |
|---|---|---|
| `thread_read` | `{ before?: string, after?: string, around_message_id?: string, message_id?: string, cursor?: string, limit?: integer(1..50), download_attachment_id?: string }` | 传 `download_attachment_id`（本话题消息里的 `a_xxxxxx` 短引用，不可与分页参数混用）时：校验该附件属于当前绑定话题后下载并返回 `{ attachment_id, local_path, file_name, content_type, byte_size, sha256 }`；否则按需分页只读返回当前绑定话题的消息（全部短引用、保留发送者身份、`reply_to`、`interaction_reply`、`attachments[].attachment_id` 与可选 `next_cursor`） |
| `thread_reply` | `{ text?: string, interactive?: { source: string(<=65536), supersedes_message_id?: string, source_mode?: 'patch' }, local_images?: string[](1..5), local_files?: string[](1..5), reply_to_message_id?: string }`（至少含 `text` 或 `interactive`） | 宿主自动补齐 OpenUI `format:'openui', catalog_version:'nano-iui-1'` 并校验绝对路径与最多 5 附件；本人私聊免 LLM 审核，Global 群聊按宿主出站分类审核；返回 `{ status: 'sent', message_id, thread_target }` 或拒绝/错误原因 |
| `parent_report` | `{ kind: 'progress' \| 'needs_parent' \| 'out_of_scope' \| 'needs_decision', message: string(minLength:1) }` | `progress`：1 行静默更新主 Agent 侧 `delegated_threads.progress`（**不唤醒主 Agent**）；其余 3 类立即唤醒主 Agent，返回 `{ ok: true, delivered: 'silent' \| 'woke_parent' }` |
| `thread_handback` | `{ status?: 'done' \| 'waiting'(default:'done'), summary: string(minLength:1), worth_remembering: string(minLength:1) }` | 将当前话题控制权原子交还主 Agent，向主 Agent 送达结构化交还摘要与长期记忆建议（**无新长期偏好或重要结论可沉淀时 `worth_remembering` 显式填 `"none"`，不要编造**）；交还后本 Worker 的 `thread_read`/`thread_reply` 立即失效 |

### 3. 跨进程 RPC 契约增量（`packages/product-contracts/src/runtime-*.ts`）

#### A. `node -> runtime` 新增方法（`runtime-rpc.ts`，均携带根 `agentId` + `sessionId` 供 `RuntimePartitions` 路由）

| 方法 | 输入 | 返回 | 语义 |
|---|---|---|---|
| `worker.thread.deliver` | `{ agentId, sessionId, workerId, threadTarget, messageId, mode: 'user_message' \| 'fallback_notice', text, images?: Array<{ mediaType, data, name? }> }` | `{ delivered: boolean, state: WorkerState }` | 先确保根 `Agent` 驻留，再将入站 Thread 消息（或 2 分钟回弹去重提示）直投给直交 Worker（DSH 经 `ctx.subagents.prompt`，CLI 经冻结的 `threadDispatch` 续活或插话）；若 Worker 已终态不可达返回 `{ delivered: false, state }` |
| `worker.thread.stop` | `{ agentId, sessionId, workerId, reason: 'stop_word' \| 'stop_command' \| 'undelegate' \| 'agent_disabled' \| 'scope_revoked' }` | `{ stopped: boolean, state: WorkerState }` | 置静音标记防重复 `terminated`、立即中止该直交 Worker 当前回合、清除其 `delegatedThreadTarget` 并刷新 DSH 工具掩码 |
| `worker.thread.release` | `{ agentId, sessionId, workerId, reason: string }` | `{ released: true }` | 仅解除 `LocalWorkers` 侧该 Worker 的 Thread 绑定并刷新 DSH 工具掩码，不强杀运行中回合；空闲外部 CLI 立即关闭以便下次以 `nano-parent` 恢复 |

#### B. `runtime -> node` 新增通知（`runtime-notification.ts`）

| 通知 | 载荷 | 语义 |
|---|---|---|
| `worker.thread.terminated` | `{ agentId, sessionId, workerId, threadTarget, state: 'failed' \| 'interrupted', reason: string }` | 直交 Worker 非预期失败或异常中断且仍持有活跃移交时发出；Node 侧按 `(agentId, threadTarget, workerId, status='active')` 幂等触发 `releaseAndReplay` |

#### C. `runtime -> node` 新增 `product.call` 方法（`runtime-product-call.ts`）

| 方法 | 调用身份校验 | 参数 | 语义 |
|---|---|---|---|
| `thread_delegation.bind` | 仅根主 Agent（`sessionId === rootSessionId`） | `{ worker_id, label, runtime, thread_target }` | 校验 `thread_target` 合法性与范围（拒绝主时间线、外部渠道、PA 非主人 1:1 私聊、重复移交、主 Inbox 尚有该话题未读），调用 `thread_follow` 校验根消息与权限并建立群聊跟进，持久化落库并返回短引用 `thread_target`、会话名与类型 |
| `thread_delegation.undelegate` | 仅根主 Agent（`sessionId === rootSessionId`） | `{ worker_id, reason?: string }` | 解除指定 Worker 的活跃移交、按序回流未答消息，返回 `{ ok, released, thread_target?, replayed_count }` |
| `worker.thread.read` | DSH 须 `call.sessionId === call.args.worker_id`；外部 CLI 由宿主注入可信 `row.workerId`；且须匹配活跃移交 | `{ worker_id, before?, after?, around_message_id?, message_id?, cursor?, limit?, download_attachment_id? }` | 强制锁定 `target = binding.thread_target` 只读查询历史（经 `ToolReferences` 投影短引用与 `a_xxxxxx`），或校验 `download_attachment_id` 属于该话题后下载返回 `local_path` |
| `worker.thread.reply.evidence` | 仅宿主内部 `NanoApproval` 为群聊 `thread_reply` 取证调用（不暴露给模型） | `{ worker_id }` | 返回该活跃移交话题最近有界（最多 15 条）保留真实 `sender_type`（`user`/`agent`/`system`）与 `is_owner` 的原始消息窗口及 `thread_target` |
| `worker.thread.reply` | 同 `worker.thread.read` 身份校验（已过 `normalizeThreadReplyArguments` 与 `NanoApproval`） | `{ worker_id, text?, interactive?, local_images?, local_files?, reply_to_message_id? }` | 强制锁定 `target = binding.thread_target`（含 `resolveMentions`）走独立直交投递路径；成功后单事务核销 `<= now` 待答消息并推进 `relay_receipts` 至 `completed` |
| `worker.thread.report` | 同 `worker.thread.read` 身份校验（释放瞬间运行中 CLI 的最后汇报允许放行） | `{ worker_id, kind: 'progress' \| 'needs_parent' \| 'out_of_scope' \| 'needs_decision', message }` | `progress` 仅更新 `thread_delegations.progress_summary` 与 `progress_updated_at`（静默不唤醒主 Agent）；其余 3 类经既有 Worker 唤醒通路唤醒主 Agent |
| `worker.thread.handback` | 同 `worker.thread.read` 身份校验 | `{ worker_id, status: 'done' \| 'waiting', summary, worth_remembering }` | 校验 `summary` 与 `worth_remembering` 非空；原子解除移交、核销待答并结算回执，向主 Agent 投递单条结构化交还回报（附 `summary`、`worth_remembering` 及累计轮次/Token 用量） |

> 同时在 `runtime-product-call.ts` 的 `inboxReplies.check` 中追加可选字段 `delegated_threads: z.array(z.object({ target: id, worker_id: id, label: text, progress: text.nullable().optional(), updated_at: z.number().optional() })).optional()`。

### 4. 主流程时序图（派发 → 直连对齐 → 求助/进展 → 停词、`/stop`、2 分钟兜底或交还）

```mermaid
sequenceDiagram
  autonumber
  actor U as 用户 (Thread)
  participant GA as GlobalAgent + Store (Node)
  participant M as 主 Agent (Root)
  participant LW as LocalWorkers + Bridge + Approval (DSH)
  participant W as 直交 Worker (DSH / CLI)

  U->>GA: 主时间线或 Thread 提出复杂专项
  GA->>M: 常规 Inbox 唤醒
  M->>LW: delegate_worker(start, label, message, thread_target)
  LW->>GA: product.call(thread_delegation.bind)
  GA-->>LW: 校验范围/无未读 + thread_follow + 落库 active
  LW->>W: 持久化 delegatedThreadTarget + 冻结 threadDispatch 后启动 Worker
  W->>LW: thread_reply (含规范化 OpenUI / 附件)
  LW->>GA: NanoApproval 审校(本人私聊免审 / 群聊拉有界 Thread 证据) -> worker.thread.reply
  GA-->>U: 以同一 Agent 身份直达 Thread

  U->>GA: Thread 内追问 / 点击 OpenUI 卡片 / 发图
  GA->>GA: 幂等去重 + 记 accepted 回执 + 记 pending + 启 2m 计时 + 下载附件 + 投影 interaction_reply/reply_to
  GA->>LW: RPC worker.thread.deliver(user_message)
  LW->>W: 驻留冷根 + 复用冻结 threadDispatch 直投原话/卡片选择/附件/sender_id (不唤醒 M)

  opt 缺全局记忆 / 范围外 / 关键拐点
    W->>GA: parent_report(progress)
    Note over GA: 静默更新 1 行 progress，不唤醒 M
    W->>GA: parent_report(needs_parent / out_of_scope)
    GA->>M: 唤醒 M 补充背景或承接新事项
    M->>LW: delegate_worker(send, worker_id, 补充信息)
    LW->>W: 喂回背景
  end

  alt 正常收尾交还
    W->>GA: thread_handback(summary, worth_remembering)
    GA->>GA: 原子解除移交 + 刷新工具掩码 -> 通知 M 摘要与 worth_remembering
  else 话题内 /stop 或自然语言显式停词
    U->>GA: "/stop" 或 "停" / "stop"
    GA->>GA: 原子解除移交 (/stop 发简短宿主确认; 停词不发机械确认)
    GA->>LW: RPC worker.thread.stop (不影响 M 其他任务)
    LW->>W: 立即中止当前回合
    GA->>M: 按序回流未答消息 (+ 停词原文) 并唤醒 M
  else 2 分钟未回复兜底
    GA->>GA: pending 满 120s -> 单事务置 fallback_sent_at + fallback_reply_budget+=1
    GA->>M: 投递未答消息 + 超时说明并唤醒 M (sent 后扣减 1 次名额)
    GA->>LW: RPC worker.thread.deliver(fallback_notice)
    LW->>W: 告知勿重复回复该 message_id
  end
```

### 5. 模型可见 Context 设计（Consumer / Lifecycle / Before-After / Interactions / Validation）

本变更直接改变 **主 Agent（Global / PA Root）** 与 **直交一级 Worker（DSH / 外部 CLI）** 两类消费者的模型可见上下文，严格按 `docs/development/agent-context-engineering.md` 设计：

#### Consumer 1：Global / PA 主 Agent（Root）
- **来源与所有权**：`global-mode.ts` 静态系统提示词段 + `delegate_worker` / `read_worker` 工具 schema + `InboxStore.check()` / 唤醒消息 + `send_message` 写锁返回。
- **Context Lifecycle**：
  - 静态前缀：同步修订 `global-mode.ts:151`（明确普通后台 Worker 无聊天工具，而显式传入 `thread_target` 的直交 Worker 在持有期间仅获得该单话题锁定工具）与 `Threads` 段落（说明何时用 `delegate_worker(start, thread_target=...)` 将长周期多轮对齐话题直交 Worker、若需发话题开场白应先发再移交或直接交由 Worker 发出首条回复、移交后不可并发 `send_message`、用 `delegate_worker(send)` 响应 `needs_parent`、用 `undelegate`/`stop` 收回；PA 仅可移交主人 1:1 私聊话题），保持跨轮静态稳定、不破坏 Prompt Cache Prefix。
  - 动态状态：`inbox(check)` 仅在存在活跃移交时附带 `delegated_threads: [{ target, worker_id, label, progress, updated_at }]`（`target` 经 `ToolReferences` 压缩为短引用）；普通 Thread 讨论不进未读、不产生唤醒噪音；`needs_parent` / `out_of_scope` / `needs_decision` / `handback` / 2 分钟超时回弹 / 停词归还 / 异常退出均以结构化短消息按需进入主上下文。
  - 失效与恢复：交还/收回/停词/重启后，该条目立即从 `delegated_threads` 消失，主 Agent 恢复该 Thread 的正常收发；重启或压缩后可通过 `inbox(check)`、`read_worker(list/summary)` 与 `read_messages(target)` 完整恢复认知。
- **Before / After 示例**：
  - *Before（主 Agent 尝试向移交中 Thread 发言）*：无防并发锁，容易与 Worker 同时往同一 Thread 发消息。
  - *After（主 Agent 尝试向移交中 Thread 发言，含普通 Global 与 PA）*：工具返回 `{ "status": "thread_delegated", "target": "c_abc123:1a2b3c4d", "worker_id": "worker-...", "label": "调研直交架构", "message": "This thread is currently delegated to worker-.... Use delegate_worker(action=\"send\") to pass context to the worker, read_messages to inspect the thread read-only, or delegate_worker(action=\"undelegate\"|\"stop\") to reclaim it first." }`。
  - *After（2 分钟超时回弹进入主 Agent）*：主 Agent 收到明确标注原发送者、原话、`thread_target` 与「本次开放 1 次补答机会（送达后消耗），同时已通知 Worker 勿重复回答该条消息；如需长期收回请调用 `delegate_worker(action="undelegate")`」的系统上下文，随后允许 1 次 `send_message(target=<thread_target>)`。
- **Interactions**：
  - 与 PA 边界交互：PA 主提示词明确仅可将主人 1:1 私聊内的 Thread 直交 Worker，含外部成员群 Thread 由主 PA 自行处理；即便模型误传外部群 `thread_target`，宿主 `thread_delegation.bind` 仍确定性拒绝。
  - 与既有 `read_worker` 交互：`read_worker(list/summary)` 展示 `delegated_thread`，主 Agent 在主时间线被问进度时无需打扰 Worker。

#### Consumer 2：Thread 直交 Worker（DSH / Codex / Claude / Antigravity）
- **来源与所有权**：`LocalWorkers`（外部 CLI 直交 `instructions` + `cli-skills.ts` + `nano-thread` MCP schema）与 `global-mode.ts` / `personal-security.ts` / `features/intelligent-ui.ts`（DSH 直交子会话 `nano-global-child` + 无冲突 PA 直交段 + `nano-interactive-replies` + 4 个局部工具 schema）。
- **Context Lifecycle**：
  - **刻意排除**：绝不注入主 Agent 的 `ROLE.md`、`MEMORY.md`、其他会话历史或主 Agent 专属工具；PA DSH 直交 Worker 替换掉 `personal-security.ts:450` 中「仅主 PA 可对外回复」的冲突句。
  - **常驻直交指令（精简短段，约 30–40 行）**：明确身份（以同一 Agent 身份直接负责本 Thread 专项任务）、声明助手纯文本输出为私有笔记（对外说话必须用 `thread_reply`）、给出 4 工具用法与 `parent_report` 黄金触发判据（`progress` 仅在改方向/拍板/卡住时发 1 行静默更新；缺全局记忆/历史约定用 `needs_parent`；超出本 Thread 范围的新需求用 `out_of_scope` 原话转告主 Agent；完成或阶段挂起必须调 `thread_handback` 且无新长期信息时 `worth_remembering` 填 `"none"`），并在 `intelligent_ui` 开启时显式写明「加载 `nano-interactive-ui` 后，将其中的 `send_message(target, interactive)` 统一映射为无 `target` 的 `thread_reply(interactive={ source })`」。
  - **入站消息格式（直投给 Worker）**：
    ```text
    [Thread message | id=<short_msg_id> | sender=<display_name> (id=<u_xxxxxx>, <human|agent>, <owner|member>) | time=<ISO-with-offset>]
    [Replying to <reply_to_short_id> (<quoted_sender>): <excerpt>]  # 仅在有 reply_to 时出现
    <verbatim message text with projected @mentions + withInteractionContext(interaction_reply / interaction_contexts)>
    [Attachments: file_name (content_type) -> /abs/local/path]     # 仅在有附件时出现
    ```
    保留真实发送者短 `sender_id`（群聊可直接构造 `<mention type="user" target_id="u_xxxxxx"/>`）、OpenUI 卡片点选/表单载荷、引用目标、原始时间与附件本地路径，不夹带内部 relay/cursor/router 噪音字段。
  - **失效与恢复**：Worker 调用 `thread_handback` 或主 Agent 收回后，直交工具立即失效（DSH 刷新掩码、CLI/宿主返回 `thread_not_delegated`），不再向 Thread 发送过期消息。
- **Validation（实现后实测观察点）**：
  - 捕获并亲读真实模型请求（DSH + 至少 1 个外部 CLI）：① 核对直交 Worker 首次请求无 `ROLE.md`/`MEMORY.md`、PA DSH 直交 Worker 首次请求无 `nano-personal-agent` 冲突句、4 工具 schema 清晰且 `nano-interactive-ui` 未被截断；② 核对用户在被移交 Thread 点击 OpenUI 卡片提交选项后 Worker 真实收到的 `interaction_reply` 文本与附件路径清晰、不触发主 Agent 无效唤醒；③ 核对 Global 群聊 `thread_reply` 进入 `NanoApproval` 分类器的真实审核请求正文与受众字段；④ 核对 `needs_parent`、`out_of_scope`、`progress`、`thread_handback` 与 2 分钟回弹进入主 Agent 的实际消息正文及主 Agent 下一步行动。

---

## 五端对齐矩阵

| 平台 | 处置方式 | 说明与验证投影 |
|---|---|---|
| `Web` | `shared` | 首版不新增前端专属 Thread 顶栏状态条或停止按钮（`spec.md` Q2）；Web IM 既有 Thread 消息流、OpenUI 卡片渲染与点击交互、图片/文件附件展示、Work 面板与工具权限审批卡均通过既有协议消费同身份消息，无需前端代码改动。验收投影：M1 Web 真实入口（隔离 E2E）确认直交回复、OpenUI 收发交互与 Work 轨迹正常呈现。 |
| `Desktop (macOS)` | `shared` | 主窗口复用 Web 前端与既有本地 IPC，无原生宿主/托盘/窗口协议变化；沿用 `Web` 共享体验与协议契约。 |
| `Desktop (Windows)` | `shared` | 同上，主窗口复用 Web 前端；Node 侧私有 Unix Socket / Named Pipe 桥复用既有 `report-bridge.ts` 跨平台实现（见 `Node` 行）。 |
| `iOS` | `platform-exempt` | 首版不改动任何客户端协议（`packages/product-contracts` 仅改动 Node↔DSH 内部 `runtime-rpc.ts` / `runtime-product-call.ts` / `runtime-notification.ts`，不触及 IM HTTP/WS 协议与前端代码），也不新增客户端专属状态条 UI；iOS 原生客户端继续按既有 Thread、OpenUI 卡片与审批卡协议消费同一 Agent 身份的消息，无需 Swift 端同步改造。 |
| `Node (macOS / Windows / Linux)` | `native-sync` | 核心变更落点：`packages/product-contracts`（Node↔DSH 内部 RPC）、`packages/personal-assistant`（SQLite 持久化移交表、入站路由/去重/回执、前置写锁、停词与 2 分钟兜底、OpenUI 与附件直通、`ToolReferences`、内置 Skill 同步）、`packages/dsh-integration`（DSH 与 Codex/Claude/Antigravity 直交 Worker 工具与 MCP 桥、冻结派发上下文、`NanoApproval` 群聊有界证据审校、PA 提示词消歧、OpenUI 技能优先级）与 `apps/node/src/main.ts`（逻辑时钟 `runBackground: true`）。验收投影：M1 单测/集成测试 + 契约测试 + 隔离真实节点 E2E 验证。 |

---

## 随包内置 Skill 同步

本次变更扩展了 `delegate_worker` 的参数与动作（`thread_target` / `undelegate`）及主/子协作模式，按 `docs/development/change-workflow.md#随包内置-skill-同步` 需同步以下随包内置 Skills：

1. `packages/personal-assistant/assets/skills/nano-ongoing-work/SKILL.md`：补充「长周期多轮对齐事项可通过 `delegate_worker(start, thread_target=...)` 将单条受支持 Thread 直交 Worker 协作（Global 全部 Thread + PA 主人 1:1 私聊 Thread），主 Agent 聚焦主时间线与跨事项协调」；说明普通后台 Worker 与直交 Worker 的选择口径及开场白顺序。
2. `packages/personal-assistant/assets/skills/nanoassistant-docs/references/web-im-and-agents.md` 与 `skills-tools-memory.md`：更新 Global / PA 工作模式、话题协作与 `delegate_worker` / `read_worker` 说明，补充停词硬打断、话题内 `/stop` 与 2 分钟未回复兜底能力。
3. `packages/personal-assistant/assets/skills/nano-interactive-ui/SKILL.md`：由前端目录生成，**不手改生成产物**；通过 `cli-skills.ts` 提高其目录优先级，并在直交 Worker 指令与 `features/intelligent-ui.ts` 中显式映射 `send_message` → `thread_reply`。

---

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| **Group 1：代码契约与 Context 一致性审查** | 1. 路由持久化、双向互斥（含 PA 前置写锁与 `sent` 扣减）、停词/话题内 `/stop`（含主时间线 `/stop` 隔离）、2 分钟单次回弹与逻辑时钟、入站回执与 PA 双路去重、全生命周期清理、OpenUI 归一化与 `ToolReferences`、冻结 CLI 审批上下文、非本人群聊 `NanoApproval` 有界 Thread 证据审校与 Claude `0o600` 密钥边界是否零缺陷、严守 `AGENTS.md` 红线且 delta-spec 与实现一致？<br>2. 主 Agent 与直交 Worker（DSH + 外部 CLI）在真实运行时拿到的系统提示、工具 schema、直投消息、附件路径、`nano-interactive-ui` 目录、`needs_parent`/`out_of_scope`/`handback` 回传与同步后的内置 Skill 是否语义清晰、无 `ROLE.md`/`MEMORY.md` 泄露、无无效唤醒且不破坏主会话 Prompt Cache Prefix？**必查 3 项亲读实测**：① PA DSH 直交 Worker 首次请求无 `nano-personal-agent` 冲突句；② 用户点击 OpenUI 卡片后 Worker 真实收到的 `interaction_reply` 文本；③ Global 群聊 `thread_reply` 进入 `NanoApproval` 分类器的真实审核请求体与受众字段。 | `change-code-review` + `agent-context-review`（M1 实施完成后合并为同一独立审查编组） | 读取受审 commit diff、delta-specs、受控单元测试/集成测试输出、同步后的内置 Skill 文件，以及隔离运行中落盘的真实请求/轨迹原件（`.dsh-runtime` / `llm_logs` / `global.sqlite3` 定位由 M1 实施者交接） |
| **Group 2：端到端产品旅程验收** | 在真实隔离产品栈（Web IM + 节点 + Global + PA，覆盖 DSH 与至少 1 个外部 CLI 运行时）中，用户能否完整走通：① 私聊开 Thread 直交对齐并收到无损 OpenUI 卡片、点击交互回调与附件；② 群聊多人 Thread 直连协作（含 `@mention`）不扰动主时间线；③ 途中 `needs_parent` / `out_of_scope` / `progress` 与 `thread_handback`；④ 显式停词、话题内 `/stop`、逻辑时钟加速 2 分钟未回复兜底与重启回流；⑤ 拒绝移交主时间线、有未读话题与 PA 外部群 Thread 且普通后台 Worker 与审批卡（含主 Agent 跑过心跳/定时唤醒后的 CLI Worker 审批）零退化？ | `product-journey-review`（M1 实施完成后独立执行） | 复用 `./scripts/e2e-up.sh --profile daily` 隔离现场（共享 `.e2e-daily.json`、Web 入口、`NANO_E2E_LOGICAL_CLOCK_SOCKET` 与 `.dsh-runtime` 产物），覆盖 Web 真实聊天/OpenUI/Work 面板观测与逻辑时钟/隔离重启验证，所有独立审查完成前不回收现场 |

---

## 契约层增量 (delta-spec)

- **`gateway` (`docs/specs/gateway/global-agent.md`)**：见 [specs/gateway/global-agent.md](specs/gateway/global-agent.md) — 新增 1 条 Requirement（`Global / PA 可选将受支持的话题直交一级 Worker 协作并维持确定性护栏`），并修订 3 条既有 Requirement（`停止命令强制停止实际触达的 Agent` 明确被移交话题内 `/stop` 仅中止该话题 Worker 并归还且发简短宿主确认、主时间线 `/stop` 不误杀无关直交 Worker；`Global 主 Agent 专属产品聊天工具` 完整保留既有 DSH/CLI 原生内部通道与越权直调拦截条款，并补充直交期间宿主绑定单话题工具的受控例外；`主 Agent 将完整独立事项交给单一内部执行者负责` 保留全部既有 Scenario 并将禁止自动路由/禁止直连限定于未移交话题的普通后台 Worker）。
- **`gateway` (`docs/specs/gateway/personal-agent.md`)**：见 [specs/gateway/personal-agent.md](specs/gateway/personal-agent.md) — 修订 `PA 复用完整 Global 执行能力`，明确 PA 首版仅允许将主人 1:1 私聊内的 Thread 直交 Worker，含外部成员群 Thread 须拒绝移交并维持主 PA 统一出站披露审查，且 PA 专属高危控制与长期记忆不下放。
- **`gateway` (`docs/specs/gateway/spec.md`)**：见 [specs/gateway/spec.md](specs/gateway/spec.md) — 更新 `Canonical Areas` 索引中 `Global Agent` 的覆盖摘要与 Requirement 计数（`26` → `27`）。
- **`gateway` (`docs/specs/gateway/agent-capabilities.md` / `routing-delivery.md` / `tool-approval.md`)**：`no spec delta` — 既有工具审批、外部 CLI 技能发现与路由基础保证不变，本 unit 在既有规则框架内落地，无新增跨包消费者契约。
- **`im` (`docs/specs/im/`)**：`no spec delta` — 不改动 IM 协议、数据结构或客户端契约。

---

## 风险与回退

1. **风险：外部 CLI（Codex / Claude / Antigravity）各驱动对 `nano-thread` MCP 工具名、密钥传递或审批自动放行格式存在差异**
   - **缓解**：全部经由既有 `hostedWorkerMcp` + `identifyHostedAcpTool` 统一注册与识别，Claude 驱动将 `options.thread` 纳入 `0o600` 临时文件防 `argv` 泄露，M1 单测覆盖三大驱动的配置生成、密钥不入 `argv` 与 ACP 工具识别。
2. **风险：2 分钟未回复回弹与 Worker 并发 `thread_reply` 在 120s 临界点竞态**
   - **缓解**：`settlePendingOnReply` 与 `claimDueFallbacks` 均在 `NodeStore` SQLite 单写事务中串行执行，且兜底后立刻向 Worker 投递 `fallback_notice(message_id)`；同一 `message_id` 严格受 `fallback_sent_at IS NULL` 约束至多回弹一次，`fallback_reply_budget` 仅在 `status === 'sent'` 时扣减。
3. **风险：DSH 续聊恢复（`restoreTarget`）向父级投递 `subagent-settled` 意外唤醒主 Agent，或主会话跑后台心跳污染外部 CLI 第 2+ 轮审批上下文**
   - **缓解**：`agent/inbox/inserted` 钩子过滤活跃直交 DSH Worker 正常回合结算消息（空 inbox 零模型步）；外部 CLI 在 `StoredWorker` 冻结初始人类 `threadDispatch` 上下文，第 2+ 轮续活绝不回读主会话最新 `turn/start`。
4. **风险：停词规则误判正常业务句子（如 `"stop the build?"`、`"不要停"`）**
   - **缓解**：停词匹配采用严格锚定规则（剥离前导 `@mention` 后仅匹配独立停词或停词紧跟断句标点且排除否定前缀与纯问句），并编写完备正反例单测表。
5. **回退方案**：
   - 功能为完全可选的 opt-in 模式（主 Agent 仅在显式传 `thread_target` 时激活）；若出现线上问题，可通过回退本 unit 提交或移除主 Agent 提示词中的 `thread_target` 引导即刻恢复为 100% 既有后台 Worker 模式；新增两张 SQLite 表与旧逻辑正交，不破坏旧数据兼容。

---

## 一次性部署迁移

无（新增 SQLite 表采用 `CREATE TABLE IF NOT EXISTS` 启动期自动建表，无历史数据迁移或生产存量清理需求）。

---

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 隔离 E2E 全栈（IM Server + Web Frontend + Node + DSH） | `./scripts/e2e-down.sh`（仅在全部独立审查收口后执行） | `./scripts/e2e-up.sh --profile daily` | 读取 `.e2e-daily.json` 获取隔离 `base_url` / `node_id` 并检查 `GET <base_url>/health` 返回 `200` |

**Review 驱动方式**：
- **Group 1（代码 + Context）**：运行受影响包单测/集成测试（`pnpm --filter @nano/product-contracts test`、`pnpm --filter @nano/personal-assistant test`、`pnpm --filter @nano/dsh-integration test`、`pnpm --filter @nano/node test`、`pytest tests/contract/test_runtime_dependency_contract.py tests/contract/test_evaluation_worker_wire.py`、`python3 scripts/docs_check.py`），并亲读隔离运行产出的真实模型输入轨迹与 `global.sqlite3` 记录（含 Group 1 必查 3 项亲读实测）。
- **Group 2（产品旅程）**：通过 `./scripts/e2e-up.sh --profile daily` 提供的 Web 真实聊天入口、隔离节点与 `NANO_E2E_LOGICAL_CLOCK_SOCKET` 验证 Global 私聊/群聊 Thread 直交、OpenUI 卡片收发与点击回调、Work 面板、PA 主人私聊直交与外部群拒签、显式停词、话题内 `/stop`（含不误杀主时间线任务）、逻辑时钟加速 2 分钟超时回弹与节点重启回流。

**验收前置**：
- 本机可用至少 1 个受支持外部 CLI 运行时（如 `antigravity`、`codex` 或 `claude`，可通过 `python3 scripts/dev_host.py check` 核验）与有效 LLM 模型配置（遵循 `--profile daily` 固定日常验收模板）；无额外外部付费账号或硬件前置。

---

## Milestones

采用默认单 Milestone `M1`：本需求的协议契约、Node 侧持久路由与护栏、DSH/CLI Worker 直交桥接、逻辑时钟接线及内置 Skill 紧耦合在同一条端到端直交链路上，不可横切拆分，单 M1 交付完整可验证闭环。

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| `M1` | Global / PA Thread 直交 Worker 协作完整闭环 | 无 | `P0` | `packages/product-contracts/src/{runtime-rpc,runtime-product-call,runtime-notification}.ts`；`packages/personal-assistant/src/{store,thread-delegations,global-agent,inbox,tool-references,personal-assistant}.ts`；`packages/dsh-integration/src/{global-mode,agent-config,capabilities,personal-security,message-arguments,index,product-bridge}.ts`、`features/intelligent-ui.ts`、`policy/{approval,codex,classifier,types}.ts`、`local-workers/{manager,report-bridge,worker-permissions,drivers,cli-skills,inspector}.ts`；`apps/node/src/main.ts`；`packages/personal-assistant/assets/skills/{nano-ongoing-work,nanoassistant-docs}/`；对应单元/集成测试与 delta-specs | **`[reviewer]`**：1. Global 私聊与群聊 Thread、PA 主人 1:1 私聊 Thread 均可直交 Worker（覆盖 DSH 与外部 CLI），用户多轮追问、OpenUI 卡片点击回调（`interaction_reply`/`interaction_contexts`）、引用与图片/文件直达 Worker，Worker 直接在 Thread 内输出完整文字、可渲染 OpenUI 卡片与附件，群聊保留真实发送者短 ID 并支持 `@mention`，主时间线互不阻塞且普通讨论期间主 Agent 零无效唤醒；2. 主时间线、有未读话题与 PA 含外部成员群 Thread 移交被明确拒绝，普通后台 Worker 行为、Work 面板与独立审批卡（含主 Agent 跑过心跳/主动唤醒后的外部 CLI Worker 审批）零退化；3. 移交期间普通 Global 与 PA 主 Agent 并发 `send_message` 均被统一前置写锁拒绝（保留只读与 `undelegate`/`stop`）；Worker 不含 `ROLE.md`/`MEMORY.md`，`progress` 静默更新、`needs_parent` / `out_of_scope` 及时唤醒主 Agent、`thread_handback` 归还控制权并附 `worth_remembering`；4. 显式停词与话题内 `/stop` 立即中止该话题 Worker 并归还（`/stop` 发简短宿主确认且不回流命令本身，停词连同原文回流由主 Agent 接话；主时间线 `/stop` 不误杀活跃直交 Worker；其他 slash 命令走根命令通道；正常问句不误触发）；逻辑时钟加速验证 2 分钟未回复人类消息自动回弹主 Agent 补答 1 次（仅 `sent` 扣减）且通知 Worker 不重复答；Worker 异常退出、投递失败、节点重启与主 Agent 收回均按原顺序回流未答消息不丢话，停用/缩权/退群/删除不留僵尸路由也不泄露失权消息；5. 实读真实模型请求轨迹确认主 Agent 与直交 Worker 的 Context 语义清晰、无记忆泄露、PA DSH 首次请求无 `nano-personal-agent` 冲突句、OpenUI 卡片回调直达、Global 群聊 `thread_reply` 审校请求携带真实发送者有界证据、`nano-interactive-ui` 未被截断且内置 Skill 与实现一致。<br>**`[worker]`**：1. 全部受影响包 `typecheck` / `build` / 单元测试与集成测试全绿（含 DSH `toolAllowlist` 下 4 工具可见与 depth-2/交还隔离、PA 前置写锁与双路去重、回执结算、停词正反例表、逻辑时钟 2 分钟单次回弹、`sent` 才扣减补答名额、冻结 `threadDispatch` 跨轮审批防漂移、Claude `0o600` 密钥不入 `argv`、三大 CLI MCP 配置与识别、Global 群聊 `NanoApproval` 有界证据审校与 `!policy.enabled` fail-closed、`ToolReferences` 短引用与 OpenUI 归一化、主时间线 `/stop` 隔离、投递失败/异常/重启/停用/缩权/退群/删除全生命周期测试）；2. `pytest tests/contract/test_runtime_dependency_contract.py tests/contract/test_evaluation_worker_wire.py`、`python3 scripts/docs_check.py` 与 `python3 scripts/check_platform_parity.py --base-ref origin/develop` 全绿；3. 留存隔离 E2E 验证现场、真实模型请求/轨迹原件定位（含 Group 1 必查 3 项原件）与脱敏摘要供独立审查者核验。 |
