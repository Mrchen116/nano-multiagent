# im-server - iOS Client Specification (Delta)

> 目标 canonical area: `docs/specs/im/ios-client.md`

## Requirements

### Requirement: iOS 原生提供全局模式 Agent 事件源管理与聊天提案卡降级呈现

iOS 原生客户端在个人助手（`PersonalAgentManagementView`）及本人名下 `global` 工作模式数字员工管理入口（`AgentsView`）中新增原生「事件源」视图（`single_thread` 模式不展示），消费同一 IM 事件源接口：支持查看事件源列表（含 Gmail、通用外部推送、节点本地监听）、健康状态与授权失效/异常提示、近期事件记录（区分静默入箱与及时唤醒），并支持原生启停与删除；复杂的首次 OAuth 授权或节点本地监听配置清晰引导用户前往 Web/Desktop 完成。同时，原生聊天流收到事件源接入确认卡片时，以结构化只读/取消降级卡片呈现提案摘要，并引导需要授权或接收一次性令牌的确认动作前往 Web/Desktop 完成。

#### Scenario: 在 iPhone 原生管理本人全局模式 Agent 的事件源并接收异常可见性
- **GIVEN** 用户在 iPhone 登录已绑定且名下全局模式 Agent 已接入事件源的账号
- **WHEN** 用户打开该 Agent 的原生「事件源」视图，查看列表与近期事件并切换启停或删除事件源
- **THEN** 列表准确展示每个来源的类型、运行/授权失效/异常状态与近期事件记录，启停与删除实时生效并受节点离线只读保护
- **AND** 点击新增需要浏览器 OAuth 或节点本地配置的来源时，展示清晰的前往 Web/Desktop 完成首次配置的指引

#### Scenario: 在 iPhone 原生私聊收到事件源接入确认卡片
- **GIVEN** 用户在 iPhone 与自己名下全局模式 Agent 的 1 对 1 私聊中收到一条事件源接入确认提案消息
- **WHEN** 消息流渲染该提案卡片
- **THEN** 卡片清晰展示事件源类型、过滤摘要与当前状态（待确认/已确认/已取消），用户可直接取消提案或按指引前往 Web/Desktop 完成授权与确认，不出现空白消息或凭据明文
