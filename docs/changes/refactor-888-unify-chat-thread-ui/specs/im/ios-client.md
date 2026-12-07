# IM iOS Client Delta

> 目标文件: `docs/specs/im/ios-client.md`

## ADDED Requirements

### Requirement: 原生聊天列表与话题预览清理任务链接与提及原始标签

iOS 原生客户端 SHALL 在会话列表预览与主时间线话题入口预览中解析 `<mention>` 标签为成员显示名，并解包完整或截断的任务/网页 Markdown 链接为可读标题，不向用户暴露原始方括号 URL 或 XML 语法。

#### Scenario: 聊天列表与话题入口预览含任务链接或提及的消息
- **WHEN** 某会话最新消息或某话题最新回复包含 `[任务名](/tasks/...)`（含服务端截断残尾）或 `<mention type="user" target_id="..."/>`
- **THEN** 聊天列表行与话题入口按钮展示可读的任务名称与 `@成员名`，不出现原始 Markdown 链接语法或未闭合的 `<mention` 标签
