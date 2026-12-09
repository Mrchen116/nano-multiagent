# Delta Spec: IM Agents and Nodes (`feat-908`)

> 目标契约: `docs/specs/im/agents-nodes.md`

## MODIFIED Requirements

### Requirement: HEARTBEAT.md 只读预览与 cron 任务管理经 WS RPC 代理到 gateway（feat-394-M13 决策 G）

> 同 Requirement 下其余未列出 Scenario 保持不变。

#### Scenario: Web 配置页管理当前计划
- **WHEN** 用户查看 Agent 配置中的当前计划
- **THEN** 展示已取得列表中仍有效（`active`）与已暂停（`paused`）的计划并清晰区分「运行中 / 已暂停」状态；到达计划时间但尚未投递的 `active` 计划仍保留，不能仅按时间隐藏；已结束（`ended`）历史记录不在当前计划列表展示
- **AND** 使用标准日历重复规则（`rrule`）创建的周期任务展示为人类可读的规律描述，仅单次（如 `COUNT=1`）标为单次，不得将重复 `rrule` 误标为「单次」；无运行中或已暂停计划时显示“暂无待执行的定时任务”；离线快照继续显示来源提示，不宣称实时状态
- **AND** `active` 任务分层展示任务信息与带时区的下次执行时间；`paused` 任务在下次执行槽位明确显示「已暂停（恢复后继续）」而非陈旧或过期的原触发时间戳，窄容器改为上下排列；详情默认收起执行指令和原始规则（含 `rrule` / `cron` 原文），取消操作位于详情内并沿用当前可信状态保护；本页不新增手工暂停/恢复或创建/编辑表单
- **AND** 页面隐藏已结束记录不删除底层历史，也不表示后续工作执行成功；列表沿用现有查询刷新机制
