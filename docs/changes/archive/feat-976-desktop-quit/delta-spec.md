## MODIFIED Requirements
### Requirement: Desktop 客户端保持系统登录自启、菜单栏或系统托盘常驻与受管更新
在 docs/specs/im/desktop-client.md 关窗场景后新增：

#### Scenario: 明确退出限制本机收尾时间
- **WHEN** 用户选择退出 Crewden 或在 macOS 按 Cmd+Q
- **THEN** 客户端立即响应，无需常规确认，在共享十秒内结束，仅收回确认受管的本机服务，保留手动停止偏好
- **AND** 停止接单并取消执行，保留已写入的消息、轨迹和进度，重启能识别中断并支持用户继续，已有可续会话按原权限自动续办并先核实未知结果，不自动重试有副作用的操作
- **AND** 系统关机或重启时尽快收尾，不阻塞系统
