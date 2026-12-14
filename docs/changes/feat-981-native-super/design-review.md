# feat-981 Gate 2

## Round 1

- reviewer: Codex /root/design_review，独立审查
- target: 620d2f5fb..9dc89ca59
- review_mode: full
- mode_reason: 首轮，全量审查需求、设计、原型、delta 与 M1
- started_at: 2026-12-14T19:33:24+09:00
- completed_at: 2026-12-14T19:34:50+09:00
- duration: 86s

### Verdict

Issues Found — 2 CRITICAL / 1 WARNING

### Coverage 与证据

- 用户约束与默认值。spec 的固定配置、存量 Super、新建 Native、Global/PA、SingleThread 排除、空闲切换和 Q5 推荐方案均能追到 design 决策 1–4。product-contracts/src/configuration.ts:75–83 的缺省省略与 personal-assistant/src/configuration.ts:66 的重算可承载新旧指纹区分。保留独立策略轴可避免把跟随节点误当作 Native，无一次性部署动作。
- 前端体验设计。独立用 Chrome 渲染本版 prototype.html，1000×840 并排、320×840 纵排，选 Super → 圆形问号 → Esc 后后台设置仍可见。相同任务在主节点与 Worker 上的位置、虚线与按需文字足以分辨负责人。Web agent-detail-page.tsx:1253–1294、1842–1880 与 iOS AgentCreateView.swift:78/591、AgentConfigView.swift:203–204/755 均有独立校验和呈现路径，决策 2 需同时落实。共享桌面与原生 sheet 分开验证合理。本轮仅验证局部设计，现版整页风格与原生交互待 M1。
- Agent Context 设计。dsh-integration/src/capabilities.ts:166–181、child-role.ts:59–68 证明需同时改根工具禁用、子身份与恢复。沿用 Global Inbox 和授权，按根配置裁剪指引、目录、工具并轮转过期上下文，避免另造调度层。外部 CLI 仍缺可信边界，见 R1-C1。
- 旅程与交付。单 M1 串行整合，无并行文件冲突。审查安排包含真实模型请求与实际行动、设置到回复、拒绝恢复、Web 和 iOS 录屏及双项 must-match，受控协议证据只补失败分支。未做实现验收。旧策略失效后切 Native 仍可保存是检验 delta 的反例，见 R1-W1。

### Issues

**R1-C1 CRITICAL · design.md「模型上下文与权限」CLI 条目。** cli-runtime/src/runtime/cli-main-runtime.ts:1726–1779、1832–1841、1967 为主会话装配 MCP 并禁止原生子代理。mcp/host-gateway.ts:720–735 使用同一活动 turn 和工具列表授权，没有可信子调用身份。若原生子继承端点，在主 turn 内调用主专属工具，复用主人来源校验无法区分二者。设计要求检查继承，尚未决定不可区分时怎样保证隔离。请明确各驱动可信区分或隔离机制、无法隔离时的安全行为，并纳入同轮主允许而子拒绝的验证。确认的是方案缺口，尚未实证任一具体 CLI 越权。

**R1-C2 CRITICAL · design.md 决策 3–4 的持久化与恢复。** personal-assistant/src/configuration.ts:75–97 先 persist，再 apply，再记录 applied。apps/node/src/main.ts:320、637–660 重启从已落盘配置组装并重放 pending，1715–1778 现有路径先轮转再应用。若在 persist 后轮转前重启，previous 已是候选，仅比对当前架构可能跳过轮转并沿用旧指令。反向窗口也可能重复轮转。请确定重放识别切换和轮转完成的持久依据、恢复前暂停派送的边界，区分明确拒绝与结果未定，覆盖这两个中断点及合并改引擎。仅承诺操作号幂等无法说明跨存储如何兑现。

**R1-W1 WARNING · specs/im/agents-nodes.md 的 MODIFIED 与 Gateway delta。** current im/agents-nodes.md:1343–1362 的默认摘要、定制模型和失效修复三个 Scenario 没有保留，直接替换会丢掉 Super 约束。gateway/agent-capabilities.md:1494–1508 对全部 Global/PA 的策略校验和 gateway/global-agent.md:622–637 的原生子代理禁令也与 Native 冲突。请在对应 delta 明确限定适用模式并保留已有场景，确保失效策略可在 Native 保留、回 Super 再校验，外部 CLI 在 Super 继续禁止原生委派。

### 历史问题闭环与 Recommendations

首轮无历史问题，无额外建议。

### Author Resolutions

- R1-C2 accepted。核对 configuration.ts 持久顺序、main.ts 启动装配及 store.ts 的事务绑定，design「中断与拒绝的边界」补入持久旧绑定、派送暂停、重放与两处故障注入。落盘后未定沿用待确认语义。
- R1-W1 accepted。specs/im/agents-nodes.md、specs/gateway/agent-capabilities.md 与 global-agent.md 的 MODIFIED 保留原场景，把后台策略与原生子代理禁令限定在 Super。
- R1-C1 accepted。host-gateway 只能看到活动轮次，不能推断引擎内部调用者。用户明确选择根 Prompt 提醒，见 spec Q6、design 模型上下文及 global-agent delta。保留已有授权，不新增硬隔离承诺。
