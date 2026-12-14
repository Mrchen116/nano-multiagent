# bugfix-968-usage-first-success · Review

## 范围与版本

- 需求与判据见 [fix.md](fix.md) 和 [使用统计](../../../specs/im/usage-telemetry.md)。独立审查包括代码、实际用户首聊路径、补发、拒绝与保留的授权边界。
- executed_base 与 effective_base 为 b63a7d612ae7b696d7af9ddbd549f0b8f0351c13，交付同步时 develop 未前移。
- validated_at: `bdd821b49aebad5a6e11986fd5ce3ea743a227c3`
- effective_through: `bdd821b49aebad5a6e11986fd5ce3ea743a227c3`。之后仅归档记录。临时组合树为 334f6d9b1c54120f1ae562ca4c89e921b6590f19。
- 整体结论：Approved

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 仅同意后可采集，热路径、去重、重放与撤回边界 | change-code-review，独立 review968，full + delta | pass | 同一节点连接、观察时间、历史会话过滤、新写入和代际检查。重复 HTTP 批次、失效授权、失败终态、流式增量和工具/模型查询计数回归通过。 |
| PA 主人回执是否在投影滞后时仍可归属 | change-code-review，独立 review968，closure | pass | 见 F1。结合 #719 的目标解析与回执、#721 的引导与运行时路径核实组合树。175 项组合回归，未运行组合版 DMG。 |
| 安装授权、首聊与接收器故障恢复 | product-journey-review，独立 review968，full + closure | pass | 复算未公证 Mac DMG 哈希，核对两组独立新装截图、HTTP 和业务记录、接收端活查。首创 504 保留输入，重试后 201，正常首聊。发送恢复后 1 个账号，开始、完成、首响样本、首次成功各 1。安装模型与助手就绪各 1。账号模型配置发生在同意前，未追溯。拒绝组首聊成功，无安装日记录或待发。 |
| 当前契约、消费者和最终变化 | change-code-review，独立 review968，corrected-delta | no spec delta | 沿用使用统计和 Work 契约，无新采集类别。共享 IM 对所有客户端一致，宿主安装选择仅桌面适用。未覆盖外部 CLI 实包、iOS 真机、Windows 或原生窗口。 |

## Findings 与关闭

- F1 · P1 · confirmed。首轮 9304e6061（pre_fix_head）中 PA 收到发送回执而本地镜像未到时丢失已发事实。独立审查用真实组合模块和受控延迟投影复现，发送和幂等重试之后 0 条事实。bdd821b49 在镜像缺失时读取原运行时尚未投影范围内的持久位置。独立复验同脚本为 1 次发送、1 次位置读取、投影后 1 条回执，未重复发送，已关闭。
- 首次创建超时系验收观察，保留日志和页面复现，未修改既有超时或将此问题宣称已解决。

## 流程收口

- 开放问题 / pending / inconclusive：无
- 最终补丁后重跑实际 DMG 的同意与拒绝路径，补验时序及 PA、IM 组合回归。前端和存储实现未变，保留首轮证据。
- 变化在业务事实与接收端计数，未改界面或操作。关键旅程采用 01–07 截图、控制请求、Work、队列和接收器摘要对账。原件在本地隔离证据目录，不上传。
- 独立审查已完成，主执行者回收隔离服务、密钥与临时构建，保留 PR 工作树和脱敏证据。交付仅限 Draft PR 与 CI，未授权合入或发布。
