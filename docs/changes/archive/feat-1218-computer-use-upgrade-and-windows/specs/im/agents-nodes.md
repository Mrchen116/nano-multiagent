# im/agents-nodes.md — Delta Spec (`feat-1218`)

> 目标文件: [`docs/specs/im/agents-nodes.md`](../../../../specs/im/agents-nodes.md)

## MODIFIED Requirements

### Requirement: 电脑操作权限引导与故障恢复

#### Scenario: 区分网页可用与实际缺失的 Mac 权限，以及 Windows 免权限就绪态
- **WHEN** 助手开启「电脑操作」且运行在在线 macOS 或 Windows 节点上，客户端展示其能力页
- **THEN** macOS 节点权限齐备（`ready`）时保持安静不弹警告卡；缺少权限（`needs_permissions`）时区分说明当前可操作网页以及操作 Mac 应用实际缺少的权限项，明确指示在系统设置中勾选「Cua Driver」；在运行该助手的本机 Mac Desktop 提供一键「打开系统设置」且切回窗口自动复检（不依赖手动「重新检测」），在 iPhone 或其他设备上明确指明目标电脑名并在回前台时自动刷新。
- **AND** Windows 节点无系统隐私权限项，`ready` 时保持安静不弹卡，`starting` 时提示组件正在准备中；Linux 等不支持桌面控制的节点不展示桌面权限或恢复卡片。

#### Scenario: 双平台组件未启动时提供一键重试恢复
- **WHEN** macOS 或 Windows 节点的 `desktop_permissions.state` 为 `start_failed` 或 `not_installed`
- **THEN** 卡片与生效提示均不引导用户手工安装或寻找 `CuaDriver`，而是提供「重试」按钮调用 `POST /im/v1/nodes/:node_id/desktop-control/ensure` 触发节点修复并刷新能力状态（Windows 不展示 macOS 系统权限项或「打开系统设置」入口）。
