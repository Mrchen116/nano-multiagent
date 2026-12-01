# im/ios-client.md (delta for feat-845)

## ADDED Requirements

### Requirement: iOS 原生 Global / PA Agent 设置同步后台执行引擎与单引擎模型配置

iOS 原生客户端在 Global / PA Agent 创建与编辑入口消费与服务端一致的节点开放引擎及可用模型目录，遵循原生表单渐进披露约定展示当前摘要并支持进入二级视图调整允许引擎子集、默认首选与单引擎模型策略；SingleThread 模式不展示该设置项，共享业务校验与离线保护规则见 [agents-nodes.md](agents-nodes.md)。

#### Scenario: iOS 同步查看、定制与保护 Global / PA 后台执行引擎配置
- **GIVEN** 用户在 iOS 客户端打开在线节点下 Global / PA Agent 的创建或编辑页面
- **WHEN** 查看默认摘要或进入「后台执行引擎」二级页面调整允许引擎、默认首选或单引擎默认模型覆盖/模型白名单，或遇到节点关闭某引擎/节点离线
- **THEN** 表单默认展示跟随节点默认或已定制的摘要，提交与回显与 Web/IM 服务端契约完全一致；节点关闭项与离线态给出明确提示并阻止非法保存；SingleThread Agent 页面不显示该入口
