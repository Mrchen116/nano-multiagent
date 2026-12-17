# feat-1003 设计审查

## Round 1

- reviewer: Codex /root/design_review（独立 Gate 2）
- target: b5f7037ff，代码基线 423fd0205，含 spec、design、specs/gateway/global-agent.md、milestones/M1/.gitkeep
- review_mode: full
- mode_reason: 新能力首审，覆盖两条主运行引擎、一级 Worker、路由及模型决策
- started_at: 2026-12-17T12:56:44+09:00
- completed_at: 2026-12-17T12:58:39+09:00
- duration: 115s
- Verdict: Issues Found，2 CRITICAL / 1 WARNING

### Coverage 与证据

- 需求与现状。spec.md:9–22,30–65 与 design.md:11–17 将保留判断、交还后的恢复放在一项变更中。判断依据是事项、意图和后续直接沟通需要，没有把特定场景、等待时长或确认动作写成业务规则。当前 DSH 根在 global-mode.ts:66 拒绝 send 带目标，CLI 根在 cli-workers.ts:121–131 忽略目标，manager.ts:201,216 与 report-bridge.ts:135–137 有等待下一轮和 waiting 交还两类指引。问题定位成立。
- 架构。PA global-agent.ts:1451–1460,2522–2619 已持有根身份、PA 主人私聊、未读、IM 关注和独占校验，tool-references.ts:296,801–802 支持规范化和回投短目标。由 PA 核对历史并在异步关注后重查，执行侧在根内检查原 Worker、刷新作用域和派工，符合现有职责。DSH 的 manager.ts:918–953,1211–1227,1588–1657、agent-config.ts:121–130,289–297 与 global-mode.ts:442–485 提供复用点。无需新增路由表、计时器、二级工具授权或部署迁移。CLI 根不能直接假设具备 DSH 根的全部护栏，见下。
- Agent Context 设计模式。按方案推演，主 Agent 从交还报告取得 worker_id，从已读来源取得短目标，只有需要恢复直连时才用 send 同时传二者与本次材料。普通 send 保留后台语义。Worker 公开回复后可以结束回合保持等待，交还才撤权。实施时须亲读真实模型首次、工具回执后及恢复时的输入与行动，核对当前工具、指引、身份、材料来源、拒绝原因、交还报告与最终公开回复，特别检查 CLI 静态工具桥在交还后的提示和拒绝。此轮未运行产品。
- Delta 与验收。对照 docs/specs/gateway/global-agent.md:432–464，MODIFIED 沿用原四个 Scenario，补充同一 Worker 原话题恢复，PA 由 personal-agent.md:14–23 引用且范围未扩大。允许按持有关系动态注册或由已有桥逐次校验，未规定行业判断。单组 M1 无并行冲突，设计已选真实模型、独立 Context 与产品旅程，Web 录屏结合 Work 能证明用户可见连续性与执行者身份。无新增界面设计，无需原型。负例还需覆盖以下路径。

### 历史问题闭环

首轮，无历史问题。

### Issues

**R1-C1 · CRITICAL · 外部 CLI 主引擎的群聊出站审核没有落点（CONFIRMED）**

design.md:17,22–23 要求保留审批，delta:13,32 要求恢复后仍执行群聊出站审核。DSH 根通过 packages/dsh-integration/src/index.ts:269–270 与 policy/approval.ts:406–477 做受众和真实话题证据审核。但外部 CLI 根从 packages/cli-runtime/src/runtime/cli-workers.ts:207–223 经 cli-main-runtime.ts:1695,2059–2084 直接调用产品接口，packages/personal-assistant/src/global-agent.ts:1826,2834–2874 查到活动绑定后即可发布。活动标记、IM 写权限和 CLI 原生工具审批均无法证明本条对外内容已审核。按方案原样复用，恢复后的 Global 群聊回复可绕过 delta 承诺的审核。请明确该分支的审核归属与不可用时的拒绝路径，保持 CLI 零 DSH 依赖，并验证关闭审核不发布、开启时保留真实发送者和本次派工、本人私聊豁免。

**R1-C2 · CRITICAL · 外部 CLI 根收回与异常释放没有现成闭环（CONFIRMED）**

design.md:22–23 把显式停止和异常交给既有机制。packages/cli-runtime/src/mcp/host-gateway.ts:376–392 只暴露 start/send/stop，runtime/cli-workers.ts:110–119 的 stop 只停 driver，:290–310 的异常走普通回调，runtime/cli-main-runtime.ts:1696–1722 只通知根。PA global-agent.ts:125,3231–3252 的终止释放依赖 worker.thread.terminated，CLI 根没有此通知。用户停词由 PA 先释放再停的路径不能替代根主动收回。恢复后根可能无法解锁话题，未答消息继续滞留。请明确 CLI 根主动 undelegate、stop 和异常终止怎样释放 PA、清本地权限并只回流一次。验证普通 turn_end 仍静默持有、交还只送一份报告、主 Agent 能随时收回再发言。

**R1-W1 · WARNING · 可重试失败与主动收回共用结束原因（CONFIRMED）**

design.md:16 要求最近一次记录为 handback 且回滚后仍可重试，:23 指定复用 undelegate。PA global-agent.ts:2623–2635 始终落 undelegate，thread-delegations.ts:186–229,486–494 为每次绑定另插记录再写结束原因。若绑定成功后原会话发送失败，末条将变成 undelegate，合法重试被拒。直接忽略所有 undelegate 又会穿透主动收回。请区分仅限本次未成功派发的回滚和真实收回，明确历史筛选，并覆盖一次失败后重试、真实收回后拒绝两例。

### Recommendations

无额外建议。

### Author Resolutions

- R1-C1 accepted。design「两条主引擎路径的边界与失败处理」与 delta 明确审批能力校验。依 feat-932 Q2，独立 CLI 根不增设分类器，需要独立审核但不可用时拒绝恢复；DSH 根仍覆盖外部 Worker 群聊审查。
- R1-C2 accepted。同节补齐 CLI 主动释放、回调静默和异常终止通知，区别 PA 先行释放。
- R1-W1 accepted。同节明确独立回滚原因与历史筛选，加入重试及主动收回反例。
