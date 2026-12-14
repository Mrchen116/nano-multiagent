# 仅对已确认损坏的节点执行离线恢复
需另行授权。适用含本修复版本且命中现场第 2、5 项的节点。先停节点及自动拉起，冻结配置和 IM 相关写入，SQLite backup 保存节点 sessions 库、global.sqlite3、IM 和原生会话目录，记录版本、路径和游标。
核对同 owner、node、agent 的 sessions global:<agent> 主键和 IM agent_work_sessions 唯一未退役 global_main，以及原生会话与重置前记录。若发生 409 且节点已换 ID，只在无后续写入且有一致重置前节点快照时还原该节点快照，保留 IM 原主和全部历史。否则停止并人工核对差异，禁止覆盖新增工作。仅 JSON 缺 ID 由新版启动补回。
对照 IM 已确认水位和 journal_id，核实原始坏注册确属该主会话且无中间切换。用 scripts/repair-work-registration.mjs 指定两库路径、journal_id、agent、seq、session，先预检再 --apply。只修未 ACK 行，留存备份，不改游标。中断后同参数复核。未重启前失败可回滚节点备份。重启后只读观察五分钟，核对 IM 原主唯一、历史仍在、游标连续越过积压末尾和各 Agent current，失败停机保留新数据，不倒退已确认状态。隔离测试覆盖重执行、拒绝与恢复，生产不发测试消息。
