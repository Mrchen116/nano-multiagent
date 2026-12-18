# Design Review: feat-1021-task-managed-schedules-and-waiting-notices

## Round 1

### Metadata
- **reviewer**: Independent Design Reviewer (Antigravity `change-design-reviewer` subagent; merged `agent-context-review` design-mode check)
- **target**: `docs/changes/feat-1021-task-managed-schedules-and-waiting-notices/{spec.md,design.md,specs/gateway/task-graphs.md,specs/gateway/heartbeat-cron.md,specs/im/task-graphs.md,milestones/M1/.gitkeep}`
- **review_mode**: `full`
- **mode_reason**: Gate 2 Round 1 首次独立设计审查，按流程执行全量核对。
- **started_at**: `2026-12-19T03:12:14+09:00`
- **completed_at**: `2026-12-19T03:18:01+09:00`
- **duration**: `5m47s`

### Verdict
- **Verdict**: `Issues Found`
- **Issues**: `4 CRITICAL` / `3 WARNING` / `2 Recommendations`

### Coverage 与证据
- **现状与真实产品组装入口核对**：
  - 核查 `packages/personal-assistant/src/{global-agent.ts,personal-assistant.ts,task-execution.ts,runtime-assembly.ts,store.ts,schedule-deletions.ts,tool-references.ts,proactive-coordinator.ts}`、`packages/dsh-integration/src/{index.ts,cron-owners.ts,product-bridge.ts,task-execution.ts,features/task-graph-schema.ts,features/task-graphs.ts,features/cron.ts}`、`packages/cli-runtime/src/{mcp/task-graph-schema.ts,mcp/host-gateway.ts,runtime/cli-main-runtime.ts,runtime/prompt-builder.ts,scheduler/host-scheduler.ts}`、`packages/product-contracts/src/{runtime-rpc.ts,runtime-product-call.ts,runtime-rpc-schedule.ts,im-gateway-inputs.ts,im-chat-frames.ts}`、`apps/im-server/src/{personal-actions.ts,task-graphs.ts,task-notifications.ts,gateway.ts}`、`apps/node/src/main.ts`、`evals/{pa-eval-rig.ts,owner-chat-product.ts,dolphinbench/service.ts}` 与 `src/IM/frontend/src/features/tasks/task-editor.tsx`。
  - 发现 4 处真实接线阻断缺陷（`R1-C1`–`R1-C4`）与 2 处生命周期/现状偏差（`R1-W2`）。
- **架构与职责边界判断**：
  - **总体方向成立**：将任务托管提醒编排层 `TaskManagedSchedules` 放在节点侧 `packages/personal-assistant`、复用 `RuntimePort` `schedule.command` / `HostScheduler` / `NodeStore` 与 `assemblePersonalAssistantRuntime`，保持“IM 不是调度源”、零 DSH fork/private import、不破坏 `im-task-http.ts` 客户端 HTTP 契约，职责边界与能力复用选择合理，未引入多余服务层或第二套调度器。
  - **需补齐的边界接缝**：`packages/product-contracts/src/runtime-product-call.ts` 是 DSH / CLI 与 Node 间 `product.call` 的强校验边界（`R1-C4`）；`apps/im-server/src/personal-actions.ts` 的 `preparePureOwnerPrivate` 与 `apps/im-server/src/task-graphs.ts` 的 `applyOperations` / `prepareWaits` / `execution` 快照校验存在未闭合接缝（`R1-C1`、`R1-C2`、`R1-C3`）。
- **用户约束与需求覆盖**：
  - `spec.md` Q1–Q5 全部映射到设计决定；Q4 明确 Web/iOS 不新增直控闹钟控件，无需 `prototype.html`（未为流程生造原型，符合原型边界）。
- **Agent Context Engineering（design-mode 并入检查）**：
  - 静态前缀稳定性、`ToolReferences` 短引用正交性、`managed_schedules` 回执设计、`schedule_edit` 错误引导与真实 `.zstd` 轨迹验证规划整体扎实；但遗漏了 4 处模型可见提示/工具描述面（DSH/CLI `schedule_edit` 工具描述、DSH `task-execution.ts` 定时唤醒提示、CLI `prompt-builder.ts`、`proactive-coordinator.ts`）以及 `create` 阶段默认 `prompt` 尚未拿到 `graph_id` 的时序细节（`R1-W3`）。
- **五端对齐矩阵、审查安排与录屏计划**：
  - 五端矩阵 5 行精确匹配且处置方式合理；`本次审查安排` 已正确纳入 `change-code-review` + `agent-context-review` + `product-journey-review` 并以 `--profile daily` 真实模型与 `.zstd` 原始轨迹取证（未降级为静态/桩验）；`关键旅程录屏` 与用户可见变化相称。
- **Delta-spec 与 Milestone 核对**：
  - `specs/gateway/task-graphs.md` 锚定正确并保留了对应 Requirement 下全部既有 Scenario。
  - `specs/gateway/heartbeat-cron.md` 与 `specs/im/task-graphs.md` 在 `## MODIFIED Requirements` 下漏保留 canonical 中仍适用的 11 条与 9 条 Scenario（`R1-W1`）。
  - `M1` 并行组单里程碑无冲突，但 `M1` 范围缺少 `packages/product-contracts`（`R1-C4`）及上述遗漏提示文件（`R1-W3`）。
  - 另运行 `python3 scripts/docs_check.py` 核验：本 unit 文档本身无 broken link 或格式报错（现有 5 条 broken link 均属 `docs/research/studies/` 历史基线问题）。

### 历史问题闭环
无（Round 1 首次审查）。

### Issues

#### `R1-C1` [CRITICAL] `reconcileAgent` 调用不带 `conversation_id` 的 `task.execution.snapshot` 在 `single_thread` 模式下必然失败，且未防 `lifecycle` 停用空列表误删
- **具体位置**：`design.md` §现状分析（可复用能力表第 5 行）、§接口与数据流 #3（`reconcileAgent(agentId)`）。
- **证据**：
  - `design.md` 断言“`task.execution.snapshot`（不传 `conversation_id`）已跨会话返回该 Agent 全部活跃 `doing`/`waiting` 责任”，并设计 `reconcileAgent(agentId)` 传 `conversation_id: undefined` 拉取快照，失败则跳过。
  - 实查 `apps/im-server/src/task-graphs.ts:919`：
    ```ts
    if(action==='execution'&&p.work_mode!=='global' && !args.conversation_id)
      fail('conversation_required','SingleThread execution requires its bound conversation');
    ```
  - 实查 `apps/im-server/src/task-graphs.ts:920`：当 `lifecycle(db, actor.id).desired !== 'enabled'` 时，`task.execution.snapshot` 直接返回成功空集 `{ items: [] }`（而非错误）。
- **未修后果**：
  - 所有 `single_thread` 助手的 `reconcileAgent` 都会 100% 触发 `conversation_required` 并静默跳过，真人在 Web/iOS 关闭、暂缓、恢复或删除 `single_thread` 助手的 `waiting` 任务后，底层托管闹钟永远不会自动清理（直接违背 `spec.md` 场景 5 与验收标准 4）。
  - 若停用中的 Agent 在重连或边界时机进入对账，IM 返回 `{ items: [] }` 会被误判为“已无活跃等待任务”而误清记录；需在 `task_managed_schedules` 持久化 `conversation_id`（并在 `single_thread` 模式下按 `conversation_id` 逐会话拉取或扩展 IM 对账查询能力）且在入口显式守卫 `store.lifecycle.allowed(agentId)`。

#### `R1-C2` [CRITICAL] PA 在非自身私聊的其他纯主人私有会话写任务走 `preparePureOwnerPrivate` 立即提交，未物化的 `wait.schedule` 会直接报错失败
- **具体位置**：`design.md` §现状分析（`apps/im-server/src/personal-actions.ts`）、§关键决策 #4、§接口与数据流 #2（路径 B）。
- **证据**：
  - `design.md` 仅区分了两类 PA 路径：自身私聊（`prepare` 返回 `owner_private: true` 后退回直写）与共享群（`prepare` 冻结 `wait.schedule` → `review` → `commitChecked` 合并 `resolved_managed_schedules`）。
  - 实查 `apps/im-server/src/personal-actions.ts:455-501` 与 `549-550`：对于 `destination !== b.conversation_id` 但 `isPureOwnerPrivateConversation(db, destination, b.owner_id, b.agent_id) === true` 的会话（例如仅含主人与同主人 `owner_only` 助手的私有群或 1:1 私聊，见 `docs/specs/gateway/personal-agent.md:73-75`），`prepareChecked` 会进入 `preparePureOwnerPrivate`，**在 `pa.action.prepare` 阶段直接同步执行 `taskService.prepareWaits` 与 `taskService.executeDelegated` 并返回 `state: 'confirmed'`**，完全不走 `review` 与 `commitChecked`。
  - 同时 `apps/im-server/src/gateway.ts:947-950` 拦截了所有 `destination !== personal.conversation_id` 的 `task_graph.command`，使 `preparePureOwnerPrivate` 成为此类纯主人私有会话的唯一写入入口。
  - 此时 Node 传入 `pa.action.prepare` 的 `command.arguments` 仍含未物化的 `wait.schedule`，`prepareWaits` → `validateDocument`（`apps/im-server/src/task-graphs.ts:216`）会立刻以 `invalid_arguments: Unknown fields in wait` 拒绝。
- **未修后果**：PA 在主人私有群或与 `owner_only` 助手的私有会话中通过 `wait.schedule` 建卡/改期全部 100% 报错失败。需在设计中闭合此路径（例如对纯主人私有会话返回 `{ owner_private: true, conversation_id: destination }` 并让 `gateway.ts:949` 同步放行经原子复核的 `isPureOwnerPrivateConversation`，或在 `preparePureOwnerPrivate` 对含 `wait.schedule` 的任务不提前提交、交由 Node 先物化后再经免审原子路径提交）。

#### `R1-C3` [CRITICAL] `apply` 更新既有托管提醒节点存在三条未闭合缺陷：纯文案修订误删闹钟、PA `wait.schedule: null` 校验失败、原地改期探测异常静默保留旧时间
- **具体位置**：`design.md` §接口与数据流 #1（省略 vs `null` 语义）、§接口与数据流 #2、§现状分析（`apps/im-server/src/task-graphs.ts`、`apps/im-server/src/personal-actions.ts`）。
- **证据**：
  1. **省略 `wait.schedule` 误删既有托管闹钟**：`design.md:139` 承诺“已有托管闹钟的 `waiting` 节点做 `apply` 时省略 `wait.schedule` 且未清 `schedule_id` → 保留既有托管闹钟不变（纯改文案/条件/截止时间不会误删闹钟）”。但实查 `apps/im-server/src/task-graphs.ts:424`（`Object.assign(n, p)` 整对象替换 `n.wait`）及 `1188-1193`（当 `n.wait.schedule_id == null` 时删除 `schedule_id`/`owner_agent_id`/`session_id`/`next_check_at`）：当模型按单入口规范只传 `patch: { status: 'waiting', wait: { reason: '...', condition: '...' } }`（省略 `schedule` 与 `schedule_id`）时，若 Node 未主动查询 `task_managed_schedules` 并回填既有 `schedule_id`，IM 会清除任务卡的 `schedule_id`，随后触发 `task.execution.changed` → `reconcileAgent` 将本地托管闹钟直接删除！该问题同时影响直写路径与 PA 共享群路径。
  2. **PA 共享群冻结 `wait.schedule: null` 未剥离**：`design.md:16,109` 仅描述在 `commitChecked` 中把冻结提案里的 `wait.schedule` 替换为 `resolved_managed_schedules[nodeKey]`，未说明当冻结提案为 `wait.schedule: null`（取消托管提醒但保持 `waiting`）时必须在 `commitChecked` 中剥离 `schedule` 键并清除 `schedule_id`；否则 `validateDocument`（`task-graphs.ts:216`）会以 `Unknown fields in wait` 拒绝。同时需明确 `nodeKey` 在 `create` 根节点、`create.operations(add_task)` 与 `apply.operations(add_task / update_task / @client_ref)` 下的精确编码规则。
  3. **原地改期在 IM `prepareWaits` 静默回退旧 `next_check_at`**：实查 `apps/im-server/src/task-graphs.ts:787-844`，当 `old.wait.schedule_id === n.wait.schedule_id && sameActor(old.assignee, n.assignee)` 时（原地改期必然命中此分支），若 `this.execution.inspect` 失败或校验不通过，代码会进入 `else` 分支设置 `preserved: true` 并静默保留 `old.wait.next_check_at`，导致 IM 提交成功但仍展示旧时间、而本地调度器已改为新时间。
- **未修后果**：模型常规修订等待原因/条件会意外删光闹钟；PA 共享群无法用 `wait.schedule: null` 取消提醒；原地改期遇到检查异常时静默造成任务卡与本地闹钟时间分裂。

#### `R1-C4` [CRITICAL] `schedule.guard` 未纳入 `packages/product-contracts/src/runtime-product-call.ts`，编译与 stdio 线协议校验均会阻断
- **具体位置**：`design.md` §现状分析（涉及范围 & 既有约束）、§接口与数据流 #1（`schedule.guard`）、§Milestones（M1 范围）。
- **证据**：
  - `design.md` 计划在 DSH `cron.ts` 调用 `child.nanoProduct.call('schedule.guard', { id })`、CLI `host-gateway.ts` 调用 `onProductCall('schedule.guard', { id })`，并在 `GlobalAgent` 处理 `call.method === 'schedule.guard'`；但全文 `涉及范围` 与 `M1` 均未列出 `packages/product-contracts`。
  - 实查 `packages/product-contracts/src/runtime-product-call.ts:40-195` 与 `packages/product-contracts/src/runtime-rpc.ts:321`：`ProductCallMethod = keyof typeof productCalls`，且每次 stdio `product.call` 收发两端都执行 `checkProductCall` 强枚举校验 `z.enum(Object.keys(productCalls))`。
  - 同时 `packages/product-contracts/src/im-gateway-inputs.ts:71` 声明了 `pa.action.commit` 的输入契约；虽当前非 strict 解析不拒未知字段，将可选 `resolved_managed_schedules` 纳入 schema 才能保持网关输入契约清单一致。
- **未修后果**：不修改 `packages/product-contracts/src/runtime-product-call.ts`，`dsh-integration`、`cli-runtime`、`personal-assistant` 均无法通过 TypeScript 编译，且 stdio 运行期每次 `schedule_edit` 都会因 `Invalid product.call` 抛出异常。

#### `R1-W1` [WARNING] Delta-spec `specs/gateway/heartbeat-cron.md` 与 `specs/im/task-graphs.md` 在 `MODIFIED Requirements` 下遗漏 20 条仍适用的 canonical Scenario
- **具体位置**：`docs/changes/feat-1021-task-managed-schedules-and-waiting-notices/specs/gateway/heartbeat-cron.md`、`docs/changes/feat-1021-task-managed-schedules-and-waiting-notices/specs/im/task-graphs.md`。
- **证据**：
  - `docs/specs/gateway/heartbeat-cron.md` 的 `Heartbeat 由 Feature 启停，Cron 按有效工具与已保存安排执行` 包含 12 条 Scenario，但 delta-spec 的 `MODIFIED Requirements` 仅保留 1 条既有 Scenario + 1 条新增 Scenario，遗漏了其余 11 条仍适用的 Scenario（`原主对话到期执行`、`主对话重启后继续定时任务`、`关闭两项 Feature 且无调度工具或待处理安排`、`过期一次性任务恢复后补发`、`周期任务错过多个周期不刷屏回填`、`定时任务不获得实时人工同意`、`新会话不静默改绑旧安排`、`Heartbeat有事才在正确上下文冒泡`、`Heartbeat忙碌、窗口外和无事静默`、`Heartbeat节律和任务内容来源不变`、`自动工作沿用模型备用策略`）。
  - `docs/specs/im/task-graphs.md` 的 `任务协作通知使用所属会话的一条系统消息` 包含 10 条 Scenario，但 delta-spec 的 `MODIFIED Requirements` 仅保留 1 条既有 Scenario + 1 条新增 Scenario，遗漏了其余 9 条仍适用的 Scenario（`待拍板时更换决策人`、`推进中的任务退回待办`、`改派双方获知`、`父任务暂停或关闭`、`结果向上反馈`、`人类裁决或删除待拍板提议卡同步覆盖原提议人并与 Agent 自清理区分`、`成员失去任务处理资格`、`操作者自建自领后失权`、`无业务变化与通知后的行动`）。
- **未修后果**：按 delta-spec 归并规则，`MODIFIED Requirements` 替换原 Requirement 块时将误删 20 条长期契约 Scenario。须在两份 delta-spec 中完整保留所有仍适用的既有 Scenario。

#### `R1-W2` [WARNING] `TaskManagedSchedules` 生命周期边界存在 4 处缺口与 2 处现状 API 命名偏差
- **具体位置**：`design.md` §现状分析（涉及范围）、§关键决策 #2、§接口与数据流 #1/#2/#3、§风险与回退 #2。
- **证据**：
  1. **内部子 Agent 调用 `wait.schedule` 未定义**：`GlobalAgent.call`（`packages/personal-assistant/src/global-agent.ts:1495-1506`）允许内部 child（`call.sessionId !== call.rootSessionId`）调用 `task_graph`，而原生 Schedule 禁止子 Agent 创建（`cron.ts:124` `subagent_session`，且主 Agent 独占等待安排）。方案未说明子 Agent 传入 `wait.schedule` 时应明确拒绝（避免静默替根会话建闹钟或绑定到子会话导致校验失败）。
  2. **引擎热切换 `rebindManagedSchedules` 漏掉 Global 模式及多会话映射，且 `purgeAgent` 漏清两张新表**：`design.md:13,17` 仅写“在 SingleThread 切换引擎时提供 `rebindManagedSchedules`”，但实查 `apps/node/src/main.ts:1886-1917` 与 `packages/personal-assistant/src/store.ts:499-538`，`store.rotateAgentSessions` 与 `hostScheduler.rebindAgentSessions` 对 **Global 与 SingleThread 均生效**（且 SingleThread 存在多会话逐条轮换）；此外 `store.purgeAgent`（`store.ts:299-322`）需同步清理 `task_managed_schedules` 与 `task_managed_schedule_ops`。
  3. **崩溃恢复对账漏掉“IM 已提交但本地仍 `prepared`”的晋升分支**：`design.md:101,278` 仅说明对超宽限期且未落入活跃任务的 `prepared` 账本行回收闹钟，未说明若崩溃前 IM 实际已提交成功（重连 `task.execution.snapshot` 中存在 `wait.schedule_id === entry.schedule_id` 的活跃 `waiting` 任务），对账必须将其回填写入 `task_managed_schedules` 并标记 `committed`，否则该任务将永久失去 `schedule.guard` 保护与后续离态自动清理。
  4. **禁用 `cron_scheduling` / `schedule_create` 时的能力门禁未声明**：当用户关闭 `cron_scheduling` 与 `schedule_*`、仅单独勾选 `task_graph` 工具时（`docs/specs/gateway/task-graphs.md:24`），生产 `HostScheduler`（`host.schedule.command`）不检查 `toolAllowlist`，而逻辑时钟 `CronOwners.createAtLogicalClock` 会因未挂载服务报错；设计需明确 `wait.schedule` 的前置能力校验口径，避免生产与逻辑时钟行为不一致或绕过能力关闭。
  5. **现状命名小偏差**：`design.md` 多处引用 `GlobalAgentRuntime.product`（实际为 `GlobalAgent.call` / `GlobalAgent.execute`，`packages/personal-assistant/src/global-agent.ts:1494,1828`）与 `store.ownerTimezone(ownerId)`（实际为无参 getter `store.ownerTimezone`，`packages/personal-assistant/src/store.ts:325`）。
- **未修后果**：子 Agent 越界/报错行为未定、Global 切换引擎后托管闹钟失配、删除 Agent 残留脏表、崩溃恢复后部分托管闹钟失去守卫与自动清理、生产与评测能力门禁分叉。

#### `R1-W3` [WARNING] Agent Context 设计遗漏 4 处模型可见提示/工具描述面，且 `create` 默认 `prompt` 时序不可用 `graph_id`
- **具体位置**：`design.md` §现状分析（涉及范围）、§接口与数据流 #1（line 129）与 #4（Agent Context 设计与影响说明）、§Milestones（M1 范围）。
- **证据**：
  1. `packages/dsh-integration/src/features/cron.ts:94-95`（`EDIT_DESCRIPTION`）与 `packages/cli-runtime/src/mcp/host-gateway.ts:346`（`schedule_edit` description）未告知模型“任务托管提醒须经 `task_graph` 修改/取消，不可用 `schedule_edit`”，易导致模型先误调 `schedule_edit` 多浪费一轮工具往返。
  2. `packages/dsh-integration/src/task-execution.ts:178`（`schedulePrompt` 到期唤醒注入文本）仍写 `"or establish an appropriate next Schedule if timed waiting is still needed"`，直接诱导模型在定时复查延期时另调 `schedule_create` 而非原地调 `task_graph` 的 `wait.schedule`。
  3. `packages/cli-runtime/src/runtime/prompt-builder.ts:94-95`（外部 CLI 主 Agent 实际消费的任务系统指令，CLI 不消费 DSH 的 `nano-task-graphs` 段）未同步补充 `wait.schedule` 单入口与禁止 `schedule_edit` 绕过的引导。
  4. `packages/personal-assistant/src/proactive-coordinator.ts:103-104`（轻量记账唤醒引导）仍写 `"item-specific native schedules in your private task_graph and schedule tools"`，易诱导模型在安静记账轮直接动 `schedule` 工具修改任务托管提醒。
  5. `design.md:129` 写 `wait.schedule.prompt` 省略时“默认生成指向该任务图/节点与 `wait.reason` 的复查指令”，但 `create` 动作在调用本地 `schedule.command(create)` 时尚未向 IM 提交，此时尚无最终 `graph_id`（`tg_xxxxxxxx` 在 IM `executeTransaction` 中生成）；且到期唤醒时 `task-execution.ts:156-180` 会自动注入包含 `graph_id`/`node_id` 的完整结构化任务上下文，因此默认 `prompt` 应明确基于 `title` 与 `wait.reason` 生成（不依赖未生成的 `graph_id`）。
- **未修后果**：在定时到期复查、外部 CLI 运行引擎与夜间/安静记账轮次中，模型仍会受旧提示诱导走两步 `schedule_create`/`schedule_edit` 弯路；`create` 默认 `prompt` 实现易出现 `"undefined"` 占位文本。

### Recommendations

#### `R1-R1` 补全 CLI 全部 5 种 `schedule_edit` 动作与过期一次性闹钟回滚容错的定向测试要求
- 建议在 M1 `[worker]` 退出标准中明确覆盖 CLI `schedule_edit` 全部 5 种 `action`（`update` / `delete` / `pause` / `resume` / `trigger`）触发 `schedule.guard` 拦截且 `isError: true`，以及“原地改期提交 IM 失败时，若原一次性闹钟恰好已在往返期间过期导致回滚 `edit` 返回 `not_future`，仍保持返回原始 IM 业务错误而不抛出二次异常”的容错分支。

#### `R1-R2` 明确离线评测宿主自动继承范围与内部契约对五端矩阵的影响说明
- 经核查 `evals/pa-eval-rig.ts:828-835`、`evals/owner-chat-product.ts:95` 与 `evals/dolphinbench/service.ts:127`，`schedule.guard` 与 `task_graph` 均透传给共享 `GlobalAgent.call`，`reconcileManagedSchedules` 挂在 `assemblePersonalAssistantRuntime` 共享链路上即可自动被所有离线评测宿主继承。建议在 `design.md` 中简明说明此继承事实，并在 `## 五端对齐矩阵` 或 `## 既有约束` 中区分“客户端 HTTP 契约 `im-task-http.ts` 不变”与“内部节点/运行时 RPC 契约 `runtime-product-call.ts` / `im-gateway-inputs.ts` 扩展”，便于 `check_platform_parity.py` 与下游审查一目了然。

### Author Resolutions (Round 1)

- `R1-C1`: **accepted** — 在 `task_managed_schedules` 与 `task_managed_schedule_ops` 增加 `conversation_id` 列；`reconcileAgent` 入口及 `await` 后双检 `store.lifecycle.allowed(agentId)` 防停用态空集误删；`single_thread` 按 `conversation_id` 分组拉取 `task.execution.snapshot`，单会话失败仅跳过该会话。修改位置：`design.md` §现状分析、§关键决策 #2/#5、§接口与数据流 #2/#3。
- `R1-C2`: **accepted** — 闭合非自身私聊纯主人私有会话路径：`PersonalActions.preparePureOwnerPrivate` 在 `args.task` 含 `wait.schedule`（对象或 `null`）时不提前调 `prepareWaits`/`executeDelegated`，改为落盘 `pa_operations(state='allowed', verdict_ref=..., evidence_json={pure_owner_private:true})` 返回 `state: 'pure_owner_private_allowed'`，由 Node 免 LLM 审物化本地闹钟后走 `pa.action.commit`（并在 `commit()` 事务内二次原子核验 `isPureOwnerPrivateConversation`）。修改位置：`design.md` §现状分析、§关键决策 #4、§接口与数据流 #2。
- `R1-C3`: **accepted** — 三条子项全部闭合：(1) 纯文案/条件 `apply`（未传 `schedule` 且未传 `schedule_id`）在 Node 侧发往 IM 前自动回填既有托管 `schedule_id`（直写与 PA 路径均生效），防止 `task-graphs.ts:424,1188` 清除 `schedule_id` 触发误删；(2) `PersonalActions.commitChecked` 明确 `'root'` / `'op:' + i` 确定性 `nodeKey` 编码，处理冻结 `wait.schedule: null` 剥离 `schedule` 与 `schedule_id`；(3) IM `prepareWaits` 接收内部 `force_wait_inspect_node_ids`，原地改期节点禁用 `preserved: true` 降级、核验失败直接报错触发 Node 回滚。修改位置：`design.md` §现状分析、§关键决策 #1/#4/#5、§接口与数据流 #1/#2。
- `R1-C4`: **accepted** — 将 `packages/product-contracts/src/{runtime-product-call.ts,im-gateway-inputs.ts}` 纳入 §现状分析、§既有约束、§关键决策 #3、§接口与数据流 #1、§五端对齐矩阵说明与 `M1` 范围，注册 `'schedule.guard'` 与可选 `resolved_managed_schedules` / `force_wait_inspect_node_ids`。
- `R1-W1`: **accepted** — 完整补齐 `specs/gateway/heartbeat-cron.md`（12 条既有 + 1 条新增）与 `specs/im/task-graphs.md`（10 条既有 + 1 条新增）下全部仍适用 canonical Scenario。
- `R1-W2`: **accepted** — 全部 5 点修正：(1) 子 Agent（`call.sessionId !== call.rootSessionId`）传 `wait.schedule` 明确拒 `subagent_session`；(2) `rebindManagedSchedules` 覆盖 Global + SingleThread 全量轮换会话，并在 `store.purgeAgent` 同步清理两张新表；(3) `reconcileAgent` 对已在 IM 活跃 `waiting` 任务中出现的 `prepared` 账本项晋升回填至 `task_managed_schedules` 并标 `committed`；(4) 统一声明 `cron_scheduling === false && toolAllowlist` 不含 `schedule_create` 时的 `schedule_disabled` 门禁；(5) 修正 `GlobalAgent.call` / `GlobalAgent.execute` 与无参 getter `store.ownerTimezone`。修改位置：`design.md` §现状分析、§关键决策 #1/#2、§接口与数据流 #1/#2/#3。
- `R1-W3`: **accepted** — 全部 5 点修正：补齐 DSH/CLI `schedule_edit` 工具描述、DSH `task-execution.ts:178` `schedulePrompt`、CLI `prompt-builder.ts:94-95` 与 `proactive-coordinator.ts:103-104` 四个提示面；明确 `create` 省略 `wait.schedule.prompt` 时仅基于节点 `title`、`wait.reason`（与可选 `condition`）生成，不依赖未生成的 `graph_id`。修改位置：`design.md` §现状分析、§关键决策 #3、§接口与数据流 #1/#4、`M1` 范围。
- `R1-R1`: **accepted** — 在 `M1` `[worker]` 退出标准与 §关键决策 #2 补充 CLI `schedule_edit` 全部 5 动作守卫测试要求及原一次性闹钟过期 `not_future` 回滚容错。
- `R1-R2`: **accepted** — 在 §现状分析与 §五端对齐矩阵明确 `evals/` 宿主自动继承与客户端 HTTP 契约 vs 内部 RPC 契约的区分说明。


## Round 2

### Metadata
- **reviewer**: Independent Design Reviewer (Antigravity `change-design-reviewer` subagent; merged `agent-context-review` design-mode check)
- **target**: `docs/changes/feat-1021-task-managed-schedules-and-waiting-notices/{design.md,specs/gateway/heartbeat-cron.md,specs/im/task-graphs.md,design-review.md}`
- **review_mode**: `delta`
- **mode_reason**: 本轮改动聚焦 Round 1 发现的问题闭环及有界接口扩展（`runtime-product-call.ts` / `im-gateway-inputs.ts`、`pure_owner_private_allowed` 提交流、`force_wait_inspect_node_ids`、全模式 `reconcileAgent`、Agent Context 提示面与 delta-spec Scenario 补全），原始需求、`spec.md`、`specs/gateway/task-graphs.md`、总体架构边界与单 Milestone 结构未变；采用 `delta` 模式核验所有历史问题闭环并独立检查新增机制的真实代码接线，未变部分沿用 Round 1 证据。
- **started_at**: `2026-12-19T03:22:12+09:00`
- **completed_at**: `2026-12-19T03:23:30+09:00`
- **duration**: `1m18s`

### Verdict
- **Verdict**: `Issues Found`
- **Issues**: `1 CRITICAL` / `0 WARNING` / `0 Recommendations`

### Coverage 与证据
- **变化与波及范围独立核查**：
  - 核查 `design.md` 全文（含新增 `pure_owner_private_allowed` 路径、`force_wait_inspect_node_ids`、`nodeKey` 编码、`reconcileAgent` 全模式对账、子 Agent/能力门禁与 6 类上下文提示面）、`specs/gateway/heartbeat-cron.md`、`specs/im/task-graphs.md` 与 `design-review.md` 的 `Author Resolutions (Round 1)`。
  - 对照真实代码库核验新增机制的线协议与服务端执行路径：`packages/product-contracts/src/im-gateway-results.ts:72`（`pa.action.prepare` 返回 schema）、`apps/im-server/src/gateway.ts:754`（`checkGatewayReply`）、`apps/im-server/src/personal-actions.ts:204-249,585-626`（`validate` / `commitChecked` / `commit`）及 `packages/product-contracts/src/im-gateway-inputs.ts:77-84`。
  - 发现本轮新增的 `pure_owner_private_allowed` 提交流存在 2 处真实代码阻断缺陷（合并记为 `R2-C1`）；其余 6 项 Round 1 问题及 2 项建议均已完整闭合。
  - 运行 `python3 scripts/docs_check.py` 确认本 unit 文档仍无新增报错。
- **未受影响部分**：
  - `retained_from: Round 1` — `spec.md`、`specs/gateway/task-graphs.md`、整体“IM 不是调度源”与零 DSH 侵入架构边界、原型边界（Q4 无需原型）、五端对齐矩阵、审查编组与 Web `1280×800` 录屏计划未发生实质变动，沿用 Round 1 核查结论。

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮核验与证据 | 状态 |
| --- | --- | --- | --- |
| `R1-C1` | accepted | `design.md:173-193,250-260` 已在两张新表增加 `conversation_id`、`reconcileAgent` 入口与 `await` 后双检 `store.lifecycle.allowed(agentId)`、`single_thread` 按 `conversation_id` 分组调用 `task.execution.snapshot` 且单会话失败仅跳过不误删。与 `apps/im-server/src/task-graphs.ts:919-920` 对齐。 | `closed` |
| `R1-C2` | accepted | `design.md:17,109-111,195-200` 虽已避免在 `preparePureOwnerPrivate` 提前执行 `prepareWaits`/`executeDelegated`，但新设计的 `state: 'pure_owner_private_allowed'` 与 `evidence_json={pure_owner_private:true}` 落盘方案直接撞上 `im-gateway-results.ts:72` 响应校验失败与 `PersonalActions.validate()`（`personal-actions.ts:204-249`）必抛 409 两个真实阻断（转入 `R2-C1` 追踪）。 | `still-open` |
| `R1-C3` | accepted | `design.md:131,150-157,197-200` 完整闭合三子项：纯文案 `apply` 在 Node 侧发 IM 前回填既有托管 `schedule_id`（直写与 PA 均生效）；`commitChecked` 明确 `'root'` / `'op:' + i` `nodeKey` 且剥离 `wait.schedule: null` 并清 `schedule_id`；`force_wait_inspect_node_ids` 置顶层帧字段不污染 `args` / `operation_hash` 且在 `prepareWaits` 禁用 `preserved: true` 静默降级。 | `closed` |
| `R1-C4` | accepted | `packages/product-contracts/src/{runtime-product-call.ts,im-gateway-inputs.ts}` 已完整纳入 §现状分析、§既有约束、§关键决策 #3、§接口与数据流 #1、§五端对齐矩阵说明与 `M1` 范围，强枚举注册 `'schedule.guard'` 与可选网关字段。 | `closed` |
| `R1-W1` | accepted | 逐条核对 canonical `docs/specs/`：`specs/gateway/heartbeat-cron.md` 已完整保留全部 12 条既有 Scenario 并新增 1 条守卫 Scenario（共 13 条）；`specs/im/task-graphs.md` 已完整保留全部 10 条既有 Scenario 并新增 1 条等待实质编辑 Scenario（共 11 条）。 | `closed` |
| `R1-W2` | accepted | 5 项全部落实：`design.md:145` 子 Agent 拒 `subagent_session`；`design.md:14,18,171` `rebindManagedSchedules` 覆盖 Global+SingleThread 全量轮换会话且 `store.purgeAgent` 同步清理两张新表；`design.md:258` `reconcileAgent` 晋升回填已落库 `prepared` 账本项；`design.md:146` 统一声明 `schedule_disabled` 能力门禁；`GlobalAgent.call`/`GlobalAgent.execute` 与 getter `store.ownerTimezone` 命名已修正。 | `closed` |
| `R1-W3` | accepted | 5 项全部落实：DSH `cron.ts` & CLI `host-gateway.ts` `schedule_edit` 描述、DSH `task-execution.ts:178` `schedulePrompt`、CLI `prompt-builder.ts:94-95` 与 `proactive-coordinator.ts:103-104` 均纳入设计范围与 `M1`；`design.md:139,143,282` 明确 `create` 默认 `prompt` 仅用 `title` 与 `wait.reason`/`condition`，不依赖未生成的 `graph_id`。 | `closed` |
| `R1-R1` / `R1-R2` | accepted | CLI 全 5 动作守卫测试、原闹钟过期 `not_future` 回滚容错、`evals/` 宿主自动继承与客户端 HTTP vs 内部 RPC 契约分层说明均已落实。 | `closed` |

### Issues

#### `R2-C1` [CRITICAL] Round 2 新增的 `pure_owner_private_allowed` 路径存在两处真实代码阻断：未扩展 `im-gateway-results.ts` 返回契约，且 `PersonalActions.validate()` 会以 409 拒绝 `{ pure_owner_private: true }`
- **具体位置**：`design.md` §现状分析（`packages/product-contracts`、`apps/im-server/src/personal-actions.ts`）、§关键决策 #4、§接口与数据流 #1/#2、§Milestones（`M1` 范围）。
- **证据**：
  1. **网关返回帧校验阻断（`packages/product-contracts/src/im-gateway-results.ts:72`）**：
     - `apps/im-server/src/gateway.ts:754` 对每条网关回包强制执行 `checkGatewayReply(type, imToNodeFrame(reply), p)`。
     - 实查 `packages/product-contracts/src/im-gateway-results.ts:72`：
       ```ts
       'pa.action.prepare': z.union([
         z.object({ owner_private: z.literal(true), conversation_id: id }),
         proposal,
         confirmed,
       ]),
       ```
     - `design.md:110,235` 让 `preparePureOwnerPrivate` 返回 `{ state: 'pure_owner_private_allowed', proposal_ref, verdict_ref, conversation_id }`，既无 `owner_private: true`，也无 `proposal` 的 `payload_digest`/`evidence_digest`/`evidence` 全量结构，也不是 `state: 'confirmed'`；且 `packages/product-contracts/src/im-gateway-results.ts` 未在 `涉及范围` 或 `M1` 中登记扩展。
  2. **`PersonalActions.validate(b, op)` 必抛 409（`apps/im-server/src/personal-actions.ts:204-249,589,609`）**：
     - `design.md:110` 规划落盘 `pa_operations(state='allowed', verdict_ref=..., evidence_json={pure_owner_private:true})`，随后走 `commitChecked`（line 589 调用 `this.validate(b, initial)`）与 `commit`（line 609 调用 `this.validate(b, op)`）。
     - 实查 `PersonalActions.validate()`（`apps/im-server/src/personal-actions.ts:204-249`）：该方法无条件校验 `evidence.agent_profile_version`（line 210 → `409 capability_policy_changed`）、`evidence.task_revision`（line 215 → `409 task_revision_changed`）、`evidence.owner_guard`（line 228 → `409 owner_authorization_changed`）、`evidence.recipient?.additional_readers`（line 235 → `409 audience_changed`）及 `evidence.last_owner_message_id`（line 248 → `409 owner_already_replied`）。当 `evidence_json` 仅为 `{ pure_owner_private: true }` 时，上述字段全部为 `undefined`，每次 `commitChecked` 都会在 line 589 直接抛出 409 并返回 `state: 'not_sent'`，永远无法提交成功！
     - 同时若存在 `previous` 幂等重试（`personal-actions.ts:472-476`），`previous.state === 'allowed'` 时也需明确返回已保存的 `{ state: 'pure_owner_private_allowed', proposal_ref, verdict_ref, conversation_id }`（而非重复插入或遗漏）。
- **未修后果**：PA 在非自身私聊的纯主人私有会话（私有群 / 与 `owner_only` 助手私聊）中发起含 `wait.schedule` 的任务创建或改期，会先在 `pa.action.prepare` 触发 `GatewayReplyError`，即使补了返回 schema 也会在 `pa.action.commit` 100% 触发 409 `capability_policy_changed` 失败。
- **修复方向**：
  1. 将 `packages/product-contracts/src/im-gateway-results.ts` 纳入 `涉及范围`、`§接口与数据流 #1` 与 `M1` 范围，在 `'pa.action.prepare'` 响应联合中新增 `z.object({ state: z.literal('pure_owner_private_allowed'), proposal_ref: id, verdict_ref: id, conversation_id: id })`；
  2. 明确 `PersonalActions.commitChecked` / `commit` 在 `JSON.parse(op.evidence_json)?.pure_owner_private === true` 时走专用的纯主人私有提交校验分支（校验 `requireLifecycle`、`requireWritableScope`、`sourceAllowed`、`isPureOwnerPrivateConversation`、`destination`、与 `verdict_ref` 匹配，而不调用面向共享群审核证据的 `this.validate(b, op)`），并在 `preparePureOwnerPrivate` 幂等命中 `previous.state === 'allowed'` 时复返同一 `{ state: 'pure_owner_private_allowed', proposal_ref, verdict_ref, conversation_id }`。

### Recommendations
无。

### Author Resolutions (Round 2)

- `R2-C1` (closing `R1-C2`): **accepted** — 两处代码阻断全部闭合：(1) 将 `packages/product-contracts/src/im-gateway-results.ts` 纳入 `涉及范围`、`§既有约束`、`§接口与数据流 #1`、`§五端对齐矩阵`、`§本次审查安排` 与 `M1` 范围，在 `'pa.action.prepare'` 响应联合新增 `z.object({ state: z.literal('pure_owner_private_allowed'), proposal_ref: id, verdict_ref: id, conversation_id: id })`；(2) 明确 `PersonalActions.commitChecked` / `commit` 对 `evidence.pure_owner_private === true` 走专用 `validatePureOwnerPrivate`（校验 `requireLifecycle`、`isPureOwnerPrivateConversation`、`destination` 与 `verdict_ref`，不调用共享群审核专用的 `this.validate(b, op)`），并在 `preparePureOwnerPrivate` 幂等命中 `previous.state === 'allowed'` 时复返同一 `{ state: 'pure_owner_private_allowed', proposal_ref, verdict_ref, conversation_id }`。


## Round 3

### Metadata
- **reviewer**: Independent Design Reviewer (Antigravity `change-design-reviewer` subagent)
- **target**: `docs/changes/feat-1021-task-managed-schedules-and-waiting-notices/{design.md,design-review.md}`
- **review_mode**: `closure`
- **mode_reason**: 本轮仅针对 Round 2 遗留的单项阻断 `R2-C1`（关闭 `R1-C2`）进行局部闭环修订（扩展 `im-gateway-results.ts` 返回契约并明晰 `validatePureOwnerPrivate` 与幂等复返），未引入新需求、新架构边界或新契约面；适用 `closure` 模式核实历史问题闭环，其余范围沿用 `retained_from: Round 1` / `Round 2`。
- **started_at**: `2026-12-19T03:25:00+09:00`
- **completed_at**: `2026-12-19T03:25:13+09:00`
- **duration**: `13s`

### Verdict
- **Verdict**: `Approved`
- **Issues**: `0 CRITICAL` / `0 WARNING` / `0 Recommendations`

### Coverage 与证据
- **历史问题闭环核验**：
  - 核查 `design.md` 的 §现状分析（line 13, 17）、§既有约束（line 24）、§关键决策 #4（line 110）、§接口与数据流 #1/#2（line 132, 196-198）、§五端对齐矩阵说明（line 289）、§本次审查安排（line 303）与 `M1` 范围/退出标准（line 342）。
  - 对照 `apps/im-server/src/personal-actions.ts:174-186` 核实：`this.destination(b, op.conversation_id, frozen)` 已内置 `requireWritableScope` 与 `sourceAllowed(..., 'write')` 校验，因此 `validatePureOwnerPrivate` 校验 `requireLifecycle` + `isPureOwnerPrivateConversation`（第三方入群抛 `409 audience_changed`）+ `this.destination` + `verdict_ref` 匹配即与既有纯主人私有边界完全等价，且彻底避开共享群审核专用的 `this.validate(b, op)`。
  - 对照 `packages/product-contracts/src/im-gateway-results.ts:72` 与 `apps/im-server/src/gateway.ts:754` 核实：在 `'pa.action.prepare'` 响应联合新增 `z.object({ state: z.literal('pure_owner_private_allowed'), proposal_ref: id, verdict_ref: id, conversation_id: id })` 后，`checkGatewayReply` 可合法放行该返回态；`preparePureOwnerPrivate` 幂等命中 `previous.state === 'allowed'` 复返同态且已纳入 `M1` 定向测试。
- **未受影响部分**：
  - `retained_from: Round 1` — `spec.md`、`specs/gateway/task-graphs.md`、架构红线、原型边界、五端对齐矩阵处置与 Web `1280×800` 录屏计划。
  - `retained_from: Round 2` — `R1-C1`、`R1-C3`、`R1-C4`、`R1-W1`、`R1-W2`、`R1-W3`、`R1-R1`、`R1-R2` 闭环及 `specs/gateway/heartbeat-cron.md`、`specs/im/task-graphs.md`。

### 历史问题闭环

| 原 Issue ID | Author Resolution | 本轮核验与证据 | 状态 |
| --- | --- | --- | --- |
| `R2-C1`（含 `R1-C2`） | accepted | `packages/product-contracts/src/im-gateway-results.ts` 已在 `design.md:13,24,132,289,303,342` 全链路纳入，`'pa.action.prepare'` 响应联合新增 `pure_owner_private_allowed` 分支；`design.md:17,110,197-198,342` 已明确 `PersonalActions.commitChecked` / `commit` 对 `evidence.pure_owner_private === true` 走 `validatePureOwnerPrivate`（`requireLifecycle` + `isPureOwnerPrivateConversation` + `this.destination` + `verdict_ref`）且 `preparePureOwnerPrivate` 对 `previous.state === 'allowed'` 幂等复返。经对照 `apps/im-server/src/personal-actions.ts:174-186` 与 `packages/product-contracts/src/im-gateway-results.ts:72` 确认闭合无遗漏。 | `closed` |

### Issues
无。

### Recommendations
无。
