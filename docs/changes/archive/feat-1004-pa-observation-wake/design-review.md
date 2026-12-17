# feat-1004 设计审查

## Round 1

### Metadata

- reviewer: Codex 独立审查者 `/root/pa_wake_design`
- target: `37a70c89f04c1711cf78501fa5c2aca93a4ae36f`，基线 `04be80de6`
- review_mode: full
- mode_reason: 首次 Gate 2，覆盖 spec、design、Gateway delta 与 M1，无历史结论可复用。
- started_at: 2026-12-17T17:01:22+09:00
- completed_at: 2026-12-17T17:03:06+09:00
- duration: 104s

### Verdict

Approved — 0 CRITICAL / 0 WARNING

### Coverage 与证据

- **目标与时间边界**　[需求](spec.md#验收标准)四个场景在 [设计](design.md#关键决策) 和 M1 内闭合。按来信入库时点回看同一 conversation，主线与各 Thread 的本人发言共享窗口。599999 毫秒内合并，600000 毫秒恢复原优先级。同毫秒按写入顺序判定，补收不会倒用后来的发言。对方的真人、Agent 或直交 Worker 身份均不参与选择，主人已读状态也不参与。
- **来源与架构**　`apps/im-server/src/server.ts:347` 装配 PersonalAgents，`personal-agent.ts:175–230,358–369` 掌握发送者、渠道绑定、代发、收件人及准入结果。在成功分支用带索引的消息历史判断，已读或节点重启不会清掉依据。仅扩展 `packages/product-contracts/src/im-gateway-results.ts:67–70` 成功结果，PA 在 `personal-assistant.ts:102–139` 覆盖内部标志。缺字段沿用现有优先级。复用现有请求，免去节点另存活跃状态与跨端同步，依赖方向保持不变。索引随建库入口创建，无一次性迁移。
- **实际交付路径**　IM 的 `personal-agent.ts:390` 通知节点拉取事件。`apps/node/src/main.ts:780,1468`、`packages/personal-assistant/src/runtime-assembly.ts:133` 接入 GlobalAgent。其 `global-agent.ts:1178–1273,637–667,748–790` 经过来源复核后决定调度。`attention.ts:22–40` 与 `product-contracts/src/collaboration.ts:42–47` 将发给主人、目标 PA 和准入分开。只屏蔽活跃旁观的主人收件优先条件，仍可独立响应直接联系 PA 及已触发的 PA 话题，参与群、系统、任务、审核和主动筹划保留原处理。
- **持久化与恢复**　`packages/personal-assistant/src/inbox.ts:759–799,968–978` 按未读条目的最早期限组批，支持高优提前带出、已通知去重和撤权清退。主人再发言只影响后来消息的分类，不延长已排定期限。忙碌、重启及到期无需新消息的行为可用既有调度与定向时钟验证。
- **Agent Context 设计审查**　`inbox.ts:922–950` 和 `global-agent.ts:864–869` 的提醒可同时表达会话引用、未读数、`delivery=observer`、`addressed_to=owner`。模型能用原引用读取消息，观察内容不授予代发权限。保留这些事实并让内部布尔量只影响时间，符合现有工具与指导。实施后应亲读真实合并通知及 read 后的下一请求，核对话题、发送者、收件关系和实际行动。
- **契约与适用范围**　[delta](specs/gateway/personal-agent.md) 对应 `docs/specs/gateway/personal-agent.md:141–159`，保留原四场景，限定主人收件即时条件并新增活跃场景。原话题准入约束（同文件 403–417）仍先行。Global 44–46 已引用 PA 规则。IM 的终态事件通知节点继续成立。即使采用等价的持久化发言索引，delta 也只按可读性和提醒时点判断。
- **Product Journey 设计审查与 M1**　[Runbook](design.md#runbook-for-reviewer) 的隔离 daily 聊天从主人与其他 Agent 的往来到直接私聊 PA，可结合消息 ID、节点入库与调度记录、真实模型通知和读取定位，区分“已入箱待合并”和“未入箱”。结合边界回归覆盖到期、补收、恢复与撤权。单组跨包实施无并行冲突。五端共享后台路径，无新增用户操作或画面，无需原型和录屏。此轮仅判断方案和验证方法，未执行产品验收。

### 历史问题闭环

首轮，无历史问题。

### Issues

无。

### Recommendations

- R1-R1　实施回归可用同一条群内仅 @ 主人的来信对照 PA 为 participant 与 observer 两种身份。在主人刚发过言时，只有 observer 的主人收件优先级变化，能直接检验 [范围与非目标](spec.md#范围与非目标)。

### Author Resolutions

- R1-R1 accepted，M1 增加同一群来信旁观与参与的优先级对照。
