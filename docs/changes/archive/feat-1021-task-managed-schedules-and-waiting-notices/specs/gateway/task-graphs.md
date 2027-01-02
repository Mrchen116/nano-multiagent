# Delta Spec: gateway / task-graphs

> Target: `docs/specs/gateway/task-graphs.md`
> Change Unit: `feat-1021-task-managed-schedules-and-waiting-notices`

## MODIFIED Requirements

### Requirement: 任务工具公布动作与参数契约

#### Scenario: Agent 获取任务工具定义
- **WHEN** 已启用任务工具的 Agent 获取模型可见的 `task_graph` 定义
- **THEN** 工具及参数描述明确五动作字段归属：`create` 默认创建轻量独立单卡根（`mode: "none"`），同时支持显式建立 `dag` 或 `explore` 根并可选附带初始原子 `operations`；支持 `proposed`、`backlog` 等九种状态、提议说明元数据以及可选通过 `wait.schedule` 声明由任务托管的原生定时提醒（一次性时间点或周期规则，或 `null` 显式取消托管提醒）或记录待决问题的 `waiting` 参数
- **AND** `update`（`apply`）支持在保留原节点标识与记录的前提下将无子节点的 `mode: "none"` 节点原位展开为 `dag` 或 `explore`；变更说明字段必填，普通修改允许空说明，重新开启已完成工作仍要求原因
- **AND** 批内节点定义与引用、仅引用此前定义的节点，以及依赖 `from` 为前置、`to` 为后续的方向有就近说明与可用示例
- **AND** 资源归属、权限、原子修改与幂等保持。依赖不调度后继，开工依据当前状态、责任和授权。任务变化由聊天通知，未批准的提议、待办与暂存事项不自动开工
- **AND** 当 `create`、`apply` 或 `delete` 触发了任务托管提醒的自动创建、原地改期或清理时，工具返回结果明确附带 `managed_schedules` 摘要告知对应节点与提醒状态

#### Scenario: 任务工具支持统一会话与 Thread 目标
- **WHEN** 已启用任务工具的 Agent 获取 `task_graph` 定义或调用 `create` / `apply` / `delete`
- **THEN** `target` 接受与消息工具一致的会话目标（`<chat_id>`）或话题目标（`<chat_id>:<root_id>`，SingleThread 含 `current:<root_id>`）
- **AND** `create` 传入话题目标时将任务归属固定到所属会话并轻量关联该 Thread；`apply` / `delete` 传入话题目标时安全解析所属会话作为讨论来源，不改变原任务归属与既有 Thread 关联
- **AND** 返回的任务摘要、详情、反馈与执行快照在保留固定会话归属的同时，以与会话引用前缀一致的稳定短引用提供默认投递目标

### Requirement: waiting SHALL 支持可选原生定时安排或静默待人并允许主动恢复

#### Scenario: 定时复查等待与免闹钟待人等待保存校验
- **WHEN** 人或 Agent 为当前需等待未来时间点、外部条件、外部状态或真人答复的任务提交 `waiting`
- **THEN** 系统核实非空等待说明 `wait.reason`，并支持可选的结构化字段：`kind`（`scheduled` / `human_reply` / `event_cue` / `external_state`）、精准激活或解除条件 `condition`（`<= 300` 字符）、自然截止时间 `expires_at`（不超过 180 天）以及原始与改期消息引用列表 `source_message_ids`（`<= 10` 条，经短引用双向映射为模型可读消息引用），且允许上述维度与任务托管定时提醒 `wait.schedule`（或历史兼容的 `schedule_id`）、`asked_user_id` 正交叠加（例如条件等待叠加超时定时兜底），历史仅含 `reason` 的存量等待记录保持兼容
- **AND** 当 Agent 通过 `wait.schedule` 声明定时提醒时，节点自动在当前绑定根会话创建或原地更新该任务托管的原生 Schedule（上限 180 天，要求负责人为该 Agent），并在 IM 提交校验后落盘归属；同时提供 `wait.schedule` 与 `wait.schedule_id` 时明确拒绝；保存失败或版本冲突时回滚本地新建或修改的托管提醒，网络结果未知后以同一 `request_key` 重试复用同一托管提醒而不产生重复提醒或 `request_key_reused`
- **AND** 当个人助手在多人共享群发起包含 `wait.schedule` 的任务创建或改期时，须先完成独立对外审核，审核未通过或被拒绝时不得提前创建或改动本地提醒，仅在审核通过并提交生效时同步生效
- **AND** 若提交了既有兼容 `schedule_id`，系统要求负责人为 Agent 并核实该原生 Schedule 归属当前负责人与根会话、处于启用状态且下次执行时间在未来有效范围内（上限 180 天），过期或无效 Schedule 明确拒绝且任务保持原状；若编辑既有 `waiting` 节点的业务说明、条件或截止时间而未更改既有 `schedule_id` 与负责人，系统优先在线核实并刷新最新 `next_check_at`，仅在节点离线或检查无效/临期时保留原已核验的定时关联元数据；若任务等待真人答复或外部事件而未提供定时安排，系统不强制绑定轮询定时器，等待特定成员回复时校验 `asked_user_id` 属于所属会话有效真人成员
- **AND** 未获送达确认不能声称已向用户发出提问；不设最少交互轮数或独立阻塞审核模型

#### Scenario: 安静等待、可选定时器状态核查与过期条件静默收口
- **WHEN** 任务处于 `waiting` 且无新的外部消息或到期定时事件
- **THEN** Agent 保持安静空闲；未绑定定时安排的静默等待不触发定时器巡检报错，已绑定的原生 `Schedule` 若被显式删除则在详情查询中如实反映安排已失效而不触发自动修复唤醒风暴；详情查询在线核验有效时直接以节点返回的实时下次检查时间展示
- **WHEN** 一项 `kind="event_cue"` 的条件等待超过其 `expires_at` 截止时间且无尚未到期的关联 `schedule_id`
- **THEN** 即使当日无新增聊天对话，系统也能按有效时钟幂等地将该过期条件任务静默收口关闭（标明等待窗口已过，不向用户发噪音消息，不把自身加入待关注回环，且绝不计入人类拒卡负反馈）

#### Scenario: 提前答复、五态判断、一次性退役与定时复查
- **WHEN** 相关答复、观察线索、外部事件或关联的原生定时提醒实际到达
- **THEN** Agent 先核对最新未读 Inbox、当前任务状态及必要时的 `source_message_ids` 原话与改期记录，区分继续等待（`Wait`）、补充核查（`Observe`）、条件满足执行（`Act`）、已由他人/主人完成静默结项（`Satisfied`）与已取消作废静默关闭（`Invalidated`）；定时到期不是授权或默认同意，无实质变化时保持聊天静默
- **AND** 对一次性等待事项，仅在对应行动或消息获得真实执行与送达确认（`sent`）后当步结项退役，执行或送达失败时不误销未完成事项；中途改期时通过 `task_graph` 原地更新任务托管定时并追加新原话引用至 `source_message_ids`；离开 `waiting`、显式取消托管定时或删除任务（无论经由 `task_graph` 工具还是真人在 Web/iOS 界面操作）时自动清理该任务托管的原生提醒且不误删独立提醒或历史手动关联的非托管提醒；旧定时输入不能重新打开 `paused`、`backlog`、`proposed`、`closed`、`done` 或 `in_review`

### Requirement: Agent 从所属聊天获知任务变化并核对最新责任

#### Scenario: 新派工、接手、等待实质修订和恢复
- **WHEN** 创建、批准、领取、恢复或改派使 Agent 对推进中任务承担新责任，或他人修改其负责的 `waiting` 任务的任务要求、等待原因、触发条件或截止时间（以及改派 `waiting` 任务）
- **THEN** 按[任务通知](../im/task-graphs.md)与[聊天策略](../../../../../specs/gateway/routing-delivery.md)向所属聊天交付带明确提及的系统动态，操作者从操作结果获知，不另起执行唤醒或确认；仅修改 `waiting` 任务标题时不专门提醒唤醒 Agent；轮次结束回到空闲
- **AND** 执行前核实当前任务、负责人、范围和有效授权。只有仍由自己推进或需要核对的节点按派工/变更继续；若 `waiting` 修订后仍仅需继续等待且无需回复用户，Agent 保持安静收尾。待办、暂存、待拍板、暂停、待确认、关闭及已完成不因消息开工，返工须说明原因并恢复推进

#### Scenario: 多项责任与改派
- **WHEN** 手头任务改派，或多项派工合并提醒
- **THEN** 状态保持，按最新责任逐项安排，旧负责人停止该项工作（若为任务托管提醒则自动清理旧负责人侧托管提醒），其他任务不受牵连。等待改派由新负责人按需核对安排，子结果不自动完成父任务或启动后继
