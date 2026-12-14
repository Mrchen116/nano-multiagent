# 仅对已确认损坏的节点执行离线恢复
需另行授权。适用含本修复版本且命中现场第 2、5 项的节点。先停节点及自动拉起，冻结配置和 IM 相关写入，SQLite backup 保存节点 sessions 库、global.sqlite3、IM 和原生会话目录，记录版本、路径和游标。
核对同 owner、node、agent 的 sessions global:<agent> 主键和 IM agent_work_sessions 唯一未退役 global_main，以及原生会话与重置前记录。若发生 409 且节点已换 ID，只在无后续写入且有一致重置前节点快照时还原该节点快照，保留 IM 原主和全部历史。否则停止并人工核对差异，禁止覆盖新增工作。仅 JSON 缺 ID 由新版启动补回。
对照 IM 已确认水位和 journal_id，核实原始坏注册确属该主会话且无中间切换。用 scripts/repair-work-registration.mjs 指定包含 node.sqlite3 和 global.sqlite3 的同一节点目录、journal_id、agent、seq、session，先预检再 --apply。只修未 ACK 行，留存备份，不改游标。中断后同参数复核。未重启前失败可回滚节点备份。重启后只读观察五分钟，核对 IM 原主唯一、历史仍在、游标连续越过积压末尾和各 Agent current，失败停机保留新数据，不倒退已确认状态。隔离测试覆盖重执行、拒绝与恢复，生产不发测试消息。

## 离线命令
使用目标源码、锁定依赖和 Node 24.22.1，在仓库根执行。HOME_DIR 是已停机节点的实际数据目录。确认 IM agent_work_journals 对应 node_id 和 journal_id 的 through_seq 小于 SEQ，且没有该序号的分片上传或已入库事件。核对目标行的原始 payload、时间、引擎与该主会话一致。脚本不访问 IM，无法替操作者完成这些核对。

```sh
pnpm --filter @nano/product-contracts build
node scripts/repair-work-registration.mjs "$HOME_DIR" "$JOURNAL_ID" "$AGENT" "$SEQ" "$SESSION_ID"
# 只有 preview 与上面核实的五项一致才执行
node scripts/repair-work-registration.mjs "$HOME_DIR" "$JOURNAL_ID" "$AGENT" "$SEQ" "$SESSION_ID" --apply
```

repaired 后核对 global.sqlite3 的 work_registration_repairs.original 与备份原文一致，journal 同 seq 的两处事件 ID 相同，session_id 为原主，metadata.through 未动。already repaired 不重复执行。若已由现场手工修好且水位越过，跳过本步骤。旧版本回退前保留启动补齐的 binding 和已确认的 journal，旧驱动仍有续聊缺陷。

## 手工换主后遇 409 的停机核对
仅在重置前有同节点一致快照时，逐表比较停机副本。核对 node.sqlite3 的 node_owner、sessions、inputs、runtime_events、deliveries 与待处理项，global.sqlite3 的 journal 标识、max(seq)、metadata.through 和行内容，IM 主会话、已确认水位与原生会话文件。任一 Agent 有新增或变更工作、标识改变、快照时间不一致或无法排除差异均停止，保留两份副本，不回滚。此处是人工核对，注册修复脚本不执行换主。
若唯一差异为误改的本地主会话身份，停止所有连接后以 SQLite backup/restore 从重置前快照还原 node.sqlite3，不覆盖其他数据库和原生目录，不将旧 WAL 与新库混用。检查 integrity_check、foreign_key_check 和绑定，启动后复核原主注册及历史。无需改 IM 或执行退役。
