# bugfix-972 技术方案
## 现状与关键决策
沿用 global-agent 的主会话恢复与 IM agent-work 唯一性契约。ACP 对两种恢复响应对象统一以请求 ID 为默认值，保留显式值参加原校验。继续仅对方法缺失回退。无模型输入选择变化。
## 接口与数据流
Store 启动只补 sessions 主键完整且 JSON 缺 sessionId 的行，bind 拒绝无 ID。外部手工换 ID 引发 409 时停机恢复原一致快照，禁止自动退役他人或复用新身份。Inbox 在写 journal 前用共享 codec 验证持久化形态。读取仍遇错停止并给出 seq。离线运维脚本显式输入节点库、journal、Agent、seq、经 IM 核实的主 ID，限定未确认 undefined:registered 缺 ID 的普通主注册，核对本地绑定，事务留原文并用稳定唯一事件 ID 原位补字段。重复执行不重复变更，歧义停止。无新网络协议，无自动猜测或伪造 ACK。
## 风险与回退
离线前停写、备份，见 [恢复步骤](deployment-prompt.md)。其他损坏拒绝自动处理。
## 契约层增量 (delta-spec)
no spec delta。gateway/global-agent 外部 CLI 失联条款已有优先恢复和明确丢失或不支持时有说明重建，im/agent-work 已要求连续无遗漏与唯一主会话。拒绝坏写和运维脚本落实原保证。
## 本次审查安排
|审查编组|必须回答的问题|能力|证据|
|---|---|---|---|
|恢复|身份、历史、重放、脚本与契约是否一致|change-code-review、product-journey-review|驱动子进程、隔离 SQLite 和 IM WorkSync 回归|
仅修协议与持久化，不修改界面和自然语言能力。有现场 CodeAgentCLI 和隔离登录条件时，录制 Desktop 1440×900 修前修后同一私聊休眠追问与 Work 对照。本机未安装该内网引擎，不能复刻现场画面。保留协议与 IM 结果原件。
## Runbook for Reviewer
在本 worktree 运行 cli-runtime 恢复测试及 PA/IM Work 同步测试，检查冲突前后主会话、备份和连续 ACK，使用临时目录，不接入生产。
## Milestones
|ID|依赖|并行组|范围|退出|
|---|---|---|---|---|
|M1-recovery|无|A|cli-runtime、PA、脚本及 IM 测试|[reviewer] 休眠续聊、跨 Agent 积压可恢复且历史保留 [worker] 缺省与冲突、写入、离线修复和重启回归|

### 旅程证据
有现场引擎时在隔离 IM 私聊发送随机口令，休眠后追问并核对原会话。缺少该私有引擎时限定为协议层验收，用有持久上下文的 ACP 子进程观察真实 CLI runtime 休眠、续聊、回复，不宣称现场模型通过。Work 用真实 IM 进程、节点凭据、HTTP 上传与用户 Work API，验证 3205→3228 和双 Agent 状态，检查 409 后原主和历史。交接测试命令、原始输出及可重建环境供独立运行。

## 五端对齐矩阵

| 平台 | 处置方式 | 说明与验证投影 |
|---|---|---|
| Web | shared | 用户 Work API 保持不变，沿用服务端同步状态。 |
| Desktop (macOS) | shared | 沿用共享节点恢复和 Web 视图，未改宿主。 |
| Desktop (Windows) | shared | 同一节点代码，现场私有引擎和安装包未实测。 |
| iOS | platform-exempt | 未变更接口、消息格式或客户端状态解释。 |
| Node (macOS / Windows / Linux) | shared | 共用 ACP 和 SQLite 路径，M1 在 macOS 使用临时节点与真实 IM 进程验证。 |
