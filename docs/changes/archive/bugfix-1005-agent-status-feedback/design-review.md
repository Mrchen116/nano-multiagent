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
