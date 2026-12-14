# bugfix-972 ACP 续聊和节点 Work 恢复
## 原始报告
内网反馈 Pasted text.txt（2026-12-14，66b54ed09，Windows Desktop + WSL IM）第 2、5 项摘录「Response 无 sessionId（协议合规）」「仅用 json_remove 移除 binding 的 $.sessionId 会留 undefined」「游标停在 3205，其后 22 条事件（含其他 agent 的正常回合）全部积压」。
## 现象与复现
驱动休眠后恢复同一会话，无 ID 回显时失败。手工重建主会话遇 main_session_conflict，破坏 binding 后启动 SQLite 绑定失败，畸形注册事件阻塞整节点。
## 根因分析（RCA）
develop b1495be56 的 acp-driver（357e60397）仅对 load 沿用请求 ID。store 直接信任 JSON 冗余字段，global-agent.main 用它注册。Inbox.append 未校验，journal 读时才 decode，WorkSync 必须连续。IM work-records 拒绝未经授权的替换符合唯一性要求。
## 影响范围与修复方向
限上述故障链，不提供任意重置或跳过坏行，不操作现场。
### Requirement: 续聊维持身份
#### Scenario: 恢复
- WHEN 新建后休眠再恢复
- THEN resume/load 缺回显时继续原上下文，显式冲突报错，不另开空会话
### Requirement: 保留历史并恢复同步
#### Scenario: 缺失字段与手工重置
- WHEN binding 缺 ID 或新旧主会话冲突
- THEN 从可信原身份恢复，冲突不自动覆盖，历史可查
#### Scenario: 坏注册
- WHEN 写入缺 ID 或存量坏注册阻塞同节点其他 Agent
- THEN 新写拒绝，存量可审计原位修复，连续上传，重启幂等

## PR #757 交付补验
用户反馈「CI没过」。81afbb844 的 Actions 作业 151456750104 在两个安装包开关均为 false 时，Windows 原生宿主测试的 PowerShell 脚本因 7af3d1777d 引入的 != 解析失败。仅修正脚本内的两个条件，保留 Actions 外层选路、两组测试及非零退出。验证四种开关组合，独立审查增量。
