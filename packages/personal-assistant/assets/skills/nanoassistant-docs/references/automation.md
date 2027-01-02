# 主动筹划、任务图、Dreaming、Cron 与 Heartbeat

Crewden 提供五类互补的持续推进与主动机制，各自职责分离、均由本机节点托管（IM 不是调度源）：

| 机制 | 默认状态 | 适用场景 | 触发与上下文 | 对应专项 Skill |
|---|---|---|---|---|
| **Task Graph（任务图）** | 默认开启（联动 `cron_scheduling`） | 持续多轮承诺、多步骤目标拆解、四类结构化等待（定时/等人回复/条件线索/外部状态）与活卡片协作 | 任务变化通过所属聊天通知，进入 `doing` 或他人修改 `waiting` 实质内容时 @ 提醒负责人，执行前核对最新状态、负责人和顶层目标。`waiting` 支持结构化 `kind`/`condition`/`expires_at`/`source_message_ids` 并通过 `wait.schedule` 一步自动托管原生定时提醒的创建、原地改期与离态/删除清理（禁止用 `schedule_edit` 绕过修改任务托管提醒），对话换窗后首步自动恢复活跃清单，过期纯条件等待自动静默收口 | `nano-ongoing-work` |
| **Proactive Planning（主动筹划）** | 仅 `global` 模式默认开启（`single_thread` 不暴露） | 平时对话静默记账 + 夜间只读备料与低打扰 `proposed` 提议卡 | 默认静默约 12 分钟后轻量记账，通常保持静默，非安静时段遇约一小时内紧急冲突可简短提醒一次。夜间筹划默认在 03:00–06:00，有新增活动且安静满 30 分钟后才有机会触发，通常等当夜 Dreaming 检查后再进行。夜间不直接发消息，白天经既有早报/周期汇报或必要一次性日程触达 | `nano-proactive-care` |
| **Dreaming（记忆整理）** | 默认开启（文档记忆模式） | 将近期对话与轨迹整理入正式 Markdown 记忆仓与 `MEMORY.md` 主动性偏好 | 默认以每日 03:00 为周期起点，满足安静、空闲及增量条件后整理并由宿主原子提交 Git，错过可在恢复空闲后补跑；也可由用户显式要求执行 `memory_maintenance run` | `nano-memory` |
| **Cron（原生定时）** | 单独默认关闭（随 `task_graph` 联动开启） | 在明确时间执行确定任务或跨天跟进（如每天 9:00 早报、明天 14:00 提醒、每月最后一个工作日提醒） | 回到创建它的主会话并沿用上下文（Global 显式选择有权目标）；通过 4 个 `schedule_*` 工具管理 | `nano-ongoing-work` |
| **Heartbeat（周期心跳）** | 默认关闭 | 周期性自由巡检“现在有没有需要跟进的事” | 按配置 `heartbeat.every` 与 `heartbeat.active_hours` 唤醒（`single_thread` 用 canonical 直聊，`global` 用主会话）；无事以 `HEARTBEAT_OK` 静默 | — |

## 选型建议

- **多步骤或跨轮交付**：直接建 `task_graph` 单卡，按需原地升级为 `dag` 或 `explore`；不要在 workspace 维护平行的 Markdown 任务台账。
- **需要主动备料与低打扰建议（PA / 全局数字员工）**：保持 `proactive_planning` 开启，在 `ROLE.md` 与 `MEMORY.md` 的 `## 主动性与介入偏好`（及可选 `knowledge/proactivity-policy.md`）中校准积极盯紧、低打扰挂卡、免打扰禁区与触达时段。
- **明确时间点的固定独立提醒或日报（不关联任务卡）**：使用 Cron（`schedule_create` / `schedule_list` / `schedule_view` / `schedule_edit`，采用标准 RFC 5545 `rrule` 规则并支持暂停/恢复与删除）；凡归属 `task_graph` 托管的任务定时提醒，统一通过 `task_graph`（`wait.schedule`）创建、改期与取消，`schedule_edit` 会拒绝绕过修改。
- **无固定时钟、需要按固定间隔扫描外部变化**：按需开启 `heartbeat` 并在当前连接的 Agent Home 下用 `HEARTBEAT.md` 维护巡检清单。

## 关键运行规则

### Proactive Planning（`proactive_planning`）

- 仅面向 `global` 模式主体（PA 与全局数字员工）；`single_thread` Agent 的能力目录和配置页均不暴露该特性。
- 关闭 `proactive_planning` 会立即清空待执行主动唤醒队列并停止静默记账与夜间提议立卡，但保留已有任务图、正式记忆、`ROLE.md` 以及显式设置的 Cron / Heartbeat。
- 定时跟进或早报发送前，Agent 会先核对未读 Inbox 消息与最新任务图状态；若用户或同事已处理或改计划，则静默更新任务不发过期催促。

### Cron（`cron_scheduling`）与恢复

- `cron_scheduling` Feature 要求全部 4 个 `schedule_*` 工具同时启用；存在开启的 `task_graph` 或未完成 active 定时安排时，不能直接关闭 `cron_scheduling`（`paused` 与 `ended` 记录不阻塞关闭）。
- 错过触发后的恢复：过期一次性提醒在节点恢复后补发；周期任务错过多个周期只投递最近一次到期内容，不逐个补跑刷屏。
- 定时到期触发沿用同一主会话、来源标记与审批规则，不冒充实时人工同意；在内置引擎 `dsh` 下与 Heartbeat 一样沿用 Agent 的主模型 + 备用链粘性策略。

### Heartbeat 配置与时区

- 顶层节律来自 Agent 配置（默认 `30m`），`HEARTBEAT.md` 负责具体巡检任务与可选单任务子节律，不覆盖配置顶层 `every`。
- 活跃时段（`active_hours`）与 `HEARTBEAT.md` 文件 cron 统一按用户已上报的所在地时区（或配置显式时区）判断；无有效时区时不猜测 Gateway 本机时区。窗口包含 `start`、不包含 `end`，`start` 晚于 `end` 表示跨午夜；窗口外或 Agent 忙碌时跳过，错过周期不补跑。

```yaml
heartbeat:
  every: 30m
  active_hours:
    start: '09:00'
    end: '22:00'
    timezone: Asia/Shanghai
```
