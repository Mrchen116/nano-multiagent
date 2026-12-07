# Design Review Report — `feat-882-delegation-discipline-and-worker-computer-use`

## Round 1

### Metadata

- **Reviewer**: Gate 2 Independent Design Reviewer (subagent `c8507903-62b2-4ca4-8d55-a34a23b2e81b`, `change-design-reviewer` + `agent-context-review` design mode)
- **Target**:
  - `docs/changes/feat-882-delegation-discipline-and-worker-computer-use/spec.md`
  - `docs/changes/feat-882-delegation-discipline-and-worker-computer-use/design.md`
  - `docs/changes/feat-882-delegation-discipline-and-worker-computer-use/specs/gateway/agent-capabilities.md`
  - `docs/changes/feat-882-delegation-discipline-and-worker-computer-use/specs/gateway/global-agent.md`
  - `docs/changes/feat-882-delegation-discipline-and-worker-computer-use/specs/gateway/tool-approval.md`
  - `docs/changes/feat-882-delegation-discipline-and-worker-computer-use/milestones/M1/.gitkeep`
- **review_mode**: `full`
- **mode_reason**: R1 首轮全量 Gate 2 设计审查，覆盖现状核实、技术方案、安全边界、Agent Context 变更、delta-spec、五端对齐、审查安排与 Milestone。
- **started_at**: `2026-12-07T10:07:08+09:00`
- **completed_at**: `2026-12-07T10:13:23+09:00`
- **duration**: `6m 15s`

### Verdict

**Issues Found** — **2 CRITICAL / 4 WARNING / 0 INFO**（另附 2 条不阻断 Recommendations）

---

### Coverage 与证据

#### 1. 现状断言与产品组装入口核实
- 已独立核对真实组装与运行代码：
  - `packages/dsh-integration/src/computer/host.ts`（`ComputerHost`、`original`、`sessionOwnerContext`、`bindWorker`、`callWorker`、`prepare`、`release`、`execute`、`revokeAgent`）
  - `packages/dsh-integration/src/global-mode.ts`（`delegation`、`nano-global-mode`、`registerChildGuidance`）
  - `packages/dsh-integration/src/agent-config.ts`（`mountDelegation`、`restrictSelection`、`setConfiguration`、`updateNodeWorkerRuntimes`）
  - `packages/dsh-integration/src/local-workers/manager.ts`、`policy.ts`、`report-bridge.ts`、`cli-skills.ts`
  - `packages/dsh-integration/src/policy/approval.ts`、`policy/sources.ts`、`capabilities.ts`、`input-source.ts`、`index.ts`
  - `packages/personal-assistant/src/inbox.ts`、`computer-source.ts`、`global-agent.ts`
  - `apps/node/src/runtime-partitions.ts`
  - `packages/dsh-integration/node_modules/@deepseek-ai/dsh-tools/src/pipeline.ts`
  - `packages/personal-assistant/assets/skills/{nano-ongoing-work/SKILL.md,cua-driver/NANO.md,nanoassistant-docs/references/skills-tools-memory.md}`（并全局 `rg` 确认全仓 builtin skills 无其他 `computer_request_ref` 或旧单次委派授权残留）
- **核实结论**：方案总体方向与用户拍板约束高度一致（移除 `computer_request_ref` 保持 `delegate_worker` 零开关、保留主 Agent 专属硬隔离、双侧闭环纪律收口、不写入针对单一沙箱报错的特化补丁、不改协议层与 PA RPC），但在 `workerAuth` 与 DSH/CLI 生命周期交汇、运行中外部 CLI `send` 续派、审批 `ask` 路径锁释放、`ownerContext` 同会话隔离、普通 Global 提示词消费者隔离以及跨分区并发锁边界上存在 2 处 CRITICAL 与 4 处 WARNING 缺陷，需修订后再进入实施。

#### 2. 架构职责、依赖方向与复用判断
- **依赖红线**：全部改动收敛在 `packages/dsh-integration` 与 `packages/personal-assistant/assets/skills/`，不新增跨包依赖、不 import DSH 内部私有路径、PA/Channels/IM 均不 import DSH，符合 `SPEC.md`。
- **职责归属与复用**：
  - 复用 PA 侧 `computer.request` / `computer.claim` 作为主人身份、撤销校验与剪贴板原子认领的唯一权威，避免在 `dsh-integration` 复制状态，设计合理；
  - 复用 `ToolSelection.refresh` + `hasWorkerSeat` 与 `NanoApproval` 的来源口径判定，避免了第二套权限通道；
  - 需纠偏的职责混用：
    1. `LocalWorkers` 不应在 `control(send)` 前强行销毁 `ComputerHost` 席位，席位的原地刷新/保留/降权应统一收口在 `ComputerHost.bindWorker`；
    2. `ComputerHost` 需区分根主 Agent 直调的 `original(root, ref, signal)` 与后台 Worker 自动授权解析，避免破坏根直调契约；
    3. 进程内 `ComputerHost` 内存互斥锁只覆盖同一运行时分区（`apps/node/src/runtime-partitions.ts`），不能对外承诺跨分区的节点级互斥。

#### 3. 用户约束、原型边界与一次性部署迁移
- **用户约束**：`delegate_worker` 零能力开关参数（方案 1）、主 Agent 专属工具保持硬隔离、不引入针对单一沙箱报错的特化指令均已落实。
- **原型边界**：本 unit 无 UI/视觉/前端交互变化，无需 `prototype.html`，合规。
- **一次性部署迁移**：无配置/数据库/磁盘布局迁移，无需 `deployment-prompt.md`，合规。

#### 4. Delta-Spec 核对
- 已逐条对照现行 canonical specs：`docs/specs/gateway/agent-capabilities.md`、`docs/specs/gateway/global-agent.md`、`docs/specs/gateway/tool-approval.md`。
- 所有 MODIFIED Requirement 均锚定正确 canonical target，完整保留了仍适用的全部 canonical Scenarios：
  - `agent-capabilities.md`：`可选的宿主浏览器与桌面控制`（4/4 Scenarios）、`Global 的一级执行者获得独立工作能力，二级沿用原生子 agent`（5/5 Scenarios）；
  - `global-agent.md`：`主 Agent 将完整独立事项交给单一内部执行者负责`（9/9 Scenarios）、`Global / PA 主 Agent 可按需选择允许的 Worker 运行时、模型与推理强度...`（4/4 Scenarios）；
  - `tool-approval.md`：`共享宿主操作按动作与目标进行一次权限判定`（保留既有 2 个 Scenarios，新增 1 个 Scenario）。
- **需收窄/修正处**：见 `R1-W3`（`global-agent.md` L17 注明 PA 专属工具适用范围）与 `R1-W4`（`agent-capabilities.md` L10 与 `tool-approval.md` L19 的并发互斥作用域与实现细节不过度承诺）。

#### 5. Agent Context Review（设计模式）
- **受影响 Consumer 与装配链**：
  1. **普通 Global 主 Agent** 与 **PA 主 Agent**：消费 `delegate_worker` 工具 schema、`nano-global-mode` 静态段、`nano-ongoing-work/SKILL.md`（`root_only`）、`cua-driver/NANO.md`（`shared`）、`nanoassistant-docs/references/skills-tools-memory.md`（`root_only`）；
  2. **DSH 一级 Worker**：消费 `nano-global-child`（`completeTaskOwner`）、`computer_use` 工具 schema（经 `hasWorkerSeat` 控制显隐）、`cua-driver/NANO.md`（`shared`）；
  3. **外部 CLI 一级 Worker（Codex / Claude / Antigravity）**：消费 `local-workers/manager.ts` 的 `instructions` + `cli-skills.ts` 拼装后缀、`nano-computer` MCP `computer_use` 工具、`cua-driver/NANO.md`（`shared`）。
- **静态方案判断**：
  - `delegate_worker` 移除 `computer_request_ref` 且 `mountDelegation` 仅挂载一次，彻底消除 `computer_use` 开关切换导致的工具定义前缀抖动，有利于 Prompt Cache Prefix 稳定；
  - 发现 1 项阻断性上下文污染（`R1-W3`）：将 PA 专属工具名（`send_user_message`、`agent_creation`、`personal_sources`）无条件写入供普通 Global 共用的 `nano-global-mode` 静态段，违背“按消费者角色加载指导”与“未暴露工具不被提示”；
  - 发现 1 项可选改进（`R1-R1`）：DSH 一级 Worker 仍看到带 `request_ref`（Inbox/IM message ID）参数的 `computer_use` schema，而该字段对 Worker 既不可得又被宿主忽略。
- **实现后（M1 G1）必须观察的输入与行动**：
  1. 亲自读取真实 `RuntimeClient` + 受控 provider 捕获的出站请求原件（`o.system`、`o.tools`、`o.messages`）及外部 CLI 实收 `fullInstructions`：核对普通 Global 与 PA 各自 `nano-global-mode` 文本差异、`delegate_worker` schema 零旧参数残留、DSH `nano-global-child` 与外部 CLI `instructions` 通用闭环原则对齐、3 处随包内置 Skill 实际加载正文清晰无冲突；
  2. 核对确定性装配测试（受控 provider）覆盖后，明确标注真实 LLM 在多步工作流 Skill 场景下“不加载流程 Skill、不拆双 Worker、先取证再派工”的实际行为判断属于受控单测之外的未验证项（见 `R1-R2`）。

#### 6. 五端对齐矩阵、`本次审查安排` 与 Milestone
- 五端对齐矩阵准确（Web/Desktop macOS/Desktop Windows/iOS 为 `platform-exempt`，Node 为 `native-sync`）。
- `M1` 范围完整列出所有待改代码、内置 Skills 与测试文件；待本轮 2 CRITICAL + 4 WARNING 在 `design.md` 与 delta-spec 收口后，M1 退出标准和 G1 审查安排需同步补齐对应验证点（DSH 轮次结束+内部唤醒续权、运行中无电脑席位外部 CLI 正常接收 `send`、`single_thread` `ask` 审批卡放行与拒绝锁释放、同会话 `ownerContext` 隔离、普通 Global vs PA 提示词隔离）。

---

### 历史问题闭环

无（本轮为 R1 首轮全量审查）。

---

### Issues

#### `R1-C1` [CRITICAL] `workerAuth` 清理时机与 DSH Worker 生命周期冲突，且 `send` 续派前先销毁旧席位会破坏多轮状态延续与运行中操作

- **位置**：`design.md` 关键决策 1（L97、L99、L102-103）与现状分析（L22）
- **证据**：
  - `packages/dsh-integration/src/local-workers/manager.ts:216-226`：DSH Worker 每轮结束立即触发 `subagent/end` 并调用 `this.releaseDshSeat(info.id)`；
  - `packages/dsh-integration/src/index.ts:187-189`：DSH continuable subagent 在轮次结束后内存中的子 `Agent` 实例会触发 `agent/disposed`（后续父级 `send` 时再按 `SessionId` 恢复）；
  - `design.md` L102 规定“`delegate_worker(action="stop")`、`stopRoot`、`forget`、`agent/disposed`：同步清除目标 Worker 的活跃席位与 `workerAuth`”，而 L103 仅对外部 CLI 的 `onEnd` 说明保留 `workerAuth`；
  - `packages/dsh-integration/src/local-workers/manager.ts:1109`（DSH `control(send)` 先无条件 `this.releaseDshSeat(id)`）及 `manager.ts:856-859`（外部 CLI `rebindComputer` 先调 `releaseComputer()` `abort` 控制器并关闭 `browser`/`desktop` 连接，再新建 `Seat`）；`packages/dsh-integration/src/computer/host.ts:255` 当前拒绝 `this.workers.has(id)`。
- **未修后果**：
  1. DSH Worker 每轮结束后（例如向父级提问业务决策或交回阶段成果）触发 `subagent/end` + `agent/disposed` 时，其 `workerAuth` 被立即清除；父级在随后的 `subagent-settled` 纯内部唤醒轮调用 `delegate_worker(send)` 续派时，DSH Worker 必然掉权，直接违反 M1 退出标准①与 DSH/外部 CLI 能力对称要求；
  2. 在 `send` 续派已有活跃席位的 Worker（DSH 或外部 CLI）时，若沿用旧代码先 `release` 再 `bindWorker`，会直接 `abort` 正在执行的 `computer_use` 调用并关闭已打开的 Chrome 标签页和已绑定的桌面窗口，破坏 `tool-approval.md` 的多轮网页/窗口操作连续性。
- **修订要求**：
  - 明确区分 `agent/disposed` 对象：仅当被销毁的是 `root` 会话（`this.bindings.has(agent.id)` / 匹配 `workerAuth.rootId`）时清理归属该 root 的 `workerAuth`；DSH Worker 自身的 `subagent/end` 与子会话 `agent/disposed` 应与外部 CLI `onEnd` 空闲 `close()` 对称——仅释放活跃 `Seat`（关闭句柄与锁），保留受 `grantEpoch` 保护的 `workerAuth`；仅 `revokeAgent`、`delegate_worker(action="stop")`、`stopRoot`、`forget` 及 fail-closed 降权分支显式清除 `workerAuth`；
  - 明确 `ComputerHost.bindWorker(root, workerId, signal, { preserveExisting: true })` 支持对已有活跃 `Seat` 的**原地刷新**（更新 `seat.request` 与 `workerAuth`，保留活跃 `browser`/`desktop` 连接与进行中状态），仅在 fail-closed 或 `!enabled` 降权时关闭旧 `Seat`，并移除 `manager.ts:1109` 和 `manager.ts:857` 在 `send` 前无条件销毁既有席位的旧逻辑。

#### `R1-C2` [CRITICAL] 外部 CLI Worker 运行中无电脑席位（`!live.hasComputer`）时，自动授权会在主人发普通跟进 `send` 时抛错阻断正常对话

- **位置**：`design.md` 关键决策 1（L104）及可复用能力（L46）
- **证据**：
  - `packages/dsh-integration/src/local-workers/manager.ts:815-819`：若 `live` 存在且 `(computer && !live.hasComputer)` 且 `['running', 'starting'].includes(row.state)`，直接 `throw new Error('Wait for the current worker turn to finish or stop it before granting additional host tools')`；
  - `design.md` L104 计划在 `!live.hasComputer` 且运行中时“运行中不强杀，给出明确重试提示（或等当前轮结束）”，未明确不得 throw 阻断正常 `send`。
- **未修后果**：
  - 旧设计中仅当主 Agent 显式传 `computer_request_ref` 才进入该报错分支；取消 `computer_request_ref` 后，每一次由主人消息触发的 `delegate_worker(send)` 都会自动解析到主人授权。只要一个正在运行的外部 CLI Worker 启动时没有电脑席位（如启动时 `computer_use` 关闭后中途开启，或由定时任务/外部事件启动），主人在运行中途发出任何**普通跟进或纠偏指示**都会命中 `!live.hasComputer && running` 被直接抛错拒绝，阻断正常任务控制；且若 `bindWorker` 先于 `live` 状态检查执行，抛错后还会在 `ComputerHost.workers` 中遗留无人释放的悬空 `Seat`。
- **修订要求**：
  - 明确当外部 CLI `live` 处于 `running` / `starting` 状态且 `!live.hasComputer` 时，**不得**因自动探测到主人授权而抛错阻断 `delegate_worker(send)`，也不得留下悬空 `Seat`：正常把跟进消息发送给当前运行中的 CLI 进程（仅在 `live` 空闲或下一轮重新 `activate` 时重开同一 `sessionId` 挂载 `nano-computer` MCP；如需告知父级本轮暂未动态注入 MCP，可通过返回结果中的非阻断状态字段提示，而非抛出异常）。

#### `R1-W1` [WARNING] `NanoApproval.review()` 释放表面锁的表述含“非 `allow`”，会破坏 `single_thread` 人工审批卡（`ask`）路径

- **位置**：`design.md` 关键决策 2（L120）与风险与回退（L224）
- **证据**：
  - `packages/dsh-integration/src/policy/approval.ts:176-180, 206-220` 与 `@deepseek-ai/dsh-tools/src/pipeline.ts:200-233`：`PreToolDecision['kind']` 包含 `allow`、`deny`、`cancel`、`ask` 四种；`single_thread` 有人值守轮次在未开启自动审批或 `classifyAction` 升级、或 `downstream.kind === 'ask'` 时返回 `{ kind: 'ask' }`，等待人工审批卡决议；若用户点击“允许本次”，DSH 随后直接调用 `ComputerHost.execute(exec)` 读取 `this.prepared.get(exec.token)`。
- **未修后果**：
  - `design.md` L120 将释放条件写作“最终返回非 `allow`（`deny` / `cancel`）或审批过程抛出异常”，若实现写成 `decision.kind !== 'allow'`，将在 `{ kind: 'ask' }` 返回时提前释放 `this.prepared` 与表面锁，导致用户在 `single_thread` 点击“允许本次”后 `execute()` 必然报 `No approved computer operation remains` 回归。
- **修订要求**：
  - 明确 `NanoApproval.review()` 仅在返回 `decision.kind === 'deny' || decision.kind === 'cancel'` 或审批过程抛出异常时主动调用 `release(exec)`，**显式排除 `ask`**；`ask` 路径保持 `prepared` 与锁，由批准后执行结束或拒绝/取消触发 `tools/result` / `exec.signal` / `seat.controller.signal` 释放，并在 M1 单测覆盖 `single_thread` `ask -> allowed-once` 与 `ask -> rejected` 两条路径。

#### `R1-W2` [WARNING] 同轮跨会话无差别拼接 `ownerContext` 会破坏同会话 `permitsWindow` 隔离，且未明确根直调 `original()` 与旧内部测试签名边界

- **位置**：`design.md` 关键决策 1（L85-91、L101）
- **证据**：
  - `packages/personal-assistant/src/inbox.ts:994-1017`：PA 侧 `inbox.computerRequest` 已按同一 `i.target` 聚合历史并返回同会话 `ownerContext`；
  - `packages/dsh-integration/src/computer/host.ts:232-252`：`sessionOwnerContext` 已按当前直连会话聚合主人历史；
  - `packages/dsh-integration/src/computer/host.ts:328`：根主 Agent（`single_thread` 与 Global root）直接调用 `computer_use` 同样走 `this.original(ownerRoot, args.request_ref, signal)`；
  - `packages/dsh-integration/tests/computer-host.test.ts:40, 272-276`：既有单测以 4 位置参数 `bindWorker(root, id, ref, signal)` 调用且断言 `revokeAgent` 时 reject `'revoked'`，与 `design.md` L86 声称的 `options.ref` 兼容及返回 `undefined` 不自洽。
- **未修后果**：
  1. 若 `host.ts` 把同一轮来自不同 `inbox(read)`（不同 `target`）的多条主人消息全拼进 `ownerContext`，会将私聊 A 中提过的窗口标题注入群聊 B 触发任务的 `ownerContext`，破坏 `permitsWindow` 的同会话隔离；同 `target` 内重拼也会与 PA 返回的 `ownerContext` 重复；
  2. 若直接改写 `original()` 去掉 `matches.size === 1` 或忽略 `ref`，会意外改变根主 Agent 直调 `computer_use` 的既有契约；同时保留无必要的 `options.ref` 兼容分支会增加双轨维护复杂度。
- **修订要求**：
  - 禁止跨不同 `target` 拼接 `ownerContext`：直接复用 PA `computer.request` 返回的同 `target` `ownerContext`（直连消息复用 `sessionOwnerContext`），仅允许在同 `target`/同会话内补充未包含的当轮主人文本；同时明确当轮存在多个 `inbox(read)`（例如最后一次 `inbox(read)` 全为非主人消息）时的安全策略；
  - 将 Worker 自动解析抽取为独立方法（与根直调 `original(root, ref, signal)` 分离），明确 `roots` 与 `workers` 席位共用 `surfaceLocks`，并直接清理旧显式 `ref` 兼容分支、同步更新既有内部单测。

#### `R1-W3` [WARNING] [Agent Context Review] `nano-global-mode` 静态段无条件向普通 Global Agent 注入 PA 专属工具名，违反消费者角色隔离契约

- **位置**：`design.md` 关键决策 3（L133）、Agent Context 摘要（L192）及 `specs/gateway/global-agent.md`（L17）
- **Surface / 证据状态**：Global 主 Agent 系统提示词（`nano-global-mode`） / **CONFIRMED**（静态源码与 canonical spec 直接证实）
- **证据**：
  - `packages/dsh-integration/src/global-mode.ts:114-117, 176-278` 与 `packages/dsh-integration/src/agent-config.ts:206, 261`：`nano-global-mode` 面向全部 `config.mode === 'global'` 主 Agent，而 `send_user_message`、`agent_creation`、`personal_sources` 仅为 `config.personal === true` 的 PA 专属工具，普通 Global Agent 工具集不注册这些工具；
  - 现行 canonical spec `docs/specs/gateway/agent-capabilities.md:1282-1284`（“PA 专属说明只给 PA 根或适用的 PA 一级；普通 Global 及其一级不携带它们”）、`L956`（“没有暴露的工具不被提示为可调用”）与 `L1172`（“Nano 自有固定指导和动态行动提示使用英文”）；
  - `packages/dsh-integration/src/global-mode.ts:390-395`：DSH 一级 Worker 保留原生内部 `send_message(agent, message)`，仅无公开 `target/text` 发言能力。
- **失败机制与用户/任务影响**：
  - 普通非 PA Global Agent 在系统提示词中读到自身不存在的 `send_user_message`/`agent_creation`/`personal_sources` 标识符，属于无效/不适用上下文污染，易诱导模型误以为自身具备这些工具或违反既有消费者隔离测试；若泛称 Worker 不可用 `send_message` 而未限定为“public IM messaging”，也会与 DSH Worker 原生内部回报语义冲突。
- **修订要求**：
  - 在 `global-mode.ts` 中依据创建期不可变的静态 `config.personal` 分流列举（仅 PA 根附带 `send_user_message`、`personal_sources`、`agent_creation`，普通 Global 仅列其真实拥有的专属能力；因 `config.personal` 跨轮不变，零缓存前缀抖动），保持英文固定指导且明确限定为 public IM messaging；同步在 `specs/gateway/global-agent.md` L17 标明 PA 专属项仅适用于 PA。

#### `R1-W4` [WARNING] 表面并发互斥锁作用域（同运行时分区内存锁 vs 全节点跨分区）在 `design.md` 与 delta-spec 中过度承诺

- **位置**：`design.md` 关键决策 2（L114-116）、`specs/gateway/agent-capabilities.md`（L10）、`specs/gateway/tool-approval.md`（L19）
- **证据**：
  - `apps/node/src/runtime-partitions.ts:41-100` 与 `packages/dsh-integration/src/index.ts:233`：同一节点上的 PA 与普通独立 Agent 分别运行在不同 `RuntimePartition`（独立 DSH 子进程），各自实例化独立的内存态 `ComputerHost`；
  - `specs/gateway/agent-capabilities.md` L10 与 `specs/gateway/tool-approval.md` L19 均按“同一节点上不同活跃席位并发执行同一表面按 FIFO 顺序串行”书写，同时 `tool-approval.md` L19 将内部实现细节（`FIFO`、`非 describe`、`表面锁`）写死进了对外可观察契约。
- **未修后果**：
  - 进程内内存锁无法兑现跨分区（例如 PA 与独立 Global 数字员工同时操作同一台 Mac）的“节点级”互斥，造成实现与 canonical spec 承诺脱节；此外将内部锁队列算法写入对外 spec 也会在未来改用其他有序互斥机制时产生误判回归。
- **修订要求**：
  - 若本 unit 维持单运行时分区内内存互斥（不引入跨进程锁/IPC，符合本 unit 不改 `apps/node` 的定位），须在 `design.md` 诚实声明 `surfaceLocks` 覆盖同一运行时宿主分区内的活跃席位（含同一主 Agent 派出的全部并发 Worker 与根席位，跨分区不在本轮内存锁覆盖范围），并在 `specs/gateway/{agent-capabilities,tool-approval}.md` 将契约收窄为可兑现的对外可观察行为（同一主 Agent 或同一运行时宿主分区内的并发席位有序互斥，避免状态错乱与死锁，不把内部队列策略过度写死）。

---

### Recommendations（不阻断）

- **`R1-R1`（Agent Context 精细化）**：DSH 一级 Worker 复用 `packages/dsh-integration/src/computer/host.ts:35-48` 注册的 `computer_use` 工具 schema，其中仍包含 `request_ref`（描述要求传入 Inbox/IM message ID），但 Worker 既没有 Inbox 也拿不到 IM message ID，且 `host.ts:327` 对绑定 Worker 直接忽略 `args.request_ref`。建议后续（或顺手）检查是否可在描述中明确“Omit when running as a delegated worker”或与外部 CLI `nano-computer` MCP schema（`report-bridge.ts:27-36`）保持参数面一致。
- **`R1-R2`（审查安排区分确定性装配与真实模型行为边界）**：在 `design.md` 的 `本次审查安排`（G1）中明确标出：M1 阶段通过真实 `RuntimeClient` + 受控 provider 捕获出站请求原件完成 `agent-context-review` 的确定性装配与语义审查；至于真实 LLM 在复杂多步 Skill 环境下是否自发杜绝拆双 Worker 与主会话加载流程 Skill，若本 unit 不含真实 LLM 联调，则在交付说明中显式记为“受控装配已验证、真实模型自律行为待线上/真机试用观察”，避免把单测快照等同于真实模型行为验证。


### Author Resolutions (Round 1)

- **`R1-C1`**: `accepted` — 核实 `manager.ts:216-226`、`index.ts:187-189`、`manager.ts:857, 1109` 与 `host.ts:255` 属实。已在 `design.md` 关键决策 1（第 3–4 点）、时序图与 M1 退出标准明确：① `agent/disposed` 仅对 `root` 会话清理名下 `workerAuth`，DSH 子会话 `subagent/end` / `agent/disposed` 与外部 CLI `onEnd` 空闲关闭对称（仅释放活跃 `Seat`，保留同 `grantEpoch` 的 `workerAuth`）；② `ComputerHost.bindWorker(..., { preserveExisting: true })` 支持对已有活跃 `Seat` 原地刷新 `seat.request` 与 `workerAuth`，移除 `manager.ts:1109` 与 `L857` 在 `send` 前无条件销毁既有席位的旧逻辑。
- **`R1-C2`**: `accepted` — 核实 `manager.ts:815-819` 属实。已在 `design.md` 关键决策 1（第 5 点）、`specs/gateway/tool-approval.md` 与 M1 退出标准明确：外部 CLI `live` 处于 `running`/`starting` 且 `!live.hasComputer` 时，检查 `live` 状态先于 `bindWorker`，不得抛错阻断正常 `delegate_worker(send)`、不得留下悬空 `Seat`，仅经 `syncWorkerAuthOnly` 同步/清除 `workerAuth` 并直接送达跟进消息，待空闲后下一次激活自动挂载 `nano-computer` MCP。
- **`R1-W1`**: `accepted` — 核实 `approval.ts:176-180, 206-220` 与 `dsh-tools/src/pipeline.ts` 属实。已在 `design.md` 关键决策 2（第 2 点）、风险与回退、`specs/gateway/tool-approval.md` 与 M1 退出标准明确：`NanoApproval.review()` 仅在 `decision.kind === 'deny' || decision.kind === 'cancel'` 或审批抛错时主动调用 `release(exec)`，显式排除 `ask`，并在 M1 补齐 `single_thread` `ask -> allowed-once` 与 `ask -> rejected` 两条测试路径。
- **`R1-W2`**: `accepted` — 核实 `inbox.ts:994-1017`、`host.ts:232-252, 328` 与 `computer-host.test.ts:40, 272-276` 属实。已在 `design.md` 关键决策 1（第 2–3 点）、关键决策 2、`specs/gateway/tool-approval.md` 与 M1 退出标准明确：① 保留根直调 `original(root, ref, signal)` 契约不变，另抽 `resolveWorkerTurnAuth` 专供 Worker 自动解析；② 严禁跨不同 `target` 拼接 `ownerContext`（直接沿用 PA 同 `target` 聚合与 `sessionOwnerContext`，且当轮最后一次 `inbox(read)` 0 命中即 fail-closed）；③ `roots` 与 `workers` 共用 `surfaceLocks`；④ 去掉冗余 `options.ref` 兼容分支并同步更新内部单测。
- **`R1-W3`**: `accepted` — 核实 `global-mode.ts:114-117, 390-395` 与 `agent-capabilities.md:1282-1284, 956, 1172` 属实。已在 `design.md` 关键决策 3（第 1 点）、Agent Context 摘要、`specs/gateway/global-agent.md` L17 与 M1 退出标准明确：按创建期不可变 `config.personal` 分流列举 PA 专属工具名（`send_user_message`/`personal_sources`/`agent_creation` 仅给 PA 根，绝不注入普通 Global），保持英文固定指导且明确限定 `send_message` 为 public IM messaging。
- **`R1-W4`**: `accepted` — 核实 `apps/node/src/runtime-partitions.ts:41-100` 属实。已在 `design.md` 既有约束、架构总览、关键决策 2 及 `specs/gateway/{agent-capabilities,tool-approval}.md` 诚实收窄为同一主 Agent / 同一运行时宿主分区内有序互斥，并在对外 delta-spec 中去掉内部队列算法细节。
- **`R1-R1`**: `accepted` — 已纳入 `design.md` 关键决策 1（第 1 点）与 Agent Context 摘要，顺手在 `computer/host.ts:41-44` 的 `request_ref` 描述中明确 `or when running as a delegated worker`。
- **`R1-R2`**: `accepted` — 已纳入 `design.md` Agent Context 验证落点与 `本次审查安排`（G1），明确区分受控 provider 出站装配验证与真实 LLM 自律行为待真机观察边界。


---

## Round 2

### Metadata

- **Reviewer**: Gate 2 Independent Design Reviewer (subagent `c8507903-62b2-4ca4-8d55-a34a23b2e81b`, `change-design-reviewer` + `agent-context-review` design mode)
- **Target**:
  - `docs/changes/feat-882-delegation-discipline-and-worker-computer-use/design.md`
  - `docs/changes/feat-882-delegation-discipline-and-worker-computer-use/specs/gateway/agent-capabilities.md`
  - `docs/changes/feat-882-delegation-discipline-and-worker-computer-use/specs/gateway/global-agent.md`
  - `docs/changes/feat-882-delegation-discipline-and-worker-computer-use/specs/gateway/tool-approval.md`
- **review_mode**: `delta`
- **mode_reason**: 本轮修订均为针对 Round 1 发现的有界设计纠偏与 3 处 delta-spec 口径收窄，未改变 `spec.md` 核心需求、依赖边界或 Milestone 划分；采用 `delta` 模式核实全部 R1 闭环并检查修订波及面，未受影响部分沿用 Round 1 证据。
- **started_at**: `2026-12-07T10:17:59+09:00`
- **completed_at**: `2026-12-07T10:18:40+09:00`
- **duration**: `41s`

### Verdict

**Approved** — **0 CRITICAL / 0 WARNING / 0 INFO**

---

### Coverage 与证据

- **本轮 delta 复核范围**：通读修订后的 `design.md` 全文及 3 份 delta-spec（`specs/gateway/{agent-capabilities,global-agent,tool-approval}.md`），逐条核对 Round 1 全部 6 项问题（2 CRITICAL + 4 WARNING）与 2 项 Recommendations 的落地完整性，并交叉检查新机制（`resolveWorkerTurnAuth`、`bindWorker` 原地刷新、`syncWorkerAuthOnly`、`NanoApproval.review` 排除 `ask`、静态 `config.personal` 分流、同运行时宿主分区表面锁）之间是否存在次生逻辑冲突或对既有契约的回归。
- **未受影响项（`retained_from: Round 1`）**：
  - 架构依赖红线与 `SPEC.md` 合规性（`retained_from: Round 1`：改动仍完全收敛于 `packages/dsh-integration` 与 3 处随包内置 Skills，未改动协议层或 `apps/node`）；
  - 五端对齐矩阵、原型边界与一次性部署迁移判定（`retained_from: Round 1`：本轮未涉及前端/客户端、无视觉原型需求、无迁移）；
  - 3 份 delta-spec 中其余未改动的 canonical Scenarios 保留完整性（`retained_from: Round 1`：除本轮收窄的 `agent-capabilities.md` L10、`global-agent.md` L17、`tool-approval.md` L15-19 外，其余 Scenarios 均未改动且已于 R1 逐条核对）。
- **本轮新增方案交互检查结论**：
  - `syncWorkerAuthOnly` 与外部 CLI 空闲重连链路闭合：运行中 `!live.hasComputer` 收到主人 `send` 时仅更新 `workerAuth` 并正常投递消息（不抛错、不留悬空 `Seat`），若本轮结束空闲关闭后再收到内部唤醒 `send`，新 `activate` 可凭已同步的同 `epoch` `workerAuth` 平滑重开并挂载 `nano-computer` MCP；若随后命中外部事件/非主人触发，也会经 `syncWorkerAuthOnly` fail-closed 清除 `workerAuth`。
  - Agent Context 设计模式复核：普通 Global 与 PA 按创建期不可变 `config.personal` 静态分流专属工具名，零 Prompt Cache Prefix 抖动且彻底消除对普通 Global 的 PA 专属工具污染；`delegate_worker` 零开关静态 schema、`computer_use.request_ref` 的 worker 省略提示、以及 G1 中受控 provider 出站原件装配审查与真实 LLM 自律行为观察边界均已清晰收口。

---

### 历史问题闭环

| Issue ID | Author Resolution | 本轮证据 | 状态 |
|---|---|---|---|
| `R1-C1` | `accepted` | `design.md` L23-24、L104-110、L191-195、L272：已明确 `agent/disposed` 仅对 `root` 会话清理 `workerAuth`，DSH 子会话 `subagent/end`/`agent/disposed` 与外部 CLI `onEnd` 对称保留同 `epoch` `workerAuth`；`bindWorker(..., { preserveExisting: true })` 支持已有活跃 `Seat` 原地刷新并移除 `manager.ts:857, 1109` 预毁席位旧逻辑 | **closed** |
| `R1-C2` | `accepted` | `design.md` L50、L111-116、L272 与 `specs/gateway/tool-approval.md` L18：已明确先检查 `live` 状态再决定绑定；`running`/`starting` 且 `!live.hasComputer` 时不抛错阻断正常 `send`、不留悬空 `Seat`，仅经 `syncWorkerAuthOnly` 同步/清除 `workerAuth` 并直接投递消息，待空闲后下一次激活挂载 `nano-computer` MCP | **closed** |
| `R1-W1` | `accepted` | `design.md` L27、L69、L130-136、L248、L272 与 `specs/gateway/tool-approval.md` L19：已明确 `NanoApproval.review()` 仅在 `deny`/`cancel`/异常时调用 `release(exec)`，显式排除 `ask`，并将 `single_thread` `ask -> allowed-once` 与 `ask -> rejected` 纳入 M1 测试与审查要求 | **closed** |
| `R1-W2` | `accepted` | `design.md` L12、L47、L67、L89-97、L249、L272 与 `specs/gateway/tool-approval.md` L18：已保留根直调 `original(root, ref, signal)` 并独立抽取 `resolveWorkerTurnAuth`；严禁跨 `target` 拼接 `ownerContext` 且末尾 `inbox(read)` 0 命中即 fail-closed；明确 `roots` 与 `workers` 共用 `surfaceLocks`；清理冗余 `options.ref` 兼容分支并同步更新内部单测 | **closed** |
| `R1-W3` | `accepted` | `design.md` L19、L40、L61、L143-150、L206、L211、L216、L220、L237、L272 与 `specs/gateway/global-agent.md` L17：已按静态不可变 `config.personal` 分流列举 PA 专属工具名（`send_user_message`/`personal_sources`/`agent_creation` 仅给 PA 根），保持英文固定指导且限定 `send_message` 为 public IM messaging；M1 与 G1 纳入普通 Global vs PA 出站 Context 隔离断言 | **closed** |
| `R1-W4` | `accepted` | `design.md` L36、L58、L60、L128、L137、L241、L243、L272 与 `specs/gateway/{agent-capabilities,tool-approval}.md`：已诚实收窄为同一主 Agent / 同一运行时宿主分区内有序互斥并声明不跨 `RuntimePartition` 子进程，对外 delta-spec 去掉内部队列实现算法细节 | **closed** |
| `R1-R1` | `accepted` | `design.md` L15、L88、L207、L215：已纳入 `host.ts:41-44` `request_ref` 描述补注 `or when running as a delegated worker` | **closed** |
| `R1-R2` | `accepted` | `design.md` L221、L237：已在 Agent Context 验证落点与 G1 审查安排中区分受控 provider 出站装配审查与真实 LLM 自律行为待真机观察边界 | **closed** |

---

### Issues

无。

---

### Recommendations（不阻断）

- **`R2-R1`（微小命名对齐）**：`design.md` 架构图（L67）写 `resolveWorkerOwnerRequest`，关键决策 1（L91）写 `resolveWorkerTurnAuth`；实施时保持单一函数名即可，不构成阻断。
