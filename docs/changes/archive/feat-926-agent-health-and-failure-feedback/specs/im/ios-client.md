# Delta: im/ios-client

## Target

`docs/specs/im/ios-client.md`

## ADDED Requirements

### Requirement: iOS 原生客户端同步呈现 Agent 运行异常态、结构化失败提示与重试

原生 iOS 客户端同步消费 `health` 运行健康态与 `agent_processing_failed` 系统提示：会话列表（单聊行与 PA 置顶行）、新建聊天与单聊详情头部在节点在线但 Agent 处于 `degraded` 态时呈现橙黄异常圆点，离线保持灰态，恢复健康后实时回到绿点；`Agent ↔ Agent` 组合双头像继续遵循既有契约不叠加状态圆点。单聊与 `AI 协作` 聊天详情顶部展示对应的轻量异常横幅（管理者与非管理者遵循服务端裁剪后的权限文案，管理者可原生跳转至对应 `AgentConfigView`）。聊天消息流将 `agent_processing_failed` 渲染为带明确主语与本地化人话原因的结构化系统提示卡（不再退化为裸英文 `kind` 气泡），管理者可直接触发幂等「重试处理」并实时看到 `正在重试` / `已重新处理` 状态收敛。

#### Scenario: iOS 端呈现橙黄运行异常态与本地化结构化失败提示并支持管理者重试
- **GIVEN** 某全局 Agent 处于 `degraded` 态并在会话中留有 `agent_processing_failed` 系统提示
- **WHEN** 用户在原生 iOS 客户端浏览会话列表并打开该会话
- **THEN** 单聊与 PA 头像显示橙黄异常圆点（`Agent ↔ Agent` 双头像保持不叠加圆点）、聊天详情顶部显示异常横幅，消息流渲染本地化带主语的失败提示卡而非原始英文 `kind`
- **AND** 管理者点击「重试处理」后状态实时收敛、可原生跳转至 `AgentConfigView`，非管理者仅见脱敏文案且不显示管理或重试按钮
