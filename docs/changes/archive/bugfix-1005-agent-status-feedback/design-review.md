# bugfix-1005 设计审查

## Round 1

- reviewer target 为独立 reviewer `/root/design_gate`，基线 `e8c929fe7`，冻结版本 `50938868d`，Gate 2。
- review_mode 为 full。mode_reason 为初审，覆盖 incident、设计、两个 delta、M1 骨架及专项验证安排。
- started_at = 2026-12-17T20:35:29+09:00
- completed_at = 2026-12-17T20:37:08+09:00
- duration = 99s

### Verdict

Issues Found · 2 CRITICAL / 0 WARNING

### Coverage 与证据

- **#5**。从 `apps/im-server/src/server.ts:519` 注册点追到 `node-updates.ts:124-165,172-206`。现有门禁既用于拦截又决定提示，每轮准备、恢复都发布逐消息事件。`apps/node/src/update-worker.ts:473-491` 在未就绪时每秒重试，`chat-workspace-page.tsx:1618` 因事件刷新消息和话题，`message-status-meta.tsx:18-24` 直接呈现。由 IM 统一处理历史与事件投影，保留临时门禁和重放，能同时满足无闪烁、真实切换可见及恢复优先，无需新增客户端计时器。
- **#9**。`server.ts:526` 注册的 `control-routes.ts:199-210` 合并了多种不可用原因。`apps/node/src/main.ts:985-1004,1655-1669` 在重连和自动验证时丢失具体原因。`control.ts:282-290,421-438` 已允许 cli_runtime_unready，Web `agent-detail-page.tsx:1335-1343,1449-1456` 及原生 `RuntimeVerification.swift:52-65` 的映射未覆盖该拒绝。沿用现有错误码传输、仅对明确失败给指导并保留未知结果及草稿，职责合理。
- **#4**。`packages/personal-assistant/src/global-agent.ts:2266-2281` 先分类，`apps/im-server/src/gateway.ts:1112-1120,1155-1170,1213-1238` 优先采用节点分类，写入独立提示并协调原消息。共用 `packages/product-contracts/src/agent-health.ts:116-151` 能覆盖两处。按 incident 只回归失败后的等待收口，未把现场残留认定为已独立复现。既有 `inbox.ts:1109-1130` 用来源消息和类别说明对端失败并禁止循环重发，保留单向脱敏回流合适。另一条模型消费路径见 R1-C1。
- **契约与范围**。逐段比对 `docs/specs/im/gateway-relay.md:333,413` 及 `docs/specs/im/agents-nodes.md:1607`，三项 MODIFIED 均保留原场景，新增条件未覆盖普通离线、权限、重试或验证例外。即使改用不同的服务端状态投影或文案仍能满足场景，公开分类可由消费者观察。无需旧库迁移或 deployment-prompt。M1-feedback 骨架与单组安排一致，无并行冲突，范围需按 R1-C1 补齐。
- **前端与验收**。仅改变既有位置的反馈时机和原因，无新交互待对齐，跳过原型合理。Web 同场景录屏可判断频闪和改文案效果，桌面共享 Web，iOS 仅同步原因与解码时编译及回归测试相称。已选择前端体验、产品旅程和 Agent Context 专项。此轮只判断设计，未验证真实画面、运行结果或用户现场。验收路径缺口见 R1-C2。

### 历史问题闭环

初审，无历史问题。

### Issues

**R1-C1 · CRITICAL · PA 管理工具会返回现有指引未定义的故障类别**（design.md 第 18、45、59 行）

`apps/im-server/src/personal-agent-management.ts:379,408-416` 与 `personal-node-management.ts:25,33-41` 都从 AGENT_FAILURE_CATEGORIES 接受新值。主人询问运行状态时，工具会返回 `{"presence":"degraded","failure_category":"memory_exhausted"}`，而 `packages/dsh-integration/src/personal-security.ts:692` 仍枚举旧值。`packages/personal-assistant/src/builtin-skills.ts:19` 加载的 `assets/personal-skills/nano-agent-management/SKILL.md:29-35` 规定固定说法，`nano-node-management/SKILL.md:23` 同样缺少新值。依照当前计划，PA 无法按已发给模型的指引解释此故障，可能继续泛报异常。将这两处工具消费、说明与随包 Skill 同步纳入 M1，保留仅主人私域披露和离线省略原因的约束。安排代表性真实 PA 私聊查询，核对工具结果后的模型请求、实际回复及脱敏。

**R1-C2 · CRITICAL · 预设回执绕过了要修复的节点分类和拒绝路径**（design.md 第 39、53、59 行）

计划用合成节点注入内存错误和应用拒绝，另核对模型收到的消息。即使 `main.ts:1003,1667` 仍吞掉具体原因，或 Global 先发出 execution_failed 导致 IM 不再采用自己的分类，这些页面和模型观察仍可能通过。补充可复跑的隔离栈入口、启动与健康检查、身份与版本定位、清理方式。从 Web 经真实 IM 和受审 Node 触发代表性的设置失败及 Global 处理失败，可在上游制造确定错误。核对回执、页面即时及刷新后结果、底部等待清除与草稿，另从实际对话核验受影响模型输入及后续行动。仍可用协议注入覆盖未改动的更新器阶段和难构造的分支。无需生产注入或安装包演练。

### Recommendations

无其他建议。

### Author Resolutions

- R1-C1 accepted。两个管理入口都从共享常量派生可用原因，已在契约增量、M1、Runbook 补齐 PA 描述与随包指引、真实私聊及模型消费证据。
- R1-C2 accepted。Runbook 区分协议场景与真实 Node 栈，加入受控上游故障、Web 设置、回执与历史、草稿及资源回收。

## Round 2

- reviewer target 为独立 reviewer `/root/design_gate`，Gate 2，受审版本 `125402e78`。
- review_mode 为 delta。mode_reason 为 M1 补入 PA 工具说明、随包 Skill 以及隔离验收路径，变动限于既有分类的消费与验证，未改变用户目标、共享接口、阶段拆分或依赖。
- started_at = 2026-12-17T20:37:54+09:00
- completed_at = 2026-12-17T20:38:17+09:00
- duration = 23s

### Verdict

Approved · 0 CRITICAL / 0 WARNING

### Coverage 与证据

retained_from: Round 1。核对 `50938868d..125402e78` 只改动设计文档与审查记录。沿用上轮对 incident、两个 MODIFIED 文件的原场景、更新提示及重放、失败分类与设置边界、五端选择、原型和录屏的检查。单一 M1 新增的文案仍由现有工具描述和随包 Skill 承担，不新增跨包调用、授权或迁移。复核结果限于设计，实施审查仍需亲读原始请求和真实客户端证据。

### 历史问题闭环

- **R1-C1 · closed**。Author Resolution 已采纳。复核 `personal-agent-management.ts:379,416` 与 `personal-node-management.ts:25,41` 均按共享枚举输出。design.md 第 45、62 行覆盖工具描述和两个管理 Skill 的同步，保留主人私聊授权、离线省略故障以及不主动巡检。第 55 行要求真实 PA 查询后核对模型请求及答复，可判别是否正确解释内存不足和避免泄露。
- **R1-C2 · closed**。Author Resolution 已采纳。design.md 第 53–56 行区分协议注入与必验的 Web → IM → 受审 Node。故障由模型上游触发，实际回执、等待收口、即时与刷新后结果可交叉核实。设置路径补入真实失败及配置、草稿检查，确定性测试补足自动验证和回收分支。对照 `scripts/e2e-up.sh:124-126,191,233-234`、`docs/development/worktree-runtime.md:71-86` 和 `scripts/e2e-down.sh:9`，版本、独立目录、账号、节点在线、现场留存和清理均有可执行入口。

### Issues 与 Recommendations

无。

## Round 3

- reviewer target 为独立 reviewer `/root/design_gate`，Gate 2。受审版本 `d2d0ed3b9`，目标 `origin/develop@9ec08526f`，共同祖先 `dc7ae86d2`。
- review_mode 为 full。mode_reason 为 12 月 18 日用户纠正 #4，需求从新增故障类别变为查看本次处理错误原文，涉及终态回执、管理权限、重试和两端操作。旧版验收不能证明新目标。
- started_at = 2026-12-18T01:24:48+09:00
- completed_at = 2026-12-18T01:26:25+09:00
- duration = 97s

### Verdict

Issues Found · 0 CRITICAL / 1 WARNING

### Coverage 与证据

- **目标与现状**。以 incident 末节为准，明确移除 memory_exhausted、对应建议及 PA 指引，保留既有管理权限。核对 `packages/personal-assistant/src/global-agent.ts:2265-2288`，健康与回执目前共用 classified.detail。`packages/product-contracts/src/agent-health.ts:85-106` 替换部分文本、合并空白并截到 240 字符。即使前端把隐藏入口移出菜单，也无法取回已丢失的原文。以本次终态或最后尝试为准、没有正文时用实际错误码、没有具体原因时明确说明，符合用户纠正；不承诺补回历史。
- **职责与传输**。节点仍由 Global 处理已读和未读唤醒，`inbox.ts:551-563,667-680` 能保存分开的失败元数据，`im-chat-frames.ts:64-73` 已支持回执字段。IM `gateway.ts:1044-1074,1112-1170` 首次、重试两处均需解除对消息详情的摘要处理，健康记录仍可使用 `agent-health.ts:100` 的摘要。复用原系统提示、按同一次重试原地收敛，可防止其他成功请求覆盖本次原因。无需另建错误存储、历史迁移或新权限。
- **权限与上下文**。核实历史 `message-records.ts:224-228,291-296`、实时推送和断线重放 `gateway.ts:418-442,520` 都可复用 `agent-health.ts:165-203` 的人类与协作投影。公共 relay.delivery_receipt 在 `gateway.ts:1106,1233,1247` 直接传入节点负载，设计要求只发布刷新字段，避免把原文混入共享事件。协作回流 `messaging.ts:1150`、PA 观察 `personal-agent.ts:239,449-451` 保留分类，模型无权读取本次原文。设计安排真实 PA 查询后的请求检查，适用前端、产品旅程及 Agent Context 能力均已选择。
- **#5、#9**。复核 `update-worker.ts:473-491` 和 `node-updates.ts:21-26,167-188,206-210`，临时投递门禁与可见等待分开，仍保留重放及恢复优先。重连和应用拒绝沿用 `control-routes.ts:201-210`、`control.ts:282-290`、`apps/node/src/main.ts:985-1004,1669-1674` 的确定错误码。#4 的错误原文只属于入站处理失败，未改变 #9 设置拒绝、结果未知和草稿约束。
- **契约和 M1**。逐段比对目标版本对应标题，五份 delta 中六条 MODIFIED 均可定位且保留既有场景。Web、iOS 的直接查看与复制是用户可观察动作，保留了不同展示实现的余地。目标分支新增的进行中等待信息没有改写本次终态场景。M1 单组跨包范围可行。Web 桌面与窄屏的前后对照及真实 Node + 受控上游能覆盖正文、刷新和重试。入口、主次、换行、关闭路径均已定义，不需另制原型。原生专项证据安排见下。此轮未执行产品验收。

### 历史问题闭环

- R1-C1 · closed。原 Author Resolution 已于 Round 2 核实。新目标取消该分类，design.md 第 47、57 行改为撤回工具与随包指引增量、核对真实 PA 输入，不再沿用旧分类的通过结论。
- R1-C2 · closed。原 Author Resolution 的真实节点验收仍适用，第 55–58 行将受控故障置于上游，对照真实终态、IM 与页面，保留 #9 的真实节点设置路径。

### Issues

**R3-W1 · WARNING · 原生详情与复制交互缺少对应的验收步骤**（design.md 第 25、34、43、58、64 行）

`src/IM/ios/NanoIM/Features/Chat/ChatMessageView.swift:62-103` 当前把详情入口放在更多菜单内，使用 alert。新设计移至失败行并改为可滚动、可选取的 sheet。矩阵与录屏计划仍只列原生展示模型、编译和测试，无法判断长错误是否可选取、复制是否保留完整换行、入口是否挤掉重试。请在原生矩阵和 Runbook 明确一次隔离模拟器操作，从真实失败行打开、滚动和复制多行长文，核对复制结果并关闭返回，确认重试仍可操作。保留可复查的原生画面与操作证据即可，无需重复整套 Web 用例。

### Recommendations

无其他建议。

### Author Resolutions

- R3-W1 · accepted。矩阵、证据计划与 Runbook 第 4 步补充独立模拟器操作，核对长文滚动、原样复制、关闭与重试，保存原生画面。

## Round 4

- reviewer target 为独立 reviewer `/root/design_gate`，Gate 2，受审版本 `8f9066e52`。
- review_mode 为 closure。mode_reason 为 `d2d0ed3b9..8f9066e52` 仅补充原生验收安排及审查记录，未改变设计决定、契约、接口或 M1 范围。
- started_at = 2026-12-18T01:28:20+09:00
- completed_at = 2026-12-18T01:28:33+09:00
- duration = 13s

### Verdict

Approved · 0 CRITICAL / 0 WARNING

### Coverage 与历史问题闭环

- **R3-W1 · closed**。Author Resolution 已采纳。核对 design.md 第 34、43、59 行，矩阵指定隔离 iOS 模拟器，Runbook 第 4 步从实际聊天失败行打开详情，滚动长文至末尾，逐字比对剪贴板和含换行的输入，关闭后返回原聊天，并在前后检查重试可用。原生失败行、展开及滚动后画面和操作记录纳入交接，足以支持 M1 第 65 行的原生交互验收。此轮确认验证方案，实际操作结果由实施审查核实。

### Issues 与 Recommendations

无。

版本定位补充：推送前仅节选 incident.md 中与需求有关的用户原话。Round 3 与 4 的对应提交分别为 e8571b749、52ed90bc6，受审 design.md 及五份规格内容不变。

## Round 5

- reviewer target 为独立 reviewer `/root/design_gate`，Gate 2，比较 `28b1b56d1..ecc896f1b`。
- review_mode 为 full。mode_reason 为用户在同一 PR 追加独立测试与重启续做，变更人类设置接口、宿主中断与模型输入、双端操作和 M1 退出标准。
- started_at = 2026-12-18T11:28:11+09:00
- completed_at = 2026-12-18T11:31:27+09:00
- duration = 196s

### Verdict

Issues Found · 2 CRITICAL / 1 WARNING

### Coverage 与证据

- **用户目标与实际入口**。incident 末节取代人类设置的验通重连。现行 Web `agent-detail-page.tsx:1694-1705,1923-1932` 与 iOS `AgentConfigView.swift:665-700` 都把验证接到重置。保存配置单独试答、通过后丢弃票据，管理菜单中确认重启，保留停用确认与停用后的启用入口，可分别回答“模型能否回复”和“是否重启、是否已发起续做”。取消、不保存草稿、不承诺恢复健康、保留单线程边界清楚。用户已选定入口和层级，无需另作原型。Web 桌面和窄屏、共享桌面内容与原生模拟器覆盖相称。
- **权限与契约**。对照 `docs/specs/im/agents-nodes.md:1601-1624` 和 `docs/specs/gateway/global-agent.md:682-695`，MODIFIED 保留验证取消、异常、API 草稿、CLI 断开、隔离交接等既有场景。即使换用其他主轮恢复技术，只要原任务接续且不增加授权，仍能满足新增场景。人类接口取代 `control-routes.ts:199-211` 的重连，PA 工具沿用 `personal-agent-management.ts:981-1116` 的两次授权核验及验证票据，边界可行。无旧版迁移。
- **宿主与 DSH**。`configuration.ts`（personal-assistant）第 46–53 行可排斥同 Agent 的未完成写操作。`apps/node/src/main.ts:1634-1661` 配合 `global-agent.ts:218-240` 能暂停新唤醒、对账及恢复队列。`dsh-integration/src/index.ts:1172-1220,2093-2166` 已检查工作流、子执行、非聊天输入及 Work stop，并能接受系统 followup。以本次真实中断为准、按原会话和轮次去重、保留 `interrupted-work.ts:99-104` 的原授权和核实副作用提示，符合只续做未完成任务的约束。CLI 的准入与重建缺口见下。
- **范围与保留项**。`git diff --find-renames` 确认从归档区重开同一 unit。#4 详情、#5 等待、#9 保存失败未被这次追加替换，原三份聊天相关 delta 与上轮相同。仅一个 M1，无并行冲突。Gate 4 已列产品旅程、前端体验和 Agent Context，需补齐新增路径的证据方法。此轮未执行产品验收。

### 历史问题闭环

R1-C1、R1-C2、R3-W1 保持 closed。Round 3 已核实撤回独立内存分类和真实节点要求，Round 4 核实的 iOS 原文复制验收仍在 Runbook 第 4 步。旧版 PA 查询及详情复制证据不覆盖新续做需求。

### Issues

**R5-C1 · CRITICAL · 续做通知缺真实模型端到端验证**（design.md 第 35–36、52–54、68–69、76 行）

新增系统输入直接引导模型继续工作、检查既有结果和避免重复执行。现有补充仅安排可控上游和 CLI 驱动，原真实 PA 查询只验证健康状态。即使模型误认新指令、未完成原任务，或再次执行已经完成的操作，这些记录也无法证明用户目标成立。补一条隔离真实模型旅程，实际聊天下达任务，进行中由管理菜单重启，核对中断前的任务和已完成步骤、恢复后的原始输入、实际动作及回复，确认无须重发、没有重复副作用。保留可控分支测试，把新增操作纳入录屏，替换 Runbook 中已取消的验证后重连例子。

**R5-C2 · CRITICAL · CLI 重建时现有摘要可能完全没有待续任务**（design.md 第 35–36 行）

`packages/cli-runtime/src/runtime/cli-main-runtime.ts:1433-1449,1950-1965` 会在丢失会话时注入近期摘要。但 `ledger/event-ledger.ts:577-605` 跳过 inbox 输入、不选 tool/result，工具调用只留名称。若刚读完原消息尚未输出就被打断，重建后的模型可能只看到工具名和通用“继续”提示，无法判断应继续哪条请求。请明确在原权限内提供本次任务的可回查定位或等效依据，保留真实来源，信息不足时不得猜测。补对应已读、无输出、无法 resume 的重建场景，核对实际输入能找到原任务。无需扩大读取权限或复制全部历史。

**R5-W1 · WARNING · CLI 续做提交时序与来源需要明确**（design.md 第 34–35、76 行）

`cli-main-runtime.ts:403-430,1165` 在 recovering 期间拒绝 session.submit，解除时立即启动既有队列。若照现有释放前顺序直接提交，续做被拒；直接释放全部约束又可能让原队列先启动。第 152–187 行还会将未识别的系统渠道归为 schedule，并在第 1453–1472 行传给模型。请说明能在受保护交接期间接纳本次续做的顺序、保留其他队列及系统来源的方式，按持久受理结果报告 resumed。把需要改动的 cli-runtime、dsh-integration 补入 M1 范围。

### Recommendations

无其他建议。

### Author Resolutions

- R5-C1 · accepted。追加真实 Global 任务、模型消费和回复次数核验，录屏及 M1 范围已更新。
- R5-C2 · accepted。已读交办以当前轮次及短引用定位，丢失原会话时可按现有权限回查，未读与失权分别处理。
- R5-W1 · accepted。补充锁内系统输入与非交互来源、队列顺序、持久准入和失败反馈。

## Round 6

- reviewer target 为独立 reviewer `/root/design_gate`，Gate 2，受审版本 `c0bd1f793`。
- review_mode 为 delta。mode_reason 为补齐 CLI 续做来源、恢复期间的受理顺序与真实模型验收。对比 `ecc896f1b..c0bd1f793`，改动限于设计及审查记录，M1 范围显式纳入两个既有实现包，未改变对外契约和单组安排。
- started_at = 2026-12-18T11:32:35+09:00
- completed_at = 2026-12-18T11:33:11+09:00
- duration = 36s

### Verdict

Approved · 0 CRITICAL / 0 WARNING

### Coverage 与历史问题闭环

retained_from: Round 5。用户目标、双端设置入口、管理权限、验证与重启分离、DSH 中断判断和 delta 未变，沿用前轮证据。以下结论限于设计可行性，真实模型及客户端结果仍需 Gate 4 核验。

- **R5-C1 · closed**。Author Resolution 已采纳。design.md 第 42、60、75 行要求在隔离 Global 读到任务后暂挂一次请求，实际操作独立测试和确认重启，续做交给真实模型，对照中断前后请求、工具结果、实际回复内容及次数。补入测试、重启、续做与移动菜单录屏，移除了验证后重连的旧例子。受控驱动继续覆盖 CLI 重建等分支。
- **R5-C2 · closed**。Author Resolution 已采纳。第 41 行补入被中断轮次的会话与消息短引用。复核 `packages/personal-assistant/src/global-agent.ts:2346-2368` 与 `inbox.ts:1430-1449`，完整消费后有会话、轮次及消息序号可定位。关联仍存在的 Inbox 记录并排除撤销来源，可用 `tool-references.ts:103-111,300` 的短引用回查。已读尚未回答时即使 CLI 摘要缺少正文，仍有具体任务依据；未读查 Inbox，失权不猜测。重建摘要保留系统来源。
- **R5-W1 · closed**。Author Resolution 已采纳。第 40、82 行明确宿主锁内仅为本次系统续做开放准入，普通输入仍被阻挡，确认 accepted 且 durable 后才报告续做，最终释放队列。该顺序针对 `cli-main-runtime.ts:403-430,1165` 的忙碌拒绝与释放时启动队列行为。第 152–187 行的来源映射需按设计将续做识别为非交互系统输入，无新增授权。M1 已列入 cli-runtime 与 dsh-integration。

### Issues 与 Recommendations

无。

## Round 7

- reviewer target 为独立 reviewer `/root/design_gate`，Gate 2，比较 `5e97f43b7..bbe7e14bd`。
- review_mode 为 delta。mode_reason 为用户澄清主动工作没有必需的原消息，定向复核 incident 末节、design 的主轮识别与模型输入、gateway/global-agent 的重启场景。仅依冻结提交核实产品入口，未审查工作区中的实施修改。
- started_at = 2026-12-18T11:43:41+09:00
- completed_at = 2026-12-18T11:45:18+09:00
- duration = 97s

### Verdict

Approved · 0 CRITICAL / 0 WARNING

### Coverage 与证据

retained_from: Round 6。三份文件以外无提交变更，沿用已核实的设置入口、人类与 PA 工具授权分离、双端旅程、单组 M1、持久受理及真实模型验收。以下覆盖主动工作的增量。

- **任务来源**。冻结版 `apps/node/src/main.ts:389-408`、`packages/personal-assistant/src/heartbeat.ts:101-138`、`proactive-coordinator.ts:294-320` 均能在根会话提交带独立来源的系统输入，触发水位由原有机制维护。design.md 第 40–42 行明确本次被中断的主轮、上下文、计划与结果优先。已读短引用只有辅助作用，无聊天记录也可接续，缺乏依据则不推断。另发一次非交互恢复通知，无需重新触发定时器或修改水位。
- **可行性与隔离**。`packages/dsh-integration/src/index.ts:1172-1207` 能分别判断独立工作流、子执行和主轮输入。`packages/cli-runtime/src/runtime/cli-main-runtime.ts:405-420,1344-1382,1640-1660` 有主轮编号、输入来源与批次记录。主动根工作不能沿用“所有非真人输入都忙”的旧判断，混入外部事件和无法隔离时仍拒绝。CLI 重建可从本轮事件取工作来源与工具活动，不依赖最近一次已读。`apps/node/src/runtime-partitions.ts:401` 也有恢复期间的提交门禁，锁内受理需落实到该入口，普通并发输入仍受限。
- **契约与验证**。`specs/gateway/global-agent.md:40-44` 保留原有空闲、停止、失败、完成、独立后台保护和仅一次续做约束，新增无新消息也可继续及禁止把已读当授权。用不同方式恢复原生上下文均可满足。设计要求覆盖无聊天输入、无关消息、会话丢失及后台保护，保留真实模型对照与原始请求交接，未新增 UI 决策或部署迁移。本轮判断设计，尚未验证运行结果。

### 历史问题闭环

R5-C2 保持 closed。此前 Author Resolution 的短引用可回查能力仍适用，本轮明确其不能替代任务本身。R5-C1、R5-W1 沿用 Round 6 已核实的解决方案。

### Issues

无。

### Recommendations

R7-R1 建议在既定真实模型旅程中加入一条与当前计划无关的已读消息，核对恢复后模型实际执行的目标与授权来源。

## Round 8

- reviewer target 为独立 reviewer `/root/design_gate`，Gate 2，冻结 `fe6bdd13d`。核对上次交付 `86ba477ca`、与 `a4f71dd23` 合并后的 `c43042bb7` 及本轮增量。
- review_mode 为 delta。mode_reason 为同一手动重启入口补充模型可见来源和空闲通知，沿用原有恢复、权限与交互边界，定向复核两种引擎的首轮消费、无绑定、重建和验证安排。
- started_at = 2026-12-18T15:32:25+09:00
- completed_at = 2026-12-18T15:33:33+09:00
- duration = 68s

### Verdict

Approved · 0 CRITICAL / 0 WARNING

### Coverage 与证据

retained_from: Round 7。对比上次交付及合并提交，表情和贴纸改变部分聊天内容投影，未替换恢复入口。重开的 unit 仅在 incident、design 和 gateway/global-agent 增补来源要求。沿用已有用户操作、前台和主动主轮区分、停止优先与双端界面判断。交集回归列入 M1，未增加数据迁移。

- **工作中**。核对 `apps/node/src/main.ts:990,1601-1621,1639-1675`，人类重启和 PA 工具重连在节点可区分，当前仅确认中断后才提交续做。`packages/personal-assistant/src/global-agent.ts:238-266` 原文告知发生重启，未明确操作者。design.md 第 87–88 行将用户主动重启写入本次系统输入，首轮直接可读，无需从历史推断，保留原触发约束与核实外部结果的必要提醒。自动恢复继续走 `dsh-integration/src/interrupted-work.ts`，不引入人为来源。
- **空闲与首次使用**。当前无绑定及未中断时提前返回，新增分支可复用 `global-agent.ts:318-342,379` 建立原有根绑定。第 89 行明确仅在手动恢复确认后留下事实，拒绝、测试或切换不触发。DSH 的 `index.ts:2160-2190` 支持被动注入及持久确认。事实应与当前轮续做区分，避免 `input-source.ts:26-28`、`policy/approval.ts:91,191` 和 `task-execution.ts:13-15` 将正常唤醒误判为无人值守或新任务。第 89–90 行已把来源、权限、忙碌判定和零额外工作列为约束。
- **CLI 重建**。`cli-runtime/src/ledger/event-ledger.ts:514-547` 按本地会话保存待投递项，`runtime/cli-main-runtime.ts:1448-1493,1967-1984` 在建立或重建驱动前读取，和历史摘要分开组装，发送后移除。工作中由当轮输入传递，空闲由 pending_context 传递，两者均不依赖远端保留旧会话。当前 CLI 普通提交会启动执行，沿用独立被动队列的职责划分合理。
- **契约与证据**。对照 `a4f71dd23:docs/specs/gateway/global-agent.md:682-695`，delta 保留实际验证、外部失联和隔离恢复场景，只补充助手可见事实及时机，未锁定英文模板或指定存储结构。M1 第 90 行结合既有隔离真实模型旅程，要求对照工作中与下次唤醒的实际输入、来源、动作和负例，CLI 补充 resume 与丢失会话后的协议记录。沿用产品旅程与 Agent Context 专项。本轮未验证实施结果。

### 历史问题闭环

R5-C2 保持 closed。此前 Author Resolution 的丢失会话后回查能力与 Round 7 的已读线索限制均保留。人工重启事实独立交付，不以消息引用充当任务或授权。

### Issues 与 Recommendations

无。
