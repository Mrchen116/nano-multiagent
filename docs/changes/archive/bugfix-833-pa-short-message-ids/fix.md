# bugfix-833 PA 创建 Agent 时还原主人消息短 ID

## 原始报告

> 把 agent_creation 漏掉的短 ID 还原补上，顺便查一下还有哪些工具也漏了。修完在测试服让 PA 直接用 Inbox 里的 8 位消息 ID 创建一次，验证能成功。

## 现象与根因

生产第 2023 轮和隔离测试 PA 均把 Inbox 提供的 8 位消息引用传给了创建工具，收到 direct_owner_evidence_required。测试节点已保存该 PA 的短引用与 32 位 IM 消息 ID 的映射。同一引用在 read_messages 调用中会还原；agent_creation 未登记到 ToolReferences 的工具分支，原样传到 IM 的原始主人消息查询。

feat-780 规定 Global/PA 工具可回填的消息短引用不超过 8 位。节点负责还原；IM 根据原消息、发件人、会话与绑定核验创建资格。本次验证需从新发的主人 Inbox 消息开始，经真实 PA、Gateway 和 IM 创建成功，并比对模型实际使用的 ID 与创建回执。审计覆盖需要消费这类短引用的其他工具与直接辅助调用。

## 审查安排

由独立审查者检查短引用的消费方、授权边界与测试覆盖。

## 修复与验收

节点在处理 agent_creation 入参时使用本 Agent 已保存的消息引用映射，仅 source_message_id 需要还原。request_key 作为幂等键原样传递。IM 继续对原消息精确授权。

回归测试先在旧代码上因收到短引用而失败。修复后，短引用契约、节点工具、PA 和 IM 的四组测试共 52 项通过。隔离测试服上的真实 PA 收到一条新的主人私聊，Inbox 返回 b1cd210a，第 5 轮依次调用 inbox、skill、agent_creation、send_message。第一次创建调用填入 b1cd210a，返回 created，独立 Agent id8check 的配置可读取。IM 创建记录保存的是同一条 32 位原消息，幂等键仍是 b1cd210a。

## 同类工具审计

Global/PA 的消息读取、搜索、话题、Inbox review、发送及引用消息、附件、任务、personal_sources 均已有短引用处理。Inbox 图片使用实际已读页校验来源，再还原原消息；电脑请求由节点按本 Agent 的映射解析。该范围内唯一的入参遗漏为 agent_creation。

另有独立的单会话运行时问题。普通 single_thread Agent 的消息头展示 8 位 IM 消息引用，memory_maintenance(run).request_ref 在直接人类输入上比对运行时输入 ID 或完整来源 ID。隔离 DSH 运行时用模型夹具提交该 8 位引用，重现了 “An actual applicable human request reference is required”。该项属于本次审计发现，尚待修复。PA 读取当轮 Inbox 的记忆维护路径可按已读页的短引用核对。

Dreaming 后台的只读 conversations(read).message_id 也能遇到短引用。批次材料保留原 Inbox 的工具输出，节点对该查询只还原 target，IM 按原消息 ID 精确过滤。在隔离测试数据库中选取满足冻结条件的消息，经节点产品调用及实际 IM 查询函数，8 位引用查到 0 条，32 位原值查到 1 条。该审计未启动完整 Dreaming 周期。
