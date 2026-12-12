# im/gateway-relay.md (delta for feat-939)

## ADDED Requirements

### Requirement: 原请求的重试结局独立于当前助手健康

#### Scenario: 重试中更换连接或停用
- **WHEN** 原重试已完成、再次失败或被中断，包括尚未读取消息就被中断
- **THEN** 仅对应尝试可以原地结束重试卡，中断可识别并可重试。其他消息成功不能替代原请求的成功，旧回执不能覆盖新尝试，停用再启用不遗留永久重试。
