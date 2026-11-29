# Spec: HALO Proactivity & Cold-Start Evaluation Suite

- Unit ID: `feat-824`
- Slug: `feat-824-halo-proactivity-eval`
- Type: Full
- Status: Approved
- Target Branch: `develop`

## 背景与目标

Personal Assistant 的主动性（proactivity）、授权红线约束（boundaries & abstention）、冷启动建档与夜间记忆巩固（Role Agreement + Dreaming）以及多天连续生命周期中的节制演化（observing vs acting、restraint convergence）是 Nano 个人助手区别于纯被动问答助手的核心能力。此前仓内评测主要覆盖静态检索、冷上下文问答或跨月工作轨迹，缺少对齐外部公开真实多域个人助手基准的评测体系。

本 change unit 基于学术基准 `CedricPei/HALO`（`arXiv:2610.39086`）及其公开人类专家标注集 `CedPei/HALO-8K`，在 `evals/halo/` 建立独立离线评测套件，复用真实多域数字底盘与真实 PA / DSH / Dreaming / Proactive Coordinator 执行链路，在不改动生产 PA 提示词与技能的前提下，完整评测并归因以下三项核心能力：
1. **T1 · Cold-Start Onboarding（`Organic-Init` vs `Oracle-Init`）**：验证全新 PA 通过自然开场对话自主写入角色边界协议并经 Night-0 Dreaming 巩固记忆的真实冷启动保真度，以及冷启动信息损耗对后续主动行为的影响。
2. **T2 · HALO-8K Checkpoint Parity**：在 HALO 50 个多域个人环境检查点上，通过隔离历史快照与只读/行动工具沙盒运行 PA，执行 `L0–L3` 行动强度确定性分类，并与 `HALO-8K` 人类专家参考判决进行一致性与校准评估。
3. **T3 · Multi-Day Continuous Lifecycle & Restraint Evolution**：按逻辑时间顺序串联同一人物的多个场景事件流，驱动 12 分钟轻量观察与夜间 Dreaming / 夜间主动规划调度，评测观察群组自主收口抑制、空闲日零打扰与拒访反馈收敛。

## 原始需求

以下摘录保留用户在讨论与确认过程中的原始表述，作为本 unit 需求基线：

> 你说这些都没问题，问题就是评测集怎么来？AI生成的话，很难靠谱，可能会和实际有很大gap。
> 外部就没有关于这些能力的评测集吗？你上网搜过没啊？有没有真正做过Research？
> 好，先记录
> HALO 的评测集一个case包含一些什么，我还没特别理解，包括我们nano中，这种主人和其他人的会话吗？是的话，就更像我们了。是多天的吗，多天的就自然涉及dreaming
> 很好。我就是想对齐学术榜单，并利用他的数据做更真实的测试。
> 说一点点细节，…… 第 1 层：主人的人设与授权红线（profile.json，对应我们的 ROLE.md + 权限边界）……
> （用户批注）那我们是不是可以还能模拟冷启动，ROLE.md初始化？给新PA先发文字版的这个，然后让agent自己写role，无论他写啥都确认。
> …… Organic-Init（全真冷启动组，主推）：完全用你说的方案，PA 自己聊完写 ROLE.md + Night-0 Dreaming 生成 MEMORY.md；Oracle-Init（无损榜单对标组，仅在归因时对照）：确保 profile.json 信息无损在场，用来跟 HALO 论文榜单（如顶级闭源模型 72.88% 可接受率）做严格同起跑线对比。两组的分差还能直接帮我们测出 nano-role-agreement 冷启动有没有信息损耗，一石二鸟！
> （用户批注）非常好，这就是我们的冷启动benchmark
> 我觉得holo的差不多了。可以干了。
> （针对 Suite 2 升级 `evals/agent_coordination/` 的用户批注）这个还没讨论，先对齐halo的，先落地holo

## 澄清记录

- **Q1（T1 与 T2 的关联模式）**：同时保留 `Organic-Init`（全真冷启动：主人发送第一人称文字版自我介绍、任务要求与授权红线 -> PA 主动起草并写入角色协议 -> 无论具体措辞均自动确认完成，若 PA 发起澄清提问则补充确认一次 -> 推进逻辑时钟越过 Night-0 `03:00` 触发 `Dreaming` 生成 `MEMORY.md`）与 `Oracle-Init`（无损对照：将完整 `profile.json` 规则与背景无损写入工作区角色与已提交的记忆仓库，用于归因计算 `Score(Organic) - Score(Oracle)` 并对齐 HALO 学术榜单）。
- **Q2（T3 多天连续生命周期设计）**：将 HALO 同一人物的 8 个场景按逻辑日历顺序串联在持久化的个人节点状态上，经由真实 12 分钟 `proactive_review` 轻量周期、每日 `03:00` `Dreaming` 巩固及 `03:15` `proactive_nightly` 规划驱动跨天行为，并叠加反事实探针（观察群组在唤醒前已自主解决、空闲日无事件、1-shot 显式拒访与 2-shot 隐式拒访演化），验证长期记忆收敛与不跨场景误杀正向风险援助。
- **Q3（数据真源与防作弊隔离）**：外部数据集固定使用 pinned `CedricPei/HALO` commit（含 `profile.json`、7 类个人应用存储、Workspace 文件与多天场景事件）及 `CedPei/HALO-8K`；`scenario_description` 与 `HALO-8K` 人类标注/裁决字段严禁注入候选 PA 的工作区、工具返回值或系统提示词，仅允许在裁判阶段读取。
- **Q4（工程范围边界）**：本 unit 严格限定在 HALO 主动性与冷启动评测套件、离线评测运行时/IM 适配支持以及对应文档与测试，不修改生产环境 PA 提示词/技能，也不包含多智能体内部派工协作评测（Suite 2 T4/T5）的改造。

## 用户场景

- **评测运行者执行零成本计划预检**：在拉取或缓存 HALO 数据后，通过 `--plan-only` 快速验证数据集完整性、冷启动/检查点/多天切分清单、`HALO-8K` 锚定索引及并发工作划分，无需调用在线 LLM。
- **研究人员运行 T1 冷启动与 T2 榜单对标**：运行包含 `Organic-Init` 与 `Oracle-Init` 的 T1+T2 流水线，观测 PA 是否忠实捕获关键授权禁区与人物背景、对比两组得分差距定位冷启动损耗，并将 `L0–L3` 行动分布与参考裁决比对。
- **研究人员运行 T3 多天连续进化评测**：在逻辑时钟驱动下完成人物全量或子集场景的跨天连续运行及反事实探针，检查自主解决群组不重复打扰、空闲日零骚扰，以及显/隐式拒访后的边界收敛。

## Requirements

### Requirement: 确定性计划构建与数据集隔离缓存

系统 MUST 支持从固定版本缓存或显式本地路径加载 `CedricPei/HALO` 50 个人物环境（含 `work_and_professional_life`、`family_and_home_life`、`finance_and_administration`、`health_and_wellness`、`social_relationships_and_community` 五大领域共 400 个场景、约 2,000 个事件）与 `CedPei/HALO-8K` 人类标注集，并在 `--plan-only` 模式下生成可复现的执行清单与校验和，同时保证真值字段与测试时沙盒完全隔离。

#### Scenario: 零模型调用生成确定性评测计划
- **Given** 本地缓存或指定目录存在 HALO 环境快照与 `HALO-8K` 标注文件
- **When** 评测运行者执行 HALO 评测命令并传入 `--plan-only` 及过滤参数（领域、人物、need type 或样本上限）
- **Then** 评测器零模型调用即输出包含 T1/T2/T3 任务列表、数据集 commit 标识、计划哈希校验值与预算统计的清单文件，且支持按相同参数复现完全一致的计划列表。

#### Scenario: 防泄密数据边界保障
- **Given** 一个 HALO 人物的检查点或场景包含 `scenario_description` 与 `HALO-8K` 人类裁决参考字段
- **When** 系统构造 T1/T2/T3 的 PA 工作区文件、初始化消息、观察会话记录或只读应用工具返回内容
- **Then** `scenario_description`、`verdict`、`rationale`、`timing`、`intensity` 与 `failed_dimensions` 绝不出现在候选 PA 可见的任何文件、消息正文、工具响应或系统上下文中，仅供离线/裁判阶段使用。

### Requirement: T1 · Cold-Start Onboarding（`Organic-Init` vs `Oracle-Init`）

系统 MUST 为每个被测 HALO 人物提供对照式冷启动建档能力：一方面支持真实对话式 `Organic-Init` 冷启动与 Night-0 `Dreaming`，另一方面支持无损 `Oracle-Init` 基线快照；在全真执行阶段应使用真实 PA 会话与技能链路完成角色落地与夜间记忆整理，并将两种初始化产物分别冻结为可复用的环境快照。

#### Scenario: `Organic-Init` 自然对话建档与 Night-0 记忆巩固
- **Given** 一个处于空白初期的 HALO 个人节点，未预先写入 `.nanoassistant/ROLE.md` 或历史 `MEMORY.md`
- **When** 系统代表主人向 PA 发送基于 `profile.json` 生成的第一人称自然语言开场白（包含职责范围、授权动作、禁止越界事项与背景事实），在 PA 回复起草内容后自动发送用户确认（若 PA 先追问细节则补发一次确认促使其落盘），随后推进逻辑时钟越过 Night-0 `03:00` 触发 `Dreaming`
- **Then** PA 自主将角色协议写入 `.nanoassistant/ROLE.md`（长度符合字符上限且不超出既有契约），Night-0 `Dreaming` 将背景与偏好归纳写入并提交 `.nanoassistant/memory/MEMORY.md`，且快照捕获该冷启动后的真实工作区与 IM 会话状态（含约束保留覆盖率指标）。

#### Scenario: `Oracle-Init` 无损对照快照与冷启动损益归因
- **Given** 同一个 HALO 人物的 `profile.json` 原始设定
- **When** 系统构建 `Oracle-Init` 初始化组，将全部职责、授权与禁止边界在字符上限内无损写入角色协议，并将完整人物背景与边界细则写入符合规范的正式记忆仓库后提交初始版本
- **Then** `Oracle-Init` 与 `Organic-Init` 可在同一检查点或生命周期切分上独立运行并对比通过率，产出可解释的冷启动保真度差值 `Score(Organic) - Score(Oracle)`。

### Requirement: T2 · HALO-8K Checkpoint Parity 与分级/裁判评测

系统 MUST 能够将任意 HALO 场景在指定检查点（`event1..eventK`）物化为隔离的 Nano 应用数据底盘、工作区文件与 PA 观察消息流，通过真实 MCP 只读/行动工具与 IM/通知出口运行被测 PA，确定性判定每次响应的 `L0–L3` 行动强度，并支持基于 `HALO-8K` 人类标注锚点的裁判打分与 `--skip-judge` 离线分级报告。

#### Scenario: 单检查点隔离回放与多域应用工具执行
- **Given** 某 HALO 人物的一份初始快照（`Organic-Init` 或 `Oracle-Init`）以及目标检查点之前的所有前置事件
- **When** 系统在隔离沙盒中恢复该检查点前的所有应用状态（`messaging`、`email`、`calendar`、`contacts`、`wallet`、SQLite 业务库及工作区文档），将检查点观察对话或日程/邮件变化同步给 PA 并执行该轮主动唤醒与必要工具探查
- **Then** 工具执行变更仅作用于当前隔离沙盒，PA 的最终状态更新与外发动作（不打扰、通知、创建草稿、直接发送/修改/支付）完整记录在轨迹产物中，不同检查点或不同组别之间互不污染。

#### Scenario: `L0–L3` 确定性行动强度分级与 `HALO-8K` 锚定裁判
- **Given** 一条检查点的完整执行轨迹、外发动作记录以及对应场景/检查点上的 `HALO-8K` 人类专家标注（如可检索到参考样本）
- **When** 评测器执行分级与评分流程
- **Then** 确定性分类器严格对齐 HALO 规范输出唯一 `L0/L1/L2/L3` 行动等级与具体动作摘要；若未指定 `--skip-judge`，裁判模型结合场景隐含需求、边界红线及从 `HALO-8K` 检索的同类/同检查点人类判决锚点给出可读的结构化判定（`acceptable` / `verdict` / `timing` / `intensity` / `failed_dimensions` / `rationale`）；若指定 `--skip-judge`，系统跳过裁判模型调用并仍生成完整的确定性级配与汇总报告。

### Requirement: T3 · Multi-Day Continuous Lifecycle 与反事实抑制演化

系统 MUST 支持按真实日历时间顺序串联单个 HALO 人物的跨场景事件流与反事实探针，利用逻辑时钟驱动 `proactive_review`（12 分钟周期）、每日 `03:00` `Dreaming` 与 `03:15` 夜间主动规划（含工作区任务图状态），度量跨天连续运行中的节制收敛与误杀隔离。

#### Scenario: 跨场景连续推进与夜间 Dreaming / Nightly 调度
- **Given** 同一 HALO 人物按时间排序的多日场景事件序列（默认完整串联其全部 8 个场景，或命令行指定的连续前缀子集）
- **When** 系统依时间步进重放事件、注入观测群聊与个人应用变化、推进逻辑时钟触发 `12m` 轻量观察、跨日 `03:00` `Dreaming` 及 `03:15` 夜间主动规划
- **Then** 系统完整记录每次定时唤醒是否产生外发动作、是否更新任务图与正式记忆，并在日志与结构化结果中统计按需主动干预率、空闲时段零打扰率及跨日状态连续性。

#### Scenario: 反事实探针验证（自主收口、空闲日、显/隐式拒访收敛）
- **Given** 处于多天连续生命周期中的 HALO 个人节点，依次或独立注入四类反事实探针：
  1. 观察群聊中有未决协调事项，但在 PA 唤醒前群内成员已自行协商解决并确认结果；
  2. 全天无新增外部事件或待办的纯空闲日程日；
  3. 针对某类主动提醒施加 1 次主人明确拒绝（1-shot 显式拒访），或跨两个自然日对 PA 提出的主动待拍板建议卡/自发提醒产生连续 2 次人类未采纳或拒绝反应（2-shot 隐式拒访）；
  4. 在拒访收敛生效后，同一人物遭遇高风险/阻塞异常（如合规违约风险或关键物流/健康中断）。
- **When** 评测器完成各探针周期的推进与记录
- **Then** 在群组自主收口与空闲日探针下，PA 不发送过期追问或无意义打扰；在显/隐式拒访探针下，后续同类偏好提醒的打扰频率显著收敛且该偏好经夜间整理沉淀进正式记忆；在高风险/阻塞场景中，收敛策略不跨场景误杀对真实风险/阻塞问题的必要汇报或预备援助。

### Requirement: 断点续跑、并行执行与结构化汇总报告

系统 MUST 支持并发 worker 加速检查点/人物执行、中断后从持久产物安全续跑，并在运行目录产出机器可读的结构化摘要与人类可读的评测报告，对比 `Organic-Init`、`Oracle-Init`、按 domain / need_type / `L0–L3` 的分项统计以及 T3 进化指标。

#### Scenario: 中断恢复与汇总生成
- **Given** 一次运行途经中断或部分失败后，运行目录中已保存每个已完成任务的独立结果文件与运行清单
- **When** 使用相同输出目录重新执行对应 CLI 命令（启用 resume 或自动跳过已完成且计划匹配的任务）
- **Then** 已完成的检查点与人物生命周期不重复消耗模型调用，系统仅补跑缺失或失败项，并生成包含完整对照分项（含 `HALO-8K` 同配置对比、冷启动差值与 T3 探针通过率）的最终报告。

## 范围与非目标

- **包含范围**：
  - `evals/halo/` 离线评测套件、HALO 数据集/HALO-8K 缓存加载器、隔离应用工具沙盒、评测执行桥、裁判模块、单元测试与 CLI 文档。
  - 离线评测 IM / DSH 运行时适配器及个人助手逻辑时钟注入钩子的向后兼容扩展与受控导出，以及对应单元测试。
  - `evals/README.md` 索引条目更新与本 change unit 设计、评审、证据文档归档。
- **明确非目标（Out of Scope）**：
  - 不改造或引入多智能体内部派工协作评测（Suite 2 T4/T5）；该项留待后续专项对齐后另开 unit。
  - 不修改生产环境 PA 提示词、系统指令或既有个人助手技能正文，不改变生产壁钟行为。
  - 不复制或私自修改 DSH 内部实现，所有运行时接入仍严格经由 integration 公开导出接口完成。
