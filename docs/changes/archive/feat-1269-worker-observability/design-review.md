# feat-1269 设计审查

## Round 1

### Metadata

- reviewer: Codex /root/obs_design（独立审查）
- target: develop 79e33b074，产品基线 35a9341d4，工作区 design.md blob 5f73ede87 与 M1-inspection/.gitkeep
- review_mode: full
- mode_reason: Gate 2 首审，覆盖 S1–S5、三路生产接线、契约及实施安排。
- started_at: 2026-12-31T10:33:45+08:00
- completed_at: 2026-12-31T10:35:42+08:00
- duration: 117s

### Verdict

Issues Found — 1 CRITICAL / 3 WARNING

### Coverage 与证据

- 现状及架构。CLI 根从 cli-main-runtime.ts:2537,2646 经 host-gateway.ts:1023 和 cli-workers.ts:93,677 进入 CliWorkerInspection。DSH 从 index.ts:278、global-mode.ts:310 进入 local-workers/manager.ts:353，WorkerInspector 按 runtime 选择原生快照、冷会话观察或外部历史。共用 @nano/cli-runtime 的鉴权、预算、投影与参数契约合理，来源归属由宿主提供。无需第二套工具、私有 DSH 依赖或一次性迁移。
- S1、S2、S4。worker-inspection.ts 当前跨历史优先查找显式汇报。最近交办、执行轮次分开可阻止旧结论冒充新版。模型看到已结束的一轮和仍待父级答复时，应说明等待并依据现有流程介入。现有 manager.ts:734 只专门保留 progress，实施需从实际报告成功与答复、撤销事件验证等待解除。worker-history.ts 的工具结算保留原 seq，独立变化位置与缺口恢复适合新增和原位更新并存，DSH 结算也应使用结果事件位置。T3 借鉴范围符合直属与无副作用约束，未独立复核外部版本。
- S3、S5。由摘要定位单条、独立增量游标、先验权及不自动轮询均符合需求。现有输入在来源区分和二级子代理信息过滤上有缺口，见下文。契约允许使用不同持久化或事件归并方式，只需保留消费者可观察的变化、稳定定位及缺口信号。
- 实施与专项。M1 骨架及串行分阶段安排可行，无并行写冲突。agent-context-review 与 product-journey-review 的设计审查确认真实 IM、代表性 Codex 模型、工具参数、回传及最终回答具备观察路径。实施审查需亲读首次请求及工具回传后的输入，检查改口、核实、恢复及不重复执行，受控 DSH 证据只覆盖其实际接线。无新界面决策，无需原型或界面录屏。此轮未验收实现。

### 历史问题闭环

首审，无历史问题。

### Issues

- **R1-C1**　design.md:16–17,21–23，S5。聚合内部依赖与保留原 text 的交界未定义。local-workers/inspector.ts 的 projectDshSession 会把非根 agent-message 正文投为 system，还会把工具结果文本放回原项。直属 Worker 收到其子代理的内部消息，或调用 list_agents、wait_agent 时，根可经普通历史、单条或增量读回孙级信息。只在 work_state 隐去身份或禁止打开孙会话无法覆盖该路径。请明确按来源过滤内部通信、子代理管理工具及结果，覆盖新旧历史与所有读面，来源无法安全区分时只保留有界状态。用含唯一孙级标记的嵌套执行核对三路投影，保留直属 Worker 自己向父级交付的业务结论。
- **R1-W1**　design.md:11,15–17，S1–S3。cli-runtime/src/drivers/work-details.ts:203–208 在归一化时把 Codex plan 与 agentMessage 合成同一助手文本。cli-worker-inspection.ts 的 detail/finish 还会将其计为已有回复。只在读取时补字段无法识别已有来源的计划，终态加文本也可能把仅存计划或进度当作可读结果。请明确在来源消失前保留类型、区分进度和终局输出、无法定位时降级的规则，并覆盖只有计划或进度就结束的一轮。
- **R1-W2**　design.md:31–33。目标 gateway/global-agent.md 正确，但缺少 docs/specs/CONTRIBUTING.md 要求的单元内 specs/gateway/global-agent.md 增量。既有「按需深读」约定页内按时间正序，原位更新的变化顺序可与原时间相反。须明确两种分页各自适用范围，并保留该 Requirement 仍有效的五个 Scenario，尤其旧历史回读、通知及免授权边界。否则归并后同一次增量读取可能同时被判为合规和回归。
- **R1-W3**　design.md 缺少五端对齐矩阵。直接调用 scripts.docs_check.check_platform_parity_matrices 校验受审文档返回 PLATFORM_MATRIX_MISSING。按 docs/development/change-workflow.md 列出各端处置和验证投影，包括复用 IM 消息的范围和三系统 Node 的验证边界。

### Recommendations

- **R1-R1**　将 nano-ongoing-work/SKILL.md:20、nanoassistant-docs/references/skills-tools-memory.md:39 与两宿主工具说明一起核对。前者已有按需查看与禁止轮询原则，后者仅列工具可见性。若沿用原文，在 M1 记录为何已覆盖及用户明确追问依据时的实际调用。

### Author Resolutions

- R1-C1 accepted。来源隔离与结果判定明确全读面排除内部通信，并增加唯一标记用例。
- R1-W1 accepted。来源隔离与结果判定要求在驱动保留计划身份，计划和进度不能作为终局。
- R1-W2 accepted。补 specs/gateway/global-agent.md 全条款，区分历史和增量顺序。
- R1-W3 accepted。补五端对齐矩阵，注明平台验证边界。
- R1-R1 accepted。M1 核对随包技能与工具实际输入。

## Round 2

### Metadata

- reviewer: Codex /root/obs_design（同一独立审查者）
- target: develop 79e33b074，设计 blob 098e250df，单元内 gateway/global-agent.md 增量 blob a1210ecbc
- review_mode: delta
- mode_reason: 新增完整 MODIFIED 条款和有限来源判定规则，复核受影响的读取路径、模型输入及验收安排。需求、共享工具入口及 M1 范围不变。
- retained_from: Round 1
- started_at: 2026-12-31T10:36:55+08:00
- completed_at: 2026-12-31T10:37:24+08:00
- duration: 29s

### Verdict

Approved — 0 CRITICAL / 0 WARNING

### Coverage 与证据

复用上一轮核对的生产接线、架构及真实 IM 旅程计划。新增规则位于各宿主仍能判断来源的阶段和共享读取投影，保持直接归属、旧历史兼容、无唤醒。复核模型在仅有计划、存在未结依赖、单条深读和增量恢复时可获得的依据。实际模型输入和最终回答仍由 M1 独立验收。

### 历史问题闭环

| ID | Author Resolution | 本轮核查 | 状态 |
|---|---|---|---|
| R1-C1 | accepted，双层过滤与三路标记测试 | 「来源隔离与结果判定」覆盖非直属消息、管理工具和结果、原有行级回填及旧历史，各读取方式仅可给内部依赖状态。契约最后一条区分直属业务结论与内部通信。 | closed |
| R1-W1 | accepted，保留计划身份 | 驱动在 plan 与 agentMessage 合流前区分来源，计划仅入活动。只有计划或中途汇报即使已结束一轮也不满足终局输出条件，摘要条款约束不可靠归属。 | closed |
| R1-W2 | accepted，完整 MODIFIED | 按同名 Requirement 比对 current，原五个 Scenario 无遗漏。历史页沿原记录顺序，新增恢复场景按变化顺序返回原位结算，允许不同存储实现。保留通知、冷读、单条续读与拒绝越权。 | closed |
| R1-W3 | accepted，五端矩阵 | 再次对 design.md 执行 scripts.docs_check.check_platform_parity_matrices，问题列表为空。客户端复用 IM，Node 区分 Windows 真栈与跨平台 CI。 | closed |
| R1-R1 | accepted，M1 核查 | 已列为实施中需核对的随包技能及工具输入，设计阶段无需先行确认运行结果。 | closed |

### Issues

无。

### Recommendations

无新增建议。
