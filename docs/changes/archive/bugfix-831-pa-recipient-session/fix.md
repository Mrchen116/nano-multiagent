# bugfix-831 修复 PA 按收件人发起私聊

## 原始报告

> 为啥他无法发消息给禅啊
>
> ok，也就是主agent的要做的事情不需要任何改变，只是系统内部改

## 现象与复现

主人让 PA 联系同一主人名下的项目助手。PA 分别用对方的用户短引用和 Agent 地址调用 `send_message`，两次收到 `Recipient is unavailable`。随后 PA 尝试以自身身份向主人与该助手的双人私聊发送，IM 按成员身份拒绝。预期交付位置是 PA 与收件助手自己的私聊。

## 根因

[feat-616](../feat-616-personal-agent/spec.md) 将现有 Global Agent 的协作能力与 PA 的外发审核结合。自 `cf1befff96` 起，PA 按联系人解析目标时独立构造 `conversation.query`，漏传当前执行绑定的 `session_id`。IM 校验 Global 主会话时就失败。已有会话 ID 会跳过联系人解析，使用现成会话的发送用例覆盖不到此问题。

线上同版本的隔离重放中，补入主会话 ID 即可解析出两个助手之间的私聊。修复应保留主会话校验、原有外发审核、发送身份和回执语义。

## 审查安排

独立代码审查核对发送和回执查询均使用受信任的执行绑定。通过隔离 IM 与两个助手身份验证正常发送入口、实际收件会话和发送者。

## 修复

PA 按联系人查找目标时，发送和附件回执查询共用 Global Agent 已有的会话查询入口。Gateway 从当前绑定提供执行会话与节点身份，IM 继续执行主会话、成员身份和披露政策检查。私有 PA 按地址联系外部用户时，联系人查询返回稳定的协作范围错误码，发送工具据此说明拒绝原因。

## 验证

隔离 IM 子进程与两个测试助手通过真实 WebSocket relay 通信。由测试驱动 PA 的 `send_message` 并提供固定的允许审核结果。修前以同一收件地址复现 `Recipient is unavailable`；修后收件助手收到交接原文，回执可解析为同一条消息。成员只有 PA 与收件助手，实际发送者为 PA。同一个私有 PA 联系外部用户时返回范围限制，消息库中没有这次发送的正文。

使用 Node 24.22.1 执行 `chat-production-chain`、`personal-assistant`、`global-agent`、`agent-privacy-scope`、`pa-proactive-task-feedback` 和 `agent-privacy-groups-and-pa` 六个测试文件，97 项全部通过。测试覆盖工具调用到收件节点交付，模型选择工具与真实审核模型不在本次实验内。

Platform-Parity-Exempt: 修复位于 Gateway 与 IM 的内部会话查询，所有客户端共用该发送链路，客户端请求参数、界面和已约定的反馈语义保持一致。
