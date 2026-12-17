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
