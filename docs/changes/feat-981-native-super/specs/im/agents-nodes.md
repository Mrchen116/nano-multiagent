## ADDED Requirements
### Requirement: Global 与 PA 的执行架构
#### Scenario: 选择与了解架构
- **WHEN** 主人在 Web、桌面或 iOS 创建、编辑 Global 或 PA
- **THEN** 主引擎旁独立选择 Native / Super。新建默认 Native，原有助手默认 Super，SingleThread 不展示。圆形问号以同一组任务对比谁负责工作和可选子 Agent，宽屏并排、窄屏纵排，关闭不改草稿。
#### Scenario: 切换预告与恢复
- **WHEN** 主人切换已保存的架构
- **THEN** 保存前预告开启新上下文和历史保留。忙碌时说明如何结束工作或收回话题，失败保留草稿可重试。
## MODIFIED Requirements
### Requirement: Global / PA Agent 配置页提供渐进披露式后台执行引擎与单引擎模型配置
#### Scenario: 后台引擎仅在 Super 生效
- **WHEN** 主人选择 Native 再切回 Super
- **THEN** Native 隐藏后台策略且不受其可用性限制，Super 恢复原配置和原有校验。
