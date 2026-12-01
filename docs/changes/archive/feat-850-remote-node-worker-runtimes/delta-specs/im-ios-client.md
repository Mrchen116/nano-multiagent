# Delta Spec: im (ios-client)

> Target: `docs/specs/im/ios-client.md`
> Change Unit: `feat-850-remote-node-worker-runtimes`

## ADDED Requirements

### Requirement: iOS 原生设备详情同步支持在线管理节点后台执行引擎与工具审批模型

iOS 原生客户端在「我的电脑 → 设备详情」中提供与 Web 一致的节点级「后台执行引擎与审批模型」在线管理入口：对在线设备支持查看各引擎本机可用状态与已发现模型概况、多选调整开放引擎、触发刷新可用模型，以及在「跟随各助手自身模型（默认）」与设备已注册模型之间切换工具审批模型；离线、升级切换/恢复中与零引擎拦截规则与 [agents-nodes.md](agents-nodes.md) 保持一致。

#### Scenario: iOS 设备详情查看、刷新并热更新执行引擎与工具审批模型
- **GIVEN** 用户在 iOS 客户端打开自己名下的设备详情页
- **WHEN** 设备在线，用户进入「后台执行引擎与审批模型」二级页面勾选/取消引擎、点击刷新模型或切换工具审批模型并保存
- **THEN** 修改免重启生效且回显最新配置；取消至零个引擎时阻止保存并提示；设备离线或升级切换中时禁用编辑与提交并说明原因
