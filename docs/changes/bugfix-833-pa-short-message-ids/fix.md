# bugfix-833 PA 创建 Agent 时还原主人消息短 ID

## 原始报告

> 把 agent_creation 漏掉的短 ID 还原补上，顺便查一下还有哪些工具也漏了。修完在测试服让 PA 直接用 Inbox 里的 8 位消息 ID 创建一次，验证能成功。

## 现象与根因

生产第 2023 轮和隔离测试 PA 均把 Inbox 提供的 8 位消息引用传给了创建工具，收到 direct_owner_evidence_required。测试节点已保存该 PA 的短引用与 32 位 IM 消息 ID 的映射。同一引用在 read_messages 调用中会还原；agent_creation 未登记到 ToolReferences 的工具分支，原样传到 IM 的原始主人消息查询。

feat-780 规定 Global/PA 工具可回填的消息短引用不超过 8 位。节点负责还原；IM 根据原消息、发件人、会话与绑定核验创建资格。本次验证需从新发的主人 Inbox 消息开始，经真实 PA、Gateway 和 IM 创建成功，并比对模型实际使用的 ID 与创建回执。审计覆盖需要消费这类短引用的其他工具与直接辅助调用。

## 审查安排

由独立审查者检查短引用的消费方、授权边界与测试覆盖。
