# Delta Spec: im/personal-agent

> Target: `docs/specs/im/personal-agent.md`

## MODIFIED Requirements

### Requirement: 双向主人消息可用于协助

无论 PA 处于「团队公开」还是「私有」档位，只要会话仍在主人的聊天访问允许范围内，下列对主人已参与会话的新消息旁观与历史查询规则均保持有效；区别在于「私有」档位下 PA 不作为含外部成员会话的参与者、不接收外部成员直接发给 PA 的私聊，也不向含外部成员的会话发送自身消息或代表主人发言（仅向主人私聊或同主人名下助手内部会话投递与提供草稿，且发往同主人 `project` 或 `team` 档助手时须按 [统一权限矩阵](../../../../specs/im/auth-tenancy.md#requirement-agent-与个人助手按统一权限矩阵控制发现会话轨迹与披露审核) 经过独立出站披露审核）。

#### Scenario: 主人先回复
- **WHEN** 主人亲自在原聊天回复
- **THEN** PA 能接收该消息并避免重复回复，读取不改变主人的已读状态。

#### Scenario: 观察主人与他人沟通
- **WHEN** 主人和他人在 PA 未参与的授权聊天里沟通（无论 PA 为「团队公开」或「私有」）
- **THEN** 双方原话可供 PA 理解背景，主人向对方交办或承诺、对方向主人请求均不自动变成 PA 的新任务；PA 可以按既有目标与授权继续协助（处于「私有」时仅向主人私聊或同主人内部会话汇报、拟稿或经审核转发至名下助手，不直接向该外部聊天外发或代发）。
- **AND** 普通观察消息不触发 PA 向该聊天自动发送拒绝警告。

#### Scenario: PA 观察仅消费非 running 终态事件并覆盖主人已关注的群话题
- **WHEN** 主人参与的会话内发生流式回复 `turn_start`（`delivery_status='running'`）并随后进入 `message.completed`
- **THEN** `personal_observation_event` 仅在非 `running` 终态写入 `pa_source_events` 并在事务提交后唤醒 PA，不以空壳占位消息污染 PA 收件箱
- **AND** PA 旁观的群聊中，主人已关注/参与的群话题消息正常写入观察事件；主人在 Web IM 向外部同事影子私聊发言不被 `owner_direct_agent_messages` 误判为 `owner_direct`（主人本人绑定的飞书/微信 1:1 影子私聊仍保持 `owner_direct`）
