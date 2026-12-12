# gateway/agent-capabilities.md (delta for feat-939)

## ADDED Requirements

### Requirement: API 连接草稿按本次验证身份确认写入

#### Scenario: 地址或密钥更新
- **WHEN** 客户端分步提交 API 连接草稿进行真实验证
- **THEN** 节点在本次确认前不持久修改服务。取消或过期的草稿不可提交，不向不同源静默发送旧密钥。只有确实超时或无法标准验证时允许用户显式确认风险后例外保存，不得将其作为已验证结果。明确失败仍阻断保存。
