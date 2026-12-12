# feat-939 设计审查

## Round 1

### Metadata

- reviewer 为独立 Codex Agent `/root/design`，target 为 `cfc73194b`，实现基线为 `origin/preview/desktop-solo-all-phases` 的 `d88e1b320`。两者差异仅为本单元设计材料。
- review_mode 为 `full`，mode_reason 为首次 Gate 2，覆盖首文档、全部设计决定、3 份 delta 和 M1。
- started_at `2026-12-12T16:09:01+09:00`
- completed_at `2026-12-12T16:13:13+09:00`，duration `252s`

### Verdict

Issues Found，2 CRITICAL / 1 WARNING。

### Coverage 与证据

- A、C。`apps/node/src/main.ts:511–544` 组装实际 CLI 分区，`packages/cli-runtime/src/runtime/cli-main-runtime.ts:380–389,1363–1405,1543–1584,1845–1868` 可见握手、send、排队下一轮与旧回调风险。`drivers/acp-driver.ts:569–588,668–682` 按能力恢复与设置模型。实例隔离、显式取消、仅对协议确认设期限、复用 `terminateRuntimeTree` 与原会话重建路径合理。长工具、审批、静默均不构成强杀依据。保持 DSH 公开接口和原网络恢复，避免通用 `session.cancel` 的 Worker/Workflow 连带停止（`packages/dsh-integration/src/index.ts:1498–1511`）。
- B、E。保留 Node 编排、CLI 管进程、integration 管 DSH 绑定、Global 管 Inbox/Work 的现有职责。复用配置收据、会话轮换与交接摘要可行。应落实目标范围的占用检查，现有 `index.ts:318–321,1112–1126` 的分区级 `activeSubagents` 及吞错快照不能直接充当目标检查。限时与取消见 R1-C1。
- D、E。`apps/im-server/src/messaging.ts:1199–1250` 每次创建独立 relay，`gateway.ts:960–995` 可依活动 relay 原地结算。停用同事务收束、中断可重试与旧客户端沿用 failed 合理。节点尝试边界与健康顺序分别见 R1-C2、R1-W1。
- Delta 与范围。`gateway/global-agent`、`im/agents-nodes`、`im/gateway-relay` 三项新增规则可分别约束 Global/PA、设置与回执，允许不同驱动实现。与 `gateway/agent-capabilities.md:1540–1544` 的安全交接、`gateway/global-agent.md:317–327` 的冷恢复同时适用，需区分未执行唤醒、已中断尝试及可安全原生续跑。未扩为 SingleThread 专项，未改聊天状态行。无一次性部署迁移。
- 专项与 M1。Web `agent-model-field.tsx:128–150` 和 iOS `AgentConfigView.swift:441–449` 的引擎选择器有条件显示。按设置 delta，纯 DSH 也要能从编辑页重连。复用现有操作层级、确认与反馈，设计已交代草稿隔离和生效语义，无需另造 HTML 原型。单一 M1 覆盖实际组装与共享契约，无并行写入冲突。已选 `frontend-experience-review`、`product-journey-review` 和 `agent-context-review`，Web 录屏及 iOS 模拟器观察计划合理。实施审查应从 IM 真实操作进入，读恢复后首个真实模型输入、Inbox read 后下一请求及最终回复，确认交接历史不会成为新指令，PA 授权未扩大。区分模拟 ACP、真实模型及实际 OS。本轮只审设计，未作产品体验或现场根因判定。

### 历史问题闭环

首次审查，无历史问题。

### Issues

#### R1-C1 旧请求过期后仍可能中断新工作，同引擎换模型也可能无限等待

`design.md:32,37–39` 给出了局部宽限，但未确定串行等待、写盘与实际生效的总期限及取消边界。`apps/im-server/src/node-rpc.ts:36–56` 仅给部分命令传期限，取消只发给 inspection。`packages/personal-assistant/src/configuration.ts:39–45,69–83` 串行排队，apply 异常时保留 pending。`packages/dsh-integration/src/index.ts:1094` 调用 `agent-config.ts:81` 等待该 Agent 的全部会话，即使仅中断根轮也可能卡在正常运行的子会话。仅让 IM 超时或对 RPC 竞速会留下后台操作，用户重新发消息后旧重连可能才开始执行。

请明确过期或被取消的排队操作如何阻止迟来的中断，准备阶段如何在占用不安全时及时拒绝，以及写盘后 pending 如何限制新旧引擎接单并收敛，避免释放后旧请求再更改运行态。验收覆盖排队超时后新轮仍运行、DSH 同引擎换模型遇活跃子任务和迟到 apply，不需要增加聊天控件。

#### R1-C2 未读的失败重试与可重排消息尚缺可区分的归属事实

`design.md:33,39` 同时承诺中断未读重试并重排未执行消息。`packages/personal-assistant/src/inbox.ts:580–588` 冻结的是**全部未读 seq**，`admitRetry` 在 `440–455` 复用 seq 并覆盖 relay，`537–549` 再按 seq 读取当前 payload。旧通知投影可能因此拿到新尝试的 relay，IM 端核对活动 relay 也无法纠正。`global-agent.ts:2168–2182` 的成功分支仅认实际消费，当一次重试已送入模型却整轮未 read 时也需要明确结局。

请确定通知或消费事实如何稳定绑定当次 relay、如何区分本轮交办与快照里顺带出现的历史未读，以及旧轮已结算的尝试与仍应自动继续的排队消息各自如何恢复。验收覆盖同一消息二次重试后补投旧轮、已读与未读混合、成功轮未消费原重试、跨重启恢复，确认不误结算、不重做、后到消息可继续。

#### R1-W1 当前健康与旧卡仍有两条互相覆盖的写入路径

`design.md:27,32–33` 规定成功主轮证明健康，尚未说明迟到回执的优先级。`packages/personal-assistant/src/global-agent.ts:417–448` 重连后先发最新健康，再补旧回执。`apps/im-server/src/gateway.ts:988,1007–1015,1084–1091` 又以接收时间更新健康，`agent-health.ts:47–112` 没有新旧事件排序。旧失败可在新成功后重新降级，旧成功也可清除新故障。另 `apps/node/src/main.ts:350–375,1674–1676` 的切换上报兼有解除本地周期暂停的作用，删掉切换成功上报后需保证 CLI 切回 DSH 成功时仍能解除暂停。

请指定 Global/PA 健康的权威来源或顺序规则，说明本地周期暂停何时解除，覆盖断线积压后的正反顺序及 CLI 认证失败切回 DSH 成功。保留原卡独立结算和现有外部 CLI SingleThread 路径。

### Recommendations

无额外建议。

### Author Resolutions

- R1-C1 accepted。设计增加操作期限与断点，对重连拒绝排队，切换前排除同助手活跃子会话，写后按同一操作恢复。
- R1-C2 accepted。增加独立尝试、实际交办与下一轮重排的归属约束，覆盖未读成功轮。
- R1-W1 accepted。明确健康排序与调度暂停分离。基线实验另发现连续切换后 Work 注册冲突，纳入验证。
- 用户补入 P0 先验证后切换，对应 spec F–H，连同上述修订复审。
