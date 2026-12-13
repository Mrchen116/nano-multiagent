# feat-938 As-built Design

本文在快修实现后事后形成。

## 实现范围

基线为 origin/preview/desktop-solo-all-phases 的 d88e1b320，初版实现 fc9ad079b。覆盖 IM Server、共享消息契约、Web 与 SwiftUI。未修改节点或模型执行。

## 最终结构与关键决策

- IM 的 MessageRecords.senderView 在本人消息逐人回执投影处返回可选 agent_handling。仅对内部私聊的单个 Agent 收件人查询本条有效投递。传输写入仍等待，节点 accepted 或后续 sent 确认已接收。read 和消息气泡的 completed 都不足以证明正在处理。
- GlobalAgent.commitInboxRead 已提供 inbox_read_committed。WorkRecords.append 在原事务中只关联完整来源、同会话、同消息、同目标 Agent 的未终结投递。direct_message_turns 按消息主键关联实际轮次，复用运行状态，避免翻查历史 Work 或暴露工作内容。轮次变更后 Work.append 按会话合并发送已有的 message.receipts_changed 刷新通知。
- 仅运行中的对应轮次显示思考，等待审批时只说明已接收。终态、失败、取消、无对应投递时省略投影。消息或 Work 删除级联删除关联。启动时幂等建表，无一次性迁移，旧消息不回填。
- Web 的 ChatWorkspacePage 将本人最新主时间线消息交给 directAgentStatus。原 PA 协作区复用头像和状态槽，保留其他提醒。原生 ConversationView 使用相同判定和本端头像。未接单时只按联系人明确离线切换文案。明确引用匹配本条即可收起。无引用回复由服务端使用 message_sent 匹配同会话同轮次的实际发布，不让上一轮的迟到回复覆盖新消息。已接收后节点断开时保留接收提示，不再宣称仍在思考。客户端离线、查看历史定位窗口时隐藏动态状态。
- 不增加计时或额外订阅。重复 WebSocket 回显保留发送者专属投影。没有处理证据时不显示思考。回滚按版本撤回本次改动，无需删表。

## 五端对齐矩阵

| 平台 | 处置方式 | 验证投影 |
|---|---|---|
| Web | shared | 同版 Chromium 私聊、群聊、手机宽度，组件与集成测试 |
| Desktop (macOS) | shared | 复用 Web 状态行和消息协议，无宿主改动 |
| Desktop (Windows) | shared | 共用 Web 构建，无原生 IPC 变更 |
| iOS | native-sync | SwiftUI 消息模型与底部头像行、生成的 HTTP 校验、模拟器构建及私聊界面 |
| Node (macOS / Windows / Linux) | shared | 复用现有 relay 和 Work 事实，受控节点验证 IM 消费 |

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力与所需证据 | 已有用户验收 / 证据定位与缺口 |
|---|---|---|---|
| 独立审查 | 回执与执行是否区分，是否会串会话或残留，提示是否轻量 | change-code-review、frontend-experience-review，完整 diff、受控事件及同版界面 | 用户已查看新版截图并验收，未接入真实模型 |

## 验证定位

- apps/im-server/tests/e2e/relay-recovery.test.ts 覆盖传输、接收、送达、已读、错误来源、部分读取和精确处理轮次结束、同轮发布。
- personal-agent.test.tsx 覆盖旧 pending、引用回复、失败与隐私提示。隔离 IM 用合成账号登录同一 Web 构建，控制节点回执、Work 和回复。实测边界见 review.md。

## Canonical 文档影响

增量见 [私聊状态](specs/im/conversations-messages.md)，已归入 IM conversations-messages，并同步包入口。
