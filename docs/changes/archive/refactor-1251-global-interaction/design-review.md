# refactor-1251 设计审查

## Round 1

- reviewer 为 Codex 独立审查者 /root/design_review，target 为 develop 836af58ce 上的 motivation.md、工作区 design.md 初稿及 M1-interaction/。与 fe55f589a 相比只新增 motivation，产品代码相同。
- review_mode 为 full，mode_reason 为首次 Gate 2，合并 agent-context-review 设计模式。
- started_at 2026-12-29T23:02:00+08:00，completed_at 2026-12-29T23:03:41+08:00，duration 101s。
- Verdict **Issues Found**，1 CRITICAL / 2 WARNING。没有历史问题。

### Coverage 与证据

- 现状与架构。agent-config.ts:371–385 区分根、子会话及委派能力。global-mode.ts:164–217 同时要求长任务事前告知又允许话题跳过。cli-main-runtime.ts:2632 使用 prompt-builder.ts，后者只写了私有文本、委派和重绑等部分指导。按 SPEC.md:44–45、65–67 复用 cli-runtime 的纯 TS 导出可避免维护两套交互政策。身份、权限、动态工具与回执应继续归宿主，工作组织依模式取舍。
- 约束与 delta。gateway/global-agent.md:262–291、438–470 与 personal-agent.md:44–66 已约束长任务、过程、直交与 PA 非主人边界。按角色或分片组合都能遵守现有约定，no spec delta 合理。无数据迁移、新界面或原型决策。
- Context 设计。Global 长任务先用 send_message 告知，再派发。执行者通过 thread_read 核对已有确认，只在持有期间用 thread_reply 直接交付。global-mode.ts:447、local-workers/manager.ts:213、1569 与 cli-workers.ts:363、581 支持按角色组装和恢复。重绑、撤权、原话更正及发送复核须按当轮真实输入处理，私有收尾与内部报告不算交付。PA 非主人独立任务先适用身份边界。下列问题影响覆盖完整性。
- 验收。M1 单组无并行冲突，实际装配矩阵、真实模型交互与 product-journey-review 可共享现场。实施需亲读实际请求、后续工具回执和话题交接输入，对照用户看到的顺序。本轮仅审设计，未做运行验收。

### Issues

- **R1-C1 · CRITICAL · CONFIRMED**　设计「接口与数据流」仅要求核对随包技能，M1 限定两个运行时包。personal-assistant/src/builtin-skills.ts:30 注册的 nano-ongoing-work 在 assets/skills/nano-ongoing-work/SKILL.md:18 写明 “or let the worker post the first reply directly”，且第 14、17 行硬编码 DSH 的 message 参数。personal-agent-defaults.ts:8 明确引导加载。即使两端首轮规则已统一，模型加载后仍可能先移交写锁或误用 CLI 参数。将该技能纳入 M1，同步长任务告知与静默、已确认例外，参数以实际工具定义为准。验证加载后下一请求与真实动作顺序。
- **R1-W1 · WARNING · CONFIRMED**　「架构总览」限定公共规则只处理面向本人的请求。global-agent.md:272–275 另有职责内主动开展较大事项的事前告知，global-mode.ts:215 也覆盖这一情况。拆出通用规则后可能漏掉无新请求的工作。明确其归属及相关会话、既有静默指引优先级，增加主动工作及静默负例。
- **R1-W2 · WARNING · CONFIRMED**　审查安排与 Runbook 未说明关键旅程录屏。此次改变真人可见的先告知、后接续顺序，属 docs/development/journey-recording.md 所列聊天行为。明确同一隔离现场的代表性 Web IM 录制与回收顺序，工具时序仍须用真实轨迹核对。

### Recommendations

无其他建议。

### Author Resolutions

- R1-C1 accepted。核对技能第 14、17、18 行及 CLI host-gateway 的 prompt 参数，已在接口、M1 和 Runbook 增加随包正文同步及加载后验证。
- R1-W1 accepted。按 global-agent.md 主动事项条款补全架构总览与主动、静默用例。
- R1-W2 accepted。按旅程录屏规范补全 Web IM 现场、回放与清理顺序。

## Round 2

- reviewer 为 Codex 独立审查者 /root/design_review，target 为 develop 836af58ce 工作区 design.md 修订稿和 Round 1 Author Resolutions。
- review_mode 为 delta，mode_reason 为 M1 补入随包技能并调整主动事项和取证范围，单一里程碑、核心接口和依赖方向不变。
- started_at 2026-12-29T23:04:17+08:00，completed_at 2026-12-29T23:04:40+08:00，duration 23s。
- Verdict **Approved**，0 CRITICAL / 0 WARNING。

### Coverage 与历史问题闭环

- retained_from: Round 1。基线、需求、当前契约、架构边界、主会话和话题生产入口均未变。复核新增的技能消费面、主动事项与旅程安排。agent-context-review 仅作设计判断，实际加载、模型行动及消息送达待 M1 取证。
- R1-C1 · accepted → closed。design.md 第 25、55、61 行明确随包 nano-ongoing-work 进入 M1，取消可选长任务告知，保留静默和去重，并按实际工具定义传参。核对 global-mode.ts:39 使用 message，CLI mcp/host-gateway.ts:415–429 使用 prompt，runtime/cli-workers.ts:428 启动时读取 prompt。验证含技能加载后的下一次实际请求、工具顺序及会话消息，能检查两层提示是否一致。
- R1-W1 · accepted → closed。第 12、55 行将职责内主动较大事项纳入相关会话的事前告知，限定受众、静默和 PA 授权，加入正反场景，与 global-agent.md:272–275 一致。
- R1-W2 · accepted → closed。第 55 行要求同一隔离 Web IM 现场录制从发出长任务、接单、话题接续到交付，回看后回收。工具先后及回执继续核对真实轨迹。证据缺失时保持 active。

### Issues / Recommendations

无遗留问题，无新增建议。
