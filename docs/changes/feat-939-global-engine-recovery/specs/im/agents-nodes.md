# im/agents-nodes.md (delta for feat-939)

## ADDED Requirements

### Requirement: 管理者可在设置重新连接 Global 与个人助手

#### Scenario: 主引擎无响应
- **WHEN** 管理者在已有助手的设置中确认重新连接
- **THEN** Web、Desktop 和 iOS 明确提示对当前工作的影响并反馈结果。重连仅重置已保存配置对应的主执行连接，下一次工作按需建立，不提交表单草稿，不承诺模型已经恢复。离线、权限不足、停用或无法安全中断时不得报成功。
