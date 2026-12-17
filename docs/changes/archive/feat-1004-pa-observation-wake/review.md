# feat-1004 按聊天合并 PA 观察提醒审查

## 范围与版本

- [用户场景](spec.md)与[设计 M1](design.md)覆盖主人活跃时的普通来信、时间和身份边界、高优提前合并、到期及来源撤销。设计审查见 [Round 1](design-review.md)。
- executed_base: 04be80de6a61352dbcf6a481e19b027a7f5b1bef
- validated_at: 085ad23317083b9274b98e697e656e336158c04d
- effective_base: 04be80de6
- effective_through: 085ad2331
- 整体结论: Approved

## 审查结果

| 问题 / 要求 | 能力、执行者与模式 | 判断 | 决定性证据 / 限制 |
|---|---|---|---|
| 同一聊天的发言跨主线和话题 | product-journey-review，pa_observation_review 独立实测 | pass | 隔离 daily，主人在话题 A 发言，另一真人在话题 B 和主线分别 @ 主人。58d32e7f、4ae93410 均为旁观且主人近期活跃，等待期间无新 PA 回合。私聊提问 750d64fd 后约 30ms 启动，回复 938e2a43 正确列出两个取件码及各自原消息链接。 |
| 其他聊天、十分钟、真实身份与参与边界 | change-code-review，pa_observation_review 独立全量 | pass | IM personal-sources 与 PA personal-attention 共 28 项复跑通过。覆盖同毫秒顺序、599999ms 与 600000ms、后发消息、代发和外部身份、群内旁观与参与、伪造活跃字段、跟进话题。SQL 计划按会话、发送者和时间范围使用 messages_owner_activity，消息和代发校验按主键查询。 |
| 高优输入及时合并、收件人与原始内容 | agent-context-review / product-journey-review，pa_observation_review 独立复核 | pass | 真实内置模型 codexOAuth:gpt-6.2-sol high。基线会话 d1750f3d… seq 15–25，Agent 回复后 19ms 触发旁观回合。新版 a5f2d8fa… seq 15–35，专业 Agent 回复后两条观察内容已入箱且没有单独唤醒，主人私聊后 34ms 启动，分别读取两处来源，正确回送「松林书声」。seq 45–87 为真人跨话题补验。内部调度标志未进入模型输入。 |
| 到期、补收和撤权 | change-code-review，pa_observation_review 独立核对 | pass | personal-attention 定时器和恢复测试核对首条期限、忙碌、提前通知去重、持久状态和撤权。personal-sources 验证按来信时间和入库顺序判定，补收不使用后来发言。自然等待十分钟未在真模型栈重复。 |
| 共享契约与现有消费者 | change-code-review，pa_observation_review 独立校对 | aligned | Gateway PA 修改观察条款，Global 保留引用。成功准入结果含可选事实，缺失时保留原唤醒逻辑。iOS 仅同步共享生成校验资源，无新增客户端行为。 |
| 整体回归 | 作者自检 | pass | 新测试先在基线复现三项差异，实施后定向 28 项通过。扩大至 28 个文件共 248 项 Vitest 通过，包含前述 28 项。各包构建、pnpm typecheck、inventory:contracts 通过。生成校验初检发现旧资源，重新生成后 check:client-contracts、check:ios-runtime 和 19 项 Python 检查通过。 |

## 观察消息的时间回放

在隔离内存库用既有审计样本的 124 条去正文消息复现同一私聊的时序。只保留时间、发送者类型、是否主人、收件关系和匿名话题分组。按原顺序写入，使用实现中的 IM 发言查询、chatDelivery 和 InboxStore 的实际排程与通知确认，将启用活跃判定和缺少该事实的原行为作对照。未重放其他会话、系统事件、模型耗时、提前消费或业务内容。

| 路径 | 即时高优 | 含到期通知的总批次 | 可读取记录 |
|---|---:|---:|---:|
| 原优先级 | 70 | 70 | 124 |
| 同聊天近期发言合并 | 5 | 23 | 124 |

原样本中确曾触发后续协作的来信仍为高优。约 67% 的降幅仅指上述回放的调度批次，不能换算为生产模型轮次或 Token 节约率。

## Findings 与关闭

无存活 findings。独立审查核实增量仅含一个 PA 观察条款，联系人风险条款未重复。另观察到快速连续五条真人消息时，IM 已记录事件，PA 本地 Inbox 末批可见需要等待，基线约 16.7 秒、新版约 19.4 秒。两次均最终完整接收。该延迟发生在 PA 本地调度入队之前，未判定其具体根因，本次没有调整拉取重试机制。

## 流程收口

- 重要目标和关键设计覆盖上述四个场景。
- 开放问题 / pending / inconclusive: 无
- 最终 delta 校对: aligned
- 同步检查 develop 仍为 04be80de6。隔离新版运行 8cc826809，至 085ad2331 仅更新生成的 iOS 校验资源，所测后端与提示未变化，保留旅程证据。归并与归档只改文档。
- 关键旅程录屏不适用。仅后台模型调度变化，聊天操作及公开界面无改动，依据隔离 IM、主会话轨迹与真实答复进行判断。
- 两套 daily 环境已停止，四个服务进程和端口 61233、62539 已核实退出。临时运行数据回收，摘要与定位保留在本记录中。
- 本地分支交付。未实测飞书、微信、原生客户端及独立直交 Worker。未运行远端 CI 或部署生产。
