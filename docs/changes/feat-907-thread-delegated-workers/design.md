# feat-907: Global / PA Thread 直交 Worker 协作 — 技术方案

> 对齐: [spec.md](spec.md)（调研与六边分析见 [research.md](research.md)）

## Changelog

## 现状分析

### 涉及范围

本 unit 涉及 4 个核心代码包及随包内置技能文档，**不修改 Web / Desktop / iOS 前端代码，不修改 `apps/im-server`（除复用既有 IM relay 协议外），不修改或 fork DSH 依赖**：

| 目录 / 文件 | 当前职责 | 本次改动 |
|---|---|---|
| `packages/product-contracts/src/runtime-rpc.ts` / `runtime-product-call.ts` / `runtime-notification.ts` | Node 与 DSH 子进程间的 Zod 校验 stdio JSON-RPC 契约（`node -> runtime` 方法、`product.call` 反向调用、`runtime -> node` 通知） | 新增 3 个 `node -> runtime` 方法（`worker.thread.deliver` / `worker.thread.stop` / `worker.thread.release`）、1 个通知（`worker.thread.terminated`）及 6 个 `product.call` 方法（`thread_delegation.bind` / `thread_delegation.undelegate` / `worker.thread.read` / `worker.thread.reply` / `worker.thread.report` / `worker.thread.handback`，详见 §接口与数据流） |
| `packages/personal-assistant/src/store.ts`、`thread-delegations.ts`（新建）、`global-agent.ts`、`inbox.ts`、`tool-references.ts`、`personal-assistant.ts` | Node 侧 SQLite 持久状态、入站消息准入与路由（`receiveAdmitted` / `ingestAdmitted`）、Inbox 投影、短引用映射与出站 `send_message` / PA 权限边界 | 新增持久化 `thread_delegations` 与 `thread_delegation_pending_messages` 表；实现入站直投截流、停词与 `/stop` 硬打断、2 分钟未回复回弹主 Agent、主 Agent 写互斥与 1 次补答预算、异常/重启保序回流、`inbox(check)` 附带 `delegated_threads` 摘要，以及收发媒体附件自动落地与作用域校验 |
| `packages/dsh-integration/src/global-mode.ts`、`agent-config.ts`、`capabilities.ts`、`features/intelligent-ui.ts`、`policy/approval.ts`、`index.ts`、`local-workers/{manager.ts,report-bridge.ts,worker-permissions.ts,drivers.ts,cli-skills.ts,inspector.ts}` | DSH 执行子进程：根与子 Agent 工具/系统提示词装配、一级 DSH 与外部 CLI Worker（Codex / Claude / Antigravity）生命周期、私有 Unix Socket MCP 桥、OpenUI 提示、技能目录与 `NanoApproval` 审批策略 | 扩展 `delegate_worker`（`start` 可选 `thread_target` + `undelegate` 动作）与 `read_worker`（展示 `delegated_thread`）；为直交 Worker（DSH + 外部 CLI）挂载宿主绑定 `thread_target` 的 4 个最小作用域工具与精简直交指令；屏蔽直交 Worker 常规回合结束对主 Agent 的无效唤醒；优先保障 `nano-interactive-ui` 技能进入外部 CLI 8 KiB 目录；复用 `NanoApproval` 保障非本人群聊 `thread_reply` 出站审核边界 |
| `packages/personal-assistant/assets/skills/{nano-ongoing-work,nanoassistant-docs}/` | 随包内置产品指引与手册 | 同步说明何时使用 Thread 直交 Worker、主/子职责边界与停词/收回控制 |

### 既有约束

1. **架构红线（`AGENTS.md` + `tests/contract/test_runtime_dependency_contract.py`）**：
   - 仅 `packages/dsh-integration` 通过已声明的公开 DSH exports 接入；不得 fork/patch DSH 或 private import。
   - `packages/personal-assistant` 不得 import DSH；`apps/node` 仅通过 `@nano/dsh-integration/client` 通信；不得新增内核 HTTP 服务或第二套 Agent Loop。
2. **多分区路由约束（`apps/node/src/runtime-partitions.ts`）**：
   - 节点按普通 Agent 与 PA 隔离 runtime partition，`RuntimePartitions.resolve` / `validateOrigin` 通过 `agentId` + `sessionId`（或 `rootSessionId`）校验归属。新增 `RuntimeMethod` 与 `RuntimeNotification` 必须携带根 `agentId` 与根 `sessionId`，天然兼容多分区且无需改动 `apps/node`。
3. **主会话 Prompt Cache Prefix 稳定性（`global-agent.md` + `global-mode.ts`）**：
   - `delegate_worker` 工具 schema 与根系统提示词静态段保持跨轮稳定；动态移交状态仅通过 `inbox(check)` / `read_worker` / 唤醒消息进入，不改写系统提示词静态前缀。
4. **出站安全与 PA 隐私底线（`global-agent.md` + `personal-agent.md`）**：
   - 绑定本人 1:1 私聊（Global 本人私聊 / PA 主人 1:1 私聊）免 LLM 审核；Global 群聊与非本人私聊继续走宿主出站审核分类器（绝不因直交打开免审旁路）；PA 含外部成员群 Thread 首版在 `bind` 阶段硬拒绝；PA 专属高危工具（`send_user_message`、`personal_sources`、`agent_creation`、`incident_ref`）绝不下放给 Worker。
5. **离线评测底座同步（`docs/development/change-workflow.md`）**：
   - 全部核心逻辑落在 `GlobalAgent` / `NodeStore` 与 `dsh-integration` 内部，经 `assemblePersonalAssistantRuntime` 共享，不破坏 `tests/contract/test_evaluation_worker_wire.py` 及 `evals/` 离线宿主（`GlobalAgent.tickBackground` 复用已有逻辑时钟 `clockNow`）。

### 可复用能力

- **`packages/dsh-integration/src/local-workers/report-bridge.ts` + `worker-permissions.ts`**：**改（复用扩展）**。已通过每 Worker 私有 Unix Socket + 随机 `key` 承载 `nano-parent`、`nano-computer`、`nano-tools` 三类 stdio MCP 并在 Codex / Claude / Antigravity 三大驱动中统一自动放行（`hostedWorkerMcp` + `identifyHostedAcpTool`）。本次新增 `--thread-mcp` 模式（`nano-thread` 服务器 + `NANO_WORKER_THREAD_KEY`），零新进程、零 HTTP 代理。
- **`packages/dsh-integration/src/local-workers/drivers.ts`**：**用（几乎零改）**。Codex（`turn/steer` / `turn/start` + `thread/resume`）、Claude（`stream-json` `type:'user'` + `--resume`）、Antigravity（`session/prompt` + `session/load`）三驱动均已原生支持运行中插话与空闲续会话，仅需将 `hostedWorkerMcp` 参数扩展支持可选 `thread` MCP 服务器（直交模式下用 `nano-thread` 替换 `nano-parent`）。
- **DSH 公开 `ctx.subagents` API（`@deepseek-ai/dsh-subagent`）**：**用**。`startActivation(..., { delivery: 'caller' })` 原生建立进父级 catalog 的 continuable DSH 子会话且首轮不向父级投递 `subagent-settled`；后续消息经公开 `ctx.subagents.prompt(...)` 唤醒/插话，配合既有 `agent/inbox/inserted` 钩子过滤活跃直交 DSH Worker 正常回合结束的 `subagent-settled`，零侵入 DSH。
- **`packages/personal-assistant/src/tool-references.ts` 与 `GlobalAgent.send` / `downloadAttachment`**：**用 / 轻改**。复用 `splitResolvedTarget` / `joinThreadTarget` 处理 `<chat_id>:<8位短消息id>` 与规范 ID 双向映射，复用 `prepareLocalAttachments` / `publishMessage` / `downloadAttachment` 完成直交 Worker 的 OpenUI 与图片/文件收发。
- **`packages/personal-assistant/src/builtin-skills.ts` 与 `dsh-integration/src/local-workers/cli-skills.ts`**：**轻改**。`nano-interactive-ui` 已位于 `shared` 分区对所有 Worker 可见，仅需在 `cli-skills.ts` 中将其与 `nano-computer-use` 同置最高优先级 `0`，确保不被 `lark-*` 技能挤出 8 KiB 目录预算。
- **`packages/personal-assistant/src/worker-approvals.ts`**：**用（不改）**。外部 CLI / DSH Worker 触发需人工审批的本地工具操作时，既有独立审批卡链路本就不依赖主 Agent 空闲，直接沿用。

### 相关历史

- [feat-617](../archive/feat-617-agent-interactive-responses/spec.md) & [bugfix-699](../archive/bugfix-699-openui-native-visuals/incident.md)：确立 OpenUI 交互式回复降低理解负担、无损呈现复杂信息的初心；本 unit 让掌握一手事实的直交 Worker 直接交付 OpenUI，消除中转压缩退化。
- [feat-882](../archive/feat-882-delegation-discipline-and-worker-computer-use/spec.md)：确立 Global/PA 一级 Worker 端到端负责与 `delegate_worker` / `read_worker` 边界；本 unit 在此基础上增加可选的 Thread 直交协作模式，保持普通后台 Worker 完全向后兼容。
- [feat-902](../archive/feat-902-pa-owner-principal-boundary/spec.md)：确立 PA 唯一主人委托边界与纯主人私有域免审 / 外部群严格出站披露审查；本 unit 首版将 PA 直交收敛在主人 1:1 私聊 Thread，确保安全边界零退化。

---

## 架构总览

改动沿 Nano 既有的双进程边界分层：权威路由表、入站拦截、停词/超时护栏与出站落库归 `packages/personal-assistant`（Node 侧）；Worker 生命周期、直交工具注册（DSH 本地工具 + 外部 CLI `nano-thread` MCP）与出站分类审批归 `packages/dsh-integration`（Runtime 子进程侧）；跨进程全部通过 `packages/product-contracts` 的强类型 stdio JSON-RPC 闭环。

```mermaid
flowchart LR
  subgraph IM["IM / Channels (Web / Desktop / iOS 既有 UI)"]
    User["人类 / 群成员"]
    Relay["IM Relay"]
  end

  subgraph Node["apps/node + packages/personal-assistant"]
    GA["GlobalAgent (入站路由 / 写锁 / 2m 兜底 / 停词)"]
    TDS["ThreadDelegationStore (SQLite: thread_delegations + pending_messages)"]
    Inbox["InboxStore (主 Agent 未读 / delegated_threads)"]
    PA["PersonalAssistant (PA 边界校验)"]
  end

  subgraph DSH["packages/dsh-integration (Runtime 子进程)"]
    Root["Global / PA 主 Agent (delegate_worker / read_worker / send_message)"]
    LW["LocalWorkers (DSH + Codex / Claude / Antigravity)"]
    Bridge["report-bridge.ts (私有 Unix Socket MCP: nano-thread)"]
    App["NanoApproval (群聊出站分类 / 主人私聊免审)"]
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
  App -- "通过后转发 product.call" --> GA
```

**Before vs After**：
- **Before**：所有 Thread 消息全部进主 Agent `InboxStore` → 主 Agent 二次总结下发后台 Worker → Worker 完成后汇报主 Agent → 主 Agent 二次压缩改写/重画卡片再发回 Thread；主 Agent 单窗膨胀，两跳有损。
- **After**：主 Agent 对长周期专项 Thread 调用 `delegate_worker(action="start", ..., thread_target="<chat>:<root>")` 后，`GlobalAgent` 将该 Thread 后续消息直投给该 Worker（不进主 Agent 未读），锁定主 Agent 对该 Thread 的普通写入；Worker 通过宿主锁死 `thread_target` 的 4 个工具直接读/回该 Thread（含完整文字、OpenUI 卡片、图片/文件），通过 `parent_report` 静默同步 1 行进展或按需求助/上抛越界需求，收尾时通过 `thread_handback` 交还并反哺 `worth_remembering`；用户随时可用显式停词/`/stop` 立刻叫停归还，2 分钟未回复自动回弹主 Agent 补答一次。

---

## 关键决策

### 1. 权威路由状态持久化在 `NodeStore`（`packages/personal-assistant`），采用「1 Worker ↔ 至多 1 条活跃 Thread」映射

- **理由**：`GlobalAgent` 持有所有入站 Relay 入口（`receiveAdmitted` / `ingestAdmitted`）、`InboxStore`、`ToolReferences` 短引用表以及出站 `send_message` 入口，将 `thread_delegations` 与 `thread_delegation_pending_messages` 放在同一 SQLite 数据库中可在单个写事务内保证路由状态、未答消息队列与主 Agent Inbox 原子一致；「1 Worker ↔ 至多 1 条活跃 Thread」契合 Nano 既有「一完整事项交单一 Worker」契约，使 Worker 侧 `thread_read` / `thread_reply` **完全无需传入 `target` 参数**，从接口层消灭串话题/越权发往其他聊天的可能。
- **拒绝备选**：
  - 将移交表放在 `dsh-integration` 的 `LocalWorkers` 域存储：会导致每次入站消息都要跨进程 RPC 查询才能决定是否进 Inbox，重启恢复时易与 `InboxStore` 状态分裂。
  - 允许多对一（1 Worker 同时持有多个 Thread，效仿 Raft 最多 5+5）：需在 Worker 工具里暴露 `target` 参数并做多会话防串扰提示，显著增加复杂度却不匹配 Nano「一个专项开一个 Worker」的定位。
- **风险**：节点重启后若 `dsh-integration` 子进程已重开，旧绑定若不主动释放会导致消息黑洞；缓解见决策 5（节点冷恢复统一释放活跃移交并按序回流未答消息）。

### 2. 复用既有 `delegate_worker` + `report-bridge.ts` 私有 Socket MCP 桥，不另造新工具簇或本地 HTTP 服务

- **理由**：
  - 主 Agent 侧仅给 `delegate_worker` 增加可选 `thread_target`（用于 `start`）与 `action="undelegate"`（收回 Thread 但不强杀 Worker，可继续后台运行或按需 `stop`），保持工具数量不膨胀、不破坏 Prompt Cache Prefix。
  - 外部 CLI Worker 侧直接复用 `report-bridge.ts` 的私有 Unix Socket 通道，新增 `--thread-mcp` 模式（服务名 `nano-thread`，携带随机 `NANO_WORKER_THREAD_KEY` 鉴权）并接入 `hostedWorkerMcp` + `identifyHostedAcpTool`，在 Codex / Claude / Antigravity 三大 CLI 上零配置自动授权放行；DSH Worker 在自身 `agent.ctx` 注册同名同 schema 的 4 个本地工具。两类运行时语义 100% 对齐，严守 `AGENTS.md` 不增内核 HTTP 服务的红线。
  - 当 Worker 处于 Thread 直交模式时，外部 CLI 用 `nano-thread` **替代** `nano-parent`（避免同时存在 `nano-parent:send_message` 与 `nano-thread:parent_report` 导致模型选错工具）；DSH 直交 Worker 同样使用 `parent_report` / `thread_handback` 与主 Agent 协作，并在普通回合结束时屏蔽对主 Agent 的无效 `subagent-settled` 唤醒。
- **拒绝备选**：
  - 新增独立的 `thread_delegate` / `thread_reclaim` 顶级主 Agent 工具：增加主 Agent 工具定义体积，并割裂 `delegate_worker` 的生命周期管理。
  - 给外部 CLI 暴露一个外部 `nano-thread` CLI 可执行文件 + 本地 HTTP Proxy（Raft 做法）：违反 Nano 不新增内核 HTTP 服务的红线，且跨 Windows/macOS/Linux PATH 与审批规则更脆弱。
- **风险**：若外部 CLI Worker 在 `undelegate` 后被主 Agent 继续 `delegate_worker(action="send")` 作为普通后台 Worker 使用，其旧 MCP 会话仍挂着 `nano-thread`；处理方式：`undelegate` / `thread_handback` 释放绑定后，对活跃外部 CLI 若已空闲则立即关闭进程（下次 `send` 时以普通 `nano-parent` 模式无缝 `--resume` 原 `sessionId`），若正在运行则宿主侧对 `thread_reply` / `thread_read` 立即返回 `thread_not_delegated` 错误，同时仍允许 `parent_report` 转发最后汇报，待回合结束后关闭进程。

### 3. 轻量化 Worker 边界：不注入 `ROLE.md` / `MEMORY.md`，用 4 类结构化信号补齐三节点六条边

- **理由**：用户明确拍板不向 Worker 注入 `ROLE.md` 与 `MEMORY.md`，避免 Worker 角色膨胀成第二个主 Agent、避免旧记忆锚定覆盖当前 Thread 最新需求，并最小化隐私暴露面。三节点（用户 U / 主 Agent M / Worker W）中变弱的 3 条边用最小正交信号精准补齐：
  - 补 `M → W`：启动 Brief 注入任务相关背景 + 运行中缺全局记忆/历史约定时调 `parent_report(kind="needs_parent")` 唤醒主 Agent，主 Agent 查清后经 `delegate_worker(action="send")` 喂回。
  - 补 `W → M`：关键拐点（改方向/拍板/阻塞）调 `parent_report(kind="progress")` 覆盖写入 1 行静默进展（**不唤醒主 Agent**，出现在主 Agent `inbox(check)` 与 `read_worker(summary)` 中）+ 结束调 `thread_handback(summary, worth_remembering)` 强校验附带 `worth_remembering` 反哺长期记忆 + 主 Agent 保留随时 `read_messages(target)` 只读权限。
  - 补 `U → M`：范围外需求调 `parent_report(kind="out_of_scope")` 原话上抛主 Agent + 宿主确定性停词/`/stop` 硬打断 + 2 分钟未回复兜底 + 异常/重启/收回按序回流未答消息 + 主时间线永不移交。
- **拒绝备选**：只读挂载 `MEMORY.md` 摘要并附带多条防越权提示词（复杂度高、易误导 Worker 越界并引入跨群隐私边界问题）。
- **风险**：Worker 可能在重要拐点忘记调用 `parent_report(kind="progress")`；缓解：主 Agent 在主时间线被问起进展时仍可按需 `read_worker(summary)` 或 `read_messages(target)` 只读自查，不会形成信息盲区。

### 4. 安全与审批边界：宿主强制校验移交范围，非本人群聊 `thread_reply` 沿用既有出站分类器

- **理由**：
  - **移交范围硬门禁（`thread_delegation.bind`）**：仅允许 Nano IM Web 话题（`<chat_id>:<root_message_id>`）；硬拒绝主时间线（无 `:root_id`）、外部渠道（`feishu` / `wechat` / `external:*`，不支持 Nano IM Thread）、以及 **PA 模式下任何非主人 1:1 私聊的会话**（`conversation_id !== config.personal.conversationId`，直接拦截 PA 含外部成员群 Thread 与其他会话）。
  - **PA 专属能力零下放**：直交 Worker 永远不获得 `send_user_message`、`personal_sources`、`agent_creation`、`incident_ref` 或 PA 观察源读取能力。
  - **出站审核零旁路**：`thread_reply` 到达 `dsh-integration` 时由 `NanoApproval` 统一把关——目标解析为绑定本人私聊（Global 本人 DM 与 PA 主人 1:1 DM）时 `recipient.kind === 'owner'` 直接放行（零 LLM 延迟）；目标为 Global 群聊或非本人私聊且开启自动审核策略（`policy.enabled && !policy.dangerouslySkipPermissions`）时，复用 `NanoApproval` 的出站消息分类器审核待发载荷与目标受众（拒绝时将明确理由返回给 Worker 供其调整或 `parent_report`，不弹出阻塞式交互审批卡，与既有 Global `send_message` 契约一致）。
  - **工具权限审批零退化**：Worker 执行本地命令/文件越权/插件/电脑操作仍走既有 `WorkerApprovals` 独立审批卡链路，完全不依赖主 Agent 空闲。
- **拒绝备选**：让 Global 群聊 `thread_reply` 完全绕过 `NanoApproval` 分类器（会违反 `global-agent.md`「仅绑定本人私聊免 LLM 审核，群聊必须审核」的长期契约）。
- **风险**：Global 群聊开启自动审核时，外部 CLI Worker 的 `thread_reply` 审核上下文需独立于根会话构建；缓解：宿主将 `dispatchCtx`（原始任务授权摘要）+ 当前被移交 Thread 最近消息窗口 + `messageContext`（真实群受众）+ 待发 `thread_reply` 完整载荷交给分类器，确保准确放行正常协作回复、精准拦截越界泄密。

### 5. 确定性护栏沿用 Raft 模式：停词/`/stop` 精准硬打断、2 分钟单次补答回弹、异常与重启保序回流

- **理由**：
  - **显式停词与 `/stop`**：人类在被移交 Thread 内发送 `/stop` 或显式停词（英文 `stop` / `cancel` / `never mind` / `nevermind` / `abort`；中文 `停` / `停下` / `先停` / `先停一下` / `别做了` / `不用了` / `算了` / `取消`；去除前导 `@mention` 后须独立成句或紧跟断句标点 `[，。！!,.；;：:\n]`，绝不误伤 `stop the build?` / `不要停` / `别停` / `为什么停了？`），`GlobalAgent` 立即解除移交、向 `dsh-integration` 发 `worker.thread.stop` 中止该 Worker 当前回合（**不影响主 Agent 自身正在做的其他任务**），并按原始顺序将未答消息 + 本条停词消息回流主 Agent Inbox 且唤醒主 Agent。
  - **2 分钟未回复兜底（`120_000 ms`）**：每条投递给直交 Worker 的人类非停词消息持久化写入 `thread_delegation_pending_messages`。当 Worker 在该 Thread 成功调用 `thread_reply`（或 `thread_handback`）时，原子核销当前时间点之前的所有未答消息。若 `clockNow() - received_at >= 120_000` 且尚未核销且未曾回弹（`fallback_sent_at IS NULL`），`GlobalAgent.tickBackground` / 定时器自动触发**每条消息至多一次**回弹：标记 `fallback_sent_at`、为该移交记录开放 1 个主 Agent 临时补答名额（`fallback_reply_budget += 1`）、将该消息及超时说明投递到主 Agent Inbox 并唤醒主 Agent，同时向 Worker 下发 `worker.thread.deliver(mode="fallback_notice")` 告知主 Agent 已代为补答该条 `message_id`、Worker 勿重复回答。
  - **异常退出 / 节点重启 / 主动收回保序回流**：Worker 进程异常失败或被意外中断时，`LocalWorkers` 发出 `worker.thread.terminated` 通知；节点冷重启执行 `GlobalAgent.recover` 时自动清理所有残留活跃 `thread_delegations`；主 Agent 调用 `delegate_worker(action="undelegate"|"stop")` 时同步解除移交。以上全部路径共用同一套 `releaseAndReplay` 原子过程：将所有 `answered_at IS NULL AND fallback_sent_at IS NULL` 的人类消息按 `seq ASC` 回流至主 Agent `InboxStore` 并触发唤醒，零消息丢失。
- **拒绝备选**：重启后尝试把旧活跃移交静默重绑回冷会话（冷重启后外部 CLI 进程已死、用户可能已在等回复，静默维持移交会导致用户消息掉进冷队列超时；统一交还主 Agent 并告知原 `worker_id` 仍可按需续派最稳妥且符合 `spec.md`）。
- **风险**：2 分钟兜底时若 Worker 恰好在 119.9 秒并发发出 `thread_reply`，可能产生短暂竞态；缓解：在 `GlobalAgent` 单进程 SQLite 事务内序列化 `settlePendingOnReply` 与 `triggerFallbackForDueMessages`，谁先提交事务谁赢；若 `thread_reply` 先提交则 `answered_at` 已置位，兜底不再触发；若兜底先提交则 `fallback_notice` 通知 Worker 且不重复回弹。

### 6. 群聊 Thread 自动跟进 + 媒体附件直通 + OpenUI 技能优先保障

- **理由**：
  - **群聊自动跟进**：IM 仅对已关注（followed）的群聊 Thread 推送未 `@mention` 的后续回复。在 `thread_delegation.bind` 成功绑定群聊 Thread 时，宿主同步向 IM 发送 `conversation.query(action="thread_follow")`，确保群内多人无需每句都 `@Agent` 即可持续直达 Worker。
  - **入站媒体与附件直通**：`GlobalAgent` 转发人类消息给直交 Worker 前，自动调用既有 `downloadAttachment` 将消息中的图片与普通文件下载到本机托管目录，将 `local_path`、`file_name`、`content_type` 写入直投消息文本（对 DSH Worker 的光栅图片同时内联 `image` content block）；历史消息附件则通过 `thread_read(download_attachment_id=...)` 严格校验归属当前 `thread_target` 后下载，使 DSH 与三大外部 CLI Worker 均可直接看图读文件。
  - **OpenUI 优先不被截断**：在 `cli-skills.ts` 中当 `config.features?.intelligent_ui !== false` 时将 `nano-interactive-ui` 设为最高优先级 `0`（与 `nano-computer-use` 并列），并在直交 Worker 指令及 `features/intelligent-ui.ts` 中明确指示其直接通过 `thread_reply(interactive={ source })` 交付交互卡片。
- **拒绝备选**：让直交 Worker 调用全局 `download_attachment`（会暴露跨会话附件访问面，破坏最小作用域原则）。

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
  end_reason TEXT,                      -- 'handback' | 'undelegate' | 'stop_command' | 'stop_word' | 'worker_failed' | 'worker_interrupted' | 'node_restart'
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

### 2. 跨进程 RPC 契约增量（`packages/product-contracts/src/runtime-*.ts`）

#### A. `node -> runtime` 新增方法（`runtime-rpc.ts`，均携带 `agentId` + `sessionId` 供 `RuntimePartitions` 路由）

| 方法 | 输入 | 返回 | 语义 |
|---|---|---|---|
| `worker.thread.deliver` | `{ agentId, sessionId, workerId, threadTarget, messageId, mode: 'user_message' \| 'fallback_notice', text, images?: Array<{ mediaType, data, name? }> }` | `{ delivered: boolean, state: WorkerState }` | 将入站 Thread 消息（或 2 分钟回弹去重提示）直投给活跃/空闲直交 Worker（DSH 经 `ctx.subagents.prompt`，CLI 经 `LocalWorkers` 唤醒或插话） |
| `worker.thread.stop` | `{ agentId, sessionId, workerId, reason: 'stop_word' \| 'stop_command' \| 'undelegate' }` | `{ stopped: boolean, state: WorkerState }` | 立即中止直交 Worker 当前回合（停词/`/stop` 场景），并清除其在 `LocalWorkers` 内存/存储中的 `threadTarget` 绑定 |
| `worker.thread.release` | `{ agentId, sessionId, workerId, reason: string }` | `{ released: true }` | 仅解除 `LocalWorkers` 侧该 Worker 的 Thread 绑定而不强杀运行中回合（`undelegate` / 节点恢复清理场景）；空闲 CLI 立即关闭以便下次以 `nano-parent` 恢复 |

#### B. `runtime -> node` 新增通知（`runtime-notification.ts`）

| 通知 | 载荷 | 语义 |
|---|---|---|
| `worker.thread.terminated` | `{ agentId, sessionId, workerId, threadTarget, state: 'failed' \| 'interrupted', reason: string }` | 直交 Worker 意外失败或异常中断且仍持有 Thread 时发出；`GlobalAgent` 收到后触发 `releaseAndReplay` 归还主 Agent |

#### C. `runtime -> node` 新增 `product.call` 方法（`runtime-product-call.ts`）

| 方法 | 调用身份校验 | 参数 | 语义 |
|---|---|---|---|
| `thread_delegation.bind` | 仅根主 Agent（`sessionId === rootSessionId`） | `{ worker_id, label, runtime, thread_target }` | 校验 `thread_target` 合法性与范围（拒绝主时间线、外部渠道、PA 非主人 1:1 私聊、重复移交），群聊自动 `thread_follow`，持久化写入 `thread_delegations`，返回规范与短引用 `thread_target`、会话名称与类型 |
| `thread_delegation.undelegate` | 仅根主 Agent（`sessionId === rootSessionId`） | `{ worker_id, reason?: string }` | 解除指定 Worker 的活跃移交、按序回流未答消息，返回 `{ ok, released, thread_target?, replayed_count }` |
| `worker.thread.read` | 仅持有活跃移交的直交 Worker（宿主以 `worker_id` 反查 `thread_delegations`，拒绝外部伪造目标） | `{ worker_id, before?, after?, around_message_id?, message_id?, cursor?, limit?, download_attachment_id? }` | 只读查询绑定 Thread 历史（强制锁定 `target = binding.thread_target`），或校验 `download_attachment_id` 属于该 Thread 后下载至本地返回 `local_path` |
| `worker.thread.reply` | 仅持有活跃移交的直交 Worker（已过 `NanoApproval` 检查） | `{ worker_id, text?, interactive?, local_images?, local_files?, reply_to_message_id? }` | 强制锁定 `target = binding.thread_target` 走既定 `publishMessage` / `prepareLocalAttachments` 投递；成功后原子核销该 Thread `<= now` 的所有 `thread_delegation_pending_messages.answered_at`，返回 `{ status: 'sent', message_id, thread_target }` |
| `worker.thread.report` | 仅持有活跃移交的直交 Worker | `{ worker_id, kind: 'progress' \| 'needs_parent' \| 'out_of_scope' \| 'needs_decision', message }` | `progress` 仅更新 `thread_delegations.progress_summary` 与 `progress_updated_at`（静默不唤醒主 Agent）；其余 3 类持久化记录并经既有 Worker 唤醒通路唤醒主 Agent |
| `worker.thread.handback` | 仅持有活跃移交的直交 Worker | `{ worker_id, status: 'done' \| 'waiting', summary, worth_remembering }` | 校验 `summary` 与 `worth_remembering` 均非空；原子解除移交、核销/处理待答队列，向主 Agent 投递单条结构化交还回报（附 `summary`、`worth_remembering` 及累计轮次/Token 用量） |

> **DSH Worker vs 外部 CLI Worker 调用同一套 `product.call`**：
> - DSH Worker 的 4 个本地工具调用 `ctx.nanoProduct.call('worker.thread.*', { worker_id: exec.agent.id, ... })`（`ProductBridge` 仅对 `worker.thread.*` 放行 `exec.agent.id` 对应的直交 Worker，继续硬拦截所有其他主 Agent 专属 `product.call`）。
> - 外部 CLI Worker 通过 `nano-thread` MCP 调用 `report-bridge.ts` → `LocalWorkers` 回调 → 以 `worker_id: row.workerId` 经 `NanoApproval`（针对 `thread_reply`）+ `ctx.nanoProduct.call('worker.thread.*', ...)` 发给 `GlobalAgent`。

### 3. 主流程时序图（派发 → 直连对齐 → 求助/进展 → 停词或交还）

```mermaid
sequenceDiagram
  autonumber
  actor U as 用户 (Thread)
  participant GA as GlobalAgent + Store (Node)
  participant M as 主 Agent (Root)
  participant LW as LocalWorkers + Bridge (DSH)
  participant W as 直交 Worker (DSH / CLI)

  U->>GA: 主时间线或 Thread 提出复杂专项
  GA->>M: 常规 Inbox 唤醒
  M->>LW: delegate_worker(start, label, message, thread_target)
  LW->>GA: product.call(thread_delegation.bind)
  GA-->>LW: 校验通过 + 自动 follow 群 Thread + 落库 active
  LW->>W: 启动 Worker (挂载 4 个 Thread 工具, 无 ROLE/MEMORY)
  W->>GA: worker.thread.reply (直接给出人话/OpenUI/附件)
  GA-->>U: 以同一 Agent 身份直达 Thread

  U->>GA: Thread 内连续追问 / 发图
  GA->>GA: 命中 active 移交 -> 非停词 -> 记录 pending + 启 2m 计时 + 下载附件
  GA->>LW: RPC worker.thread.deliver(user_message)
  LW->>W: 直投原话 + 附件路径/图片 (不唤醒 M)

  opt 缺全局记忆 / 范围外 / 关键拐点
    W->>GA: worker.thread.report(progress)
    Note over GA: 静默更新 1 行 progress，不唤醒 M
    W->>GA: worker.thread.report(needs_parent / out_of_scope)
    GA->>M: 唤醒 M 补充背景或承接新事项
    M->>LW: delegate_worker(send, worker_id, 补充信息)
    LW->>W: 喂回背景
  end

  alt 正常收尾交还
    W->>GA: worker.thread.handback(summary, worth_remembering)
    GA->>GA: 原子解除移交 -> 通知 M 摘要与 worth_remembering
  else 用户发显式停词或 /stop
    U->>GA: "停" / "stop" / "/stop"
    GA->>GA: 原子解除移交
    GA->>LW: RPC worker.thread.stop
    LW->>W: 立即中止当前回合
    GA->>M: 按序回流未答消息 + 停词消息并唤醒 M
  else 2 分钟未回复兜底
    GA->>GA: pending 满 120s -> fallback_sent_at 置位 + 开放 1 次补答槽
    GA->>M: 投递未答消息 + 超时说明并唤醒 M (允许补答 1 次)
    GA->>LW: RPC worker.thread.deliver(fallback_notice)
    LW->>W: 告知勿重复回复该 message_id
  end
```

### 4. 模型可见 Context 设计（Consumer / Lifecycle / Before-After / Interactions / Validation）

本变更直接改变 **主 Agent（Global / PA Root）** 与 **直交一级 Worker（DSH / 外部 CLI）** 两类消费者的模型可见上下文，严格按 `docs/development/agent-context-engineering.md` 设计：

#### Consumer 1：Global / PA 主 Agent（Root）
- **来源与所有权**：`global-mode.ts` 静态系统提示词段 + `delegate_worker` / `read_worker` 工具 schema + `InboxStore.check()` / 唤醒消息 + `send_message` 写锁返回。
- **Context Lifecycle**：
  - 静态前缀：仅在 `nano-global-mode` 静态段新增 1 简短段落说明「何时给 `delegate_worker(start)` 传 `thread_target` 直交话题、移交后不可并发 `send_message`、用 `delegate_worker(send)` 响应 `needs_parent`、用 `undelegate`/`stop` 收回」，跨轮完全稳定，不破坏 Prompt Cache Prefix。
  - 动态状态：`inbox(check)` 仅在存在活跃移交时附带 `delegated_threads: [{ target, worker_id, label, progress, updated_at }]`；普通 Thread 讨论不进未读、不产生唤醒噪音；`needs_parent` / `out_of_scope` / `needs_decision` / `handback` / 2 分钟超时回弹 / 停词归还 / 异常退出均以结构化短消息按需进入主上下文。
  - 失效与恢复：交还/收回/停词/重启后，该条目立即从 `delegated_threads` 消失，主 Agent 恢复该 Thread 的正常收发；重启或压缩后可通过 `inbox(check)`、`read_worker(list/summary)` 与 `read_messages(target)` 完整恢复认知。
- **Before / After 示例**：
  - *Before（主 Agent 尝试向移交中 Thread 发言）*：无防并发锁，容易与 Worker 同时往同一 Thread 发消息。
  - *After（主 Agent 尝试向移交中 Thread 发言）*：工具返回 `{ "status": "thread_delegated", "target": "c_abc123:1a2b3c4d", "worker_id": "worker-...", "label": "调研直交架构", "message": "This thread is currently delegated to worker-.... Use delegate_worker(action=\"send\") to pass context to the worker, read_messages to inspect the thread read-only, or delegate_worker(action=\"undelegate\"|\"stop\") to reclaim it first." }`。
  - *After（2 分钟超时回弹进入主 Agent）*：主 Agent 收到明确标注原发送者、原话、`thread_target` 与「本次开放 1 次补答机会，同时已通知 Worker 勿重复回答该条消息；如需长期收回请调用 `delegate_worker(action="undelegate")`」的系统上下文，随后允许 1 次 `send_message(target=<thread_target>)`。
- **Interactions**：
  - 与 PA 边界交互：PA 主提示词明确说明仅可将主人 1:1 私聊内的 Thread 直交 Worker，含外部成员群 Thread 须由主 PA 自行处理；即使模型误传外部群 `thread_target`，宿主 `thread_delegation.bind` 仍确定性拒绝。
  - 与既有 `read_worker` 交互：`read_worker(list/summary)` 展示 `delegated_thread`，主 Agent 在主时间线被问进度时无需打扰 Worker。

#### Consumer 2：Thread 直交 Worker（DSH / Codex / Claude / Antigravity）
- **来源与所有权**：`LocalWorkers`（外部 CLI `instructions` + `cli-skills.ts` + `nano-thread` MCP schema）与 `global-mode.ts` / `features/intelligent-ui.ts`（DSH 直交子会话 `nano-global-child` + `nano-interactive-replies` + 4 个局部工具 schema）。
- **Context Lifecycle**：
  - **刻意排除**：绝不注入主 Agent 的 `ROLE.md`、`MEMORY.md`、其他会话历史或主 Agent 专属工具；避免角色膨胀与旧记忆锚定。
  - **常驻直交指令（精简短段，约 30–40 行）**：明确身份（以同一 Agent 身份直接负责本 Thread 专项任务）、声明助手纯文本输出为私有笔记（对外说话必须用 `thread_reply`）、给出 4 工具用法与 `parent_report` 黄金触发判据（`progress` 仅在改方向/拍板/卡住时发 1 行静默更新；缺全局记忆/历史约定用 `needs_parent`；超出本 Thread 范围的新需求用 `out_of_scope` 原话转告主 Agent；完成或阶段挂起必须调 `thread_handback` 并填写 `worth_remembering`），并在 `intelligent_ui` 开启时指明直接用 `nano-interactive-ui` + `thread_reply(interactive)` 交付完整交互卡片。
  - **入站消息格式（直投给 Worker）**：
    ```text
    [Thread message | id=<short_msg_id> | sender=<display_name> (<human|agent>, <owner|member>) | time=<ISO-with-offset>]
    <verbatim message text>
    [Attachments: file_name (content_type) -> /abs/local/path]  # 仅在有附件时出现
    ```
    保留真实发送者身份（群聊多人清晰区分）与原始时间/附件路径，不夹带内部 relay/cursor/router 噪音字段。
  - **失效与恢复**：Worker 调用 `thread_handback` 或主 Agent 收回后，直交工具失效（调用返回 `thread_not_delegated`），不再向 Thread 发送过期消息。
- **Validation（实现后实测观察点）**：
  - 捕获并亲读真实模型请求（DSH + 至少 1 个外部 CLI，如 Antigravity/Codex）：核对直交 Worker 首次请求中无 `ROLE.md`/`MEMORY.md`、4 个 `nano-thread` 工具 schema 清晰无参数歧义、`nano-interactive-ui` 未被截断；核对多轮用户追问进入 Worker 时发送者与附件路径清晰、不触发主 Agent 无效唤醒；核对 `needs_parent`、`out_of_scope`、`progress`、`thread_handback` 与 2 分钟回弹进入主 Agent 的实际消息正文语义清楚且主 Agent 做出预期动作。

---

## 五端对齐矩阵

| 平台 | 处置方式 | 说明与验证投影 |
|---|---|---|
| `Web` | `shared` | 首版不新增前端专属 Thread 顶栏状态条或停止按钮（`spec.md` Q2）；Web IM 既有 Thread 消息流、OpenUI 卡片渲染、图片/文件附件展示、Work 面板与工具权限审批卡均通过既有协议消费同身份消息，无需前端代码改动。验收投影：M1 Web 真实入口（或隔离 E2E 真实接口 + Web 界面）确认直交回复、OpenUI 与 Work 轨迹正常呈现。 |
| `Desktop (macOS)` | `shared` | 主窗口复用 Web 前端与既有本地 IPC，无原生宿主/托盘/窗口协议变化；沿用 `Web` 共享体验与协议契约。 |
| `Desktop (Windows)` | `shared` | 同上，主窗口复用 Web 前端；Node 侧私有 Unix Socket / Named Pipe 桥复用既有 `report-bridge.ts` 跨平台实现（见 `Node` 行）。 |
| `iOS` | `platform-exempt` | 首版不改动任何客户端协议（`packages/product-contracts` 仅改动 Node↔DSH 内部 `runtime-rpc.ts` / `runtime-product-call.ts` / `runtime-notification.ts`，不触及 IM HTTP/WS 协议与前端代码），也不新增客户端专属状态条 UI；iOS 原生客户端继续按既有 Thread、OpenUI 卡片与审批卡协议消费同一 Agent 身份的消息，无需 Swift 端同步改造。 |
| `Node (macOS / Windows / Linux)` | `native-sync` | 核心变更落点：`packages/product-contracts`（Node↔DSH 内部 RPC）、`packages/personal-assistant`（SQLite 持久化移交表、入站路由、停词与 2 分钟兜底、附件直通、内置 Skill 同步）与 `packages/dsh-integration`（DSH 与 Codex/Claude/Antigravity 直交 Worker 工具与 MCP 桥、审批、OpenUI 技能优先级）。验收投影：M1 单测/集成测试 + `test_runtime_dependency_contract.py` + 隔离真实节点 E2E 验证。 |

---

## 随包内置 Skill 同步

本次变更扩展了 `delegate_worker` 的参数与动作（`thread_target` / `undelegate`）及主/子协作模式，按 `docs/development/change-workflow.md#随包内置-skill-同步` 需同步以下随包内置 Skills：

1. `packages/personal-assistant/assets/skills/nano-ongoing-work/SKILL.md`：补充「长周期多轮对齐事项可通过 `delegate_worker(start, thread_target=...)` 将单条受支持 Thread 直交 Worker 协作（Global 全部 Thread + PA 主人 1:1 私聊 Thread），主 Agent 聚焦主时间线与跨事项协调」；说明普通后台 Worker 与直交 Worker 的选择口径。
2. `packages/personal-assistant/assets/skills/nanoassistant-docs/references/web-im-and-agents.md` 与 `skills-tools-memory.md`：更新 Global / PA 工作模式、话题协作与 `delegate_worker` / `read_worker` 说明，补充停词硬打断与 2 分钟未回复兜底能力。
3. `packages/personal-assistant/assets/skills/nano-interactive-ui/SKILL.md`：由前端目录生成，**不手改生成产物**；仅确保 `cli-skills.ts` 提高其目录优先级使其在外部 CLI Worker 中稳定可见。

---

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| **Group 1：代码契约与 Context 一致性审查** | 1. 路由持久化、双向互斥、停词/`/stop`、2 分钟单次回弹、异常/重启保序回流、PA 范围门禁与非本人群聊出站审核是否零缺陷、严守 `AGENTS.md` 红线且 delta-spec 与实现一致？<br>2. 主 Agent 与直交 Worker（DSH + 外部 CLI）在真实运行时拿到的系统提示、工具 schema、直投消息、附件路径、`nano-interactive-ui` 目录、`needs_parent`/`out_of_scope`/`handback` 回传与同步后的内置 Skill 是否语义清晰、无 `ROLE.md`/`MEMORY.md` 泄露、无无效唤醒且不破坏主会话 Prompt Cache Prefix？ | `change-code-review` + `agent-context-review`（M1 实施完成后合并为同一独立审查编组） | 读取受审 commit diff、delta-specs、受控单元测试/集成测试输出、同步后的内置 Skill 文件，以及隔离运行中落盘的真实请求/轨迹原件（`.dsh-runtime` / `llm_logs` / `global.sqlite3` 定位由 M1 实施者交接） |
| **Group 2：端到端产品旅程验收** | 在真实隔离产品栈（Web IM + 节点 + Global + PA，覆盖 DSH 与至少 1 个外部 CLI 运行时）中，用户能否完整走通：① 私聊开 Thread 直交对齐并收到无损 OpenUI 卡片与附件；② 群聊多人 Thread 直连协作不扰动主时间线；③ 途中 `needs_parent` / `out_of_scope` / `progress` 与 `thread_handback`；④ 停词硬打断、2 分钟未回复兜底与重启回流；⑤ 拒绝移交主时间线与 PA 外部群 Thread 且普通后台 Worker 与审批卡零退化？ | `product-journey-review`（M1 实施完成后独立执行） | 复用 `./scripts/e2e-up.sh --profile daily` 隔离现场（共享 `.e2e-daily.json`、Web 入口与 `.dsh-runtime` 产物），覆盖 Web 真实聊天/OpenUI/Work 面板观测与逻辑时钟/隔离重启验证，所有独立审查完成前不回收现场 |

---

## 契约层增量 (delta-spec)

- **`gateway` (`docs/specs/gateway/global-agent.md`)**：见 [specs/gateway/global-agent.md](specs/gateway/global-agent.md) — 新增 1 条 Requirement（`Global / PA 可选将受支持的话题直交一级 Worker 协作并维持确定性护栏`），并修订 2 条既有 Requirement（`停止命令强制停止实际触达的 Agent` 补充被移交话题内 `/stop` 仅中止该话题 Worker 并归还话题；`Global 主 Agent 专属产品聊天工具` 补充直交期间宿主绑定单话题工具的受控例外，保持普通后台 Worker 与 PA 专属控制边界不变）。
- **`gateway` (`docs/specs/gateway/personal-agent.md`)**：见 [specs/gateway/personal-agent.md](specs/gateway/personal-agent.md) — 修订 `PA 复用完整 Global 执行能力`，明确 PA 首版仅允许将主人 1:1 私聊内的 Thread 直交 Worker，含外部成员群 Thread 须拒绝移交并维持主 PA 统一出站披露审查，且 PA 专属高危控制与长期记忆不下放。
- **`gateway` (`docs/specs/gateway/spec.md`)**：见 [specs/gateway/spec.md](specs/gateway/spec.md) — 更新 `Canonical Areas` 索引中 `Global Agent` 的覆盖摘要与 Requirement 计数（`26` → `27`）。
- **`gateway` (`docs/specs/gateway/agent-capabilities.md` / `routing-delivery.md` / `tool-approval.md`)**：`no spec delta` — 既有工具审批、外部 CLI 技能发现与路由基础保证不变，本 unit 仅在既有 `cli-skills.ts` 优先级排序和 `NanoApproval` 既有群聊审核规则内落地，无新增跨包消费者契约。
- **`im` (`docs/specs/im/`)**：`no spec delta` — 不改动 IM 协议、数据结构或客户端契约。

---

## 风险与回退

1. **风险：外部 CLI（Codex / Claude / Antigravity）各驱动对 `nano-thread` MCP 工具名或审批自动放行格式存在差异**
   - **缓解**：全部经由既有 `hostedWorkerMcp` + `identifyHostedAcpTool` 统一注册与识别（已在 `nano-parent` / `nano-computer` / `nano-tools` 生产验证），并在 M1 单测覆盖三大驱动的配置生成与 ACP 工具识别。
2. **风险：2 分钟未回复回弹与 Worker 刚发出 `thread_reply` 发生并发竞态，导致同一问题被回复两次**
   - **缓解**：`settlePendingOnReply` 与 `claimDueFallbacks` 均在 `NodeStore` SQLite 单事务中执行，且兜底后立刻向 Worker 投递 `fallback_notice(message_id)`；同一 `message_id` 严格受 `fallback_sent_at IS NULL` 约束至多回弹一次。
3. **风险：DSH 续聊恢复（`restoreTarget`）会向父级投递 `subagent-settled`，可能意外高频唤醒主 Agent**
   - **缓解**：在 `dsh-integration/src/index.ts` 的 `agent/inbox/inserted` 钩子中检查 `workers.isThreadDelegated(senderSessionId)`，对活跃直交 DSH Worker 正常回合结算消息立即 `agent.inbox.remove(message.id)`（DSH 空 inbox 零模型步），并在 M1 集成测试显式验证多轮直连期间主 Agent 零唤醒。
4. **风险：停词规则误判正常业务句子（如 `"stop the build?"`、`"不要停"`）**
   - **缓解**：停词匹配采用严格锚定规则（剥离前导 `@mention` 后仅匹配独立停词或停词紧跟断句标点且排除否定前缀与纯问句），并编写完备正反例单测表（覆盖中英文、标点、提及前缀、否定与问句）。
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
- **Group 1（代码 + Context）**：运行受影响包单测/集成测试（`pnpm --filter @nano/product-contracts test`、`pnpm --filter @nano/personal-assistant test`、`pnpm --filter @nano/dsh-integration test`、`pytest tests/contract/test_runtime_dependency_contract.py tests/contract/test_evaluation_worker_wire.py`、`python3 scripts/docs_check.py`），并亲读隔离运行产出的真实模型输入轨迹与 `global.sqlite3` 记录。
- **Group 2（产品旅程）**：通过 `./scripts/e2e-up.sh --profile daily` 提供的 Web 真实聊天入口与隔离节点验证 Global 私聊/群聊 Thread 直交、OpenUI 卡片、Work 面板、PA 主人私聊直交与外部群拒签、停词/`/stop`、2 分钟超时回弹与节点重启回流；逻辑时钟加速验证 2 分钟兜底路径并配合至少一次真实端到端对话观察。

**验收前置**：
- 本机可用至少 1 个受支持外部 CLI 运行时（如 `antigravity`、`codex` 或 `claude`，可通过 `python3 scripts/dev_host.py check` 核验）与有效 LLM 模型配置（遵循 `--profile daily` 固定日常验收模板）；无额外外部付费账号或硬件前置。

---

## Milestones

采用默认单 Milestone `M1`：本需求的协议契约、Node 侧持久路由与护栏、DSH/CLI Worker 直交桥接及内置 Skill 紧耦合在同一条端到端直交链路上，不可横切拆分，单 M1 交付完整可验证闭环。

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| `M1` | Global / PA Thread 直交 Worker 协作完整闭环 | 无 | `P0` | `packages/product-contracts/src/{runtime-rpc,runtime-product-call,runtime-notification}.ts`；`packages/personal-assistant/src/{store,thread-delegations,global-agent,inbox,tool-references,personal-assistant}.ts`；`packages/dsh-integration/src/{global-mode,agent-config,capabilities,index,product-bridge}.ts`、`features/intelligent-ui.ts`、`policy/approval.ts`、`local-workers/{manager,report-bridge,worker-permissions,drivers,cli-skills,inspector}.ts`；`packages/personal-assistant/assets/skills/{nano-ongoing-work,nanoassistant-docs}/`；对应单元/集成测试与 delta-specs | **`[reviewer]`**：1. Global 私聊与群聊 Thread、PA 主人 1:1 私聊 Thread 均可直交 Worker（覆盖 DSH 与外部 CLI），用户多轮追问与图片/文件直达 Worker，Worker 直接在 Thread 内输出完整文字、可渲染 OpenUI 卡片与附件，主时间线互不阻塞、群聊保留真实发送者身份，且普通讨论期间主 Agent 零无效唤醒；2. 主时间线与 PA 含外部成员群 Thread 移交被明确拒绝，普通后台 Worker 行为与既有 Work 面板/审批卡零退化；3. 移交期间主 Agent 并发 `send_message` 被拒（保留只读与 `undelegate`/`stop`）；Worker 不含 `ROLE.md`/`MEMORY.md`，`progress` 静默更新、`needs_parent` / `out_of_scope` 及时唤醒主 Agent、`thread_handback` 归还控制权并附 `worth_remembering`；4. 显式停词与 `/stop` 立即中止该 Worker 并归还 Thread（正常问句不误触发、主 Agent 其他工作不受影响）；2 分钟未回复人类消息自动回弹主 Agent 补答 1 次且通知 Worker 不重复答；Worker 异常退出、节点重启与主 Agent 收回均按原顺序回流未答消息不丢话；5. 实读真实模型请求轨迹确认主 Agent 与直交 Worker 的 Context 语义清晰、无记忆泄露、`nano-interactive-ui` 未被截断且内置 Skill 与实现一致。<br>**`[worker]`**：1. 全部受影响包 `typecheck` / `build` / 单元测试与集成测试全绿（含停词正反例表、2 分钟逻辑时钟单次回弹、并发写锁竞态、DSH 与三大外部 CLI MCP 配置/识别、PA 范围门禁与群聊出站审核、异常退出与重启保序回流）；2. `pytest tests/contract/test_runtime_dependency_contract.py tests/contract/test_evaluation_worker_wire.py`、`python3 scripts/docs_check.py` 与 `python3 scripts/check_platform_parity.py --base-ref origin/develop` 全绿；3. 留存隔离 E2E 验证现场、真实模型请求/轨迹原件定位与脱敏摘要供独立审查者核验。 |
