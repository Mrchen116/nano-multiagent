# Delta Spec: iOS 原生工作进度

## ADDED Requirements

### Requirement: 原生私聊、名片和工作记录同步反映等待

#### Scenario: iPhone 上查看处理进度
- **WHEN** 用户从当前私聊或身份名片进入工作记录
- **THEN** 遵循 IM 主执行阶段、重试历史、消息关联和停止权限规则，用原生详情展开与确认呈现。返回保留草稿；离线、回前台或身份切换时不沿用未经确认的实时提示。
