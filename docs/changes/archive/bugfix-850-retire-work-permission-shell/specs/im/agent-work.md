# IM - Agent Work Specification (delta for bugfix-847)

## MODIFIED Requirements

### Requirement: 全局 Agent 拥有独立于单聊的工作视图

#### Scenario: 历史 Work 权限记录保持只读回看
- **GIVEN** 某条历史工作记录中保存有旧版遗留的 `permission` 条目
- **WHEN** 用户在 Web、Desktop 或原生 iOS 工作视图中查看该轮记录
- **THEN** 界面以只读方式展示该历史权限记录的状态与参数，不提供活跃提交按钮；所有真实运行时的工具授权请求（含单会话审批与外部 Worker 主人私聊审批）均在对应聊天内交互处理
- **AND** IM 后端仍保留旧客户端的兼容拒绝端点（对外部 Worker 返回 `worker_owner_chat_required`，对历史记录返回 `request_ended`），不新建 Work 侧活跃审批流程
