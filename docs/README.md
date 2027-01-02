# 仓库文档地图

本文是 nano-multiagent 全仓文档的顶层索引。它说明重要文档在哪里、分别负责什么、当前变更与长期事实如何区分，以及发生冲突时应核对哪一类来源。

## 从哪里开始

| 任务 | 先读 |
|---|---|
| 回收测试服务、模拟器、浏览器会话和临时产物 | [测试资源回收](development/worktree-runtime.md#测试资源回收) |
| 第一次了解项目 | [`../README.md`](../README.md) → [`../SPEC.md`](../SPEC.md) → 相关包的 [`specs/`](specs/README.md) |
| 理解组织级平台、个人 PA、专业数字员工及长期主动工作方向 | [`product/vision.md`](product/vision.md) → [`product/`](product/README.md) |
| 修改跨包职责、依赖方向或部署拓扑 | [`../SPEC.md`](../SPEC.md) |
| 修改用户或外部消费者可观察行为 | 相关包的 [`specs/`](specs/README.md) → [`development/change-workflow.md`](development/change-workflow.md) |
| 构建与使用原生 iPhone 客户端 | [`../src/IM/ios/README.md`](../src/IM/ios/README.md) → [`specs/im/ios-client.md`](specs/im/ios-client.md) |
| 交付 Nano IM 的 iPhone IPA 或通过 Mac mini 无线安装 | [`nano-ios-install`](../.agents/skills/nano-ios-install/SKILL.md) |
| 查看双方 Agent owner 对协作私聊的只读观察权限 | [`specs/im/auth-tenancy.md`](specs/im/auth-tenancy.md) → [`specs/im/conversations-messages.md`](specs/im/conversations-messages.md)；Web 入口见 [`specs/im/web-chat-ux.md`](specs/im/web-chat-ux.md) |
| 查看 PA 与普通/全局 Agent 多档协作权限统一矩阵 | [`specs/im/auth-tenancy.md`](specs/im/auth-tenancy.md#requirement-agent-与个人助手按统一权限矩阵控制发现会话轨迹与披露审核) |
| 理解全局 Agent 的跨聊天工作、原生轨迹与父子执行范围导航 | [`specs/gateway/global-agent.md`](specs/gateway/global-agent.md) → [`specs/im/agent-work.md`](specs/im/agent-work.md) |
| 理解每个人的 PA、双身份聊天访问、原聊天协助与聊天创建独立 Agent | [`specs/im/personal-agent.md`](specs/im/personal-agent.md) → [`specs/gateway/personal-agent.md`](specs/gateway/personal-agent.md) |
| 理解角色化文档记忆、增量 Dreaming、来源失效与旧库回退 | [`specs/gateway/agent-capabilities.md`](specs/gateway/agent-capabilities.md)；配置入口见 [`specs/im/agents-nodes.md`](specs/im/agents-nodes.md)，整理记录见 [`specs/im/agent-work.md`](specs/im/agent-work.md) |
| 维护本仓轨迹 UI 分叉及上游来源 | [`../packages/trajectory-ui/README.md`](../packages/trajectory-ui/README.md) |
| 构建原生轨迹与导航插件查看器 | [`../packages/dsh-trajectory-viewer/README.md`](../packages/dsh-trajectory-viewer/README.md) |
| 理解首次 API 接入、日常模型服务管理和固定版本安装 | [`specs/im/agents-nodes.md`](specs/im/agents-nodes.md) → [`specs/gateway/agent-capabilities.md`](specs/gateway/agent-capabilities.md)；实际发布见 [`operations/local-stack.md`](operations/local-stack.md#发布首次安装包) |
| 理解 Feature 完整依赖、独立工具开关和关闭保护 | [`specs/gateway/agent-capabilities.md`](specs/gateway/agent-capabilities.md) → [`specs/im/agents-nodes.md`](specs/im/agents-nodes.md) |
| 理解 Memory/Skill 知识归属、联合复盘与非 Global 跨会话 F4 | [`specs/gateway/agent-capabilities.md`](specs/gateway/agent-capabilities.md)；复盘展示见 [`specs/im/agent-work.md`](specs/im/agent-work.md) |
| 理解所有 Agent 默认无摘要换窗、稳定短引用、简洁预算、历史恢复与显式回退 | [`specs/gateway/agent-capabilities.md`](specs/gateway/agent-capabilities.md)；插件操作见 [compaction 指导](../packages/personal-assistant/assets/skills/nano-plugin-development/references/compaction.md) |
| 让 Agent 开发 workspace 插件、查询当前 API 与验证实际效果 | [随包插件开发 Skill](../packages/personal-assistant/assets/skills/nano-plugin-development/SKILL.md)；产品边界见 [`specs/gateway/agent-capabilities.md`](specs/gateway/agent-capabilities.md) |
| 更新已安装的电脑端、处理一次性旧版过渡或失败恢复 | [`operations/gateway.md`](operations/gateway.md#更新已安装的电脑端) |
| 查看发行后的产品使用统计、本人同意与失败隔离 | [`specs/im/usage-telemetry.md`](specs/im/usage-telemetry.md) |
| 查看任务图、持续推进、一小时内等待复查与固定聊天反馈 | [`specs/im/task-graphs.md`](specs/im/task-graphs.md) → [`specs/gateway/task-graphs.md`](specs/gateway/task-graphs.md) |
| 编写或归并行为契约 | [`specs/CONTRIBUTING.md`](specs/CONTRIBUTING.md) → [`specs/README.md`](specs/README.md) |
| 查询默认开发基线与 PR 目标 | [分支规则](development/change-workflow.md#开发基线与-pr-目标) |
| 判断是否建立 unit、选择生命周期或实施方式、查看阶段和门禁 | [`development/change-workflow.md`](development/change-workflow.md) |
| 查 change unit 的目录、命名、文件归属或归档位置 | [`changes/README.md`](changes/README.md) |
| 编写或执行 unit 的一次性部署迁移提示词 | [`deployment-prompt.md` 约定](changes/README.md#一次性部署提示词) → [部署检查与执行](../.claude/skills/prod-fleet-deploy/references/runbook.md#unit-部署提示词) |
| 按需求选择能力、组合执行并统一收口 | [流程与能力组合](development/skill-composition.md) |
| 提报 GitHub Issue、分诊和维护标签 | [`development/issues.md`](development/issues.md) |
| 查已放弃或拆分接手的 change unit | [退役索引](changes/retired/README.md)（含 feat-625 审核重试、feat-665 通用 PA 的接手范围与后续去向） |
| 配置开发环境、运行测试或开发 Node/前端 | [`development/`](development/README.md) |
| 在 Air/Mini 切换开发、定位本机模型入口与能力 | [本机开发配置](development/local-development.md#本机开发配置) |
| 判断前端信息主次、文案删留、阅读路径和状态反馈 | [共同体验标准](development/frontend-experience.md) → [真实纠正案例](development/frontend-experience-cases.md) |
| 设计或审查 Agent 实际消费的 Prompt、Skill、工具、消息、Memory 与历史链路 | [`development/agent-context-engineering.md`](development/agent-context-engineering.md) |
| 判断测试、CI、截图、runtime 或 LLM 日志能证明什么 | [`development/evidence.md`](development/evidence.md) |
| 判断是否需要、如何录制并交付关键旅程录屏 | [`development/journey-recording.md`](development/journey-recording.md) |
| 按指定场景或核心能力真实试用，检查用户体验、后台执行并归因 | [Nano 场景与归因参考](development/product-tryout.md) |
| 设计、移动或退役长期文档 | [`development/documentation-system.md`](development/documentation-system.md) |
| 启动、调试或恢复服务 | [`operations/`](operations/README.md) |
| 生产 Tunnel HTTP2/IPv6 出口、健康恢复与部署门禁 | [`operations/prod-fleet.md`](operations/prod-fleet.md#源站与隧道) → [`../scripts/prod_tunnel.py`](../scripts/prod_tunnel.py) |
| 配置两机普通公网代理与本地直连 | [生产出口](operations/prod-fleet.md#公网代理出口)；执行 [部署操作单](../.claude/skills/prod-fleet-deploy/references/runbook.md#公网代理) |
| 逐 Agent 选择 CC/Codex 自动审批 | [`specs/gateway/tool-approval.md`](specs/gateway/tool-approval.md)；界面契约见 [`specs/im/agents-nodes.md`](specs/im/agents-nodes.md) |
| 查看审核只读调查、原话保留、消息级准入与模型恢复 | [`gateway/tool-approval`](specs/gateway/tool-approval.md) → [`gateway/personal-agent`](specs/gateway/personal-agent.md) |
| 配置、升级或回退 Auto 权限规则 | [`operations/auto-permissions.md`](operations/auto-permissions.md) |
| 在真实网络下验证当前需求 | [跨机预览](development/worktree-runtime.md#跨机预览) |
| 在 worktree 内运行真实服务或关键路径 E2E | [`development/worktree-runtime.md`](development/worktree-runtime.md) → [`development/e2e-critical-paths.md`](development/e2e-critical-paths.md) |
| 复用固定 Personal Agent、家庭健康助手、禅和 Nano Growth 阵容、模型与审核规则验收新需求 | [固定日常验收模板](development/worktree-runtime.md#固定日常验收模板) |
| 旧 Python 节点迁移到 DSH | [`operations/dsh-migration.md`](operations/dsh-migration.md) |
| 首次升级会话归属与任务协作数据 | [feat-584 迁移 guidance](changes/archive/feat-584-task-progress-permissions/migration-guidance.md)；备份后显式映射旧任务 |
| 查某个变更为什么这样设计 | 活动区或历史区的 [`changes/`](changes/README.md) unit |
| 查 LLM 交互日志或本地参考项目 | [本机开发配置](development/local-development.md#本机开发配置) → [LLM 联调](development/llm-integration.md) / [参考项目](../AGENTS.md#调研参考项目) |
| 查外部项目比较、脑暴或阶段性审查 | [`research/`](research/README.md)；先核对日期、代码基线和当前权威 |
| 评测 Memory 版本的效果与冷上下文隔离 | [`../evals/memory/`](../evals/memory/README.md) |
| 理解 LongMemEval 官方基线、业界接入方法及分数可比性 | [LongMemEval 评测方法记录](../evals/memory/longmemeval-methods.md) |
| 研究后续 PA 行动与专家经验评测，尚未接入执行 | feat-677 的 [DolphinBench](changes/archive/feat-677-memory-evaluation/dolphinbench-methods.md) 与 [FrontierMemory](changes/archive/feat-677-memory-evaluation/frontiermemory-methods.md) 方法研究 |
| 查 PM-Bench 前瞻性记忆基准拆解与不适用于 Nano PA 的裁决记录 | [PM-Bench 评估研究](research/studies/pmbench-proactive-eval-assessment-2026-12-08/README.md) |
| 查看公共评测页面与 Intelligent UI case | [`../evals/ui/`](../evals/ui/README.md) → [`../evals/intelligent-ui/`](../evals/intelligent-ui/README.md) |
| 查看 Open Intelligent UI 接入与公共评测页的交付记录 | [UI 接入与诊断](changes/archive/bugfix-699-openui-native-visuals/design.md) → [公共评测基础](changes/archive/feat-700-capability-evaluations/design.md) |
| 评测主引擎切换后的委托接续 | [Context Handoff](../evals/context_handoff/README.md) |
| 构建或运行 Agent 评测集 | [`../evals/`](../evals/README.md) |

## 当前权威分工

同一类长期事实只在一个位置写全，其他文档保留必要摘要并链接到它。

| 要回答的问题 | 权威位置 | 说明 |
|---|---|---|
| 产品是什么、如何最短启动 | [`../README.md`](../README.md) | 面向使用者的产品入口 |
| 产品定位、目标用户和跨版本体验原则是什么 | [`product/`](product/README.md) | vision 维护组织级愿景、长期职责、主动性、并行与记忆；current 能力另查 specs |
| 顶层包如何分工、允许怎样依赖、如何部署 | [`../SPEC.md`](../SPEC.md) | 跨包架构与不变量 |
| 单包当前应该表现为什么 | [`specs/<package>/`](specs/README.md) | current 行为契约 |
| 长青 spec 如何编写、delta-spec 如何归并 | [`specs/CONTRIBUTING.md`](specs/CONTRIBUTING.md) | Nano 契约目录与检查规则；链接通用写法 |
| change unit 如何选择、推进，如何选择实施方式，经过哪些角色和门禁 | [`development/change-workflow.md`](development/change-workflow.md) | Nano 分支、CI 与清理规则；链接通用生命周期 |
| 流程如何选择、组合能力并接收判断 | [`development/skill-composition.md`](development/skill-composition.md) | Nano 项目入口与通用能力组合 |
| change unit 如何命名，文件放在哪里、由谁维护和归档 | [`changes/README.md`](changes/README.md) | Nano 编号、部署提示词与历史；链接通用文件归属 |
| 开发流程、环境、测试和联调文档如何进入 | [`development/`](development/README.md) | 开发任务地图 |
| 本地环境、本机路径/能力、常用命令和提交格式是什么 | [`development/local-development.md`](development/local-development.md) | 开发者本地入口 |
| worktree 内如何隔离启动真实服务并完成清理 | [`development/worktree-runtime.md`](development/worktree-runtime.md) | 临时端口、config、进程、数据和绑定隔离 |
| 测试如何分层、什么值得进入长期测试 | [`development/testing.md`](development/testing.md) | 测试规范 |
| 一次验证如何形成可复查证据、结果保存和归并到哪里 | [`development/evidence.md`](development/evidence.md) | Nano 证据入口与保存约束；链接通用证据方法 |
| 哪些真实用户旅程必须长期守护 | [`development/e2e-critical-paths.md`](development/e2e-critical-paths.md) | 确定性关键路径与 E2E 对账 |
| 交付时给用户看的关键旅程录屏如何判断、录制与保存 | [`development/journey-recording.md`](development/journey-recording.md) | Nano 录制入口与保存约定；链接通用规则与方法 |
| 服务如何启动、观察、恢复和排障 | [`operations/`](operations/README.md) | 开发主链路、公网 HTTPS/Tunnel 生产舰队、Gateway 或排障 |
| 首次升级 PA workspace/global home 目录 | [`operations/pa-workspace-layout-migration.md`](operations/pa-workspace-layout-migration.md) | 两机一次性、无覆盖的人工迁移 prompt |
| LLM provider、本地代理与交互日志如何联调 | [`development/llm-integration.md`](development/llm-integration.md) | 模型与代理入口 |
| 仓库代码应遵守哪些编写规范 | [`development/coding-guidelines.md`](development/coding-guidelines.md) | 跨模块通用编码规范；当前包含注释与 docstring |
| 模型可见 Context 如何设计及验证 | [`development/agent-context-engineering.md`](development/agent-context-engineering.md) | Nano 运行时落点与场景；链接通用设计方法、审查 Skill 和本机取证入口 |
| Agent 开始任务前必须知道什么 | [`../AGENTS.md`](../AGENTS.md) | 仓库级指令、关键入口与运行约束 |
| Agent-Native 仓库知识体系如何设计和维护 | [`development/documentation-system.md`](development/documentation-system.md) | 已经本仓迁移与真实 Agent 任务验证；证据来源见 research |
| 长期 Agent 评测资产、物化方法和实验协议放在哪里 | [`../evals/`](../evals/README.md) | 与产品测试和 change unit 分离；候选仓不包含控制资产 |

## 文档状态

| 状态 | 位置 | 如何使用 |
|---|---|---|
| Current | `SPEC.md`、`docs/specs/`、现行开发规范与操作手册 | 描述当前仍成立的架构、行为和工作方式 |
| Active / Proposed | `docs/changes/<unit>/` | 描述正在讨论、设计或实施的目标状态；完成前不能覆盖 current |
| Completed history | `docs/changes/archive/<unit>/` | 解释已完成变更的需求、设计、实施与验收过程 |
| Retired | `docs/archive/` | 保存已被 current 文档取代的独立旧文档 |
| Research snapshot | `docs/research/` | 提供特定时间和基线下的研究证据 |
| Local / runtime | 本机配置、日志、PID、数据库、截图和临时运行目录 | 只服务当前机器或单次运行，不作为仓库长期规范 |

## 冲突怎么处理

1. 先确认问题属于跨包架构、单包行为、开发流程、运行操作还是历史解释，再读取该问题对应的权威位置。
2. 活动 change unit 描述未来目标。只有实现、验证并完成 delta-spec 归并后，`docs/specs/` 才成为新的 current。
3. 归档和研究材料只用于解释历史或提供证据，不能覆盖 current 文档。
4. current 文档与代码、测试或真实运行结果不一致时，把它视为 drift：查清预期和实现后修正文档或代码，不能默认任选一方为准。

## 现有背景与历史材料

| 位置 | 当前作用 |
|---|---|
| [`product/`](product/README.md) | 产品定位与稳定体验原则；原始需求稿和蓝图从该入口进入 archive |
| [`archive/migration-plans/`](archive/migration-plans/README.md) | 已实施迁移的历史计划；current 用户流行为见 IM specs |
| [`archive/audits/`](archive/audits/README.md) | 已结束的 drift 审计；可复现问题应重新进入 active work |
| [`archive/implementation-narratives/`](archive/implementation-narratives/README.md) | 已退役实现叙事；current 执行边界从 Gateway runtime spec 读取 |
| [`research/comparisons/`](research/comparisons/README.md) | 外部实现比较快照；current 结论仍需回到代码和 specs 核实 |
| [`research/brainstorms/`](research/brainstorms/README.md) | 脑暴与阶段性方案材料 |
| [`research/architecture-reviews/`](research/architecture-reviews/README.md) | 带 commit 和 working-tree 状态的架构审查快照 |
| [`research/studies/`](research/studies/README.md) | 带来源记录与结论文章的主体研究包 |
| [PA 主动性与内部协调评测基准调研](research/studies/pa-proactivity-and-coordination-benchmarks-2026-11-28/README.md) | HALO、ClawArena-Team、MS-Eval、Collaborative Intelligence 等开源评测核验与 PA 协调/主动防打扰评测设计 |
| [MemPABench 交互偏好记忆基准拆解](research/studies/mempabench-interaction-preferences-2026-11-28/README.md) | 14 维交互偏好评测、四条核心实验发现（检索失灵、文件记忆跨场景串味与知行鸿沟）及 Nano 吸收取舍 |
| [Linger 记忆架构、公关叙事与内部评测拆解](research/studies/linger-memory-and-evaluation-2026-11-27/README.md) | Linger 通稿宣传与源码对账、三层记忆保缓存设计及浓缩生命周期/多路消融评测参考 |
| [PA Context 来源与微信获取边界](research/studies/personal-agent-context-sources-2026-11-26/README.md) | Linger、Muse、Instinct、Persona 的用户 Context 渠道对比与微信获取风控边界实证 |
| [Intelligent UI 开源选型](research/studies/intelligent-ui-open-source-2026-10-19/README.md) | feat-617 通用交互回复的选型证据、边界与实施验收入口 |
| [2026-09-13 Skills 精简审计](research/studies/skills-gpt6-audit-2026-09-13/README.md) | Skill 触发、渐进披露与约束保留的改写记录 |
| [`archive/`](archive/README.md) | 已退役独立文档和旧开发记录的索引 |

旧 TDD control-tower 的 `LOGBOOK/ROADMAP/TASKS/PROGRESS/ACCEPTANCE` 已停止写入并整体迁入 [`archive/legacy-development-records/`](archive/legacy-development-records/README.md)。新 change 的状态、过程和证据只写入 `docs/changes/<unit>/`；旧记录只用于历史取证，不能据其中的状态或更新时间推断当前工作。

## 维护规则

- 新增长期文档时，在本文或对应子目录入口中增加链接和一句用途说明。
- 已有权威位置的事实，其他文档只保留必要摘要和链接，不复制完整正文。
- 移动或退役 current 文档时，同一变更内更新所有 live 入口。
- 变更完成时，把验证后的长期行为归并进 current 文档；change unit 随后冻结为历史。
- 文档中的命令优先指向仓库脚本，避免散文步骤与脚本形成两套流程。

退役的 Python Kernel/Coding CLI 契约见 [`archive/pre-dsh-581/`](archive/pre-dsh-581/README.md)。

累计五次自动拉黑与恢复通知的已验收变更见 [bugfix-678](changes/archive/bugfix-678-pa-permission-boundaries/incident.md)；当前行为以 [Gateway PA 契约](specs/gateway/personal-agent.md) 为准，归档不表示已部署。

原生轨迹补历史恢复初始上下文的已验收修复见 [bugfix-712](changes/archive/bugfix-712-trajectory-history-prepend/acceptance.md)，随 feat-711 的 PR #466 一起交付。

聊天回复 View Work 的已验收定位修复见 [bugfix-728](changes/archive/bugfix-728-view-work-wake/review.md)；当前完整列表与展开导航契约见 [Agent Work](specs/im/agent-work.md)。
