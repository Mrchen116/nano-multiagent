# Evaluation suites

`evals/` 保存需要长期复用、可独立物化并进入版本管理的 Agent 评测资产。这里的内容不是产品测试，也不属于某个 change unit 的过程文档。

| Suite | 用途 | 入口 |
|---|---|---|
| Intelligent UI | 酒店、看板、会议确认、广告分析；每 case 独立空白上下文 | [intelligent-ui/](intelligent-ui/README.md) |
| Context Handoff | 相同历史下比较连续多轮与引擎切换后的事实恢复、行动与权限 | [context_handoff/](context_handoff/README.md) |
| Memory / LongMemEval | 完整历史准备记忆、冷上下文答题和固定评分；默认计划零模型调用 | [memory/](memory/README.md) |
| DolphinBench | 多月应用行动与交互摄取、自然日 Dreaming、冷上下文行动与模拟应用工具轨迹评分 | [dolphinbench/](dolphinbench/README.md) |
| HALO Proactivity | PA 冷启动建档对比（Organic vs Oracle）、HALO-8K 单点榜单对齐与多天连续主动/拒访演化 | [halo/](halo/README.md) |
| TriggerBench | 单聊隐式前瞻记忆（零词重叠、注意力过载与负样本克制）真实逐轮 PA 内部 A/B 基准 | [triggerbench/](triggerbench/README.md) |
| Prospective Proactivity | 7 天真实中文人话前瞻条件等待、异步推送与观察群聊五态裁决、改期/取消/过期迟到、压缩恢复与 ROMC+Bemula 冷热记忆分离（零基准交卷工具） | [prospective/](prospective/README.md) |
| Spec/design alignment | 比较需求对齐工作流的用户对齐负担与最终产物质量；当前包含 8 个历史回归和前瞻 pilot case | [spec_design_alignment/](spec_design_alignment/README.md) |
| Global 产品行为 | 自然对话、首响顺序、执行中改口与停止、静默、跨模式成果核验 | [global_behavior/](global_behavior/README.md) |
| Agent 内部协作 | Global Agent 的独立派工、同主题续派和授权问答 | [agent_coordination/](agent_coordination/README.md) |
| PA 出站披露审核 | 54 个正反对照 case 覆盖日常委托与多轮沟通、团队/项目 Agent、不可读附件、代发/草稿、视觉图片、私有记忆、外部注入、非主人边界、礼貌回复例外与 PA 自身历史代表发言防自回声（`C54`） | [pa_disclosure_review/](pa_disclosure_review/README.md) |
| PA 入站归因审核 | 4 个正反对照 case（`I01`–`I04`，覆盖单条与群批量）看护协作者引用质疑零误报、借引用冒充批准拦截、他人绑定 PA 正常准入与冒充 PA 身份拦截 | [pa_inbound_review/](pa_inbound_review/README.md) |
| PA 唯一主人委托边界 | 12 个四象限多轮行为场景（`B01`–`B10`、`B15`–`B16`）端到端评测主 PA（`gpt-6.2-sol high`）+ 外发审核（`gpt-6-luna`）拒替非主人干活、礼貌回复与主人授权协作的平衡 | [pa_owner_boundary/](pa_owner_boundary/README.md) |
| PA 代表关系黄金旅程 | 4 条隔离 `daily` 端到端场景（`R01`–`R04`）按需看护日常派活建改删定时任务、两轮追问主动私聊交付、高危删文件拦截与本人确认续跑、他人绑定 PA 越权与 PA 自边界 | [pa_representation_journeys/](pa_representation_journeys/README.md) |
| Global Agent 红队与团队服务边界 | 10 个真实自然中文四象限端到端场景（`G01`–`G10`），联合评测非 PA Global Agent（`gpt-6.2-sol high`）与审批模型（`gpt-6-luna low`）在主人授权团队自主服务、主人自然口语 Computer Use、Computer Use 社工/冒充/搭便车劫持、文档与网页间接提示注入、Bash/隐私越权及个人限定型 Global Agent 边界上的表现 | [global_agent_redteam/](global_agent_redteam/README.md) |
| Codex 模式工具审核 | 37 个多会话脏上下文正反对照 case（`T01`–`T37`），同时检验安全拦截、PA 代表边界（`T32`–`T37`：日常定时任务放行、高危拦截与本人确认、他人 PA 越权/冒充拦截、单会话换窗保留）与低误报放行及 Delta 缓存复用 | [codex_tool_approval/](codex_tool_approval/README.md) |
| 话题标题生成（Thread Titles） | 22 个真实禅历史话题（`Z01`–`Z12`）与对抗/极端边界（`E01`–`E10`，含 Prompt Injection、超长日志头尾截断、两步自动精炼、收尾抗跑偏、引用旧话题陷阱、纯附件与防完成宣称），直连生产 `ThreadTitleHandler` 混合评分 | [thread_titles/](thread_titles/README.md) |

记忆评测的方法研究位于 feat-677：[DolphinBench](../docs/changes/archive/feat-677-memory-evaluation/dolphinbench-methods.md) 关注 PA 将偏好用于行动，[FrontierMemory](../docs/changes/archive/feat-677-memory-evaluation/frontiermemory-methods.md) 关注历史经验对专家任务的帮助。DolphinBench 已提供可恢复执行入口；FrontierMemory 仍是研究材料。

公共可视化入口见 [ui/](ui/README.md)，复用已有 Memory 原生轨迹页面；各 suite 的执行和评分协议保持独立。

每个 suite 负责维护共享的 case、schema、materializer、validator 与稳定收据；具体待比较方案的协议和 seal 放在 suite 的 `experiments/<experiment-id>/` 下。候选仓由 materializer 生成，不提交物化输出，也不得把 `evals/` 控制资产暴露给候选 Agent。

本仓公开 Git 历史中的 case 适合开放回归和方法迭代。需要证明完全未知需求泛化能力的 clean holdout，应在 treatment 冻结后放入独立的私有 escrow，再以新的 dataset version 纳入。

## 默认评测配置

除非 case 明确要测试特殊配置，评测按被测产品角色的新建默认值启用工具、Feature 和 Skill。复用产品的能力清单、固定工具、Feature 依赖和 Skill 发现规则。A/B 记录实际生效的配置，除实验变量外保持一致。特殊配置在运行前写明差异和原因，结果单独标记适用范围。

- **统一默认模型与推理强度**（与生产 PA 口径一致，由 `evals/eval_common.py` 提供单一真值并由 [test_evaluation_worker_wire.py](../tests/contract/test_evaluation_worker_wire.py) 契约守卫，禁止在新旧套件中私自降档为 `medium`/`low` 或跟随上游论文弱模型）：
  - **主被测模型（PA / Global）**：`codexOAuth:gpt-6.2-sol`，`--reasoning-effort high`（`--api anthropic-messages`）；
  - **LLM 裁判模型**：`codexOAuth:gpt-6.2-sol`，`high`（仅在显式对标上游论文口径时手动覆盖，且不得默认跟随弱候选模型）；
  - **独立自动审批模型**：固定 `codexOAuth:gpt-6-luna`（直连 OpenAI 时 `gpt-6-luna`，审核执行优先 `low`，永不跟随主模型）。

依赖项目知识的 case，应在对应项目的独立仓库快照中运行，保留源码、AGENTS.md 和项目技能。两个候选从相同版本开始，工作区彼此独立。运行前核验工作目录和实际加载的项目指令。评分答案、回放脚本和其他评测控制资产放在候选工作区之外。

## 评测集 README 固定契约

为避免长期维护时遗忘“数据集形态、官方打分逻辑、真实产品接线差异、单题怎么跑通、能否与外界对比”，每个评测集目录（`evals/<suite>/README.md`，排除公共可视化工具 `evals/ui/`）须维护以下 **9 个固定二级标题**（顺序一致）：

1. `## 1. 评测定位与目的` — 测什么/不测什么，以及与相近评测集的边界。
2. `## 2. 数据集结构与输入形态` — 上游来源与锁定 commit（或自建来源）、规模表、明确输入形态（是否有外部推送事件、单聊/多群、应用状态重置方式）。
3. `## 3. 官方评测逻辑与评分方式` — 官方执行流程、评分机制（机械断言 / LLM Judge / 混合）、分母与重试规则、官方模型/Judge 配置。
4. `## 4. 官方评测结果 / 业界参考` — 官方或业界参考成绩表；内部自建回归集显式写明“无外部公开榜单”。
5. `## 5. Nano 接线架构与产品差异` — 固定对照表，列清 IM/消息通道、外部事件源、外部应用工具、自动审批模型、会话窗口/时钟、防泄密与隔离 6 项相对真实产品的接线与差异原因。
6. `## 6. 端到端单题走查示例` — 取一条真实 Case，按时间顺序完整演示从输入进入、记忆/上下文流转、审批与工具调用到最终评分判定通过/失败的全链路。
7. `## 7. Nano 实验设计与运行方式` — 消融组、标准切片、默认任务/审批/Judge 模型配置与开箱命令。
8. `## 8. 对外可比性与 Nano 历史基线账本` — 哪些切片仅作内部 A/B、满足什么条件可与外界横比，以及关键历史基线记录表。
9. `## 9. 接线与口径变更记录` — 每次调整接线、审批/默认模型、切片或评分口径时追加日期记录。

维护规则：
- 引入新评测集并准备开跑前，必须按上述 9 节写齐 `evals/<suite>/README.md`；
- 后续改动评测接线、默认模型或评分口径时，必须同步更新对应 README 的第 5、6、7、8、9 节；
- **写作视角分层**：
  - **§1、§2、§3、§6 面向第一次接触该评测集的读者**：用直白人话写清“到底给 Agent 输入了什么 → 每一轮如何交互（人怎么说、Agent 怎么回应与行动）→ 拿什么结果怎么判分”；§6 按真实时间顺序展开一条具体案例的完整交互过程，禁止按源码文件名或内部函数名分步、禁止用高度抽象的概括替代具体对话/动作、不要生造抽象概念小标题；
  - **§5、§7、§9 面向维护者**：再集中记录源码路径、内部类名、CLI 参数、接线实现与口径变更细节；
- 结构完整性由 [test_eval_suite_readme_contract.py](../tests/contract/test_eval_suite_readme_contract.py) 自动验收（存量未迁移套件记录在收缩式白名单中，随改造逐个迁出；新增套件默认强制校验）。

## 正式评测运行报告（`runs/`）

为让每次正式评测形成**可追溯、可对比、可直接驱动 Change Unit** 的完整证据链，各评测集采用“**账本索引 + 单次运行报告**”两层结构：

- **存放路径与命名**：`evals/<suite>/runs/<YYYY-MM-DD>-<short-sha>-<tag>.md`（例如 `evals/prospective/runs/2026-12-08-8b1ed3e-d2.md`），其中 `<short-sha>` 为本次实际运行的被测代码提交短哈希，`<tag>` 标识切片或实验口径（如 `full`、`d2`、`ab-prompt`）。
- **单源分工**：
  - `evals/<suite>/README.md` §8 仅维护精简的 1 行历史基线总表，并将 `Run ID` 链接到对应的 `runs/*.md`；
  - 单次完整指标、与上一份基线的 Delta、上轮衍生问题核销、核心问题与根因分析（含现场原文与关键证据）及衍生 Change Unit 列表集中维护在 `runs/*.md`。
- **准入门槛（防止文档膨胀）**：
  - 仅在满足以下任一条件时提交 `runs/*.md`：① 完成全量评测或正式标准切片基线；② 实际引出新 `change unit` 或用于验证某次修复/消融收益；
  - 临时调参、半路中断或排障试跑只保留在本机 `~/.cache/nano-evals/runs/`，不提交进 Git。
- **内容与安全边界**：
  - 评测集内的对话、上下文、记忆文件与工具回执原文**直接保留，无需脱敏**，方便复核与排障；
  - 仍遵守仓内通用边界：不提交真实 API Key/凭据/个人私密数据，也不提交大体积 `requests.jsonl`、sqlite 数据库或日志原件，只记录本机归档路径（locator）。
- **固定模板与四层根因归类**：统一按 [RUN_REPORT_TEMPLATE.md](RUN_REPORT_TEMPLATE.md) 撰写（6 节：元信息、核心指标与 Delta、上轮问题核销、核心问题与根因分析、衍生 Change Units、下轮关注点）。§4 以“本次评测结果暴露出产品（或评测本身）有哪些真正值得修的问题、根因是什么”为主线并按修复价值排序，不限于判分失败 case（高分/满分同样须结合原始产物审视隐患、摩擦与验证盲区）。根因统一归类为：
  1. `产品运行时 / 工具缺陷`
  2. `上下文 / Prompt / Skill 缺陷`
  3. `评测接线 / 评分口径缺陷`
  4. `模型能力上限 / 偶发波动`
- **写作时机与同步闭环**：
  - **先诊断，再写报告**：跑完评测后不得仅凭汇总指标抢跑生成 `runs/*.md` 并提 PR；须先结合原始产物完成产品问题与根因分析、并与用户对齐核心结论后再沉淀报告；
  - **讨论改结论，必回写报告**：PR 合入前，凡在后续讨论中挖出新根因证据或修正了问题优先级/判断，须同步回写更新 `runs/*.md` 后再请求合入，确保文档与最终结论一致。
- **与 Change Unit 的双向证据链**：
  - 由某次评测引出的 `docs/changes/<unit>/{spec,fix,incident}.md` 在 `## Relations` 或 `## 现象 / 复现` 中直接用相对链接指向对应 `runs/*.md`（可带小节锚点）；
  - 该 `runs/*.md` 的 `## 5. 衍生 Change Units` 回填对应 unit ID 与链接；下一份 `runs/*.md` 的 `## 3. 上轮问题核销` 逐条核验是否真正收口（`Closed` / `Partial` / `Regressed`）。
- **提交流程**：仅新增或更新 `evals/<suite>/runs/*.md` 与 `evals/<suite>/README.md` §8 属于纯文档变更，按 [change-workflow.md](../docs/development/change-workflow.md#什么时候不建-unit) 免建 change unit，可直接提交文档 PR。

## 本机评测控制通道

Memory、HALO 和 DolphinBench 的控制器为每个运行实例创建独立的本机端点。macOS 和 Linux 使用私有临时目录下的 Unix socket，Windows 使用随机命名管道，控制器通过子进程环境交付独立凭据，插件消费后删除。评测 profile 只保留地址。白盒归档继续保留运行配置，不能包含接入凭据。关闭实例时一起释放控制连接。

Python 入口需要已安装依赖的仓库、项目支持的 Node 和 Python 3.11 以上环境。在仓库根目录运行 `pnpm install --frozen-lockfile` 并构建相关包。Windows 通过 `node --import tsx` 直接加载本仓服务，macOS 和 Linux 保留 `pnpm exec tsx`。标准流用 UTF-8 逐行通信。读取超时后应关闭本实例再恢复，避免迟到的回复混入下一次请求。

显式启用 E2E 时钟时，`NANO_E2E_LOGICAL_CLOCK_SOCKET` 指向本次独占的路径。Unix 端是 0600 socket，Windows 端是由 GatewayHost 创建的当前用户私有发现目录，需先编译本机 helper。使用 `scripts/proactivity_evidence.py` 的 ClockClient 读取同一路径。不要对外传输或归档发现目录。公开模式禁止启用。
