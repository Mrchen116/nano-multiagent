## ADDED Requirements

### Requirement: 使用统计同意与看板权限分别受本人和管理员控制

#### Scenario: 成员设置与管理员查看
- **WHEN** 用户操作使用统计
- **THEN** 仅可改变本空间本人选择，管理员不能代其他成员同意；统计看板仅服务端认证的管理员可读，接收统计的凭据不能调用业务接口；其他保证见 [产品使用统计](usage-telemetry.md)。
