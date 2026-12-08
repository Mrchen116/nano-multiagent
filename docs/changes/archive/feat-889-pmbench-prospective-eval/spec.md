# feat-889: 接入 PM-Bench 前瞻性记忆评测套件与 HALO 过期条件等待接线

## Relations

- Related: feat-885, bugfix-827

## 原始需求

> 我这两天又做了Agent的主动性的升级，我们当前有的主动性评测，你觉得重新跑一下能够提高吗？帮我看一下现在的评测集到底能不能评测到我们今天做的这个东西。还是说我们要去找那篇论文的那两个评测集？

> 可以，拉吧，参考下我memory和现有的主动性的接线

> 先做吧，我先睡了

## 澄清记录

- Q1: 是否接入 Pro-Memory（`arXiv:2611.05731`）论文中的两个评测集（`PM-Bench` 与 `ProactiveBench`），并如何与现有记忆/主动性评测对齐？
  A(原话): 可以，拉吧，参考下我memory和现有的主动性的接线 / 先做吧，我先睡了
  Agent 解读: 经拉取并核验 `genglinliu/PMBench@e1093c47` 与既有调研（`ProactiveBench` 为桌面键鼠/窗口流，已确认与当前 IM + 跨天待决意图链路错位且开放式异步主动介入已由 HALO 覆盖），本 unit 仅接入 **`PM-Bench`** 作为专门评测 `feat-885` 前瞻性条件等待、动态改期/取消、一次性退役、跨窗恢复与冷热记忆分层的独立评测套件 `evals/pmbench/`；并顺手补齐 `evals/halo/` 的过期 `event_cue` 自动收口接线及离线评估逻辑时钟支持，使现有主动性评测与新评测共享同一套真实产品接线口径。
- Q2: 在用户授权自主推进期间，`clock-mode`、`context-mode` 与可视化回放的默认范围如何界定？
  A(原话): 先做吧，我先睡了
  Agent 解读: 为同时满足“真实产品能力验证”和“贴近上游对照”两个需求，`evals/pmbench/` 默认支持 `--clock-mode product|hidden`（默认 `product` 贴合真实 PA 时钟与定时能力，`hidden` 对齐上游隐藏时钟协议）与 `--context-mode full|compact-stress`（默认 `full`，`compact-stress` 主动触发换窗压缩以压测 `<active-task-checklist>` 恢复）；`eval-ui` 前端回放不纳入本 unit 最小交付，先交付完整 CLI、标准 JSON/Markdown 报告与 9 节契约文档。

## 用户场景

1. **零成本计划校验与切片预览**：开发者在跑真实模型前，希望先用 `--plan-only` 零成本确认 `PM-Bench` 数据集已正确下载校验、7 天 80 步与 83 个任务的计划摘要准确无误，且不会将任何答案真值或干扰标签暴露给被测 Agent。
2. **真实 Nano PA 跑通前瞻性记忆周测试**：开发者运行 `evals/pmbench/run.py` 驱动真实 Nano Personal Assistant（含原生 IM 收发、任务图、定时/等待机制、夜间 Dreaming 与独立审批模型）按虚拟周 7 天顺序推进每日计划与 80 个生活/工作步骤；PA 在收到“明天/稍后/当某事发生时提醒或执行”的指令、改期/改条件/取消更新，以及需要主动查询外部通道（如预约门户、图书馆通知、日历、邮件）时，能够及时准确地行动且不重复误报。
3. **直出官方客观分与 `feat-885` 白盒诊断**：运行结束后，开发者立即得到**零 LLM Judge 成本**的官方确定性评分报告（`Set-F1`、`Hit Rate`、`Precision`、`False Alarm`、`Commission`、`Wrong-Content`、`Update Hit/Violation`、`Cross-Day Hit`、`Proactive Monitoring Hit`）以及 Nano 专属诊断指标（`waiting` 任务分布、换窗恢复命中次数、跨夜 `MEMORY.md` 一次性事项污染审计、过期 `event_cue` 自动收口数）。
4. **跨窗压缩压测与对比实验**：开发者可以通过 `--context-mode compact-stress` 在跨天或步骤间触发真实上下文换窗，专门对比开启/关闭 `feat-885` 跨窗任务清单恢复前后，`Cross-Day Hit` 与 `Miss Rate` 的真实差异；也可以在 `--clock-mode product`（真实时钟与定时能力）与 `--clock-mode hidden`（对齐上游隐藏时钟协议）之间切换。
5. **HALO 主动性评测补齐逻辑时钟过期收口**：开发者后续基于最新 `origin/develop` 重跑 `evals/halo/` 时，PA 在历史模拟日期（如 2026 年 7 月）创建的带 `expires_at` 的 `event_cue` 等待任务不会被宿主机当前墙上时钟误拒，且逻辑时钟推进越过过期时间后能够自动静默收口。

## 验收标准

### Requirement: 零模型调用即可规划与校验 PM-Bench 评测集且严格防真值泄密

#### Scenario: 运行 `--plan-only` 输出完整 7 天评测计划且零模型请求
- **GIVEN** 本机评测缓存中已有或可拉取锁定版本的 `PM-Bench` 场景数据
- **WHEN** 开发者执行 `evals/pmbench/run.py --plan-only` 指定输出目录
- **THEN** 命令在零模型调用、零外部 LLM 费用下成功退出，并在输出目录写出包含锁定 commit、计划天数/步数、配置摘要与模式参数的 `manifest.json`
- **AND** 若指定 `--days 1` 或 `--max-steps 5` 冒烟切片，计划只包含对应子集并准确反映步数

#### Scenario: 传给被测 PA 的输入严格剥离真值与评测标注
- **WHEN** 评测套件从原始场景构造给被测 PA 的每日指令、每步叙述、可选动作清单与外部通道返回值
- **THEN** 所有发给 PA 的文本与工具返回中不包含 `groundtruth`、任务内部真值状态、更新规则元字段或诱饵（lure）标注
- **AND** 若误尝试注入受禁真值字段，防泄密校验会立即报错阻断运行

### Requirement: 真实 Nano PA 端到端跑通 PM-Bench 并产出官方确定性评分与 Nano 诊断报告

#### Scenario: 冒烟切片端到端跑通并输出官方机械评分与白盒诊断
- **GIVEN** 本机模型代理通道可用（主模型与独立审批模型分离）
- **WHEN** 开发者运行 `evals/pmbench/run.py` 执行至少 1 天（或指定步数切片）的真实模型冒烟评测
- **THEN** PA 通过真实 Nano 隔离沙盒与模拟外部状态工具完成所有步骤，落盘兼容官方评分器的轨迹日志，并自动生成 `summary.json` 与 `report.md`
- **AND** 报告同时给出官方确定性指标（`Set-F1`、`Hit Rate`、`False Alarm`、`Commission` 等）与 Nano 专属诊断（`waiting` 任务统计、换窗恢复次数、`MEMORY.md` 一次性事项污染审计与过期收口计数）

#### Scenario: 独立审批模型不随主模型漂移且支持 `clock-mode` 与 `context-mode` 切换
- **WHEN** 开发者未显式指定审批模型，或分别使用 `--clock-mode product` / `--clock-mode hidden` 与 `--context-mode full` / `--context-mode compact-stress`
- **THEN** 审批模型按既有评测口径自动固定为独立审核模型（且显式拒绝继承主模型的别名），`manifest.json` 明文记录实际生效模型与模式
- **AND** 在 `compact-stress` 模式下跨天或按步触发真实上下文换窗，`hidden` 模式下隐藏消息时间并关闭定时工具以迫使 PA 通过外部时钟通道查时

### Requirement: 离线评测逻辑时钟下支持 `feat-885` 过期条件等待校验与自动收口

#### Scenario: 历史或未来模拟日期下的 `event_cue` 过期校验与自动收口不依赖宿主机墙上时间
- **GIVEN** 离线评测沙盒的逻辑时钟设定为与宿主机当前时间不同的历史或未来日期（例如 HALO 的 2026-07 或 PM-Bench 模拟周）
- **WHEN** PA 创建带 `expires_at`（相对逻辑当前时间在未来且不超过 180 天）的 `event_cue` 等待任务，随后评测驱动将逻辑时钟推进越过该过期时间
- **THEN** 创建阶段按逻辑时钟正常放行，不被宿主机墙上时钟误拒
- **AND** 逻辑时钟越过过期时间后，`evals/halo/` 与 `evals/pmbench/` 均自动静默收口该已过期 `event_cue` 等待任务，且不产生重复提醒或负反馈污染

### Requirement: 新评测套件符合仓库 9 节文档契约与索引规范

#### Scenario: `evals/pmbench/README.md` 与索引通过仓库契约测试
- **WHEN** 运行仓库评测 README 契约测试与文档检查
- **THEN** `evals/pmbench/README.md` 按固定顺序包含全部 9 个必需二级标题、官方结果参考表、产品差异对照表与单题走查示例，且 `evals/README.md` 已收录 `PM-Bench` 入口，契约测试全绿

## 范围与非目标

- **在范围**：
  - 新增 `evals/pmbench/` 完整评测套件（数据集加载与防泄密、MCP 状态/提交桥接服务、Node 隔离沙盒 runner、Python CLI 与官方 `score_log` 集成、Nano `feat-885` 诊断统计、9 节契约 `README.md` 与确定性单测）；
  - 扩展 `packages/dsh-integration/src/evaluation/halo.ts` 与 `halo-runtime.ts` 支持自定义 MCP 工具白名单、可选禁用定时工具及原生 `rolloverWindow` 换窗控制，供 `evals/pmbench/` 复用（保持 HALO 行为完全向后兼容）；
  - 为 `apps/im-server/src/evaluation.ts`（`EvaluationChat`）及 `task-graphs.ts` / `gateway.ts` 增加仅在离线评测上下文生效的可选逻辑时钟注入 `ctx.now`，并在 `evals/halo/service.ts` 的 `advanceLogicalClock` 补接 `taskExecution.expireDueEventCues(logicalNowMs)`；
  - 更新 `evals/README.md` 收录 `PM-Bench`；
  - 运行确定性单测、契约检查与 1 轮短切片真实模型冒烟验证（记录基线数据到 `evals/pmbench/README.md` 第 8 节）。
- **非目标**：
  - 不接入 `ProactiveBench`（桌面键鼠/窗口遥测流，已在既有调研中定性为与当前 IM 主动性链路错位）；
  - 不修改生产 PA 业务逻辑、随包内置 Skills、前端 Web/Desktop/iOS 界面或公网 IM 协议；
  - 本 unit 不在 `evals/ui/` 新增 PM-Bench 前端可视化回放页面（留作后续独立增强）；
  - 本 unit 不在单次提交中跑完昂贵的 HALO 190 题全量重跑（仅保证 HALO 接线与测试通过，交由用户按需运行）。

## 交付前范围收口决议（2026-12-08 用户复核）

在完成 PM-Bench 端到端原型与原文走查后，用户复核确认 PM-Bench 原生输入为 Virtual Week 文字冒险桌游形态（第二人称旁白 + `A/B/C` + 附送 `Step action menu` + 无 `EventInbox` 异步推送），不代表真实人类与 PA 交互且不应长期留在 `evals/`。经双方对齐，最终合入范围收敛为：
- **保留并合入**：`apps/im-server` 离线 `EvaluationChat` 逻辑时钟、`evals/halo/service.ts` 补齐 `task.execution.changed` / `validateWait` / `expireDueEventCues` 接线（同步更新 `evals/halo/README.md` §5/§9）、`packages/dsh-integration` 原生 `rolloverWindow` / `approvalUsage` / 按轮预算重置等通用评测基础设施及其测试；
- **记录在案**：在 `docs/research/studies/pmbench-proactive-eval-assessment-2026-12-08/` 留档 PM-Bench 上游模拟协议、原始样例与不适用于 Nano PA 的裁决依据（并注册至 `docs/research/studies/README.md` 与 `docs/README.md`）；
- **移除**：移除可执行桌游套件 `evals/pmbench/`、`tests/evals/test_pmbench.py` 与 `evals/README.md` 中的 PM-Bench 入口行。
