# feat-1003 同一话题的持续直连和显式恢复

## Changelog

## 现状分析

基线 423fd0205。沿用 [feat-907](../archive/feat-907-thread-delegated-workers/design.md) 的单话题、Super、一级 Worker 边界和 [spec](spec.md) 的两项目标。现有主会话可接续执行者，但 DSH 根的 global-mode.ts 拒绝 send 带目标，外部 CLI 根的 cli-workers.ts 则忽略目标。Worker 的 thread_handback 同时用于 done 与 waiting，均已释放控制权。回合结束本身可保留直连。

## 架构总览

统一复用主 Agent 的 delegate_worker 与 PA 已有 thread_delegation.bind。仅在 send 携带 thread_target 时显式申请恢复，必填原 worker_id 和本次指令（DSH 根 message，外部 CLI 根 prompt）。不携带目标的 send 不改变路由。保持 Global 私聊/群话题、PA 仅主人私聊范围。无需增加顶层工具、前端状态或定时器。

## 关键决策

1. Consumer 为两类主 Agent 和一级 Worker。主 Agent 结合事项连续性与直接沟通需要选择恢复；把已读的新材料和限制带给原执行者。Worker 判断下一轮是否仍由自己直接承接更合适，适合就结束回合静待，适合归还时才交还。统一更新 global-mode、manager、CLI 主提示/工具说明、共享 report-bridge、nano-ongoing-work 与 nanoassistant-docs。保持静态指引简短，不内置业务场景映射、关键词或强制等主人确认。停词、收回、失权与超时等确定性护栏优先。
2. PA 持有跨会话路由事实。product-contracts 的 bind 增加可选 rebind: true，只有宿主续派发送；短引用经 ToolReferences 解析，查 thread_delegations 中当前 Agent 与原 Worker 的最近记录，必须为同一规范目标、已交还（handback）。主动停止、撤权及故障释放均不自动恢复。首次绑定不受影响。复用既有当前准入、PA 身份、群关注与 IM 根消息/写权限校验。异步 thread_follow 返回后再查未读与独占，和写入之间无等待；每次新绑定重置进度、兜底名额，不重投历史。失败释放可重试的恢复尝试保留原合法交还资格。
3. 只在同一根拥有的、已结束本轮且可恢复的原执行者上切换。拒绝忙碌、已活跃、缺失、空目标、错误身份或历史不符；返回可操作原因，不静默退为普通续派，不启动替身。新绑定沿用原模型会话和历史，按本次派发重新计算审批上下文，不把历史消息或转述提升为授权。已交还或切换后旧工具不能继续写。保持普通后台续派的已有行为。

## 接口与数据流

- DSH 根：global-mode.ts 传递目标，LocalWorkers.control 在现有根串行队列内复用 start 的绑定与 classifyDispatchTurn。更新存储、短目标、threadTargets 和冻结本轮派工，再发送一次指令。DSH 通过原 child 恢复；agent-config.refreshTools 配合拆出的作用域工具注册器，在活跃一级 Worker 动态增删四工具，提示词按当前持有关系选择；冷恢复仍经 attachAgent。避免重复注册提示段，普通子级及 fork 不继承直交能力。
- 外部 Worker 在 DSH 根下沿用 activate 与原 sessionId，切换前关闭闲置旧桥，重新挂载 nano-thread、更新权限与审批上下文。外部 CLI 根经 host-gateway → LocalCliWorkers.delegate，复用现有存活的同一 CLI driver 与已挂载原话题工具桥，交还后清空活动标记并在桥上校验，未激活时工具拒绝；恢复成功再启用。无存活句柄明确拒绝。根侧更新 send 描述、回调和 read_worker 可见状态。校验 bind 回包，工具返回仅展示短目标。串行保护同 Worker 切换，避免重复投递。保留现有引擎选择、工具审批和来源校验。
- 成功返回原 Worker 和已恢复的目标，受理不等于公开回复。交还即时撤销工具使用权，保留原 Worker 的续派能力。发送/恢复失败时清本次本地绑定，借现有 undelegate 释放本次路由、回放未答消息；失败回滚仅针对本次新绑定，不能清除已有持有者。进程异常/重启沿既有回收路径，不静默恢复。普通 turn_end、原话题直投和显式停止复用原机制。

### 两条主引擎路径的边界与失败处理

- [feat-932 Q2](../archive/feat-932-cli-main-agent-runtimes/spec.md#L45) 明确外部 CLI 根不挂 Nano 独立 LLM 工具审批分类器。DSH 根下所有 Worker 继续通过 NanoApproval.reviewThreadReply 按真实话题证据与当次派工审核，关闭审核时非本人直交拒发。独立 CLI 根当前缺失该审查器，不能将自律等同于通过分类。新增重绑在 PA bind 阶段先用 messageContext 核实本人私聊；该分支若需要独立出站审查而宿主无法提供，明确拒绝重绑，由主 Agent 持续接手，避免授予无法安全使用的权限。保留现有显式跳过审批策略，未查明身份时不得按本人豁免。不改已有首次派发权限策略。原有 CLI 根非本人首次派发缺独立审核另行记录。本次不在 CLI 中引入 DSH 或额外分类器。
- CLI 根 MCP 增加 undelegate，stop/undelegate 由 LocalCliWorkers 显式调用 PA undelegate，清本地活动目标后 stop 才停 driver。Worker 自交还后由本地桥清标记并回传一次摘要，已交还回合结束不重复回调，普通持有时正常结束静默。PA 发起的 stop/release 只做本地清理。CLI driver 异常结束或异步发送失败经 cli-main-runtime.emit('worker.thread.terminated') 携带规范目标和身份，PA 匹配仍活跃绑定后按现有路径释放，已释放时跳过。验证根接管可回复、未答只回流一次及普通后台分支保持可用。
- 新增内部结束原因 rebind_failed（复用 undelegate 的 reason），仅申请成功而续派尚未成功时用于补偿。查询最近历史时跳过该类失败，真实 undelegate/停词/失权等终止不得穿透；同一根的并发恢复串行或互斥，撤回仅命中对应 Worker 的本次活动记录。覆盖失败后重试和主动收回后拒绝。
- 补验 CLI 根本人私聊、无审核器非主人拒绝、DSH 根非主人关闭及开启审核、停止/异常回收、重复交还与失败重试。适用范围明确到主引擎，外部 Worker 由 DSH 根托管时不触发 CLI 根限制。

## 五端对齐矩阵

| 平台 | 处置方式 | 验证投影 |
|---|---|---|
| Web | shared | 既有话题多轮、交还、恢复与工作记录 |
| Desktop (macOS) | shared | 同 Web，沿用聊天及轨迹 |
| Desktop (Windows) | shared | 同 Web，沿用聊天及轨迹 |
| iOS | platform-exempt | 无 IM 客户端协议或交互变化，沿用原话题 |
| Node (macOS / Windows / Linux) | native-sync | 相同 TS 路由、运行时和工具契约，Air 实测并核对无平台分支 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 执行与上下文 | 两项需求、身份、原会话、工具生命周期、回滚、权限和契约一致性 | change-code-review 实施后，agent-context-review 设计及实施后 | 对照两个主引擎入口、DSH 与 CLI 真实装配、负例测试，以及 daily 真实模型的提示、工具可见性、参数、回执与下一步；用版本和隔离 session 定位 |
| 使用旅程 | 连续性、恢复后再追问与交还、无抢答 | product-journey-review 实施后 | 同一 daily 真模型、Web 1440×900 录一条新能力旅程，不需前后对照。结合 IM 和 Work 区分接续与新派，页面无需原型 |

## 契约层增量 (delta-spec)

[Global](specs/gateway/global-agent.md) 修改原条款；PA 已引用该共同行为，权限范围和条目数不变。无需修改 IM 协议。

## 风险与回退

风险在交还后旧权限残留、模式切换失败和后续消息误投。以原根身份、PA 当前绑定、当次准入和失败回流共同约束。回退本 unit，沿既有冷启动释放绑定。无需一次性部署迁移。

## Runbook for Reviewer

- Node 24，pnpm install --frozen-lockfile，构建受影响包。先跑 thread-delegation 路由、schema、DSH/CLI 受控集成，再跑类型和文档检查。覆盖同话题恢复、旧指令和权限不复用、错误目标/未读/冲突/失败、恢复后再收回与普通续派。
- 按 docs/development/worktree-runtime.md 用 scripts/e2e-up.sh --profile daily --wt "$PWD" 起独占栈。按 .e2e-ports.env 的 IM_URL 登录，核对 ready、Super 和模型可用。主 Agent 准备现场后交接。用测试身份在 Web 话题请 Agent 派给内置 Worker 进行一项需分轮沟通的非研发任务，第一轮停在待补充，回复后完成并交还；同一话题发新材料要求原执行者直接接续，再追问，观察原 Worker 的轨迹、工具及交还。单独核对外部 Worker 与 CLI 根装配、拒绝和续派链路，区分真实模型观察与模拟驱动。真实模型失败保留阻塞证据，不用 mock 代替。
- 按 docs/development/journey-recording.md 录制，保存可复核路径，无生产数据。审查结束后 scripts/e2e-down.sh --wt "$PWD" 并按项目规则清理。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | 同一事项的直连接续 | 无 | 单组 | product-contracts、personal-assistant、dsh-integration、cli-runtime、内置 Skills、测试及契约 | [reviewer] spec 全部场景，真实用户可在原话题持续沟通并在交还后继续；[worker] 以上两主引擎分支、原会话和强制护栏测试，真实模型上下文、旅程录屏与回退证据 |
