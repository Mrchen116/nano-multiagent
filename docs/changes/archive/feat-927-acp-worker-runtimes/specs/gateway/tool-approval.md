# gateway/tool-approval.md (delta for feat-927)

## MODIFIED Requirements

### Requirement: Auto默认采用Codex规则且可配置为CC或DSH规则

#### Scenario: 外部 worker 的 Auto 请求
- **WHEN** 外部 Worker（Codex、Claude Code、Antigravity 或本地自定义 ACP v1 引擎 `acp:<slug>`）发起交互提问
- **THEN** 原请求取消，问题与选项交回原父级；父级可以补充业务信息。
- **WHEN** Codex 或 Claude 内置 Auto 向宿主升级一项可单次放行的具体动作，或 Antigravity / 本地自定义 ACP v1 引擎的一次宿主 Auto 判定需要人工
- **THEN** 有人值守时，根会话绑定的主人在与该 Agent 的 Nano IM 私聊看到 Worker 标签、运行时、ID 和实际请求的动作、目标及原因；只有主人答卡可放行该次调用。Codex/Claude 不接受第二个模型审核，Antigravity 与本地自定义 ACP v1 引擎均按根会话的人类原话和已有审批规则作出宿主 Auto 判定，且本地自定义 ACP v1 引擎不要求必须存在 `auto` 会话模式，也不提供跳过全部宿主审批的配置开关。
- **AND** 无人值守按所属 Agent 配置的 fallback 处理；终局拒绝、仅支持持续授权的请求、取消和过期均不能以迟答或父级消息放行。拒绝或无人值守决策向父级回报。宿主绑定的内部通信与受控工具经严格身份核验后直接可用。
