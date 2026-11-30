# bugfix-834 记忆维护工具接受可见消息短引用

> 把剩下两处也修了。单会话 Agent 的 memory_maintenance 和 Dreaming 的 conversations(read) 都要能直接用看到的 8 位消息 ID。修完在测试服把两条流程都跑通

普通单会话 Agent 的消息头给出 8 位 IM 引用，工具按运行时输入 ID 或原消息 ID 核对授权，回填可见值会被拒绝。Dreaming 的冻结批次保留 Inbox 短消息 ID，节点还原会话引用后将消息引用原样交给 IM，在同一有效范围内短引用查询返回 0 条，原值返回 1 条。

两个现象均在前次隔离验收中复现。这次由真实测试服务的单会话 Agent 发起手动整理，由独立 Dreaming 执行使用来源材料中的短 ID 读回指定原消息。核对实际调用、返回值与原消息，保留当前授权和冻结范围。

## 修复

单会话运行时先按当前会话的可见人类来源核对请求。需要还原时，节点使用绑定 Agent 的持久消息映射；运行时仍须在当前会话找到同一条人类输入。Dreaming 将冻结材料中的会话和消息引用交由节点还原，IM 按既有来源范围、截止时间和原消息 ID 精确读取。

## 验证

- 旧版节点把消息短引用原样交给冻结查询，单会话运行时拒绝非前缀的有效引用。修复后通过回归，含前缀冲突、节点重开、未知引用、其他 Agent 和会话的隔离。
- 隔离测试 IM、Gateway、DSH 与真实模型 codexOAuth:gpt-6.2-sol 完成两条产品旅程。普通 Agent e2e 第 2 轮看见 0fe6bdcb，实际使用该值调用 memory_maintenance(run)，宿主回执 accepted=true、state=completed。记忆仓提交 ba378744 写入主题页和索引，用户在原私聊收到完成回复。
- Global Agent e2e-global 收到带引用的群消息并读取 Inbox，随后手动启动 Dreaming。整合批次里引用的消息 ID 为 e8648c45。独立整理会话调用 conversations(read)，传入群 c_k241y1 和该 8 位值。结果含 1 条原消息 e8648c456f0146eba584c8b61ed7e8fa，version_scope=verified_at_cutoff。整理者核对原文后将正式签收标签「雨石-47-青榆」及适用流程写入项目页，记忆仓提交 6e4d04c。模型的初始引用中也含该标签；本次判断依据是实际工具调用、原文返回与落盘提交。
