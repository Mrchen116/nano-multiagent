## MODIFIED Requirements

### Requirement: Agent 列表突出本人的 PA 配置入口
#### Scenario: 双端查找
- **WHEN** 已有 PA 的主人打开 Web 或原生 iOS Agent 列表
- **THEN** 本人的 PA 位于可辨认的优先区，沿用普通助手行样式，Web 与共用界面的桌面客户端整行打开本人助手概览，可从概览进入配置，聊天内配置入口仍直达配置。原生 iOS 整行仍直接打开现有配置，无额外 Configure 按钮；其他用户 PA 不获得此入口或管理权限；搜索保留原联系人匹配字段，从有草稿的配置页切换时先确认是否放弃。
#### Scenario: 无 PA 或读取失败
- **WHEN** 尚无 PA 或读取暂时失败
- **THEN** 普通 Agent 列表保持可用，失败可重试且不当作未创建。
