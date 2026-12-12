# gateway/global-agent.md (delta for feat-939)

## ADDED Requirements

### Requirement: Global 和个人助手可隔离恢复当前主引擎

#### Scenario: 外部 CLI 失联与长时间无输出
- **WHEN** Codex、Claude Code、Antigravity 或自定义 ACP v1 启动超时、断开或退出
- **THEN** 失效连接不再复用，在途工作按事实终结，后续唤醒优先恢复原会话，明确丢失或不支持恢复时重建并在工作记录说明。已送出且结果不明的操作不自动重放。模型轮次安静、等待审批或长工具本身均不触发强杀。

#### Scenario: 显式重连、切换模型或主引擎
- **WHEN** 管理者主动恢复 Global 或个人助手的主执行
- **THEN** 宿主只对目标根会话作有界等待与中断，确认安全后才放行后续输入，保留工作记录、记忆和未处理消息。不能安全交接时明确失败，保护共享进程、后台任务及工作流。内置网络恢复、备用模型和跨引擎摘要交接约定不变。
