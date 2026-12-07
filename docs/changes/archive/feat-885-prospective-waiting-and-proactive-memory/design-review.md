# Gate 2 Design Review: `feat-885-prospective-waiting-and-proactive-memory`

## Round 1

### Metadata

- **Reviewer**: independent Gate 2 Design Reviewer (`change-design-reviewer` + design-mode `agent-context-review` & `frontend-experience-review`)
- **Review Target**: `docs/changes/feat-885-prospective-waiting-and-proactive-memory/`（`spec.md`、`design.md`、`specs/gateway/task-graphs.md`、`specs/gateway/agent-capabilities.md`、`specs/im/task-graphs.md`、`M1-prospective-waiting-and-proactive-memory/.gitkeep`）
- **review_mode**: `full`
- **mode_reason**: 首轮 Gate 2 独立设计审查，覆盖全部现状断言、架构边界、接口数据流、Agent Context、多端交互体验、3 份 delta-spec 与 Milestone 拆解。
- **started_at**: `2026-12-07T17:30:03+09:00`
- **completed_at**: `2026-12-07T17:39:10+09:00`
- **duration**: `9m 07s`

### Verdict

**Issues Found (Needs Revision)** — `2 CRITICAL` / `4 WARNING` / `3 Recommendations`

---

### Coverage 与证据

#### 1. 现状核对与架构职责判断
- **架构红线与复用判断（通过，局部接线需补齐）**：
  - 方案坚守“冷策略归 `MEMORY.md`（Dreaming 单写者）× 热意图统一复用 `task_graph.waiting`（IM Server 单一权威）× `TaskExecutionDriver` Todo-List 式单次换窗恢复”，不新增第二套待办账本、不引入逐条消息多轮重型分类器，也不违反 `AGENTS.md` / `SPEC.md` 的包依赖边界（PA/IM 不 import DSH）。
  - 已核实关键基线与可复用能力：`packages/product-contracts/src/{task-graphs.ts,im-task-http.ts,task-execution.ts}`、`apps/im-server/src/{task-graphs.ts,task-notifications.ts,gateway.ts,messaging.ts,human-avatar-projection.ts}`、`packages/personal-assistant/src/{tool-references.ts,task-execution.ts,proactive-coordinator.ts,global-agent.ts}`、`packages/dsh-integration/src/{task-execution.ts,index.ts,features/task-graph-schema.ts,features/task-graphs.ts,knowledge/document-memory.ts,knowledge/memory-source-view.ts,knowledge/dreaming-prompts.ts,policy/sources.ts,policy/approval.ts,capabilities.ts}`、`apps/node/src/main.ts`、`src/IM/frontend/src/features/tasks/`、`src/IM/ios/NanoIM/Features/Tasks/` 与 `config/e2e/daily/team.yaml`。
  - 已确认 `attachHumanAvatars`（`apps/im-server/src/human-avatar-projection.ts:109–217`）会自动递归补齐含 `{ type: "user", display_name, user_id/id }` 的 `wait_asked_user` 头像版本；`memory-source-view.ts:22` 自动过滤非 `task-context` 的 `nano-system`（`task-recovery` 天然不进 Dreaming）；`policy/sources.ts:220` 与 `policy/approval.ts:144–151` 将 `nano-system` 归为 `system_source` 且不升级授权。
  - **已发现的架构/接线缺陷**：详见 `R1-C1`、`R1-C2`、`R1-W1`（`TaskExecutionDriver.prompt()` 遗漏新字段与换窗/`waiting-refresh` 触发判定不可闭环；IM Server `executeTransaction` 定时保留、`expireDueEventCues` 权限与时钟边界及 `ProactiveCoordinator` 覆盖盲区；`ToolReferences` 遗漏 `wait_asked_user` 与 `view="scope"` 投影导致裸 UUID 泄漏）。

#### 2. 用户约束与需求覆盖
- `spec.md` 的 5 条澄清结论（冷热分层、Todo-List 式换窗恢复不每轮刷屏、4 类正交等待结构化、发前 5 态裁决与真实送达后 ONCE 当步退役、8 场景覆盖）及全部 8 类用户场景均已投影到 `design.md` 与 `M1` 退出标准。
- 无一次性部署迁移需求（新增 `wait` 字段全可选，`schema_version: 2` 向后兼容），核实属实。
- 审查安排（`G1`: `change-code-review` + `agent-context-review`；`G2`: `product-journey-review` + `frontend-experience-review` 共享隔离 `--profile daily` 栈）与影响面匹配，Runbook 命令及 `--profile daily` 模型配置（`config/e2e/daily/team.yaml` 实核为 P/E/Q/PA 均 `codexOAuth:gpt-6.2-sol` / `high`，`approval_model: codexOAuth:gpt-6-luna`）一致。

#### 3. Delta-Spec 核对
- `specs/gateway/agent-capabilities.md` → 准确锚定 `docs/specs/gateway/agent-capabilities.md:1078`（`Dreaming 按交流与任务经历组织记忆` / `Global 原文与第一层任务复盘`），保留全部既有条款，扩展冷热隔离、清晰触发句式与过期等待收口不计负反馈，无回归。
- `specs/im/task-graphs.md` → 准确锚定 `docs/specs/im/task-graphs.md:309`（`等待信息 SHALL 与实际运行状态分别呈现`），保留全部 3 条既有 Scenario 并扩展四类等待展示与纠偏编辑/关闭。但需注意同文件既有条款 `原生逐字段处理并发修改`（`docs/specs/im/task-graphs.md:296–299`）仍有效，见 `R1-W4`。
- `specs/gateway/task-graphs.md` → 准确锚定两处 canonical Requirement（`docs/specs/gateway/task-graphs.md:130` 与 `286`），但 `MODIFIED` Scenario `中断与换窗` 意外删去了既有不变量，见 `R1-W2`。

#### 4. Agent Context 设计审查（Design Mode）
- **审查范围**：`TaskExecutionDriver` 注入的 `<active-task-checklist>`（`task-recovery`）与 `task-execution`/`task-reminder` 提示、`ToolReferences` 短引用投影、`task_graph` 工具 schema、3 个随包内置 Skills（`nano-ongoing-work`、`nano-proactive-care`、`nano-memory`）与 `dreaming-prompts.ts`。
- **关键判断**：
  - **CONFIRMED（设计缺陷，见 `R1-C1`）**：`TaskExecutionDriver.prompt()`（`packages/dsh-integration/src/task-execution.ts:196`）硬编码白名单仅透传 `{ reason, schedule_id, next_check_at, asked_user_id }`，导致定时复查唤醒（`task-reminder`）和 `doing` 唤醒（`task-execution`）时模型看不到 `kind`、`condition`、`expires_at`、`source_message_ids`，无法回查原话或准确执行 5 态裁决；且 `post-compaction` 触发条件会在空任务换窗后新建任务时中窗误触发。
  - **CONFIRMED（设计缺陷，见 `R1-W1`）**：`ToolReferences.projectTaskGraphObject` 遗漏 `wait_asked_user` 及 `task_graph(get)` 默认 `view="scope"` 的 `root`/`scope`/`breadcrumbs`/`children`，会导致原始 36 位 UUID 泄漏进模型上下文，与 `wait.asked_user_id`（`u_xxxxxx`）产生 ID 不一致。
  - **CONFIRMED（设计缺陷，见 `R1-W3`）**：`<active-task-checklist>` 样例与文案未区分 Global 与 SingleThread（对无 `inbox` 工具的 SingleThread 提示去查 Inbox），且把无前缀 8 位 hex 消息短引用误写为 `m_xxx` / `m_01abc2`。
  - **实现后必须观察的真实输入与行动**（交回 `G1`）：在 8 场景隔离 E2E 产出中读取 `$nano_llm_logs` / DSH session 原始出站请求，核实：① `compact-checkpoint` 后首步精确注入 1 次 `<active-task-checklist>`、同窗后续轮次零重复且系统前缀缓存不漂移；② `task-reminder` 定时唤醒同样携带完整 `wait` 字段与可直接传入 `read_messages(message_id=...)` 的 8 位 hex 短引用；③ `task_graph(get)` 与 `task_graph(list)` 返回不含裸 UUID；④ `MEMORY.md` 主动区不含 `one-off` 条目、正向规则使用清晰「条件 → 介入方式」句式，且 `proactivity-signals.md` 不记录过期 `event_cue` 自动关闭。

#### 5. Frontend / iOS 体验设计审查（Design Mode）
- **原型边界判断（Pass）**：本 unit 不新增独立页面，不改变现有焦点台/目标全景导航骨架与九词状态徽章，属于既有卡片、详情抽屉与编辑器的局部信息清晰度与纠偏增量；`design.md:199` 不新建 `prototype.html` 符合原型边界原则，iOS 跳过 HTML 原型也符合约定。
- **体验与平台一致性判断（Needs Revision，见 `R1-W4`）**：
  - 统一「等待中」徽章 + 徽章旁/详情按 `effectiveWaitKind` 直白展示（下次时间 / 等待成员显示名 / 触发条件+截止 / 外部状态）信息层级清楚，能避免暴露 UUID 且兼容存量仅含 `reason` 的卡片。
  - 但在具体交互闭环与跨端落点存在 4 处可验证缺口：① `design.md` 将 iOS 生成契约误写为手写的 `IMNativeValidator.swift`（实际生成物是 `Resources/NativeHTTPValidation.js`、`Client/GeneratedContracts.swift`、`apps/desktop/src/generated_contracts.rs`）；② iOS `TaskConflict` / `TaskEditField`（`TaskModels.swift:521–592`）未扩展新增可编辑等待字段，违反 canonical 逐字段并发合并契约；③ Web `datetime-local` 与 iOS 日期选择器的秒/时区往返精度会无意改写未触碰的 `expires_at`，触发 IM 服务端过时拒绝；④ iOS `TaskGraphView.swift:659–684` 在非折行 `HStack` 中并排塞入第 4 个「关闭」按钮会在窄屏挤压截断，且未明确 Web/iOS 详情页「关闭」按钮与「恢复推进/暂缓/先存着」的主次视觉权重。

#### 6. Milestone 检查
- 单一 Milestone `M1` 的串行边界清晰（无并行文件冲突），但 `M1` 范围列表需同步修正：① 补充 `packages/dsh-integration/src/index.ts`（传递 `timeZone` 给 `TaskExecutionDriver`）；② 将 `src/IM/ios/NanoIM/Client/IMNativeValidator.swift` 更正为实际生成产物 `src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js`（以及若新增枚举时的 `GeneratedContracts.swift` / `generated_contracts.rs`）。

---

### 历史问题闭环

N/A（首轮审查）。

---

### Issues

#### `R1-C1` [CRITICAL] `TaskExecutionDriver` 遗漏 `prompt()` 新字段透传，且 `post-compaction` / `waiting-refresh` 触发条件存在逻辑与接线漏洞
- **位置**：`design.md`（现状分析表第 4 行 L16、可复用能力 L35、接口与数据流 §2–§3 L160–161 & L180–194、Milestones L271）；对照源码 `packages/dsh-integration/src/task-execution.ts:46,115–132,168–176,183–198`、`packages/dsh-integration/src/index.ts:317,382`。
- **证据**：
  1. `packages/dsh-integration/src/task-execution.ts:196` 在构造 `task-execution` / `task-reminder` 的上下文 JSON 时使用显式字段白名单：
     `wait: { reason, schedule_id?, next_check_at?, asked_user_id? }`，直接丢弃 `kind`、`condition`、`expires_at`、`source_message_ids`。`design.md` 仅设计了新增的 `<active-task-checklist>`（`task-recovery`），遗漏同步扩展 `this.prompt()`。
  2. `design.md:182` 将 `post-compaction` 定义为“`deriveMessages()` 中存在 `compact-checkpoint` 且该 checkpoint 之后尚未出现任何 `task-recovery` / `task-execution` / `task-reminder`，且活跃 `doing` + `waiting` 非空”。若换窗发生时活跃任务为空（首步未注入），随后同窗内用户新建了一张 `waiting` 卡，则紧接着的下一轮仍满足“checkpoint 之后无 `task-recovery/task-execution/task-reminder` 且任务非空”，会错误地在中途刚建卡后立即触发一次 `post-compaction` 恢复。应将 `post-compaction` 限定在 `compact-checkpoint` 后的**首个模型步骤**（即该 checkpoint 之后尚无 `assistant/message` 且无 `task-recovery`/`task-execution`/`task-reminder`，或按已处理的 checkpoint seq/id 记录状态）。
  3. `design.md:183` 要求 `waiting-refresh` 判断“本窗最近一次任务投影发生于更早的本地自然日或距离超过 40 条消息”，并称扫描 `deriveMessages()`。但实际 `agent.session.deriveMessages()` 返回的 `Message` 对象不含事件时间戳（时间戳 `event.time` 位于 `agent.session.snapshotEvents()`，需配合 `agent.session.surface.nodes` 过滤当前窗可见事件，正如 `task-execution.ts:168–176` 的 `limitation()` 所做的那样）；同时 `TaskExecutionDriver`（`task-execution.ts:46`、`index.ts:382`）目前并未注入 `timeZone` 回调（`index.ts:317` 已持有 `this.ownerTimezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone`，但未传给 `TaskExecutionDriver`，`index.ts` 也未列入 `M1` 改动范围）。此外，“本轮 `ordinary` 包含人类消息/观察/外部事件唤醒”未写明 DSH 中的实际 `source` 判定（Global 的人消息与观察唤醒均为 `source.kind === 'nano-system' && source.channel === 'inbox'`，外部事件为 `channel === 'external_event'`，SingleThread 真人输入为 `isHumanSource(m.source)`）。
- **未修后果**：定时到期唤醒（场景 2/4/5）或换窗首步恰逢 `doing`/`schedule` 唤醒时，模型看不到 `condition`/`expires_at`/`source_message_ids` 导致无法核对原话与 5 态裁决；空任务换窗后新建任务会触发虚假中窗恢复；跨自然日防漂移刷新因缺少时间戳来源与 `timeZone` 接线无法按设计落地。

#### `R1-C2` [CRITICAL] IM Server 定时元数据保留在 `executeTransaction` 闭环断裂、`expireDueEventCues` 权限/时钟与通知语义未收口，且挂载在 `ProactiveCoordinator` 存在覆盖盲区
- **位置**：`design.md`（关键决策 3 L98–101、接口与数据流 §1 L135–141）；对照源码 `apps/im-server/src/task-graphs.ts:168,690–703,763–772,1026–1045`、`apps/im-server/src/task-notifications.ts:43–78`、`apps/im-server/src/gateway.ts:660–677`、`packages/personal-assistant/src/proactive-coordinator.ts:220–231`。
- **证据**：
  1. **编辑既有 `waiting` 卡片在 `executeTransaction` 仍会失败**：`design.md:137` 只说明在进入 `prepareWaits` 前回填 `owner_agent_id`/`session_id`/`next_check_at` 并在节点离线时跳过实时核验；但在 `apps/im-server/src/task-graphs.ts:1028–1038`，只要 `wait.reason`/`condition`/`expires_at` 任一变化，`sortedJsonUtf8(old.wait) === sortedJsonUtf8(n.wait)` 即为 `false`，随后 `executeTransaction` 强制要求 `waits` 中存在对应 `CheckedWait` 且 `Date.parse(checked.wait.next_check_at) > Date.now()`。若不同时在 `prepareWaits` 返回保留的 `CheckedWait` 并在 `executeTransaction` 对“未更改 `schedule_id` 与 `assignee` 的既有 `waiting` 节点”豁免 `> Date.now()` 复检，则节点离线或原 `next_check_at` 临近/刚过时编辑条件文本仍会报 `task_wait_schedule_invalid`。同理，`expires_at` 仅在变更时校验未来时间（`design.md:135`）不能写在无 `before` 入参的 `validateDocument(doc)`（`task-graphs.ts:168`），须明确落在持有 `before` 的 `prepareWaits` / `executeTransaction`。
  2. **`expireDueEventCues` 的 PA 权限作用域、客户端 `now_iso` 信任边界与 `taskNotices` 杂讯**：
     - `gateway.ts:665–667` 对 PA 的 `snapshot`/`pause` 传入 `policy`（`personalRead`），但 `gateway.ts:673–677` 禁止 PA 直接写共享会话（要求 `personal_reviewed_delivery_required`）。`design.md:140–141` 未明确 `task.execution.expire_waiting` 对 PA 是沿用 `policy` 还是限定在 PA 自身可写会话（`personal.conversation_id`），实施时极易与 `personalRead` 的写保护（`task-graphs.ts:617`）冲突或越过 PA 共享写审查边界。
     - `design.md:140` 直接信任节点发来的 `now_iso` 作为过期判据，未规定参数校验及生产隔离（在 `IM_PUBLIC_MODE=1` 或未启用隔离逻辑时钟的生产环境，应以 IM 服务端时钟为准或严格校验/收窄，仅在隔离非公网 E2E 允许传入逻辑时钟 `now_iso`）。
     - `apps/im-server/src/task-notifications.ts:43` 无条件把 `old?.assignee`（即 Agent 自身）加入 `attention`，仅 L44–47 对 `old?.status === 'proposed'` 做了自剔除；且 L78 在 `status` 转为 `closed` 并 `delete node.wait` 时会额外触发 `note('wait', '等待条件或下次检查时间已更新')`，导致自动收口系统消息出现自相矛盾的“等待窗口已过（已关闭）；等待条件或下次检查时间已更新”。需明确在 `taskNotices` 针对过期 `event_cue` 自动关闭同时剔除自身 `attention` 并抑制 `'wait'` 变更子句。
  3. **`ProactiveCoordinator` 触发点漏掉合法 `event_cue` 责任主体**：`packages/personal-assistant/src/proactive-coordinator.ts:220–231` 仅遍历 `mode === 'global'`，且 L228 在 `!isProactivePlanningEnabled(config)` 时直接返回、L231 在 `state.lastActivitySeq <= 0 || state.lastActivityAt <= 0` 时直接返回。将 `expireDueEventCues` 挂在 `ProactiveCoordinator` 夜间分支内会静默跳过：① 关闭了 `proactive_planning` 但启用 `task_graph` 的 Global Agent；② 尚无对话活动记录（如通过 UI 创建等待卡或重启后新 store）的 Agent；③ `single_thread` Agent 的过期 `event_cue` 卡片，违背 `specs/gateway/task-graphs.md:30–31`。应将 `expireDueEventCues` 放在 `TaskExecution`（由独立周期 tick + `logicalClock.tickNode` + 夜间节点触发），不依赖 `proactive_planning` 开关或 `lastActivitySeq > 0`。
- **未修后果**：用户在节点离线或原检查时间临近时无法编辑复合等待卡；PA 过期收口在共享会话权限与生产时钟信任面不明确并产生噪音通知；零对话活动/非主动规划/单会话 Agent 的过期 `event_cue` 仍残留为僵尸任务。

#### `R1-W1` [WARNING] `ToolReferences` 遗漏 `wait_asked_user` 投影及 `task_graph(get, view="scope")` 递归，导致向模型泄漏 36 位裸 UUID
- **位置**：`design.md`（现状分析表第 1/3 行 L13 & L15）；对照源码 `packages/personal-assistant/src/tool-references.ts:396–448`、`apps/im-server/src/task-graphs.ts:1620–1648`。
- **证据**：
  1. `design.md:13,138` 在 `projectNodeCard` 与 `get` 节点对象新增服务端只读投影 `wait_asked_user`（`{ type: 'user', id: <UUID>, display_name, user_id: <UUID> }`），但 `design.md:15` 未在 `ToolReferences.projectTaskGraphObject`（文中还误写为 `projectTaskObject`）的 `actorField` 列表（`tool-references.ts:396`：`['created_by', 'updated_by_actor', 'assignee']`）中补充 `'wait_asked_user'`。
  2. `task_graph(action="get")` 默认 `view="scope"`（`apps/im-server/src/task-graphs.ts:1620`），返回 `{ root, scope, breadcrumbs, children }`；而 `tool-references.ts:435–447` 的 `projectTaskGraphObject` 仅递归 `nodes`、`items`、`needs_you/stashed/active/goals/completed`、`feedback.tasks`，**未递归 `root`、`scope`、`breadcrumbs`、`children`**。一旦模型调用默认 `task_graph(action="get", graph_id=...)`，其中的 `wait.source_message_ids`、`wait.asked_user_id` 与 `wait_asked_user` 将直接返回原始长 UUID。
- **未修后果**：违反 `MAX_AGENT_ID_LENGTH = 8` 短引用契约；同一节点内 `wait.asked_user_id`（短引用）与 `wait_asked_user.id`（裸 UUID）不一致，且 `task_graph(get)` 返回的 `source_message_ids` 形态不统一。

#### `R1-W2` [WARNING] Delta-spec `specs/gateway/task-graphs.md` 在 `MODIFIED` Scenario `中断与换窗` 中丢失既有不变量
- **位置**：`docs/changes/feat-885-prospective-waiting-and-proactive-memory/specs/gateway/task-graphs.md:9–13`；对照 canonical `docs/specs/gateway/task-graphs.md:132–135`。
- **证据**：canonical `中断与换窗` 原有独立子句：`- **AND** 正常上下文换窗不改变状态、不额外创建无事件触发的自拍续跑`。`specs/gateway/task-graphs.md` 的 `MODIFIED` 替换版本删除了该子句，仅写了“在新窗口首个执行步骤向模型单次注入”，未明确保留“换窗动作本身不改写任务状态、也不主动发起无事件触发的自拍续跑”。
- **未修后果**：归并后 canonical 契约丢失换窗不自拍续跑的硬约束，后续演进可能误把换窗恢复做成主动唤醒模型。

#### `R1-W3` [WARNING] Agent Context 文案与短引用样例存在模式错配（SingleThread 无 `inbox` 工具，且消息短引用无 `m_` 前缀）
- **位置**：`design.md`（接口与数据流 §2–§3 L164、L177、L180、L191–192）；对照源码 `packages/personal-assistant/src/tool-references.ts:108–112`、`packages/dsh-integration/src/capabilities.ts:19–28`、`packages/dsh-integration/src/task-execution.ts:180–182`。
- **证据**：
  1. `design.md:177` 明确将“启用 `task_graph` 的 SingleThread 主会话”列为 `<active-task-checklist>` 消费者，但 L192 的模型可见指令固定写死 `"verify latest Inbox messages and original/revised messages via read_messages(message_id=...)"`。SingleThread 主会话并没有 `inbox` 工具；应像 `task-execution.ts:180–182` 一样按 `mode === 'global'` 区分提示语（Global 引导核对 Inbox + `read_messages`，SingleThread 引导核对当前会话最新消息 + `read_messages`）。
  2. `design.md:164,180,191` 将消息短引用写作 `m_xxx` / `"m_01abc2"`，而实际 `ToolReferences.messageRef`（`tool-references.ts:108–112`）生成的是**无前缀** 8 位 hex（如 `"01abc2ef"`）。若将该示例写法带入提示词或内置 Skill，会误导模型伪造 `m_` 前缀导致 `read_messages` 解析失败。
- **未修后果**：SingleThread 模型收到指向不存在工具的指令；Global/PA 模型在构造 `source_message_ids` 或调用 `read_messages` 时可能误拼 `m_` 前缀。

#### `R1-W4` [WARNING] 客户端生成契约路径有误、iOS 409 并发合并遗漏等待字段、Web/iOS `expires_at` 往返精度失真，以及 iOS 窄屏操作行拥挤
- **位置**：`design.md`（现状分析表 L13 & L19、接口与数据流 §1 L135 & §4 L208–212、五端对齐矩阵 L221、Milestones L271）；对照源码 `scripts/generate-client-contracts.ts:15,297–299`、`src/IM/ios/NanoIM/Client/IMNativeValidator.swift`、`src/IM/ios/NanoIM/Features/Tasks/{TaskModels.swift:521–592,TaskGraphView.swift:659–684}`、`src/IM/frontend/src/features/tasks/{task-editor.tsx,task-detail-drawer.tsx:585–607}`。
- **证据**：
  1. **iOS 生成产物路径错误**：`design.md` 5 处声称 `scripts/generate-client-contracts.ts` 生成 `src/IM/ios/NanoIM/Client/IMNativeValidator.swift`。实核 `IMNativeValidator.swift` 是手写封装，`scripts/generate-client-contracts.ts:15,297–299` 实际生成的是 `src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js`、`src/IM/ios/NanoIM/Client/GeneratedContracts.swift` 与 `apps/desktop/src/generated_contracts.rs`。
  2. **iOS 逐字段并发合并缺口**：`docs/specs/im/task-graphs.md:296–299` 要求 iOS 编辑遇 409 冲突时逐字段比较并保留本地修改。目前 `TaskEditField` / `TaskConflict`（`TaskModels.swift:521–592`）仅覆盖 `title`/`description`/`result`/`status`/`assignee`。`TaskEditorView` 新增可编辑 `wait.reason`/`condition`/`expires_at` 后若不扩展 `TaskEditField` 与 `TaskConflict`，冲突刷新会静默丢弃或跳过用户对等待条件的修改。
  3. **`expires_at` 未触碰却因精度往返触发校验失败**：`design.md:135` 依赖 `expires_at === old.wait.expires_at` 放行对临近/已过期卡片的其他字段编辑。Web `<input type="datetime-local">` 只有分钟精度且无原始时区偏移，把 `"2026-12-08T23:59:59+08:00"` 往返成 `"2026-12-08T15:59:00.000Z"` 后字符串已变化；iOS `DatePicker` 同理。设计需明确 Web/iOS 编辑器追踪 `expires_at` 是否被用户修改（未改时原样透传 `old.wait.expires_at`，显式清空时发 `null`），且当用户在编辑器中把状态从 `waiting` 改离时隐藏等待区并不提交 `wait`。
  4. **iOS 详情操作行窄屏挤压与按钮层级未定义**：`TaskGraphView.swift:659–684` 将 `waiting` 操作（`恢复推进`、`暂缓`、`先存着`）放在单行不折行的 `HStack(spacing: 8)` 中，直接追加第 4 个 `关闭` 按钮会在 375pt iPhone 屏（尤其英文文案）造成挤压或截断；同时 Web（`task-detail-drawer.tsx:585–607`）与 iOS 均未明确 `关闭` 的次级/弱化视觉样式以防误点，需明确折行布局与主次层级。
- **未修后果**：生成产物清单误导 worker 与 `check_platform_parity.py` 核对；iOS 409 冲突丢失等待条件草稿；用户修改过期/临期等待卡标题时无端报错；iPhone 窄屏按钮挤压截断。

---

### Recommendations

- **`R1-R1`**：考虑将 `TASK_WAIT_KINDS` 注册进 `packages/product-contracts/src/client-parity.ts` 的 `CLIENT_CONTRACT_ENUM_SPECS`（如 `TaskWaitKindContract`），由 `scripts/generate-client-contracts.ts` 自动生成 Swift/Rust 强类型 `WireEnum`，避免 iOS 手写字符串分支与服务端漂移。
- **`R1-R2`**：在 `apps/im-server/src/task-graphs.ts:478–504` 的 `summary()` 中一并为 `root.wait?.asked_user_id` 投影 `wait_asked_user`，使 `create`/`apply` 响应与 `focus`/`list`/`get` 的节点形状完全一致。
- **`R1-R3`**：在 `design.md` Runbook 与 `M1` 中补充 `scripts/verify_prospective_waiting_8_scenarios.py` 确定性触发场景 1/3 上下文换窗的方式（例如通过可控 `context_window` 配置或原生 `new_context`），并在脚本中直接解析 `$nano_llm_logs` 断言同窗内 `<active-task-checklist>` 精确出现 1 次，将 KV Cache 前缀稳定纳入自动化证据。


---

### Author Resolutions (Round 1)

- **`R1-C1`**: `accepted` — 在 `design.md`（现状分析、关键决策 2、接口与数据流 §3、Milestones）同步补齐：① `TaskExecutionDriver.prompt()` 透传全部新增 `wait` 字段；② `post-compaction` 严格限定为 `compact-checkpoint` 后的首个模型步骤（扫 `snapshotEvents()` + `surface.nodes` 确认尚无 `assistant/message` 与任务投影，并记录已处理 checkpoint seq 杜绝空任务换窗后中窗误触发）；③ `waiting-refresh` 改用 `snapshotEvents()` + `surface.nodes` 的 `event.time`，由 `packages/dsh-integration/src/index.ts` 注入 `timeZone` 回调（纳入 M1 范围），并明确 Global/SingleThread 的 `ordinary` 来源判定。
- **`R1-C2`**: `accepted` — 在 `design.md`（现状分析、关键决策 3、接口与数据流 §1–§2、风险与回退、Milestones）同步修正：① 将 `expires_at` 未来时间校验与未变更 `schedule_id` 的元数据保留拆至持有 `before` 的 `prepareWaits` + `executeTransaction`（通过 `preserved: true` 双段放行）；② 明确 `expireDueEventCues` 对 PA 严守 `personal.conversation_id` 直接写边界、生产/`IM_PUBLIC_MODE=1` 强制服务端时钟、隔离逻辑时钟模式才采信 `now_iso`，并修正 `taskNotices` 剔除自身 `attention` 及在离开 `waiting` 时抑制冗余 `'wait'` 变更子句；③ 将 `expireDueEventCues` 挂载迁移至 `TaskExecution`（覆盖全部启用 `task_graph` 的 `global`/`single_thread` Agent，不依赖 `proactive_planning` 或 `lastActivitySeq > 0`），由节点周期 timer 与 `logicalClock.tickNode` 共同驱动。
- **`R1-W1`**: `accepted` — 在 `design.md` 现状分析、关键决策 4 与接口与数据流 §2 明确更新 `ToolReferences.projectTaskGraphObject`：将 `'wait_asked_user'` 加入 `actorField`，并补齐 `root`、`scope`、`breadcrumbs`、`children` 递归投影以覆盖 `task_graph(get, view="scope")`。
- **`R1-W2`**: `accepted` — 在 `specs/gateway/task-graphs.md` 的 `MODIFIED` Scenario `中断与换窗` 中完整恢复既有不变量 `- **AND** 正常上下文换窗不改变状态、不额外创建无事件触发的自拍续跑`。
- **`R1-W3`**: `accepted` — 在 `design.md` 接口与数据流 §2–§3 中按 `mode === 'global'` 区分 `<active-task-checklist>` 提示语（SingleThread 不提 `inbox`），并将全部消息短引用样例修正为 `ToolReferences.messageRef` 实际生成的无前缀 8 位 hex（如 `"01abc2ef"`）。
- **`R1-W4`**: `accepted` — 在 `design.md` 全文（现状分析、接口与数据流 §1/§4、五端对齐矩阵、Milestones）修正：① 生成产物路径更正为 `src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js`、`src/IM/ios/NanoIM/Client/GeneratedContracts.swift` 与 `apps/desktop/src/generated_contracts.rs`；② 扩展 iOS `TaskEditField` / `TaskConflict` 覆盖等待字段实现 409 逐字段并发合并；③ Web/iOS 编辑器追踪 `expiresDirty` 原样透传未修改的 `expires_at`，且离开 `waiting` 时隐藏并不提交 `wait`；④ 明确 Web/iOS 详情快捷「关闭」按钮采用次级弱化样式与可折行布局防 iPhone 窄屏挤压。
- **`R1-R1`**: `accepted` — 将 `TASK_WAIT_KINDS` 注册进 `packages/product-contracts/src/client-parity.ts` 的 `CLIENT_CONTRACT_ENUM_SPECS`（`TaskWaitKindContract`），由 `scripts/generate-client-contracts.ts` 自动生成 Swift/Rust 枚举。
- **`R1-R2`**: `accepted` — 在 `apps/im-server/src/task-graphs.ts` 的 `summary()` 一并投影 `wait_asked_user`，与 `projectNodeCard()` / `get()` 保持形状一致。
- **`R1-R3`**: `accepted` — 在 `design.md` Runbook 与 `M1` 补充 `scripts/verify_prospective_waiting_8_scenarios.py` 确定性换窗触发方式及 `$nano_llm_logs` 同窗单次注入自动化断言。


---

## Round 2

### Metadata

- **Reviewer**: independent Gate 2 Design Reviewer (`change-design-reviewer` + design-mode `agent-context-review` & `frontend-experience-review`)
- **Review Target**: `docs/changes/feat-885-prospective-waiting-and-proactive-memory/`（修订后的 `design.md`、`specs/gateway/task-graphs.md` 及 `Author Resolutions (Round 1)`）
- **review_mode**: `delta`
- **mode_reason**: 需求（`spec.md`）与核心架构边界未变；本轮修订为针对 Round 1 全部 2 CRITICAL / 4 WARNING / 3 Recommendations 的有界接口与接线修正（含将过期驱动由 `ProactiveCoordinator` 迁移至 `TaskExecution`、扩展 `TaskExecutionDriver` `snapshotEvents()`/`timeZone` 接线、新增 `TaskWaitKindContract` 枚举与恢复 `specs/gateway/task-graphs.md` 既有不变量），故采用 `delta` 模式核验全部历史问题闭环及改动波及面。
- **started_at**: `2026-12-07T17:45:07+09:00`
- **completed_at**: `2026-12-07T17:45:58+09:00`
- **duration**: `51s`

### Verdict

**Approved** — `0 CRITICAL` / `0 WARNING` / `0 Recommendations`

---

### Coverage 与证据

- **本轮 delta 复核范围**：
  - `design.md` 全部修订区段（现状分析 L13–20、既有约束 L26–28、可复用能力 L34–38、架构总览 L65–83、关键决策 1–5 L87–105、接口与数据流 §1–§4 L128–232、五端对齐矩阵 L238–242、本次审查安排 L248–249、风险与回退 L264–265、Runbook L276–281、Milestones L291）与 `specs/gateway/task-graphs.md`（L9–14）。
  - 核实新增波及点：`scripts/e2e-up.sh:337` 启动 `apps/im-server` 时透传 `env: process.env`，Runbook L276 传入的 `NANO_E2E_LOGICAL_CLOCK=1` 可直接到达 `apps/im-server`，与 `design.md:144` 时钟边界判定闭环；`packages/dsh-integration/src/index.ts` 已纳入 `M1` 范围并将 `timeZone` 回调传入 `TaskExecutionDriver`；`apps/desktop/src/generated_contracts.rs`、`src/IM/ios/NanoIM/Resources/NativeHTTPValidation.js` 与 `src/IM/ios/NanoIM/Client/GeneratedContracts.swift` 均已与 `scripts/generate-client-contracts.ts:15,297–299` 对齐。
  - **Agent Context（Design Mode）**：`TaskExecutionDriver.prompt()` 全字段透传、`post-compaction` 首步限定 + `recoveredCheckpointSeq` 防中窗误触、`waiting-refresh` 基于 `snapshotEvents()` + `surface.nodes` 与 `timeZone()`、Global/SingleThread 模式分语、无前缀 8 位 hex 短引用样例以及 `ToolReferences.projectTaskGraphObject` 覆盖 `wait_asked_user` 与 `view="scope"` 递归，均已闭环无新缺陷。
  - **Frontend / iOS Experience（Design Mode）**：Web/iOS `expiresDirty` 精度保护、离态隐藏 `wait`、iOS `TaskEditField` / `TaskConflict` 逐字段 409 合并、iOS `TaskGraphView` 折行布局防 375pt 挤压及次级弱化「关闭」按钮权重均已明确，原型边界判断沿用 Round 1 结论。
- **未受影响项**：`spec.md`、`specs/gateway/agent-capabilities.md`、`specs/im/task-graphs.md`、架构依赖红线与一次性部署迁移判断均未变更，`retained_from: Round 1`（原审查证据继续有效）。

---

### 历史问题闭环

| Issue ID | Author Resolution | 本轮证据 | 状态 |
| --- | --- | --- | --- |
| `R1-C1` | `accepted` — 补齐 `prompt()` 透传、`post-compaction` 首步限定 + `recoveredCheckpointSeq`、`waiting-refresh` 改用 `snapshotEvents()` + `surface.nodes` + `index.ts` `timeZone()` 注入及 `ordinary` 来源判定 | `design.md:16,34–35,67,92–94,178,198–201,291` 已逐项落实并与 `packages/dsh-integration/src/{task-execution.ts,index.ts}` 接线一致 | `closed` |
| `R1-C2` | `accepted` — 拆清两段校验与 `preserved: true` 双段保留；明确 `expireDueEventCues` PA 私人空间写边界、生产服务端时钟边界及 `taskNotices` 自剔除与 `'wait'` 守卫；迁移驱动至 `TaskExecution` 覆盖全模式 Agent | `design.md:14–15,26,34,66,96–98,129–149,160–161,264–265,276,291` 已完整闭环，且实核 `scripts/e2e-up.sh:337` 透传 `NANO_E2E_LOGICAL_CLOCK=1` 至 `apps/im-server` | `closed` |
| `R1-W1` | `accepted` — 修正方法名 `projectTaskGraphObject`，补齐 `'wait_asked_user'` 与 `root`/`scope`/`breadcrumbs`/`children` 递归投影 | `design.md:15,36,100–101,153–158` 已完整覆盖默认 `view="scope"` 投影，消除 36 位裸 UUID 泄漏 | `closed` |
| `R1-W2` | `accepted` — 在 `specs/gateway/task-graphs.md` 恢复既有不变量 | `specs/gateway/task-graphs.md:12` 已完整恢复 `- **AND** 正常上下文换窗不改变状态、不额外创建无事件触发的自拍续跑`，与 `docs/specs/gateway/task-graphs.md:135` 一致 | `closed` |
| `R1-W3` | `accepted` — 按 `mode === 'global'` 区分提示语，并将全部短引用样例修正为无前缀 8 位 hex | `design.md:16,176,182,204,211–212,248,281` 已修正，SingleThread 不再提及 `inbox`，消息短引用统一为 `"01abc2ef"` 形态 | `closed` |
| `R1-W4` | `accepted` — 修正 iOS 生成产物路径、补齐 iOS 409 逐字段并发合并等待字段、新增 Web/iOS `expiresDirty` 精度保护与 iOS 折行布局及弱化「关闭」样式 | `design.md:13,18–19,28,103–104,128,227–232,238–241,291` 全部落实，5 处错误路径已清零并同步至 `M1` | `closed` |
| `R1-R1` | `accepted` — 注册 `TaskWaitKindContract` 到 `CLIENT_CONTRACT_ENUM_SPECS` | `design.md:13,87–88,128,239–241,291` 已采纳 | `closed` |
| `R1-R2` | `accepted` — `summary()` 同步投影 `wait_asked_user` | `design.md:14,100,141` 已采纳 | `closed` |
| `R1-R3` | `accepted` — Runbook 与 `M1` 明确确定性换窗触发与 `$nano_llm_logs` 单次注入断言 | `design.md:20,215,280,291` 已采纳 | `closed` |

---

### Issues

无。

---

### Recommendations

无。
