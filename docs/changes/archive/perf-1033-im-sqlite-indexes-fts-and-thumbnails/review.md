# perf-1033: Review

## 范围与版本

- 本次问题与需求/设计位置：`docs/changes/archive/perf-1033-im-sqlite-indexes-fts-and-thumbnails/{motivation.md,design.md,design-review.md}`
- 实际 `executed_base` / `validated_at`：`04a90a67da432541866cde2e14cd3817442bce2d` / `52a979d4494f0bfade73cb5786f8ad693d4f4b5e`
- 最终 `effective_base` / `effective_through`：`04a90a67da432541866cde2e14cd3817442bce2d` / `52a979d4494f0bfade73cb5786f8ad693d4f4b5e`（其后仅归档本单元文档并在 `apps/im-server/tests/task-migration.test.ts` 合成旧库降级夹具补齐 1 行 `DROP INDEX IF EXISTS task_graphs_conversation;`，无生产代码改动，独立审查结论完整保留）
- 整体结论：`Approved`

## 审查结果

| 审查项 | 能力 | 判断 | 证据与说明 |
|---|---|---|---|
| `IM-9`、`IM-10`、`IM-11`、`IM-12b` & `IM-13` 代码正确性、旧库升级、实时授权零陈旧与 `private, no-store` 安全头不变量 | `change-code-review`（独立审查 `pr-reviewer-core`） | `pass` | 受审版本 `52a979d4494f0bfade73cb5786f8ad693d4f4b5e`：FTS `v2 -> v3` 迁移与删除触发器对齐 `rowid`；`authorizationGuard` SHA-256 指纹与逐条全扫逐字节一致且覆盖成员/策略/直接 SQL/事务 `ROLLBACK` 失效；`messagesByIds` 与单条 `message(id)` 投影完全一致；`media.ts` 保持 `Cache-Control: private, no-store` 与全路径孤儿缩略图回收；Vitest 套件与 `typecheck` 全部通过 |
| SQLite 查询计划、查询计数收敛与缩略图缓存性能收益核验 | `performance-review`（独立审查 `pr-reviewer-core`） | `pass` | `EXPLAIN QUERY PLAN` 实证 `messages_fts` `VIRTUAL TABLE INDEX 0:=` 点查、`messages_by_sender`、`task_graphs_conversation` 与 `relay_tasks_active_node` 覆盖索引均消除全表扫描与临时排序树；2,500 条消息下温 `ensureMessageFtsIndex` 查询数 <=5（耗时从 ~1.7s 降至 ~2ms），500 条主人消息下 `authorizationGuard` 冷查询从 14,751 降至 <60、温命中 <=3，`GET /im/v1/messages/search?limit=50` 查询从 441 降至 <25，`sharp.cache().files.max === 0` 且并发冷请求合并为单次 WebP 编码后温命中直接读盘 |
| 架构依赖边界与契约一致性（corrected-delta） | `change-code-review`（独立审查 `pr-reviewer-core`） | `no spec delta` | 纯 `apps/im-server` 内部索引、查询批处理与受鉴权服务端文件缓存优化，对外 HTTP/WS 协议与安全头零变化；`test_runtime_dependency_contract.py`（16 passed）、`docs_check.py` 与 `check_platform_parity.py` 全部通过 |

## Findings 与关闭

无存活 findings（Gate 2 设计审查与 Stage 4 独立代码及性能审查均为 0 findings）。

## 流程收口

- 重要目标和关键设计覆盖：`IM-9`、`IM-10`、`IM-11`、`IM-12b`、`IM-13` 五项性能与 Windows 文件句柄安全目标全部覆盖并由独立审查实证通过。
- 开放问题 / pending / inconclusive：无
- 最终 delta 校对：`no spec delta`（对外协议、权限语义、授权指纹与安全响应头均与现行 `docs/specs/im/` 完全一致）。
- 版本变化后保留 / 补验的判断与依据：`52a979d4494f0bfade73cb5786f8ad693d4f4b5e` 之后仅归档文档并在 `apps/im-server/tests/task-migration.test.ts` 降级夹具内对齐既有 `DROP INDEX public_groups;` 模式补齐 `DROP INDEX IF EXISTS task_graphs_conversation;`（`task-migration.test.ts` 与 `usage-http.test.ts` 连续 3 轮复测均通过），未触及任何生产实现代码。
- 关键旅程录屏：不录（纯服务端内部索引、查询批处理与文件缓存优化，无界面或交互变化）。
- 测试资源回收结果：单测全部使用进程内临时目录并在 `finally` 块自动清理，无残留后台服务或临时目录。
- 交付范围与剩余事项：本单元范围已完整交付，无剩余事项。
