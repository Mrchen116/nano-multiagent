# bugfix-972 技术方案
## 现状与关键决策
沿用 global-agent 的主会话恢复与 IM agent-work 唯一性契约。ACP 对两种恢复响应对象统一以请求 ID 为默认值，保留显式值参加原校验。继续仅对方法缺失回退。无模型输入选择变化。
## 接口与数据流
Store 启动只补 sessions 主键完整且 JSON 缺 sessionId 的行，bind 拒绝无 ID。外部手工换 ID 引发 409 时停机恢复原一致快照，禁止自动退役他人或复用新身份。Inbox 在写 journal 前用共享 codec 验证持久化形态。读取仍遇错停止并给出 seq。离线运维脚本显式输入节点库、journal、Agent、seq、经 IM 核实的主 ID，限定未确认 undefined:registered 缺 ID 的普通主注册，核对本地绑定，事务留原文并用稳定唯一事件 ID 原位补字段。重复执行不重复变更，歧义停止。无新网络协议，无自动猜测或伪造 ACK。
## 风险与回退
离线前停写、备份，见 [恢复步骤](deployment-prompt.md)。其他损坏拒绝自动处理。
## 契约层增量 (delta-spec)
gateway/global-agent 记录恢复身份、拒绝坏写与停机修复边界。IM 契约不变。
## 本次审查安排
|审查编组|必须回答的问题|能力|证据|
|---|---|---|---|
|恢复|身份、历史、重放、脚本与契约是否一致|change-code-review|驱动子进程、隔离 SQLite 和 IM WorkSync 回归|
后台协议与数据库恢复，不新增用户旅程、画面、模型信息或发布载体，无录屏。
## Runbook for Reviewer
在本 worktree 运行 cli-runtime 恢复测试及 PA/IM Work 同步测试，检查冲突前后主会话、备份和连续 ACK，使用临时目录，不接入生产。
## Milestones
|ID|依赖|并行组|范围|退出|
|---|---|---|---|---|
|M1-recovery|无|A|cli-runtime、PA、脚本及 IM 测试|[reviewer] 休眠续聊、跨 Agent 积压可恢复且历史保留 [worker] 缺省与冲突、写入、离线修复和重启回归|
