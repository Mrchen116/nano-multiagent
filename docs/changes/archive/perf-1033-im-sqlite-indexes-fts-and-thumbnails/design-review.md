# perf-1033: IM Server SQLite 索引、FTS rowid 绑定、PA 授权指纹缓存与服务端缩略图落盘缓存 — 设计评审

## Round 1

- **Reviewer**: `pr-reviewer-core` (`change-design-reviewer` + `performance-review` 设计模式)
- **Target**: `docs/changes/perf-1033-im-sqlite-indexes-fts-and-thumbnails/{motivation.md,design.md}` @ `52a979d4494f0bfade73cb5786f8ad693d4f4b5e` (base `origin/develop` @ `773e252c16f0a97f12421c27328f0bc380b24c0d`)
- **review_mode**: `full`
- **mode_reason**: R1 首次独立设计评审，完整核对现状断言、关键架构与性能决策、安全与授权不变量、五端对齐矩阵、审查安排及契约一致性。
- **started_at**: `2026-12-20T17:36:10Z`
- **completed_at**: `2026-12-20T17:39:40Z`
- **duration**: `3m30s`

### Verdict

Approved

### Coverage 与证据

1. **组装落点与现状瓶颈核实**：
   - 对照 `schema.sql`、`lexical-search.ts`、`personal-agent.ts`、`node-updates.ts`、`message-records.ts`、`messaging.ts` 与 `media.ts` 逐处核实 5 项同步主循环瓶颈：`messages_fts` 未绑定 `messages.rowid` 导致温启动 `O(N^2)` 与流式 `appendDelta` `O(N)` 全扫、`authorizationGuard()` 无发送者前导索引且逐条重复水合、`task_graphs`/`relay_tasks` 索引缺口、`GET /im/v1/messages/search` N+1 单条水合，以及 `?view=thumbnail` 每次重解码原图且未关闭 `sharp` 文件句柄缓存。
2. **性能机制与安全/授权不变量判断（`performance-review` 设计模式）**：
   - `messages_fts.rowid = messages.rowid` + `MESSAGE_FTS_TOKENIZER_VERSION = 'v3'` 单事务升级与 `DROP TRIGGER IF EXISTS trg_messages_fts_delete` 重建，既走 FTS5 docid 点查又保持 `message_id` JOIN 兼容；
   - `PersonalAgents.authorizationGuard` 通过连接级 `TEMP` 触发器追踪全部授权输入底表（含 `owner_direct_agent_messages` 视图底表）并在 `!db.isTransaction` 下记忆化，兼顾直接 SQL 修改感知与事务 `ROLLBACK` 零脏缓存；
   - `media.ts` 设置 `sharp.cache({ files: 0 })` 与原子 `.thumb480.webp` 旁路缓存并补齐预留/回滚/原图缺失/私聊删除四条回收路径，严格保持实时会话鉴权与 `Cache-Control: private, no-store` 安全基线。
3. **跨包边界、并行无冲突与五端门禁核验**：
   - 修改范围严格收敛在 `apps/im-server/src/` 7 个授权文件，与并行 PR 零文件重叠；`## 五端对齐矩阵`（五端全部 `platform-exempt`）、`no spec delta` 与 `关键旅程录屏: 不录` 均通过 `docs_check.py` 与 `check_platform_parity.py`。

### Issues

无（0 CRITICAL, 0 WARNING）。

### Recommendations

无。
