# gateway/spec.md (delta for feat-932)

## MODIFIED Purpose

`personal_assistant`(Node Gateway)是个人助手产品的**常驻进程节点网关**:把外部 IM / 内置 Web IM 的入站消息路由到正确的 Agent、通过产品 RuntimePort 按 Agent 配置接入由 Node 管理的 DSH 子进程（默认 `main_runtime = "dsh"`）或由 Node 进程内 `@nano/cli-runtime` 编排的本机外部 CLI 主运行引擎子进程（`codex` / `claude` / `antigravity`）、按工作模式处理结果投递,由 PA 管理 Heartbeat 策略并接入 Node 权威共享宿主持久 Cron 调度、与可选的中心 IM 服务做配置同步与状态上报。它运行在用户机器上,通常在 NAT 后面。

它对外承担的可观察职责:① 终端用户在任一通道发消息能被正确的 Agent 接受，single_thread 的回复回到原通道原目标，全局 Agent 自主摄取 Inbox 并显式选择发言目标; ② 群聊按各 Agent 配置与命令寻址规则触发;③ 运维者用启停命令把它当后台服务管理（含无任何 LLM API 配置时的纯本机外部 CLI 节点启动与就绪）; ④ IM 服务在线时它主动连出、注册节点、周期心跳、同步配置、中继 Web IM 消息;⑤ IM 离线时按模式保持本地自治，显式投递的可用性以目标链路为准;⑥ 进程重启后会话映射自动恢复,Heartbeat 错过周期不补跑；Cron 使用共享宿主持久调度并按一次性/周期语义及跨主运行引擎热切换后的最新活跃会话恢复。

**显式不负责**：不实现 Agent Loop、不直接执行模型/工具、不代管原生执行日志；这些分别由 DSH 运行时或用户本机已安装的外部 CLI 原生执行循环负责。IM 拥有账号、私人/公司空间与聊天。Node 管理运行时子进程与分区路由；PA 通过产品 RuntimePort 接入，只有 `packages/dsh-integration` 使用公开 DSH exports，外部 CLI 主运行引擎仅由零 DSH 依赖的 `packages/cli-runtime` 承载。旧 Coding CLI 已退役，边界见 [SPEC](../../../../../SPEC.md)。

## MODIFIED Canonical Areas

| Area | Covers | Requirements |
|---|---|---|
| [Global Agent](../../../../specs/gateway/global-agent.md) | 跨聊天主上下文、Inbox 消费、聊天搜索与回查、成员查询、完整事项单一执行者、受支持话题可选直交一级 Worker 协作与确定性护栏、跨运行时 Worker 动态引擎与模型选择及越权拒绝边界、统一只读观测与克制读取、日常直接处理、主会话协调交付、纯对外显式发送、目标群及私聊复核与控制命令、任务过程沟通与内部收尾、岗位两阶段主动筹划与原会话低噪触达、主 Agent 专属产品聊天工具、全局运行健康态上报与协作对端不可用及失败反馈、以及外部 CLI 主 Agent 的统一产品工具面/宿主安全门禁/原生子代理禁令/差异化缓冲/15 分钟休眠自愈与限流未登录健康联动 | 29 |
| [Service Lifecycle](../../../../specs/gateway/service-lifecycle.md) | 同源安装与空节点设置、零 LLM API 启动与 `dormant` 懒启动 DSH 分区及零 DSH 模型目录、主动更新和回退、Desktop 单实例接管与环境复用、节点启停、独立 Agent 停用、永久删除（含外部 CLI 与混合历史 Agent 清理边界）与只读管理、macOS 登录自启与异常恢复、IM WS、reconnect/ack、auto-bind、默认本机 home/workspace、cache warning | 20 |
| [Agent Capabilities](../../../../specs/gateway/agent-capabilities.md) | 模型与运行配置、每个主 Agent 可选 DSH 或本机外部 CLI 主运行引擎（含三家零 Token 认证探针、零 DSH 能力检查、按会话隔离多会话热切换与权威凭据/动态 MCP 延续）、节点多引擎开放与零 Token 动态模型发现缓存、在线节点免重启热更新执行引擎与审批模型、Global/PA 执行引擎与单引擎模型策略、Feature 与工具选择（含全局模式主动筹划、宿主浏览器/桌面控制与全模式根固定通用凭据/动态 MCP 能力）、Skill（含 PA 根会话专属轻量国内生活生态目录 `nano-pa-ecosystem`）和插件、委派、上下文与分层主动性记忆校准、统一凌晨 Dreaming（含外部 CLI 沙箱版 Dreaming）及模型调用恢复 | 75 |
| [Heartbeat and Cron](../../../../specs/gateway/heartbeat-cron.md) | 心跳启停、外部 CLI 异常健康态下后台周期唤醒暂停与恢复、跨主运行引擎共享权威宿主定时工具（含存量 DSH 自动幂等导入）与有效安排、错过触发后的恢复及主会话归属 | 5 |
| [Personal Agent](../../../../specs/gateway/personal-agent.md) | 可信主人与参与关系、团队公开下唯一主人委托与非主人三分流边界、双身份历史、观察背景批次、平时轻量记账与夜间深度筹划及实质早报、来源限制与对外披露及零隐私礼貌回复边界（含外部 CLI PA 跳过独立 LLM 审核并直接快速准入 Inbox、保留确定性宿主边界与两档/跨档转发风险提示）、代表用户发送与原委托延续、消息级准入、主PA安全处置、冻结图片与任务卡审核、按主人明确要求聊天创建与查看/修改名下其他独立 Agent、收件来源原会话链接与汇报克制附链；通用能力复用 Global | 23 |
