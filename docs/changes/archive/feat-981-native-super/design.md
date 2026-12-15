# feat-981: 按 Agent 选择执行架构
对应 [spec](spec.md)，基线 620d2f5fb。

## Changelog

- M1 实测后校正。Global 消息是通过工具读写的，旧引擎私有文本无法表达聊天背景，交接改用旧会话已摄入的收件与已确认回复。简化 PA 创建使用节点默认，完整设置可改，详见 [iOS](specs/im/ios-client.md) 与 IM delta。

## 现状分析

[当前架构](../../../../SPEC.md) 将 Global（含 PA）一级委派统一收口到 Worker。DSH global-mode.ts 同时承担公共 Inbox、派工提示和工具，capabilities.ts 禁止根使用原生子 Agent，child-role.ts 用深度判断 Worker。外部 cli-main-runtime.ts 在 global 下创建 workers 并禁用原生子 Agent。现有后台引擎继承节点策略，空策略也会派工，不能用空策略表示 Native。

## 架构总览

创建 / 编辑 → IM 配置候选与回执 → Node 准备与应用 → 当前主引擎。沿用 work_mode=global 的收件、身份、记忆、审批和投递。新增轴只选择协作方式，按 Agent 固定，绝不由任务复杂度决定。用户确认一个里程碑整体验收。

## 关键决策与接口数据流

1. product-contracts 的 execution_mode 为 native | super，运行时 executionMode。只在 Global/PA 生效，SingleThread 不发送且拒绝显式选择。IM agent_profiles 增列（含 db.ts 老表重建），旧值缺省等效 super，不批量重写。新建 Global/PA 在首次构造候选时缺省 native，含主人代建和初次引导。既有 profile、节点注册、旧操作回放缺失保持 super，编辑缺省继承已存值，重试复用候选。贯通配置输入、control/records、GET、草稿比较、版本冲突、创建工具、Node 落盘重启和生成的客户端契约。IM 和 Node 指纹对 super 缺省省略，对 native 纳入；无效值拒绝。能力目录与实际运行同步，旧节点不可把 Native 静默应用成 Super（依靠候选指纹核对并测拒绝路径）。
2. Native 保留既存 worker_policy，结构校验照常，跳过后台可用性与默认模型校验，含切主引擎时的自动裁剪。Super 恢复旧策略并要求用户修订不可用选项。主引擎目录和真实回复验证独立，未更换路由不额外调用验证模型。
3. apps/node/src/main.ts 的 prepare 在架构实际变化时先用现有 holdRecovery 暂停该助手收件派送，检查 store.threadDelegations.listActive、运行中/启动中 Worker、主会话及子执行。DSH session.handoff.snapshot 增加仅空闲条件，在 cancel 前检查 live 和队列，CLI recoverAgent 在 interruptMain 前检查 activeTurn、队列和 workers。包括未加载的持久事项，查不到状态拒绝；不因已结束的记录阻塞。持有至 apply 或 release，回查话题，拒绝返回 agent_busy 并区分忙碌与收回提示，不中止、不排队，释放后恢复旧路由。合并改引擎也走严格检查。
4. 同引擎切架构复用 handoffStore、rotateAgentSessions、历史绑定与定时重绑，区别于真实更换引擎的卸载和迁移。仅在配置确认生效后提交架构轮转，操作号幂等，失败沿用旧绑定和配置，未读按原 Inbox 恢复；不复用 CLI session id，不重复轮转或伪报切引擎。只交接近期业务背景，不复制旧系统指令或工具目录。普通改名不轮转。

### 中断与拒绝的边界

复用 ConfigurationOperations 的 pending receipt。在 prepare 持锁通过之后、persist 之前，把切换前主引擎、架构、原 global sessionId（无绑定为 null）随同一操作写进 receipt，保留至 applied。交接只依据旧会话 ID 在权限更新后从 Inbox 取最近三条已消费、非旁观且未撤权的用户文本与同目标已确认答复，各条最多 320 字，随来源标记一次性交接，不写入操作回执。仅保存架构变化所需数据，不改 IM 候选指纹。重启从 pending 恢复该 Agent 派送暂停，先于自动唤醒、定时任务和旧绑定激活。若指纹仍为旧值重新检查忙碌，若已是目标则继续同一操作，不再用新配置当 previous。

runtime.apply 确认后，在保持暂停期间比较当前绑定与记录中的旧 ID。相同才用 store.rotateAgentSessions 的事务轮转，原本无绑定无需轮转；已轮转则直接用当前绑定补齐幂等的 scheduler 绑定和待消费交接。应用成功写回后才恢复消息，切架构兼换引擎只走一次该分支。明确拒绝在 persist 前释放并保留旧配置，persist 后断线或异常显示待确认，沿用原操作恢复，不谎报回滚、不接受并行切换。测试注入 persist 后、轮转后两处中断，覆盖同/跨引擎，检查新会话唯一、旧消息未重复、首次请求无旧系统工具。

## 模型上下文与权限

- Consumer 与生命周期：按根配置在创建、恢复和切换后的首轮装配。Super 维持现有固定前缀、动态 runtime 目录、read_worker、直交与内部通信。Native 移除派工段、目录、工具注册及执行入口，包括工具说明、PA 限制文案里的失效工具名和随包指引。保持现有主 Agent 对外回复要求。不要提示何时拆分、并发数或子任务格式。
- DSH 只对 Native 根解除 Global 特有的 subagent/list_agents/interrupt_agent 禁用，保留引擎默认、用户工具禁用与原生通信字段。原生 child 不按深度判为 Worker，不注入 Worker 回报或直交能力，仍走内部身份、审批和工具裁剪。检查子执行恢复、轨迹与历史 Work 读取。
- CLI 按配置控制 cli-main-runtime、驱动 prohibitNativeSubagents、MCP host-gateway 和 prompt；Native 不提供 workers，拒绝旧工具调用。沿用各引擎默认，不强开功能，验证探针、Dreaming 和 Super 限制不变。Codex、Claude、Antigravity、自定义 ACP 原生执行共享该助手现有的审批、用户身份和来源上限。按用户决定，不因无法辨别子身份禁用原生协作，不新增硬隔离。无子能力直接执行。
- 两类 Native 根在公开回复规则处追加同一条提醒：“If you use native subagents, tell them to report results only to you and never send messages to users or chats. You are responsible for all public replies.” 仅约束发言，不教拆分。外部 CLI 子调用可能继承同一 MCP，提醒不能保证拦截；现有 DSH 子身份工具限制、CLI 来源和审批不放宽。真实模型检查根请求和一次明确要求找帮手的受控对话，观察是否仅主 Agent 回复，不能以单次观察宣称强隔离。
- 同步 nano-agent-creation、nano-ongoing-work、nanoassistant-docs 和个人助手代建参数/确认摘要。说明书可解释两种架构，任务指引按当前能力生效。检验实际请求、工具发现、首轮/恢复与真实模型交付，不只断言静态字符串。

## 前端原型

[交互原型](prototype.html)。基线检查本机 output/feat578/current-web-agent-600.png 仅能说明旧版设置分组。当前布局依据 agent-create-page.tsx 的 AgentModelField、agent-detail-page.tsx 和 global.css，沿用白底、紫色选择和原 WorkerPolicyField，当前 620d2f5fb 真实创建页截图见本机 output/feat981/before2.png，后台摘要位于模型及推理强度之后、工作区之前，同位置插入架构选择。iOS 使用 AgentCreateView 和 AgentConfigView 原生单选、questionmark.circle 与可滚动 sheet，动态字号允许换行。中英文本与屏幕阅读顺序一致，焦点返回问号。

参考 [LangGraph 分层团队](https://www.langchain.com/blog/langgraph-multi-agent-workflows) 的层级差异和 [Amazon Science 图 1](https://cdn.amazon.science/bc/1e/1202475d44a6842a065dd4adf9b9/towards-effective-genai-multi-agent-collaboration-design-and-evaluation-for-enterprise-applications.pdf#page=2) 的分支表达。两图统一用整理周报与排查故障，任务所在节点表示负责人，虚线与文字表示按需，避免误读为固定人数或性能档位。Chrome 320/390/671/1000 × 840 走查无横向溢出，切换 Super、打开、Esc 关闭保留选项。仅 Web 原型。

|区域|约束|入口与状态|退出|
|---|---|---|---|
|执行架构与圆形问号|must-match|创建/编辑，主引擎后、后台配置前，双模式|M1 对照选择、提示与显隐|
|双图|must-match|上述宽度，宽并排窄纵排，关闭无副作用|M1 实拍与键盘、触摸操作|
|尺寸与换行|may-adapt|系统字体、原生 sheet|信息完整|
|示例主引擎|out-of-scope|保留真实选择器|不更换主引擎|

## 五端对齐矩阵

|平台|处置方式|验证投影|
|---|---|---|
|Web|native-sync|创建、编辑、问号、拒绝与重试|
|Desktop (macOS)|shared|共享 WebView，核对弹窗与焦点|
|Desktop (Windows)|shared|共享 WebView，键盘和窄窗|
|iOS|native-sync|SwiftUI 创建、设置、图示、保存与回读|
|Node (macOS / Windows / Linux)|shared|共享配置与两个后端，按实际引擎验证|

## 契约层增量 (delta-spec)

[IM](specs/im/agents-nodes.md) 与 [Gateway](specs/gateway/agent-capabilities.md) 与 [外部主引擎](specs/gateway/global-agent.md)。归并时同步 SPEC.md 外部主引擎禁令限定 Super，global-agent、个人助手、iOS 和 Work 的 Worker 条款限定相应模式，保留历史可见性。

## 风险与回退

错误默认值会改变旧行为，需旧库和回执重放。旧 prompt 泄漏用双向切换验证。无一次性部署脚本。回退前将 Native 在空闲时切回 Super 并核验，保留历史和新增列。

## 本次审查安排

独立 change-code-review 覆盖全量 Scenario、契约和切换竞争。agent-context-review 检查真实模型首轮、工具、原生子调用与 PA 权限。product-journey-review 与 frontend-experience-review 共享隔离栈，检查图意、配置到回复和恢复。原始证据按版本放在 worktree 的 output/feat981 下，不入库。录制 Web 1280 和手机窄屏、iOS 模拟器创建、问号、保存、忙碌拒绝及恢复，前后截图同状态，区分模拟与真实引擎。

## Runbook for Reviewer

按 docs/development/worktree-runtime.md 用 scripts/e2e-up.sh、e2e-down.sh，独立端口、身份、配置、数据和 workspace，检查 IM 健康与节点在线。Node 24.22.1 与 pnpm 11.7.0、Chrome 已查，模型凭据和模拟器在开跑前核验，缺少的真实证据记 inconclusive。新建 Native 发起实际调查并跟进，核对出站上下文和回复。Super 创建直交并尝试切换，核查未中断，收回后切换、重启、回切。DSH 与可用 CLI 分开，受控驱动覆盖其余协议、失败重放、普通编辑、无子能力与并发；不以桩替代实测。按 iOS journey runbook 验证原生入口，回收临时资源。

## Milestones

|ID|标题|依赖|并行组|范围|退出标准|
|---|---|---|---|---|---|
|M1|Native 与 Super|无|单组|product-contracts、IM、Node、PA、DSH、CLI、Web、iOS、随包文档与测试|[reviewer] 全部场景含两项 must-match、真实执行与切换恢复通过。[worker] 两端截图与原型对照、旧库和指纹、运行时、权限测试、真实旅程录屏和脱敏请求可复查。|
