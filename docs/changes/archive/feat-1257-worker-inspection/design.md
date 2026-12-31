# feat-1257 跨主引擎查看一级 Worker — 技术方案

## Changelog

## 现状分析

用户要求基于 #1049（f9e252024）交付一个面向 develop 的累计 PR。集成 08aa15476 后为 7ec885224。保留两边 warm-pool 的话题时序与授权测试。沿用 feat-817 的分层查看、feat-932 的外部主运行时和 perf-1231 的落盘。DSH inspector 独立于 Work 同步，外部 host-gateway 只给 worker_id，cli-worker-work 仅把消息写到子 Work 流，其他 detail 进入可确认的变更流。不能靠换描述恢复细节。

## 架构总览

参考 [T3 Code 多 provider 支持](https://github.com/pingdotgg/t3code#readme) 和[持久投影与有限事件回放](https://github.com/pingdotgg/t3code/blob/main/docs/internals/01_architecture.md)。按宿主已有的归一化事实建只读投影，模型用同一种方式查看 Codex 或 ACP Worker。无需读用户 CLI 私有目录或重启进程。借鉴原则，不假定上游有同名工具。

## 关键决策

- 共享零 DSH 依赖的 schema、参数解析、历史投影、预算、脱敏及分页实现，经 @nano/cli-runtime 公共导出。DSH 仅保留原生会话观察、绑定检查和存储适配，CLI 只读本根账本。保留主引擎可派发范围，避免引入新的运行时依赖。
- 主动调用明确 action。外部旧调用无 action 时保留已发布的空参名单、仅 worker_id 详情及话题字段，走归属和脱敏检查，严格拒绝其他混搭。新 schema 不宣传旧形态。跨主引擎等价指各自拥有的一级工作，同名产品工具清点按角色、模式和功能开关相同的条件比较，另记待修差异，不改无关工具。

## 接口与数据流

- Consumer 为 Super Global / PA 根。list 按状态与游标过滤，summary 给进度、用量和错误，read 默认 messages，activity 增加工具摘要和受限输出，按 item_id + text_offset 续读。保留不轮询、只在需要时深读的约束。工具失败走现有宿主错误通道。Native 与子级保持不可见。
- Context Lifecycle 从驱动已清洗的消息、工具开始结束、父级交办、回报、终态生成有序稳定条目，避免把注入指导或推理当原话。按轮次及调用关联更新工具状态。SQLite 追加宿主私有有界历史（每 Worker 至多 400 项，单项最多 16000 字符），关联 Worker 清理，不改变 Work 序号和确认。复用现有元数据与结算，未知用量不补零。热、冷读取都先验证 root，再返回经凭据和图片过滤的内容，沿用 DSH 单页与单条预算。只保存必要可见事实，ACP 环境值在进入投影前清理。
- 旧库仅从已有消息、汇报、结算恢复有限视图，明确缺失，避免静默展示为完整历史。缺失或越权目标同样拒绝。只读不改变绑定，不新增唤醒/审批，输出是工作依据，不是用户授权。

## 本次审查安排

| 编组 | 问题 | 能力/阶段 | 证据 |
|---|---|---|---|
| 查看与集成 | S1–S4、累计提交与授权交集、模型能否查到实际执行依据、差异清单 | change-code-review、agent-context-review、product-journey-review / M1 | 双宿主测试、SQLite 重开、真实模型工具轨迹和 IM 回答。无新增用户操作界面，按事件核对，无界面录屏。 |

## 五端对齐矩阵

| 平台 | 处置 | 验证投影 |
|---|---|---|
| Web | shared | 现有 IM 文本追问和交付 |
| Desktop (macOS) | shared | 同一消息，未改原生宿主 |
| Desktop (Windows) | shared | 同一消息，未改原生宿主 |
| iOS | shared | 无新增 IM 协议与展示，沿用消息 |
| Node (macOS / Windows / Linux) | shared | 共用 TS 和 SQLite，核对路径、重启与进程生命周期 |

## 契约层增量 (delta-spec)

no spec delta。补齐 docs/specs/gateway/global-agent.md 已规定的分层读取和持久化，保持 agent-capabilities.md 的架构隔离。既有不完整历史按事实降级。

## 风险与回退

密钥、额外上下文、热冷漂移和保留上限为主要风险。检查投影、分页和旧调用。回退代码可忽略新增派生存储，无一次性数据迁移。

## Runbook for Reviewer

1. 在累计分支构建 cli-runtime 与 dsh-integration，运行 worker-inspection、cli-workers-persistence、warm-pool、宿主工具与契约测试，核对 S1–S4 与主引擎工具清单。验证列表空态、续读、缺失、权限、委派与常规交付未强制深读。
2. 用 evals/global_behavior 的隔离 IM/Node 启停机制，独立端口、账号与 workspace，真实 Codex 主模型委派合成任务，追问执行细节并核对 MCP 实参、回传与最终用户回答。DSH 对照共享定义及原生读测试，ACP 用协议夹具确认归一化和脱敏，不宣称实测所有供应商。证据位置随交接提供，审查结束清理进程与临时授权。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1-inspection | 查看能力和同名工具核查 | 无 | 串行 | 两个运行时与测试、核查记录 | [worker] 跑定向回归、构建与权限契约，记录同名差异。[reviewer] 按 Runbook 复核 S1–S4、模型上下文、最终交付及集成。 |
