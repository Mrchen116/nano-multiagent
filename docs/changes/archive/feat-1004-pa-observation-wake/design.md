# feat-1004 按主人近期发言合并 PA 观察唤醒

## Changelog

## 现状分析

以 04be80de6 为基线。[需求](spec.md)限定旁观聊天。IM PersonalAgents.sourceFacts 解析旁观身份和收件人，admitSource 复核权限。PA ingest 由 PersonalAssistant.source 取得可信事实，chatDelivery 把发给主人作为 high 的独立原因，InboxStore 持久化通知期限。主人本人向他人发言本身已是背景。Global 的观察场景引用 PA 契约。

## 架构总览

IM 在已有 pa.source.admit 成功路径判定近期发言，PA 只将这一事实用于观察提醒。复用既有 source 校验、Inbox 与定时器。以 IM 原始聊天为准，避免用未读队列推算导致已消费消息、补收和节点重启丢失历史。不依赖聊天界面、已读位置或模型分类。

## 关键决策

- 只对已准入、发给主人且 PA 为 observer 的普通来信查询。以当前消息存储时间为终点，主人在此前不足 600000 毫秒内有一条本人发言即活跃，恰满十分钟失效。同毫秒按入库顺序，排除未来及在当前消息之后写入的记录。按 conversation_id 匹配，忽略 thread_root_id。
- 按 sourceFacts 的可信本人定义限定发送者 user、主人 user_id 和外部来源绑定身份，排除代表主人发言。系统与任务通知不降级、不计入本人发言。对方是 user 或 agent 同等处理。复用 messages 中的发言历史，加适配会话、发送者与时间范围的索引，防止每次扫描聊天历史。
- 当前消息确实指向 PA 的路径、PA 参与会话、系统与任务、来源权限、命令与审核不变。只取消因发给主人产生的这一项即时优先级。主人发言刷新活动窗口，但不会续期此前消息的背景通知。没有后续唤醒时仍按首条背景到期。不存在一次性部署迁移。

## 接口与数据流

1. IM 在 pa.source.admit 成功结果增加可选布尔 owner_recently_active，更新 product-contracts 的 Gateway 结果定义。源事件提示不决定最终调度，无需多一次网络请求。旧 IM 缺字段沿用现有时机。
2. PersonalAssistant.source 用权威结果覆盖同名内部调度标志，缺失即不活跃，不信任来信自报。原 addressed_to_owner、delivery、attention 保持原义。chatDelivery 在传入 classifyChatDelivery 时仅屏蔽活跃观察的 addressedToOwner 优先条件。契约层通用规则不变。
3. 模型原来可能每条收到 Inbox 提醒，现在到首批期限或其他高优输入提前合并。未读即时可用，原聊天和各 Thread 的引用、来源角色、实际收件人与消费规则不变。仅通知时点变化，内部调度标志不投影到 Prompt、工具或 Skill。回收、重启、繁忙、去重与撤权复用既有路径。

## 五端对齐矩阵

| 平台 | 处置方式 | 验证投影 |
|---|---|---|
| Web | shared | 原聊天与话题入口，IM 来源和节点调度共用 |
| Desktop (macOS) | shared | 复用相同 IM 和 PA，无原生提醒协议变动 |
| Desktop (Windows) | shared | 同上 |
| iOS | platform-exempt | 仅 IM 到节点内部调度，无客户端协议、推送或交互变化 |
| Node (macOS / Windows / Linux) | shared | 共享 TypeScript 路由和持久化调度，macOS 运行，核对无平台分支 |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| M1 调度与上下文 | spec 全场景、身份及时间边界、模型看见的时机与可读性、跨包链路和 delta | change-code-review 实施后，agent-context-review 与 product-journey-review 设计及实施后 | 独立审查同一组合树、时钟回归、隔离 daily 真实聊天与节点调度、真实模型通知和读取记录；主 Agent 准备栈和证据，按需复验 |

无可见 UI、操作流程或公开消息节奏的规定性变化，只调整旁观 PA 内部启动时机。无原型或录屏，使用事件时间、持久化通知与真实模型轨迹核对看不见的唤醒。

## 契约层增量 (delta-spec)

[PA 唤醒条款](specs/gateway/personal-agent.md) 修改观察消息提醒时机。Global 沿用引用，IM 客户端无增量。

## 风险与回退

活跃时另一话题的普通来信也会合并，这是用户选择的粒度。来源事实仅改变调度，不能改变身份或授予权限。索引通过既有建库入口幂等创建，回退应用后不再使用此事实，已排定的提醒保留。

## Runbook for Reviewer

Node 24、pnpm frozen install，构建受影响包，跑 IM personal-agent、PA personal-attention 与相关回归，查 SQL 计划与十分钟边界。用 scripts/e2e-up.sh --profile daily --wt 指向独占临时目录，检查 ready、身份与模型。用合成主人从真实聊天入口与另一 Agent 交流，检查 PA 观察消息可读且无单独即时启动，直接私聊 PA 触发提前合并，检查实际通知、模型取回的内容及回复。以定向时钟测试补足到期、隔离、重放与撤权。审查结束后用 scripts/e2e-down.sh --wt 回收。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1 | 按聊天合并 PA 旁观提醒 | 无 | 单组 | IM、product-contracts、PA、测试和契约 | [reviewer] 四项用户场景、上下文与交付链路无遗漏；[worker] 可信查询与索引、时间边界、保留即时通道、到期和真实合并证据 |
