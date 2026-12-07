# Delta: im - Task Graphs Specification

> 目标: [docs/specs/im/task-graphs.md](../../../../specs/im/task-graphs.md)

## MODIFIED Requirements

### Requirement: 等待信息 SHALL 与实际运行状态分别呈现

`waiting` 支持「等时间点（`scheduled`）」「等人类回复或拍板（`human_reply`）」「等对话或事件线索（`event_cue`）」「等外部非推送状态（`external_state`）」四类场景及正交组合，并与负责人实时运行状态分开展示；存量仅含 `wait.reason` 的等待卡片保持兼容。

#### Scenario: 浏览四类等待任务与复合等待信息
- **WHEN** 用户在 Web、Desktop 或原生 iOS 查看 `waiting` 任务（焦点台卡片、目标全景或任务详情）
- **THEN** 状态徽章继续严格显示「等待中」，并在徽章旁与详情区按等待类型清晰展示关键要素：`scheduled` 展示下次复查时间与等待说明；`human_reply` 展示目标等待成员显示名与待答复问题，并在目标成员的「待你拍板」区呈现；`event_cue` 展示具体触发条件与可选截止时间；`external_state` 展示待确认外部状态及可选复查/截止时间；复合等待（如线索等待叠加超时定时）同时呈现条件与下次复查时间，不要求用户从长段混合文本中自行分辨
- **AND** 负责人运行、空闲或离线单独表达，有权限查看该 Agent Work 时可从运行状态直接跳往对应 Work 视图；连接或读取失败不沿用旧的运行状态。

#### Scenario: 安排失效或无法核实
- **WHEN** 用户打开关联了定时安排的 `waiting` 详情且该安排已失效或当前无法核实
- **THEN** 保留原业务等待说明与触发条件，另外分别看到该定时安排已失效或暂无法核实；未关联定时器的静默等待任务（含 `human_reply` 与纯 `event_cue`）不因无定时器而被标为安排失效。

#### Scenario: 用户纠偏等待条件、关闭或停止恢复
- **WHEN** 有写入资格的用户在任务详情或编辑器中修改既有 `waiting` 任务的等待说明、触发条件或截止时间，或直接点击关闭、暂缓、设为「先存着」或恢复推进
- **THEN** 修改条件时原位保存最新等待信息（未更改定时安排与负责人时保留既有定时关联），关闭/暂缓/设为「先存着」/恢复推进分别保存 `closed`、`paused`、`backlog` 或 `doing` 并清除 `waiting` 关联，返回焦点台或全景后计数与界面即时一致；已关闭、暂缓或「先存着」的任务不再由普通消息或原条件线索自动触发或恢复。
