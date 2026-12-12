# feat-939: Global 主运行引擎可靠性与故障恢复 — 技术方案

> 对齐: spec.md v1

## Changelog

## 现状分析

### 涉及范围

基线 preview/desktop-solo-all-phases d88e1b320。cli-main-runtime 的 drainAgent 循环等 activeTurnPromise，握手和 send 在 activeTurnDone 前，onEnd 读取可变 slot，结束先续排队再检查配置。drivers 只在有 active 时把 exit 变成终态，空闲死亡可留存句柄。ACP 初始化请求已有 60 秒确认期限，prompt 刻意无此期限。Node main 在配置准备与生效时读快照，DSH integration 快照与配置应用等 whenIdle，通用 session.cancel 会停 Worker 和工作流。Global projectRootPage 中断只处理已读项，普通失败只在没有已读项时查首条 wake。IM gateway 已按 active_retry_relay_id 更新，但生命周期取消未必再收到回执。以上解释风险，不推断现场原因。

### 既有约束

保持 DSH 公开接入与进程边界，复用 typed contracts。单独分支，不触及私聊状态行。保留后台工作与既有安全、审批、身份和生命周期隔离。无推荐强杀静默阈值。

### 可复用能力

沿用 ConfigurationOperations 同 Agent 串行、prepare/persist/apply 回执，SessionRehydration、handoff、Inbox 通知快照、主轮 Work 和 IM 系统提示。进程回收只用已有 terminateRuntimeTree，禁止重启共享分区。CLI 独立执行、设置操作、重试归属可分别用确定性夹具验证。

### 相关历史

feat-926 失败回执，feat-932 主 CLI 与跨引擎轮换，bugfix-933 接入探测。不改变首次设置。

## 架构总览

设置 → IM 管理权限 → 节点按 Agent 串行 → 暂停目标新唤醒提交 → 校验后台占用 → 有界收束主轮 → 投影旧 Work/回执 → 按已有方式应用或保持配置 → 释放并恢复未处理唤醒。健康与具体重试按各自证据更新。重连沿用按需启动，返回“已重置连接，下次消息时重新连接”，不发送测试消息。

## 关键决策

- **分开协议确认和模型执行。** 驱动提供退出失效和活动信号。以当前驱动实例或代次隔离回调，覆盖启动、空闲、send、运行和停止。真实退出/通信断开使当前轮及时终结，下次工作拉起新驱动。握手保留有限期限，允许显式中止。能取到的文本、思考增量、工具、审批、重试、错误和退出只更新内部时间，不增加推理载荷或展示。无流式要求。认证与配额沿用暂停周期策略，其他执行、协议及网络错误走现有脱敏分类，当次失败后允许后续输入。无隐式跨引擎或重发。
- **只在用户明确操作时收束。** 先验证候选和占用，在写盘前阻止不安全操作。给自然结束短暂机会，CLI 请求停止，短期限后强制关闭该主进程树，确认回收失败则拒绝，不共用会关闭后台的注销路径来做重连。跨引擎时有活跃 Worker 或工作流须拒绝。DSH 只针对绑定根取消 fallback 和主轮，保留 Inbox，不走通用 stop，不能及时空闲时返回忙。各阶段在节点请求期限内收束（正常目标 10 秒内，CLI 停止宽限约 1 秒、回收约 5 秒，DSH 约 5 秒）。不因配置保存就发 healthy，成功主轮才证明健康。
- **原任务逐次结算。** 以冻结的 notification、实际消费和 relay 身份关联终态，覆盖同轮多 wake、未读中断及混合已读，不把无关历史未读归新轮。重投同 relay 幂等。成功只认原项实际处理，未完成的重试显示中断或失败并允许再次重试。停用时 IM 同事务终止活动重试并推送，迟到回执不能翻转。节点重启按持久记录恢复，明确中断或失去在途执行时结算，不将短暂断网等同于中断。

## 接口与数据流

1. IM 新增 POST /im/v1/agents/:agent_id/reconnect，JSON {}，授权与编辑同级，限在线已启用 Global/PA。走 agent.runtime.reconnect 节点命令（agent_id，返回 {ok:boolean,message?:string}），校验归属和生命周期。按 Agent 排斥并发配置/重连，超时明确结果未确认。Web 与 iOS 编辑页在主引擎附近增加次要文字操作，确认可能中断当前工作，操作中禁重入，反馈与保存分开；主动切换亦提示中断风险。沿用现有控件，无新增视觉方向。卡片沿用 failed 可重试，增加 retry_interrupted 标识，重投清掉标识，不增加聊天控件。
2. Node 在准备阶段识别主模型、主引擎变化，复用同一收束入口。DSH 使用 integration 内部 typed RPC 检查目标占用及取消，快照不能吞掉未知占用。CLI 提供 recoverAgent(agentId: string, switching: boolean): Promise<void>，失败抛错，冻结续跑至 releaseRecovery(agentId: string)。旧轮终态落账后再轮换。配置失败也释放，写盘后异常沿用 pending 恢复，不虚报回滚。其他配置不主动中断。
3. Global 提供 holdRecovery(agentId)、settleRecovery(agentId)、releaseRecovery(agentId)；先挡新唤醒，允许入站落库，结算旧根投影后，按未执行的 Inbox 通知重排新唤醒，避免已读重放与丢失排队消息。CLI 旧 queuedInputs 中 Inbox 由宿主重排，其他未执行输入保留或在无法安全迁移时阻断。禁止旧驱动工具调用借用新轮授权。
4. Consumer 是当前 Global/PA 主模型。保持现有 ROLE、正式记忆、已授权工具、近期摘要与通知范围；同引擎优先 resume/load，明确不支持或会话丢失才按既有重建上下文并留 Work 提示。交接摘要只在新引擎就绪后注入，不用失败前历史替代待办指令。检查实际提示、消息关联和真实模型回复。无工具/Feature 参数变化，核对随包手册、离线评测装配。

## 五端对齐矩阵

| 平台 | 处置方式 | 验证投影 |
|---|---|---|
| Web | shared | 桌面和窄屏设置重连与重试卡 |
| Desktop (macOS) | shared | 同一 WebView 设置与卡片，无原生桥变更 |
| Desktop (Windows) | shared | 同一 WebView，Windows 回收分支用契约测试 |
| iOS | native-sync | SwiftUI 设置、确认和卡片，模拟器构建与观察 |
| Node (macOS / Windows / Linux) | shared | 真实驱动与模拟子进程、共享 Node 回归，记录实测 OS |

## 本次审查安排

| 审查编组 | 必须回答的问题 / 对应目标 | 能力与使用阶段 | 证据方法、范围与共享定位 |
|---|---|---|---|
| 执行与契约 | A–E 的隔离、终态归属、进程和上下文恢复是否可靠 | change-code-review、agent-context-review 实施后 | 冻结 diff、受控子进程与集成测试、真实模型请求和 Work、delta |
| 用户旅程 | 用户能否恢复并分辨旧工作结果 | product-journey-review、frontend-experience-review 实施后 | 同一隔离栈，真实 Web 设置与聊天、iOS 模拟器、可控 ACP 故障和真实模型，交接原始截图、日志和数据路径 |

**关键旅程录屏** 录 Web 约 1280×850 的 B/D 设置恢复及卡片结果，不作前后对照。iOS 补截图。

## 契约层增量 (delta-spec)

镜像 specs/gateway/global-agent.md（有界恢复、静默和不重放）、specs/im/agents-nodes.md（设置入口）、specs/im/gateway-relay.md（独立结算）。既有工作与记忆归属不变。

## 风险与回退

外部动作一旦发出无法撤回。未知结果如实中断，旧连接作废，用户检查工作记录后自行决定重试。新引擎失败沿用失败卡。回退同一提交集，旧客户端仍可识别 failed。无生产操作。

## 一次性部署迁移

无。

## Runbook for Reviewer

| 服务 | 停止命令 | 启动命令 | 健康检查 |
|---|---|---|---|
| 独立 IM、Node、DSH 与 Web | ./scripts/e2e-down.sh | ./scripts/e2e-up.sh --profile daily | .e2e-ports.env 的 IM_URL 登录后节点在线 |

使用本机 Node 24、pnpm 与主仓 Python venv，pnpm install --frozen-lockfile、pnpm build、npm --prefix src/IM/frontend ci。交接 live 栈、隔离数据、模拟 ACP 脚本及版本；审查结束由主 Agent 清理。通过登录后的产品设置接入可控 ACP，消息触发错误、重试后沉默，重连或切换并检查旧卡、新回复和 Work，DSH 真实模型回合核对原始轨迹。故障矩阵补真实驱动协议子进程与精确 Inbox/IM 用例，不声称 Windows 现场复现。

## Milestones

| ID | 标题 | 依赖 | 并行组 | 范围 | 退出标准 |
|---|---|---|---|---|---|
| M1-recovery | Global 恢复全链路 | 无 | 1 | CLI、DSH integration、PA、Node、IM、共享契约、Web/iOS 和测试 | [reviewer] A–E，设置和卡片可理解，恢复不伤其他工作，真实模型与受控 ACP 证据分列。[worker] 握手无响应、无输出长轮、拒绝取消、迟到、崩溃、无 resume、工具审批和活动、跨模型/引擎、新目标失败、多消息、停启与 PA，核对四类 CLI 与 DSH、上下文、跨端、类型与仓库门禁。 |
