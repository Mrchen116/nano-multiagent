# bugfix-953 · Agent 创建与配置一致性技术方案

> 对齐 incident.md，基线 de596407

## Changelog

2026-12-13，在原单元补充 M2-signatures，按新决定取代首轮限制，不新增配置或迁移。

## 现状分析

- 涉及范围见 incident.md。IM 的 agent-creation 统一接收手动、代建和克隆，personal-agent 单独创建绑定。NodeConfiguration.resolve 在写工作区前解析运行时，但缺失外部目录时会放行。
- 既有约束沿用 IM → product-contracts、Node 与 PA 的正式边界。复用节点能力目录、连接代际、配置操作收据、审批锁、签名后台任务、Web 的运行时切换清理及 useSoloWorkspaceState。保留个人助手授权、原消息和配置版本校验。
- 相关历史为 feat-925 的代管、feat-929 的团队托管和 refactor-947 的 Preview 集成。面向首发，无旧版迁移。

## 关键决策与接口数据流

1. 在 product-contracts/worker-runtimes 用纯选择规则共享目录判断。API 通过目录模型名匹配显式模型或平台默认，缺少有效默认而有可用模型时选具体模型；外部只认 ready_for_main，含无模型列表但握手成功的 ACP。默认优先 API，再按节点目录顺序。明确指定失效就拒绝。仅推荐和新写入依赖目录，不改变恢复指纹或已受理操作。普通新建、首次 PA 及 PA 切换主引擎在 IM 读取目标节点能力并校验，再提交操作；保留原请求来源与节点归属检查，异步后重验权限。Node 以本机配置、当前探测兜住目录过期，拒绝缺失或未就绪引擎。克隆沿用导入、映射、权限和个人助手禁令，保留源主引擎，不能降级。
2. PA 的 options.defaults.main_runtime 改为就绪值或 null，按该运行时生成 Feature 和工具闭包。无就绪项指导配置或主动换机。主 PA 通过现有 options → create/status 与 get → update 消费目录；切换清除未明确指定的旧模型与推理，保留锁、版本和权限。同步 DSH 工具字段、外部工具描述、创建/管理 Skill 和 nanoassistant-docs，说明审批只读和暂只建全局。核对真实模型看到的工具、Skill、选项、调用和结果。
3. 签名由 IM 在普通创建事务中决定默认，不依赖各客户端传参。普通全局助手全部主引擎都生成，单线程只手填，不能把简述作为手写签名。显式 manual 才取对应输入，保留手动清空、迟到结果保护和 PA 排除。克隆不复制公开意图，保留 ROLE；PA 代建简述为私有，不将其建议为签名，说明手动提交方式。
4. Web 创建表单保留现有布局，按所选引擎阻止无效提交并就地提示恢复；首次 PA 的宿主流程与精简态分离，团队化后显示已有范围控件，精简时隐藏并私有。保留用户显式选择和待恢复绑定。无新视觉方案，无需原型。

## 五端对齐矩阵

| 平台名称 | 处置方式 | 验证投影 |
|---|---|---|
| Web | shared | 首次 PA、手动创建、换机、权限与无引擎反馈 |
| Desktop (macOS) | shared | 同一 Web 页面，模拟桌面宿主上下文与团队状态 |
| Desktop (Windows) | shared | 同一 Web 入口，无宿主协议变更 |
| iOS | platform-exempt | 原生界面由并行 955 承接，复用现有客户端字段和签名意图，服务端统一校验 |
| Node (macOS / Windows / Linux) | shared | 共用配置校验、克隆与签名链路，受控目录和临时工作区 |

## 本次审查安排

| 审查编组 | 必须回答的问题 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| A | 能否按目标能力安全创建和代管，签名与范围是否一致 | change-code-review、agent-context-review、product-journey-review、frontend-experience-review，设计与实施后 | 独立审查同一 diff、真实 IM 配受控节点矩阵与授权反例、实际 Web 表单截图和录屏、daily 真实 IM + Node + 模型从 PA 私聊观察工具和落盘。共享本工作树 .e2e-953 与 daily 原始轨迹，交接实际路径 |

关键旅程录屏覆盖浏览器 1440×900 普通创建换机和首次 PA，前后同状态截图对照。聊天以真实模型调用与 UI 观察为证。

## 契约层增量 (delta-spec)

- IM 见 specs/im/agents-nodes.md。specs/im/personal-agent.md 限定跨引擎切换例外，同引擎局部更新不重置。个人助手范围、审批和单线程沿用现行保证。
- gateway/personal-agent、agent-capabilities 无新增协议，继续沿用根 PA 授权与引擎就绪定义，工具补全实际字段。

## 风险与回退

切机和异步目录过期由当前连接、授权重验与节点实际配置校验约束。保留幂等恢复。可回退本单提交，不重写用户数据。

## 一次性部署迁移

无。

## Runbook for Reviewer

在本工作树使用 Node 24.22.1、项目 Python venv 和 Playwright Chromium。pnpm build、npm --prefix src/IM/frontend run build 后使用下表。先核验本机测试模型入口和 .e2e-ports.env，不接触生产。

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| IM / Web / Node | ./scripts/e2e-down.sh --wt "$PWD" | ./scripts/e2e-up.sh --profile daily --wt "$PWD" | .e2e-ports.env 的 IM_URL 和 .e2e-daily.json 中 PA |

在 .e2e-953/browser.mjs 用未绑定 PA 的隔离账户，参考 .e2e-953/before/ 的基线截图。daily 已绑定 PA 供对话验收。从真实 Web 登录，查看新建、切机和无引擎反馈，桌面本机按精简与开启团队分别走首次 PA。通过隔离 PA 私聊请其用默认值创建私人助手并查改，核对真实模型轨迹、资料与签名。对不可依赖本机订阅的组合，用 Vitest 中真实 IM 处理器配受控节点核对配置派发、签名任务、无能力拒绝、越权和恢复；克隆使用 Node 临时双配置，将实际生成的 create_payload 交 IM 新建入口核对。收口前保持现场，之后回收。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1-consistency | 创建和代管 | 无 | A | IM、Node、product-contracts、DSH、PA、Web 和对应测试说明 | [reviewer] incident 全部场景，真实模型代建代管、页面反馈和权限边界可复核。[worker] 目录矩阵、克隆和签名、授权和恢复测试，构建、截图、录屏、模型轨迹、契约与归档检查。 |
| M2-signatures | 全主引擎签名 | M1 | A | IM、Node、CLI runtime、共享契约、PA 帮助与 Web | [reviewer] 确认的签名场景、真实输入与临时会话、界面和权限。 [worker] 各引擎契约、授权拒绝、过期处理、CLI 实测和截图录屏。 |

## M2 全引擎签名

- 原场景与确认的 Prompt 见 incident 末节。IM 从签名视图、创建事务、配置校验和心跳查询去掉运行时白名单，Web 新建及设置仅按普通全局资格显示 AI 控件。继续以签名行标识 auto/manual，省略时不改已有意图，换引擎不发布 description、不恢复手写或已清空的自动任务。保留单线程与 PA 边界。同步 PA 的 options、内置创建 Skill、帮助说明。无需 iOS 新字段。
- 复用角色摘要、generation、每节点忙碌锁、异步心跳、过期保护和失败策略。Node 仅以名字和已保存 ROLE 的 JSON 数据配合确认的原文，控制段说明输入只作数据。生成签名按 Unicode 字符数 1–30、单行、明显凭据做本地校验，IM 同样约束自动结果。手写仍 80。改名或 ROLE 变化触发，切引擎本身不重写签名，旧配置的在途结果不可发布。失败不打断聊天，不将工具、错误或过程当作签名。继续使用 node.agent.signature.request 和 configuration.signature，按 agentId、revision 和现行配置路由。
- 内置复用独立无工具 llm.stream。外部由 CliMainRuntime 验证资格与版本，使用原主引擎型号、原生登录和已有自定义 ACP 启动配置。每次独立进程与空临时 cwd，不带 Agent Home、聊天线程、Nano 插件/工具/记忆、宿主授权或产品会话。角色只走 stdin，不上 argv。进程限制在 50 秒内，清理子进程和临时目录。保持正常主会话与 Worker 执行不变。
- Claude 以 safe-mode 代替跳过登录的 bare，保留原生认证，显式关闭 tools、MCP、slash、自动记忆和会话保存，禁止权限自动通过。Codex 使用 exec 临时 JSON 流，跳过用户规则和配置、关闭记忆与可禁用工具、只读工作区、拒绝工具事件。核对实际出站内容中无个人指令与资料。两者取明确完成的最终文本，不拿诊断作答。Antigravity 以独立 acp 进程禁用默认定制，不走普通主引擎的 auto 模式。自定义 ACP 复用既有命令、参数和引擎环境，以 CliProcess 执行最小 initialize → session/new → 按需选模型 → session/prompt。空 MCP、不提供文件和终端能力，权限请求拒绝，任何工具调用均丢弃结果并收尾。无通用能力关闭外部程序内部工具时，按用户决定以提示约束并拒绝可观察请求，不能保证第三方程序内部行为。普通 Worker 驱动含自动模式、授权、会话复用和无文本时的过程摘要，签名不直接走该循环。
- 沿用已公开的 Node 与 IM 字段，不将模型生成限制套在用户手写编辑上。选用已有接口，不额外引入审核模型或用户设置。仅测试环境可用离线推理与本机协议夹具。

### M2 审查与 Runbook

延续同组独立审查。change-code-review 核对权限与运行时分区、驱动、迟到结果、签名意图及 delta。agent-context-review 验证真实出站内容、纯数据边界和工具拒绝。product-journey-review、frontend-experience-review 检查实际表单、主模型生成、手写与清空。M2 同状态截图和 1440×900 录屏覆盖 Web 新建与设置的外部引擎签名。

本工作树 .e2e-953/signatures/ 留存基线 UI、真实 CLI help、协议与会话原始记录，按本轮实际脚本交接。使用临时 HOME、临时凭据和虚构 ROLE，对 Codex / Claude 的真实安装程序接入隔离回环协议，检查出站模型请求与工具拒绝。订阅分支以无 API Key 的模拟认证凭据验证。Antigravity 测真实协议启动与未登录路径，自定义 ACP 用独立子进程验证。以本地非生产真实模型验证 Prompt 对签名任务的实际结果，配合 IM、Node 处理器和真实 Web。禁止复用本机正式账号与私人配置，不能实调的具体引擎单列限制。浏览器和本地回环由验收脚本启动并在用后关闭，保留记录至独立审查完成。M1 的 daily 运行记录不充当 M2 生成证据。

## M3 个人助手创建与设置隐私提示

- 决定与范围见 incident 末节。审查同组独立设计与实施审查。影响面仅 Web 与 Desktop 共享内容，复用五端矩阵，Host、权限、引擎、API、统计、原生界面与 Agent 上下文均不改。IM auth-tenancy 权限矩阵与 packages/personal-assistant/src/personal-assistant.ts 的 selfGoverned 表明，外部主引擎没有额外的入站与外发检查。私有助手不能直接对同事发言，仍能向自己名下团队公开或项目级助手转发。不得暗示内置能消除所有风险。
- 一个共享的 PA 提示组件，按实际范围渲染中英正文和原生可键盘展开的问号详情。团队公开说明「助手回复同事前，Crewden 不会额外检查回复中是否包含私人信息。建议使用内置引擎（LLM API）获得这项保护。」私有含精简态说明「建议使用内置引擎（LLM API），协作时可多一道隐私检查。使用外部引擎时，请留意转发给你其他助手的内容。」在详情中讲清原权限、私有内部转发、外来消息及 API 可选。轻量内联，不另行要求同意，已确认内置及普通助手无此提示。
- 命名页使用有效引擎与提交范围。范围选择器隐藏时仍独立呈现，开启团队时保持选项及用户选择。设置页使用当前编辑值，精简态只保留提示。已有本机引擎可用时不再常驻未选内置 CLI 的安装/登录引导，保留就绪和不可选状态、真实失效与 ACP 恢复动作。切换、权限及请求逻辑不动。
- 正常未绑定的聊天入口进入 onboarding。聊天恢复弹窗、其无绑定表单和引导重新准备也要覆盖。状态中 creation.main_runtime 可选，IM 无已提交 profile 时 binding.main_runtime 可能只是 dsh 占位，不能当作内置确认。对已知外部创建或绑定直接展示；缺少明确引擎时复用所选电脑的 setup status 与 selectMainRuntime 预判，重试不能拿错节点或覆盖原选择。未知时用「如果使用外部引擎」条件说明，避免把未确认的选择说成事实。已知内置时不显示。只读展示不改变可提交性或重试键，不加中间步骤。
- 交付验证用本工作树隔离端口、真实 IM、受控节点目录与回执，临时数据库、合成身份，Desktop 宿主用上下文模拟。原版 4f0eb6169 的 Web 已保留在 .e2e-953/privacy/baseline。用 Chromium 验证引导单人、团队、内置、外部、改私有、打开详情、恢复弹窗和编辑，提供同状态前后图与录屏。Vitest 补充多引擎、中英文、状态切换、提交与不可用反例。主要审查问题为文案事实、可见性与不影响原逻辑，使用 change-code-review、frontend-experience-review、product-journey-review（创建前的表单与配置回执，无新模型行为）和 corrected-delta，原始证据在 .e2e-953/privacy/。

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M3-privacy | 个人助手隐私提示 | M2 | A | Web 与桌面共享页面、中英文文案 | [worker] 实际页面与受控回执、测试、构建、归档检查。[reviewer] 覆盖新增场景、权限事实与契约对照，无新增权限或强制确认。 |
