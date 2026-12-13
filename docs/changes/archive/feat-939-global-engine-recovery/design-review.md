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

## Round 2

### Metadata

- reviewer 为独立 Codex Agent `/root/design`，target 为 `55640645f`，基线为 `origin/preview/desktop-solo-all-phases` 的 `346275498`。
- review_mode 为 `full`，mode_reason 为新增 P0 用户需求 F–H 引入真实计费验证、共享写入接口、例外授权与跨端交互，复核 A–H、全部 delta、M1 与 R1 修订。
- started_at `2026-12-12T16:15:25+09:00`
- completed_at `2026-12-12T16:17:29+09:00`，duration `124s`

### Verdict

Issues Found，2 CRITICAL / 0 WARNING。

### 历史问题闭环

- R1-C1 accepted → closed。设计第 103 行在首次中断前校验期限、生命周期和版本，拒绝排队重连，DSH 同引擎改模型也检查全部待空闲会话。持久化后冻结旧入口，通过相同操作恢复。第 108 行覆盖子任务与迟到应用。P0 新增的 IM 未获节点准入场景另见 R2-C2。
- R1-C2 accepted → closed。第 104 行分开展示快照与实际交办，冻结 relay，未消费的重试单独收束，重排限定在尚未执行且未消费的消息。第 108 行追加连续重试验收。
- R1-W1 accepted → closed。第 104 行按主轮发生顺序决定健康，本地解除暂停与远端成功分开，第 108 行追加乱序验证。

### Coverage 与证据

- A–E。对比两轮 preview 基线，新增改动集中在 feat-938 私聊状态与 Work 投影。R1 的 CLI 进程、ACP 能力分支、DSH 取消和 Inbox/IM 回执路径仍成立。本单元不接管该状态行。保留原生会话优先、无沉默强杀、后台与共享进程隔离。M1 增加连续切换的 Work 主会话归属检查。
- F–H。设置和创建以已保存值、候选、验证、应用和回执作区分，能表达普通 Global、PA、纯 DSH 重连及新 ACP 选为主引擎的风险。Web 的 `personal-agent-dialog.tsx:32–33` 和 onboarding 各自有 PA 创建及重入，iOS 的 `PersonalAssistantSetup.swift:62–64,91–96` 单独处理选择。需按实际默认模型核对凭据，恢复已准入创建不再次计费。原位取消、次级显式风险继续与错误保留草稿足以指导设置页实现，无需额外原型。服务编辑路径另见 R2-C1。
- 架构与 Context。候选验证由所属节点执行，内置走 integration 公开接口，临时 CLI 隔离工作区与宿主工具，ACP 必须取得 prompt 后真实助手文本。与 `packages/dsh-integration/src/model-setup.ts:295–314` 的最小请求、非空文本判定可对照。验证结果不投影为健康、业务成功或聊天。保留 R1 的上下文与授权验收，新增检查探测输入不含业务资料。既有 `drivers/drivers.ts:421–423,530–537` 的普通工具权限不可直接视为探测限制。
- 专项与契约。设计第 52–59、108 行保留真实 Web、iOS 模拟器和真实模型输入验收，受控 ACP 故障另列，M1 同步扩容；无新增一次性部署。三份 delta 对主执行、设置、独立回执的归属仍合理，API 写入与 current 的适用边界见下。此轮仅作设计审查。

### Issues

#### R2-C1 API 地址与密钥编辑尚无兑现取消、过期保护和风险继续的写入路径

`spec.md:54–64` 与 `specs/im/agents-nodes.md` 将 API 连接变更列入 F–H。设计第 97–98 行的验证请求仅面向已能引用的模型，服务修改沿用 ModelSetup。现有 `apps/node/src/model-setup.ts:156–165,377–395` 的 save 在探测后自动进入写入，cancel 面向当时全节点活动操作。`packages/product-contracts/src/node-rpc.ts:96–114` 没有按操作取消、待确认应用或风险继续语义。Web `model-services-panel.tsx:273,382` 和 iOS `ModelServicesView.swift:130–146` 也是独立入口，iOS 明示退出后节点可能继续。旧取消可能影响下一次操作，离开后迟到通过也可能改掉服务。超时后原流程只能失败。

请明确 API 草稿从真实探测到授权保存的边界、按次取消和迟到隔离，保留节点侧密钥、不重复探测。说明 Web/iOS 费用与结果提示及超时例外，协调 `docs/specs/gateway/agent-capabilities.md:565–573` 与 `docs/specs/im/agents-nodes.md:900–919` 的现有验证保存规则。验收包含更换地址或密钥、验证中离开或取消、明确失败与超时后显式选择，核实旧连接和草稿。可复用现有探测，不要求另建服务。

#### R2-C2 新写请求在 IM 已记录但节点尚未准入时可能丢失验证约束

设计第 98、103 行覆盖已准入操作及旧调用无票自动验证，缺少两者之间的重发判据。`apps/im-server/src/control.ts:342–389,426–438` 在联系节点前落 pending，并从存储的候选重建请求，节点返回 pending 即会重发。`packages/personal-assistant/src/configuration.ts:37–45` 对未知操作也返回 pending。若首次写未送达，刷新恢复可能把新请求当无票旧调用，重新计费并在原授权过期后中断正在运行的助手。

请明确未准入请求重发仍受原验证对象、有效期和显式风险选择约束，凭据缺失或过期不得转入旧调用自动验证或刷新授权期限。已准入请求继续按原 operation 恢复。用首次写未到节点、恢复时票已过期与已准入仅丢回执作对照，检查不误切、不重复调用、能重新发起验证。

### Recommendations

无额外建议。

### Author Resolutions

- R2-C1 accepted。设计末节新增 API 服务编辑 verify_save → 按 operation_id 确认或取消协议、例外授权、离开失效及原设置契约增量。
- R2-C2 accepted。设计末节补齐写前票据期限随 IM 操作持久重发、Node 首次准入边界及三种恢复测试。

## Round 3

### Metadata

- reviewer 为独立 Codex Agent `/root/design`，target 为 `c7a92f31b`，基线 `346275498` 未变。
- review_mode 为 `delta`，mode_reason 为补充既有 setup 分步写入、IM 重发边界与两份 API delta，需求、主执行恢复和审查编组不变。
- started_at `2026-12-12T16:18:31+09:00`
- completed_at `2026-12-12T16:19:25+09:00`，duration `54s`

### Verdict

Issues Found，0 CRITICAL / 1 WARNING。

### 历史问题闭环

- R2-C1 accepted → closed（流程）。设计第 112 行增加按次验证、确认与取消，草稿保留在节点内存，确认前不写入。复核 `apps/node/src/model-setup.ts:377–395` 的探测与事务边界、`packages/product-contracts/src/node-rpc.ts:96–114` 的 setup 协议以及 Web 和 iOS 编辑入口，现有探测、版本校验与事务可复用。跨源不转发旧密钥，离开、改选、旧取消和例外未验证状态均已纳入设计与 M1。原条款适用范围见 R3-W1。
- R2-C2 accepted → closed。设计第 114 行保留原验证元数据和申请期限，重发不续期，丢票不得降级。与 `apps/im-server/src/control.ts:337–388,426–438` 的待确认记录及 `packages/personal-assistant/src/configuration.ts:37–63` 的节点收据分工一致。首次未达、过期重发与仅丢回执均有验收要求。

### Coverage 与证据

retained_from: Round 2。仅设计末节和 API 相关 delta 改变，原 CLI / DSH 隔离、Inbox 与健康、模型输入、用户入口及其他 M1 判断沿用。服务编辑仍沿用两端原控件，明确已验证自动衔接、例外须显式确认、授权后不可取消的分界，实施阶段按真实产品路径检查。无新增运行验证结论。

### Issues

#### R3-W1 API 风险保存与原有必须测试成功的条款冲突

`specs/gateway/agent-capabilities.md:3–9` 仅 ADDED。归并后 `docs/specs/gateway/agent-capabilities.md:565–588` 仍要求“候选连接实际测试成功后才替换原配置”，并把超时列入失败。用户确认风险后保存超时的地址，依新条款应当生效，依旧条款却会被判为回归。按通用 `docs/specs/CONTRIBUTING.md:135–137`，请以 MODIFIED 纳入同名完整 Requirement，限缩原先成功才替换的适用范围，保留校验、凭据、引用、版本、脱敏与取消等场景。核对 IM “页面完成模型连接”中验证失败与显式未验证保存的区别，避免声称通过。无须改变已定验证协议。

### Recommendations

无额外建议。

### Author Resolutions

- R3-W1 accepted。将 gateway/agent-capabilities 的模型服务修改及 im/agents-nodes 的页面完成模型连接按完整 Requirement 修改，保留原场景，补充同源限制和显式例外。

## Round 4

### Metadata

- reviewer 为独立 Codex Agent `/root/design`，target 为 `dace56baf`，基线 `346275498` 未变。
- review_mode 为 `closure`，mode_reason 为仅将已审的 API 例外同步至两项既有契约，未更改方案、范围或验收安排。
- started_at `2026-12-12T16:19:53+09:00`
- completed_at `2026-12-12T16:20:15+09:00`，duration `22s`

### Verdict

Approved

0 CRITICAL / 0 WARNING。

### Coverage 与证据

retained_from: Round 3。对照 `c7a92f31b..dace56baf` 及两份 current 的同名 Requirement，确认每个锚点唯一，逐项核对场景和例外边界。其余设计与既有问题关闭证据未变。

### 历史问题闭环

R3-W1 accepted → closed。单元 `specs/gateway/agent-capabilities.md` 已完整 MODIFIED “模型服务修改经验证后持久生效”，保留原 5 个场景并新增地址或密钥更新场景。两处保存条件均指向同一例外，只有真实验证超时或无法标准验证且显式确认风险时才能例外保存。明确失败、取消和过期均阻止写入，同源凭据边界、版本、引用与脱敏约束保留。`specs/im/agents-nodes.md` 完整 MODIFIED “页面完成模型连接”，保留原验证与失败恢复场景，明确风险保存不算验证成功，与设计第 112 行一致。Gate 2 仅确认设计可实施。

### Issues

无。

### Recommendations

无。

## Round 5

### Metadata

独立 design reviewer，delta 模式，仅审 298ebaee6..e36c5791f 用户看过实际交付后确认的 M2。2026-12-12T18:51:25+09:00 至 18:52:01+09:00，共 36 秒。

### Verdict

Approved

0 CRITICAL / 0 WARNING。

### Coverage 与证据

对比两张用户截图，I–J 与三份 IM 契约覆盖横幅、重型提示和双重保存提醒的修订。保留直接重试、权限隔离、中断防重复提示和核对最新设置后自主取舍草稿。实际画面与操作须重新验收。

## Round 6
独立 design 审查 6fd54084e，R6-W1 指出已有服务超时例外可跳过未测项。M3 及两个 delta 已限定编辑必须全过，复用范围限实际通过项。
### Verdict
Changes Requested

## Round 7
独立 design closure 复核 d79915ccb，R6-W1 已关闭。已有服务首错即停，仅新增服务允许风险保存且无成功凭据。
### Verdict
Approved

## Round 8
独立 design delta 复核 fd186cdbd，ChatGPT 登录与全局指令读取隔离，通过本机受限读取和真实最小回复验证设计可行。正式节点另验。
### Verdict
Approved
