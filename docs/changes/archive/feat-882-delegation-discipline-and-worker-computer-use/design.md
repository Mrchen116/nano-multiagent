# feat-882: 主 Agent 与 Worker 协作闭环纪律及电脑操作零开关自动授权 — 技术方案

> 对齐: [spec.md](spec.md)

## Changelog

- 2026-12-07 (M1): 将《五端对齐矩阵》中 `Node (macOS / Windows / Linux)` 的处置方式由 `native-sync` 修正为 `shared`（Node 通过共享内嵌包 `@nano/dsh-integration` 与 `@nano/personal-assistant` 继承全部运行时与内置 Skill 变更，不修改 `apps/node/` 外壳）— 详见 `review.md` `F-G1-01`。

## 现状分析

### 涉及范围

- **电脑操作宿主与席位管理 (`packages/dsh-integration/src/computer/host.ts`)**：
  - 当前 `ComputerHost.bindWorker(root, id, ref, signal)` 强依赖显式 `ref` 字符串，经 `original(root, ref, signal)` 在当前轮次查找**唯一**匹配的直接主人消息或已消费 Inbox 消息（`L201` 要求 `if (!block || !ref) continue`，`L225` 要求 `matches.size === 1`）；根主 Agent（`single_thread` 与 Global root）直接调用 `computer_use` 同样经 `L328` 调用 `original(ownerRoot, args.request_ref, signal)`；
  - `L255` 拒绝为已存在活跃席位的 `workerId` 重复调用 `bindWorker`，`L262` 以 `s.root === root && s.request?.id === request.id` 拒绝同一主人消息派生出第二个持有席位的 Worker；
  - `L322` 的 `seat.busy` 仅做单席位自身互斥，同一运行时宿主分区内不同活跃席位（`roots` 与 `workers`）并发调用 `browser` / `desktop` 时缺少跨席位串行/防抢占保护；
  - `L41-44` 注册的 `computer_use` 工具 schema 中 `request_ref` 描述未说明 delegated worker 应省略该参数；
  - `L88-94` 中 `agent/disposed` 会对任何被销毁的 `Agent` 触发，`tools/result` 释放 `this.prepared` 与 `seat.busy`，而 `prepare()` 成功后若审批阶段直接返回 `deny`/`cancel` 或抛出异常，需要幂等释放以防宿主锁泄漏。
- **主 Agent 派工工具、静态提示词与 DSH 子代理引导 (`packages/dsh-integration/src/global-mode.ts`、`packages/dsh-integration/src/agent-config.ts`)**：
  - `global-mode.ts:38, 41-42, 73, 84, 103, 107` 在 `delegate_worker` 上按 `config.computerUse` 动态拼装 `computer_request_ref` 参数，`agent-config.ts:265-278` 在 `computerUse` 切换时卸载并重建 `delegation` 插件（同时破坏主会话工具声明 Prompt Cache Prefix）；
  - `global-mode.ts:114-142` 的 `nano-global-mode` 静态段面向普通 Global 与 PA 共用（`config.personal` 创建期不可变），当前存在四处根因缺口：① `L129` 仅提及“不能查产品聊天、读 Inbox 或发公开消息”，未列出 `feat-880` 已硬隔离的完整主 Agent 专属工具范围（正式记忆与 `ROLE.md`、`events`、`propose_event_source`、`plugin_manager`、`workflow`、`task_graph`、`schedule_*`、`delegate_worker`、`read_worker`，以及仅 PA 拥有的 `send_user_message`、`personal_sources`、`agent_creation`），也未建立“先在主会话取证、再带料派工”纪律；② `L137` 仅写“子 Agent 只向你汇报且不能互相通信”，未点明单个一级 Worker 可自行组织自身内部子执行者完成独立复核/并行调研；③ `L139` 含易误导表述 `"a separately requested deliverable gets its own executor, even on the same topic"` 与 `"Review returned outcomes or artifacts... send concrete gaps back with evidence"`，未禁止主会话为已派发事项加载执行/审查流程 Skill、拆作者/审阅双一级 Worker 或逐行微管理设计稿/源码；
  - `global-mode.ts:398-402` 的 DSH 一级 Worker 引导（`completeTaskOwner`）已确立通用端到端负责原则，仅需简短明确可自行组织内部子执行者完成独立复核、不将流程步骤甩回父级另起 Worker。
- **Worker 生命周期与外部 CLI 指令 (`packages/dsh-integration/src/local-workers/manager.ts`、`packages/dsh-integration/src/local-workers/policy.ts`)**：
  - `policy.ts:376` 的 `resolveWorkerDispatch` 签名仍含未使用的 `computerRequestRef?: string`；
  - `manager.ts:216-226` 与 `index.ts:187-189` 显示 DSH Worker 每轮结束会触发 `subagent/end` 并随后销毁内存子会话（`agent/disposed`），外部 CLI Worker 在 `onEnd`（`L1058-1065`）空闲自动 `close()` 也会释放活跃 `Seat`；
  - `manager.ts:578, 623-626, 646, 811, 815-826, 851-859, 1099-1113, 1141` 在 `send` 前无条件销毁旧席位（`L1109` / `L857`），且在外部 CLI 处于 `running`/`starting` 且 `!live.hasComputer` 时直接 `throw` 阻断 `send`（`L816-818`）；
  - `manager.ts:150-151` 的外部 CLI `instructions` 明显弱于 `global-mode.ts:398-402` 的 DSH `completeTaskOwner` 引导，缺少“端到端拥有完整委派事项、遵循项目规范、自行执行核验并按需组织自身原生子执行者、处理常规决策与可恢复问题、区分原话/约束/待验证线索并如实汇报成果与缺口”的通用职责声明。
- **审批释放闭环 (`packages/dsh-integration/src/policy/approval.ts`)**：
  - `approval.ts:176-180, 205-220` 在 `tools/pre-execute` 中先调用 `this.ctx.nanoComputer.prepare(exec)`，随后 `review()` 可能返回 `allow`、`ask`（`single_thread` 人工审批卡，等待用户决议后由 DSH 调用 `execute()`）、`deny` 或 `cancel`，或抛出异常。仅 `deny`/`cancel`/异常路径需立即释放 `prepared` 与表面锁，`ask` 路径必须保留至 `tools/result` 或信号中止。
- **随包内置 Skills (`packages/personal-assistant/assets/skills/`)**：
  - `nano-ongoing-work/SKILL.md`（`L12, L14-15`）：仍包含 `pass the original owner message ID via computer_request_ref on start or send` 旧指引，且未补齐单 Worker 完整闭环、不在主会话加载执行/审查流程 Skill 及先取证再派工纪律；
  - `cua-driver/NANO.md`（`L14`）：仍写 `When delegating computer work, bind the worker to the applicable original request.`；
  - `nanoassistant-docs/references/skills-tools-memory.md`（`L35`）：仍写“按单次委派授权的 `computer_use`”，且主 Agent 专属列表未补齐 `task_graph` 与 `schedule_*`。

### 既有约束

- **架构红线（[SPEC.md](../../../../SPEC.md)）**：主执行运行时仅经 `@deepseek-ai/*` 公开 exports 接入，不 fork/patch DSH；PA/Channels/IM 不 import DSH；不新增内核 HTTP 服务。
- **运行分区拓扑事实（`apps/node/src/runtime-partitions.ts`）**：同一节点上的 PA 与普通独立 Agent 运行在各自独立的 DSH 子进程分区（`RuntimePartition`），各自持有进程内 `ComputerHost` 实例；本 unit 不改造 `apps/node` 跨进程 IPC，因此进程内表面互斥锁的作用域为**同一运行时宿主分区内（含同一主 Agent 派出的全部并发 Worker 与根席位）**。
- **安全与消费者隔离底线（[spec.md](spec.md)、`docs/specs/gateway/agent-capabilities.md`）**：
  - `delegate_worker` 保持零能力开关参数，不新增任务级只读/可写档位，不向 Worker 开放主 Agent 专属工具；
  - 开启 `computer_use` 不放宽主人授权边界：外部事件、无人值守定时/心跳/主动巡检及非主人发言必须 fail-closed 拦截且不触碰主人桌面或浏览器；系统剪贴板一次读取（`computer.claim`）、显式隔离模式与同会话多窗口消歧保持不变；
  - PA 专属工具说明（`send_user_message`、`personal_sources`、`agent_creation`）绝不注入普通非 PA Global Agent 的系统提示词；Nano 自有固定指导保持英文。
- **Prompt 通用性与缓存前缀稳定性**：
  - 严禁向 Worker 写入针对单一沙箱报错或单一工具的特化补丁文案；
  - `delegate_worker` 工具 schema 与 `nano-global-mode` 静态段保持跨轮稳定，不因 `computer_use` 开关或每轮动态值抖动破坏 Prompt Cache Prefix。

### 可复用能力

- **`ComputerHost` + `inbox.computerRequest` + `computerOwnerText`（`packages/dsh-integration/src/computer/host.ts`、`packages/personal-assistant/src/inbox.ts`、`computer-source.ts`）**：**直接复用**。PA 侧 `computer.request`（已按同一 `target` 聚合历史 `ownerContext`）与 `computer.claim` RPC 契约无需改动，继续作为主人身份、撤销检查（`scope_cancelled`）与同会话 `ownerContext` 合并的唯一权威来源；保留根直调 `original(root, ref, signal)` 契约不变，另抽 Worker 专用的自动授权解析方法。
- **`NanoApproval` 轮次来源判定（`packages/dsh-integration/src/policy/approval.ts:135-151, 260-291`）**：**复用同一套 `external_event` / `unattended` / `isHumanSource` 来源判定口径**，确保 `ComputerHost` 的 fail-closed 规则与 `WorkerDispatchContext` 完全一致。
- **`ToolSelection.refresh` 与 `hasWorkerSeat`（`packages/dsh-integration/src/capabilities.ts:143`）**：**直接复用**。DSH Worker 的 `computer_use` 工具可见性继续由 `nanoComputer.hasWorkerSeat(agent.id)` 驱动，无需修改 `capabilities.ts` 工具过滤公式。
- **`LocalWorkers.activate` 空闲重连逻辑（`packages/dsh-integration/src/local-workers/manager.ts:815-826`）**：**改造复用**。仅在外部 CLI 空闲且获得新电脑席位时关闭并按原 `sessionId` 重开挂载 `nano-computer` MCP；处于 `running`/`starting` 且 `!live.hasComputer` 时不再抛错阻断普通跟进 `send`。

### 相关历史

- `docs/changes/archive/feat-880-agent-home-and-worker-parity/`：完成了 `agentHome` 三平面解耦、DSH 与外部 CLI Worker 能力对称（含 DSH `computer_use` 单次审批链与 `MAIN_AGENT_EXCLUSIVE_TOOLS` 硬隔离），并显式将“主 Agent 派工闭环纪律”与“Worker 能力参数模型”留待本 unit 收口。

## 架构总览

本设计在**不改动协议层（`packages/product-contracts`）、`apps/node` 跨进程拓扑和 PA 侧 RPC 语义**的前提下，在 `packages/dsh-integration` 与随包内置 Skills 内收口两条核心链路：

1. **零开关 `computer_use` 自动授权与分区内并发互斥链路**：移除 `delegate_worker` 的 `computer_request_ref`，由 `ComputerHost` 承担 Worker 席位的自动解析、原地刷新、fail-closed 降权、跨轮内部唤醒 `workerAuth(epoch)` 延续与同运行时分区按表面（`browser` / `desktop`）的 FIFO 串行互斥（覆盖 `roots` 与 `workers` 全部活跃席位）。
2. **主 Agent ↔ 全运行时 Worker 双侧协作上下文闭环**：在 `global-mode.ts`（按静态 `config.personal` 分流 PA 专属工具名）、`manager.ts` 与 3 个随包内置 Skills 中统一收口单 Worker 完整闭环、禁主会话加载执行/审查流程 Skill、禁拆双一级 Worker、完整专属边界与“先取证再派工”以及 DSH/外部 CLI 通用闭环职责对齐。

```mermaid
flowchart LR
  ROOT["Global/PA 主 Agent<br/>(delegate_worker 零开关静态 schema)"]
  LW["LocalWorkers<br/>(start / send / stop; 不在 send 前预毁席位)"]
  CH["ComputerHost (同运行时宿主分区)<br/>① resolveWorkerOwnerRequest (独立于根 original)<br/>② bindWorker 原地刷新 + fail-closed + workerAuth(epoch)<br/>③ 表面级 FIFO 互斥锁 (roots ∪ workers)"]
  PA["PA Inbox Authority<br/>(computer.request 同 target ownerContext / computer.claim)"]
  AP["NanoApproval<br/>(单次审批; deny/cancel/异常释锁, ask 保持)"]
  DSH["DSH Worker<br/>(hasWorkerSeat 驱动原生 computer_use)"]
  CLI["外部 CLI Worker (Codex/Claude/Agy)<br/>(nano-computer MCP -> callWorker)"]

  ROOT -->|"start / send (无 ref 参数)"| LW
  LW -->|"bindWorker(root, workerId, signal, {preserveExisting})"<br/>| CH
  CH -->|"按当前轮 live inbox 读取校验"| PA
  CH -.->|"hasWorkerSeat"| DSH
  CH -.->|"bridge.computer / callWorker"| CLI
  DSH --> AP
  CLI --> AP
  AP -->|"prepare() 获表面锁 -> 审 -> execute() -> release()"| CH
```

## 关键决策

### 1. 移除 `delegate_worker.computer_request_ref`，由 `ComputerHost` 独立承担自动解析、原地刷新与生命周期管理

- **决定**：
  1. **静态零开关工具 Schema**：从 `global-mode.ts` 的 `delegate_worker` 参数与执行逻辑、以及 `local-workers/policy.ts` 的 `resolveWorkerDispatch` 中完全删除 `computer_request_ref` / `computerRequestRef`。`agent-config.ts:mountDelegation` 仅在首次挂载一次，不再因 `computerUse` 开关变化而销毁重装 `delegation` 插件，保持主会话工具声明恒定。顺手优化 `computer/host.ts:41-44` 中 `computer_use` 的 `request_ref` 字段描述为 `Inbox message ID or direct IM message ID. Omit for the sole direct owner request or when running as a delegated worker.`，消除 DSH Worker 看到无意义必填暗示的干扰。
  2. **根直调与 Worker 自动解析分离，严格维持同会话 `ownerContext` 隔离**：
     - 保留现有 `original(root, ref, signal)` 专供根主 Agent（`single_thread` 与 Global root）直接调用 `computer_use` 使用，不改变其既有单请求匹配契约；
     - 新增 Worker 专用的自动授权解析方法 `resolveWorkerTurnAuth(root, signal)`，仅扫描当前 `turn/start` 且 `seq > revokedAt` 之后的事件，输出 `{ untrustedOrUnattended, hasDirectHuman, turnHasLiveInboxReads, request?: OwnerRequest }`：
       - `untrustedOrUnattended`：`user/message` 中含 `external_event`、`schedule`、`heartbeat`、`proactive_review`、`proactive_nightly`，或含任意非主人直连真人消息（`isHumanSource(source) && (source.actorId !== owner || source.pa_agent_id)`）；
       - `directOwnerMatches`：符合 `this.direct.get(root.id)`、`actorId === owner`、`computerOwnerRequest` 非空、`directHumanText` 非空且 `!pa_agent_id` 的当轮直连主人消息（按 `seq` 升序），后续执行沿用现有 `sessionOwnerContext(root, request)` 聚合当前直连会话历史；
       - `inboxOwnerMatches`：按 `seq` 升序遍历当轮所有未报错且 `isLiveInbox(root.id, toolCallId)` 的 `inbox(action="read")` 结果（置 `turnHasLiveInboxReads = true`），跳过 `sender?.type === 'agent' || sender?.type === 'system'`（缺失 `sender` 字段时仍校验以兼容单测），对其余非 `partial` 消息 ID 按 `(read, messageId)` 去重调用 PA `computer.request`，仅保留 PA 权威验证通过的条目；
       - **同会话隔离规则（严禁跨 `target` 拼接 `ownerContext`）**：当轮存在多条经验证的主人消息时，直接选取**最新一条**（`seq` 最后）作为锚点 `request`，并**直接沿用 PA `inbox.computerRequest` 返回的同 `target` 历史 `ownerContext`**（直连消息沿用 `sessionOwnerContext`），绝不跨不同 `target`（如把私聊 A 的窗口标题拼进群聊 B 的任务）拼接 `ownerContext`；若当轮存在多次 `inbox(read)` 且**最后一次** `inbox(read)` 全部为非主人消息（例如前序已读过主人消息、但当前最后一次读取到的是其他群成员消息），安全策略为：仅当该次 `inbox(read)` 自身命中主人消息或当轮最后一次 `inbox(read)` 之前不存在非主人覆盖时才采纳；更具体地，若当轮所有 `inbox(read)` 合计 0 条主人消息，必为 fail-closed，而若当轮最后一次 `inbox(read)` 含 0 条主人消息则不借用前面别的聊天的旧 Inbox 读取结果（同样 fail-closed，避免跨聊天借权）。
  3. **统一签名与原地刷新（`ComputerHost.bindWorker(root, workerId, signal, options?: { preserveExisting?: boolean })`）**：
     - 直接清理旧 4 参数显式 `ref` 签名及冗余兼容分支，同步更新 `packages/dsh-integration/tests/{computer-host,local-worker-manager}.test.ts`；
     - 返回 `Promise<(() => void) | undefined>`：无授权或被拦截时返回 `undefined` 而不抛错，确保普通分析/编码 Worker 在任何轮次均能正常派发；
     - **完整状态迁移表与原地刷新**：
       | 条件 | `start`（`preserveExisting: false`） | `send`（`preserveExisting: true`） |
       |---|---|---|
       | `!enabled(root)` | 返回 `undefined` | 释放现存席位 + 清除 `workerAuth`，返回 `undefined` |
       | `untrustedOrUnattended === true` | 返回 `undefined`（fail-closed） | 释放现存席位 + 清除 `workerAuth`，返回 `undefined`（fail-closed） |
       | 当轮解析到有效主人 `request` | 创建新席位并写入 `workerAuth(workerId, { rootId, agentId, epoch, request })` | **原地刷新**：若 `workerId` 已有同 `root` 活跃席位，直接更新 `seat.request = request` 与 `workerAuth`（保留活跃 `browser`/`desktop` 连接与进行中状态，绝不 `abort`）；否则新建席位并更新 `workerAuth` |
       | `hasDirectHuman` 或 `turnHasLiveInboxReads` 为真，但未解析到有效主人 `request`（含最后一次 `inbox(read)` 为非主人消息） | 返回 `undefined`（fail-closed） | 释放现存席位 + 清除 `workerAuth`，返回 `undefined`（fail-closed） |
       | 纯内部/Worker 回报唤醒轮（无不可信/无人值守、无直连真人、无未命中 Inbox 读取） | 返回 `undefined`（不能凭空造权） | 若 `workerAuth` 存在且 `rootId`/`epoch` 匹配，且复核该原请求未被撤回（`computer.request` 或会话事件仍在）：若已有活跃席位则直接原地保留，否则按该 `request` 重建席位；原请求已撤回则释放席位并清除 `workerAuth` 返回 `undefined` |
     - 移除 `manager.ts:1109`（DSH `control(send)`）与 `manager.ts:857`（CLI `rebindComputer`）在 `send` 前无条件释放既有席位的旧代码，统一交由 `ComputerHost.bindWorker(..., { preserveExisting: true })` 与 `releaseWorkerSeat(workerId, { clearAuth })` 决策。
  4. **DSH 与外部 CLI 对称的 `Seat` / `workerAuth` 生命周期**：
     - **仅释放活跃 `Seat`、保留受 `grantEpoch` 保护的 `workerAuth`**：① DSH Worker 轮次结束触发 `subagent/end` 及子会话 `agent/disposed`；② 外部 CLI Worker 轮次结束 `onEnd` 空闲自动 `close()`。两类 Worker 由此在“交回阶段结果/提问 → 父级在内部唤醒轮 `delegate_worker(send)` 续派”时保持 100% 对称且不掉权；
     - **同时释放活跃 `Seat` 并彻底清除 `workerAuth`**：① `revokeAgent(agentId)`（`grantEpoch` 自增、关闭该 Agent 全部席位、清空该 Agent 全部 `workerAuth`、中止挂起表面锁并刷新 `ToolSelection`；若某次异步 `computer.request` 查询期间发生 `revokeAgent`，查询返回后见 `epoch` 变化即放弃绑定返回 `undefined`）；② `delegate_worker(action="stop")`；③ `stopRoot(rootId)`；④ `forget(roots)`；⑤ **根会话** `agent/disposed`（仅当 `this.bindings.has(agent.id)` 或存在 `entry.rootId === agent.id` 时清理该 root 名下 `workerAuth`，绝不误伤 DSH 子会话销毁）；⑥ `send` 命中 fail-closed 或 `!enabled` 降权分支。
  5. **外部 CLI 运行中 `!live.hasComputer` 的非阻断续派（防止普通跟进被误杀）**：
     - 在 `LocalWorkers.activate` 中，检查 `live` 状态必须**先于** `bindWorker`：
       - 若 `live` 存在且 `live.hasComputer === true`：调用 `bindWorker(root, workerId, signal, { preserveExisting: true })`——授权有效则原地刷新 `seat.request`，若 fail-closed / `!enabled` 则关闭 `Seat` 并清 `workerAuth`（后续该 CLI 再调 `nano-computer` 会被 `callWorker` 立即拒止）；
       - 若 `live` 存在且 `live.hasComputer === false`：
         - 当 `['running', 'starting'].includes(row.state)` 时：**绝不抛错阻断正常 `delegate_worker(send)`，也绝不创建悬空 `Seat`**；改由 `ComputerHost.syncWorkerAuthOnly(root, workerId, signal)` 仅同步更新或清除 `workerAuth`（记录当轮主人授权或 fail-closed 清除，不占 `workers` 席位），随即把跟进消息直接送入运行中的 CLI（可返回 `{ workerId, accepted: true, computerDeferred: true }` 非阻断提示），待该轮空闲结束后下一次激活自动重开同 `sessionId` 挂载 `nano-computer` MCP；
         - 当 `live` 已空闲（非 `running`/`starting`）且 `ComputerHost.canAuthorizeWorker(root, workerId, signal)`（或先 `close` 空闲进程后进入新建激活路径）时：按既有逻辑关闭空闲 CLI、重新 `openCliWorker` 恢复同一 `sessionId` 并挂载 `nano-computer` MCP。
- **拒绝备选**：
  - 保留 `computer_request_ref` 可选参数或 `options.ref` 兼容分支：增加双轨心智与维护负担，违背用户“配置开了即默认可用”的决定。
  - 在 `send` 续派前无条件先销毁旧 `Seat`：会打断运行中操作并销毁已打开浏览器标签页/绑定桌面窗口。
  - 在运行中 `!live.hasComputer` 的外部 CLI 收到主人普通跟进时抛错：会导致自动授权反过来阻断正常纠偏对话。
- **风险**：当轮读取含多条消息的 Inbox 页时对非 agent/system 消息逐条调本地 `computer.request` RPC；单页上限 20 条且为本地 SQLite 查询，开销在亚毫秒级。

### 2. 移除同 `request.id` 单 Worker 互斥限制，新增同运行时宿主分区按表面（`browser` / `desktop`）FIFO 串行锁

- **决定**：
  1. 移除 `host.ts:262` 的 `s.request?.id === request.id` 强拒绝：同一条主人消息派生出的多个 Worker 均可正常绑定席位并共存，剪贴板一次性读取仍由 PA SQLite `computer_clipboard_claims` 按 `(owner, request.id)` 跨席位原子保证。
  2. **同运行时宿主分区按表面（`browser` / `desktop`）FIFO 串行互斥锁**：
     - 在 `ComputerHost` 内维护 `surfaceLocks: Record<Surface, SurfaceLockQueue>`，覆盖当前运行时宿主分区内的**全部** `roots` 与 `workers` 席位（`browser` 与 `desktop` 各自独立队列，互不阻塞；明确声明不跨 `apps/node/src/runtime-partitions.ts` 独立子进程分区）。
     - `args.action === 'describe'` 为纯静态文档返回，不触碰浏览器或桌面，不获取表面锁；除 `describe` 外的所有操作在 `prepare()` 进入后端准备前按 FIFO 顺序获取对应 `surface` 锁（等待期间监听 `AbortSignal.any([exec.signal, seat.controller.signal])`，一旦中止或被 `revokeAgent` 撤销立即出队并抛错，绝不阻塞后续排队者）。
     - **全路径幂等释放（严格保护 `single_thread` `ask` 审批卡路径）**：将 `ComputerHost.release(exec)` 公开且幂等化，每个已获锁的 `Pending` 记录绑定唯一释放句柄，仅在以下明确终态路径触发释放（先到先生效）：
       1. `prepare()` 内部在获锁后抛出任意异常；
       2. `tools/result` 事件回调（执行完成、执行失败或人工审批卡拒绝/取消后的工具结算）；
       3. `NanoApproval.review()` 在 `prepare()` 成功后最终返回 `decision.kind === 'deny' || decision.kind === 'cancel'` 或审批过程抛出异常——**显式排除 `decision.kind === 'ask'`**，确保 `single_thread` 人工审批卡挂起期间 `this.prepared` 与表面锁不被提前销毁，用户点击“允许本次”后 `execute()` 正常消费并在 `tools/result` 释放；
       4. `seat.controller.signal`（`revokeAgent` / `stop` / `close`）或 `exec.signal` 中止监听。
- **拒绝备选**：
  - 在 `NanoApproval.review()` 对 `decision.kind !== 'allow'` 一律释锁：会误删 `ask` 审批卡路径的 `this.prepared`，直接破坏 `single_thread` 人工审批。
  - 引入跨进程 OS 文件锁/IPC 覆盖多 `RuntimePartition`：会突破本 unit 不改 `apps/node` 的范围边界，留待后续真有跨分区并发需求时再单独演进。

### 3. 主 Agent 与全运行时 Worker 双侧协作上下文收口（严格消费者隔离 + 随包 Skill 同步）

- **决定**：
  1. **主 Agent 侧（`packages/dsh-integration/src/global-mode.ts`）**：
     - 保持 Nano 自有固定指导为英文（符合 `agent-capabilities.md:1172`），精炼重写 `nano-global-mode` 的 `Internal coordination` 段落与 `delegate_worker` 工具描述，确立四条清晰纪律：
       1. **单 Worker 端到端闭环，不拆双 Worker、不加载执行/审查流程 Skill**：将完整事项交给 **1 个**可续聊后台 Worker 端到端负责（含调研、设计、实现、核验以及该 Worker 自行拉起内部子执行者完成的独立审查与修订）；派发后不在主会话加载该事项的执行或审查流程 Skill，不禁止 Worker 组织自身内部子执行者或独立复核，绝不把同一事项的作者与审阅拆成两个平行一级 Worker 并在主会话传话。移除误导性的 `"a separately requested deliverable gets its own executor, even on the same topic"`，替换为“仅真正独立的用户新事项另起 Worker；同一事项的规划、设计、独立审查、实现与修订始终归原 Worker”。
       2. **业务/用户级验收，拒绝技术主管式微管理**：收到 Worker 结果后，只对照用户目标、业务约束和是否存在未决用户决策做业务级核对，不在主会话逐行通读设计稿或代码源码替 Worker 拆解技术步骤；有缺口或用户新意见时直接退回**同一个原 Worker**。
       3. **按静态 `config.personal` 分流列举完整主 Agent 专属边界 + “先取证再派工”**：
          - 严格遵守消费者角色隔离（`agent-capabilities.md:1282-1284, 956`）：
            - **普通 Global 与 PA 共用段**列出所有 Global 根专属能力：IM 聊天与公开消息（`inbox`、`conversations`、`read_messages`、`search_messages`、`threads`、`download_attachment`、public IM messaging via `send_message`——明确限定为公开 IM 发言，不与 DSH Worker 原生内部回报冲突）、正式记忆与 `ROLE.md` 维护（`memory_maintenance`）、以及宿主管理与编排（`events`、`propose_event_source`、`plugin_manager`、`workflow`、`task_graph`、`schedule_*`、`delegate_worker`、`read_worker`）；
            - **仅当创建期不可变 `config.personal === true` 时**追加 PA 专属能力（`send_user_message`、`personal_sources`、`agent_creation`），绝不向普通 Global 注入不存在的工具名；因 `config.personal` 跨轮不变，零缓存前缀抖动；
          - 明确“先取证再派工”：纯属主 Agent 专属能力的排查或操作由主 Agent 亲自完成；需要后台重处理的事项，先在主会话取齐所需聊天原话、记忆要点或管理诊断事实，再连同可读材料一并派工，绝不空手甩给 Worker。
       4. **电脑操作零开关认知**：不出现任何 `computer_request_ref` 指引；主 Agent 正常派工即可，若已开启 `computer_use`，宿主会自动为主人交办的 Worker 放行并兜底安全与并发保护。
  2. **Worker 侧通用闭环职责对齐（DSH + 外部 CLI 对等，严禁特化补丁）**：
     - **DSH 一级 Worker（`global-mode.ts:398-402`）**：在既有 `completeTaskOwner` 段中补充一句：需要独立复核或并行调研时自行使用自身内部子执行者完成闭环，不把同一事项的流程阶段退回父级另起 Worker。
     - **外部 CLI Worker（`local-workers/manager.ts:150-151`）**：将 `instructions` 对齐到与 DSH `completeTaskOwner` 等价的通用闭环原则——端到端拥有委派事项（自行选定方案、遵循适用工作区规范、执行与核验、按需组织自身原生子执行者完成独立复核或并行核查）、自行处理常规决策与可恢复问题、响应父级更正与停止、区分引用用户原话/常驻约束/父级待验证线索、仅在缺少父级掌握的上下文或超出授权时通过 `nano-parent` 询问，并如实返回成果、证据与剩余缺口。保留原有的通用原生工具提权语句，**绝不写入针对特定沙箱/测试命令的特化补丁**。
  3. **随包内置 Skills 同步（3 处）**：
     - `packages/personal-assistant/assets/skills/nano-ongoing-work/SKILL.md`
     - `packages/personal-assistant/assets/skills/cua-driver/NANO.md`
     - `packages/personal-assistant/assets/skills/nanoassistant-docs/references/skills-tools-memory.md`

## 接口与数据流

### 主流程时序：零开关自动授权、原地刷新、fail-closed 拦截与分区内并发串行

```mermaid
sequenceDiagram
  participant Owner as Owner / 外部来源
  participant Root as Main Agent (DSH Root)
  participant LW as LocalWorkers
  participant CH as ComputerHost (同分区)
  participant AP as NanoApproval
  participant W1 as Worker 1 (DSH/CLI)
  participant W2 as Worker 2 (DSH/CLI)

  Owner->>Root: 主人发消息 m1 (Inbox read 或 direct owner)
  Root->>LW: delegate_worker(start, label, message) [零开关参数]
  LW->>CH: bindWorker(root, W1, signal, {preserveExisting:false})
  CH-->>LW: 自动校验 m1 -> 绑定 W1 Seat + 存 workerAuth(epoch)
  Root->>LW: delegate_worker(start, label, message) [同轮第 2 个 Worker]
  LW->>CH: bindWorker(root, W2, signal, {preserveExisting:false})
  CH-->>LW: 允许共存 -> 绑定 W2 Seat + 存 workerAuth(epoch)

  par W1 与 W2 并发操作同一表面 (如 browser)
    W1->>AP: computer_use(browser, open)
    AP->>CH: prepare(W1) -> 获取 browser FIFO 锁
    W2->>AP: computer_use(browser, screenshot)
    AP->>CH: prepare(W2) -> 在 browser FIFO 队列等待
    AP->>W1: 单次审批放行 -> execute() -> release(W1) 释放锁
    CH-->>AP: W2 立即获锁继续 prepare() -> 审 -> execute() -> release(W2)
  end

  Note over LW,CH: W1 (DSH subagent/end 或 CLI onEnd) 空闲关闭 Seat, 保留 workerAuth(epoch)
  W1-->>Root: 提问业务决策 (纯内部唤醒轮)
  Root->>LW: delegate_worker(send, W1, "采用方案 A")
  LW->>CH: bindWorker(root, W1, signal, {preserveExisting:true})
  CH-->>LW: 复用同 epoch 未撤回 workerAuth -> 重建/保留 W1 Seat

  Owner->>Root: 外部事件 / 非主人消息触发 Root
  Root->>LW: delegate_worker(send, W1, message)
  LW->>CH: bindWorker(root, W1, signal, {preserveExisting:true})
  CH-->>LW: fail-closed -> 释放 W1 Seat + 清除 workerAuth -> 返回 undefined
```

### Agent Context 设计与模型可见变化

- **Consumer**：
  1. 普通 Global 主 Agent 与 PA 主 Agent（分别消费各自按 `config.personal` 分流后的 `nano-global-mode`、`delegate_worker` 静态工具定义、`nano-ongoing-work`、`cua-driver/NANO.md`、`nanoassistant-docs`）；
  2. DSH 一级 Worker（消费 `nano-global-child` `completeTaskOwner`、带明确 worker 省略说明的 `computer_use` schema 与共享内置 Skills）；
  3. 外部 CLI 一级 Worker（Codex / Claude / Antigravity，消费 `local-workers/manager.ts` `instructions`、`nano-computer` MCP 与共享内置 Skills）。
- **Context Lifecycle & Cache Prefix**：
  - `delegate_worker` schema 不再随 `config.computerUse` 增删字段，`mountDelegation` 仅在首次挂载一次，彻底消除 `computer_use` 开关切换导致的工具定义前缀抖动；
  - `nano-global-mode` 与 `nano-global-child` 为纯静态系统提示词段（`config.personal` 创建期固定，无逐轮动态插值），保持主会话与 Worker 会话前缀缓存稳定；
  - 外部 CLI `instructions` 长度仍远低于 4 KiB 阈值与 Antigravity 输入上限，不触发额外膨胀。
- **关键模型可见 Before / After 摘要**：
  - **`delegate_worker` schema**：Before 在 `computerUse=true` 时暴露 `computer_request_ref`；After 始终只含 `action`、`label`、`message`、`runtime`、`model`、`reasoning_effort`、`search`、`worker_id`，零能力开关参数。
  - **`computer_use` schema (`host.ts:41-44`)**：Before 描述 `request_ref` 为 `Inbox message ID or direct IM message ID. Omit for the sole direct owner request.`；After 明确追加 `or when running as a delegated worker`，消除 DSH Worker 误填干扰。
  - **`nano-global-mode`（`global-mode.ts:117-142`）**：Before 含“同话题另行交付物可另起执行者”、未列完整专属工具、未禁主会话加载执行/审查流程 Skill 与拆作者/审阅双 Worker；After 明确单 Worker 端到端闭环（含内部子执行者独立复核）、禁主会话加载已派发事项执行/审查流程 Skill、禁拆双 Worker 与技术微管理、按 `config.personal` 准确列出各自拥有的专属能力（明确 public IM messaging 边界）并要求“先取证再派工”。
  - **外部 CLI `instructions`（`manager.ts:150-151`）**：Before 仅说明“你已被派工、自行提权、用 `nano-parent` 问上下文”；After 与 DSH `completeTaskOwner` 对齐通用端到端拥有、自行核验、按需组织原生子执行者、区分原话/约束/待验证线索与如实返回成果/证据/缺口。
  - **随包内置 Skills（3 处）**：同步移除 `computer_request_ref` 与“手动绑定原请求/单次委派授权”旧文案，对齐零开关自动授权与主 Agent 派工闭环纪律。
- **Interactions & Validation**：
  - **组合冲突检查**：核对 `nano-global-mode` 与 `nano-ongoing-work/SKILL.md` 无互相矛盾表述；确认普通 Global 绝对不含 `send_user_message`/`personal_sources`/`agent_creation` 提示，PA 准确包含它们；确认 `nano-ongoing-work` 仍在 `root_only` 目录不对 Worker 暴露，`cua-driver/NANO.md` 在 `shared` 目录无残留 `computer_request_ref` 指引；
  - **验证落点与边界**：在确定性集成测试中通过真实 `RuntimeClient` + 受控 provider 捕获出站请求原件（`o.system`、`o.tools`、`o.messages`）及外部 CLI 实收 `fullInstructions`，断言零旧参数残留、普通 Global vs PA 消费者隔离及三侧提示词准确装配；真实 LLM 在复杂多步 Skill 环境下的自律行为（不拆双 Worker、不加载流程 Skill）在交付中显式记为“受控装配已验证、真实模型自律行为待真机/线上试用观察”，不把单测快照冒充真实 LLM 行为验证。

## 五端对齐矩阵

| 平台 | 处置方式 | 说明与验证投影 |
|---|---|---|
| `Web` | `platform-exempt` | 本 unit 不触及 `packages/product-contracts`、`apps/im-server` 接口或 `src/IM/frontend`；设置页既有 `computer_use` 开关已直接控制 `toolAllowlist`，无需前端改动 |
| `Desktop (macOS)` | `platform-exempt` | 桌面主窗口复用 Web 设置界面，Rust 宿主无 `computer_request_ref` 或派工参数逻辑 |
| `Desktop (Windows)` | `platform-exempt` | 同 macOS，无 Windows 桌面原生端改动 |
| `iOS` | `platform-exempt` | 原生 iOS 设置页仅读写既有 `computer_use` 工具选择，不感知 `delegate_worker` 参数或宿主电脑席位机制 |
| `Node (macOS / Windows / Linux)` | `shared` | Node 通过共享内嵌运行时包 `packages/dsh-integration`（`ComputerHost`、`LocalWorkers`、`GlobalMode`、`AgentConfig`、`NanoApproval`）与随包内置 Skills（`packages/personal-assistant/assets/skills/`）直接继承全部变更，不修改 `apps/node/` 外壳，投影至 M1 全部 `[worker]` 与 `[reviewer]` 退出标准 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| **G1: 代码、契约与 Context 综合审查** | ① `delegate_worker` 是否已零能力开关且 `ComputerHost` 完整实现自动解析（独立于根 `original`、同会话 `ownerContext` 隔离）、原地刷新、`fail-closed`（外部事件/无人值守/非主人/0 命中或末尾非主人 Inbox）、DSH 与 CLI 对称的 `workerAuth(epoch)` 续跑、`revokeAgent`/`stop`/根销毁瞬时撤权，以及运行中 `!live.hasComputer` 外部 CLI 非阻断 `send`；② 同分区表面级 FIFO 互斥锁是否在成功/`deny`/`cancel`/异常/取消/撤销全部路径零泄漏，且 `single_thread` `ask` 审批卡路径放行与拒绝均正常；③ 普通 Global 主 Agent、PA 主 Agent、DSH Worker、外部 CLI Worker 实际出站装配可见的系统提示词、工具声明与 3 处随包内置 Skills 是否准确覆盖 `spec.md` 全部闭环纪律、遵守消费者隔离且无特化补丁或旧 `computer_request_ref` 残留（同时显式标注真实 LLM 自律行为属受控装配之外待真机观察项）；④ delta-spec 归并是否保留全部仍适用 canonical Scenarios | `change-code-review` + `agent-context-review`（M1 完成后合并执行一次综合审查） | 核对 diff、真实 `RuntimeClient` + 受控 provider 捕获出站原件（`o.system`/`o.tools`/`o.messages`）与外部 CLI `fullInstructions` 快照断言、Vitest 全量相关单测与集成测试、依赖契约测试、`docs_check.py` 与 `check_platform_parity.py` |

## 契约层增量 (delta-spec)

- **`docs/specs/gateway/agent-capabilities.md`** → [specs/gateway/agent-capabilities.md](specs/gateway/agent-capabilities.md)：修改 2 项 Requirements（完整保留所有仍适用 canonical Scenarios）——`可选的宿主浏览器与桌面控制` 移除 `computer_request_ref` 显式绑定与无 ref 续跑回收，改为“配置开启即全运行时 Worker 默认可用、宿主按派工轮次自动核验主人授权及同一运行时宿主分区内并发有序互斥保护”；`Global 的一级执行者获得独立工作能力，二级沿用原生子 agent` 同步外部 CLI 与 DSH 的零参数自动电脑操作授权及通用端到端闭环职责对齐。
- **`docs/specs/gateway/global-agent.md`** → [specs/gateway/global-agent.md](specs/gateway/global-agent.md)：修改 2 项 Requirements（完整保留既有其他 Scenarios）——`主 Agent 将完整独立事项交给单一内部执行者负责` 明确单 Worker 完整闭环（含内部子执行者独立复核）、不在主会话加载已派发事项的执行/审查流程 Skill、不拆作者与审阅双一级 Worker、业务级验收不微管理、完整主 Agent 专属边界（显式区分普通 Global 与 PA 专属项）与“先取证再派工”纪律；`Global / PA 主 Agent 可按需选择允许的 Worker 运行时、模型与推理强度` 清理已下线的 `computer_request_ref` 括号注记并明确 `delegate_worker` 零能力开关参数。
- **`docs/specs/gateway/tool-approval.md`** → [specs/gateway/tool-approval.md](specs/gateway/tool-approval.md)：修改 1 项 Requirement（完整保留既有 Scenarios）——`共享宿主操作按动作与目标进行一次权限判定` 补充后台 Worker 自动授权解析、非主人/外部事件/无人值守触发的 fail-closed 拦截（含续派降权）及同一运行时宿主分区内并发席位有序互斥保护。
- **`docs/specs/im/*`、`docs/specs/node/*`、`docs/specs/channels/*`**：`no spec delta`，本 unit 不改变 IM 接口、前端交互、多端能力投影或外部渠道契约。

## 风险与回退

- **表面锁死锁或误释 `ask` 风险**：若 `prepare()` 获锁后在 `deny`/`cancel`/异常路径未释锁会导致卡死，若在 `ask` 审批卡路径误释锁则会破坏 `single_thread` 人工审批。缓解：通过 `release(exec)` 幂等化，仅在 `prepare` catch、`NanoApproval.review` 显式 `deny`/`cancel`/catch、`tools/result`、`seat.controller.signal` 及 `exec.signal` 五条路径释放，显式排除 `ask`，并在单测同时覆盖 `single_thread` `ask -> allowed-once`、`ask -> rejected`、审批拒绝与中途取消解锁后续排队者。
- **跨轮授权串用或跨聊天 `ownerContext` 污染风险**：`workerAuth` 若在非主人 Inbox 读取或外部事件触发的 `send` 中被错误复用会放大权限；跨 `target` 拼接 `ownerContext` 会泄露其他聊天窗口标题。缓解：严格按真值表判定，严禁跨 `target` 拼接 `ownerContext`，当轮末尾 `inbox(read)` 0 命中即 fail-closed，且仅在纯内部/Worker 回报唤醒轮次才复用同 `grantEpoch` 且复核未撤回的 `workerAuth`。
- **回退方案**：改动完全收敛在 `packages/dsh-integration` 与 3 个随包内置 Skill Markdown 文件，无数据库 schema 或磁盘目录迁移，git revert 单次提交即可完整无损回退。

## 一次性部署迁移

无。本 unit 不涉及磁盘布局、配置结构或数据库迁移；升级节点包并重启 Gateway 后，内置 Skills 与运行时提示词/宿主逻辑自动生效。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 无常驻服务（本 unit 改动收敛于 `packages/dsh-integration` 运行时库与 `packages/personal-assistant/assets/skills/`，通过真实 DSH `RuntimeClient` 子进程集成测试与单测验证） | — | — | — |

**Review 驱动方式**:
- 针对性行为与 Context 测试：`pnpm exec vitest run packages/dsh-integration/tests/computer-host.test.ts packages/dsh-integration/tests/dsh-worker-computer-use-and-isolation.test.ts packages/dsh-integration/tests/local-worker-manager.test.ts packages/dsh-integration/tests/local-worker-policy.test.ts packages/dsh-integration/tests/worker-tools-bridge-and-cli-skills.test.ts packages/dsh-integration/tests/cli-worker-plugin-external-event.test.ts` 及新增的 `feat-882` 自动授权/并发互斥/Context 快照测试；
- 静态与契约回归：`pnpm build`、`pytest tests/contract/test_runtime_dependency_contract.py`、`python3 scripts/docs_check.py`、`python3 scripts/check_platform_parity.py`。

**验收前置**: Node.js 24.x、pnpm 11.x、Python 3 + pytest；无需外部网络或真实 Chrome/CuaDriver 桌面会话（浏览器/桌面动作执行层在测试中以宿主级受控 stub 验证，保留真实 `RuntimeClient`、`ComputerHost`、`LocalWorkers`、`NanoApproval` 与 stdio MCP 通道）。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | 电脑操作零开关自动授权、并发互斥与主/Worker 协作闭环纪律 | 无 | — | `packages/dsh-integration/src/computer/host.ts`、`packages/dsh-integration/src/global-mode.ts`、`packages/dsh-integration/src/agent-config.ts`、`packages/dsh-integration/src/local-workers/{manager,policy}.ts`、`packages/dsh-integration/src/policy/approval.ts`、`packages/personal-assistant/assets/skills/{nano-ongoing-work/SKILL.md,cua-driver/NANO.md,nanoassistant-docs/references/skills-tools-memory.md}` 及对应测试文件 | **[reviewer]** ① Agent 开启 `computer_use` 后，主 Agent 无需传入任何额外授权参数即可向 DSH 及外部 CLI（Codex / Claude / Antigravity）派发并使用 `computer_use`，多轮主人跟进（原地刷新不销毁既有浏览器/窗口状态）与 DSH/CLI 轮次结束后纯内部回报唤醒续派均不掉权，且运行中无电脑席位的外部 CLI 正常接收主人跟进 `send` 不抛错、不留悬空席位；关闭 `computer_use` 后新旧 Worker 立即失效；② 外部事件、无人值守定时/心跳或非主人消息（含 0 命中或末尾非主人 Inbox 读取）触发的派工或续派自动 fail-closed 拦截电脑操作且不破坏普通 Worker 派发，不同聊天 `target` 的 `ownerContext` 严禁串用；③ 同一运行时宿主分区内多个活跃席位（含双 Worker 与根席位）并发调用同一表面（`browser` 或 `desktop`）时有序串行互不踩踏，且 `deny`/`cancel`/异常/取消/撤销立即释放锁不阻塞后续调用，同时 `single_thread` `ask` 审批卡放行与拒绝路径保持正常；④ 普通 Global 主 Agent、PA 主 Agent、DSH Worker、外部 CLI Worker 实际出站装配可见的系统提示词、工具声明与 3 处随包内置 Skills 完整落实单 Worker 闭环、不加载执行/审查流程 Skill、不拆双一级 Worker、业务级验收不微管理、消费者隔离的完整专属能力边界与“先取证再派工”及 DSH/CLI 通用闭环职责对齐，且无特化沙箱补丁或 `computer_request_ref` 残留。<br>**[worker]** 上述全部改动与对应单测/真实 `RuntimeClient` 集成测试通过（新增测试文件均 `< 400` 行，覆盖直接主人消息与 Global Inbox 自动解析、跨 `target` 隔离、DSH `subagent/end` + `agent/disposed` 与 CLI `onEnd` 对称内部唤醒续权、活跃席位 `send` 原地刷新、运行中 `!live.hasComputer` 外部 CLI 非阻断 `send`、外部事件/无人值守/非主人 fail-closed、撤销瞬时失效、同分区双 Worker/根并发 FIFO 与 `deny`/`cancel`/`ask` 放行与拒绝全路径释放、普通 Global vs PA / DSH / CLI 真实出站 Context 快照断言）；`pnpm build`、`pytest tests/contract/test_runtime_dependency_contract.py`、`python3 scripts/docs_check.py` 与 `python3 scripts/check_platform_parity.py` 全部通过；G1 综合审查闭环无遗留问题。 |
